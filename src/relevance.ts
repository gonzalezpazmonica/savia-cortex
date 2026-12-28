// SC-009 relevance index: one ordinary FTS5 table per namespace, derived from `records`.
//
// - rel_ns_<id> (same integer id as the literal index) holds exactly the visible records:
//   `title` (first non-blank line, without leading '#', plus source_ref), `body` (the rest) and
//   the record id, keyed by records.rowid. It is an ordinary table with `secure-delete`, not a
//   contentless one: deleted rows must not keep moving bm25 statistics.
// - What is indexed are the terms produced here (lowercase, without diacritics, separated by
//   spaces), and the `ascii` tokenizer only splits them: indexing and matching share one rule.
// - `relevance_synced` holds the namespaces whose index is in step with the canonical tables.
//   Triggers on `records` and `claim_refs` remove the mark on every change, whoever writes,
//   including an older version of Cortex. Only the maintaining code puts it back.
// - Edits of the index table itself leave no such mark: `faithful` compares its rows with the
//   records before `find` answers. Triggers on FTS5 shadow tables could do it for free, but a
//   connection in defensive mode then rejects the whole schema as malformed.
import { readFileSync } from 'node:fs';
import type { DatabaseSync } from 'node:sqlite';
import * as claims from './claims.ts';
import { ensureNamespace, namespaceId, recordNamespaces, tableExists } from './fts.ts';

// The numbers of the matching rules (SC-009 rules 2, 4 and 5), tuned on the implementer's own
// development questions and frozen (docs/research/sc009-development.md).
export const RULES = {
  stemFrom: 5,       // a term of this many characters or more matches by prefix...
  stemKeeps: 5,      // ...of max(stemKeeps, length - stemDrops) characters
  stemDrops: 2,
  floorOneUpTo: 3,   // with this many terms or fewer one is enough; with more:
  floorMin: 2,       // max(floorMin, ceil(n / floorDivisor)) distinct terms
  floorDivisor: 3,
  floorOwn: 2,       // of those, how many the section itself must hold (the rest, its document)
  titleWeight: 4,
  bodyWeight: 1,
  maxTerms: 16,
} as const;

const STOPWORDS = new Set(['es', 'en'].flatMap(language =>
  readFileSync(new URL(`./stopwords/${language}.txt`, import.meta.url), 'utf8').split(/\s+/).filter(Boolean)));

const WATCHED = [['records', 'records'], ['refs', 'claim_refs']] as const;
const EVENTS = [['insert', ['NEW']], ['update', ['OLD', 'NEW']], ['delete', ['OLD']]] as const;
const TRIGGERS = WATCHED.flatMap(([short, table]) => EVENTS.map(([event, rows]) => ({
  name: `relevance_${short}_${event}`,
  sql: `CREATE TRIGGER relevance_${short}_${event} AFTER ${event.toUpperCase()} ON ${table} BEGIN ` +
    rows.map(row => `DELETE FROM relevance_synced WHERE namespace=${row}.namespace; `).join('') + 'END',
})));

export function terms(text: string): string[] {
  return text.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '').normalize('NFC').match(/[\p{L}\p{N}]+/gu) ?? [];
}

// The distinct terms of a query: those searched and those ignored (stopwords and single characters).
export function queryTerms(query: string): {searched: string[]; ignored: string[]} {
  const searched: string[] = [];
  const ignored: string[] = [];
  for (const term of new Set(terms(query))) ([...term].length < 2 || STOPWORDS.has(term) ? ignored : searched).push(term);
  return {searched, ignored};
}

// One term as an FTS5 expression. Terms hold only letters and digits, so quoting is literal.
export function expression(term: string): string {
  const points = [...term];
  if (points.length < RULES.stemFrom) return `"${term}"`;
  return `"${points.slice(0, Math.max(RULES.stemKeeps, points.length - RULES.stemDrops)).join('')}"*`;
}

export function requiredMatches(count: number): number {
  if (count === 0) return 0;
  return count <= RULES.floorOneUpTo ? 1 : Math.max(RULES.floorMin, Math.ceil(count / RULES.floorDivisor));
}

export type Matched = {term: string; fields: Array<'title' | 'body'>};

