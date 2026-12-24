import assert from 'node:assert/strict';
import { copyFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { cli, ok, proposal, revocation, refused, saved, scope, withdrawn, workspace, type Workspace }
  from './support/sc014.ts';
import { ProposalStore } from '../src/proposal_store.ts';

// SC-014 S5 (rule 8): an older database beside a newer ledger hides what the ledger names, and erases nothing.

const TEXT = 'synthetic-marker';

// A database put back from before a withdrawal: the record has its text, the ledger names it.
function putBack(t: Parameters<typeof workspace>[0]) {
  const w = workspace(t);
  const store = w.open();
  const id = saved(store, 'a', TEXT);
  const kept = saved(store, 'b', 'another synthetic note');
  const reason = saved(store, 'why', 'the reason');
  const claim = (store.execute(scope, 'claim_add', {statement: 'invented conclusion', idempotency_key: 'c',
    support: [{record_id: id, group: 'g'}]}) as {claim_id: string}).claim_id;
  store.close();
  copyFileSync(w.db, join(w.dir, 'old'));
  const second = w.open();
  withdrawn(second, 'r', id);
  second.close();
  copyFileSync(join(w.dir, 'old'), w.db);
  return {w, id, kept, reason, claim};
}

const stored = (w: Workspace, id: string) => {
  const db = new DatabaseSync(w.db, {readOnly: true});
  try { return {...db.prepare('SELECT version, text, withdrawn_at FROM records WHERE id=?').get(id)!}; } finally { db.close(); }
};

test('criterion 8: the old database returns nothing for the withdrawn text, warns once and erases nothing', t => {
  const {w, id} = putBack(t);
  const run = cli(w, ['search', w.scope, w.db], {query: TEXT, limit: 50});
  assert.equal(run.status, 0, run.stderr);
  assert.deepEqual(JSON.parse(run.stdout).hits, []);
  const lines = run.stderr.trim().split('\n').map(line => JSON.parse(line));
  assert.equal(lines.length, 1);
  assert.deepEqual([lines[0].warning, lines[0].record_ids], ['WITHDRAWN_BY_LEDGER', [id]]);
  assert.match(lines[0].detail, /revoke/);
  assert.deepEqual(stored(w, id), {version: 1, text: TEXT, withdrawn_at: null});
});

test('get, export, backup status and claim views hide it too, also in a read-only store', t => {
  const {w, id, claim} = putBack(t);
  for (const readOnly of [true, false]) {
    const store = w.open(w.db, {}, readOnly);
    const got = store.execute(scope, 'get', {record_id: id}) as {version: number; text: string | null};
    assert.deepEqual([got.version, got.text], [2, null]);
    const bundle = store.execute(scope, 'export', {}) as {withdrawals: object[]};
    assert.deepEqual(bundle.withdrawals, [{record_id: id, version: 2}]);
    assert.ok(!JSON.stringify(bundle).includes(TEXT));
    const view = store.execute(scope, 'claim_view', {claim_id: claim, view: 'context'});
    assert.ok(!JSON.stringify(view).includes(TEXT));
    assert.equal((view as {state: string}).state, 'abstain');
    assert.equal(store.warnings.filter(warning => warning.warning === 'WITHDRAWN_BY_LEDGER').length, 1);
    store.close();
  }
  assert.equal(stored(w, id).text, TEXT);
});

test('a hidden record cannot support a new claim, and saving its text again stops', t => {
  const {w, id} = putBack(t);
  const store = w.open();
  refused(() => store.execute(scope, 'claim_add', {statement: 'x', idempotency_key: 'new',
    support: [{record_id: id, group: 'g'}]}), 'ALREADY_REVOKED');
  refused(() => saved(store, 'again', TEXT), 'WITHDRAWN_BEFORE');
});

test('an express revoke erases it, and the warning is gone', t => {
  const {w, id} = putBack(t);
  ok(w, 'revoke', revocation('r-again', id));
  assert.deepEqual([stored(w, id).version, stored(w, id).text], [2, null]);
  assert.equal(cli(w, ['search', w.scope, w.db], {query: TEXT, limit: 5}).stderr, '');
});

test('the mirror hides it when the ledger beside the old database went back too', t => {
  const {w, id} = putBack(t);
  const store = w.open();
  store.close();
  const ledger = readFileSync(w.db + '.withdrawn', 'utf8');
  assert.ok(ledger.includes(id));
  copyFileSync(join(w.dir, 'old'), w.db);
  assert.deepEqual(ok(w, 'search', {query: TEXT, limit: 5}).hits, []);
});

test('an interrupted withdrawal of derived records is hidden by the claim rule, without this warning', t => {
  const w = workspace(t);
  const store = w.open(w.db, {traversalBound: 1});
  const root = saved(store, 'a', 'root');
  const child = saved(store, 'b', 'child');
  const grandchild = saved(store, 'c', 'grandchild');
  const why = saved(store, 'd', 'why');
  store.execute(scope, 'claim_add', {statement: 's', idempotency_key: 'k', support: [{record_id: root, group: 'g'},
    {record_id: child, derived_from: root}, {record_id: grandchild, derived_from: child}]});
  store.close();
  const second = w.open(w.db, {traversalBound: 1, afterWithdrawalRecorded: () => { throw new Error('interrupted'); }});
  assert.throws(() => second.execute(scope, 'withdraw', {idempotency_key: 'w', reason_record_id: why, record_ids: [root]}),
    /interrupted/);
  second.close();
  const run = cli(w, ['search', w.scope, w.db], {query: 'child', limit: 5});
  assert.deepEqual(JSON.parse(run.stdout).hits, []);
  assert.equal(run.stderr, '');
});

test('a proposal to save the hidden text is not applied without the answer', t => {
  const {w} = putBack(t);
  const queue = new ProposalStore(w.proposals, {mainPath: w.db});
  t.after(() => queue.close());
  const made = queue.create(scope, 'observe', proposal('p', TEXT));
  const store = w.open();
  refused(() => queue.accept(made.proposal_id, made.payload_hash, scope, {main: store, identityExpired: () => false}),
    'WITHDRAWN_BEFORE');
});
