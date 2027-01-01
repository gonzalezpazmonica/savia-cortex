import { HANG_MS } from './support/hang.ts';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { test, type TestContext } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { NODE_FLAGS, observeInput, proposalsFixture, root, scope, type Json } from './support/proposals.ts';

// S7 over MCP: the status tool, and that nothing over MCP accepts, rejects, edits or lists.

async function connect(t: TestContext, f: ReturnType<typeof proposalsFixture>, scopePath = f.scopePath) {
  const client = new Client({name: 'cortex-s7', version: '1'});
  t.after(() => client.close());
  const transport = new StdioClientTransport({command: process.execPath, cwd: root, stderr: 'pipe',
    args: [...NODE_FLAGS, 'src/mcp.ts', scopePath, f.database, '--proposals', f.proposals]});
  let stderr = '';
  transport.stderr?.on('data', chunk => { stderr += chunk; });
  await client.connect(transport);
  const {tools} = await client.listTools();
  const status = async (proposal_id: string) => await client.callTool({name: 'cortex_proposal_status', arguments: {proposal_id}}) as Json;
  return {client, tools, status, stderr: () => stderr};
}

test('the status tool follows a proposal to its end and never returns its text', {timeout: HANG_MS}, async t => {
  const f = proposalsFixture(t);
  const s = await connect(t, f);
  const call = await s.client.callTool({name: 'cortex_propose_observe', arguments: observeInput()}) as Json;
  const {proposal_id, payload_hash} = call.structuredContent.data;
  assert.deepEqual((await s.status(proposal_id)).structuredContent.data, {proposal_id, state: 'PENDING'});
  assert.equal(f.cli('accept', [proposal_id, '--hash', payload_hash]).status, 0);
  const record = f.records()[0];
  const done = await s.status(proposal_id);
  assert.deepEqual(done.structuredContent.data, {proposal_id, state: 'ACCEPTED', record_id: record.id, version: 1});
  assert.doesNotMatch(JSON.stringify(done), /invernadero/);
});

test('an unknown id and another identity\'s id answer the same bytes (criterion 14)', {timeout: HANG_MS}, async t => {
  const f = proposalsFixture(t);
  const foreign = f.propose('observe', observeInput(), {}, {...scope, principal: 'bob'});
  const s = await connect(t, f);
  const answers = [await s.status(foreign.proposal_id), await s.status('00000000-0000-4000-8000-000000000000')];
  assert.equal(JSON.stringify(answers[0]), JSON.stringify(answers[1]));
  assert.deepEqual(answers[0].structuredContent, {error: 'NOT_FOUND'});
  for (const args of [{}, {proposal_id: foreign.proposal_id, state: 'ACCEPTED'}, {proposal_id: ''}, {proposal_id: 5}]) {
    await assert.rejects(s.client.callTool({name: 'cortex_proposal_status', arguments: args}), {code: -32602});
  }
});

test('no MCP tool accepts, rejects, edits or lists, and calls that try change nothing', {timeout: HANG_MS}, async t => {
  const f = proposalsFixture(t);
  const receipt = f.propose('observe', observeInput());
  const s = await connect(t, f);
  assert.deepEqual(s.tools.map(tool => tool.name).sort(), ['cortex_context', 'cortex_explain', 'cortex_find', 'cortex_get', 'cortex_history', 'cortex_proposal_status', 'cortex_propose_correct', 'cortex_propose_link', 'cortex_propose_observe',
    'cortex_propose_review', 'cortex_propose_revoke', 'cortex_search', 'cortex_status', 'cortex_usable']);
  const args = {proposal_id: receipt.proposal_id, hash: receipt.payload_hash};
  for (const name of ['accept', 'proposals_accept', 'cortex_accept_proposal', 'cortex_proposal_accept', 'cortex_proposal_reject',
    'cortex_proposals_list', 'cortex_proposals_show']) {
    await assert.rejects(s.client.callTool({name, arguments: args}), {code: -32602}, name);
  }
  await assert.rejects(s.client.callTool({name: 'cortex_proposal_status', arguments: {...args, accept: true}}), {code: -32602});
  assert.equal(f.shown(receipt.proposal_id).state, 'PENDING');
  assert.equal(f.records().length, 0);
});

test('the MCP modules do not reach the acceptance code', async () => {
  const {readFileSync} = await import('node:fs');
  for (const file of ['src/mcp.ts', 'src/mcp_propose.ts', 'src/mcp_schema.ts']) {
    const source = readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');
    assert.doesNotMatch(source, /from '\.\/proposals?_(cli|view)\.ts'|\.accept\(|\.reject\(|acceptProposal\(/, file);
  }
});

test('on a database without a restore mark the server offers no proposal tool and creates no store (G6)', {timeout: HANG_MS}, async t => {
  const f = proposalsFixture(t);
  const db = new DatabaseSync(f.database);
  db.exec('DROP TABLE cortex_meta');
  db.close();
  const {rmSync} = await import('node:fs');
  rmSync(f.proposals);
  const s = await connect(t, f);
  assert.deepEqual(s.tools.map(tool => tool.name).sort(), ['cortex_context', 'cortex_explain', 'cortex_find', 'cortex_get', 'cortex_history', 'cortex_search', 'cortex_status', 'cortex_usable']);
  assert.equal(existsSync(f.proposals), false);
  assert.match(s.stderr(), /PROPOSALS_UNAVAILABLE_NO_RESTORE_MARK/);
  // Any local command on the database gives it the mark; after a relaunch the tools are there.
  f.main(() => {});
  const again = await connect(t, f);
  assert.equal(again.tools.length, 14);
  const call = await again.client.callTool({name: 'cortex_propose_observe', arguments: observeInput()}) as Json;
  const {proposal_id, payload_hash} = call.structuredContent.data;
  assert.equal(f.cli('accept', [proposal_id, '--hash', payload_hash]).status, 0, 'the first mark is not read as a restore');
});
