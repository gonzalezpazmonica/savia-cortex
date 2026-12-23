import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { Store } from '../src/store.ts';
import {
  assertNoNetworkAttempts, denyNetwork, OBSERVED_AT, scope, SOURCES, STATEMENT, type SourceKey,
} from './fixtures/sc007_a1_scene.ts';
import { ledgeredTarget } from './support/restore_gate.ts';

// SC-007 annex A1, tests A1-1 to A1-12 and the review fixes, on the synthetic founding scene.
// No model, no network, no vector index, no provider: only the SC-006 store.
denyNetwork();
after(assertNoNetworkAttempts);

type Dict = Record<string, any>;
const dirs: string[] = [];
after(() => { for (const dir of dirs) rmSync(dir, {recursive: true, force: true}); });
function dbPath(): string {
  const dir = mkdtempSync(join(tmpdir(), 'cortex-a1-'));
  dirs.push(dir);
  return join(dir, 'a1.db');
}

let counter = 0;
const key = () => 'k-' + (++counter);

class World {
  store: Store;
  readonly path: string;
  readonly ids = {} as Record<SourceKey, string>;
  constructor(path = dbPath(), options?: Dict) {
    this.path = path;
    this.store = new Store(path, false, undefined, undefined, options as never);
  }
  run(op: string, input: Dict = {}): Dict {
    return this.store.execute(scope, op as never, input) as Dict;
  }
  observe(...names: SourceKey[]) {
    for (const name of names) {
      this.ids[name] = this.run('observe', {
        idempotency_key: key(), source_ref: 'fixture:' + name, observed_at: OBSERVED_AT, text: SOURCES[name].text,
      }).record_id;
    }
  }
  claim(spec: {threshold?: number; support?: Dict[]; contradiction?: Dict[]}): string {
    const input: Dict = {idempotency_key: key(), statement: STATEMENT, ...spec};
    return this.run('claim_add', input).claim_id;
  }
  ref(name: SourceKey, extra: Dict = {}) {
    return {record_id: this.ids[name], ...(SOURCES[name].group ? {group: SOURCES[name].group} : {}), ...extra};
  }
  view(claim_id: string, view = 'status'): Dict {
    return this.run('claim_view', {claim_id, view});
  }
  withdraw(reason: SourceKey, target: Dict): Dict {
    return this.run('withdraw', {idempotency_key: key(), reason_record_id: this.ids[reason], ...target});
  }
  ids_of(...names: SourceKey[]) { return names.map(n => this.ids[n]); }
  reopen() {
    this.store.close();
    this.store = new Store(this.path);
  }
}

function world(t: {after: (fn: () => void) => void}, path?: string, options?: Dict) {
  const w = new World(path, options);
  t.after(() => { try { w.store.close(); } catch { /* already closed */ } });
  return w;
}

// What the slice serves about a claim and the namespace, as one string. SC-006 keeps a
// withdrawal marker (the id, no text) in the export, so the export is checked with ids blanked.
function everything(w: World, claim: string, queries: string[]): string {
  const bundle = w.run('export');
  const served: unknown[] = [bundle.records.map((r: Dict) => ({...r, id: ''}))];
  for (const view of ['status', 'context', 'explanation', 'citations']) served.push(w.view(claim, view));
  for (const query of queries) served.push(w.run('search', {query, limit: 50}));
  return JSON.stringify(served);
}
function assertAbsent(served: string, names: SourceKey[], ids: string[]) {
  for (const name of names) {
    assert.equal(served.includes(SOURCES[name].token), false, `${name} text token served`);
    assert.equal(served.includes(SOURCES[name].text), false, `${name} text served`);
  }
  for (const id of ids) assert.equal(served.includes(id), false, 'withdrawn source id served');
}
const TOKENS = ['zorvex', 'warm cache', 'sample pipeline', 'drop'];

test('A1-1: S1 and S2 in the same group count as one group', t => {
  const w = world(t);
  w.observe('S1', 'S2');
  const claim = w.claim({support: [w.ref('S1'), w.ref('S2')]});
  const status = w.view(claim);
  assert.equal(status.support.count, 1);
  assert.deepEqual(status.support.groups, ['G-A']);
  assert.equal(status.state, 'current');
});

test('A1-2: two groups, withdraw one, threshold 1: stays current with the remaining group', t => {
  const w = world(t);
  w.observe('S1', 'S3', 'S4');
  const claim = w.claim({threshold: 1, support: [w.ref('S1'), w.ref('S4')]});
  assert.equal(w.view(claim).support.count, 2);
  w.withdraw('S3', {record_ids: w.ids_of('S1')});
  const status = w.view(claim);
  assert.equal(status.state, 'current');
  assert.deepEqual(status.support.groups, ['G-B']);
  assert.equal(status.conclusion, STATEMENT);
});

