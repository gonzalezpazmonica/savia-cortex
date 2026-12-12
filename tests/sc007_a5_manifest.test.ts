import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { CortexError, Store } from '../src/store.ts';

// SC-007 annex A5, slice S1: the export carries a withdrawal manifest (v2) covered by the bundle
// hash; restore verifies it (rules 1 to 3, tests A5-1 to A5-3). Applying it is slice S2.
const scope = {principal: 'a5-s1', namespace: 'a5-s1'};
const time = '2026-12-11T12:00:00.000Z';
const secret = 'zorvex quarterly figure that must leave no trace';
const sha = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');

type Dict = Record<string, any>;
function observe(store: Store, ref: string, text: string): string {
  return (store.execute(scope, 'observe', {source_ref: ref, text, observed_at: time, idempotency_key: ref}) as Dict).record_id;
}
function withdrawn(): {bundle: Dict; source: string; plain: string} {
  const store = new Store(':memory:');
  try {
    const source = observe(store, 'source:s', secret);
    const plain = observe(store, 'source:p', 'kept note');
    const reason = observe(store, 'source:r', 'reason');
    store.execute(scope, 'withdraw', {record_ids: [source], reason_record_id: reason, idempotency_key: 'w'});
    return {bundle: store.execute(scope, 'export', {}) as Dict, source, plain};
  } finally { store.close(); }
}
// Seal a v2 bundle the way export does, so the check under test is the one reached.
function seal(b: Dict): Dict {
  const record_hashes = b.records.map(sha);
  const withdrawal_hashes = b.withdrawals?.map?.(sha);
  const {schema_version, namespace, records, withdrawals} = b;
  return {...b, record_hashes, withdrawal_hashes,
    sha256: sha({schema_version, namespace, records, record_hashes, withdrawals, withdrawal_hashes})};
}
function rejected(bundle: unknown, name: string) {
  const target = new Store(':memory:');
  try {
    assert.throws(() => target.execute(scope, 'restore', bundle), e => e instanceof CortexError && e.code === 'INVALID_BUNDLE', name);
    assert.equal((target.execute(scope, 'export', {}) as Dict).records.length, 0, name + ': nothing restored');
  } finally { target.close(); }
}

test('A5-1: export after a withdrawal is v2 with a manifest of id and revision, and no text', () => {
  const {bundle, source} = withdrawn();
  assert.equal(bundle.schema_version, 2);
  assert.deepEqual(bundle.withdrawals, [{source_id: source, revision: 2}]);
  assert.deepEqual(bundle.withdrawal_hashes, bundle.withdrawals.map(sha));
  assert.equal(JSON.stringify(bundle).includes('zorvex'), false);
  assert.deepEqual(seal(structuredClone(bundle)), bundle);
});

test('A5-1: an export with nothing withdrawn carries an empty manifest, never an omitted one', () => {
  const store = new Store(':memory:');
  try {
    observe(store, 'source:p', 'kept note');
    const bundle = store.execute(scope, 'export', {}) as Dict;
    assert.equal(bundle.schema_version, 2);
    assert.deepEqual(bundle.withdrawals, []);
    assert.deepEqual(bundle.withdrawal_hashes, []);
  } finally { store.close(); }
});

test('A5-1: a source derived from a withdrawn one appears in the manifest too', () => {
  const store = new Store(':memory:');
  try {
    const source = observe(store, 'source:s', secret);
    const derived = observe(store, 'source:d', 'derived conclusion');
    const reason = observe(store, 'source:r', 'reason');
    store.execute(scope, 'claim_add', {
      statement: 'derived conclusion', threshold: 1, idempotency_key: 'c', statement_from: [source],
      support: [{record_id: source, group: 'g1'}, {record_id: derived, group: 'g2', derived_from: source}],
    });
    store.execute(scope, 'withdraw', {record_ids: [source], reason_record_id: reason, idempotency_key: 'w'});
    const bundle = store.execute(scope, 'export', {}) as Dict;
    assert.deepEqual(bundle.withdrawals.map((w: Dict) => w.source_id).sort(), [source, derived].sort());
    assert.equal(JSON.stringify(bundle).includes('derived conclusion'), false);
  } finally { store.close(); }
});

