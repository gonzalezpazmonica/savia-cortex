import { HANG_MS } from './support/hang.ts';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { appendFileSync, copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test, type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { ProposalStore } from '../src/proposal_store.ts';
import { Store } from '../src/store.ts';

// SC-003 annex A2: what the MCP replies say about the database, and how to get out of an error.
// Synthetic data only.

const root = fileURLToPath(new URL('..', import.meta.url));
const FLAGS = ['--disable-warning=ExperimentalWarning', '--experimental-strip-types'];
const scope = {principal: 'fixture', namespace: 'one'};
const OBSERVED = '2026-12-01T10:00:00Z';
const SECRET = 'zanahoria-inventada';
type Json = Record<string, any>;

function fixture(t: TestContext, notes = 2, extra: Json = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'cortex-mcp-warn-'));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  const scopePath = join(dir, 'scope.json');
  writeFileSync(scopePath, JSON.stringify({...scope, ...extra}), {mode: 0o600});
  const database = join(dir, 'store.sqlite');
  const store = new Store(database);
  const ids: string[] = [];
  for (let i = 0; i < notes; i++) {
    ids.push((store.execute(scope, 'observe', {source_ref: `fixture:${i}`, observed_at: OBSERVED,
      text: `${SECRET} nota ${i}`, idempotency_key: `k${i}`}) as {record_id: string}).record_id);
  }
  store.close();
  return {dir, scopePath, database, ids, proposals: join(dir, 'proposals.sqlite')};
}
type Fixture = ReturnType<typeof fixture>;

/** Withdraws the first `count` records and puts back the database of before: the ledger stays newer. */
function olderCopy(f: Fixture, count = 1) {
  const copy = `${f.database}.copy`;
  copyFileSync(f.database, copy);
  const store = new Store(f.database);
  for (const id of f.ids.slice(0, count)) {
    store.execute(scope, 'revoke', {record_id: id, expected_version: 1, reason: 'inventado', idempotency_key: `r-${id}`});
  }
  store.close();
  copyFileSync(copy, f.database);
}

async function connect(t: TestContext, f: Fixture, options: {proposing?: boolean; env?: Record<string, string>} = {}) {
  const client = new Client({name: 'cortex-warnings-test', version: '1.0.0'});
  const transport = new StdioClientTransport({command: process.execPath, cwd: root, stderr: 'pipe',
    args: [...FLAGS, 'src/mcp.ts', f.scopePath, f.database, ...(options.proposing ? ['--proposals', f.proposals] : [])],
    env: {...process.env as Record<string, string>, ...options.env}});
  await client.connect(transport);
  t.after(() => client.close());
  const {tools} = await client.listTools();
  const call = async (name: string, args: Json = {}) => await client.callTool({name, arguments: args}) as Json;
  const data = async (name: string, args: Json = {}) => {
    const reply = await call(name, args);
    assert.notEqual(reply.isError, true, JSON.stringify(reply.content));
    return reply.structuredContent as Json;
  };
  const refused = async (name: string, args: Json) => {
    try { await call(name, args); } catch (error) { return error as Error & {data: Json}; }
    return assert.fail(`${name} was not refused`);
  };
  return {client, call, data, refused, tools: tools as Json[]};
}

const cli = (f: Fixture, operation: string, input: Json) => spawnSync(process.execPath,
  [...FLAGS, 'src/cli.ts', operation, f.scopePath, f.database], {cwd: root, encoding: 'utf8', input: JSON.stringify(input)});

const READS = (f: Fixture): Array<[string, Json]> => [['cortex_search', {query: SECRET}], ['cortex_find', {query: SECRET}],
  ['cortex_get', {record_id: f.ids[1]}], ['cortex_status', {}]];

// --- C1 ---

