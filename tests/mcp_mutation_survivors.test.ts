import { HANG_MS } from './support/hang.ts';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { CallToolResultSchema, ErrorCode, McpError } from '@modelcontextprotocol/sdk/types.js';
import { Store } from '../src/store.ts';
import {advice} from '../src/mcp_schema.ts';

// Tests that kill the surviving mutants of docs/research/mcp-mutation-audit.md.
// They pin contract properties (SC-003, docs/contracts/mcp-v0.md, the reference preview and the
// merged src/mcp.ts) that the open PRs #11 and #12 do not change: no exact denial shape for
// invalid arguments or unknown tools, and no disconnect behavior.

type T = {after: (fn: () => unknown) => void};

const root = fileURLToPath(new URL('..', import.meta.url));
const scope = {principal: 'fixture', namespace: 'one'};
const FRAME_LIMIT = 256 * 1024;

function fixture(t: T, matches = 1) {
  const dir = mkdtempSync(join(tmpdir(), 'cortex-mcp-survivors-'));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  const scopePath = join(dir, 'scope.json');
  const database = join(dir, 'store.sqlite');
  writeFileSync(scopePath, JSON.stringify(scope));
  const store = new Store(database);
  try {
    for (let i = 0; i < matches; i++) {
      store.execute(scope, 'observe', {
        source_ref: `fixture:${i}`, observed_at: '2026-11-28T12:00:00Z',
        text: `release readiness ${i}`, idempotency_key: `episode-${i}`,
      });
    }
  } finally {
    store.close();
  }
  return {dir, scopePath, database};
}

async function waitFor(condition: () => boolean, what: string, ms = HANG_MS) {
  const until = performance.now() + ms;
  while (!condition()) {
    if (performance.now() > until) assert.fail(`timed out waiting for ${what}`);
    await new Promise(resolve => setTimeout(resolve, 10));
  }
}

function diagnostics(stderr: string) {
  return stderr.split('\n').filter(line => line.startsWith('{'));
}

async function connect(t: T, scopePath: string, database: string) {
  const client = new Client({name: 'cortex-survivors-test', version: '1.0.0'});
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ['--experimental-strip-types', 'src/mcp.ts', scopePath, database],
    cwd: root,
    stderr: 'pipe',
  });
  let stderr = '';
  assert.ok(transport.stderr);
  transport.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
  t.after(() => client.close());
  await client.connect(transport);
  return {client, stderr: () => stderr};
}

// A call is denied when it does not produce a successful result. The exact denial shape is
// left to #12; a closed connection or a timeout is not a denial.
async function denied(client: Client, name: string, args: unknown) {
  return client.request({method: 'tools/call', params: {name, arguments: args} as never}, CallToolResultSchema).then(
    result => result.isError === true,
    error => {
      assert.ok(error instanceof McpError, String(error));
      assert.notEqual(error.code, ErrorCode.ConnectionClosed);
      assert.notEqual(error.code, ErrorCode.RequestTimeout);
      return true;
    },
  );
}

type Schema = {
  type?: string, properties?: Record<string, Schema>, required?: string[],
  additionalProperties?: unknown, items?: Schema,
};

// Every object node is closed and requires every property it declares, but for those named as optional.
// `anywhere` names fields that may be missing at any depth: those of a reply whose elements differ by layer and list.
function assertClosed(node: Schema, path: string, optional: string[] = [], anywhere: string[] = []) {
  const shapes = (node as {oneOf?: Schema[]}).oneOf;
  if (shapes) {
    assert.equal(node.additionalProperties, false, `${path} must not admit undeclared properties`);
    for (const [index, shape] of shapes.entries()) assertClosed(shape, `${path}|${index}`, [], anywhere);
    return;
  }
  if (node.type === 'object') {
    assert.equal(node.additionalProperties, false, `${path} must not admit undeclared properties`);
    // And one more: a hit has `conflict` only while a contradiction about it waits (SC-019 annex A1).
    const declared = Object.keys(node.properties ?? {}).filter(key => !optional.includes(key) && !anywhere.includes(key) &&
      !(key === 'conflict' && (path.endsWith('.data.hits[]') || path.startsWith('cortex_context.output'))));
    assert.deepEqual([...node.required ?? []].filter(key => !anywhere.includes(key)).sort(), declared.sort(), `${path} must require every declared property`);
  }
  for (const [key, child] of Object.entries(node.properties ?? {})) assertClosed(child, `${path}.${key}`, [], anywhere);
  if (node.items) assertClosed(node.items, `${path}[]`, [], anywhere);
}

