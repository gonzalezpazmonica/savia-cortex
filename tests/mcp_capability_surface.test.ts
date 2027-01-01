import { HANG_MS } from './support/hang.ts';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { ErrorCode, LATEST_PROTOCOL_VERSION, SUPPORTED_PROTOCOL_VERSIONS } from '@modelcontextprotocol/sdk/types.js';
import { Store } from '../src/store.ts';

// Capability surface and lifecycle of the stdio MCP server (SC-003, mcp-v0,
// threat-model-v0 C1): the server publishes tools only, so resource URIs,
// prompts, completions and logging are unreachable rather than policed twice.

const root = fileURLToPath(new URL('..', import.meta.url));
const scope = {principal: 'fixture', namespace: 'surface'};
const foreign = {...scope, namespace: 'elsewhere'};
const secretText = 'capability surface marker';

type Message = Record<string, unknown> & {id?: unknown, method?: unknown, result?: unknown, error?: unknown};

function fixture(t: {after: (fn: () => unknown) => void}) {
  const dir = mkdtempSync(join(tmpdir(), 'cortex-surface-'));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  const scopePath = join(dir, 'scope.json');
  const database = join(dir, 'store.sqlite');
  writeFileSync(scopePath, JSON.stringify(scope));
  const store = new Store(database);
  try {
    const own = store.execute(scope, 'observe', {
      source_ref: 'fixture:surface', observed_at: '2026-11-30T09:00:00Z',
      text: secretText, idempotency_key: 'surface-1',
    }) as {record_id: string};
    const other = store.execute(foreign, 'observe', {
      source_ref: 'fixture:elsewhere', observed_at: '2026-11-30T09:00:00Z',
      text: secretText, idempotency_key: 'surface-2',
    }) as {record_id: string};
    return {dir, scopePath, database, own: own.record_id, other: other.record_id};
  } finally {
    store.close();
  }
}

// Raw newline-delimited JSON-RPC client: records every stdout line so the
// test can see anything the server sends on its own initiative.
function rawServer(t: {after: (fn: () => unknown) => void}, scopePath: string, database: string) {
  const child = spawn(process.execPath, ['--experimental-strip-types', 'src/mcp.ts', scopePath, database],
    {cwd: root, stdio: ['pipe', 'pipe', 'ignore']});
  const exited = once(child, 'exit');
  t.after(async () => {
    child.stdin.end();
    if (child.exitCode === null && child.signalCode === null) {
      const timer = setTimeout(() => child.kill('SIGKILL'), HANG_MS);
      await exited;
      clearTimeout(timer);
    }
  });
  const lines: Message[] = [];
  const sentIds = new Set<unknown>();
  const pending = new Map<unknown, {resolve: (message: Message) => void, reject: (error: Error) => void}>();
  createInterface({input: child.stdout}).on('line', line => {
    const message = JSON.parse(line) as Message;
    lines.push(message);
    if ('id' in message && !('method' in message)) {
      pending.get(message.id)?.resolve(message);
      pending.delete(message.id);
    }
  });
  child.once('exit', code => {
    for (const {reject} of pending.values()) reject(new Error(`server exited with ${code}`));
    pending.clear();
  });
  let next = 1;
  const request = (method: string, params?: unknown) => new Promise<Message>((resolve, reject) => {
    const id = next++;
    sentIds.add(id);
    pending.set(id, {resolve, reject});
    child.stdin.write(JSON.stringify({jsonrpc: '2.0', id, method, ...(params === undefined ? {} : {params})}) + '\n');
  });
  const notify = (method: string) => child.stdin.write(JSON.stringify({jsonrpc: '2.0', method}) + '\n');
  const initialize = async (protocolVersion: string) => {
    const response = await request('initialize', {
      protocolVersion, capabilities: {}, clientInfo: {name: 'cortex-surface-test', version: '1.0.0'},
    });
    notify('notifications/initialized');
    return response;
  };
  const finish = async () => {
    child.stdin.end();
    await exited;
  };
  return {request, initialize, finish, lines, sentIds};
}

test('initialize advertises tools only, under the savia-cortex name; ping and tools/list stay minimal', {timeout: HANG_MS}, async t => {
  const {scopePath, database} = fixture(t);
  const server = rawServer(t, scopePath, database);

  const init = await server.initialize(LATEST_PROTOCOL_VERSION);
  assert.equal(init.error, undefined, JSON.stringify(init.error));
  const result = init.result as {capabilities: Record<string, unknown>, serverInfo: {name: string}};
  assert.equal(result.serverInfo.name, 'savia-cortex');
  assert.ok(result.capabilities.tools, 'tools capability must be advertised');
  for (const absent of ['resources', 'prompts', 'logging', 'completions']) {
    assert.equal(absent in result.capabilities, false, `${absent} capability must not be advertised`);
  }

  const ping = await server.request('ping');
  assert.equal(ping.error, undefined, JSON.stringify(ping.error));
  assert.deepEqual(ping.result, {});

  const list = await server.request('tools/list', {});
  assert.equal(list.error, undefined, JSON.stringify(list.error));
  const tools = (list.result as {tools: Array<{name: string}>}).tools;
  assert.deepEqual(tools.map(tool => tool.name).sort(), ['cortex_context', 'cortex_explain', 'cortex_find', 'cortex_get', 'cortex_history', 'cortex_search', 'cortex_status', 'cortex_usable']);
});

