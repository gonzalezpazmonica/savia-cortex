// SC-009 with SC-010: a batch writes records, so it keeps the relevance index in step in the same
// transaction, as `observe` and `revoke` do. A read-only store cannot rebuild it. Synthetic data only.
import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { Store } from '../src/store.ts';
import { batchOf, observation, retirement, workspace } from './support/batch.ts';

const scope = {principal: 'fixture', namespace: 'one'};
type Found = {outcome: string; hits: {record_id: string}[]};

// What a reader, which never rebuilds, gets from the index the command left behind.
function read(t: TestContext, database: string, query: string): string[] {
  const store = new Store(database, true);
  t.after(() => store.close());
  return (store.execute(scope, 'find', {query, limit: 50}) as Found).hits.map(hit => hit.record_id).sort();
}

test('a batch leaves the relevance index in step: a read-only find answers with what it loaded', t => {
  const w = workspace(t);
  const loaded = w.ok('batch', batchOf([observation('a', 'harbor lantern'), observation('b', 'harbor tide')]));
  assert.deepEqual(read(t, w.database, 'harbor'), loaded.observe.map(item => item.record_id).sort());
});

test('a batch that retires leaves the relevance index in step: the record is no longer found', t => {
  const w = workspace(t);
  const [old] = w.ok('batch', batchOf([observation('a', 'harbor lantern')])).observe;
  const next = w.ok('batch', batchOf([observation('b', 'harbor beacon')], [retirement(old.record_id)]));
  assert.deepEqual(read(t, w.database, 'harbor'), [next.observe[0].record_id]);
  assert.deepEqual(read(t, w.database, 'lantern'), []);
});

test('a batch that only retires leaves the relevance index in step', t => {
  const w = workspace(t);
  const [a, b] = w.ok('batch', batchOf([observation('a', 'harbor lantern'), observation('b', 'harbor tide')])).observe;
  w.ok('batch', batchOf(undefined, [retirement(a.record_id)]));
  assert.deepEqual(read(t, w.database, 'harbor'), [b.record_id]);
});