// Which searched terms each indexed row holds, and where.
export function matches(db: DatabaseSync, table: string, searched: string[],
  inTime: () => void = () => {}): Map<number, Matched[]> {
  const found = new Map<number, Matched[]>();
  const select = db.prepare(`SELECT rowid AS key FROM ${table} WHERE ${table} MATCH ?`);
  for (const term of searched) {
    for (const field of ['title', 'body'] as const) {
      inTime();
      for (const row of select.all(`${field} : ${expression(term)}`)) {
        const key = Number(row.key);
        const list = found.get(key) ?? [];
        if (list.at(-1)?.term === term) list.at(-1)!.fields.push(field);
        else list.push({term, fields: [field]});
        found.set(key, list);
      }
    }
  }
  return found;
}

// The rows that pass the relevance floor (rule 4). A row needs `floorOwn` searched terms of its own
// (or `required`, when that is fewer) and `required` distinct ones among all the rows of its
// document, the rows with the same `source_ref`. The index holds visible records only.
export function aboveFloor(found: Map<number, Matched[]>, documents: Map<number, string>,
  required: number): Map<number, Matched[]> {
  const held = new Map<string, Set<string>>();
  for (const [key, list] of found) {
    const terms = held.get(documents.get(key)!) ?? new Set<string>();
    for (const {term} of list) terms.add(term);
    held.set(documents.get(key)!, terms);
  }
  const own = Math.min(RULES.floorOwn, required);
  return new Map([...found].filter(([key, list]) => list.length >= own && held.get(documents.get(key)!)!.size >= required));
}

