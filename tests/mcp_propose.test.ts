import { proposalStore, setClock } from './support/clock.ts';
import { HANG_MS, measured } from './support/hang.ts';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import {
  chmodSync, existsSync, linkSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { DatabaseSync } from 'node:sqlite';
import { test, type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { LATEST_PROTOCOL_VERSION } from '@modelcontextprotocol/sdk/types.js';
import { MAX_PENDING_PER_PRINCIPAL, ProposalStore } from '../src/proposal_store.ts';
import { CortexError, Store } from '../src/store.ts';
import {advice} from '../src/mcp_schema.ts';

// G2 slice S6 (docs/plans/g2-mcp-stdio.md): cortex_propose_observe and cortex_propose_revoke over
// stdio, against SC-008. Synthetic data only. Acceptance is slice S7 and is not exercised here.

const root = fileURLToPath(new URL('..', import.meta.url));
const NODE_FLAGS = ['--disable-warning=ExperimentalWarning', '--experimental-strip-types'];
const READ_TOOLS = ['cortex_context', 'cortex_explain', 'cortex_find', 'cortex_get', 'cortex_history', 'cortex_search', 'cortex_status', 'cortex_usable'];
const PROPOSE = ['cortex_propose_correct', 'cortex_propose_link', 'cortex_propose_observe', 'cortex_propose_review', 'cortex_propose_revoke'];
// S7 adds the status tool; it proposes nothing and decides nothing (tests/sc008_s7_mcp.test.ts).
const ALL_TOOLS = [...READ_TOOLS, ...PROPOSE, 'cortex_proposal_status'].sort();
const scope = {principal: 'fixture', namespace: 'alpha'};
const OBSERVED = '2026-12-20T09:00:00Z';
type Json = Record<string, any>;

function fixture(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'cortex-propose-'));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  const scopeFile = (name: string, value: Json) => {
    const path = join(dir, name);
    writeFileSync(path, JSON.stringify(value), {mode: 0o600});
    return path;
  };
  const database = join(dir, 'store.sqlite');
  const store = new Store(database);
  const seed = (namespace: string, key: string) => (store.execute({principal: 'fixture', namespace}, 'observe', {
    source_ref: `fixture:${key}`, observed_at: OBSERVED, text: `greenhouse note ${key}`, idempotency_key: key,
  }) as {record_id: string}).record_id;
  const own = seed('alpha', 'own');
  const foreign = seed('beta', 'foreign');
  store.close();
  return {dir, database, own, foreign, scopeFile, scopePath: scopeFile('scope.json', scope), proposals: join(dir, 'proposals.sqlite')};
}
type Fixture = ReturnType<typeof fixture>;

const observe = (key = 'k1', extra: Json = {}): Json => ({
  text: 'the test greenhouse stays above twelve degrees', provenance: {source_ref: 'fixture:client', observed_at: OBSERVED},
  idempotency_key: key, expected_version: 0, ...extra,
});
const revoke = (id: string, key = 'r1', extra: Json = {}): Json => ({
  record_id: id, expected_version: 1, reason: 'synthetic reason', provenance: {source_ref: 'fixture:client', observed_at: OBSERVED},
  idempotency_key: key, ...extra,
});

// Hand-written newline-delimited JSON-RPC client, so the exact frames are what is asserted.
async function server(t: TestContext, f: Fixture, options: {proposals?: string | null, scopePath?: string} = {}) {
  const proposals = options.proposals === undefined ? f.proposals : options.proposals;
  const child = spawn(process.execPath, [...NODE_FLAGS, 'src/mcp.ts', options.scopePath ?? f.scopePath, f.database,
    ...(proposals === null ? [] : ['--proposals', proposals])], {cwd: root, stdio: ['pipe', 'pipe', 'pipe']});
  const exited = once(child, 'exit');
  let stderr = '';
  child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
  child.stdin.on('error', () => {});
  const pending = new Map<unknown, {resolve: (line: string) => void, reject: (error: Error) => void}>();
  createInterface({input: child.stdout}).on('line', line => {
    const message = JSON.parse(line) as Json;
    pending.get(message.id)?.resolve(line);
    pending.delete(message.id);
  });
  // 'close', not 'exit': an answer written just before the exit is still read first.
  child.once('close', code => {
    for (const {reject} of pending.values()) reject(new Error(`server exited with ${code}: ${stderr}`));
    pending.clear();
  });
  const stop = async () => {
    child.stdin.end();
    if (child.exitCode === null && child.signalCode === null) {
      const timer = setTimeout(() => child.kill('SIGKILL'), HANG_MS);
      await exited;
      clearTimeout(timer);
    }
  };
  t.after(stop);
  let next = 1;
  const send = (frame: Json) => child.stdin.write(JSON.stringify(frame) + '\n');
  // The response line as written by the server.
  const raw = (method: string, params: unknown) => new Promise<string>((resolve, reject) => {
    const id = next++;
    pending.set(id, {resolve, reject});
    send({jsonrpc: '2.0', id, method, params});
  });
  const request = async (method: string, params: unknown) => JSON.parse(await raw(method, params)) as Json;
  await request('initialize', {protocolVersion: LATEST_PROTOCOL_VERSION, capabilities: {},
    clientInfo: {name: 'cortex-propose-test', version: '9.9.9'}});
  send({jsonrpc: '2.0', method: 'notifications/initialized'});
  const call = (name: string, args: unknown) => request('tools/call', {name, arguments: args});
  // The result of a tools/call with the request id removed, byte for byte.
  const resultBytes = async (name: string, args: unknown) => JSON.stringify((await call(name, args)).result);
  const tools = async () => ((await request('tools/list', {})).result.tools as Json[]);
  return {child, exited, raw, request, call, resultBytes, tools, send, stop, stderr: () => stderr};
}

