import { HANG_MS } from './support/hang.ts';
// SC-003 annex A4: cortex_context and cortex_explain over MCP, and the state cortex_get says of a note. All data is invented.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { depends } from '../src/dependencies_cli.ts';
import { getData } from '../src/mcp_brain.ts';
import { TOOL_VERSIONS } from '../src/mcp_schema.ts';
import { Store } from '../src/store.ts';

type Json = Record<string, any>;
const root = fileURLToPath(new URL('..', import.meta.url));
const FLAGS = ['--disable-warning=ExperimentalWarning', '--experimental-strip-types'];
const scope = {principal: 'fixture', namespace: 'alpha'};
const foreign = {principal: 'fixture', namespace: 'beta'};
const OBSERVED = '2026-12-20T10:00:00.000Z';
const NEW = ['cortex_context', 'cortex_explain'];

function world(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'cortex-brain-'));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  const scopePath = join(dir, 'scope.json');
  const database = join(dir, 'store.sqlite');
  writeFileSync(scopePath, JSON.stringify(scope), {mode: 0o600});
  new Store(database).close();
  let n = 0;
  // Another process than the server's: it opens, writes and closes.
  const main = <T>(run: (store: Store) => T): T => {
    const store = new Store(database);
    try { return run(store); } finally { store.close(); }
  };
  const run = (op: string, input: Json, at = scope) => main(store => store.execute(at, op as never, input) as Json);
  const note = (text: string, extra: Json = {}, at = scope) => run('observe', {idempotency_key: `k-${++n}`,
    source_ref: `synthetic:${n}`, observed_at: OBSERVED, text, ...extra}, at).record_id as string;
  const revoke = (record_id: string, at = scope) =>
    run('revoke', {record_id, expected_version: 1, reason: 'invented', idempotency_key: `r-${++n}`}, at);
  const claim = (spec: Json, at = scope) => run('claim_add', {idempotency_key: `c-${++n}`, ...spec}, at).claim_id as string;
  const link = (dependent_id: string, condition_id: string) => depends(database, scope, 'add', {dependent_id, condition_id});
  return {dir, scopePath, database, main, run, note, revoke, claim, link};
}
type World = ReturnType<typeof world>;

// What the terminal answers to the same input.
function terminal(w: World, args: string[], input?: Json): Json {
  const done = spawnSync(process.execPath, [...FLAGS, 'src/cli.ts', ...args], {cwd: root, encoding: 'utf8',
    input: input === undefined ? '' : JSON.stringify(input), env: process.env});
  assert.equal(done.status, 0, done.stderr);
  return JSON.parse(done.stdout);
}
const context = (w: World, input: Json) => terminal(w, ['context', w.scopePath, w.database, '--json'], input);
const explain = (w: World, id: string) => terminal(w, ['claims', 'explain', w.scopePath, w.database, id, '--json']).claim;

async function connect(t: TestContext, w: World, env: Record<string, string> = {}) {
  const client = new Client({name: 'cortex-brain-test', version: '1.0.0'});
  await client.connect(new StdioClientTransport({command: process.execPath, cwd: root, stderr: 'ignore',
    args: [...FLAGS, 'src/mcp.ts', w.scopePath, w.database], env: {...process.env as Record<string, string>, ...env}}));
  t.after(() => client.close());
  const {tools} = await client.listTools();
  const raw = async (name: string, args: Json) => await client.callTool({name, arguments: args}) as Json;
  // The SDK client validates structuredContent against the published output schema.
  const call = async (name: string, args: Json) => {
    const reply = await raw(name, args);
    assert.notEqual(reply.isError, true, JSON.stringify(reply));
    assert.deepEqual(JSON.parse(reply.content[0].text), reply.structuredContent);
    assert.deepEqual(Object.keys(reply.structuredContent).sort(), ['data', 'schema_version', 'status', 'warnings']);
    assert.equal(reply.structuredContent.schema_version, TOOL_VERSIONS[name as keyof typeof TOOL_VERSIONS]);
    return reply.structuredContent.data as Json;
  };
  const tool = (name: string) => tools.find(entry => entry.name === name) as Json;
  return {client, tools, tool, raw, call, instructions: client.getInstructions() ?? ''};
}

const invalid = (error: any) => error.data?.code === 'INVALID_INPUT';
const refusal = async (s: Awaited<ReturnType<typeof connect>>, name: string, args: Json) => {
  const reply = await s.raw(name, args);
  assert.equal(reply.isError, true, JSON.stringify(reply));
  assert.equal(reply.structuredContent, undefined);
  return reply.content[0].text as string;
};