test('A5-2: a tampered or dropped manifest is INVALID_BUNDLE and restores nothing', () => {
  const {bundle, source} = withdrawn();
  const clone = () => structuredClone(bundle);
  rejected((() => { const b = clone(); b.withdrawals[0].source_id = 'other'; return b; })(), 'entry altered, seal kept');
  rejected((() => { const b = clone(); b.withdrawals[0].revision = 1; return b; })(), 'revision altered, seal kept');
  rejected((() => { const b = clone(); b.withdrawals = []; return b; })(), 'entry dropped, seal kept');
  rejected((() => { const b = clone(); delete b.withdrawals; return b; })(), 'manifest absent');
  rejected((() => { const b = clone(); delete b.withdrawal_hashes; return b; })(), 'manifest hashes absent');
  rejected((() => { const b = clone(); b.withdrawal_hashes = [sha('x')]; return b; })(), 'manifest hash altered');
  rejected((() => { const b: Dict = clone(); delete b.withdrawals; return seal(b); })(), 'manifest dropped and resealed');
  rejected((() => { const b = clone(); b.withdrawals = 'x'; return b; })(), 'manifest not a list');
  rejected((() => { const b = clone(); b.withdrawals = [{source_id: source, revision: 2, text: secret}]; return seal(b); })(), 'extra key');
  rejected((() => { const b = clone(); b.withdrawals = [b.withdrawals[0], b.withdrawals[0]]; return seal(b); })(), 'duplicate entry');
  rejected((() => { const b = clone(); b.withdrawals = [{source_id: source, revision: '2'}]; return seal(b); })(), 'revision not an integer');
});

test('A5-3: an entry for an absent record, or a revision above the record\'s, is INVALID_BUNDLE', () => {
  const {bundle, source} = withdrawn();
  const absent = structuredClone(bundle);
  absent.withdrawals = [{source_id: 'not-in-the-bundle', revision: 2}];
  rejected(seal(absent), 'absent record');
  const above = structuredClone(bundle);
  above.withdrawals = [{source_id: source, revision: 3}];
  rejected(seal(above), 'revision above');
  // Positive control: the same bundle, sealed and unaltered, restores. Without it the rejections above
  // would also pass on a restore that refuses every v2 bundle (review r1, P2-1).
  const control = new Store(':memory:');
  try {
    assert.deepEqual(control.execute(scope, 'restore', seal(structuredClone(bundle))), {restored: 3});
  } finally { control.close(); }
});

test('A5-2: the bundle sha256 covers the manifest (entries reordered, hashes recomputed, seal kept)', () => {
  const store = new Store(':memory:');
  let bundle: Dict;
  try {
    const first = observe(store, 'source:a', secret);
    const second = observe(store, 'source:b', secret + ' two');
    const reason = observe(store, 'source:r', 'reason');
    store.execute(scope, 'withdraw', {record_ids: [first, second], reason_record_id: reason, idempotency_key: 'w2'});
    bundle = store.execute(scope, 'export', {}) as Dict;
  } finally { store.close(); }
  assert.equal(bundle.withdrawals.length, 2);
  // Every other check passes: shape, records and hashes agree. Only the seal over the manifest differs.
  const b = structuredClone(bundle);
  b.withdrawals.reverse();
  b.withdrawal_hashes = b.withdrawals.map(sha);
  rejected(b, 'manifest changed under an unchanged seal');
});

test('A5 review r1 P2-5: a record in version 2 that the manifest does not list is INVALID_BUNDLE', () => {
  const {bundle} = withdrawn();
  const b = structuredClone(bundle);
  b.withdrawals = [];
  b.withdrawal_hashes = [];
  rejected(seal(b), 'withdrawn record missing from the manifest');
});

test('v2 round trip: restore accepts a sealed v2 bundle and a later export is identical', () => {
  const {bundle, source, plain} = withdrawn();
  const target = new Store(':memory:');
  try {
    assert.deepEqual(target.execute(scope, 'restore', bundle), {restored: 3});
    assert.equal((target.execute(scope, 'get', {record_id: source}) as Dict).text, null);
    assert.equal((target.execute(scope, 'get', {record_id: plain}) as Dict).text, 'kept note');
    assert.deepEqual(target.execute(scope, 'export', {}), bundle);
  } finally { target.close(); }
});

test('rule 3: a v1 bundle is still accepted, and any other version is rejected', () => {
  const {bundle} = withdrawn();
  const v1: Dict = {schema_version: 1, namespace: bundle.namespace, records: bundle.records};
  v1.record_hashes = v1.records.map(sha);
  v1.sha256 = sha({schema_version: 1, namespace: v1.namespace, records: v1.records, record_hashes: v1.record_hashes});
  const target = new Store(':memory:');
  try {
    assert.deepEqual(target.execute(scope, 'restore', v1), {restored: 3});
  } finally { target.close(); }
  for (const version of [0, 3, '2', null]) rejected(seal({...bundle, schema_version: version}), 'version ' + version);
  rejected({...v1, withdrawals: [], withdrawal_hashes: []}, 'v1 carrying a manifest');
});
