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
import { CortexError, Store } from '../src/store.ts';

const scope = {principal: 'fixture', namespace: 'one'};
const foreign = {...scope, namespace: 'two'};
const observation = {
  source_ref: 'fixture:one',
  observed_at: '2026-11-28T12:00:00Z',
  text: 'release readiness',
  idempotency_key: 'episode-1',
};

function fixture(t: {after: (fn: () => unknown) => void}) {
  const dir = mkdtempSync(join(tmpdir(), 'cortex-limits-'));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  const scopePath = join(dir, 'scope.json');
  const database = join(dir, 'store.sqlite');
  writeFileSync(scopePath, JSON.stringify(scope));
  const store = new Store(database);
  try {
    const own = store.execute(scope, 'observe', observation) as {record_id: string};
    const other = store.execute(foreign, 'observe', {
      ...observation, source_ref: 'fixture:two', text: 'foreign marker',
    }) as {record_id: string};
    return {scopePath, database, own: own.record_id, other: other.record_id};
  } finally {
    store.close();
  }
}

type Params = {name: string, arguments?: unknown, task?: unknown};

const root = fileURLToPath(new URL('..', import.meta.url));

// Raw JSON-RPC over stdio, for calls the SDK client refuses to send (task augmentation).
async function rawSession(scopePath: string, database: string) {
  const child = spawn(process.execPath, ['--experimental-strip-types', 'src/mcp.ts', scopePath, database],
    {cwd: root, stdio: ['pipe', 'pipe', 'ignore']});
  const pending = new Map<number, {resolve: (message: Record<string, unknown>) => void, reject: (error: Error) => void}>();
  createInterface({input: child.stdout}).on('line', line => {
    const message = JSON.parse(line);
    pending.get(message.id)?.resolve(message);
    pending.delete(message.id);
  });
  child.once('exit', code => {
    for (const {reject} of pending.values()) reject(new Error(`server exited with ${code}`));
  });
  let next = 0;
  const request = (method: string, params: unknown) => new Promise<Record<string, unknown>>((resolve, reject) => {
    const id = next++;
    pending.set(id, {resolve, reject});
    child.stdin.write(JSON.stringify({jsonrpc: '2.0', id, method, params}) + '\n');
  });
  await request('initialize', {
    protocolVersion: '2025-11-25', capabilities: {}, clientInfo: {name: 'cortex-raw-test', version: '1.0.0'},
  });
  child.stdin.write(JSON.stringify({jsonrpc: '2.0', method: 'notifications/initialized'}) + '\n');
  return {
    call: (params: unknown) => request('tools/call', params),
    async close() {
      child.stdin.end();
      if (child.exitCode === null && child.signalCode === null) await once(child, 'exit');
    },
  };
}

async function denial(client: Client, params: Params) {
  const error = await client.request({method: 'tools/call', params: params as never}, CallToolResultSchema).then(
    result => assert.fail(`expected a typed protocol denial, got ${JSON.stringify(result)}`),
    (error: unknown) => error,
  );
  assert.ok(error instanceof McpError, String(error));
  // The SDK prefixes the wire message on each side; compare the server's text only.
  return {code: error.code, message: error.message.replace(/^(MCP error -?\d+: )+/, ''), data: error.data};
}

// The field and the rule change with the case (tests/mcp_warnings_errors.test.ts); the rest does not.
const invalid = {code: ErrorCode.InvalidParams, said: /^(MCP error -32602: )?Invalid Cortex tool arguments: [^\n]+\. Change the request\.$/};
function assertInvalid(error: {code: number, message: string, data?: unknown}, label: string) {
  const data = error.data as {code: string, action: string};
  assert.deepEqual([error.code, data.code, data.action], [invalid.code, 'INVALID_INPUT', 'change'], label);
  assert.match(error.message, invalid.said, label);
  assert.doesNotMatch(error.message, /readiness|two|other|later/, label);
}