test('published tool schemas are closed, read-only and match the bounds the server enforces', {timeout: HANG_MS}, async t => {
  const {scopePath, database} = fixture(t);
  const {client} = await connect(t, scopePath, database);
  const {tools} = await client.listTools();
  const byName = Object.fromEntries(tools.map(tool => [tool.name, tool]));
  assert.deepEqual(Object.keys(byName).sort(), ['cortex_context', 'cortex_explain', 'cortex_find', 'cortex_get', 'cortex_history', 'cortex_search', 'cortex_status', 'cortex_usable']);

  for (const tool of tools) {
    assert.equal(tool.annotations?.readOnlyHint, true, `${tool.name} is published as read-only`);
    assert.ok(tool.outputSchema, `${tool.name} publishes an output schema`);
    const context = tool.name === 'cortex_context';
    assertClosed(tool.inputSchema as Schema, `${tool.name}.input`, ['cortex_search', 'cortex_find'].includes(tool.name) ? ['limit', 'kind', 'project'] :
      context ? ['intent', 'project', 'kinds', 'layer', 'max_bytes', 'record_id', 'version', 'include_projectless', 'expand'] :
      tool.name === 'cortex_usable' ? ['scope', 'project', 'use'] : []);
    // What an element of a context packet has depends on its layer and its list; a claim lists unmet conditions only if it has them.
    assertClosed(tool.outputSchema as Schema, `${tool.name}.output`, [], context ? ['date_warning', 'kind', 'first_line', 'text_bytes', 'fragments',
      'same_origin_count', 'same_origin', 'disputes', 'group', 'objections', 'support_groups', 'threshold', 'support', 'rests_on', 'from', 'expanded_from', 'expansion'] :
      tool.name === 'cortex_explain' ? ['conditions_not_met'] : tool.name === 'cortex_get' ? ['scope', 'use', 'date_warning'] :
        ['cortex_search', 'cortex_find'].includes(tool.name) ? ['date_warning'] : []);
  }

  // The status input is closed because the server denies any argument.
  assert.equal(await denied(client, 'cortex_status', {verbose: true}), true);

  // The published query and limit bounds are the ones the server accepts and denies.
  const search = byName.cortex_search;
  const query = (search.inputSchema.properties as Record<string, {minLength: number, maxLength: number}>).query;
  const limit = (search.inputSchema.properties as Record<string, {minimum: number, maximum: number}>).limit;
  const accepted = async (args: unknown) => !await denied(client, 'cortex_search', args);
  assert.equal(await accepted({query: 'r', limit: 1}), true);
  assert.equal(await denied(client, 'cortex_search', {query: '', limit: 1}), true);
  assert.equal(query.minLength, 1);
  assert.equal(await accepted({query: 'r'.repeat(1024), limit: 1}), true);
  assert.equal(await denied(client, 'cortex_search', {query: 'r'.repeat(1025), limit: 1}), true);
  assert.equal(query.maxLength, 1024);
  assert.equal(await accepted({query: 'r', limit: 50}), true);
  assert.equal(await denied(client, 'cortex_search', {query: 'r', limit: 0}), true);
  assert.equal(await denied(client, 'cortex_search', {query: 'r', limit: 51}), true);
  assert.deepEqual([limit.minimum, limit.maximum], [1, 50]);
  assert.equal(await denied(client, 'cortex_search', {query: 'r'}), false, 'limit is 10 when missing');
  assert.equal(await denied(client, 'cortex_search', {limit: 1}), true, 'query is required');

  // Results never exceed the largest limit, and the output bound says so.
  const data = (search.outputSchema?.properties as Record<string, {properties: Record<string, {maxItems: number}>}>).data;
  const hits = data.properties.hits;
  assert.equal(hits.maxItems, limit.maximum);
});

test('search forwards the caller limit and tool results mirror structuredContent as JSON text', {timeout: HANG_MS}, async t => {
  const {scopePath, database} = fixture(t, 3);
  const {client} = await connect(t, scopePath, database);

  const two = CallToolResultSchema.parse(await client.callTool({name: 'cortex_search', arguments: {query: 'readiness', limit: 2}}));
  assert.notEqual(two.isError, true);
  const content = (two.structuredContent as {data: {hits: unknown[], truncated: boolean}}).data;
  assert.equal(content.hits.length, 2);
  assert.equal(content.truncated, true);

  const three = CallToolResultSchema.parse(await client.callTool({name: 'cortex_search', arguments: {query: 'readiness', limit: 3}}));
  assert.deepEqual([(three.structuredContent as {data: {hits: unknown[]}}).data.hits.length, (three.structuredContent?.data as {truncated: boolean}).truncated], [3, false]);

  const status = CallToolResultSchema.parse(await client.callTool({name: 'cortex_status', arguments: {}}));
  for (const result of [two, three, status]) {
    assert.ok(result.structuredContent);
    assert.deepEqual(result.content, [{type: 'text', text: JSON.stringify(result.structuredContent)}]);
  }
});