test('A1-3: two groups, withdraw one, threshold 2: stale and not served as a conclusion', t => {
  const w = world(t);
  w.observe('S1', 'S3', 'S4');
  const claim = w.claim({threshold: 2, support: [w.ref('S1'), w.ref('S4')]});
  assert.equal(w.view(claim).state, 'current');
  w.withdraw('S3', {record_ids: w.ids_of('S1')});
  const status = w.view(claim);
  assert.equal(status.state, 'stale');
  assert.equal(status.conclusion, undefined);
  assert.deepEqual(status.support.groups, ['G-B']);
  assert.equal(JSON.stringify(w.view(claim, 'context')).includes(STATEMENT), false);
});

test('A1-4: a single source withdrawn: the system abstains and never reports a current conclusion', t => {
  const w = world(t);
  w.observe('S1', 'S3');
  const claim = w.claim({support: [w.ref('S1')]});
  assert.equal(w.view(claim).state, 'current');
  w.withdraw('S3', {record_ids: w.ids_of('S1')});
  const status = w.view(claim);
  assert.equal(status.state, 'abstain');
  assert.equal(status.conclusion, undefined);
  assert.equal(status.support.count, 0);
});

test('A1-5: after A1-2, A1-3 and A1-4 the withdrawn source and its text are absent from search, context, explanation and citations', t => {
  for (const threshold of [1, 2]) {
    const w = world(t);
    w.observe('S1', 'S2', 'S3', 'S4');
    const claim = w.claim({threshold, support: [w.ref('S1'), w.ref('S2'), w.ref('S4')]});
    w.withdraw('S3', {group: 'G-A'});
    assertAbsent(everything(w, claim, TOKENS), ['S1', 'S2'], w.ids_of('S1', 'S2'));
    // The permitted source is still served: the check is not vacuous.
    assert.ok(everything(w, claim, TOKENS).includes(SOURCES.S4.token));
  }
  const w = world(t);
  w.observe('S1', 'S3');
  const claim = w.claim({support: [w.ref('S1')]});
  w.withdraw('S3', {record_ids: w.ids_of('S1')});
  assertAbsent(everything(w, claim, TOKENS), ['S1'], w.ids_of('S1'));
  // The explanation may cite the reason record, which is neither support nor contradiction.
  assert.ok(JSON.stringify(w.view(claim, 'explanation')).includes(w.ids.S3));
});

test('A1-6: restart and index rebuild after a withdrawal keep A1-5 true', t => {
  const w = world(t);
  w.observe('S1', 'S2', 'S3', 'S4');
  const claim = w.claim({threshold: 2, support: [w.ref('S1'), w.ref('S2'), w.ref('S4')]});
  w.withdraw('S3', {group: 'G-A'});
  const gone = w.ids_of('S1', 'S2');
  w.reopen();
  assertAbsent(everything(w, claim, TOKENS), ['S1', 'S2'], gone);
  assert.equal(w.view(claim).state, 'stale');
  assert.ok(w.run('search', {query: 'marbelt', limit: 5}).hits.length === 1);
  assert.equal(w.store.rebuildIndex(scope.namespace), 2);
  assertAbsent(everything(w, claim, TOKENS), ['S1', 'S2'], gone);
  assert.equal(w.view(claim).state, 'stale');
});

test('A1-7: an interruption between recording the withdrawal and recomputing denies the affected claims', t => {
  const path = dbPath();
  let concurrent: Dict | undefined;
  let other: Store | undefined;
  const w = world(t, path, {
    afterWithdrawalRecorded: () => {
      // A concurrent reader on its own connection, while the recompute has not run.
      other = new Store(path, true);
      concurrent = other.execute(scope, 'claim_view', {claim_id: claims.affected, view: 'status'}) as Dict;
      throw new Error('injected interruption');
    },
  });
  t.after(() => other?.close());
  w.observe('S1', 'S3', 'S4');
  const claims = {
    affected: w.claim({threshold: 1, support: [w.ref('S1'), w.ref('S4')]}),
    unaffected: w.claim({support: [w.ref('S4')]}),
  };
  assert.throws(() => w.withdraw('S3', {record_ids: w.ids_of('S1')}), /injected interruption/);
  assert.equal(concurrent?.state, 'denied');
  assert.equal(concurrent?.conclusion, undefined);
  // Same process, and after a restart: never current, no detail served.
  for (let round = 0; round < 2; round++) {
    for (const view of ['status', 'context', 'explanation', 'citations']) {
      const served = w.view(claims.affected, view);
      assert.equal(served.state, 'denied');
      assert.equal(JSON.stringify(served).includes(SOURCES.S4.token), false);
    }
    assert.equal(w.view(claims.unaffected).state, 'current');
    assert.equal(JSON.stringify(w.run('search', {query: 'zorvex', limit: 5}).hits), '[]');
    w.reopen();
  }
  // Recomputation succeeds explicitly and lifts the denial with the true state.
  assert.deepEqual(w.run('recompute'), {recomputed: 1});
  const status = w.view(claims.affected);
  assert.equal(status.state, 'current');
  assert.deepEqual(status.support.groups, ['G-B']);
});