function receiptOf(response: Json): Json {
  assert.equal(response.error, undefined, JSON.stringify(response.error));
  assert.notEqual(response.result.isError, true, JSON.stringify(response.result));
  const body = response.result.structuredContent;
  assert.deepEqual(Object.keys(body), ['schema_version', 'status', 'data', 'warnings']);
  assert.deepEqual(JSON.parse(response.result.content[0].text), body);
  return body.data;
}

// SC-008 "Typed errors": a tool result with isError and structuredContent {error}.
function assertDomain(response: Json, code: string, cause?: unknown) {
  assert.equal(response.error, undefined, `${code}: ${JSON.stringify(response.error)}`);
  assert.deepEqual(response.result, {isError: true, structuredContent: {error: code}, content: [{type: 'text', text: code}, advice(code, cause)]});
}

function assertInvalid(response: Json, label: string) {
  assert.equal(response.result, undefined, `${label}: ${JSON.stringify(response.result)}`);
  assert.equal(response.error.code, -32602, label);
  assert.deepEqual([response.error.data.code, response.error.data.action], ['INVALID_INPUT', 'change'], label);
}

function rows(path: string): Json[] {
  if (!existsSync(path)) return [];
  const db = new DatabaseSync(path, {readOnly: true});
  try {
    return db.prepare('SELECT * FROM proposals ORDER BY rowid').all() as Json[];
  } finally {
    db.close();
  }
}

function mainState(f: Fixture) {
  const db = new DatabaseSync(f.database, {readOnly: true});
  const counts = db.prepare('SELECT (SELECT count(*) FROM records) AS records, (SELECT count(*) FROM receipts) AS receipts').get();
  db.close();
  const sha = (path: string) => existsSync(path) ? createHash('sha256').update(readFileSync(path)).digest('hex') : null;
  return {bytes: sha(f.database), ledger: sha(f.database + '.withdrawn'), counts: {...counts}};
}

function exportHash(f: Fixture): string {
  const store = new Store(f.database, true);
  try {
    return (store.execute(scope, 'export', {}) as {sha256: string}).sha256;
  } finally {
    store.close();
  }
}

test('without a proposal store the server is as before: the read tools, and the proposal names are unknown', {timeout: HANG_MS}, async t => {
  const f = fixture(t);
  const s = await server(t, f, {proposals: null});
  assert.deepEqual((await s.tools()).map(tool => tool.name).sort(), READ_TOOLS);
  for (const name of PROPOSE) {
    const response = await s.call(name, observe());
    assert.equal(response.error.code, -32602);
    assert.deepEqual(response.error.data, {code: 'UNKNOWN_TOOL', action: 'change'});
  }
  await s.stop();
  assert.deepEqual(readdirSync(f.dir).filter(name => name.startsWith('proposals')), []);
});

test('CORTEX_PROPOSALS_DB alone publishes nothing: only the launch argument does', {timeout: HANG_MS}, async t => {
  const f = fixture(t);
  const before = process.env.CORTEX_PROPOSALS_DB;
  process.env.CORTEX_PROPOSALS_DB = f.proposals;
  t.after(() => { if (before === undefined) delete process.env.CORTEX_PROPOSALS_DB; else process.env.CORTEX_PROPOSALS_DB = before; });
  const s = await server(t, f, {proposals: null});
  assert.deepEqual((await s.tools()).map(tool => tool.name).sort(), READ_TOOLS);
  assert.equal(existsSync(f.proposals), false);
});

test('discovery: closed and versioned schemas, no identity or decision argument, no tool that decides', {timeout: HANG_MS}, async t => {
  const f = fixture(t);
  const s = await server(t, f);
  const tools = await s.tools();
  assert.deepEqual(tools.map(tool => tool.name).sort(), ALL_TOOLS);
  for (const tool of tools.filter(tool => PROPOSE.includes(tool.name))) {
    assert.equal(tool.inputSchema.additionalProperties, false, tool.name);
    assert.equal(tool.inputSchema.properties.provenance.additionalProperties, false, tool.name);
    assert.deepEqual(tool.inputSchema.required,
      {cortex_propose_observe: ['text'], cortex_propose_correct: ['record_id', 'expected_version', 'text', 'reason'],
        cortex_propose_revoke: ['record_id', 'expected_version', 'reason'],
        cortex_propose_link: ['record_id', 'expected_version', 'condition_id', 'condition_version'],
        cortex_propose_review: ['record_id', 'expected_version']}[tool.name as string], tool.name);
    assert.doesNotMatch(Object.keys(tool.inputSchema.properties).join(' '),
      /namespace|principal|state|accept|reject|approv|decid|ttl|expires|proposal_id|path/i, tool.name);
    // Two closed forms: the envelope with the receipt, and the SC-008 refusal.
    const [success, refused] = tool.outputSchema.oneOf;
    assert.equal(success.additionalProperties, false, tool.name);
    assert.equal(success.properties.data.additionalProperties, false, tool.name);
    assert.deepEqual(success.properties.data.properties.state, {const: 'PENDING'}, tool.name);
    assert.equal(refused.additionalProperties, false, tool.name);
    assert.deepEqual(Object.keys(refused.properties), ['error'], tool.name);
    assert.equal(tool.annotations.readOnlyHint, false, tool.name);
    assert.equal(tool.annotations.destructiveHint, false, tool.name);
    assert.equal(tool._meta.schema_version, ['cortex_propose_revoke', 'cortex_propose_link', 'cortex_propose_review'].includes(tool.name) ? '2' : '5', tool.name);
  }
  for (const name of ['cortex_accept_proposal', 'cortex_reject_proposal', 'cortex_proposals_accept',
    'cortex_proposals_list', 'cortex_observe', 'cortex_revoke']) {
    const response = await s.call(name, {proposal_id: 'x'});
    assert.deepEqual(response.error.data, {code: 'UNKNOWN_TOOL', action: 'change'}, name);
  }
  for (const method of ['resources/list', 'prompts/list', 'proposals/accept']) {
    assert.equal((await s.request(method, {})).error.code, -32601, method);
  }
});