test('a storage failure is an UNAVAILABLE tool error with a redacted stderr code, and the server keeps serving', {timeout: HANG_MS}, async t => {
  const {scopePath, database} = fixture(t);
  const {client, stderr} = await connect(t, scopePath, database);

  const db = new DatabaseSync(database);
  try {
    db.exec('ALTER TABLE records RENAME TO records_moved');
  } finally {
    db.close();
  }

  const failed = CallToolResultSchema.parse(await client.callTool({name: 'cortex_search', arguments: {query: 'readiness', limit: 1}}));
  assert.equal(failed.isError, true);
  assert.deepEqual(failed.content, [{type: 'text', text: 'UNAVAILABLE'}, advice('UNAVAILABLE')]);
  assert.equal(failed.structuredContent, undefined);

  await waitFor(() => diagnostics(stderr()).length > 0, 'the stderr diagnostic');
  assert.deepEqual(diagnostics(stderr()), ['{"error":"UNAVAILABLE"}']);
  // Node's own ExperimentalWarning lines aside, stderr carries only the code.
  const own = stderr().split('\n').filter(line => line && !line.startsWith('(node:') && !line.startsWith('(Use `node'));
  assert.deepEqual(own, ['{"error":"UNAVAILABLE"}']);
  assert.doesNotMatch(stderr(), /records|readiness|no such table|SQLITE_/, 'no storage detail leaks');

  // Still serving; and cortex_status, which reads the database, does not call it ready.
  const status = CallToolResultSchema.parse(await client.callTool({name: 'cortex_status', arguments: {}}));
  assert.deepEqual(status.content[0], {type: 'text', text: 'UNAVAILABLE'});
});

async function launch(t: T, args: string[]) {
  const child = spawn(process.execPath, ['--experimental-strip-types', 'src/mcp.ts', ...args],
    {cwd: root, stdio: ['ignore', 'pipe', 'pipe']});
  t.after(() => { if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL'); });
  let stdout = '';
  let stderr = '';
  child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk; });
  child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
  const killer = setTimeout(() => child.kill('SIGKILL'), HANG_MS);
  const [code, signal] = await once(child, 'close') as [number | null, NodeJS.Signals | null];
  clearTimeout(killer);
  return {code, signal, stdout, stderr};
}

test('a wrong command line prints usage on stderr, nothing on stdout, and exits 2', {timeout: HANG_MS}, async t => {
  const {scopePath, database} = fixture(t);
  const cases: Array<[string, string[]]> = [
    ['no arguments', []],
    ['scope only', [scopePath]],
    ['an extra argument', [scopePath, database, 'extra']],
    ['an empty scope path', ['', database]],
    ['an empty database path', [scopePath, '']],
  ];
  for (const [label, args] of cases) {
    const {code, signal, stdout, stderr} = await launch(t, args);
    assert.deepEqual({code, signal}, {code: 2, signal: null}, label);
    assert.equal(stdout, '', `${label}: stdout is reserved for protocol messages`);
    assert.match(stderr, /^Usage: node --experimental-strip-types src\/mcp\.ts <scope\.json> <database> \[--proposals <proposal-store> \[--form\] \[--tidy\] \[--criteria\] \[--names\]\]$/m, label);
    assert.deepEqual(diagnostics(stderr), [], label);
  }
});

test('a startup failure exits 1 with one diagnostic code on stderr and nothing on stdout', {timeout: HANG_MS}, async t => {
  const {dir, database} = fixture(t);
  const write = (name: string, text: string) => {
    const path = join(dir, name);
    writeFileSync(path, text);
    return path;
  };
  const cases: Array<[string, string, string]> = [
    ['scope file is not JSON', write('syntax.json', '{"principal": "fixture",'), 'INVALID_INPUT'],
    ['scope without namespace', write('partial.json', JSON.stringify({principal: 'fixture'})), 'INVALID_INPUT'],
    ['blank namespace', write('blank.json', JSON.stringify({principal: 'fixture', namespace: ' '})), 'INVALID_INPUT'],
    ['scope file missing', join(dir, 'absent.json'), 'UNAVAILABLE'],
  ];
  for (const [label, scopePath, code] of cases) {
    const result = await launch(t, [scopePath, database]);
    assert.deepEqual({code: result.code, signal: result.signal}, {code: 1, signal: null}, label);
    assert.equal(result.stdout, '', label);
    assert.deepEqual(diagnostics(result.stderr), [JSON.stringify({error: code})], label);
    assert.doesNotMatch(result.stderr, /^\s+at /m, `${label}: no stack trace`);
  }
});