test('A1-7: retrying the interrupted withdrawal with its key completes the recompute without a second withdrawal', t => {
  let interrupt = true;
  const w = world(t, undefined, {afterWithdrawalRecorded: () => { if (interrupt) throw new Error('injected interruption'); }});
  w.observe('S1', 'S3', 'S4');
  const claim = w.claim({threshold: 2, support: [w.ref('S1'), w.ref('S4')]});
  const input = {idempotency_key: 'retry-1', reason_record_id: w.ids.S3, record_ids: w.ids_of('S1')};
  assert.throws(() => w.run('withdraw', input), /injected interruption/);
  assert.equal(w.view(claim).state, 'denied');
  interrupt = false;
  const receipt = w.run('withdraw', input);
  assert.equal(receipt.withdrawn, 1);
  assert.equal(w.view(claim).state, 'stale');
});

test('A1-7: when dependency traversal exceeds its bound every claim of the namespace is denied until recomputation', t => {
  const w = world(t, undefined, {traversalBound: 2});
  w.observe('S1', 'S2', 'S3', 'S4');
  const a = w.claim({support: [w.ref('S1')]});
  const b = w.claim({support: [w.ref('S1'), w.ref('S4')]});
  const c = w.claim({support: [w.ref('S4')]});
  // Two dependents are within the bound: only they are recomputed.
  w.withdraw('S3', {record_ids: w.ids_of('S1')});
  assert.deepEqual([a, b, c].map(id => w.view(id).state), ['abstain', 'current', 'current']);
  const d = w.claim({support: [w.ref('S2')]});
  const e = w.claim({support: [w.ref('S2'), w.ref('S4')]});
  const f = w.claim({support: [w.ref('S2'), w.ref('S4')], threshold: 2});
  // Three dependents exceed it: the affected set is unknown, so no claim is served.
  const original = w.run;
  let interrupted = false;
  w.store.close();
  w.store = new Store(w.path, false, undefined, undefined, {
    traversalBound: 2, afterWithdrawalRecorded: () => { interrupted = true; throw new Error('stop'); },
  });
  assert.throws(() => w.withdraw('S3', {record_ids: w.ids_of('S2')}), /stop/);
  assert.ok(interrupted && original);
  assert.deepEqual([a, b, c, d, e, f].map(id => w.view(id).state), Array(6).fill('denied'));
  assert.deepEqual(w.run('recompute'), {recomputed: 6});
  assert.deepEqual([a, b, c, d, e, f].map(id => w.view(id).state),
    ['abstain', 'current', 'current', 'abstain', 'current', 'stale']);
});

test('A1-8: the contradiction S5 is shown with both permitted sources and never changes the claim state', t => {
  const w = world(t);
  w.observe('S1', 'S3', 'S4', 'S5');
  const claim = w.claim({threshold: 1, support: [w.ref('S1')], contradiction: [w.ref('S5')]});
  for (const view of ['context', 'explanation', 'citations']) {
    const served = JSON.stringify(w.view(claim, view));
    assert.ok(served.includes(w.ids.S5), `${view} lacks the contradicting source`);
    assert.ok(served.includes(w.ids.S1), `${view} lacks the supporting source`);
  }
  const context = w.view(claim, 'context');
  assert.equal(context.contradiction[0].text, SOURCES.S5.text);
  assert.equal(context.support[0].text, SOURCES.S1.text);
  assert.equal(w.view(claim).state, 'current');
  // Contradicting evidence stays visible next to a claim that lost its support.
  w.withdraw('S3', {record_ids: w.ids_of('S1')});
  assert.equal(w.view(claim).state, 'abstain');
  assert.ok(JSON.stringify(w.view(claim, 'context')).includes(SOURCES.S5.token));
  // A withdrawn contradicting source is withdrawn like any other (rule 5).
  w.withdraw('S3', {record_ids: w.ids_of('S5')});
  assertAbsent(everything(w, claim, TOKENS.concat('tessaly')), ['S5'], w.ids_of('S5'));
});

test('A1-9: unknown independence is marked unknown and adds no support until the operator states a group', t => {
  const w = world(t);
  w.observe('S1', 'S2', 'S4');
  const unknown = {record_id: w.ids.S2};
  const claim = w.claim({threshold: 2, support: [w.ref('S1'), unknown, w.ref('S4')]});
  let status = w.view(claim);
  assert.equal(status.support.count, 2);
  assert.deepEqual(status.unknown_independence, [w.ids.S2]);
  assert.deepEqual(JSON.stringify(w.view(claim, 'explanation')).includes('unknown'), true);
  // Only unknown sources: no independent support, so no conclusion.
  const alone = w.claim({support: [unknown]});
  assert.equal(w.view(alone).state, 'abstain');
  assert.equal(w.view(alone).support.count, 0);
  // The operator states the group: it now counts, once.
  w.run('claim_group', {idempotency_key: key(), claim_id: alone, record_id: w.ids.S2, group: 'G-A'});
  assert.equal(w.view(alone).state, 'current');
  assert.deepEqual(w.view(alone).support.groups, ['G-A']);
  // A source that declares the source it comes from counts in that source's group.
  const derived = w.claim({threshold: 2, support: [w.ref('S1'), {record_id: w.ids.S2, derived_from: w.ids.S1}]});
  assert.equal(w.view(derived).support.count, 1);
  assert.equal(w.view(derived).state, 'stale');
  assert.deepEqual(w.view(derived).unknown_independence, []);
});

