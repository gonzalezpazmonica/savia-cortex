// SC-009 and SC-010: a write that maintains the relevance index must not lock readers out before its
// COMMIT. Once a transaction outgrows the page cache SQLite spills and takes the exclusive lock, and
// every reader waits for the whole rebuild of the index. The probe is a second connection that tries to
// read, without waiting, right before the writer issues COMMIT: no timing and no load involved.
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test, type TestContext } from 'node:test';
import { Store } from '../src/store.ts';

const scope = {principal: 'fixture', namespace: 'one'};
const NOTES = 200;
// Distinct words, so that the two indexes of the namespace are well past the 2 MB page cache.
const text = (i: number) => Array.from({length: 1500}, (_, w) => `w${i}x${w}`).join(' ');

function workspace(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'cortex-readers-'));
  const state = process.env.CORTEX_STATE_DIR;
  process.env.CORTEX_STATE_DIR = join(dir, 'state');
  t.after(() => {
    if (state === undefined) delete process.env.CORTEX_STATE_DIR;
    else process.env.CORTEX_STATE_DIR = state;
    rmSync(dir, {recursive: true, force: true});
  });
  return join(dir, 'cortex.sqlite');
}

function seed(store: Store) {
  return Array.from({length: NOTES}, (_, i) => (store.execute(scope, 'observe', {source_ref: `doc-${i}`,
    observed_at: '2026-12-24T00:00:00Z', text: text(i), idempotency_key: `k${i}`}) as {record_id: string}).record_id);
}

// What a reader in another connection gets just before each COMMIT while `write` runs.
function readBeforeCommit(path: string, write: () => void): string[] {
  const exec = DatabaseSync.prototype.exec;
  const seen: string[] = [];
  DatabaseSync.prototype.exec = function (this: DatabaseSync, sql: string) {
    if (sql === 'COMMIT' && this.isTransaction) {
      const reader = new DatabaseSync(path, {readOnly: true, timeout: 0});
      try {
        reader.prepare('SELECT count(*) FROM sqlite_schema').get();
        seen.push('OK');
      } catch (error) {
        seen.push((error as Error).message);
      } finally {
        reader.close();
      }
    }
    return exec.call(this, sql);
  };
  try {
    write();
  } finally {
    DatabaseSync.prototype.exec = exec;
  }
  return seen;
}

function assertReadable(seen: string[]) {
  assert.ok(seen.length > 0, 'the write committed nothing');
  assert.deepEqual(seen.filter(outcome => outcome !== 'OK'), []);
}

// A seeded store whose first note has 20 notes derived from it, so retiring it rebuilds the index.
function derivedCase(t: TestContext) {
  const path = workspace(t);
  const store = new Store(path);
  t.after(() => store.close());
  const ids = seed(store);
  store.execute(scope, 'claim_add', {statement: 'a synthetic conclusion', idempotency_key: 'claim',
    support: [{record_id: ids[0]}, ...ids.slice(1, 21).map(record_id => ({record_id, derived_from: ids[0]}))]});
  return {path, store, ids};
}

test('readers keep reading while revoke erases derived records', t => {
  const {path, store, ids} = derivedCase(t);
  assertReadable(readBeforeCommit(path, () => store.execute(scope, 'revoke',
    {record_id: ids[0], expected_version: 1, reason: 'synthetic', idempotency_key: 'r'})));
});

test('readers keep reading while withdraw erases derived records', t => {
  const {path, store, ids} = derivedCase(t);
  assertReadable(readBeforeCommit(path, () => store.execute(scope, 'withdraw',
    {record_ids: [ids[0]], reason_record_id: ids[NOTES - 1], idempotency_key: 'w'})));
});

test('readers keep reading while recompute settles what a bounded withdraw left, index rebuilt', t => {
  const path = workspace(t);
  const seeding = new Store(path);
  const ids = seed(seeding);
  seeding.execute(scope, 'claim_add', {statement: 'a synthetic conclusion', idempotency_key: 'claim',
    support: [{record_id: ids[0]}, ...ids.slice(1, 21).map(record_id => ({record_id, derived_from: ids[0]}))]});
  seeding.close();
  // Past the traversal bound `withdraw` erases only the named record; the next recompute does the rest.
  const store = new Store(path, false, undefined, undefined, {traversalBound: 1, afterWithdrawalRecorded: () => {
    throw new Error('interrupted');
  }});
  t.after(() => store.close());
  assert.throws(() => store.execute(scope, 'withdraw',
    {record_ids: [ids[0]], reason_record_id: ids[NOTES - 1], idempotency_key: 'w'}), /interrupted/);
  // The withdrawal already took the derived notes out of the index: what recompute has left is small
  // unless something else changed the base since, and then it builds the index again.
  const other = new DatabaseSync(path);
  other.exec('DELETE FROM relevance_synced');
  other.close();
  assertReadable(readBeforeCommit(path, () => store.execute(scope, 'recompute', {})));
});

test('readers keep reading while find rebuilds an index that no longer matches', t => {
  const path = workspace(t);
  const store = new Store(path);
  t.after(() => store.close());
  seed(store);
  const other = new DatabaseSync(path);
  other.exec('DELETE FROM relevance_synced');
  other.close();
  assertReadable(readBeforeCommit(path, () => store.execute(scope, 'find', {query: 'w1x1', limit: 1})));
});

test('readers keep reading while the first open builds the index of an existing base', t => {
  const path = workspace(t);
  const store = new Store(path);
  seed(store);
  store.close();
  const older = new DatabaseSync(path);
  older.exec('DELETE FROM relevance_synced');
  older.close();
  assertReadable(readBeforeCommit(path, () => new Store(path).close()));
});

test('readers keep reading while restore writes the records and builds the index', t => {
  const source = workspace(t);
  const from = new Store(source);
  seed(from);
  const bundle = from.execute(scope, 'export', {}) as {watermark: string};
  from.close();
  const target = source + '.copy';
  const ledger = new DatabaseSync(target);
  ledger.close();
  // The gate of restore asks for the ledger of the source and the watermark it reached.
  writeFileSync(target + '.withdrawn', readFileSync(source + '.withdrawn'));
  const watermark = process.env.CORTEX_WITHDRAWAL_WATERMARK;
  process.env.CORTEX_WITHDRAWAL_WATERMARK = bundle.watermark;
  t.after(() => {
    if (watermark === undefined) delete process.env.CORTEX_WITHDRAWAL_WATERMARK;
    else process.env.CORTEX_WITHDRAWAL_WATERMARK = watermark;
  });
  const store = new Store(target, false, undefined, undefined, {exclusive: true});
  t.after(() => store.close());
  assertReadable(readBeforeCommit(target, () => store.execute(scope, 'restore', bundle)));
});