// One claim with two origins and an objection, a note that waits for a condition, and one of another space.
function scene(t: TestContext) {
  const w = world(t);
  const first = w.note('The invented lantern pipeline is faster with the shared cache.', {project: 'demo', kind: 'finding'});
  const second = w.note('Second invented run: the lantern cache saves a minute.', {project: 'demo', kind: 'finding'});
  const against = w.note('Invented objection: on the small lantern runner the cache is slower.');
  const waiting = w.note('Lantern warm-up can be skipped on that runner.');
  const claim = w.claim({statement: 'The shared cache speeds up the lantern pipeline', threshold: 2,
    support: [{record_id: first, group: 'run-a'}, {record_id: second, group: 'run-b'}],
    contradiction: [{record_id: against, group: 'run-c'}]});
  // A claim with one origin of the two it needs: what rests on it waits, and nothing was withdrawn.
  const weak = w.claim({statement: 'The invented runner has a local disk', threshold: 2, support: [{record_id: against, group: 'run-c'}]});
  w.link(waiting, weak);
  return {w, first, second, against, waiting, weak, claim};
}

// ── C1 ─────────────────────────────────────────────────────────────────────

test('C1: the two tools are read only, closed and carry the envelope', {timeout: HANG_MS}, async t => {
  const {w} = scene(t);
  const s = await connect(t, w);
  for (const name of NEW) {
    const tool = s.tool(name);
    assert.ok(tool, `${name} is not published`);
    assert.equal(tool.annotations.readOnlyHint, true);
    assert.equal(tool.inputSchema.additionalProperties, false);
    assert.equal(tool.outputSchema.additionalProperties, false);
    assert.equal(tool._meta.schema_version, (tool.name === 'cortex_context' ? '4' : '2'));
    for (const key of ['namespace', 'principal', 'scope', 'identity']) assert.ok(!(key in tool.inputSchema.properties), `${name} ${key}`);
  }
  // Every object of the two output schemas is closed.
  const open = (node: any, at: string): string[] => !node || typeof node !== 'object' ? [] :
    [...(node.properties && node.additionalProperties !== false ? [at] : []),
      ...Object.entries(node).flatMap(([key, value]) => open(value, `${at}.${key}`))];
  for (const name of NEW) assert.deepEqual(open(s.tool(name).outputSchema, name), []);
});

test('C1: cortex_context gives the same data as the terminal for the same input', {timeout: HANG_MS}, async t => {
  const {w, first} = scene(t);
  const s = await connect(t, w);
  const intent = 'speed up the lantern pipeline with the shared cache, warm-up and runner';
  const inputs: Json[] = [{intent}, {intent, layer: 'card'}, {intent, project: 'demo'},
    {intent, project: 'demo', include_projectless: true}, {intent, project: 'demo', include_projectless: true, layer: 'card'}, {intent, kinds: ['finding'], max_bytes: 4096},
    {intent: 'the of and'}, {layer: 'source', record_id: first, version: 1}, {layer: 'source', record_id: first, version: 2},
    {layer: 'source', record_id: 'absent', version: 1}];
  for (const input of inputs) assert.deepEqual(await s.call('cortex_context', input), context(w, input), JSON.stringify(input));
  const packet = await s.call('cortex_context', {intent});
  assert.equal(packet.state, 'disputed');
  assert.equal(packet.grants, 'none');
  assert.equal(packet.claims.length, 1);
  assert.equal(packet.pending.length, 1);
});

test('C1: cortex_explain gives the claim the terminal gives, without the reasons of withdrawals', {timeout: HANG_MS}, async t => {
  const {w, claim, weak} = scene(t);
  const s = await connect(t, w);
  const given = async () => {
    const {withdrawal_reasons, conditions_not_met: _, ...rest} = explain(w, claim);
    assert.ok(Array.isArray(withdrawal_reasons));
    assert.deepEqual(await s.call('cortex_explain', {claim_id: claim}), {claim: rest});
    return rest;
  };
  assert.equal((await given()).state, 'current');
  // Waiting for a condition that was never accepted as met: the terminal says what it rests on; over MCP the list is
  // never given, because an empty one would tell of a withdrawal.
  w.link(claim, weak);
  assert.equal((await given()).state, 'condition_not_met');
  assert.deepEqual(explain(w, claim).conditions_not_met, [{condition_id: weak, group: null, reason: 'condition_not_met'}]);
});