test('A1-10: founding scene, steps 1 to 3, threshold 2', t => {
  const w = world(t);
  w.observe('S1', 'S2', 'S3', 'S4', 'S5');
  const claim = w.claim({
    threshold: 2,
    support: [w.ref('S1'), w.ref('S2'), w.ref('S4')],
    contradiction: [w.ref('S5')],
  });
  // Step 1.
  let status = w.view(claim);
  assert.equal(status.state, 'current');
  assert.deepEqual(status.support.groups, ['G-A', 'G-B']);
  assert.equal(status.support.count, 2);
  assert.ok(JSON.stringify(w.view(claim, 'context')).includes(SOURCES.S5.token));
  // Step 2: the operator withdraws group G-A citing S3.
  const second = w.withdraw('S3', {group: 'G-A'});
  assert.equal(second.withdrawn, 2);
  status = w.view(claim);
  assert.equal(status.state, 'stale');
  assert.deepEqual(status.support.groups, ['G-B']);
  assert.equal(status.conclusion, undefined);
  assertAbsent(everything(w, claim, TOKENS), ['S1', 'S2'], w.ids_of('S1', 'S2'));
  // S3 is the reason, not evidence: it was never support or contradiction.
  assert.equal(JSON.stringify(w.view(claim, 'citations')).includes(w.ids.S3), false);
  // Step 3: S4 is withdrawn too.
  w.withdraw('S3', {record_ids: w.ids_of('S4')});
  status = w.view(claim);
  assert.equal(status.state, 'abstain');
  assert.equal(status.support.count, 0);
  assert.equal(status.conclusion, undefined);
  assertAbsent(everything(w, claim, TOKENS.concat('marbelt')), ['S1', 'S2', 'S4'], w.ids_of('S1', 'S2', 'S4'));
  assert.ok(JSON.stringify(w.view(claim, 'context')).includes(SOURCES.S5.token));
});

test('A1-10 (threshold 1): the scene stays current through G-B after step 2', t => {
  const w = world(t);
  w.observe('S1', 'S2', 'S3', 'S4', 'S5');
  const claim = w.claim({support: [w.ref('S1'), w.ref('S2'), w.ref('S4')], contradiction: [w.ref('S5')]});
  w.withdraw('S3', {group: 'G-A'});
  assert.equal(w.view(claim).state, 'current');
  assert.deepEqual(w.view(claim).support.groups, ['G-B']);
});

test('rule 5: restore keeps withdrawals; export carries no withdrawn text', t => {
  const w = world(t);
  w.observe('S1', 'S3', 'S4');
  w.claim({support: [w.ref('S1'), w.ref('S4')]});
  w.withdraw('S3', {record_ids: w.ids_of('S1')});
  const bundle = w.run('export');
  assert.equal(JSON.stringify(bundle).includes(SOURCES.S1.token), false);
  // SC-007 A5: the harness supplies the ledger of the source and its watermark.
  process.env.CORTEX_WITHDRAWAL_WATERMARK = bundle.watermark;
  const target = world(t, ledgeredTarget(w.path));
  assert.deepEqual(target.run('restore', bundle), {restored: 3});
  assert.equal(JSON.stringify(target.run('search', {query: 'zorvex', limit: 5}).hits), '[]');
  assert.equal(target.run('search', {query: 'marbelt', limit: 5}).hits.length, 1);
});

test('inputs: malformed claims and withdrawals are denied without effect', t => {
  const w = world(t);
  w.observe('S1', 'S3');
  const bad = (op: string, input: Dict, code: string) =>
    assert.throws(() => w.run(op, {idempotency_key: key(), ...input}), {code});
  bad('claim_add', {statement: STATEMENT, support: [{record_id: 'missing'}]}, 'NOT_FOUND');
  bad('claim_add', {statement: STATEMENT, threshold: 0, support: []}, 'INVALID_INPUT');
  bad('claim_add', {statement: STATEMENT, support: [w.ref('S1')], contradiction: [w.ref('S1')]}, 'INVALID_INPUT');
  bad('withdraw', {reason_record_id: w.ids.S3}, 'INVALID_INPUT');
  bad('withdraw', {reason_record_id: w.ids.S3, record_ids: [w.ids.S1], group: 'G-A'}, 'INVALID_INPUT');
  bad('withdraw', {reason_record_id: 'missing', record_ids: [w.ids.S1]}, 'NOT_FOUND');
  bad('withdraw', {reason_record_id: w.ids.S1, record_ids: [w.ids.S1]}, 'INVALID_INPUT');
  bad('withdraw', {reason_record_id: w.ids.S3, record_ids: ['missing']}, 'NOT_FOUND');
  bad('withdraw', {reason_record_id: w.ids.S3, group: 'G-NONE'}, 'NOT_FOUND');
  assert.equal(w.run('search', {query: 'zorvex', limit: 5}).hits.length, 1);
});

