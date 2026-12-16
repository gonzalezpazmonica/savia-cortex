import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { Store } from '../src/store.ts';

// Review fix (aud2-cortex-main2, P1): a bundle exported BEFORE a withdrawal must not bring the
// withdrawn text back when it is restored into a fresh base at the same location.
const dirs: string[] = [];
after(() => { for (const dir of dirs) rmSync(dir, {recursive: true, force: true}); });
const scope = {principal: 'p', namespace: 'ns'};
const AT = '2026-01-01T00:00:00Z';

function fresh(): string {
  const dir = mkdtempSync(join(tmpdir(), 'cortex-ledger-'));
  dirs.push(dir);
  return join(dir, 'a.db');
}
function wipe(path: string) {
  for (const suffix of ['', '-wal', '-shm', '-journal']) rmSync(path + suffix, {force: true});
}
const observe = (s: Store, k: string, text: string) => (s.execute(scope, 'observe', {
  idempotency_key: k, source_ref: 'fixture:' + k, observed_at: AT, text}) as {record_id: string}).record_id;

test('restore of a bundle exported before a revoke does not resurrect the text', () => {
  const path = fresh();
  let store = new Store(path);
  const gone = observe(store, 'a', 'quillfane secret text');
  const kept = observe(store, 'b', 'plain kept text');
  const bundle = store.execute(scope, 'export', {}) as Record<string, unknown>;
  store.execute(scope, 'revoke', {idempotency_key: 'r', record_id: gone, expected_version: 1, reason: 'x'});
  store.close();
  wipe(path);
  store = new Store(path);
  try {
    assert.deepEqual(store.execute(scope, 'restore', bundle), {restored: 2});
    const row = store.execute(scope, 'get', {record_id: gone}) as Record<string, unknown>;
    assert.equal(row.text, null);
    assert.equal(row.version, 2);
    assert.deepEqual((store.execute(scope, 'search', {query: 'quillfane', limit: 5}) as {hits: unknown[]}).hits, []);
    assert.equal((store.execute(scope, 'get', {record_id: kept}) as Record<string, unknown>).text, 'plain kept text');
  } finally { store.close(); }
});

test('restore fails closed when the ledger file is gone', () => {
  const path = fresh();
  const store = new Store(path);
  try {
    const bundle = store.execute(scope, 'export', {}) as Record<string, unknown>;
    rmSync(path + '.withdrawn');
    assert.throws(() => store.execute(scope, 'restore', bundle), {code: 'UNAVAILABLE'});
    assert.equal((store.execute(scope, 'search', {query: 'x', limit: 5}) as {hits: unknown[]}).hits.length, 0);
  } finally { store.close(); }
});

test('a withdrawal whose COMMIT-time ledger write fails rolls back and keeps the text', () => {
  const path = fresh();
  const store = new Store(path);
  try {
    const id = observe(store, 'a', 'rollbackword text');
    // Make the ledger unwritable: a directory in its place makes appendFileSync throw.
    rmSync(path + '.withdrawn');
    mkdirSync(path + '.withdrawn');
    assert.throws(() => store.execute(scope, 'revoke', {
      idempotency_key: 'r', record_id: id, expected_version: 1, reason: 'x'}));
    const row = store.execute(scope, 'get', {record_id: id}) as Record<string, unknown>;
    assert.equal(row.text, 'rollbackword text');
    assert.equal(row.version, 1);
  } finally { store.close(); }
});
