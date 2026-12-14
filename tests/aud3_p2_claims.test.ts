import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { Store } from '../src/store.ts';
import { scope, stop, world, type Dict } from './fixtures/aud3_world.ts';

// External audit of 2026-12-14, blocking P2-1, P2-2, P2-4 (SC-007 A1). The `threshold` of a claim is
// the number of independent source groups it needs; it is passed through named constants below.
const TWO_GROUPS = 2;
const ONE_GROUP = 1;

function code(fn: () => unknown): string {
  try { fn(); } catch (error) { return (error as {code?: string}).code ?? String(error); }
  return 'NO_ERROR';
}
function sql(path: string, statement: string) {
  const db = new DatabaseSync(path);
  try { db.exec(statement); } finally { db.close(); }
}

// ---- P2-2: a source that derives from another counts in its origin's group ------------------

test('P2-2: a source that declares a group different from its origin group is refused at claim_add', t => {
  const w = world(t);
  w.observe('S1', 'S2', 'S4');
  const input = {idempotency_key: 'c', statement: 's', threshold: TWO_GROUPS,
    support: [{record_id: w.ids.S1, group: 'G'}, {record_id: w.ids.S2, derived_from: w.ids.S1, group: 'H'}, w.ref('S4')]};
  assert.equal(code(() => w.run('claim_add', input)), 'INVALID_INPUT');
  // Control: the same group on both is accepted and counts once.
  const ok = w.run('claim_add', {...input, idempotency_key: 'd',
    support: [{record_id: w.ids.S1, group: 'G'}, {record_id: w.ids.S2, derived_from: w.ids.S1, group: 'G'}, w.ref('S4')]});
  assert.equal(w.view(ok.claim_id).support.count, 2);
});

test('P2-2: claim_group cannot give a derived source a group other than its origin', t => {
  const w = world(t);
  w.observe('S1', 'S2', 'S4');
  const claim = w.run('claim_add', {idempotency_key: 'c', statement: 's', threshold: TWO_GROUPS,
    support: [{record_id: w.ids.S1, group: 'G'}, {record_id: w.ids.S2, derived_from: w.ids.S1}, w.ref('S4')]}).claim_id;
  assert.equal(code(() => w.run('claim_group', {idempotency_key: 'g1', claim_id: claim, record_id: w.ids.S2, group: 'H'})), 'INVALID_INPUT');
  assert.equal(w.view(claim).support.count, 2);
  assert.deepEqual(w.view(claim).support.groups, [w.ref('S4').group, 'G'].sort());
});

test('P2-2: the counted group is the origin one even for a conflicting row already stored', t => {
  const w = world(t);
  w.observe('S1', 'S2', 'S3', 'S4');
  const claim = w.run('claim_add', {idempotency_key: 'c', statement: 's', threshold: TWO_GROUPS,
    support: [{record_id: w.ids.S1, group: 'G'}, {record_id: w.ids.S2, derived_from: w.ids.S1}, w.ref('S4')]}).claim_id;
  w.store.close();
  sql(w.path, `UPDATE claim_refs SET group_id='H' WHERE record_id='${w.ids.S2}'`);
  w.reopen();
  w.withdraw(w.ids.S3, {record_ids: [w.ids.S4]});
  // Only G is left: one group against two needed, and no H.
  const status = w.view(claim);
  assert.equal(status.state, 'stale');
  assert.deepEqual(status.support.groups, ['G']);
  assert.equal(JSON.stringify(w.view(claim, 'explanation')).includes('"H"'), false);
});

// ---- P2-4: a withdrawal reason is never evidence, and never shown once hidden ---------------