// Review fix (PR #74, HOLD): rule 5 reaches what is derived from a withdrawn source, at any depth.
const CHAIN = ['velkorin', 'ostrand', 'zorvex-copy-other-channel'];

test('rule 5 (depth 1): a source derived from a withdrawn one does not count and its text is not served', t => {
  const w = world(t);
  w.observe('S1', 'S2', 'S3', 'S4');
  const claim = w.claim({support: [w.ref('S1'), {record_id: w.ids.S2, derived_from: w.ids.S1}, w.ref('S4')]});
  assert.deepEqual(w.view(claim).support.groups, ['G-A', 'G-B']);
  w.withdraw('S3', {record_ids: w.ids_of('S1')});
  const status = w.view(claim);
  assert.deepEqual(status.support.groups, ['G-B']);
  assert.equal(status.support.count, 1);
  assertAbsent(everything(w, claim, TOKENS.concat(CHAIN)), ['S1', 'S2'], w.ids_of('S1', 'S2'));
  assert.ok(everything(w, claim, TOKENS).includes(SOURCES.S4.token));
});

test('rule 5 (depth 1): the derived source alone gives no support once its origin is withdrawn', t => {
  const w = world(t);
  w.observe('S1', 'S2', 'S3');
  const claim = w.claim({support: [w.ref('S1'), {record_id: w.ids.S2, derived_from: w.ids.S1}]});
  w.withdraw('S3', {record_ids: w.ids_of('S1')});
  const status = w.view(claim);
  assert.equal(status.state, 'abstain');
  assert.equal(status.conclusion, undefined);
  assert.equal(status.support.count, 0);
  assertAbsent(everything(w, claim, TOKENS), ['S1', 'S2'], w.ids_of('S1', 'S2'));
});

test('rule 5 (depth 3): a chain of derived sources disappears with its origin, in every view and in search', t => {
  const w = world(t);
  w.observe('S1', 'S2', 'S3', 'S4', 'S6', 'S7');
  const claim = w.claim({support: [
    w.ref('S1'), {record_id: w.ids.S2, derived_from: w.ids.S1},
    {record_id: w.ids.S6, derived_from: w.ids.S2}, {record_id: w.ids.S7, derived_from: w.ids.S6}, w.ref('S4'),
  ]});
  assert.deepEqual(w.view(claim).support.groups, ['G-A', 'G-B']);
  w.withdraw('S3', {record_ids: w.ids_of('S1')});
  const gone = w.ids_of('S1', 'S2', 'S6', 'S7');
  assert.deepEqual(w.view(claim).support.groups, ['G-B']);
  assertAbsent(everything(w, claim, TOKENS.concat(CHAIN)), ['S1', 'S2', 'S6', 'S7'], gone);
  w.reopen();
  assertAbsent(everything(w, claim, TOKENS.concat(CHAIN)), ['S1', 'S2', 'S6', 'S7'], gone);
  assert.equal(w.store.rebuildIndex(scope.namespace), 2);
  assertAbsent(everything(w, claim, TOKENS.concat(CHAIN)), ['S1', 'S2', 'S6', 'S7'], gone);
});

test('rule 5: a deep chain is not cut at a fixed depth', t => {
  const w = world(t);
  w.observe('S1', 'S3');
  const ids = [w.ids.S1];
  const support: Dict[] = [w.ref('S1')];
  for (let i = 0; i < 12; i++) {
    const id = w.run('observe', {idempotency_key: key(), source_ref: 'deep:' + i, observed_at: OBSERVED_AT, text: 'deepcopy-' + i}).record_id;
    support.push({record_id: id, derived_from: ids[i]});
    ids.push(id);
  }
  const claim = w.claim({support});
  w.withdraw('S3', {record_ids: [ids[0]]});
  assert.equal(w.view(claim).state, 'abstain');
  assert.deepEqual(w.run('search', {query: 'deepcopy', limit: 50}).hits, []);
});

test('rule 5: a derived source whose origin is only revoked (SC-006) is not counted or served either', t => {
  const w = world(t);
  w.observe('S1', 'S2', 'S4');
  const claim = w.claim({support: [w.ref('S1'), {record_id: w.ids.S2, derived_from: w.ids.S1}, w.ref('S4')]});
  w.run('revoke', {idempotency_key: key(), record_id: w.ids.S1, expected_version: 1, reason: 'test'});
  assert.deepEqual(w.view(claim).support.groups, ['G-B']);
  assertAbsent(everything(w, claim, TOKENS.concat(CHAIN)), ['S1', 'S2'], w.ids_of('S1', 'S2'));
});