test('the SDK client proposes both changes; the store records the launch identity and the client as declared', {timeout: HANG_MS}, async t => {
  const f = fixture(t);
  const client = new Client({name: 'cortex-sdk-proposer', version: '1.2.3'});
  t.after(() => client.close());
  await client.connect(new StdioClientTransport({command: process.execPath,
    args: [...NODE_FLAGS, 'src/mcp.ts', f.scopePath, f.database, '--proposals', f.proposals], cwd: root}));
  await client.listTools(); // the client now validates structuredContent against the output schemas
  const first = await client.callTool({name: 'cortex_propose_observe', arguments: observe()});
  const second = await client.callTool({name: 'cortex_propose_revoke', arguments: revoke(f.own)});
  const receipts = [first, second].map(result => (result.structuredContent as Json).data as Json);
  for (const [index, receipt] of receipts.entries()) {
    assert.deepEqual(Object.keys(receipt),
      ['schema_version', 'proposal_id', 'operation', 'state', 'payload_hash', 'proposed_at', 'expires_at', 'receipt']);
    assert.equal(receipt.operation, index ? 'revoke' : 'observe');
    assert.equal(receipt.state, 'PENDING');
    assert.match(receipt.payload_hash, /^[0-9a-f]{64}$/);
    assert.equal(Date.parse(receipt.expires_at) - Date.parse(receipt.proposed_at), 7 * 86_400_000);
  }
  // A typed refusal passes the SDK client's validation too.
  const stale = await client.callTool({name: 'cortex_propose_revoke', arguments: revoke(f.own, 'r2', {expected_version: 2})});
  assert.equal(stale.isError, true);
  assert.deepEqual(stale.structuredContent, {error: 'STALE_VERSION'});
  const stored = rows(f.proposals);
  assert.equal(stored.length, 2);
  for (const row of stored) {
    assert.equal(row.principal, 'fixture');
    assert.equal(row.namespace, 'alpha');
    assert.equal(row.state, 'PENDING');
    assert.equal(row.client_name, 'cortex-sdk-proposer');
    assert.equal(row.client_version, '1.2.3');
  }
  assert.equal(statSync(f.proposals).mode & 0o777, 0o600);
});

test('a client name the store cannot hold is dropped, not a refusal', {timeout: HANG_MS}, async t => {
  const f = fixture(t);
  const client = new Client({name: 'x'.repeat(300), version: ' '});
  t.after(() => client.close());
  await client.connect(new StdioClientTransport({command: process.execPath,
    args: [...NODE_FLAGS, 'src/mcp.ts', f.scopePath, f.database, '--proposals', f.proposals], cwd: root}));
  const result = await client.callTool({name: 'cortex_propose_observe', arguments: observe()});
  assert.notEqual(result.isError, true);
  assert.deepEqual([rows(f.proposals)[0]!.client_name, rows(f.proposals)[0]!.client_version], [null, null]);
});

test('a proposal session changes neither a byte of the main database, nor its ledger, export or search', {timeout: HANG_MS}, async t => {
  const f = fixture(t);
  const hash = exportHash(f);
  const before = mainState(f);
  const s = await server(t, f);
  const search = () => s.resultBytes('cortex_search', {query: 'greenhouse', limit: 10});
  const hits = await search();
  receiptOf(await s.call('cortex_propose_observe', observe()));
  receiptOf(await s.call('cortex_propose_observe', observe()));
  assertDomain(await s.call('cortex_propose_observe', observe('k1', {text: 'another text'})), 'CONFLICT');
  receiptOf(await s.call('cortex_propose_revoke', revoke(f.own)));
  receiptOf(await s.call('cortex_propose_revoke', revoke(f.own, 'r-competing')));
  assertDomain(await s.call('cortex_propose_revoke', revoke(f.own, 'r1', {reason: 'other'})), 'CONFLICT');
  assertDomain(await s.call('cortex_propose_revoke', revoke(f.foreign, 'r2')), 'NOT_FOUND');
  assertDomain(await s.call('cortex_propose_revoke', revoke(f.own, 'r3', {expected_version: 9})), 'STALE_VERSION');
  assertInvalid(await s.call('cortex_propose_observe', observe('k9', {namespace: 'beta'})), 'forged namespace');
  assert.equal(await search(), hits);
  await s.stop();
  assert.deepEqual(mainState(f), before);
  assert.equal(exportHash(f), hash);
});