test('C1: a database older than its ledger is said over MCP as on the command line, as code and count', {timeout: HANG_MS}, async t => {
  const f = fixture(t, 3);
  olderCopy(f, 2);
  assert.match(cli(f, 'search', {query: SECRET, limit: 5}).stderr, /"WITHDRAWN_BY_LEDGER"/);
  const s = await connect(t, f);
  const expected = [{code: 'WITHDRAWN_BY_LEDGER', count: 2}];
  // Twice: a long-lived server must not say it only once.
  for (const [name, args] of [...READS(f), ...READS(f)]) {
    const body = await s.data(name, name === 'cortex_get' ? {record_id: f.ids[2]} : args);
    assert.deepEqual(body.warnings, expected, name);
  }
});

test('C1: the count is exact past the hundred identifiers the store keeps', {timeout: HANG_MS}, async t => {
  const f = fixture(t, 102);
  olderCopy(f, 101);
  const s = await connect(t, f);
  assert.deepEqual((await s.data('cortex_search', {query: SECRET})).warnings, [{code: 'WITHDRAWN_BY_LEDGER', count: 101}]);
});

test('C1: a damaged ledger is said over MCP as on the command line; a healthy database says nothing', {timeout: HANG_MS}, async t => {
  const f = fixture(t);
  const s = await connect(t, f);
  for (const [name, args] of READS(f)) assert.deepEqual((await s.data(name, args)).warnings, [], name);
  // The start of a line that had not got to name a record: reads go on and are told.
  appendFileSync(`${f.database}.withdrawn`, '{"na');
  assert.match(cli(f, 'search', {query: SECRET, limit: 5}).stderr, /"WITHDRAWAL_LEDGER_DAMAGED"/);
  for (const [name, args] of READS(f)) {
    const body = await s.data(name, args);
    assert.deepEqual(body.warnings, [{code: 'WITHDRAWAL_LEDGER_DAMAGED', count: 1}], name);
    assert.doesNotMatch(JSON.stringify(body.warnings), /store\.sqlite|withdrawn/i);
  }
});

test('C1: a proposal reply carries the database warnings too', {timeout: HANG_MS}, async t => {
  const f = fixture(t);
  olderCopy(f);
  const s = await connect(t, f, {proposing: true});
  const body = await s.data('cortex_propose_observe', {text: 'otra nota inventada'});
  assert.deepEqual(body.warnings, [{code: 'WITHDRAWN_BY_LEDGER', count: 1}]);
});

// --- C2 ---

const INVALID: Array<[string, Json, string, RegExp]> = [
  ['cortex_find', {}, 'query', /required/],
  ['cortex_find', {query: 5}, 'query', /string/],
  ['cortex_search', {query: `${SECRET}`.repeat(100)}, 'query', /1024 UTF-8 bytes/],
  ['cortex_search', {query: SECRET, limit: 51}, 'limit', /integer from 1 to 50/],
  ['cortex_find', {query: Array.from({length: 17}, (_, i) => `palabra${i}`).join(' ')}, 'query', /at most 16/],
  ['cortex_get', {}, 'record_id', /required/],
  ['cortex_get', {record_id: `${SECRET} x`}, 'record_id', /A-Z/],
  ['cortex_search', {query: SECRET, [SECRET]: 1}, 'arguments', /query, limit/],
  ['cortex_status', {[SECRET]: 1}, 'arguments', /none/],
  ['cortex_propose_observe', {}, 'text', /required/],
  ['cortex_propose_observe', {text: SECRET, provenance: {observed_at: '2026-12-01T10:00:00+01:00'}}, 'provenance.observed_at', /ending in Z/],
  ['cortex_propose_observe', {text: SECRET, provenance: {[SECRET]: 1}}, 'provenance', /source_ref, observed_at/],
  ['cortex_propose_observe', {text: SECRET, expected_version: 1}, 'expected_version', /0/],
  ['cortex_propose_revoke', {record_id: 'x', reason: SECRET}, 'expected_version', /required/],
  ['cortex_proposal_status', {}, 'proposal_id', /required/],
];

