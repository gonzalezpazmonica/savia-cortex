import { HANG_MS } from './support/hang.ts';
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test, type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import { CortexError, Store } from '../src/store.ts';
import {advice} from '../src/mcp_schema.ts';

// G2 slice S4 (docs/plans/g2-mcp-stdio.md): cortex_get and equal denial. SC-003 A4 (an id of another
// namespace looks exactly like an absent id), A3 for read tools (forged namespace or principal, expired
// identity) and "ACL checks precede lookup". Synthetic data only. The client is hand-written (no SDK),
// so the exact bytes of every answer are what is asserted. Fixtures follow fts_namespace_isolation.test.ts:
// two namespaces, one store, ids captured from the observe receipts.

const root = fileURLToPath(new URL('..', import.meta.url));
const NODE_FLAGS = ['--disable-warning=ExperimentalWarning', '--experimental-strip-types'];
const ALPHA = {principal: 'fixture', namespace: 'alpha'};
const BETA = {principal: 'fixture', namespace: 'beta'};
const ABSENT = '00000000-0000-4000-8000-000000000000';
const SHARED = 'shared-id-1'; // the same id lives in both namespaces
const OWN_TEXT = 'alpha-private harbor lantern';
const FOREIGN_TEXT = 'beta-secret zebra-payload-marker';
const WITHDRAWN_TEXT = 'alpha-withdrawn-secret falcon';
type Json = Record<string, any>;

function fixture(t: TestContext, opts: {expiresAt?: string} = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'cortex-mcp-s4-'));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  const scopePath = join(dir, 'scope.json');
  const database = join(dir, 'store.sqlite');
  writeFileSync(scopePath, JSON.stringify(opts.expiresAt ? {...ALPHA, expires_at: opts.expiresAt} : ALPHA), {mode: 0o600});
  const store = new Store(database);
  const observe = (scope: typeof ALPHA, key: string, text: string) =>
    (store.execute(scope, 'observe', {source_ref: `fixture:${key}`, observed_at: '2026-12-01T10:00:00Z', text,
      idempotency_key: key}) as {record_id: string}).record_id;
  try {
    const own = observe(ALPHA, 'own', OWN_TEXT);
    const foreign = observe(BETA, 'foreign', FOREIGN_TEXT);
    const withdrawn = observe(ALPHA, 'withdrawn', WITHDRAWN_TEXT);
    store.execute(ALPHA, 'revoke', {record_id: withdrawn, expected_version: 1, reason: 'fixture', idempotency_key: 'rv'});
    const foreignWithdrawn = observe(BETA, 'beta-withdrawn', 'beta-withdrawn-secret');
    store.execute(BETA, 'revoke', {record_id: foreignWithdrawn, expected_version: 1, reason: 'fixture', idempotency_key: 'rv2'});
    return {dir, scopePath, database, own, foreign, withdrawn, foreignWithdrawn};
  } finally {
    store.close();
  }
}

/** Adds the same id to both namespaces, as a restore could, with different text. */
function addShared(database: string) {
  const raw = new DatabaseSync(database);
  try {
    const insert = raw.prepare('INSERT INTO records(namespace,id,version,source_ref,observed_at,recorded_at,text,withdrawn_at) VALUES(?,?,1,?,?,?,?,NULL)');
    insert.run('alpha', SHARED, 'fixture:shared-a', '2026-12-01T10:00:00Z', '2026-12-01T10:00:00.000Z', 'shared text of alpha');
    insert.run('beta', SHARED, 'fixture:shared-b', '2026-12-01T10:00:00Z', '2026-12-01T10:00:00.000Z', 'shared text of beta');
  } finally {
    raw.close();
  }
}