test('replay: byte-identical receipt, also after a restart; a changed field is CONFLICT; identities are independent', {timeout: HANG_MS}, async t => {
  const f = fixture(t);
  const s = await server(t, f);
  const observed = await s.resultBytes('cortex_propose_observe', observe());
  const revoked = await s.resultBytes('cortex_propose_revoke', revoke(f.own, 'k1')); // same key, other tool: independent
  assert.notEqual(revoked, observed);
  assert.equal(await s.resultBytes('cortex_propose_observe', observe()), observed);
  // Key order and timestamp spelling of the same instant are the same canonical payload.
  const reordered = {expected_version: 0, idempotency_key: 'k1', provenance: {observed_at: '2026-12-20T09:00:00.000Z', source_ref: 'fixture:client'},
    text: observe().text};
  assert.equal(await s.resultBytes('cortex_propose_observe', reordered), observed);
  for (const changed of [{text: 'changed'}, {provenance: {source_ref: 'fixture:other', observed_at: OBSERVED}},
    {provenance: {source_ref: 'fixture:client', observed_at: '2026-12-20T09:00:01Z'}}]) {
    assertDomain(await s.call('cortex_propose_observe', observe('k1', changed)), 'CONFLICT');
  }
  for (const changed of [{record_id: 'other'}, {expected_version: 2}, {reason: 'changed'},
    {provenance: {source_ref: 'fixture:other', observed_at: OBSERVED}}]) {
    // CONFLICT wins over the advisory check: the key is looked up first.
    assertDomain(await s.call('cortex_propose_revoke', revoke(f.own, 'k1', changed)), 'CONFLICT');
  }
  assert.equal(rows(f.proposals).length, 2);
  await s.stop();

  const again = await server(t, f);
  assert.equal(await again.resultBytes('cortex_propose_observe', observe()), observed);
  assert.equal(await again.resultBytes('cortex_propose_revoke', revoke(f.own, 'k1')), revoked);
  await again.stop();

  for (const [name, identity] of [['bob.json', {...scope, principal: 'bob'}], ['gamma.json', {...scope, namespace: 'gamma'}]] as const) {
    const other = await server(t, f, {scopePath: f.scopeFile(name, identity)});
    assert.notEqual(await other.resultBytes('cortex_propose_observe', observe()), observed, name);
    await other.stop();
  }
  assert.equal(rows(f.proposals).length, 4);
});

test('an identical replay of a revoke already applied returns its receipt, not STALE_VERSION (gap G8)', {timeout: HANG_MS}, async t => {
  const f = fixture(t);
  const s = await server(t, f);
  const first = await s.resultBytes('cortex_propose_revoke', revoke(f.own));
  await s.stop();
  const store = new Store(f.database);
  store.execute(scope, 'revoke', {record_id: f.own, expected_version: 1, reason: 'applied by the operator', idempotency_key: 'op-1'});
  store.close();
  const again = await server(t, f);
  assert.equal(await again.resultBytes('cortex_propose_revoke', revoke(f.own)), first);
  assertDomain(await again.call('cortex_propose_revoke', revoke(f.own, 'r-new')), 'STALE_VERSION');
});

test('a replay returns the original receipt after the proposal expired or a restore ended it', {timeout: HANG_MS}, async t => {
  const f = fixture(t);
  const s = await server(t, f);
  const receipt = await s.resultBytes('cortex_propose_observe', observe());
  const other = new ProposalStore(f.proposals, {mainPath: f.database});
  other.invalidateNamespace('alpha');
  other.close();
  assert.equal(await s.resultBytes('cortex_propose_observe', observe()), receipt);
  assert.equal(rows(f.proposals).length, 1);
  assert.equal(rows(f.proposals)[0]!.state, 'FAILED');
});

test('an id of another namespace and an absent id answer the same bytes, with no trace on stderr', {timeout: HANG_MS}, async t => {
  const f = fixture(t);
  const s = await server(t, f);
  const absent = await s.resultBytes('cortex_propose_revoke', revoke('00000000-0000-4000-8000-000000000000'));
  const other = await s.resultBytes('cortex_propose_revoke', revoke(f.foreign, 'r2'));
  assert.equal(other, absent);
  assert.equal(await s.resultBytes('cortex_propose_revoke', revoke(f.foreign, 'r3', {expected_version: 7})), absent);
  assertDomain({result: JSON.parse(absent)}, 'NOT_FOUND');
  assert.equal(rows(f.proposals).length, 0);
  assert.equal(s.stderr(), '');
});

test('the launch identity is the only one: forged identity, decision and unknown arguments are INVALID_INPUT', {timeout: HANG_MS}, async t => {
  const f = fixture(t);
  const s = await server(t, f);
  for (const [name, args] of [['cortex_propose_observe', observe()], ['cortex_propose_revoke', revoke(f.own)]] as const) {
    for (const key of ['namespace', 'principal', 'state', 'approved', 'approver', 'accept', 'action', 'expires_at', 'ttl_ms', 'proposal_id']) {
      assertInvalid(await s.call(name, {...args, [key]: 'x'}), `${name} ${key}`);
    }
    assertInvalid(await s.call(name, {...args, provenance: {...args.provenance, principal: 'x'}}), `${name} provenance key`);
    for (const bad of [null, [], 'text', 7]) assertInvalid(await s.call(name, bad), `${name} arguments ${JSON.stringify(bad)}`);
    assertInvalid(await s.request('tools/call', {name}), `${name} without arguments`);
    assertInvalid(await s.request('tools/call', {name, arguments: args, task: {ttl: 1000}}), `${name} task`);
    // What the schema requires; the server fills in the rest.
    for (const missing of name === 'cortex_propose_observe' ? ['text'] : ['record_id', 'expected_version', 'reason']) {
      const {[missing]: _, ...rest} = args;
      assertInvalid(await s.call(name, rest), `${name} without ${missing}`);
    }
  }
  assert.equal(rows(f.proposals).length, 0);
  assert.equal(s.stderr(), '');
});