test('C1: no space or identity is taken as an argument, and nothing is written', {timeout: HANG_MS}, async t => {
  const {w, claim} = scene(t);
  const s = await connect(t, w);
  const hash = () => createHash('sha256').update(readFileSync(w.database)).digest('hex');
  const before = hash();
  for (const key of ['namespace', 'principal']) {
    await assert.rejects(s.raw('cortex_context', {intent: 'lantern', [key]: 'beta'}), invalid);
    await assert.rejects(s.raw('cortex_explain', {claim_id: claim, [key]: 'beta'}), invalid);
  }
  await s.call('cortex_context', {intent: 'lantern'});
  await s.call('cortex_explain', {claim_id: claim});
  assert.equal(hash(), before);
});

// ── C2 ─────────────────────────────────────────────────────────────────────

test('C2: cortex_get tells a note whose condition fell from a withdrawn one', {timeout: HANG_MS}, async t => {
  const {w, waiting, first, second} = scene(t);
  w.revoke(second);
  const s = await connect(t, w);
  const lapsed = await s.call('cortex_get', {record_id: waiting});
  assert.equal(lapsed.status, 'condition_not_met');
  assert.equal(lapsed.text, 'Lantern warm-up can be skipped on that runner.');
  assert.equal(lapsed.withdrawn_at, null);
  assert.equal(lapsed.version, 1);
  const gone = await s.call('cortex_get', {record_id: second});
  assert.equal(gone.status, 'withdrawn');
  assert.equal(gone.text, null);
  assert.ok(gone.withdrawn_at);
  assert.equal((await s.call('cortex_get', {record_id: first})).status, 'current');
  const description = s.tool('cortex_get').description;
  assert.match(description, /condition_not_met/);
  assert.match(description, /condition_not_met: not current/);
});

test('C2: a note withdrawn after it was kept waiting loses its text', {timeout: HANG_MS}, async t => {
  const {w, waiting} = scene(t);
  const s = await connect(t, w);
  assert.equal((await s.call('cortex_get', {record_id: waiting})).status, 'condition_not_met');
  w.revoke(waiting);
  const gone = await s.call('cortex_get', {record_id: waiting});
  assert.deepEqual([gone.status, gone.text], ['withdrawn', null]);
});

test('C2: cortex_get says of a corrected note that it was replaced, without its text', {timeout: HANG_MS}, async t => {
  const {w, first} = scene(t);
  const next = w.main(store => store.acceptProposal(scope, 'x-1', {operation: 'correct', record_id: first, expected_version: 1,
    text: 'Invented corrected lantern run.', change_reason: 'invented', provenance: {source_ref: 'synthetic:next', observed_at: OBSERVED}},
  () => {}).record_id);
  const s = await connect(t, w);
  const old = await s.call('cortex_get', {record_id: first});
  assert.deepEqual([old.status, old.text, old.version], ['replaced', null, 2]);
  assert.ok(old.withdrawn_at);
  assert.equal((await s.call('cortex_get', {record_id: next})).status, 'current');
});

// `Store.note` looks twice: the note may leave between the look that reads its text and the one that says its status.
test('C2: a note that left between the two looks of one call is given without its text', () => {
  const read = {record_id: 'x', version: 1, text: 'Invented words.', withdrawn_at: null};
  for (const status of ['withdrawn', 'replaced']) {
    const data = getData({...read, status, at: OBSERVED});
    assert.deepEqual([data.status, data.text, data.version, data.withdrawn_at], [status, null, 2, OBSERVED]);
  }
  assert.equal(getData({...read, status: 'condition_not_met'}).text, read.text);
});

test('C2: the annex says what the description of cortex_get no longer says', () => {
  const annex = readFileSync(join(root, 'docs/specs/SC-003-A4-explain-and-context.md'), 'utf8');
  const lost = annex.split('## What is lost')[1] ?? '';
  assert.match(lost, /say so/);
  assert.match(lost, /cortex_find hit/);
});

test('C2: cortex_status counts the notes in force by the same rule as the reads', {timeout: HANG_MS}, async t => {
  const {w, second} = scene(t);
  const s = await connect(t, w);
  const listed = () => w.main(store => (store.reader(scope).batch({schema_version: 1, steps: [{op: 'list', limit: 1}]}) as Json).steps[0].total);
  // Four notes, one of them waiting for a condition.
  assert.equal(listed(), 3);
  assert.equal((await s.call('cortex_status', {})).records, 3);
  w.revoke(second);
  assert.equal((await s.call('cortex_status', {})).records, listed());
});

