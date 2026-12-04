// SC-006 G1: one FTS5 index per namespace. Namespace filtering precedes scoring and counts.
// Synthetic data only; every store lives in memory or in a temporary directory.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test, type TestContext } from 'node:test';
import { indexTable } from '../src/fts.ts';
import { CortexError, Store } from '../src/store.ts';

type Scope = { principal: string; namespace: string };
type Hit = { record_id: string; version: number; source_ref: string; observed_at: string };
type Result = { hits: Hit[]; truncated: boolean };

const A: Scope = {principal: 'fixture', namespace: 'a'};
const B: Scope = {principal: 'fixture', namespace: 'b'};

function memory(t: TestContext) {
  const store = new Store(':memory:');
  t.after(() => store.close());
  return store;
}

function raw(store: Store): DatabaseSync {
  return (store as unknown as {db: DatabaseSync}).db;
}

let key = 0;
function observe(store: Store, scope: Scope, text: string) {
  return (store.execute(scope, 'observe', {
    source_ref: `fixture:${scope.namespace}`, observed_at: '2026-11-30T09:00:00Z', text,
    idempotency_key: `k${key++}`,
  }) as {record_id: string}).record_id;
}

function search(store: Store, scope: Scope, query: string, limit = 50) {
  return store.execute(scope, 'search', {query, limit}) as Result;
}

function ids(store: Store, scope: Scope, query: string, limit = 50) {
  return search(store, scope, query, limit).hits.map(hit => hit.record_id);
}

// The matching rule of main, evaluated directly on the canonical records table.
function reference(store: Store, scope: Scope, query: string, limit = 50): Result {
  const rows = raw(store).prepare(`
    SELECT id AS record_id, version, source_ref, observed_at FROM records
    WHERE namespace=? AND withdrawn_at IS NULL AND instr(lower(text),lower(?))>0
    ORDER BY recorded_at DESC, id ASC LIMIT ?
  `).all(scope.namespace, query, limit + 1) as Hit[];
  return {hits: rows.slice(0, limit), truncated: rows.length > limit};
}

function plain(result: Result) {
  return {hits: result.hits.map(hit => ({...hit})), truncated: result.truncated};
}

function bm25Of(store: Store, scope: Scope, recordId: string, phrase: string): number {
  const db = raw(store);
  const table = indexTable(db, scope.namespace);
  assert.ok(table, 'namespace has no index');
  const {rowid} = db.prepare('SELECT rowid FROM records WHERE namespace=? AND id=?')
    .get(scope.namespace, recordId) as {rowid: number};
  const row = db.prepare(`SELECT bm25(${table}) AS score FROM ${table} WHERE ${table} MATCH ? AND rowid=?`)
    .get(phrase, rowid) as {score: number} | undefined;
  assert.ok(row, 'record is not in its namespace index');
  return row.score;
}

test('bm25 of a namespace A record is identical with 0 and with 50 matching records in B', t => {
  const store = memory(t);
  const target = observe(store, A, 'release readiness checklist');
  observe(store, A, 'deployment notes');
  const alone = bm25Of(store, A, target, '"readiness"');
  const before = plain(search(store, A, 'readiness'));
  for (let i = 0; i < 50; i++) observe(store, B, 'readiness');
  const crowded = bm25Of(store, A, target, '"readiness"');
  assert.ok(Number.isFinite(alone) && alone < 0, String(alone));
  assert.equal(Object.is(crowded, alone), true, `bm25 leaked across namespaces: ${alone} -> ${crowded}`);
  assert.deepEqual(plain(search(store, A, 'readiness')), before);
  assert.equal(search(store, B, 'readiness', 50).truncated, false);
  assert.equal(search(store, B, 'readiness', 49).truncated, true);
});

test('identical text in two namespaces: each scope sees and counts only its own records', t => {
  const store = memory(t);
  const mine = [observe(store, A, 'shared needle text'), observe(store, A, 'shared needle text')];
  const theirs = [0, 1, 2].map(() => observe(store, B, 'shared needle text'));
  // Indexed path (3+ characters) and short-query scan path (fewer than 3).
  for (const query of ['needle', 'SHARED NEEDLE', 'ne']) {
    assert.deepEqual(plain(search(store, A, query, 2)), plain(reference(store, A, query, 2)), query);
    assert.deepEqual(ids(store, A, query, 2).sort(), [...mine].sort(), query);
    assert.equal(search(store, A, query, 2).truncated, false, query);
    assert.equal(search(store, A, query, 1).truncated, true, query);
    assert.deepEqual(ids(store, B, query, 3).sort(), [...theirs].sort(), query);
    assert.equal(search(store, B, query, 3).truncated, false, query);
    assert.equal(search(store, B, query, 2).truncated, true, query);
  }
  const db = raw(store);
  const tableA = indexTable(db, 'a');
  const tableB = indexTable(db, 'b');
  assert.ok(tableA && tableB);
  assert.notEqual(tableA, tableB);
  assert.match(tableA, /^fts_ns_\d+$/);
  const count = (table: string) => (db.prepare(`SELECT count(*) AS c FROM ${table}`).get() as {c: number}).c;
  assert.deepEqual([count(tableA), count(tableB)], [2, 3]);
  assert.deepEqual(search(store, {...A, namespace: 'c'}, 'needle'), {hits: [], truncated: false});
});