test('size and type bounds of SC-008: the limit is accepted, one byte more is INVALID_INPUT', {timeout: HANG_MS}, async t => {
  const f = fixture(t);
  const s = await server(t, f);
  const prov = (source_ref: string) => ({provenance: {source_ref, observed_at: OBSERVED}});
  const good: Array<[string, Json]> = [
    ['cortex_propose_observe', observe('t', {text: 'é'.repeat(32768)})],
    ['cortex_propose_observe', observe('s', prov('s'.repeat(1024)))],
    ['cortex_propose_observe', observe('k'.repeat(256))],
    // The longest frame a text within bounds can need: every byte escaped as six characters.
    ['cortex_propose_observe', observe('\u0001'.repeat(256), {text: '\u0001'.repeat(65536), ...prov('\u0001'.repeat(1024))})],
    ['cortex_propose_revoke', revoke(f.own, 'why', {reason: 'r'.repeat(1024)})],
  ];
  for (const [name, args] of good) receiptOf(await s.call(name, args));
  // 128 bytes pass the bound and reach the advisory check.
  assertDomain(await s.call('cortex_propose_revoke', revoke('i'.repeat(128))), 'NOT_FOUND');
  const bad: Array<[string, Json]> = [
    ['cortex_propose_observe', observe('a', {text: 'x'.repeat(65537)})],
    ['cortex_propose_observe', observe('a', {text: 'é'.repeat(32768) + 'x'})],
    ['cortex_propose_observe', observe('a', {text: '   '})],
    ['cortex_propose_observe', observe('a', {text: 'nul\0'})],
    ['cortex_propose_observe', observe('a', {text: 'lone \ud800'})],
    ['cortex_propose_observe', observe('a', {text: 5})],
    ['cortex_propose_observe', observe('a', prov('s'.repeat(1025)))],
    ['cortex_propose_observe', observe('a', prov(' '))],
    ['cortex_propose_observe', observe('a', {provenance: 'fixture'})],
    ['cortex_propose_observe', observe('a', {provenance: {source_ref: 'f', observed_at: '2026-12-20T09:00:00+01:00'}})],
    ['cortex_propose_observe', observe('k'.repeat(257))],
    ['cortex_propose_observe', observe('')],
    ['cortex_propose_observe', observe('a', {expected_version: 1})],
    ['cortex_propose_observe', observe('a', {expected_version: '0'})],
    ['cortex_propose_revoke', revoke('i'.repeat(129))],
    ['cortex_propose_revoke', revoke(f.own, 'a', {reason: 'r'.repeat(1025)})],
    ['cortex_propose_revoke', revoke(f.own, 'a', {expected_version: 0})],
    ['cortex_propose_revoke', revoke(f.own, 'a', {expected_version: 2 ** 53})],
    ['cortex_propose_revoke', revoke(f.own, 'a', {expected_version: 1.5})],
  ];
  for (const [name, args] of bad) assertInvalid(await s.call(name, args), JSON.stringify(args).slice(0, 120));
  assert.equal(rows(f.proposals).length, good.length);
});

test('pending quota: LIMIT_EXCEEDED changes nothing, replays keep answering, the quota is checked before the revoke target', {timeout: HANG_MS}, async t => {
  const f = fixture(t);
  const s = await server(t, f);
  const first = await s.resultBytes('cortex_propose_observe', observe());
  const fill = new ProposalStore(f.proposals, {mainPath: f.database});
  for (let i = 1; i < MAX_PENDING_PER_PRINCIPAL; i++) fill.create(scope, 'observe', observe(`fill-${i}`));
  fill.close();
  assertDomain(await s.call('cortex_propose_observe', observe('over')), 'LIMIT_EXCEEDED');
  assertDomain(await s.call('cortex_propose_revoke', revoke(f.own)), 'LIMIT_EXCEEDED');
  assertDomain(await s.call('cortex_propose_revoke', revoke('absent')), 'LIMIT_EXCEEDED');
  assert.equal(await s.resultBytes('cortex_propose_observe', observe()), first);
  assertDomain(await s.call('cortex_propose_observe', observe('k1', {text: 'changed'})), 'CONFLICT');
  assert.equal(rows(f.proposals).length, MAX_PENDING_PER_PRINCIPAL);
  const other = await server(t, f, {scopePath: f.scopeFile('bob.json', {...scope, principal: 'bob'})});
  receiptOf(await other.call('cortex_propose_observe', observe()));
});

