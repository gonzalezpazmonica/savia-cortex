// One FTS5 index per namespace, derived from the canonical records table (SC-006, D1 = A).
//
// - Each namespace gets an integer id in `namespaces`; its index is the table fts_ns_<id>.
//   Table names never contain namespace text, and no index holds another namespace's
//   documents, so bm25 statistics and counts cannot leak across namespaces.
// - Indexes are contentless (content='') with contentless_delete=1, keyed by records.rowid.
//   They keep no copy of the text, they live in the same file and transaction as records
//   (so ROLLBACK undoes both), and a rebuild is DROP + CREATE + INSERT ... SELECT from
//   records. A MATCH only proposes candidate rowids: the search joins them back to records
//   and re-applies namespace, withdrawal and main's substring rule, so a stale index can
//   never surface a record that the canonical table would hide.
// - The trigram tokenizer with case_sensitive 0 matches substrings of 3+ characters and
//   folds case more widely than SQLite lower() (which folds ASCII only); main's exact rule
//   is re-applied on the candidates. Queries shorter than 3 characters cannot use a
//   trigram index and are answered by a scan bounded to the namespace.
import type { DatabaseSync } from 'node:sqlite';

export const MIN_INDEXED_QUERY = 3;
const TOKENIZE = "tokenize='trigram case_sensitive 0'";

type Unavailable = (cause?: unknown) => Error;

// FTS5 registers fts5_source_id(); without the module the statement does not prepare
// ("no such function"). Any other failure here (a lock that outlasted busy_timeout, an I/O
// error) is not a missing module: it keeps its original error as the cause.
export function assertFts5(db: DatabaseSync, unavailable: Unavailable) {
  try {
    db.prepare('SELECT fts5_source_id()').get();
  } catch (error) {
    const missing = error instanceof Error && /no such function/i.test(error.message);
    throw unavailable(missing ? undefined : error);
  }
}

export function createSchema(db: DatabaseSync) {
  db.exec('CREATE TABLE IF NOT EXISTS namespaces (id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE) STRICT');
}

export function tableExists(db: DatabaseSync, name: string): boolean {
  return db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?").get(name) !== undefined;
}

export function namespaceId(db: DatabaseSync, namespace: string): number | undefined {
  if (!tableExists(db, 'namespaces')) return undefined;
  const row = db.prepare('SELECT id FROM namespaces WHERE name=?').get(namespace);
  return row === undefined ? undefined : Number(row.id);
}

export function ensureNamespace(db: DatabaseSync, namespace: string): number {
  db.prepare('INSERT OR IGNORE INTO namespaces(name) VALUES(?)').run(namespace);
  return namespaceId(db, namespace)!;
}

function tableName(id: number): string {
  if (!Number.isSafeInteger(id) || id < 1) throw new Error('invalid namespace id');
  return 'fts_ns_' + id;
}

// The index table of a namespace, or undefined when it does not exist. Read-only safe.
export function indexTable(db: DatabaseSync, namespace: string): string | undefined {
  const id = namespaceId(db, namespace);
  if (id === undefined) return undefined;
  const table = tableName(id);
  return tableExists(db, table) ? table : undefined;
}

// Rebuild a namespace index from records. Must run inside the caller's write transaction.
export function rebuild(db: DatabaseSync, namespace: string): number {
  const table = tableName(ensureNamespace(db, namespace));
  db.exec(`DROP TABLE IF EXISTS ${table}`);
  db.exec(`CREATE VIRTUAL TABLE ${table} USING fts5(text, content='', contentless_delete=1, ${TOKENIZE})`);
  const result = db.prepare(`
    INSERT INTO ${table}(rowid, text)
    SELECT rowid, text FROM records WHERE namespace=? AND withdrawn_at IS NULL AND text IS NOT NULL
  `).run(namespace);
  return Number(result.changes);
}

// The index table of a namespace, created (and filled from records) when missing.
// Must run inside the caller's write transaction.
export function ensureIndex(db: DatabaseSync, namespace: string): string {
  const table = indexTable(db, namespace);
  if (table) return table;
  rebuild(db, namespace);
  return indexTable(db, namespace)!;
}

// `table` comes from ensureIndex, called before the record row is written.
export function indexRecord(db: DatabaseSync, table: string, rowid: number | bigint, text: string) {
  db.prepare(`INSERT INTO ${table}(rowid, text) VALUES(?, ?)`).run(rowid, text);
}

export function unindexRecord(db: DatabaseSync, table: string, rowid: number | bigint) {
  db.prepare(`DELETE FROM ${table} WHERE rowid=?`).run(rowid);
}

// The namespaces that hold records, in order.
export function recordNamespaces(db: DatabaseSync): string[] {
  // One index seek per namespace (the next name after the last one), not one step per record:
  // SELECT DISTINCT walks every entry, and this runs at every open.
  return db.prepare(`
    WITH RECURSIVE n(name) AS (
      SELECT min(namespace) FROM records
      UNION ALL
      SELECT (SELECT min(namespace) FROM records WHERE namespace>n.name) FROM n WHERE n.name IS NOT NULL
    ) SELECT name FROM n WHERE name IS NOT NULL ORDER BY name
  `).all()
    .map(row => String(row.name));
}

// Namespaces that hold records but have no index (for example a base written before indexes).
export function missingIndexes(db: DatabaseSync): string[] {
  return recordNamespaces(db).filter(namespace => indexTable(db, namespace) === undefined);
}

// The query as one FTS5 phrase: every character is literal, nothing is read as syntax.
export function phrase(query: string): string {
  return '"' + query.replaceAll('"', '""') + '"';
}

export function indexable(query: string): boolean {
  return [...query].length >= MIN_INDEXED_QUERY;
}