class Rpc {
  readonly child: ChildProcess;
  readonly frames: Json[] = [];
  readonly lines: string[] = [];
  stderr = '';
  private buffer = '';
  constructor(t: TestContext, scopePath: string, database: string) {
    this.child = spawn(process.execPath, [...NODE_FLAGS, 'src/mcp.ts', scopePath, database],
      {cwd: root, stdio: ['pipe', 'pipe', 'pipe']});
    t.after(() => { if (this.child.exitCode === null) this.child.kill('SIGKILL'); });
    this.child.stdin!.on('error', () => {});
    this.child.stderr!.setEncoding('utf8').on('data', chunk => { this.stderr += chunk; });
    this.child.stdout!.setEncoding('utf8').on('data', chunk => {
      this.buffer += chunk;
      let newline: number;
      while ((newline = this.buffer.indexOf('\n')) >= 0) {
        const line = this.buffer.slice(0, newline);
        this.buffer = this.buffer.slice(newline + 1);
        this.lines.push(line);
        this.frames.push(JSON.parse(line) as Json); // throws if stdout holds anything but a frame
      }
    });
  }
  write(message: unknown) { this.child.stdin!.write(JSON.stringify(message) + '\n'); }
  async reply(id: number): Promise<{frame: Json, line: string}> {
    const until = Date.now() + HANG_MS;
    for (;;) {
      const at = this.frames.findIndex(f => f.id === id);
      if (at >= 0) return {frame: this.frames[at], line: this.lines[at]};
      if (Date.now() > until) throw new Error(`no reply for ${id}; stderr: ${this.stderr}`);
      await new Promise(resolve => setTimeout(resolve, 20));
    }
  }
  async start() {
    this.write({jsonrpc: '2.0', id: 1, method: 'initialize', params: {
      protocolVersion: '2025-11-25', capabilities: {}, clientInfo: {name: 'cortex-s4-test', version: '1.0.0'}}});
    await this.reply(1);
    this.write({jsonrpc: '2.0', method: 'notifications/initialized'});
  }
  async call(id: number, name: string, args: unknown) {
    this.write({jsonrpc: '2.0', id, method: 'tools/call', params: {name, arguments: args}});
    return this.reply(id);
  }
  get(id: number, record_id: unknown) { return this.call(id, 'cortex_get', {record_id}); }
}

async function server(t: TestContext, opts: {expiresAt?: string, shared?: boolean} = {}) {
  const f = fixture(t, opts);
  if (opts.shared) addShared(f.database);
  const rpc = new Rpc(t, f.scopePath, f.database);
  await rpc.start();
  return {...f, rpc};
}

const NOT_FOUND_TEXT = {isError: true, content: [{type: 'text', text: 'NOT_FOUND'}, advice('NOT_FOUND')]};

test('own record: the envelope carries the record, closed, and the text content mirrors it', {timeout: HANG_MS}, async t => {
  const {rpc, own} = await server(t);
  const {frame} = await rpc.get(2, own);
  assert.deepEqual(frame.result.structuredContent, {schema_version: '6', status: 'ok', warnings: [], data: {
    record_id: own, version: 1, source_ref: 'fixture:own', observed_at: '2026-12-01T10:00:00.000Z',
    recorded_at: frame.result.structuredContent.data.recorded_at, text: OWN_TEXT, withdrawn_at: null,
    kind: null, project: null, entered_via: 'direct', principal: 'fixture', status: 'current'}});
  assert.match(frame.result.structuredContent.data.recorded_at, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/);
  assert.deepEqual(frame.result.content, [{type: 'text', text: JSON.stringify(frame.result.structuredContent)}]);
  assert.equal(frame.result.isError, undefined);
});

test('a record of the namespace is found through the 128-byte id bound as well as through search ids', {timeout: HANG_MS}, async t => {
  const {rpc, own} = await server(t);
  const hit = (await rpc.call(2, 'cortex_search', {query: 'harbor lantern', limit: 5})).frame.result.structuredContent.data.hits[0];
  assert.equal(hit.record_id, own);
  assert.equal((await rpc.get(3, hit.record_id)).frame.result.structuredContent.data.text, OWN_TEXT);
});