test('store size ceiling: LIMIT_EXCEEDED over the wire, and a replay still answers', {timeout: HANG_MS}, async t => {
  const f = fixture(t);
  const s = await server(t, f);
  const first = await s.resultBytes('cortex_propose_observe', observe());
  const fill = new ProposalStore(f.proposals, {mainPath: f.database});
  const text = 'x'.repeat(65536);
  assert.throws(() => {
    for (let i = 0; i < 2000; i++) fill.create({principal: 'filler', namespace: `n${Math.floor(i / 200)}`}, 'observe', observe(`f${i}`, {text}));
  }, (error: unknown) => error instanceof CortexError && error.code === 'LIMIT_EXCEEDED');
  fill.close();
  const count = rows(f.proposals).length;
  assertDomain(await s.call('cortex_propose_observe', observe('big', {text})), 'LIMIT_EXCEEDED');
  assert.equal(await s.resultBytes('cortex_propose_observe', observe()), first);
  assert.equal(rows(f.proposals).length, count);
  assert.ok(statSync(f.proposals).size <= 64 * 1024 * 1024);
});

test('room freed by expired proposals can be used again (gap G9, expiry half)', t => {
  const f = fixture(t);
  let now = Date.parse('2026-12-23T10:00:00Z');
  const store = proposalStore(f.proposals, {mainPath: f.database, maxBytes: 512 * 1024, ttlMs: 60_000, now: () => now});
  t.after(() => store.close());
  const text = 'x'.repeat(65536);
  let made = 0;
  assert.throws(() => { for (; made < 100; made++) store.create(scope, 'observe', observe(`a${made}`, {text})); }, {code: 'LIMIT_EXCEEDED'});
  now += 61_000;
  store.create(scope, 'observe', observe('after', {text}));
});

test('the store runs the advisory check only for a new proposal under quota, inside the insert', t => {
  const f = fixture(t);
  const store = new ProposalStore(f.proposals, {mainPath: f.database, maxPending: 1});
  t.after(() => store.close());
  let calls = 0;
  const admit = () => { calls++; };
  assert.throws(() => store.create(scope, 'revoke', revoke('x'), {}, () => { throw new CortexError('NOT_FOUND'); }), {code: 'NOT_FOUND'});
  assert.equal(store.list().length, 0, 'a refused check inserts nothing');
  store.create(scope, 'revoke', revoke('x'), {}, admit);
  store.create(scope, 'revoke', revoke('x'), {}, admit);
  assert.throws(() => store.create(scope, 'revoke', revoke('y'), {}, admit), {code: 'CONFLICT'});
  assert.throws(() => store.create(scope, 'revoke', revoke('x', 'r2'), {}, admit), {code: 'LIMIT_EXCEEDED'});
  assert.equal(calls, 1);
});

test('expired identity: both tools refuse, also an identical replay, and neither database changes', {timeout: HANG_MS}, async t => {
  const f = fixture(t);
  const s = await server(t, f);
  receiptOf(await s.call('cortex_propose_observe', observe()));
  receiptOf(await s.call('cortex_propose_revoke', revoke(f.own)));
  await s.stop();
  const before = [readFileSync(f.proposals), mainState(f)] as const;
  const expired = await server(t, f, {scopePath: f.scopeFile('old.json', {...scope, expires_at: '2020-01-01T00:00:00Z'})});
  for (const [name, args] of [['cortex_propose_observe', observe()], ['cortex_propose_revoke', revoke(f.own)],
    ['cortex_propose_observe', observe('new')], ['cortex_propose_revoke', revoke('absent', 'r9')]] as const) {
    assertDomain(await expired.call(name, args), 'IDENTITY_EXPIRED');
  }
  // SC-008 order of checks: the shape is judged before the identity.
  assertInvalid(await expired.call('cortex_propose_observe', observe('a', {principal: 'x'})), 'shape first');
  await expired.stop();
  assert.deepEqual(readFileSync(f.proposals), before[0]);
  assert.deepEqual(mainState(f), before[1]);
});

test('unit: an injected clock moves the expiry boundary, and validation and expiry never touch the store', async t => {
  const {proposalHandler} = await import('../src/mcp_propose.ts');
  const touched: string[] = [];
  const failing = new Proxy({}, {get: (_, key) => { touched.push(String(key)); throw new Error('the store was opened'); }});
  let now = 1000;
  setClock(t, () => now);
  const handle = proposalHandler({
    identity: {scope, expiresAt: 2000}, clientInfo: () => undefined, diagnostic: () => {},
    proposals: failing as never, records: failing as never,
  });
  const invalid = (call: Json) => assert.throws(() => handle(call), (error: any) => error.data?.code === 'INVALID_INPUT');
  const base = {name: 'cortex_propose_observe'};
  for (const args of [observe('a', {namespace: 'beta'}), observe('a', {approved: true}), observe('a', {text: 'x'.repeat(65537)}), [], 'x', undefined]) {
    invalid({...base, arguments: args});
  }
  invalid({name: 'cortex_propose_revoke', arguments: revoke('i'.repeat(129))});
  now = 2000;
  assert.deepEqual(handle({...base, arguments: observe()}).structuredContent, {error: 'IDENTITY_EXPIRED'});
  assert.deepEqual(touched, []);
  now = 1999;
  assert.deepEqual(handle({...base, arguments: observe()}).structuredContent, {error: 'UNAVAILABLE'});
  assert.notDeepEqual(touched, []);
});