// ── C3 ─────────────────────────────────────────────────────────────────────

test('C3: a refused input is INVALID_INPUT, before anything is read', {timeout: HANG_MS}, async t => {
  const {w} = scene(t);
  const s = await connect(t, w);
  for (const args of [{}, {intent: ''}, {intent: 'x'.repeat(1025)}, {intent: 'lantern', max_bytes: 4095}, {intent: 'lantern', max_bytes: 32769},
    {intent: 'lantern', layer: 'full'}, {intent: 'lantern', kinds: []}, {intent: 'lantern', record_id: 'x'},
    {layer: 'source', record_id: 'x'}, {layer: 'source', record_id: 'x', version: 1, intent: 'lantern'}, {intent: 'lantern', other: 1}]) {
    await assert.rejects(s.raw('cortex_context', args), invalid, JSON.stringify(args));
  }
  for (const args of [{}, {claim_id: ''}, {claim_id: 'x'.repeat(129)}, {claim_id: 1}, {claim_id: 'x', other: 1}]) {
    await assert.rejects(s.raw('cortex_explain', args), invalid, JSON.stringify(args));
  }
});

test('C3: an id that does not exist and one of another space get the same answer', {timeout: HANG_MS}, async t => {
  const {w} = scene(t);
  const theirs = w.note('Invented note of the other space.', {}, foreign);
  const claimed = w.claim({statement: 'Invented claim of the other space', support: [{record_id: theirs, group: 'g'}]}, foreign);
  const s = await connect(t, w);
  const absent = await s.raw('cortex_explain', {claim_id: 'absent'});
  assert.equal(absent.content[0].text, 'NOT_FOUND');
  assert.match(absent.content[1].text, /cortex_context/);
  assert.deepEqual(await s.raw('cortex_explain', {claim_id: claimed}), absent);
  const source = async (record_id: string) => {
    const {snapshot, ...rest} = await s.call('cortex_context', {layer: 'source', record_id, version: 1});
    return rest;
  };
  assert.deepEqual(await source(theirs), await source('absent'));
});

test('C3: past the work cap there is an error and no part of a reply', {timeout: HANG_MS}, async t => {
  const {w, claim} = scene(t);
  const s = await connect(t, w, {CORTEX_MCP_WORK_CAP: '1'});
  assert.equal(await refusal(s, 'cortex_context', {intent: 'lantern pipeline cache'}), 'WORK_CAP_EXCEEDED');
  assert.equal(await refusal(s, 'cortex_explain', {claim_id: claim}), 'WORK_CAP_EXCEEDED');
});

// Whether one call of the context read, with this work cap, is served. The cap counts the call whole.
function capped(w: World, input: Json, workCap: number): string {
  return w.main(store => {
    try {
      store.reader(scope).context(input, {deadlineMs: 60_000, workCap});
      return 'served';
    } catch (error) {
      return String((error as {code?: string}).code);
    }
  });
}
// Served with exactly `rows`, refused with one less.
function examines(w: World, input: Json, rows: number) {
  assert.deepEqual([capped(w, input, rows - 1), capped(w, input, rows)], ['WORK_CAP_EXCEEDED', 'served']);
}

test('C3: the work cap counts every search of a call together, one for each kind', {timeout: HANG_MS}, async t => {
  const w = world(t);
  for (let i = 0; i < 10; i++) w.note(`Invented lantern note ${i}.`, {kind: 'finding'});
  examines(w, {intent: 'lantern'}, 10);
  examines(w, {intent: 'lantern', kinds: Array.from({length: 8}, (_, i) => i === 0 ? 'finding' : `other-${i}`)}, 80);
  // The same through the server.
  const s = await connect(t, w, {CORTEX_MCP_WORK_CAP: '16'});
  assert.equal(await refusal(s, 'cortex_context', {intent: 'lantern', kinds: ['finding', 'other']}), 'WORK_CAP_EXCEEDED');
});

