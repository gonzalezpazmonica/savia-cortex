import assert from 'node:assert/strict';
import { chmodSync, linkSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { observeInput, proposalsFixture, revokeInput, scope, TEXT, type Json } from './support/proposals.ts';

// The acceptance command over the refusals added with the threat cases: what
// docs/research/threat-results-v0.md, «For the acceptance command», asks of it.

const DAY = 86_400_000;
const ahead = {now: () => Date.now() + DAY};
const json = (result: {stdout: string}) => JSON.parse(result.stdout) as Json;

test('a proposal later than the clock is not accepted and stays pending', t => {
  const f = proposalsFixture(t);
  const receipt = f.propose('observe', observeInput(), ahead);
  const result = f.cli('accept', [receipt.proposal_id, '--hash', receipt.payload_hash]);
  assert.equal(result.status, 1, result.stdout);
  assert.match(result.stderr, /"detail":"CLOCK_BEHIND_PROPOSAL: /);
  assert.match(result.stderr, /reloj/);
  assert.equal(result.stderr.includes(TEXT), false);
  assert.equal(f.records().length, 0);
  assert.equal(f.queue(store => store.list())[0].state, 'PENDING');
});

test('a proposal later than the clock does not hide the others in the list, and is named without its text', t => {
  const f = proposalsFixture(t);
  const later = f.propose('observe', observeInput('late', 'texto del futuro'), ahead);
  const current = f.propose('observe', observeInput());
  const plain = f.cli('list');
  assert.equal(plain.status, 0, plain.stderr);
  for (const part of [current.proposal_id, later.proposal_id, TEXT, 'reloj', `proposals reject `]) {
    assert.ok(plain.stdout.includes(part), part);
  }
  assert.equal(plain.stdout.includes('texto del futuro'), false);
  assert.equal(plain.stdout.includes('ya borrado'), false);
  const listed = f.cli('list', ['--json']);
  assert.equal(listed.stdout.includes('texto del futuro'), false);
  const held = json(listed).proposals.find((item: Json) => item.proposal_id === later.proposal_id);
  assert.deepEqual([held.state, held.withheld, held.payload_hash], ['PENDING', 'CLOCK_BEHIND_PROPOSAL', later.payload_hash]);
});

test('the status of a proposal later than the clock is still PENDING', t => {
  const f = proposalsFixture(t);
  const receipt = f.propose('observe', observeInput(), ahead);
  assert.deepEqual(f.queue(store => store.status(receipt.proposal_id, scope)),
    {proposal_id: receipt.proposal_id, state: 'PENDING'});
});

test('a main database others can write leaves the proposal pending', t => {
  const f = proposalsFixture(t);
  const receipt = f.propose('observe', observeInput());
  chmodSync(f.database, 0o666);
  const result = f.cli('accept', [receipt.proposal_id, '--hash', receipt.payload_hash]);
  assert.equal(result.status, 1, result.stdout);
  assert.match(result.stderr, /DATABASE_OPEN_TO_OTHERS/);
  chmodSync(f.database, 0o600);
  assert.equal(f.shown(receipt.proposal_id).state, 'PENDING');
});

test('an accepted withdrawal says that the mirror was not written', t => {
  const f = proposalsFixture(t);
  const state = join(f.dir, 'state');
  const env = {CORTEX_STATE_DIR: state};
  const accept = (id: string, key: string) => {
    const receipt = f.propose('revoke', revokeInput(id, key));
    return f.cli('accept', [receipt.proposal_id, '--hash', receipt.payload_hash], {env});
  };
  const first = f.seed('a');
  const second = f.seed('b');
  const plain = accept(first, 'r1');
  assert.equal(plain.status, 0, plain.stderr);
  assert.doesNotMatch(plain.stderr, /warning/);
  const [name] = readdirSync(join(state, 'withdrawn'));
  const mirror = join(state, 'withdrawn', name);
  const victim = join(f.dir, 'victim.txt');
  writeFileSync(victim, '', {mode: 0o600});
  rmSync(mirror);
  linkSync(victim, mirror);
  const linked = accept(second, 'r2');
  assert.equal(linked.status, 0, linked.stderr);
  assert.equal(readFileSync(victim, 'utf8'), '');
  assert.match(linked.stderr, /^\{"warning":"WITHDRAWAL_MIRROR_NOT_WRITTEN"\}$/m);
});