test('a locked proposal store is UNAVAILABLE: nothing stored, only the code on stderr, the server keeps serving', {timeout: HANG_MS}, async t => {
  const f = fixture(t);
  const s = await server(t, f);
  const lock = new DatabaseSync(f.proposals);
  lock.exec('BEGIN EXCLUSIVE');
  assertDomain(await s.call('cortex_propose_observe', observe('SECRETKEY', {text: 'SECRETTEXT',
    provenance: {source_ref: 'SECRETSOURCE', observed_at: OBSERVED}})), 'UNAVAILABLE', {errcode: 5});
  lock.exec('ROLLBACK');
  lock.close();
  assert.equal(rows(f.proposals).length, 0);
  receiptOf(await s.call('cortex_propose_observe', observe()));
  assert.equal(s.stderr(), '{"error":"UNAVAILABLE"}\n');
});

test('disconnect while a proposal waits for a lock: exit within 2000 ms and nothing half-written', {timeout: HANG_MS}, async t => {
  const f = fixture(t);
  const s = await server(t, f);
  const lock = new DatabaseSync(f.proposals);
  t.after(() => lock.close());
  lock.exec('BEGIN EXCLUSIVE');
  const started = Date.now();
  s.send({jsonrpc: '2.0', id: 90, method: 'tools/call', params: {name: 'cortex_propose_observe', arguments: observe()}});
  s.child.stdin.end();
  const [code] = await s.exited;
  assert.equal(code, 0, s.stderr());
  measured(t, Date.now() - started, 2000, 'exit while waiting for the proposal store');
  lock.exec('ROLLBACK');
  assert.equal(rows(f.proposals).length, 0);
});

test('disconnect while a revoke check waits for the main database: UNAVAILABLE, exit within 2000 ms, nothing queued', {timeout: HANG_MS}, async t => {
  const f = fixture(t);
  const s = await server(t, f);
  const lock = new DatabaseSync(f.database);
  t.after(() => lock.close());
  lock.exec('BEGIN EXCLUSIVE');
  const started = Date.now();
  const answer = s.call('cortex_propose_revoke', revoke(f.own));
  s.child.stdin.end();
  const [code] = await s.exited;
  const took = Date.now() - started;
  assert.equal(code, 0, s.stderr());
  measured(t, took, 2000, 'exit while waiting for the main database');
  assertDomain(await answer, 'UNAVAILABLE', {errcode: 5});
  lock.exec('ROLLBACK');
  assert.equal(rows(f.proposals).length, 0);
});

test('disconnect right after a proposal call leaves it whole or absent, and a replay agrees',{timeout: HANG_MS}, async t => {
  const f = fixture(t);
  const s = await server(t, f);
  s.send({jsonrpc: '2.0', id: 90, method: 'tools/call', params: {name: 'cortex_propose_observe', arguments: observe()}});
  s.child.stdin.end();
  await s.exited;
  const stored = rows(f.proposals);
  assert.ok(stored.length <= 1);
  const again = await server(t, f);
  const receipt = receiptOf(await again.call('cortex_propose_observe', observe()));
  if (stored.length) assert.equal(receipt.proposal_id, stored[0]!.id);
  assert.equal(rows(f.proposals).length, 1);
});

test('several queued proposals and end of input: the first is answered, the rest are dropped and can be sent again', {timeout: HANG_MS}, async t => {
  const f = fixture(t);
  const s = await server(t, f);
  let stdout = '';
  s.child.stdout.on('data', chunk => { stdout += chunk; });
  const closed = once(s.child, 'close');
  const lock = new DatabaseSync(f.proposals);
  t.after(() => lock.close());
  lock.exec('BEGIN EXCLUSIVE');
  const frames = Array.from({length: 10}, (_, i) => JSON.stringify({jsonrpc: '2.0', id: 100 + i, method: 'tools/call',
    params: {name: 'cortex_propose_observe', arguments: observe(`q${i}`)}}) + '\n').join('');
  // One write within PIPE_BUF: the ten calls are queued together, behind the same lock.
  assert.ok(Buffer.byteLength(frames) <= 4096);
  s.child.stdin.end(frames);
  const [code] = await closed;
  assert.equal(code, 0, s.stderr());
  const answers = stdout.split('\n').filter(Boolean).map(line => JSON.parse(line) as Json);
  assert.deepEqual(answers.map(answer => answer.id), [100]);
  assertDomain(answers[0]!, 'UNAVAILABLE', {errcode: 5});
  lock.exec('ROLLBACK');
  assert.equal(rows(f.proposals).length, 0);
  const again = await server(t, f);
  receiptOf(await again.call('cortex_propose_observe', observe('q9')));
  assert.equal(rows(f.proposals).length, 1);
});

test('the proposal contract says what a disconnect does to queued proposals', () => {
  const contract = readFileSync(join(root, 'docs/contracts/mcp-v0-proposals.md'), 'utf8');
  assert.doesNotMatch(contract, /disconnect can then take longer/);
  assert.match(contract, /queued[^\n]*dropped without a reply[^\n]*same idempotency key/i);
  assert.match(contract, /nothing ahead of it starts at once/);
});