export function fields(sourceRef: string, text: string): {title: string; body: string} {
  const lines = text.split(/\r\n|\r|\n/);
  const at = lines.findIndex(line => line.trim() !== '');
  const heading = at < 0 ? '' : lines[at].trim().replace(/^#+/, '');
  return {title: terms(`${heading} ${sourceRef}`).join(' '), body: terms(lines.slice(at + 1).join('\n')).join(' ')};
}

function schemaNames(db: DatabaseSync, type: string): Set<string> {
  return new Set(db.prepare('SELECT name FROM sqlite_schema WHERE type=?').all(type).map(row => String(row.name)));
}

export function schemaReady(db: DatabaseSync): boolean {
  const triggers = schemaNames(db, 'trigger');
  return tableExists(db, 'relevance_synced') && TRIGGERS.every(trigger => triggers.has(trigger.name));
}

// Creates what is missing. Marks left before are dropped: while a trigger was absent nothing
// recorded the writes. Must run inside the caller's write transaction.
export function createSchema(db: DatabaseSync) {
  if (schemaReady(db)) return;
  db.exec('CREATE TABLE IF NOT EXISTS relevance_synced (namespace TEXT PRIMARY KEY) STRICT');
  for (const trigger of TRIGGERS) db.exec(`DROP TRIGGER IF EXISTS ${trigger.name}; ${trigger.sql}`);
  db.exec('DELETE FROM relevance_synced');
}

export function indexTable(db: DatabaseSync, namespace: string): string | undefined {
  const id = namespaceId(db, namespace);
  if (id === undefined) return undefined;
  const table = 'rel_ns_' + id;
  return tableExists(db, table) ? table : undefined;
}

// The index of a namespace when it can be answered from, else undefined. Read-only safe.
export function syncedTable(db: DatabaseSync, namespace: string): string | undefined {
  if (!schemaReady(db)) return undefined;
  if (!db.prepare('SELECT 1 FROM relevance_synced WHERE namespace=?').get(namespace)) return undefined;
  return indexTable(db, namespace);
}

// Whether the index holds exactly the visible records of the namespace, each with the words derived
// from it. Both sides are walked in rowid order, so nothing is held in memory. `progress.after` is
// the last rowid found equal: a walk cut by the deadline goes on from there. A walk that has not
// started has no lower bound, and rowids are read as BigInt: an edit from outside can use any of them.
export function faithful(db: DatabaseSync, table: string, namespace: string, inTime: () => void,
  progress: {after: bigint | null}): boolean {
  const rule = claims.hiddenRow(db);
  const [past, from] = progress.after === null ? ['', []] : ['AND rowid>?', [progress.after]];
  // NOT INDEXED walks the table by rowid: with the key index SQLite would sort every text first.
  const records = db.prepare(`SELECT rowid AS key, id, source_ref, text FROM records NOT INDEXED
    WHERE namespace=? ${past} AND text IS NOT NULL AND NOT ${rule.sql} ORDER BY rowid`);
  const rows = db.prepare(`SELECT rowid AS key, title, body, record_id FROM ${table} WHERE 1 ${past} ORDER BY rowid`);
  records.setReadBigInts(true);
  rows.setReadBigInts(true);
  const left = records.iterate(namespace, ...from, ...rule.bind(namespace));
  const right = rows.iterate(...from);
  try {
    for (;;) {
      inTime();
      const record = left.next();
      const row = right.next();
      if (record.done || row.done) return record.done === row.done;
      const {title, body} = fields(String(record.value.source_ref), String(record.value.text));
      if (row.value.key !== record.value.key || row.value.record_id !== record.value.id ||
          row.value.title !== title || row.value.body !== body) return false;
      progress.after = record.value.key as bigint;
    }
  } finally {
    left.return?.();
    right.return?.();
  }
}

export function markSynced(db: DatabaseSync, namespace: string) {
  db.prepare('INSERT OR IGNORE INTO relevance_synced VALUES(?)').run(namespace);
}

export function add(db: DatabaseSync, table: string, rowid: number | bigint, id: string, sourceRef: string, text: string) {
  const {title, body} = fields(sourceRef, text);
  db.prepare(`INSERT INTO ${table}(rowid, title, body, record_id) VALUES(?,?,?,?)`).run(rowid, title, body, id);
}

// With `secure-delete`, taking one row out costs far more than putting one in: about twenty times,
// measured with texts of 64 KiB. Past one row to drop for every this many that stay, the index is
// built again, which also leaves it as if the others had never been inserted.
const REBUILD_PAST = 16;

// Drops from the index every record the visibility rule hides. Visibility only shrinks (a
// version never goes back and claim references are only added), so this and `add` are enough.
export function purge(db: DatabaseSync, namespace: string) {
  const table = indexTable(db, namespace)!;
  const indexed = db.prepare(`SELECT 1 FROM ${table} WHERE rowid=?`);
  const drop = claims.hiddenRows(db, namespace).map(row => row.rowid).filter(key => indexed.get(key) !== undefined);
  if (drop.length === 0) return;
  // Fewer than REBUILD_PAST rows stay for every one dropped: counted up to that bound only, from the
  // index side, so the cost follows what is dropped and not the size of the namespace.
  const enough = drop.length * (REBUILD_PAST + 1);
  const rows = db.prepare(`SELECT count(*) AS n FROM
    (SELECT 1 FROM ${table} AS t CROSS JOIN records ON records.rowid=t.rowid LIMIT ?)`).get(enough)!;
  if (Number(rows.n) < enough) return rebuild(db, namespace);
  const remove = db.prepare(`DELETE FROM ${table} WHERE rowid=?`);
  for (const key of drop) remove.run(key);
}

// Must run inside the caller's write transaction.
export function rebuild(db: DatabaseSync, namespace: string) {
  createSchema(db);
  const table = 'rel_ns_' + ensureNamespace(db, namespace);
  db.exec(`DROP TABLE IF EXISTS ${table}`);
  db.exec(`CREATE VIRTUAL TABLE ${table} USING fts5(title, body, record_id UNINDEXED, tokenize='ascii')`);
  db.prepare(`INSERT INTO ${table}(${table}, rank) VALUES('secure-delete', 1)`).run();
  const rule = claims.hiddenRow(db);
  const select = db.prepare(`SELECT rowid AS key, id, source_ref, text FROM records
    WHERE namespace=? AND text IS NOT NULL AND NOT ${rule.sql}`);
  // Any rowid is copied as it is, also one past the safe integers of JavaScript.
  select.setReadBigInts(true);
  for (const row of select.all(namespace, ...rule.bind(namespace))) {
    add(db, table, row.key as bigint, String(row.id), String(row.source_ref), String(row.text));
  }
  markSynced(db, namespace);
}

// The index of a namespace in step with the canonical tables, rebuilt when it is not.
// Must run inside the caller's write transaction.
export function ensure(db: DatabaseSync, namespace: string): string {
  const table = syncedTable(db, namespace);
  if (table) return table;
  rebuild(db, namespace);
  return indexTable(db, namespace)!;
}

export function outOfStep(db: DatabaseSync): string[] {
  return recordNamespaces(db).filter(namespace => syncedTable(db, namespace) === undefined);
}
