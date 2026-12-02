// Probe the SQLite/FTS5 baseline candidate for G0 with synthetic in-memory data.
// Run: node --experimental-strip-types scripts/probe_sqlite_fts5.ts
// Prints one JSON object. Exits 1 when FTS5 is unavailable in this runtime.
import { DatabaseSync } from 'node:sqlite';

type Row = Record<string, unknown>;

function open(): DatabaseSync {
  return new DatabaseSync(':memory:');
}

function fts5Compiled(db: DatabaseSync): boolean {
  const row = db.prepare(
    "SELECT count(*) AS c FROM pragma_compile_options WHERE compile_options LIKE 'ENABLE_FTS5%'",
  ).get() as Row;
  return row.c === 1;
}

function ids(rows: Row[]): unknown[] {
  return rows.map(row => row.id);
}

// Score of the namespace "a" record when namespace "b" holds `others` matching records.
function sharedTableScore(others: number): number {
  const db = open();
  db.exec('CREATE VIRTUAL TABLE t USING fts5(ns UNINDEXED, id UNINDEXED, body)');
  const insert = db.prepare('INSERT INTO t(ns, id, body) VALUES (?, ?, ?)');
  insert.run('a', 'a1', 'release readiness checklist');
  insert.run('a', 'a2', 'deployment notes');
  for (let i = 0; i < others; i++) insert.run('b', `b${i}`, 'readiness');
  const row = db.prepare(
    "SELECT bm25(t) AS score FROM t WHERE t MATCH 'readiness' AND ns = 'a'",
  ).get() as Row;
  db.close();
  return row.score as number;
}

// Same record in a table that holds only namespace "a".
function perNamespaceScore(): number {
  const db = open();
  db.exec('CREATE VIRTUAL TABLE t_a USING fts5(id UNINDEXED, body)');
  const insert = db.prepare('INSERT INTO t_a(id, body) VALUES (?, ?)');
  insert.run('a1', 'release readiness checklist');
  insert.run('a2', 'deployment notes');
  const row = db.prepare("SELECT bm25(t_a) AS score FROM t_a WHERE t_a MATCH 'readiness'").get() as Row;
  db.close();
  return row.score as number;
}

function main() {
  const db = open();
  const runtime = {
    node: process.version,
    sqlite: (db.prepare('SELECT sqlite_version() AS v').get() as Row).v,
    arch: process.arch,
    fts5: fts5Compiled(db),
  };
  if (!runtime.fts5) {
    process.stdout.write(JSON.stringify({runtime}) + '\n');
    process.exitCode = 1;
    return;
  }

  db.exec('CREATE VIRTUAL TABLE t USING fts5(ns UNINDEXED, id UNINDEXED, body)');
  const insert = db.prepare('INSERT INTO t(ns, id, body) VALUES (?, ?, ?)');
  insert.run('a', 'a1', 'release readiness');
  insert.run('b', 'b1', 'release readiness');
  insert.run('a', 'a2', 'Éxito del despliegue');
  const scoped = db.prepare("SELECT id FROM t WHERE t MATCH ? AND ns = ? ORDER BY rank");
  const scopedMatch = ids(scoped.all('readiness', 'a') as Row[]);
  const unicodeFolding = ids(scoped.all('éxito', 'a') as Row[]);
  db.prepare("DELETE FROM t WHERE ns = 'a' AND id = 'a1'").run();
  const afterDelete = ids(scoped.all('readiness', 'a') as Row[]);
  db.exec("INSERT INTO t(t) VALUES ('integrity-check')");
  db.close();

  const alone = sharedTableScore(0);
  const crowded = sharedTableScore(50);
  const perNamespace = perNamespaceScore();

  process.stdout.write(JSON.stringify({
    runtime,
    scoped_match: scopedMatch,
    unicode_folding: unicodeFolding,
    after_delete: afterDelete,
    integrity_check: 'passed',
    shared_table_bm25: {other_namespace_empty: alone, other_namespace_50: crowded, differs: alone !== crowded},
    per_namespace_bm25_equals_isolated: perNamespace === alone,
  }) + '\n');
}

main();
