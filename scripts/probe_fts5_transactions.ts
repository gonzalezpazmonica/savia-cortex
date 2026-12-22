// Probe an FTS5 index driven by the reference Store's own transactions, with synthetic data.
// Run: node --experimental-strip-types scripts/probe_fts5_transactions.ts
// Prints one JSON object. Exits 1 when FTS5 is unavailable in this runtime.
// src/ is not modified: the index and its triggers are attached to the store file from outside.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Store } from '../src/store.ts';

// The withdrawal mirror goes to a private temporary state directory, never to the caller's HOME/XDG.
const stateDir = mkdtempSync(join(tmpdir(), 'cortex-script-state-'));
process.env.CORTEX_STATE_DIR = stateDir;
process.on('exit', () => rmSync(stateDir, {recursive: true, force: true}));

type Row = Record<string, unknown>;
const OBSERVED_AT = '2026-11-29T09:00:00Z';

// External-content FTS5 over the canonical records table, kept in step by triggers.
// The triggers run inside the Store's BEGIN IMMEDIATE ... COMMIT/ROLLBACK.
const INDEX = `
  CREATE VIRTUAL TABLE records_fts USING fts5(
    namespace UNINDEXED, text, content='records', content_rowid='rowid');
  CREATE TRIGGER records_fts_ai AFTER INSERT ON records BEGIN
    INSERT INTO records_fts(rowid, namespace, text) VALUES (new.rowid, new.namespace, new.text);
  END;
  CREATE TRIGGER records_fts_au AFTER UPDATE ON records BEGIN
    INSERT INTO records_fts(records_fts, rowid, namespace, text)
      VALUES ('delete', old.rowid, old.namespace, old.text);
    INSERT INTO records_fts(rowid, namespace, text) VALUES (new.rowid, new.namespace, new.text);
  END;
  CREATE TRIGGER records_fts_ad AFTER DELETE ON records BEGIN
    INSERT INTO records_fts(records_fts, rowid, namespace, text)
      VALUES ('delete', old.rowid, old.namespace, old.text);
  END;
  -- Fault injection: fail the receipt insert, which the Store runs after inserting the record.
  CREATE TRIGGER probe_abort BEFORE INSERT ON receipts WHEN new.request_key = 'probe-abort' BEGIN
    SELECT RAISE(ABORT, 'probe-abort');
  END;
`;

function fts5Compiled(db: DatabaseSync): boolean {
  const row = db.prepare(
    "SELECT count(*) AS c FROM pragma_compile_options WHERE compile_options LIKE 'ENABLE_FTS5%'",
  ).get() as Row;
  return row.c === 1;
}

// Create the store schema through the Store itself, then attach the index.
function prepareStore(path: string) {
  new Store(path).close();
  const db = new DatabaseSync(path);
  db.exec(INDEX);
  db.close();
}

function observe(store: Store, namespace: string, name: string, text: string, key = name) {
  return store.execute({principal: 'fixture', namespace}, 'observe', {
    source_ref: `fixture:${namespace}:${name}`, observed_at: OBSERVED_AT, text, idempotency_key: key,
  }) as {record_id: string; version: number};
}

// Namespace-filtered MATCH, ordered by bm25 (lower is better), returning canonical source_refs.
function search(db: DatabaseSync, namespace: string, query: string): string[] {
  const rows = db.prepare(`
    SELECT r.source_ref AS ref FROM records_fts f JOIN records r ON r.rowid = f.rowid
    WHERE records_fts MATCH ? AND f.namespace = ? ORDER BY bm25(records_fts), r.source_ref
  `).all(query, namespace) as Row[];
  return rows.map(row => String(row.ref));
}

function integrity(db: DatabaseSync, table = 'records_fts'): string {
  db.exec(`INSERT INTO ${table}(${table}, rank) VALUES ('integrity-check', 1)`);
  return 'ok';
}