test('rule 4: when the derivation traversal exceeds its bound the claims are denied until recomputation', t => {
  const w = world(t, undefined, {traversalBound: 2});
  w.observe('S1', 'S2', 'S3', 'S4', 'S6', 'S7');
  const claim = w.claim({support: [
    w.ref('S1'), {record_id: w.ids.S2, derived_from: w.ids.S1},
    {record_id: w.ids.S6, derived_from: w.ids.S2}, {record_id: w.ids.S7, derived_from: w.ids.S6}, w.ref('S4'),
  ]});
  const other = w.claim({support: [w.ref('S4')]});
  w.store.close();
  w.store = new Store(w.path, false, undefined, undefined, {
    traversalBound: 2, afterWithdrawalRecorded: () => { throw new Error('stop'); },
  });
  assert.throws(() => w.withdraw('S3', {record_ids: w.ids_of('S1')}), /stop/);
  assert.equal(w.view(claim).state, 'denied');
  assert.equal(w.view(other).state, 'denied');
  assert.deepEqual(w.run('search', {query: 'zorvex', limit: 5}).hits, []);
  assert.deepEqual(w.run('search', {query: 'velkorin', limit: 5}).hits, []);
  assert.deepEqual(w.run('search', {query: 'ostrand', limit: 5}).hits, []);
  w.run('recompute');
  assert.deepEqual(w.view(claim).support.groups, ['G-B']);
  assertAbsent(everything(w, claim, TOKENS.concat(CHAIN)), ['S1', 'S2', 'S6', 'S7'], w.ids_of('S1', 'S2', 'S6', 'S7'));
});

// P2: the conclusion text of a claim. A statement the operator typed is served on the strength of the
// groups. A statement that is the text of a source, or that the operator declares taken from one
// (`statement_from`), is derived from it: once that source is withdrawn, the text is not served.
test('P2: a conclusion identical to the text of a withdrawn source is not served', t => {
  const w = world(t);
  w.observe('S1', 'S3', 'S4');
  const claim = w.run('claim_add', {
    idempotency_key: key(), statement: ' ' + SOURCES.S1.text.toUpperCase() + ' ', support: [w.ref('S1'), w.ref('S4')],
  }).claim_id;
  assert.equal(w.view(claim).conclusion?.trim(), SOURCES.S1.text.toUpperCase());
  w.withdraw('S3', {record_ids: w.ids_of('S1')});
  const status = w.view(claim);
  assert.equal(status.state, 'current');
  assert.deepEqual(status.support.groups, ['G-B']);
  assert.equal(status.conclusion, undefined);
  assert.equal(JSON.stringify(everything(w, claim, [])).toLowerCase().includes('zorvex'), false);
  w.reopen();
  assert.equal(w.view(claim).conclusion, undefined);
});

test('P2: a conclusion declared taken from a source, or from a source derived from it, is withheld with it', t => {
  const w = world(t);
  w.observe('S1', 'S2', 'S3', 'S4');
  const claim = w.run('claim_add', {
    idempotency_key: key(), statement: 'a paraphrase of the first report', statement_from: [w.ids.S2],
    support: [w.ref('S1'), {record_id: w.ids.S2, derived_from: w.ids.S1}, w.ref('S4')],
  }).claim_id;
  assert.equal(w.view(claim).conclusion, 'a paraphrase of the first report');
  w.withdraw('S3', {record_ids: w.ids_of('S1')});
  assert.equal(w.view(claim).state, 'current');
  assert.equal(w.view(claim).conclusion, undefined);
});

test('P2: a conclusion the operator wrote stays served after an unrelated withdrawal', t => {
  const w = world(t);
  w.observe('S1', 'S3', 'S4');
  const claim = w.claim({support: [w.ref('S1'), w.ref('S4')]});
  w.withdraw('S3', {record_ids: w.ids_of('S1')});
  assert.equal(w.view(claim).conclusion, STATEMENT);
});

test('P2: a malformed statement_from is denied', t => {
  const w = world(t);
  w.observe('S1');
  assert.throws(() => w.run('claim_add', {idempotency_key: key(), statement: 's', statement_from: ['missing'], support: [w.ref('S1')]}), {code: 'NOT_FOUND'});
  assert.throws(() => w.run('claim_add', {idempotency_key: key(), statement: 's', statement_from: 'x', support: [w.ref('S1')]}), {code: 'INVALID_INPUT'});
});