test('C2: an input error names the field and the rule, says to change the request and repeats nothing', {timeout: HANG_MS}, async t => {
  const f = fixture(t);
  const s = await connect(t, f, {proposing: true});
  for (const [name, args, field, rule] of INVALID) {
    const error = await s.refused(name, args);
    const label = `${name} ${field}`;
    assert.equal(error.data.code, 'INVALID_INPUT', label);
    assert.equal(error.data.field, field, label);
    assert.match(error.data.rule, rule, label);
    assert.equal(error.data.action, 'change', label);
    // The message carries it too: not every client shows the data to the assistant.
    assert.ok(error.message.includes(`Invalid Cortex tool arguments: ${field}: ${error.data.rule}`), error.message);
    assert.doesNotMatch(JSON.stringify([error.message, error.data]), new RegExp(`${SECRET}|palabra1|\\+01:00`), label);
  }
});

/** The code stays first and alone; the second item says what to do. */
function assertAdvice(reply: Json, code: string, action: string) {
  assert.equal(reply.isError, true, code);
  assert.deepEqual(reply.content[0], {type: 'text', text: code});
  assert.equal(reply.content.length, 2, code);
  assert.match(reply.content[1].text, new RegExp(`^${action}: `), code);
  assert.doesNotMatch(reply.content[1].text, /store\.sqlite|\/tmp|zanahoria/, code);
}

test('C2: every error says whether to retry, repair or change the request', {timeout: HANG_MS}, async t => {
  const f = fixture(t);
  const s = await connect(t, f);
  assertAdvice(await s.call('cortex_get', {record_id: 'absent'}), 'NOT_FOUND', 'change');
  const unknown = await s.refused('cortex_nothing', {});
  assert.equal(unknown.data.action, 'change');

  const capped = await connect(t, f, {env: {CORTEX_MCP_WORK_CAP: '1'}});
  assertAdvice(await capped.call('cortex_search', {query: SECRET}), 'WORK_CAP_EXCEEDED', 'change');

  const expired = await connect(t, fixture(t, 1, {expires_at: '2020-01-01T00:00:00Z'}), {proposing: true});
  assertAdvice(await expired.call('cortex_status'), 'IDENTITY_EXPIRED', 'repair');
  assertAdvice(await expired.call('cortex_propose_observe', {text: 'x'}), 'IDENTITY_EXPIRED', 'repair');

  const broken = fixture(t);
  const b = await connect(t, broken);
  appendFileSync(`${broken.database}.withdrawn`, '{"namespace":"one","id":"unknown"');
  const ledger = await b.call('cortex_search', {query: SECRET});
  assertAdvice(ledger, 'UNAVAILABLE', 'repair');
  assert.match(ledger.content[1].text, /ledger/);
});

test('C2: a busy database says to retry, and is not the same sentence as a damaged one', {timeout: HANG_MS}, async t => {
  const f = fixture(t);
  const s = await connect(t, f);
  const lock = new DatabaseSync(f.database);
  lock.exec('BEGIN EXCLUSIVE');
  try {
    assertAdvice(await s.call('cortex_search', {query: SECRET}), 'UNAVAILABLE', 'retry');
  } finally {
    lock.exec('ROLLBACK');
    lock.close();
  }
});

test('C2: a proposal refusal keeps its structured content and adds the advice', {timeout: HANG_MS}, async t => {
  const f = fixture(t);
  const s = await connect(t, f, {proposing: true});
  const reply = await s.call('cortex_propose_revoke', {record_id: f.ids[0], expected_version: 9, reason: 'inventado'});
  assert.deepEqual(reply.structuredContent, {error: 'STALE_VERSION'});
  assertAdvice(reply, 'STALE_VERSION', 'change');
});

// --- C3 ---