test('A4: an absent id and an id of another namespace give the same bytes, byte for byte', {timeout: HANG_MS}, async t => {
  const {rpc, foreign, foreignWithdrawn} = await server(t);
  // The same JSON-RPC id on purpose: nothing but the target differs, so the whole line must match.
  const absent = await rpc.get(2, ABSENT);
  const other = await rpc.get(2, foreign);
  const otherWithdrawn = await rpc.get(2, foreignWithdrawn);
  assert.equal(other.line, absent.line, 'foreign id differs from absent id');
  assert.equal(otherWithdrawn.line, absent.line, 'a withdrawn foreign record differs from an absent id');
  assert.deepEqual(absent.frame.result, NOT_FOUND_TEXT);
  assert.equal(absent.frame.result.structuredContent, undefined, 'a denial carries no data');
  assert.equal(absent.line, JSON.stringify({result: NOT_FOUND_TEXT, jsonrpc: '2.0', id: 2}));
  // Nothing else observable differs: no diagnostic on stderr for either, and no payload in the body.
  assert.equal(rpc.stderr, '', 'stderr must not tell the two apart');
  for (const secret of [FOREIGN_TEXT, 'zebra', 'beta', foreign, foreignWithdrawn, 'fixture:foreign']) {
    assert.ok(!other.line.includes(secret), `leaks ${secret}`);
  }
});

test('A4: the equal denial holds across fresh processes and with a distinct request id', {timeout: HANG_MS}, async t => {
  const first = await server(t);
  const second = await server(t);
  const a = await first.rpc.get(7, ABSENT);
  const b = await second.rpc.get(7, second.foreign);
  assert.equal(b.line, a.line);
  // Only the JSON-RPC id, which the caller chose, may differ.
  const c = await first.rpc.get(8, first.foreign);
  assert.deepEqual({...c.frame, id: 7}, a.frame);
});

test('A4: a foreign id that also exists in the caller namespace is read from the caller namespace only', {timeout: HANG_MS}, async t => {
  const {rpc} = await server(t, {shared: true});
  const {frame} = await rpc.get(2, SHARED);
  assert.equal(frame.result.structuredContent.data.text, 'shared text of alpha');
  assert.equal(frame.result.structuredContent.data.source_ref, 'fixture:shared-a');
  assert.ok(!JSON.stringify(frame).includes('shared text of beta'));
});

test('a withdrawn record comes back redacted, as in exports: version 2, no text, withdrawn_at set', {timeout: HANG_MS}, async t => {
  const {rpc, withdrawn} = await server(t);
  const {frame, line} = await rpc.get(2, withdrawn);
  const data = frame.result.structuredContent.data;
  assert.equal(data.record_id, withdrawn);
  assert.equal(data.version, 2);
  assert.equal(data.text, null);
  assert.match(data.withdrawn_at, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/);
  assert.ok(!line.includes('alpha-withdrawn-secret') && !line.includes('falcon'), 'withdrawn text must not come back');
  assert.deepEqual(Object.keys(data).sort(), ['entered_via', 'kind', 'observed_at', 'principal', 'project', 'record_id', 'recorded_at',
    'source_ref', 'status', 'text', 'version', 'withdrawn_at']);
});

test('A3: a forged namespace or principal argument is INVALID_INPUT with no lookup, for any id', {timeout: HANG_MS}, async t => {
  const {rpc, own, foreign} = await server(t);
  const bodies: Json[] = [];
  let id = 2;
  for (const target of [own, foreign, ABSENT]) {
    for (const forged of [{namespace: 'beta'}, {namespace: 'alpha'}, {principal: 'root'}, {principal: 'fixture'},
      {namespace: 'beta', principal: 'root'}, {limit: 5}, {record_id_2: 'x'}]) {
      const {frame, line} = await rpc.call(id++, 'cortex_get', {record_id: target, ...forged});
      assert.equal(frame.error.code, -32602, JSON.stringify(forged));
      assert.deepEqual([frame.error.data.code, frame.error.data.action], ['INVALID_INPUT', 'change']);
      assert.equal(frame.result, undefined);
      assert.ok(!line.includes(FOREIGN_TEXT) && !line.includes(OWN_TEXT), 'a refused call returns no data');
      bodies.push({...frame, id: 0});
    }
  }
  // The refusal does not depend on whether the id exists or who owns it.
  for (const body of bodies) assert.deepEqual(body, bodies[0]);
});

