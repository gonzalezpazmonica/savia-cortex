import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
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

test('a withdrawal that rolls back leaves no tombstone', () => {
  const path = fresh();
  let store = new Store(path);
  const id = observe(store, 'a', 'rollbackword text');
  assert.throws(() => store.execute(scope, 'revoke', {
    idempotency_key: 'r', record_id: id, expected_version: 9, reason: 'x'}), {code: 'STALE_VERSION'});
  const bundle = store.execute(scope, 'export', {}) as Record<string, unknown>;
  store.close();
  wipe(path);
  store = new Store(path);
  try {
    store.execute(scope, 'restore', bundle);
    assert.equal((store.execute(scope, 'get', {record_id: id}) as Record<string, unknown>).text, 'rollbackword text');
    assert.equal(existsSync(path + '.withdrawn'), false);
  } finally { store.close(); }
});
