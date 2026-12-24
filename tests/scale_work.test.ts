// Work, not time: the statements an open, a search and a revoke really run must not walk every
// record of the base or of the namespace (docs/research/scale-behaviour.md). Each statement is
// captured as the store prepares it and checked with EXPLAIN QUERY PLAN. Synthetic data only.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test, type TestContext } from 'node:test';
import { Store } from '../src/store.ts';

const A = {principal: 'fixture', namespace: 'a'};
const B = {principal: 'fixture', namespace: 'b'};

function directory(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'cortex-scale-'));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  return join(dir, 'store.sqlite');
}

let key = 0;
function observe(store: Store, scope: typeof A, text: string) {
  return (store.execute(scope, 'observe', {source_ref: 'fixture:scale', observed_at: '2026-12-24T00:00:00Z',
    text, idempotency_key: `k${key++}`}) as {record_id: string}).record_id;
}

function seeded(t: TestContext) {
  const path = directory(t);
  const store = new Store(path);
  const ids = Array.from({length: 30}, (_, i) => observe(store, i % 3 ? A : B, `shared words, note number ${i}`));
  store.close();
  return {path, ids: ids.filter((_, i) => i % 3)};
}

// The plan steps over `records` of every statement prepared while `run` runs.
function plans(run: () => void) {
  const steps: Array<{sql: string; detail: string}> = [];
  const prepare = DatabaseSync.prototype.prepare;
  DatabaseSync.prototype.prepare = function (this: DatabaseSync, sql: string) {
    if (/^\s*(SELECT|WITH|UPDATE|DELETE)/i.test(sql) && /\brecords\b/.test(sql)) {
      const parameters = Array<string>((sql.match(/\?/g) ?? []).length).fill('x');
      for (const row of prepare.call(this, 'EXPLAIN QUERY PLAN ' + sql).all(...parameters)) {
        const detail = String(row.detail);
        if (/^(SCAN|SEARCH) (records|o|rec)\b/.test(detail)) steps.push({sql: sql.replace(/\s+/g, ' '), detail});
      }
    }
    return prepare.call(this, sql);
  };
  try {
    run();
  } finally {
    DatabaseSync.prototype.prepare = prepare;
  }
  return steps;
}

// A step that visits every row of the base (SCAN) or of one namespace (only `namespace=?` bound).
// The partial index of withdrawn rows holds only those, so walking it is not such a step.
function walks(steps: Array<{sql: string; detail: string}>) {
  return steps.filter(({detail}) => !detail.includes('records_withdrawn') &&
    (detail.startsWith('SCAN') || detail.endsWith('(namespace=?)')));
}

test('opening a store does not walk the records', t => {
  const {path} = seeded(t);
  const steps = plans(() => new Store(path).close());
  assert.notEqual(steps.length, 0);
  assert.deepEqual(walks(steps), []);
});

test('an indexed search reads only the candidates of the index', t => {
  const {path} = seeded(t);
  const store = new Store(path);
  t.after(() => store.close());
  let hits: unknown[] = [];
  const steps = plans(() => { hits = (store.execute(A, 'search', {query: 'number 7', limit: 5}) as {hits: unknown[]}).hits; });
  assert.equal(hits.length, 1);
  assert.deepEqual(walks(steps), []);
});

test('a revoke does not walk the records, and its watermark still covers every withdrawal', t => {
  const {path, ids} = seeded(t);
  const store = new Store(path);
  t.after(() => store.close());
  const revoke = (id: string) => store.execute(A, 'revoke',
    {record_id: id, expected_version: 1, reason: 'fixture', idempotency_key: `r-${id}`}) as {watermark: string};
  revoke(ids[0]);
  let watermark = '';
  const steps = plans(() => { watermark = revoke(ids[1]).watermark; });
  assert.deepEqual(walks(steps), []);
  assert.match(watermark, /^2:[0-9a-f]{64}$/);
});

test('a namespace without an index is found and rebuilt, among several', t => {
  const {path} = seeded(t);
  const db = new DatabaseSync(path);
  db.exec('DROP TABLE fts_ns_1; DROP TABLE fts_ns_2');
  db.close();
  const store = new Store(path);
  t.after(() => store.close());
  for (const [scope, expected] of [[A, 20], [B, 10]] as const) {
    assert.equal((store.execute(scope, 'search', {query: 'shared', limit: 50}) as {hits: unknown[]}).hits.length, expected);
  }
  const rebuilt = new DatabaseSync(path, {readOnly: true});
  t.after(() => rebuilt.close());
  assert.equal(rebuilt.prepare("SELECT count(*) AS n FROM sqlite_schema WHERE name IN ('fts_ns_1','fts_ns_2')").get()!.n, 2);
});