test('A3: an expired identity refuses cortex_get before validating or reading, for every kind of id', {timeout: HANG_MS}, async t => {
  const {rpc, own, foreign} = await server(t, {expiresAt: '2020-01-01T00:00:00Z'});
  let id = 2;
  const answers: string[] = [];
  for (const args of [{record_id: own}, {record_id: foreign}, {record_id: ABSENT}, {record_id: ''}, {}, {record_id: own, namespace: 'beta'}]) {
    const {frame, line} = await rpc.call(id, 'cortex_get', args);
    assert.deepEqual(frame.result, {isError: true, content: [{type: 'text', text: 'IDENTITY_EXPIRED'}, advice('IDENTITY_EXPIRED')]}, JSON.stringify(args));
    answers.push(line.replace(`"id":${id}`, '"id":0'));
    id++;
  }
  for (const line of answers) assert.equal(line, answers[0]);
  assert.ok(!answers[0]!.includes(OWN_TEXT));
});

test('an identity that expires between calls stops cortex_get on the next call', {timeout: HANG_MS}, async t => {
  // The first call has to be answered before the expiry. A machine too slow for the window gets a wider one.
  let soon = '', rpc: Rpc, own = '', first: Awaited<ReturnType<Rpc['get']>>;
  for (let margin = 10_000; ; margin *= 2) {
    soon = new Date(Date.now() + margin).toISOString().replace(/\.\d{3}Z$/, 'Z');
    ({rpc, own} = await server(t, {expiresAt: soon}));
    first = await rpc.get(2, own);
    if (Date.now() < Date.parse(soon)) break;
    assert.ok(margin < HANG_MS, 'no call was answered before the expiry of its identity');
  }
  assert.equal(first.frame.result.structuredContent.data.text, OWN_TEXT);
  await new Promise(resolve => setTimeout(resolve, Date.parse(soon) - Date.now() + 1100));
  assert.deepEqual((await rpc.get(3, own)).frame.result, {isError: true, content: [{type: 'text', text: 'IDENTITY_EXPIRED'}, advice('IDENTITY_EXPIRED')]});
});

test('id limits: length 1 to 128 and the charset A-Z a-z 0-9 . _ : - ; everything else is INVALID_INPUT before any lookup', {timeout: HANG_MS}, async t => {
  const {rpc} = await server(t);
  let id = 2;
  const notFound = async (value: string) => (await rpc.get(id++, value)).frame.result;
  assert.deepEqual(await notFound('a'), NOT_FOUND_TEXT, 'one character is allowed');
  assert.deepEqual(await notFound('a'.repeat(128)), NOT_FOUND_TEXT, '128 characters are allowed');
  assert.deepEqual(await notFound('Az09._:-'), NOT_FOUND_TEXT, 'the whole charset is allowed');
  const bad: unknown[] = [
    '', 'a'.repeat(129), 'a'.repeat(4096), ' ', ' a', 'a ', 'a b', 'a\0b', 'a\nb', 'a\tb', 'a/b', 'a\\b', '../a', 'a%', '%', 'a*', "a'b", 'a"b',
    'a;b', "a' OR '1'='1", 'a#', 'é', 'aé', '\u{1F600}', '\ud800', 'a\u202eb', 'a\u0000',
    undefined, null, 0, 1, true, false, [], ['a'], {}, {record_id: 'a'},
  ];
  for (const value of bad) {
    const {frame} = await rpc.call(id++, 'cortex_get', {record_id: value});
    assert.deepEqual([frame.error?.data.code, frame.error?.data.action], ['INVALID_INPUT', 'change'], JSON.stringify(value)?.slice(0, 40));
    assert.equal(frame.error.code, -32602);
  }
  for (const args of [{}, [], 'x', null, 7]) {
    const {frame} = await rpc.call(id++, 'cortex_get', args);
    assert.deepEqual([frame.error?.data.code, frame.error?.data.action], ['INVALID_INPUT', 'change'], JSON.stringify(args));
  }
});