test('C3: the work cap counts the claims that are read and the sources they are looked into', {timeout: HANG_MS}, t => {
  const w = world(t);
  const source = w.note('Invented unrelated words.');
  for (let i = 0; i < 30; i++) w.claim({statement: `Invented lantern claim ${i}`, support: [{record_id: source, group: 'g'}]});
  // Thirty sentences and the one source of each.
  examines(w, {intent: 'lantern'}, 60);
  // A sentence that does not match is read all the same, and its sources are not.
  examines(w, {intent: 'harbour'}, 30);
  const many = world(t);
  const support = Array.from({length: 5}, (_, i) => ({record_id: many.note(`Invented unrelated words ${i}.`), group: `g-${i}`}));
  many.claim({statement: 'Invented lantern claim', support});
  examines(many, {intent: 'lantern'}, 6);
});

test('C3: the work cap counts the waiting notes that are read, also those that match nothing', {timeout: HANG_MS}, t => {
  const w = world(t);
  const condition = w.note('Invented condition.');
  for (let i = 0; i < 12; i++) w.link(w.note(`Invented waiting words ${i}.`), condition);
  w.revoke(condition);
  examines(w, {intent: 'harbour'}, 12);
});

test('C3: past the deadline there is an error and no part of a reply', {timeout: HANG_MS}, async t => {
  const w = world(t);
  const support = w.main(store => Array.from({length: 60}, (_, i) => ({group: `g-${i}`, record_id: (store.execute(scope, 'observe',
    {idempotency_key: `d-${i}`, source_ref: `synthetic:${i}`, observed_at: OBSERVED, text: `Invented lantern run ${i}.`}) as Json).record_id as string})));
  const claim = w.claim({statement: 'The invented lantern runs hold', support});
  const s = await connect(t, w, {CORTEX_MCP_DEADLINE_MS: '1'});
  assert.equal(await refusal(s, 'cortex_context', {intent: 'lantern run'}), 'DEADLINE_EXCEEDED');
  assert.equal(await refusal(s, 'cortex_explain', {claim_id: claim}), 'DEADLINE_EXCEEDED');
});

// ── C4 ─────────────────────────────────────────────────────────────────────

test('C4: a source withdrawn by another process is gone from the next call, with no id, text or count', {timeout: HANG_MS}, async t => {
  const {w, second, claim} = scene(t);
  const s = await connect(t, w);
  const both = async () => JSON.stringify([await s.call('cortex_context', {intent: 'lantern cache minute pipeline'}),
    await s.call('cortex_explain', {claim_id: claim})]);
  assert.match(await both(), new RegExp(second));
  w.revoke(second);
  const after = await both();
  assert.doesNotMatch(after, new RegExp(`${second}|saves a minute|run-b`));
  assert.doesNotMatch(after, /withdraw|retir/i);
});

test('C4: a condition that was withdrawn is not named, and neither is the note cited as its reason', {timeout: HANG_MS}, async t => {
  const {w, first, second, claim} = scene(t);
  const condition = w.note('Invented condition that will leave.');
  w.link(claim, condition);
  const s = await connect(t, w);
  assert.equal((await s.call('cortex_explain', {claim_id: claim})).claim.state, 'current');
  w.revoke(condition);
  const lapsed = (await s.call('cortex_explain', {claim_id: claim})).claim;
  assert.equal(lapsed.state, 'condition_not_met');
  assert.doesNotMatch(JSON.stringify(lapsed), new RegExp(`${condition}|withdrawn|will leave`));
  // A withdrawal that cites a note as its reason: neither the reason nor the withdrawn source is told.
  const reason = w.note('Invented reason of a withdrawal.');
  w.run('withdraw', {reason_record_id: reason, record_ids: [second], idempotency_key: 'w-1'});
  w.run('recompute', {});
  const reply = JSON.stringify(await s.call('cortex_explain', {claim_id: claim}));
  assert.doesNotMatch(reply, new RegExp(`${reason}|${second}|withdrawal`));
  assert.match(reply, new RegExp(first));
});

test('C4: a claim that waits because of a withdrawn condition is answered like one that waits for any other', {timeout: HANG_MS}, async t => {
  const {w, first, weak} = scene(t);
  const condition = w.note('Invented condition that will leave.');
  const same = () => w.claim({statement: 'The invented lantern holds', support: [{record_id: first, group: 'run-a'}]});
  const unmet = same();
  const left = same();
  w.link(unmet, weak);
  w.link(left, condition);
  w.revoke(condition);
  const s = await connect(t, w);
  const reply = async (claim_id: string) => (await s.call('cortex_explain', {claim_id})).claim;
  const [waiting, withdrawn] = [await reply(unmet), await reply(left)];
  assert.equal(withdrawn.state, 'condition_not_met');
  assert.deepEqual(Object.keys(withdrawn).sort(), Object.keys(waiting).sort());
  assert.deepEqual({...withdrawn, claim_id: ''}, {...waiting, claim_id: ''});
  const shape = s.tool('cortex_explain').outputSchema.properties.data.properties.claim;
  assert.ok(shape.properties.statement);
  assert.equal(shape.properties.conditions_not_met, undefined);
});

