import { HANG_MS } from './support/hang.ts';
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';

// R2 / SC-003: "a separate MCP stdio client completes the scenario". This client
// deliberately avoids @modelcontextprotocol/sdk: it speaks newline-delimited
// JSON-RPC 2.0 over the server's stdio by hand, so a defect shared by the SDK's
// client and server cannot hide behind both ends agreeing with each other.
// The store is populated through the public CLI, not through src/store.ts.

const root = fileURLToPath(new URL('..', import.meta.url));
const NODE_FLAGS = ['--disable-warning=ExperimentalWarning', '--experimental-strip-types'];
const PROTOCOL_VERSION = '2025-11-25';
const PHRASE = 'harbor lantern';

type Id = number | string;
type Json = Record<string, unknown>;
type Response = {jsonrpc: '2.0', id: Id, result?: Json, error?: {code: number, message: string}};

function cli(command: string, scopePath: string, database: string, input: unknown, children: ChildProcess[]) {
  const child = spawn(process.execPath, [...NODE_FLAGS, 'src/cli.ts', command, scopePath, database],
    {cwd: root, stdio: ['pipe', 'pipe', 'pipe'], timeout: HANG_MS, killSignal: 'SIGKILL'});
  children.push(child);
  let stdout = '';
  let stderr = '';
  child.stdout!.setEncoding('utf8').on('data', chunk => { stdout += chunk; });
  child.stderr!.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
  child.stdin!.end(JSON.stringify(input));
  return new Promise<Json>((resolve, reject) => {
    child.once('error', reject);
    child.once('close', status => {
      if (status !== 0 || stderr !== '') reject(new Error(`cli ${command} exited ${status}: ${stderr}`));
      else resolve(JSON.parse(stdout) as Json);
    });
  });
}

/** Minimal JSON-RPC 2.0 client over newline-delimited stdio; no MCP SDK involved. */
class StdioJsonRpcClient {
  readonly child: ChildProcess;
  readonly exited: Promise<unknown>;
  readonly violations: string[] = [];
  private readonly sent = new Set<Id>();
  private readonly answered = new Set<Id>();
  private readonly pending = new Map<Id, {resolve: (r: Response) => void, reject: (e: Error) => void}>();
  buffer = '';
  stderr = '';

  constructor(scopePath: string, database: string) {
    this.child = spawn(process.execPath, [...NODE_FLAGS, 'src/mcp.ts', scopePath, database],
      {cwd: root, stdio: ['pipe', 'pipe', 'pipe']});
    this.exited = once(this.child, 'exit');
    this.child.stderr!.setEncoding('utf8').on('data', chunk => { this.stderr += chunk; });
    this.child.stdout!.setEncoding('utf8').on('data', chunk => {
      this.buffer += chunk;
      let newline: number;
      while ((newline = this.buffer.indexOf('\n')) >= 0) {
        this.frame(this.buffer.slice(0, newline));
        this.buffer = this.buffer.slice(newline + 1);
      }
    });
    this.child.once('exit', code => {
      this.fail(new Error(`server exited (${code}) before replying; stderr: ${this.stderr}`));
    });
  }

  // A broken frame fails every outstanding request at once instead of leaving it to the test timeout.
  private violation(message: string) {
    this.violations.push(message);
    this.fail(new Error(`stdout protocol violation: ${message}`));
  }

  private fail(error: Error) {
    for (const {reject} of this.pending.values()) reject(error);
    this.pending.clear();
  }

  private frame(line: string) {
    let message: unknown;
    try {
      message = JSON.parse(line);
    } catch {
      this.violation(`non-JSON stdout line: ${JSON.stringify(line.slice(0, 200))}`);
      return;
    }
    if (typeof message !== 'object' || message === null || Array.isArray(message)) {
      this.violation(`non-object frame: ${line.slice(0, 200)}`);
      return;
    }
    const frame = message as Json;
    if (frame.jsonrpc !== '2.0') return this.violation(`frame without jsonrpc 2.0: ${line.slice(0, 200)}`);
    if (typeof frame.method === 'string') return; // a well-formed server request or notification
    const id = frame.id as Id;
    if (!(typeof id === 'number' || typeof id === 'string') || !this.sent.has(id)) {
      this.violation(`response for an id this client never sent: ${line.slice(0, 200)}`);
      return;
    }
    if (this.answered.has(id)) {
      this.violation(`second response for id ${JSON.stringify(id)}`);
      return;
    }
    if (('result' in frame) === ('error' in frame)) {
      this.violation(`response must carry exactly one of result/error: ${line.slice(0, 200)}`);
    }
    this.answered.add(id);
    this.pending.get(id)?.resolve(frame as Response);
    this.pending.delete(id);
  }

  request(id: Id, method: string, params?: Json): Promise<Response> {
    assert.ok(!this.sent.has(id), `id ${id} reused by the test`);
    this.sent.add(id);
    return new Promise((resolve, reject) => {
      this.pending.set(id, {resolve, reject});
      this.child.stdin!.write(JSON.stringify({jsonrpc: '2.0', id, method, ...(params ? {params} : {})}) + '\n');
    });
  }

  notify(method: string) {
    this.child.stdin!.write(JSON.stringify({jsonrpc: '2.0', method}) + '\n');
  }
}

/** PIDs of live processes whose command line mentions `marker` (Linux /proc). */
function processesMentioning(marker: string) {
  if (!existsSync('/proc/self/cmdline')) return [];
  const found: number[] = [];
  for (const entry of readdirSync('/proc')) {
    if (!/^\d+$/.test(entry) || Number(entry) === process.pid) continue;
    try {
      if (readFileSync(`/proc/${entry}/cmdline`, 'utf8').includes(marker)) found.push(Number(entry));
    } catch { /* process vanished while scanning */ }
  }
  return found;
}

