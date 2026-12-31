// SC-029 over MCP: seeing, proposing, approving and revoking criteria in the conversation. The yes is given in a form that Cortex
// writes; no argument of a tool can give it. Invented data only.
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { test, type TestContext } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { ElicitRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { textOf } from '../src/criteria.ts';
import { applyBatch, showBatch } from '../src/tidy_apply.ts';
import { Store } from '../src/store.ts';
import { TidyStore } from '../src/tidy_store.ts';
import { NODE_FLAGS, OBSERVED, proposalsFixture, root, scope, type Json } from './support/proposals.ts';

const OLDEST = {kind: 'repeated', action: 'keep_oldest'} as const;
type Answer = (params: Json) => Json | Promise<Json>;

async function connect(t: TestContext, answer?: Answer, flags = ['--criteria']) {
  const f = proposalsFixture(t);
  const client = new Client({name: 'synthetic', version: '1'}, {capabilities: answer ? {elicitation: {}} : {}});
  if (answer) client.setRequestHandler(ElicitRequestSchema, async request => await answer(request.params as Json) as never);
  await client.connect(new StdioClientTransport({command: process.execPath, args: [...NODE_FLAGS, 'src/mcp.ts', f.scopePath, f.database, '--proposals', f.proposals, ...flags],
    cwd: root, env: process.env as Record<string, string>, stderr: 'ignore'}));
  t.after(() => client.close());
  const call = async (name: string, args: Json = {}): Promise<Json> => {
    const reply = await client.callTool({name, arguments: args}) as Json;
    return reply.isError ? {error: reply.content[0].text} : reply.structuredContent.data;
  };
  return {...f, client, call, criteria: () => f.main(store => store.criteria(scope))};
}
const yes: Answer = params => ({action: 'accept', content: {decision: params.requestedSchema.properties.decision.enum[0]}});

test('without --criteria nothing is published', async t => {
  const f = await connect(t, undefined, []);
  assert.deepEqual((await f.client.listTools()).tools.filter(tool => tool.name.includes('criteri')), []);
});

test('C1: the assistant proposes, the form shows the exact text and only its yes approves', async t => {
  const asked: Json[] = [];
  const f = await connect(t, params => { asked.push(params); return yes(params); });
  const made = await f.call('cortex_criterion_propose', {...OLDEST, project: 'norte'});
  assert.equal(made.text, textOf({...OLDEST, project: 'norte'}));
  assert.equal(f.criteria().length, 0);
  assert.equal((await f.call('cortex_criteria')).pending[0].by, 'assistant');
  const done = await f.call('cortex_criterion_ask', {id: made.draft_id, action: 'approve'});
  assert.equal(done.outcome, 'approved', JSON.stringify(done));
  assert.equal(asked[0].message.replaceAll('\n', ' '), made.text);
  assert.deepEqual(f.criteria().map(c => [c.state, c.via]), [['active', 'form']]);
  assert.equal((await f.call('cortex_criterion_ask', {id: made.draft_id, action: 'revoke'})).outcome, 'revoked');
  assert.equal(f.criteria()[0].state, 'revoked');
});

test('C1: closing the form, a no, a client without forms and an answer sent as an argument approve nothing', async t => {
  const replies: Json[] = [{action: 'cancel'}, {action: 'decline'}, {action: 'accept', content: {decision: 'otra'}}];
  const f = await connect(t, () => replies.shift()!);
  const {draft_id: id} = await f.call('cortex_criterion_propose', OLDEST);
  for (let i = 0; i < 3; i++) {
    const said = await f.call('cortex_criterion_ask', {id, action: 'approve'});
    assert.equal(said.outcome, 'unchanged');
    assert.match(said.message, /criterio ver/);
  }
  for (const extra of [{decision: 'aprobar'}, {hash: '0'.repeat(64)}, {text: 'x'}]) {
    await assert.rejects(f.client.callTool({name: 'cortex_criterion_ask', arguments: {id, action: 'approve', ...extra}}), /Invalid Cortex/);
  }
  assert.equal(f.criteria().length, 0);
  const g = await connect(t);
  const {draft_id} = await g.call('cortex_criterion_propose', OLDEST);
  assert.equal((await g.call('cortex_criterion_ask', {id: draft_id, action: 'approve'})).outcome, 'unchanged');
  assert.equal(g.criteria().length, 0);
});

test('C1: a text that does not fit whole in the form is decided in the terminal', async t => {
  let asked = 0;
  const f = await connect(t, params => { asked++; return yes(params); });
  const {draft_id: id} = await f.call('cortex_criterion_propose', {...OLDEST, source_ref: 'fuente '.repeat(60).trim()});
  assert.equal((await f.call('cortex_criterion_ask', {id, action: 'approve'})).outcome, 'unchanged');
  assert.equal(asked, 0);
});

test('C3 and C7: over MCP nothing outside the list is proposed, and it is not said that a text was withdrawn', async t => {
  const f = await connect(t, yes);
  await assert.rejects(f.client.callTool({name: 'cortex_criterion_propose', arguments: {...OLDEST, action: 'withdraw'}}), /Invalid Cortex/);
  const id = f.seed('gone', 'zurcidora esmeralda');
  f.main(store => store.execute(scope, 'revoke', {record_id: id, expected_version: 1, reason: 'sintético', idempotency_key: 'r'}));
  const made = await f.call('cortex_criterion_propose', {...OLDEST, project: 'zurcidora esmeralda'});
  assert.ok(made.draft_id);
  const said = await f.call('cortex_criterion_ask', {id: made.draft_id, action: 'approve'});
  assert.equal(said.outcome, 'unchanged');
  assert.doesNotMatch(JSON.stringify(said), /WITHDRAWN|retirad/i);
  assert.equal(f.criteria().length, 0);
});

test('C7: a rule that names a withdrawn text is not shown in the conversation, and every reply is the one of any other name', async t => {
  const gone = 'zurcidora esmeralda';
  const asked: Json[] = [];
  const f = await connect(t, params => { asked.push(params); return {action: 'cancel'}; });
  const withdraw = () => {
    const id = f.seed('gone', gone);
    f.main(store => store.execute(scope, 'revoke', {record_id: id, expected_version: 1, reason: 'sintético', idempotency_key: 'r'}));
  };
  const before = (await f.call('cortex_criterion_propose', {...OLDEST, project: gone})).draft_id;
  withdraw();
  const after = (await f.call('cortex_criterion_propose', {...OLDEST, source_ref: gone})).draft_id;
  const other = (await f.call('cortex_criterion_propose', {...OLDEST, project: 'cometa naranja'})).draft_id;
  const plain = (await f.call('cortex_criterion_propose', OLDEST)).draft_id;
  const listed = await f.call('cortex_criteria');
  assert.ok(!JSON.stringify(listed).includes(gone));
  const same = (id: string, value: Json) => JSON.parse(JSON.stringify(value).replaceAll(id, 'ID'));
  const entry = (id: string) => same(id, listed.pending.find((p: Json) => p.draft_id === id));
  assert.equal(entry(plain).text, textOf(OLDEST));
  const reply = async (id: string) => same(id, await f.call('cortex_criterion_ask', {id, action: 'approve'}));
  const usual = await reply(other);
  assert.equal(asked.length, 1);
  assert.equal(asked[0].message, textOf({...OLDEST, project: 'cometa naranja'}));
  for (const id of [before, after]) {
    assert.deepEqual(entry(id), entry(other));
    assert.deepEqual(await reply(id), usual);
  }
  // The person is asked all the same, and told why there: the form is not for the assistant.
  assert.equal(asked.length, 3);
  assert.ok(!JSON.stringify(asked).includes(gone));
  for (const {message} of asked.slice(1)) assert.match(message, /nombra algo que se retiró/);
});

test('C1: the form of a criterion that Cortex proposes says that it comes from answers of the person, and where to see them', async t => {
  const asked: Json[] = [];
  const f = await connect(t, params => { asked.push(params); return yes(params); });
  const tidy = new TidyStore(f.proposals, {mainPath: f.database});
  const main = new Store(f.database);
  try {
    for (let i = 0; i < 3; i++) {
      const [a, b] = [1, 2].map(n => (main.execute(scope, 'observe', {source_ref: 's', observed_at: OBSERVED, text: `Medida inventada ${i}.`,
        idempotency_key: `${i}-${n}`}) as Json).record_id);
      tidy.propose(main, scope, 'rule', [{kind: 'repeated', reason: 'same_text', notes: [{record_id: a, version: 1}, {record_id: b, version: 1}]}]);
      const {batch_hash, cards: [one]} = showBatch(tidy, main, scope, 'repeated');
      applyBatch(tidy, main, scope, {schema_version: 1, kind: 'repeated', batch_hash,
        cards: [{proposal_id: one.proposal_id, card_hash: one.card_hash, answer: 'keep', record_id: a}]});
    }
  } finally { main.close(); tidy.close(); }
  const {pending: [found]} = await f.call('cortex_criteria');
  assert.deepEqual([found.by, found.cases.length], ['cortex', 3]);
  assert.equal((await f.call('cortex_criterion_ask', {id: found.draft_id, action: 'approve'})).outcome, 'approved');
  // The message comes already in the rows of the form; together they are its two lines.
  const rows = asked[0].message.replaceAll('\n', '');
  assert.equal(rows.slice(0, found.text.length), found.text);
  assert.match(rows.slice(found.text.length), /^Sale de 3 respuestas tuyas.*«cortex criterio ver»/);
});

test('C6: a no is remembered as such, and one that stopped is kept only with a yes in the form', async t => {
  let pick = 1;
  const f = await connect(t, params => ({action: 'accept', content: {decision: params.requestedSchema.properties.decision.enum[pick]}}));
  const {draft_id: no} = await f.call('cortex_criterion_propose', OLDEST);
  assert.equal((await f.call('cortex_criterion_ask', {id: no, action: 'approve'})).outcome, 'declined');
  assert.deepEqual((await f.call('cortex_criteria')).pending, []);
  assert.deepEqual(await f.call('cortex_criterion_ask', {id: no, action: 'approve'}), {error: 'NOT_FOUND'});
  pick = 0;
  const {draft_id: id} = await f.call('cortex_criterion_propose', OLDEST);
  assert.equal((await f.call('cortex_criterion_ask', {id, action: 'approve'})).outcome, 'approved');
  assert.deepEqual(await f.call('cortex_criterion_ask', {id, action: 'keep'}), {error: 'CONFLICT'});
  const db = new DatabaseSync(f.database);
  db.exec("UPDATE criteria SET state='paused'");
  db.close();
  pick = 1;
  assert.equal((await f.call('cortex_criterion_ask', {id, action: 'keep'})).outcome, 'declined');
  assert.equal(f.criteria()[0].state, 'paused');
  pick = 0;
  assert.equal((await f.call('cortex_criterion_ask', {id, action: 'keep'})).outcome, 'kept');
  assert.equal(f.criteria()[0].state, 'active');
});
