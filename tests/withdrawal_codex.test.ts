import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { Store } from '../src/store.ts';

const scope = {principal: 'codex-withdrawal-test', namespace: 'withdrawal-codex'};
const time = '2026-10-23T12:00:00.000Z';
const secret = 'private source text must stay withdrawn';

function observe(store: Store, source_ref: string, text: string, key: string) {
  return store.execute(scope, 'observe', {source_ref, text, observed_at: time, idempotency_key: key}) as
    {record_id: string; version: number};
}

function withdraw(store: Store, sourceId: string, reasonId: string) {
  return store.execute(scope, 'withdraw', {
    record_ids: [sourceId], reason_record_id: reasonId, idempotency_key: `withdraw-${sourceId}`,
  });
}

function setup(t: {after: (fn: () => void) => void}, options = {}) {
  const store = new Store(':memory:', false, undefined, undefined, options);
  t.after(() => store.close());
  const source = observe(store, 'source:codex', secret, 'source');
  const reason = observe(store, 'source:reason', 'withdrawal reason', 'reason');
  return {store, source, reason};
}

function restoreStaleBundle(t: {after: (fn: () => void) => void}) {
  const source = new Store(':memory:');
  const retiredCopy = new Store(':memory:');
  t.after(() => source.close());
  t.after(() => retiredCopy.close());
  const record = observe(source, 'source:codex', secret, 'source');
  const staleBundle = source.execute(scope, 'export', {}) as Record<string, unknown>;
  const reason = observe(source, 'source:reason', 'withdrawal reason', 'reason');

  withdraw(source, record.record_id, reason.record_id);
  assert.deepEqual(retiredCopy.execute(scope, 'restore', staleBundle), {restored: 1});
  return {retiredCopy, record};
}

const outOfScopeA5 = {skip: 'out of scope, declared: SC-007 A5, section "Fuera de alcance" (a bundle exported before a withdrawal and restored into a new instance that has not learned that withdrawal; "a bundle cannot carry a fact that happened after it was written"). Kept as written by Codex, not claimed.'};

test('a pre-withdrawal export cannot restore a retired source as searchable', outOfScopeA5, t => {
  const {retiredCopy} = restoreStaleBundle(t);
  assert.equal((retiredCopy.execute(scope, 'search', {query: 'private source', limit: 10}) as any).hits.length, 0,
    'restoring an older bundle must not make retired text searchable');
});

test('a pre-withdrawal export cannot restore a retired source as readable with get', outOfScopeA5, t => {
  const {retiredCopy, record} = restoreStaleBundle(t);
  assert.equal((retiredCopy.execute(scope, 'get', {record_id: record.record_id}) as any).text, null,
    'restoring an older bundle must not make retired text readable');
});

test('an interrupted withdrawal is hidden immediately from get, search and export', t => {
  const {store, source, reason} = setup(t, {
    afterWithdrawalRecorded: () => { throw new Error('injected interruption after withdrawal commit'); },
  });
  assert.throws(() => withdraw(store, source.record_id, reason.record_id), /injected interruption/);

  const record = store.execute(scope, 'get', {record_id: source.record_id}) as any;
  assert.equal(record.version, 2);
  assert.equal(record.text, null);
  assert.deepEqual((store.execute(scope, 'search', {query: 'private source', limit: 10}) as any).hits, []);
  const exported = store.execute(scope, 'export', {}) as any;
  assert.equal(exported.records.find((row: any) => row.id === source.record_id).text, null);
  assert.equal(JSON.stringify(exported).includes(secret), false);
});

test('recompute and restart cannot restore a pending claim or its text after interrupted withdrawal', t => {
  const dir = mkdtempSync(join(tmpdir(), 'cortex-codex-withdrawal-'));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  const path = join(dir, 'store.sqlite');
  let store = new Store(path, false, undefined, undefined, {
    afterWithdrawalRecorded: () => { throw new Error('injected interruption after withdrawal commit'); },
  });
  t.after(() => store.close());
  const source = observe(store, 'source:codex', secret, 'source');
  const reason = observe(store, 'source:reason', 'withdrawal reason', 'reason');
  const conclusion = observe(store, 'source:conclusion', 'interrupted derived conclusion', 'conclusion');
  const claim = store.execute(scope, 'claim_add', {
    statement: 'interrupted derived conclusion', threshold: 1,
    support: [
      {record_id: source.record_id, group: 'codex-origin'},
      {record_id: conclusion.record_id, group: 'codex-group', derived_from: source.record_id},
    ],
    statement_from: [source.record_id], idempotency_key: 'interrupted-claim',
  }) as any;
  assert.throws(() => withdraw(store, source.record_id, reason.record_id), /injected interruption/);
  store.close();
  store = new Store(path);

  assert.deepEqual(store.execute(scope, 'claim_view', {claim_id: claim.claim_id, view: 'status'}),
    {claim_id: claim.claim_id, state: 'denied'});
  assert.deepEqual(store.execute(scope, 'recompute', {}), {recomputed: 1});
  const record = store.execute(scope, 'get', {record_id: source.record_id}) as any;
  assert.equal(record.text, null);
  assert.deepEqual((store.execute(scope, 'search', {query: 'private source', limit: 10}) as any).hits, []);
  const view = store.execute(scope, 'claim_view', {claim_id: claim.claim_id, view: 'status'}) as any;
  assert.equal(JSON.stringify(view).includes('interrupted derived conclusion'), false);
});

test('claim views and later exports omit a withdrawn source and its derived conclusion', t => {
  const {store, source, reason} = setup(t);
  const conclusion = observe(store, 'source:conclusion', 'derived conclusion must stay private', 'conclusion');
  const claim = store.execute(scope, 'claim_add', {
    statement: 'derived conclusion must stay private', threshold: 1,
    support: [
      {record_id: source.record_id, group: 'codex-origin'},
      {record_id: conclusion.record_id, group: 'codex-group', derived_from: source.record_id},
    ],
    statement_from: [source.record_id], idempotency_key: 'claim-derived',
  }) as any;

  withdraw(store, source.record_id, reason.record_id);

  for (const view of ['status', 'context', 'citations', 'explanation']) {
    const served = store.execute(scope, 'claim_view', {claim_id: claim.claim_id, view}) as any;
    assert.equal(JSON.stringify(served).includes(secret), false, `${view} must not expose withdrawn source text`);
    assert.equal(JSON.stringify(served).includes('derived conclusion must stay private'), false,
      `${view} must not expose a conclusion derived from withdrawn evidence`);
  }
  const exported = store.execute(scope, 'export', {}) as any;
  assert.equal(JSON.stringify(exported).includes(secret), false);
  assert.equal(JSON.stringify(exported).includes('derived conclusion must stay private'), false);
  assert.deepEqual((store.execute(scope, 'search', {query: 'derived conclusion', limit: 10}) as any).hits, []);
});

test('a later export restores only the withdrawn representation', t => {
  const {store, source, reason} = setup(t);
  withdraw(store, source.record_id, reason.record_id);
  const bundle = store.execute(scope, 'export', {}) as any;
  const row = bundle.records.find((item: any) => item.id === source.record_id);
  assert.equal(row.version, 2);
  assert.equal(row.text, null);

  const restored = new Store(':memory:');
  t.after(() => restored.close());
  assert.deepEqual(restored.execute(scope, 'restore', bundle), {restored: 2});
  assert.equal((restored.execute(scope, 'get', {record_id: source.record_id}) as any).text, null);
  assert.deepEqual((restored.execute(scope, 'search', {query: 'private source', limit: 10}) as any).hits, []);
});