test('C3: cortex_status reads the database: proposing, live notes, pending proposals and version', {timeout: HANG_MS}, async t => {
  const f = fixture(t, 3);
  const store = new Store(f.database);
  store.execute(scope, 'revoke', {record_id: f.ids[0], expected_version: 1, reason: 'inventado', idempotency_key: 'gone'});
  store.close();
  const version = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version;
  const reading = await connect(t, f);
  assert.deepEqual((await reading.data('cortex_status')).data,
    {status: 'ready', mode: 'reference-read-only', can_propose: false, records: 2, pending: null, version});
  const s = await connect(t, f, {proposing: true});
  assert.deepEqual((await s.data('cortex_status')).data.pending, {count: 0, proposals: []});
  const made: Json[] = [];
  for (let i = 0; i < 22; i++) made.push((await s.data('cortex_propose_observe', {text: `${SECRET} propuesta ${i}`})).data);
  // Another identity's proposals are not counted.
  const other = new ProposalStore(f.proposals, {mainPath: f.database});
  other.create({principal: 'other', namespace: 'one'}, 'observe', {text: 'ajena', provenance:
    {source_ref: 'x', observed_at: OBSERVED}, idempotency_key: 'x', expected_version: 0});
  other.close();
  const body = await s.data('cortex_status');
  assert.equal(body.data.can_propose, true);
  assert.equal(body.data.records, 2);
  assert.equal(body.data.pending.count, 22);
  assert.deepEqual(body.data.pending.proposals, made.slice(0, 20).map(p =>
    ({proposal_id: p.proposal_id, operation: 'observe', expires_at: p.expires_at})));
  assert.doesNotMatch(JSON.stringify(body), new RegExp(SECRET));
});

test('C3: live notes leave out what an older database still holds', {timeout: HANG_MS}, async t => {
  const f = fixture(t, 3);
  olderCopy(f);
  const s = await connect(t, f);
  assert.equal((await s.data('cortex_status')).data.records, 2);
});

test('C3: with a database that cannot be read, cortex_status says so', {timeout: HANG_MS}, async t => {
  const f = fixture(t);
  const s = await connect(t, f);
  const db = new DatabaseSync(f.database);
  db.exec('ALTER TABLE records RENAME TO moved');
  db.close();
  assertAdvice(await s.call('cortex_status'), 'UNAVAILABLE', 'repair');
});

// --- C4 ---

test('C4: limit is 10 when missing', {timeout: HANG_MS}, async t => {
  const f = fixture(t, 12);
  const s = await connect(t, f);
  for (const name of ['cortex_search', 'cortex_find']) {
    const {data} = await s.data(name, {query: SECRET});
    assert.equal(data.hits.length, 10, name);
    assert.equal(data.truncated, true, name);
  }
});

function payloads(f: Fixture): Json[] {
  const db = new DatabaseSync(f.proposals, {readOnly: true});
  try {
    return db.prepare('SELECT payload, idempotency_key, state FROM proposals ORDER BY rowid').all()
      .map(row => ({...JSON.parse(String(row.payload)), key: row.idempotency_key, state: row.state}));
  } finally {
    db.close();
  }
}

test('C4: text is enough; the server fills the time, the source is «not declared» and a repeat does not duplicate', {timeout: HANG_MS}, async t => {
  const f = fixture(t);
  const before = new Date().toISOString();
  const s = await connect(t, f, {proposing: true});
  const first = (await s.data('cortex_propose_observe', {text: 'nota sin más'})).data;
  const again = (await s.data('cortex_propose_observe', {text: 'nota sin más'})).data;
  assert.deepEqual(again, first);
  // Also from another process, later.
  const later = await connect(t, f, {proposing: true});
  assert.deepEqual((await later.data('cortex_propose_observe', {text: 'nota sin más', expected_version: 0})).data, first);
  const [stored, ...rest] = payloads(f);
  assert.deepEqual(rest, []);
  assert.equal(stored!.provenance.source_ref, 'not declared');
  assert.ok(stored!.provenance.observed_at >= before && stored!.provenance.observed_at <= new Date().toISOString());
  assert.equal(stored!.expected_version, 0);
  // A given key with no time replays too.
  const keyed = (await s.data('cortex_propose_observe', {text: 'con clave', idempotency_key: 'mine'})).data;
  assert.deepEqual((await s.data('cortex_propose_observe', {text: 'con clave', idempotency_key: 'mine'})).data, keyed);
  const conflict = await s.call('cortex_propose_observe', {text: 'otra cosa', idempotency_key: 'mine'});
  assert.deepEqual(conflict.structuredContent, {error: 'CONFLICT'});
});