// Review r1 (HOLD): the window between recording a withdrawal and recomputing it.
test('r1 P1: export in the interrupted window does not serve the text of sources derived from a withdrawn one', t => {
  const w = world(t, undefined, {traversalBound: 1});
  w.observe('S1', 'S2', 'S3', 'S4', 'S6');
  w.claim({support: [
    w.ref('S1'), {record_id: w.ids.S2, derived_from: w.ids.S1}, {record_id: w.ids.S6, derived_from: w.ids.S2}, w.ref('S4'),
  ]});
  w.store.close();
  w.store = new Store(w.path, false, undefined, undefined, {
    traversalBound: 1, afterWithdrawalRecorded: () => { throw new Error('stop'); },
  });
  assert.throws(() => w.withdraw('S3', {record_ids: w.ids_of('S1')}), /stop/);
  assert.deepEqual(w.run('search', {query: 'velkorin', limit: 5}).hits, []);
  const exported = JSON.stringify(w.run('export'));
  for (const name of ['S1', 'S2', 'S6'] as const) assert.equal(exported.includes(SOURCES[name].token), false, name);
  assert.equal(exported.includes(SOURCES.S4.token), true);
});

test('r1 P2: the statement comparison folds non-ASCII case and Unicode whitespace', t => {
  const w = world(t);
  const text = 'árbol de decisión: la caché fría anula la mejora (sintético)';
  const source = w.run('observe', {idempotency_key: key(), source_ref: 'fixture:es', observed_at: OBSERVED_AT, text}).record_id;
  w.observe('S3', 'S4');
  const claim = w.run('claim_add', {
    idempotency_key: key(), statement: ' ÁRBOL DE DECISIÓN: LA CACHÉ FRÍA ANULA LA MEJORA (SINTÉTICO) ',
    support: [{record_id: source}, w.ref('S4')],
  }).claim_id;
  w.withdraw('S3', {record_ids: [source]});
  assert.equal(w.view(claim).conclusion, undefined);
});

test('r1 P2: a source derived from a withdrawn one does not count as a valid source for the statement comparison', t => {
  const w = world(t, undefined, {traversalBound: 1});
  w.observe('S1', 'S2', 'S3', 'S4');
  w.claim({support: [w.ref('S1'), {record_id: w.ids.S2, derived_from: w.ids.S1}, w.ref('S4')]});
  w.store.close();
  w.store = new Store(w.path, false, undefined, undefined, {traversalBound: 1, afterWithdrawalRecorded: () => { throw new Error('stop'); }});
  assert.throws(() => w.withdraw('S3', {record_ids: w.ids_of('S1')}), /stop/);
  // S2 is derived from the withdrawn S1 and already hidden: a statement equal to it is the operator's text.
  const claim = w.run('claim_add', {idempotency_key: key(), statement: SOURCES.S2.text, support: [w.ref('S4')]}).claim_id;
  w.run('recompute');
  assert.equal(w.view(claim).conclusion, SOURCES.S2.text);
});

test('r1 P2: a conclusion equal to two identical sources stays bound to both: withdrawing one keeps it withheld', t => {
  const w = world(t);
  w.observe('S1', 'S3', 'S4');
  const copy = w.run('observe', {idempotency_key: key(), source_ref: 'fixture:copy', observed_at: OBSERVED_AT, text: SOURCES.S1.text}).record_id;
  const claim = w.run('claim_add', {idempotency_key: key(), statement: SOURCES.S1.text, support: [w.ref('S4')]}).claim_id;
  w.withdraw('S3', {record_ids: [copy]});
  assert.equal(w.view(claim).conclusion, undefined);
});

// Review r2 (HOLD): claims created or regrouped in the interrupted window.
function interrupted(w: World) {
  w.store.close();
  w.store = new Store(w.path, false, undefined, undefined, {traversalBound: 0, afterWithdrawalRecorded: () => { throw new Error('stop'); }});
}

function windowScene(t: any) {
  const w = world(t, undefined, {traversalBound: 0});
  w.observe('S1', 'S3', 'S4');
  const copy = w.run('observe', {idempotency_key: key(), source_ref: 'fixture:copy', observed_at: OBSERVED_AT, text: 'zzcopy text'}).record_id;
  w.claim({support: [{...w.ref('S1'), group: 'G'}, {record_id: copy, derived_from: w.ids.S1}]});
  // The same source reused in a second claim, without the declared origin.
  const reused = w.run('claim_add', {idempotency_key: key(), statement: 'plain', support: [w.ref('S4')]}).claim_id;
  interrupted(w);
  assert.throws(() => w.withdraw('S3', {record_ids: w.ids_of('S1')}), /stop/);
  return {w, copy, reused};
}

test('r2 P2: a claim added in the interrupted window does not serve the text of a source derived from the withdrawn one', t => {
  const {w, copy} = windowScene(t);
  assert.deepEqual(w.run('search', {query: 'zzcopy', limit: 5}).hits, []);
  const added = w.run('claim_add', {idempotency_key: key(), statement: 'later', support: [{record_id: copy, group: 'K'}, w.ref('S4')]}).claim_id;
  for (const view of ['status', 'context', 'explanation', 'citations']) {
    const out = JSON.stringify(w.view(added, view));
    assert.equal(out.includes('zzcopy'), false, view);
    assert.equal(out.includes(copy), false, view);
  }
  assert.equal(w.view(added, 'status').support.count, 1);
});