test('resource, prompt, completion and logging methods are MethodNotFound without leaking data or paths', {timeout: HANG_MS}, async t => {
  const {dir, scopePath, database, own, other} = fixture(t);
  const server = rawServer(t, scopePath, database);
  await server.initialize(LATEST_PROTOCOL_VERSION);

  const calls: Array<[string, unknown]> = [
    ['resources/list', {}],
    ['resources/templates/list', {}],
    ['resources/read', {uri: 'file:///etc/hostname'}],
    ['resources/read', {uri: `file://${database}`}],
    ['resources/read', {uri: `cortex://record/${own}`}],
    ['resources/read', {uri: 'cortex://record/x'}],
    ['resources/subscribe', {uri: 'cortex://record/x'}],
    ['prompts/list', {}],
    ['prompts/get', {name: 'cortex_search', arguments: {query: secretText}}],
    ['completion/complete', {
      ref: {type: 'ref/resource', uri: 'cortex://record/{id}'}, argument: {name: 'id', value: 'r'},
    }],
    ['completion/complete', {
      ref: {type: 'ref/prompt', name: 'cortex_search'}, argument: {name: 'query', value: 'cap'},
    }],
    ['logging/setLevel', {level: 'debug'}],
  ];
  const forbidden = [dir, database, scopePath, '/etc/hostname', 'cortex://', own, other, secretText, scope.namespace, foreign.namespace];
  for (const [method, params] of calls) {
    const label = `${method} ${JSON.stringify(params)}`;
    const response = await server.request(method, params);
    assert.equal(response.result, undefined, `${label} must not return a result`);
    const error = response.error as {code: number, message: string, data?: unknown};
    assert.ok(error, `${label} must fail`);
    assert.equal(error.code, ErrorCode.MethodNotFound, label);
    const wire = JSON.stringify(error);
    for (const fragment of forbidden) {
      assert.equal(wire.includes(fragment), false, `${label} error leaks ${fragment}: ${wire}`);
    }
  }

  // The session survives the denials.
  assert.deepEqual((await server.request('ping')).result, {});
});

test('a scoped search session carries no server-initiated requests on stdout', {timeout: HANG_MS}, async t => {
  const {scopePath, database, own, other} = fixture(t);
  const server = rawServer(t, scopePath, database);
  await server.initialize(LATEST_PROTOCOL_VERSION);

  const search = await server.request('tools/call', {name: 'cortex_search', arguments: {query: 'capability', limit: 5}});
  assert.equal(search.error, undefined, JSON.stringify(search.error));
  const hits = (search.result as {structuredContent: {data: {hits: Array<{record_id: string}>}}}).structuredContent.data.hits;
  assert.deepEqual(hits.map(hit => hit.record_id), [own], `only the configured namespace is searched, not ${other}`);
  await server.request('tools/call', {name: 'cortex_status', arguments: {}});
  await server.request('ping');
  await server.finish();

  // Every stdout line, through to process exit, is a response to an id the
  // client sent or a notification; never sampling, elicitation or roots requests.
  for (const message of server.lines) {
    const wire = JSON.stringify(message);
    if ('method' in message) {
      assert.equal('id' in message, false, `server-initiated request: ${wire}`);
    } else {
      assert.ok(server.sentIds.has(message.id), `response to an id never sent: ${wire}`);
    }
  }
});

test('protocol version negotiation echoes a supported version and falls back to one the pinned SDK supports', {timeout: HANG_MS}, async t => {
  const {scopePath, database} = fixture(t);

  const current = rawServer(t, scopePath, database);
  const echoed = await current.initialize('2025-11-25');
  assert.equal((echoed.result as {protocolVersion: string}).protocolVersion, '2025-11-25');
  await current.finish();

  const unknown = rawServer(t, scopePath, database);
  const fallback = await unknown.initialize('1999-01-01');
  assert.equal(fallback.error, undefined, JSON.stringify(fallback.error));
  const negotiated = (fallback.result as {protocolVersion: string}).protocolVersion;
  assert.notEqual(negotiated, '1999-01-01');
  assert.ok(SUPPORTED_PROTOCOL_VERSIONS.includes(negotiated),
    `${negotiated} is not in the SDK's supported versions ${SUPPORTED_PROTOCOL_VERSIONS.join(', ')}`);
  // The session is usable at the negotiated version.
  assert.deepEqual((await unknown.request('ping')).result, {});
  await unknown.finish();
});