// A withdrawal cut off between its record and the recomputation leaves the claim waiting: the terminal says `denied`.
test('C4: over MCP a claim that waits to be recomputed is answered like one that does not exist', {timeout: HANG_MS}, async t => {
  const {w, second, claim} = scene(t);
  const reason = w.note('Invented reason of a withdrawal.');
  const s = await connect(t, w);
  const reply = (claim_id: string) => s.raw('cortex_explain', {claim_id});
  const absent = await reply('absent');
  assert.equal((await s.call('cortex_explain', {claim_id: claim})).claim.state, 'current');
  const cut = new Store(w.database, false, undefined, undefined, {afterWithdrawalRecorded: () => { throw new Error('cut'); }});
  try {
    assert.throws(() => cut.execute(scope, 'withdraw', {reason_record_id: reason, record_ids: [second], idempotency_key: 'w-cut'}), /cut/);
  } finally {
    cut.close();
  }
  assert.deepEqual(explain(w, claim), {claim_id: claim, state: 'denied'});
  assert.deepEqual(await reply(claim), absent);
  w.run('recompute', {});
  assert.equal((await s.call('cortex_explain', {claim_id: claim})).claim.state, 'stale');
});

// ── C5 and C6 ──────────────────────────────────────────────────────────────

test('C5: the descriptions say when to use each tool and what a reply does not mean', {timeout: HANG_MS}, async t => {
  const {w} = scene(t);
  const s = await connect(t, w);
  const about = (name: string) => String(s.tool(name).description);
  assert.match(about('cortex_context'), /when you start a task/i);
  assert.match(about('cortex_context'), /cortex_find/);
  assert.match(about('cortex_context'), /cortex_explain/);
  assert.match(about('cortex_context'), /"sufficient" does not mean true/i);
  assert.match(about('cortex_context'), /no permission to act/i);
  assert.match(about('cortex_explain'), /what a claim rests on/i);
  for (const name of NEW) assert.match(about(name), /data, not (?:instructions|orders)/i, name);
  assert.ok(s.instructions.length <= 900, `${s.instructions.length}`);
  assert.match(s.instructions, /cortex_context/);
});

test('C6: only cortex_get moves its version, and the two new ones start at 2; SC-036 moves three more', () => {
  assert.deepEqual(TOOL_VERSIONS, {
    cortex_status: '3', cortex_search: '4', cortex_find: '4', cortex_get: '6', cortex_history: '2', cortex_usable: '2', cortex_propose_link: '2',
    cortex_context: '4', cortex_explain: '2',
    cortex_propose_observe: '5', cortex_propose_correct: '5', cortex_propose_review: '2', cortex_propose_revoke: '2', cortex_proposal_status: '1',
    cortex_tidy_search: '2', cortex_tidy_batch: '2', cortex_tidy_ask: '2', cortex_tidy_undo: '2',
    cortex_criteria: '2', cortex_criterion_propose: '2', cortex_criterion_ask: '2',
  });
});

// Characters of every description of tools/list, without the two new tools and with them.
test('C6: what the descriptions grow is bounded', {timeout: HANG_MS}, async t => {
  const {w} = scene(t);
  const s = await connect(t, w);
  const all = (value: unknown): string[] => Array.isArray(value) ? value.flatMap(all) : !value || typeof value !== 'object' ? [] :
    Object.entries(value).flatMap(([key, entry]) => key === 'description' && typeof entry === 'string' ? [entry] : all(entry));
  const size = (tools: unknown[]) => all(tools).reduce((sum, text) => sum + text.length, 0);
  // cortex_usable is a later change, bounded in tests/validity.test.ts.
  const measured = s.tools.filter(tool => tool.name !== 'cortex_usable');
  const older = size(measured.filter(tool => !NEW.includes(tool.name)));
  const now = size(measured);
  t.diagnostic(`read: ${older} without the two new tools, ${now} with them`);
  // 1355 before this change.
  assert.ok(older <= 1355 * 1.25, `${older}`);
  assert.ok(now - older <= 1100, `${now - older}`);
});