test('the S6 scope confirmation is not tied to one pull request and is not claimed', () => {
  const read = (path: string) => readFileSync(join(root, path), 'utf8');
  const status = read('docs/contracts/cycles.md').split('\n').find(line => line.startsWith('**Status: GRANTED'))!;
  assert.doesNotMatch(status, /#8[89]\b/);
  assert.match(status, /confirms that scope by merging the pull request that brings the slice into `main`/);
  assert.doesNotMatch(read('docs/contracts/receipts/EC-04-acceptance-draft.md'), /S6, not granted/);
});

test('startup refuses a proposal path that is the main database or open to others, without touching either', {timeout: HANG_MS}, async t => {
  const f = fixture(t);
  const before = mainState(f);
  symlinkSync(f.database, join(f.dir, 'soft.sqlite'));
  linkSync(f.database, join(f.dir, 'hard.sqlite'));
  const shared = join(f.dir, 'shared.sqlite');
  writeFileSync(shared, '');
  chmodSync(shared, 0o644);
  const launch = async (args: string[]) => {
    const child = spawn(process.execPath, [...NODE_FLAGS, 'src/mcp.ts', ...args], {cwd: root, stdio: ['pipe', 'pipe', 'pipe']});
    let stdout = '', stderr = '';
    child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk; });
    child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
    const timer = setTimeout(() => child.kill('SIGKILL'), HANG_MS);
    const [code] = await once(child, 'close');
    clearTimeout(timer);
    return {code, stdout, stderr};
  };
  for (const [path, error] of [[f.database, 'INVALID_INPUT'], [join(f.dir, 'soft.sqlite'), 'INVALID_INPUT'],
    [join(f.dir, 'hard.sqlite'), 'INVALID_INPUT'], [f.database + '-wal', 'INVALID_INPUT'], [shared, 'UNAVAILABLE']] as const) {
    const run = await launch([f.scopePath, f.database, '--proposals', path]);
    assert.equal(run.code, 1, `${path}: ${run.stderr}`);
    assert.equal(run.stdout, '');
    assert.equal(JSON.parse(run.stderr).error, error, run.stderr);
    assert.ok(!run.stderr.includes(f.dir), 'no path on stderr');
  }
  for (const extra of [['--proposals'], ['--proposals', ''], ['--other', f.proposals], [f.proposals], ['--proposals', f.proposals, 'x']]) {
    const run = await launch([f.scopePath, f.database, ...extra]);
    assert.equal(run.code, 2, JSON.stringify(extra));
    assert.match(run.stderr, /^Usage: /);
  }
  // A missing main database fails before any proposal file is created.
  const run = await launch([f.scopePath, join(f.dir, 'missing.sqlite'), '--proposals', f.proposals]);
  assert.equal(run.code, 1);
  assert.equal(existsSync(f.proposals), false);
  assert.deepEqual(mainState(f), before);
});

test('a third-party client proposes both changes', {timeout: HANG_MS}, async t => {
  const f = fixture(t);
  const cli = join(root, 'node_modules', '@modelcontextprotocol', 'inspector', 'cli', 'build', 'cli.js');
  const run = async (name: string, args: Json) => {
    const child = spawn(process.execPath, [cli, '--cli', process.execPath, ...NODE_FLAGS, 'src/mcp.ts', f.scopePath, f.database,
      '--proposals', f.proposals, '--method', 'tools/call', '--tool-name', name,
      ...Object.entries(args).flatMap(([k, v]) => ['--tool-arg', `${k}=${typeof v === 'object' ? JSON.stringify(v) : v}`])],
    {cwd: root, stdio: ['ignore', 'pipe', 'pipe']});
    let stdout = '', stderr = '';
    child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk; });
    child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
    const timer = setTimeout(() => child.kill('SIGKILL'), HANG_MS);
    const [code] = await once(child, 'close');
    clearTimeout(timer);
    assert.equal(code, 0, stderr);
    return JSON.parse(stdout) as Json;
  };
  const first = await run('cortex_propose_observe', observe());
  assert.equal(first.structuredContent.data.state, 'PENDING', JSON.stringify(first));
  const second = await run('cortex_propose_revoke', revoke(f.own));
  assert.equal(second.structuredContent.data.operation, 'revoke', JSON.stringify(second));
  assert.deepEqual(await run('cortex_propose_observe', observe()), first);
  assert.equal(rows(f.proposals).length, 2);
});

test('the proposal contract lists exactly the codes the proposal tools emit, and links from the MCP contract', async () => {
  const {PROPOSAL_ERRORS} = await import('../src/mcp_propose.ts');
  const read = (path: string) => readFileSync(join(root, path), 'utf8');
  const listed = [...read('docs/contracts/mcp-v0-proposals.md').matchAll(/^\| `([A-Z_]+)` \|/gm)].map(match => match[1]);
  assert.deepEqual(listed, [...PROPOSAL_ERRORS]);
  assert.deepEqual([...PROPOSAL_ERRORS].sort(), ['CONFLICT', 'IDENTITY_EXPIRED', 'INVALID_INPUT', 'LIMIT_EXCEEDED',
    'NOT_FOUND', 'STALE_VERSION', 'UNAVAILABLE', 'UNKNOWN_TOOL']);
  assert.match(read('docs/contracts/mcp-v0.md'), /\]\(mcp-v0-proposals\.md\)/);
});

test('the S6 grant receipt quotes the operator and grants nothing beyond S6', () => {
  const receipt = readFileSync(join(root, 'docs/contracts/receipts/EC-04-S6-grant.md'), 'utf8');
  assert.match(receipt, /«Apruebo SC-009 y los que sean necesarios para seguir avanzando\. Necesitamos agilizar el desarrollo de Cortex»/);
  assert.match(receipt, /2026-12-23/);
  assert.match(receipt, /S7[^\n]*not granted/i);
  assert.match(receipt, /grant reference: not recorded|Grant reference \| not recorded/i);
});