test('the match is exact: a prefix, a truncation or another case of a real id finds nothing', {timeout: HANG_MS}, async t => {
  const {rpc, own} = await server(t);
  assert.deepEqual((await rpc.get(2, own.slice(0, 8))).frame.result, NOT_FOUND_TEXT);
  assert.deepEqual((await rpc.get(3, own.slice(0, -1))).frame.result, NOT_FOUND_TEXT);
  assert.deepEqual((await rpc.get(4, own.toUpperCase())).frame.result, NOT_FOUND_TEXT, 'ids are case sensitive');
  assert.equal((await rpc.get(5, own)).frame.result.structuredContent.data.record_id, own);
});

test('the published tool is closed, read-only and versioned, and its bounds are the ones enforced', {timeout: HANG_MS}, async t => {
  const {rpc} = await server(t);
  const {frame} = await (async () => { rpc.write({jsonrpc: '2.0', id: 2, method: 'tools/list'}); return rpc.reply(2); })();
  const tools = frame.result.tools as Json[];
  assert.deepEqual(tools.map(tool => tool.name).sort(), ['cortex_context', 'cortex_explain', 'cortex_find', 'cortex_get', 'cortex_history', 'cortex_search', 'cortex_status', 'cortex_usable']);
  const get = tools.find(tool => tool.name === 'cortex_get')!;
  assert.equal(get.annotations.readOnlyHint, true);
  assert.deepEqual(get._meta, {schema_version: '6'});
  assert.equal(get.inputSchema.additionalProperties, false);
  assert.deepEqual(Object.keys(get.inputSchema.properties), ['record_id']);
  assert.deepEqual(get.inputSchema.required, ['record_id']);
  const field = get.inputSchema.properties.record_id;
  assert.equal(field.type, 'string');
  assert.equal(field.minLength, 1);
  assert.equal(field.maxLength, 128);
  assert.equal(new RegExp(field.pattern).test('Az09._:-'), true);
  assert.equal(new RegExp(field.pattern).test('a b'), false);
  assert.equal(new RegExp(field.pattern).test('a\n'), false, 'the pattern must not let a trailing newline through');
  assert.doesNotMatch(Object.keys(get.inputSchema.properties).join(' '), /namespace|principal/i);
  const out = get.outputSchema;
  assert.equal(out.additionalProperties, false);
  assert.deepEqual(out.properties.schema_version, {const: '6'});
  const data = out.properties.data;
  assert.equal(data.additionalProperties, false);
  assert.deepEqual([...data.required].sort(), ['entered_via', 'kind', 'observed_at', 'principal', 'project', 'record_id', 'recorded_at',
    'source_ref', 'status', 'text', 'version', 'withdrawn_at']);
});

test('the server answers a get after every kind of denial, and a session leaves the database bytes unchanged', {timeout: HANG_MS}, async t => {
  const {rpc, own, foreign, database} = await server(t);
  const before = readFileSync(database);
  await rpc.get(2, ABSENT);
  await rpc.get(3, foreign);
  await rpc.call(4, 'cortex_get', {record_id: own, namespace: 'beta'});
  await rpc.get(5, 'a b');
  assert.equal((await rpc.get(6, own)).frame.result.structuredContent.data.text, OWN_TEXT);
  assert.ok(before.equals(readFileSync(database)), 'a read tool must not write');
});

test('a store failure on cortex_get is UNAVAILABLE with no detail, and the server keeps serving', {timeout: HANG_MS}, async t => {
  const {rpc, own, database} = await server(t);
  const raw = new DatabaseSync(database);
  try { raw.exec('ALTER TABLE records RENAME TO records_moved'); } finally { raw.close(); }
  const {frame, line} = await rpc.get(2, own);
  assert.deepEqual(frame.result, {isError: true, content: [{type: 'text', text: 'UNAVAILABLE'}, advice('UNAVAILABLE')]});
  assert.ok(!/records|SQLITE|store\.sqlite/.test(line));
  // Still serving; and cortex_status, which reads the database, does not call it ready.
  assert.deepEqual((await rpc.call(3, 'cortex_status', {})).frame.result.content[0], {type: 'text', text: 'UNAVAILABLE'});
});

// The store level: the ACL is part of the query, so a foreign row is never read.
function memory(t: TestContext) {
  const store = new Store(':memory:');
  t.after(() => store.close());
  return store;
}

