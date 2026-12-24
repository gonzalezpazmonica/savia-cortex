import assert from 'node:assert/strict';
import { copyFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { test, type TestContext } from 'node:test';
import { observeInput, proposalsFixture, revokeInput, scope, TEXT } from './support/proposals.ts';

// SC-014 S7 (rule 9, criterion 9): an older proposal store put back does not offer a decided proposal again.

function setup(t: TestContext) {
  const f = proposalsFixture(t);
  const old = f.proposals + '.old';
  return {f, keep: () => copyFileSync(f.proposals, old), putBack: () => copyFileSync(old, f.proposals)};
}
const stored = (file: string, id: string) => {
  const db = new DatabaseSync(file, {readOnly: true});
  try { return {...db.prepare('SELECT state, payload, failure_code FROM proposals WHERE id=?').get(id)!}; } finally { db.close(); }
};

test('a rejected proposal stays rejected in an older store, and loses its text', t => {
  const {f, keep, putBack} = setup(t);
  const {proposal_id, payload_hash} = f.propose('observe', observeInput());
  keep();
  assert.equal(f.cli('reject', [proposal_id]).status, 0);
  putBack();
  assert.match(String(stored(f.proposals, proposal_id).payload), /invernadero/, 'the old copy still holds the text');
  assert.deepEqual([f.shown(proposal_id).state, f.shown(proposal_id).payload], ['REJECTED', null]);
  assert.equal(stored(f.proposals, proposal_id).payload, null);
  assert.equal(f.cli('accept', [proposal_id, '--hash', payload_hash, '--json']).status, 1);
  assert.equal(f.records().length, 0);
});

test('an accepted proposal stays accepted in an older store and is not applied twice', t => {
  const {f, keep, putBack} = setup(t);
  const {proposal_id, payload_hash} = f.propose('observe', observeInput());
  keep();
  assert.equal(f.cli('accept', [proposal_id, '--hash', payload_hash]).status, 0);
  putBack();
  assert.deepEqual([f.shown(proposal_id).state, f.shown(proposal_id).payload], ['ACCEPTED', null]);
  assert.equal(f.records().filter(row => row.text === TEXT).length, 1);
});

test('a proposal that failed at acceptance stays failed, with its reason', t => {
  const {f, keep, putBack} = setup(t);
  const target = f.seed('target', 'nota sintética');
  const {proposal_id, payload_hash} = f.propose('revoke', revokeInput(target));
  keep();
  f.main(store => store.execute(scope, 'revoke', {record_id: target, expected_version: 1, reason: 'x', idempotency_key: 'first'}));
  assert.equal(f.cli('accept', [proposal_id, '--hash', payload_hash, '--json']).status, 1);
  const failure = f.shown(proposal_id).failure_code;
  putBack();
  assert.deepEqual([f.shown(proposal_id).state, f.shown(proposal_id).failure_code], ['FAILED', failure]);
});

test('the recorded outcome holds no text nor hash of it, and only answers for its own identity', t => {
  const {f} = setup(t);
  const {proposal_id, payload_hash} = f.propose('observe', observeInput());
  assert.equal(f.cli('reject', [proposal_id]).status, 0);
  const db = new DatabaseSync(f.database, {readOnly: true});
  t.after(() => db.close());
  const rows = db.prepare('SELECT * FROM proposal_outcomes').all().map(row => ({...row}));
  assert.equal(rows.length, 1);
  assert.deepEqual([rows[0].proposal_id, rows[0].principal, rows[0].namespace, rows[0].state],
    [proposal_id, scope.principal, scope.namespace, 'REJECTED']);
  assert.ok(!JSON.stringify(rows).includes(payload_hash));
  assert.ok(!JSON.stringify(rows).includes('invernadero'));
});

test('a database from before this table still serves its queue', t => {
  const {f} = setup(t);
  const {proposal_id} = f.propose('observe', observeInput());
  const db = new DatabaseSync(f.database);
  db.exec('DROP TABLE IF EXISTS proposal_outcomes');
  db.close();
  assert.equal(f.queue(store => store.list())[0].proposal_id, proposal_id);
});