test('P2-4: a record already used as a withdrawal reason cannot be added as support or contradiction', t => {
  const w = world(t);
  w.observe('S1', 'S3', 'S4');
  w.run('claim_add', {idempotency_key: 'c1', statement: 's', support: [w.ref('S1'), w.ref('S4')]});
  w.withdraw(w.ids.S3, {record_ids: [w.ids.S1]});
  assert.equal(code(() => w.run('claim_add', {idempotency_key: 'c2', statement: 'later', support: [w.ref('S4'), {record_id: w.ids.S3}]})),
    'INVALID_INPUT', 'support');
  assert.equal(code(() => w.run('claim_add', {idempotency_key: 'c3', statement: 'later', support: [w.ref('S4')],
    contradiction: [{record_id: w.ids.S3}]})), 'INVALID_INPUT', 'contradiction');
  // Control: the same claim without the reason is accepted.
  assert.ok(w.run('claim_add', {idempotency_key: 'c4', statement: 'later', support: [w.ref('S4')]}).claim_id);
});

test('P2-4: explanation never names a reason record that the visibility rule hides', t => {
  const w = world(t, undefined, {traversalBound: 0});
  w.observe('S1', 'S2', 'S3', 'S4', 'S5');
  const claim = w.run('claim_add', {idempotency_key: 'c1', statement: 's', support: [w.ref('S1'), w.ref('S4')]}).claim_id;
  w.withdraw(w.ids.S3, {record_ids: [w.ids.S1]});
  // Control: while valid, the reason is named.
  assert.deepEqual(w.view(claim, 'explanation').withdrawal_reasons.map((r: Dict) => r.reason_record_id), [w.ids.S3]);
  // The reason becomes derived from S2 (data an older base could hold), then S2 is withdrawn.
  w.store.close();
  sql(w.path, `INSERT INTO claim_refs VALUES('${scope.namespace}','x','${w.ids.S2}','support',NULL,NULL),
    ('${scope.namespace}','x','${w.ids.S3}','support',NULL,'${w.ids.S2}')`);
  w.reopen({traversalBound: 0, afterWithdrawalRecorded: stop});
  assert.throws(() => w.withdraw(w.ids.S5, {record_ids: [w.ids.S2]}), /stop/);
  assert.equal(w.run('get', {record_id: w.ids.S3}).text, null);
  // claim_group recomputes this claim inside the window, so the view is served (the audit's path).
  w.run('claim_group', {idempotency_key: 'g', claim_id: claim, record_id: w.ids.S4, group: w.ref('S4').group});
  assert.equal(w.view(claim, 'explanation').state, 'current');
  const explained = JSON.stringify(w.view(claim, 'explanation'));
  assert.equal(explained.includes(w.ids.S3), false);
});

// ---- P2-1: one coherent snapshot per view ---------------------------------------------------

test('P2-1: a withdrawal landing between the reads of explanation never mixes the two states', t => {
  const w = world(t);
  w.observe('S1', 'S3', 'S4');
  const claim = w.run('claim_add', {idempotency_key: 'c', statement: 's', threshold: ONE_GROUP,
    support: [w.ref('S1'), w.ref('S4')]}).claim_id;
  const before = JSON.stringify(w.view(claim, 'explanation'));
  const other = new Store(w.path, false, undefined, 50);
  t.after(() => { try { other.close(); } catch { /* closed */ } });
  let landed = false;
  w.reopen({betweenViewReads: () => {
    // Another connection withdraws S1 right now; it may be made to wait or to fail, never to mix.
    try {
      other.execute(scope, 'withdraw', {idempotency_key: 'w', reason_record_id: w.ids.S3, record_ids: [w.ids.S1]});
      landed = true;
    } catch { /* busy: the view holds its snapshot */ }
  }});
  const during = JSON.stringify(w.view(claim, 'explanation'));
  const after = JSON.stringify(other.execute(scope, 'claim_view', {claim_id: claim, view: 'explanation'}));
  // One of the two consistent answers, never a mixture.
  assert.ok(during === before || during === after, 'mixed snapshot: ' + during);
  // Control: when the withdrawal did land, the two states really differ.
  if (landed) assert.notEqual(before, after);
});