test('r2 P2: claim_group in the interrupted window does not make a derived source count or reappear', t => {
  const {w, copy} = windowScene(t);
  const added = w.run('claim_add', {idempotency_key: key(), statement: 'later', support: [{record_id: copy}, w.ref('S4')]}).claim_id;
  w.run('claim_group', {idempotency_key: key(), claim_id: added, record_id: copy, group: 'K'});
  assert.equal(JSON.stringify(w.view(added, 'context')).includes('zzcopy'), false);
  assert.deepEqual(w.view(added, 'status').support.groups, [w.ref('S4').group].filter(Boolean));
});

test('r2 property: after a withdrawal no public operation returns text of a withdrawn or derived source', t => {
  const {w, copy, reused} = windowScene(t);
  const added = w.run('claim_add', {idempotency_key: key(), statement: 'later', support: [{record_id: copy, group: 'K'}, w.ref('S4')]}).claim_id;
  const forbidden = [SOURCES.S1.text, 'zzcopy'];
  const outputs: Record<string, unknown>[] = [
    w.run('search', {query: 'zzcopy', limit: 5}), w.run('search', {query: SOURCES.S1.token, limit: 5}), w.run('export'),
  ];
  for (const id of [added, reused]) {
    for (const view of ['status', 'context', 'explanation', 'citations']) outputs.push(w.view(id, view));
  }
  const text = outputs.map(o => JSON.stringify(o));
  for (const out of text) for (const bad of forbidden) assert.equal(out.includes(bad), false, bad);
  // Same after settling.
  w.run('recompute');
  for (const id of [added, reused]) {
    for (const view of ['status', 'context', 'explanation', 'citations']) {
      for (const bad of forbidden) assert.equal(JSON.stringify(w.view(id, view)).includes(bad), false, bad);
    }
  }
});

// Review r6 (HOLD, P1): `get` served the text of a source derived from a withdrawn one while the
// withdrawal was recorded but not yet settled. One visibility rule serves every text read.
function derivedWindow(t: any) {
  const w = world(t, undefined, {traversalBound: 1});
  w.observe('S1', 'S2', 'S3', 'S4', 'S6');
  const claim = w.claim({support: [
    w.ref('S1'), {record_id: w.ids.S2, derived_from: w.ids.S1}, {record_id: w.ids.S6, derived_from: w.ids.S2}, w.ref('S4'),
  ]});
  w.store.close();
  w.store = new Store(w.path, false, undefined, undefined, {
    traversalBound: 1, afterWithdrawalRecorded: () => { throw new Error('stop'); },
  });
  assert.throws(() => w.withdraw('S3', {record_ids: w.ids_of('S1')}), /stop/);
  return {w, claim};
}

test('r6 P1: get in the interrupted window does not return the text of a derived source', t => {
  const {w} = derivedWindow(t);
  for (const name of ['S1', 'S2', 'S6'] as const) {
    const got = w.run('get', {record_id: w.ids[name]});
    assert.equal(got.text, null, name);
    assert.equal(got.version, 2, name);
    assert.notEqual(got.withdrawn_at, null, name);
    assert.equal(JSON.stringify(got).includes(SOURCES[name].token), false, name);
  }
  // A record outside the cut set is still served.
  assert.equal(w.run('get', {record_id: w.ids.S4}).text, SOURCES.S4.text);
});

test('r6: every text read path hides the derived set in the interrupted window', t => {
  const {w, claim} = derivedWindow(t);
  const hidden = ['S1', 'S2', 'S6'] as const;
  const paths: Record<string, string> = {
    get: JSON.stringify(hidden.map(n => w.run('get', {record_id: w.ids[n]}))),
    search: JSON.stringify(hidden.map(n => w.run('search', {query: SOURCES[n].token, limit: 50}))),
    export: JSON.stringify(w.run('export').records.map((r: Dict) => ({...r, id: ''}))),
    view: JSON.stringify(['status', 'context', 'explanation', 'citations'].map(v => w.view(claim, v))),
  };
  for (const [path, out] of Object.entries(paths)) {
    for (const name of hidden) {
      assert.equal(out.includes(SOURCES[name].token), false, `${path}: ${name}`);
      assert.equal(out.includes(SOURCES[name].text), false, `${path}: ${name}`);
    }
  }
  // After settling, the same answers.
  w.run('recompute');
  assert.equal(w.run('get', {record_id: w.ids.S2}).text, null);
});

test('withdrawn source and its derived record are both in the restore ledger', t => {
  const w = world(t);
  w.observe('S1', 'S2', 'S3');
  w.claim({support: [w.ref('S1'), {record_id: w.ids.S2, derived_from: w.ids.S1}]});
  w.withdraw('S3', {record_ids: w.ids_of('S1')});
  const ledger = readFileSync(w.path + '.withdrawn', 'utf8');
  for (const id of w.ids_of('S1', 'S2')) assert.ok(ledger.includes(id), id);
});