test('the user query is never read as FTS5 syntax', t => {
  const store = memory(t);
  const texts = {
    quoted: 'say "hi" now', near: 'NEAR(alpha beta)', apart: 'alpha gamma beta',
    star: 'prefix* stays', colon: 'text:value pair', paren: '(grouped) words',
    boolean: 'left AND right', caret: '^anchor here', minus: 'keep -this',
    unbalanced: 'open "quote only',
  };
  const id: Record<string, string> = {};
  for (const [name, text] of Object.entries(texts)) id[name] = observe(store, A, text);
  const cases: [string, string[]][] = [
    ['"hi"', [id.quoted]], ['NEAR(alpha beta)', [id.near]], ['alpha beta', [id.near]],
    ['NEAR(alpha', [id.near]], ['prefix*', [id.star]], ['pre*', []], ['fix*', [id.star]], ['text:value', [id.colon]],
    ['text:', [id.colon]], ['(grouped)', [id.paren]], ['(grouped', [id.paren]], ['left AND right', [id.boolean]],
    ['left right', []], ['^anchor', [id.caret]], ['-this', [id.minus]], ['"quote', [id.unbalanced]],
    ['alpha OR beta', []], ['NOT', []], ['"""', []], ['"""""', []], ["' OR 1=1 --", []], ['*', [id.star]],
  ];
  for (const [query, expected] of cases) {
    assert.deepEqual(ids(store, A, query).sort(), [...expected].sort(), query);
    assert.deepEqual(plain(search(store, A, query)), plain(reference(store, A, query)), query);
  }
});

test('indexed search keeps main matching: substring, ASCII-only case folding, withdrawn excluded', t => {
  const store = memory(t);
  const corpus = [
    'Release Readiness', 'Église de la ville', 'año nuevo', 'STRASSE und straße', 'KELVIN K sign',
    'İstanbul notes', 'emoji 😀 smile', 'tab\tseparated', 'line\nbreak', 'x'.repeat(40), 'trailing space ',
  ];
  for (const text of corpus) observe(store, A, text);
  const gone = observe(store, A, 'withdrawn readiness');
  store.execute(A, 'revoke', {record_id: gone, expected_version: 1, reason: 'fixture', idempotency_key: 'r'});
  const queries = [
    'adin', 'RELEASE READ', 'readiness!', 'readiness', 'église', 'ÉGLISE', 'Église', 'AÑO', 'Añ', 'año',
    'straße', 'STRASSE', 'strasse', 'K s', 'k s', 'İst', 'ist', '😀 s', '😀', 'b\tsep', 'e\nb',
    'xxx', 'x'.repeat(40), 'x'.repeat(41), 'ce ', 'e d', 'withdrawn',
  ];
  for (const query of queries) {
    for (const limit of [1, 50]) {
      assert.deepEqual(plain(search(store, A, query, limit)), plain(reference(store, A, query, limit)),
        `${JSON.stringify(query)} limit ${limit}`);
    }
  }
  assert.deepEqual(ids(store, A, 'église'), []);
  assert.equal(ids(store, A, 'ÉGLISE').length, 1);
  assert.deepEqual(ids(store, A, 'withdrawn'), []);
});

test('a runtime without FTS5 fails with UNAVAILABLE at open, in write and read-only mode', t => {
  const dir = mkdtempSync(join(tmpdir(), 'cortex-nofts-'));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  const database = join(dir, 'store.sqlite');
  new Store(database).close();
  const prepare = DatabaseSync.prototype.prepare;
  let probed = 0;
  // Simulate a SQLite build without the FTS5 module: its SQL functions and tables do not exist.
  DatabaseSync.prototype.prepare = function (this: DatabaseSync, sql: string) {
    if (/fts5/i.test(sql)) {
      probed++;
      throw Object.assign(new Error('no such function: fts5_source_id'), {code: 'ERR_SQLITE_ERROR'});
    }
    return prepare.call(this, sql);
  } as typeof prepare;
  try {
    for (const path of [database, join(dir, 'fresh.sqlite')]) {
      for (const readOnly of path === database ? [false, true] : [false]) {
        assert.throws(() => new Store(path, readOnly),
          error => error instanceof CortexError && error.code === 'UNAVAILABLE', `${path} ${readOnly}`);
      }
    }
  } finally {
    DatabaseSync.prototype.prepare = prepare;
  }
  assert.ok(probed >= 3, String(probed));
  const fresh = new DatabaseSync(join(dir, 'fresh.sqlite'));
  try {
    assert.deepEqual(fresh.prepare('SELECT name FROM sqlite_schema').all(), []);
  } finally {
    fresh.close();
  }
  const store = new Store(database, true);
  try {
    assert.deepEqual(search(store, A, 'anything'), {hits: [], truncated: false});
  } finally {
    store.close();
  }
});
