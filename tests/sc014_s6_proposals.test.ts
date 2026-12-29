import { HANG_MS } from './support/hang.ts';
import assert from 'node:assert/strict';
import { mkdtempSync, renameSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { NODE_FLAGS, observeInput, proposalsFixture, root, scope, TEXT, type Json } from './support/proposals.ts';

// SC-014 S6 (rule 5, criterion 6): the person is told and has to answer; an assistant learns nothing.

// The same text is saved and withdrawn, then proposed again.
function proposedAgain(t: TestContext, text = TEXT) {
  const f = proposalsFixture(t);
  const id = f.seed('gone', text);
  f.main(store => store.execute(scope, 'revoke', {record_id: id, expected_version: 1, reason: 'x', idempotency_key: 'r'}));
  const receipt = f.propose('observe', observeInput('again', text.toUpperCase()));
  const exported = () => f.main(store => (store.execute(scope, 'export', {}) as {sha256: string}).sha256);
  return {f, gone: id, id: receipt.proposal_id as string, hash: receipt.payload_hash as string, exported};
}

test('show says that the text was withdrawn, when and in which record, and offers the express answer', t => {
  const {f, gone, id} = proposedAgain(t);
  const json = JSON.parse(f.cli('show', [id, '--json']).stdout).proposal;
  assert.equal(json.withdrawn_before.length, 1);
  assert.equal(json.withdrawn_before[0].record_id, gone);
  assert.match(json.withdrawn_before[0].withdrawn_at, /^\d{4}-\d\d-\d\dT/);
  const human = f.cli('show', [id]).stdout;
  assert.match(human, /se retiró/);
  assert.ok(human.includes(gone));
  assert.match(human, new RegExp(`--despite-withdrawal ${gone}`));
});

test('show says nothing about withdrawals for a new text', t => {
  const f = proposalsFixture(t);
  const {proposal_id} = f.propose('observe', observeInput());
  assert.deepEqual(JSON.parse(f.cli('show', [proposal_id, '--json']).stdout).proposal.withdrawn_before, []);
  assert.doesNotMatch(f.cli('show', [proposal_id]).stdout, /retiró|despite/);
});

test('criterion 6: accept without the answer changes nothing and leaves it pending; with it, it applies', t => {
  const {f, gone, id, hash, exported} = proposedAgain(t);
  const before = exported();
  for (const extra of [[], ['--despite-withdrawal', 'another']]) {
    const run = f.cli('accept', [id, '--hash', hash, '--json', ...extra]);
    assert.equal(run.status, 1, run.stdout);
    const error = JSON.parse(run.stderr.split('\n')[0]);
    assert.deepEqual([error.error, error.record_ids], ['WITHDRAWN_BEFORE', [gone]]);
    assert.doesNotMatch(run.stderr, /invernadero/i);
    assert.equal(exported(), before);
    assert.equal(f.shown(id).state, 'PENDING');
  }
  assert.match(f.cli('accept', [id, '--hash', hash]).stderr, /se retiró/);
  const run = f.cli('accept', [id, '--hash', hash, '--json', '--despite-withdrawal', gone]);
  assert.equal(run.status, 0, run.stderr);
  const answers = f.main(store => store.answers(scope.namespace));
  assert.deepEqual(answers.map(row => [row.withdrawn_id, row.operation, row.answer]), [[gone, 'accept', 'despite_withdrawal']]);
});

test('without the key, show says it could not check and accept fails closed', t => {
  // The key is taken away from a state directory of this test: another test file may be using the shared one.
  const shared = process.env.CORTEX_STATE_DIR;
  const state = mkdtempSync(join(tmpdir(), 'cortex-own-state-'));
  process.env.CORTEX_STATE_DIR = state;
  t.after(() => {
    if (shared === undefined) delete process.env.CORTEX_STATE_DIR; else process.env.CORTEX_STATE_DIR = shared;
    rmSync(state, {recursive: true, force: true});
  });
  const {f, id, hash} = proposedAgain(t);
  const key = join(process.env.CORTEX_STATE_DIR!, 'withdrawal.key');
  renameSync(key, key + '.away');
  assert.match(JSON.parse(f.cli('show', [id, '--json']).stdout).proposal.withdrawn_check_problem, /^WITHDRAWAL_KEY_MISSING/);
  assert.match(f.cli('show', [id]).stdout, /No se ha podido comprobar/);
  const run = f.cli('accept', [id, '--hash', hash, '--json']);
  assert.match(run.stderr, /WITHDRAWAL_KEY_MISSING/);
  assert.equal(f.shown(id).state, 'PENDING');
  assert.equal(f.cli('accept', [id, '--hash', hash, '--skip-withdrawal-check']).status, 0);
});

test('criterion 6: the MCP proposal tools answer alike for a withdrawn text and a new one', {timeout: HANG_MS}, async t => {
  const f = proposalsFixture(t);
  const gone = f.seed('gone', TEXT);
  f.main(store => store.execute(scope, 'revoke', {record_id: gone, expected_version: 1, reason: 'x', idempotency_key: 'r'}));
  const client = new Client({name: 'cortex-sc014', version: '1'});
  t.after(() => client.close());
  await client.connect(new StdioClientTransport({command: process.execPath, cwd: root, stderr: 'pipe',
    args: [...NODE_FLAGS, 'src/mcp.ts', f.scopePath, f.database, '--proposals', f.proposals]}));
  const answer = async (key: string, text: string) => {
    const call = await client.callTool({name: 'cortex_propose_observe', arguments: observeInput(key, text)}) as Json;
    const status = await client.callTool({name: 'cortex_proposal_status',
      arguments: {proposal_id: call.structuredContent.data.proposal_id}}) as Json;
    return {call, status};
  };
  const known = await answer('known', TEXT);
  const fresh = await answer('fresh', 'una frase nunca guardada en esta base');
  const shape = (reply: Json) => [reply.isError ?? false, Object.keys(reply.structuredContent),
    Object.keys(reply.structuredContent.data), reply.structuredContent.data.state];
  assert.deepEqual(shape(known.call), shape(fresh.call));
  assert.deepEqual(shape(known.status), shape(fresh.status));
  assert.doesNotMatch(JSON.stringify([known.call, known.status]), new RegExp(`${gone}|invernadero|withdraw`, 'i'));
});