function transactions(dir: string) {
  const path = join(dir, 'transactions.db');
  prepareStore(path);
  const store = new Store(path);

  let error: string | null = null;
  try {
    observe(store, 'a', 'aborted', 'rollback canary readiness', 'probe-abort');
  } catch (caught) {
    error = (caught as Error).message;
  }
  const check = new DatabaseSync(path);
  const rollback = {
    error,
    records: (check.prepare('SELECT count(*) AS c FROM records').get() as Row).c,
    matches: search(check, 'a', 'canary'),
    integrity: integrity(check),
  };
  check.close();

  observe(store, 'a', 'kept', 'release readiness checklist');
  const gone = observe(store, 'a', 'gone', 'release readiness draft');
  store.execute({principal: 'fixture', namespace: 'a'}, 'revoke', {
    record_id: gone.record_id, expected_version: gone.version, reason: 'synthetic withdrawal',
    idempotency_key: 'revoke-gone',
  });
  store.close();

  // Reopen: a fresh Store and a fresh connection see only committed state.
  new Store(path).close();
  const db = new DatabaseSync(path);
  const reopen = {
    matches: search(db, 'a', 'readiness'),
    withdrawn_matches: search(db, 'a', 'draft'),
    integrity: integrity(db),
  };

  // Rebuild: drop every index entry, then regenerate from the canonical records table.
  db.exec("INSERT INTO records_fts(records_fts) VALUES ('delete-all')");
  const afterDeleteAll = search(db, 'a', 'readiness');
  db.exec("INSERT INTO records_fts(records_fts) VALUES ('rebuild')");
  const rebuild = {
    after_delete_all: afterDeleteAll,
    after_rebuild: search(db, 'a', 'readiness'),
    withdrawn_after_rebuild: search(db, 'a', 'draft'),
    integrity: integrity(db),
  };
  db.close();
  return {rollback, reopen, rebuild};
}

// Order of namespace "a" for a per-namespace index rebuilt from the canonical records.
function perNamespaceOrder(db: DatabaseSync, namespace: string, query: string): string[] {
  db.exec('DROP TABLE IF EXISTS ns_fts; CREATE VIRTUAL TABLE ns_fts USING fts5(source_ref UNINDEXED, text)');
  db.prepare(`
    INSERT INTO ns_fts(source_ref, text)
    SELECT source_ref, text FROM records WHERE namespace = ? AND withdrawn_at IS NULL
  `).run(namespace);
  integrity(db, 'ns_fts');
  const rows = db.prepare(
    'SELECT source_ref AS ref FROM ns_fts WHERE ns_fts MATCH ? ORDER BY bm25(ns_fts), source_ref',
  ).all(query) as Row[];
  return rows.map(row => String(row.ref));
}

function ranking(dir: string) {
  const path = join(dir, 'ranking.db');
  prepareStore(path);
  const store = new Store(path);
  observe(store, 'a', 'both-alpha', 'alpha alpha beta');
  observe(store, 'a', 'both-beta', 'alpha beta beta');
  observe(store, 'a', 'beta-only', 'beta gamma');
  for (let i = 0; i < 4; i++) observe(store, 'a', `filler-${i}`, 'gamma delta');
  observe(store, 'b', 'mirror', 'alpha beta');

  const db = new DatabaseSync(path);
  const orQuery = 'alpha OR beta';
  const andQuery = 'alpha beta';
  const before = {and: search(db, 'a', andQuery), or: search(db, 'a', orQuery)};
  // Namespace "b" grows with records that only mention "alpha".
  for (let i = 0; i < 50; i++) observe(store, 'b', `crowd-${i}`, 'alpha');
  store.close();
  const crowded = search(db, 'a', orQuery);
  const queried = [...before.and, ...before.or, ...crowded, ...search(db, 'a', 'alpha'), ...search(db, 'a', 'beta')];
  const result = {
    foreign_hits: queried.filter(ref => !ref.startsWith('fixture:a:')).length,
    and_query: before.and,
    shared_b_empty: before.or,
    shared_b_crowded: crowded,
    order_changed_by_other_namespace: JSON.stringify(before.or) !== JSON.stringify(crowded),
    per_namespace_b_crowded: perNamespaceOrder(db, 'a', orQuery),
  };
  db.close();
  return result;
}

function main() {
  const memory = new DatabaseSync(':memory:');
  const runtime = {
    node: process.version,
    sqlite: (memory.prepare('SELECT sqlite_version() AS v').get() as Row).v,
    arch: process.arch,
    fts5: fts5Compiled(memory),
  };
  memory.close();
  if (!runtime.fts5) {
    process.stdout.write(JSON.stringify({runtime}) + '\n');
    process.exitCode = 1;
    return;
  }
  const dir = mkdtempSync(join(tmpdir(), 'cortex-fts5-tx-'));
  try {
    process.stdout.write(JSON.stringify({runtime, ...transactions(dir), bm25: ranking(dir)}) + '\n');
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
}

main();