// Raw JSON-RPC over stdio, to send frames the SDK client never produces.
async function rawSession(t: T, scopePath: string, database: string) {
  const child = spawn(process.execPath, ['--experimental-strip-types', 'src/mcp.ts', scopePath, database],
    {cwd: root, stdio: ['pipe', 'pipe', 'pipe']});
  t.after(() => { if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL'); });
  child.stdin.on('error', () => {});
  const lines: string[] = [];
  let stderr = '';
  child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
  createInterface({input: child.stdout}).on('line', line => lines.push(line));
  const messages = () => lines.map(line => JSON.parse(line) as {jsonrpc: string, id?: number, result?: unknown});
  const answered = (id: number) => messages().some(message => message.id === id);
  const write = (text: string) => child.stdin.write(text);
  write(JSON.stringify({jsonrpc: '2.0', id: 1, method: 'initialize', params: {
    protocolVersion: '2025-11-25', capabilities: {}, clientInfo: {name: 'cortex-survivors-raw', version: '1.0.0'},
  }}) + '\n');
  await waitFor(() => answered(1), 'initialize');
  write(JSON.stringify({jsonrpc: '2.0', method: 'notifications/initialized'}) + '\n');
  return {
    child, lines, messages, answered, write, stderr: () => stderr,
    async end() {
      child.stdin.end();
      if (child.exitCode !== null || child.signalCode !== null) return;
      const killer = setTimeout(() => child.kill('SIGKILL'), HANG_MS);
      await once(child, 'close');
      clearTimeout(killer);
    },
  };
}

// A tools/list request padded through _meta to exactly `bytes` bytes including the newline.
function listFrame(id: number, bytes: number) {
  const empty = JSON.stringify({jsonrpc: '2.0', id, method: 'tools/list', params: {_meta: {pad: ''}}}) + '\n';
  const frame = JSON.stringify({jsonrpc: '2.0', id, method: 'tools/list', params: {_meta: {pad: 'p'.repeat(bytes - empty.length)}}}) + '\n';
  assert.equal(Buffer.byteLength(frame), bytes);
  return frame;
}

test('a malformed frame is reported on stderr as MCP_PROTOCOL_ERROR and stdout stays pure JSON-RPC', {timeout: HANG_MS}, async t => {
  const {scopePath, database} = fixture(t);
  const raw = await rawSession(t, scopePath, database);
  raw.write('this is not json\n');
  raw.write(JSON.stringify({jsonrpc: '2.0', id: 2, method: 'tools/list'}) + '\n');
  await waitFor(() => raw.answered(2), 'tools/list after the malformed frame');
  await waitFor(() => diagnostics(raw.stderr()).length > 0, 'the protocol diagnostic');
  assert.deepEqual(diagnostics(raw.stderr()), ['{"error":"MCP_PROTOCOL_ERROR"}']);
  assert.doesNotMatch(raw.stderr(), /this is not json/, 'the diagnostic does not echo input');
  await raw.end();
  assert.ok(raw.messages().every(message => message.jsonrpc === '2.0'), raw.lines.join('\n'));
});

test(`a frame of ${FRAME_LIMIT} bytes is served and a larger one is refused without being processed`, {timeout: HANG_MS}, async t => {
  const {scopePath, database} = fixture(t);
  const raw = await rawSession(t, scopePath, database);

  raw.write(listFrame(2, FRAME_LIMIT));
  await waitFor(() => raw.answered(2), 'the frame at the limit');
  assert.deepEqual(diagnostics(raw.stderr()), []);

  raw.write(listFrame(3, FRAME_LIMIT + 1));
  await waitFor(() => raw.answered(3) || diagnostics(raw.stderr()).length > 0, 'the oversized frame outcome');
  assert.equal(raw.answered(3), false, 'a frame over the limit must not be processed');
  assert.deepEqual(diagnostics(raw.stderr()), ['{"error":"MCP_PROTOCOL_ERROR"}']);

  // The transport has dropped the stream; later frames are not processed either.
  raw.write(JSON.stringify({jsonrpc: '2.0', id: 4, method: 'tools/list'}) + '\n');
  await raw.end();
  assert.equal(raw.answered(3), false);
  assert.equal(raw.answered(4), false);
});