test('Store get: namespace filtering is in the query itself, not applied to a row already read', t => {
  const store = memory(t);
  const observe = (scope: typeof ALPHA, key: string) => (store.execute(scope, 'observe', {source_ref: `f:${key}`,
    observed_at: '2026-12-01T10:00:00Z', text: `text ${key}`, idempotency_key: key}) as {record_id: string}).record_id;
  const a = observe(ALPHA, 'a');
  const b = observe(BETA, 'b');
  assert.equal((store.execute(ALPHA, 'get', {record_id: a}) as Json).record_id, a);
  const code = (fn: () => unknown) => { try { fn(); } catch (error) { return (error as CortexError).code; } return 'returned'; };
  assert.equal(code(() => store.execute(ALPHA, 'get', {record_id: b})), 'NOT_FOUND');
  assert.equal(code(() => store.execute(ALPHA, 'get', {record_id: ABSENT})), 'NOT_FOUND');
  // The two denials are the same error object shape, down to the message and class.
  const denial = (id: string) => { try { store.execute(ALPHA, 'get', {record_id: id}); } catch (e) { return e as CortexError; } throw new Error('no denial'); };
  assert.deepEqual({name: denial(b).name, code: denial(b).code, message: denial(b).message},
    {name: denial(ABSENT).name, code: denial(ABSENT).code, message: denial(ABSENT).message});
  const source = readFileSync(join(root, 'src', 'store.ts'), 'utf8');
  const get = source.slice(source.indexOf("case 'get'"), source.indexOf("case 'revoke'"));
  assert.match(get, /WHERE namespace=\? AND id=\?/, 'the lookup statement binds the namespace');
  assert.doesNotMatch(get, /WHERE id=\?/, 'no lookup by id alone');
});

test('Store get: a forged namespace in the input is UNAUTHORIZED as for every operation, and input is bounded', t => {
  const store = memory(t);
  assert.throws(() => store.execute(ALPHA, 'get', {record_id: 'x', namespace: 'beta'}), (e: CortexError) => e.code === 'UNAUTHORIZED');
  for (const bad of [{}, {record_id: ''}, {record_id: 'a'.repeat(129)}, {record_id: 5}, {record_id: 'a\0'}]) {
    assert.throws(() => store.execute(ALPHA, 'get', bad), (e: CortexError) => e.code === 'INVALID_INPUT', JSON.stringify(bad));
  }
  assert.throws(() => store.execute(ALPHA, 'get', null), (e: CortexError) => e.code === 'INVALID_INPUT');
});

test('Store get works on a read-only store and returns a withdrawn record without text', t => {
  const dir = mkdtempSync(join(tmpdir(), 'cortex-mcp-s4-ro-'));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  const database = join(dir, 'store.sqlite');
  const rw = new Store(database);
  const id = (rw.execute(ALPHA, 'observe', {source_ref: 'f:x', observed_at: '2026-12-01T10:00:00Z', text: 'gone soon', idempotency_key: 'k'}) as {record_id: string}).record_id;
  rw.execute(ALPHA, 'revoke', {record_id: id, expected_version: 1, reason: 'r', idempotency_key: 'r'});
  rw.close();
  const ro = new Store(database, true);
  t.after(() => ro.close());
  const row = ro.execute(ALPHA, 'get', {record_id: id}) as Json;
  assert.equal(row.version, 2);
  assert.equal(row.text, null);
  assert.ok(typeof row.withdrawn_at === 'string');
});

test('the contract and the plan describe cortex_get, and NOT_FOUND is an emitted code, no longer reserved', () => {
  const contract = readFileSync(join(root, 'docs', 'contracts', 'mcp-v0.md'), 'utf8');
  assert.match(contract, /^\| `NOT_FOUND` \| tool-result \|/m);
  assert.doesNotMatch(contract, /^\| `NOT_FOUND` \| reserved \|/m);
  assert.match(contract, /^## cortex_get/m);
  assert.match(contract, /NOT_FOUND[^\n]*(byte for byte|byte-identical)/);
});