test('MCP rejects invalid, oversized and unknown calls as typed InvalidParams before any data read', {timeout: HANG_MS}, async t => {
  const {scopePath, database} = fixture(t);
  const client = new Client({name: 'cortex-limits-test', version: '1.0.0'});
  t.after(() => client.close());
  await client.connect(new StdioClientTransport({
    command: process.execPath,
    args: ['--experimental-strip-types', 'src/mcp.ts', scopePath, database],
    cwd: root,
    stderr: 'pipe',
  }));

  const raw = await rawSession(scopePath, database);
  t.after(() => raw.close());
  const ok = CallToolResultSchema.parse(await client.callTool({name: 'cortex_search', arguments: {query: 'readiness', limit: 5}}));
  assert.notEqual(ok.isError, true);

  // Tripwire: after this, any statement against the records table fails, so a
  // call that reaches storage returns UNAVAILABLE instead of a typed denial.
  const db = new DatabaseSync(database);
  try {
    db.exec('ALTER TABLE records RENAME TO records_tripwire');
  } finally {
    db.close();
  }
  const tripped = CallToolResultSchema.parse(await client.callTool({name: 'cortex_search', arguments: {query: 'readiness', limit: 5}}));
  assert.equal(tripped.isError, true, 'the tripwire must make storage reads observable');

  const cases: Array<[string, Params]> = [
    ['query over 1 KiB (ASCII)', {name: 'cortex_search', arguments: {query: 'a'.repeat(1025), limit: 1}}],
    ['query over 1 KiB in UTF-8 bytes but under 1024 characters', {name: 'cortex_search', arguments: {query: 'é'.repeat(513), limit: 1}}],
    ['blank query', {name: 'cortex_search', arguments: {query: '   ', limit: 1}}],
    ['query with NUL', {name: 'cortex_search', arguments: {query: 'a\u0000b', limit: 1}}],
    ['limit out of range', {name: 'cortex_search', arguments: {query: 'readiness', limit: 51}}],
    ['limit not a number', {name: 'cortex_search', arguments: {query: 'readiness', limit: '5'}}],
    ['extra key namespace', {name: 'cortex_search', arguments: {query: 'readiness', limit: 1, namespace: 'two'}}],
    ['extra key principal', {name: 'cortex_search', arguments: {query: 'readiness', limit: 1, principal: 'other'}}],
    ['extra key on status', {name: 'cortex_status', arguments: {verbose: true}}],
    ['array arguments', {name: 'cortex_search', arguments: ['readiness', 1]}],
    ['string arguments', {name: 'cortex_search', arguments: 'readiness'}],
    ['null arguments', {name: 'cortex_search', arguments: null}],
    ['null arguments on status', {name: 'cortex_status', arguments: null}],
  ];
  for (const [label, params] of cases) {
    assertInvalid(await denial(client, params) as never, label);
  }

  // The SDK client will not send task-augmented calls to a server without the tasks capability.
  const tasks = [
    {name: 'cortex_search', arguments: {query: 'readiness', limit: 1}, task: {ttl: 1000}},
    {name: 'cortex_status', arguments: {}, task: {}},
    {name: 'cortex_search', arguments: {query: 'readiness', limit: 1}, task: 'later'},
  ];
  for (const [index, params] of tasks.entries()) {
    const {error} = await raw.call(params);
    assertInvalid(error as never, `task-augmented call ${index + 1}`);
  }

  const unknown = {
    code: ErrorCode.InvalidParams,
    message: 'Unknown Cortex tool. Change the request.',
    data: {code: 'UNKNOWN_TOOL', action: 'change'},
  };
  for (const name of ['cortex_job_status', 'cortex_propose', 'cortex_observe', 'records', '']) {
    assert.deepEqual(await denial(client, {name, arguments: {query: 'readiness', limit: 1}}), unknown, name);
    assert.deepEqual(await denial(client, {name, arguments: 'x'}), unknown, `${name} with string arguments`);
  }

  // The server is still serving after every denial.
  const status = CallToolResultSchema.parse(await client.callTool({name: 'cortex_status', arguments: {}}));
  // Still serving; and cortex_status, which reads the database, does not call it ready.
  assert.deepEqual(status.content[0], {type: 'text', text: 'UNAVAILABLE'});
});

test('a foreign record is denied exactly like an absent one', {timeout: HANG_MS}, async t => {
  const {scopePath, database, own, other} = fixture(t);
  const client = new Client({name: 'cortex-limits-test', version: '1.0.0'});
  t.after(() => client.close());
  await client.connect(new StdioClientTransport({
    command: process.execPath,
    args: ['--experimental-strip-types', 'src/mcp.ts', scopePath, database],
    cwd: root,
    stderr: 'pipe',
  }));

  const search = async (query: string) => {
    const {structuredContent, content, isError} = CallToolResultSchema.parse(
      await client.callTool({name: 'cortex_search', arguments: {query, limit: 5}}));
    return {structuredContent, content, isError};
  };
  const absent = await search('no such text anywhere');
  assert.deepEqual(absent.structuredContent?.data, {hits: [], truncated: false});
  assert.deepEqual(await search('foreign marker'), absent, 'text stored only in another namespace');
  assert.deepEqual(await search(other), absent, 'a foreign record id used as a query');
  await client.close();

  const store = new Store(database);
  try {
    const revoke = (record_id: string, key: string) => {
      try {
        store.execute(scope, 'revoke', {record_id, expected_version: 1, reason: 'fixture', idempotency_key: key});
      } catch (error) {
        assert.ok(error instanceof CortexError, String(error));
        return {name: error.name, code: error.code, message: error.message};
      }
      return assert.fail(`revoking ${record_id} must be denied`);
    };
    const missing = revoke('00000000-0000-4000-8000-000000000000', 'absent');
    assert.deepEqual(missing, {name: 'Error', code: 'NOT_FOUND', message: 'NOT_FOUND'});
    assert.deepEqual(revoke(other, 'foreign'), missing);
    const exported = store.execute(foreign, 'export', {}) as {records: Array<{id: string, version: number}>};
    assert.deepEqual(exported.records.map(row => [row.id, row.version]), [[other, 1]], 'the foreign record is untouched');
    assert.notEqual(own, other);
  } finally {
    store.close();
  }
});