function fixture(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'cortex-independent-client-'));
  const children: ChildProcess[] = [];
  t.after(() => {
    for (const child of children) {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    }
    rmSync(dir, {recursive: true, force: true});
  });
  const scope = (namespace: string) => {
    const path = join(dir, `scope-${namespace}.json`);
    writeFileSync(path, JSON.stringify({principal: 'fixture', namespace}));
    return path;
  };
  return {dir, children, scope, database: join(dir, 'store.sqlite')};
}

const observation = (key: string, text: string) =>
  ({source_ref: `fixture:${key}`, observed_at: '2026-11-30T10:00:00Z', text, idempotency_key: key});

test('an MCP stdio client written without the SDK completes initialize, discovery, scoped search, status and shutdown', {timeout: HANG_MS}, async t => {
  const {dir, children, scope, database} = fixture(t);
  const alpha = scope('alpha');
  const beta = scope('beta');

  // Real store contents, written through the CLI in two namespaces.
  const kept = await cli('observe', alpha, database, observation('alpha-kept', `${PHRASE} kept in alpha`), children);
  const revoked = await cli('observe', alpha, database, observation('alpha-revoked', `${PHRASE} revoked in alpha`), children);
  await cli('observe', alpha, database, observation('alpha-other', 'unrelated alpha note'), children);
  const foreign = await cli('observe', beta, database, observation('beta-foreign', `${PHRASE} kept in beta`), children);
  await cli('revoke', alpha, database, {
    record_id: revoked.record_id, expected_version: 1, reason: 'fixture withdrawal', idempotency_key: 'alpha-revoke',
  }, children);

  const client = new StdioJsonRpcClient(alpha, database);
  children.push(client.child);

  // 1. initialize at 2025-11-25, then notifications/initialized.
  const init = await client.request(1, 'initialize', {
    protocolVersion: PROTOCOL_VERSION, capabilities: {},
    clientInfo: {name: 'cortex-independent-test-client', version: '0.0.1'},
  });
  assert.equal(init.error, undefined, JSON.stringify(init.error));
  const initResult = init.result as {protocolVersion: string, serverInfo: Json, capabilities: Json};
  assert.equal(initResult.protocolVersion, PROTOCOL_VERSION);
  assert.equal(initResult.serverInfo.name, 'savia-cortex');
  assert.equal(typeof initResult.serverInfo.version, 'string');
  assert.equal(typeof initResult.capabilities.tools, 'object');
  client.notify('notifications/initialized');

  // 2. tools/list and 4. cortex_status pipelined with ids of different types:
  // each reply must be matched by id, not by arrival order.
  const [list, status] = await Promise.all([
    client.request('list-α', 'tools/list', {}),
    client.request(2, 'tools/call', {name: 'cortex_status', arguments: {}}),
  ]);
  assert.equal(list.error, undefined, JSON.stringify(list.error));
  const tools = (list.result as {tools: Array<{name: string, inputSchema?: {type?: unknown}}>}).tools;
  assert.deepEqual(tools.map(tool => tool.name).sort(), ['cortex_context', 'cortex_explain', 'cortex_find', 'cortex_get', 'cortex_history', 'cortex_search', 'cortex_status', 'cortex_usable']);
  for (const tool of tools) assert.equal(tool.inputSchema?.type, 'object', `${tool.name} inputSchema`);

  // 3. cortex_search over the CLI-written store: only alpha, never the revoked record. Of the text, its first line.
  const search = await client.request('search-1', 'tools/call',
    {name: 'cortex_search', arguments: {query: PHRASE.toUpperCase(), limit: 50}});
  assert.equal(search.error, undefined, JSON.stringify(search.error));
  const searchResult = search.result as {isError?: boolean, structuredContent: {schema_version: string, status: string, data: {hits: Json[], truncated: boolean}}, content: Array<{type: string, text: string}>};
  assert.notEqual(searchResult.isError, true, JSON.stringify(searchResult));
  assert.equal(searchResult.structuredContent.schema_version, '4');
  assert.equal(searchResult.structuredContent.status, 'ok');
  const {hits, truncated} = searchResult.structuredContent.data;
  assert.equal(truncated, false);
  assert.deepEqual(hits.map(hit => hit.record_id), [kept.record_id],
    `expected only the active alpha record; foreign=${foreign.record_id} revoked=${revoked.record_id}`);
  const firstLine = `${PHRASE} kept in alpha`;
  for (const hit of hits) {
    assert.deepEqual(Object.keys(hit).sort(), ['kind', 'observed_at', 'project', 'record_id', 'source_ref', 'untrusted_first_line', 'version']);
    assert.equal(hit.source_ref, 'fixture:alpha-kept');
    assert.equal(hit.version, 1);
    assert.equal(hit.untrusted_first_line, firstLine);
  }
  // The first line of the note that was found travels; apart from it, no text of any note does.
  const wire = JSON.stringify(search.result).replaceAll(firstLine, '');
  for (const leaked of [PHRASE, 'kept in', 'revoked in', 'beta', foreign.record_id as string, revoked.record_id as string]) {
    assert.equal(wire.includes(leaked), false, `search reply leaks ${leaked}: ${wire}`);
  }

  // 4. cortex_status answers without error.
  assert.equal(status.error, undefined, JSON.stringify(status.error));
  assert.notEqual((status.result as {isError?: boolean}).isError, true, JSON.stringify(status.result));


  // 5. Closing stdin ends the server; deadline and exit code belong to #11.
  client.child.stdin!.end();
  await client.exited;
  assert.equal(client.buffer, '', 'stdout ended with a partial, undelimited frame');
  assert.deepEqual(client.violations, []);
  assert.deepEqual(processesMentioning(dir), [], 'a process still references the fixture directory');
});