test('C4: a revocation needs no key nor provenance, and a repeat does not duplicate', {timeout: HANG_MS}, async t => {
  const f = fixture(t);
  const s = await connect(t, f, {proposing: true});
  const args = {record_id: f.ids[0], expected_version: 1, reason: 'inventado'};
  const first = (await s.data('cortex_propose_revoke', args)).data;
  assert.deepEqual((await s.data('cortex_propose_revoke', args)).data, first);
  assert.equal(payloads(f).length, 1);
});

test('C4: once a proposal ended without saving, the same call proposes again', {timeout: HANG_MS}, async t => {
  const f = fixture(t);
  const s = await connect(t, f, {proposing: true});
  const args = {text: 'una nota que se descarta'};
  const first = (await s.data('cortex_propose_observe', args)).data;
  const store = new ProposalStore(f.proposals, {mainPath: f.database});
  store.reject(first.proposal_id, scope);
  store.close();
  const second = (await s.data('cortex_propose_observe', args)).data;
  assert.notEqual(second.proposal_id, first.proposal_id);
  assert.deepEqual((await s.data('cortex_propose_observe', args)).data, second);
});

test('C4: a note saved and then withdrawn is proposed again, like a new one', {timeout: HANG_MS}, async t => {
  const f = fixture(t);
  const s = await connect(t, f, {proposing: true});
  const args = {text: 'una nota que se guarda'};
  const first = (await s.data('cortex_propose_observe', args)).data;
  const proposals = new ProposalStore(f.proposals, {mainPath: f.database});
  const main = new Store(f.database);
  const done = proposals.accept(first.proposal_id, first.payload_hash, scope, {main, identityExpired: () => false});
  // While the note is there, a repeat is told so (SC-008 annex A4) and proposes nothing.
  const kept = (await s.data('cortex_propose_observe', args)).data;
  assert.equal(kept.state, 'ALREADY_SAVED');
  assert.equal(kept.record_id, done.applied!.record_id);
  assert.equal(proposals.list({}, scope).length, 1);
  main.execute(scope, 'revoke', {record_id: done.applied!.record_id, expected_version: 1, reason: 'inventado', idempotency_key: 'z'});
  main.close();
  proposals.close();
  assert.notEqual((await s.data('cortex_propose_observe', args)).data.proposal_id, first.proposal_id);
});

// --- C5 ---

const VERSIONS = {cortex_status: '3', cortex_search: '4', cortex_find: '4', cortex_get: '6', cortex_history: '2', cortex_usable: '2', cortex_context: '4', cortex_explain: '2',
  cortex_propose_observe: '5', cortex_propose_correct: '5', cortex_propose_link: '2', cortex_propose_review: '2', cortex_propose_revoke: '2', cortex_proposal_status: '1'};

test('C5: each tool has its own schema version, and only the ones that changed moved', {timeout: HANG_MS}, async t => {
  const f = fixture(t);
  const s = await connect(t, f, {proposing: true});
  assert.deepEqual(Object.fromEntries(s.tools.map(tool => [tool.name, tool._meta.schema_version])), VERSIONS);
  for (const [name, args] of READS(f)) {
    assert.equal((await s.data(name, args)).schema_version, VERSIONS[name as keyof typeof VERSIONS], name);
  }
  const {data} = await s.data('cortex_propose_observe', {text: 'x'});
  assert.equal((await s.data('cortex_proposal_status', {proposal_id: data.proposal_id})).schema_version, '1');
  const annex = readFileSync(join(root, 'docs/specs/SC-003-A2-warnings-and-errors.md'), 'utf8');
  assert.match(annex, /\*\*Status:\*\* PROPOSED/);
  assert.match(annex, /A client that required `"1"` and an empty `warnings`/);
});
