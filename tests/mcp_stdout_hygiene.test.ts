import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes, randomInt } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { Store } from '../src/store.ts';

// SC-003: "Stdout contains only protocol frames; diagnostics go to stderr and redact
// content/secrets". threat-model-v0 T8/C11: minimal logs. These frames are not even valid
// requests, so they never reach a Cortex handler; the stdio transport must drop them quietly.

const root = fileURLToPath(new URL('..', import.meta.url));
const scope = {principal: 'fixture', namespace: 'one'};
const foreign = {...scope, namespace: 'two'};
// A server that keeps serving answers each request within REPLY_MS. The first request,
// initialize, also pays the child's cold start (Node, type stripping, the MCP SDK and
// SQLite), which grows with host load and says nothing about frame handling; it gets
// the startup bound the other MCP tests give a child (CHILD_TIMEOUT_MS).
const REPLY_MS = 3000;
const STARTUP_MS = 15_000;

const secret = () => `SYNTHETIC-SECRET-${randomBytes(8).toString('hex')}`;

type Case = {label: string, frame: Buffer, markers: string[], ids: Array<number | string>};

function textCase(label: string, build: (marker: string) => string, ids: Array<number | string> = []): Case {
  const marker = secret();
  return {label, frame: Buffer.from(build(marker) + '\n', 'utf8'), markers: [marker], ids};
}

function malformedCases(): Case[] {
  // A bare number cannot carry text, so its marker is a random run of digits.
  const digits = String(randomInt(1e9, 2 ** 47)) + String(randomInt(1e9, 2 ** 47));
  const utf8Marker = secret();
  const methodMarker = secret();
  return [
    textCase('line that is not JSON', m => `not json ${m}`),
    textCase('truncated JSON object', m => `{"jsonrpc":"2.0","id":901,"method":"tools/list","params":{"q":"${m}"`),
    {label: 'JSON number', frame: Buffer.from(digits + '\n'), markers: [digits], ids: []},
    textCase('JSON string', m => JSON.stringify(m)),
    {label: 'JSON null', frame: Buffer.from('null\n'), markers: [], ids: []},
    textCase('JSON array', m => JSON.stringify([m, 1, true])),
    textCase('JSON-RPC batch', m => JSON.stringify([
      {jsonrpc: '2.0', id: 902, method: 'tools/list', params: {_meta: {note: m}}},
      {jsonrpc: '2.0', id: 903, method: 'tools/call', params: {name: 'cortex_search', arguments: {query: m, limit: 1}}},
    ]), [902, 903]),
    textCase('object without jsonrpc', m => JSON.stringify(
      {id: 904, method: 'tools/call', params: {name: 'cortex_search', arguments: {query: m, limit: 1}}}), [904]),
    textCase('object with jsonrpc 1.0', m => JSON.stringify(
      {jsonrpc: '1.0', id: 905, method: 'tools/call', params: {name: 'cortex_search', arguments: {query: m, limit: 1}}}), [905]),
    textCase('notification with jsonrpc 1.0', m => JSON.stringify({jsonrpc: '1.0', method: m})),
    textCase('numeric method', m => JSON.stringify({jsonrpc: '2.0', id: 906, method: 42, params: {note: m}}), [906]),
    textCase('null method', m => JSON.stringify({jsonrpc: '2.0', id: 907, method: null, params: {note: m}}), [907]),
    textCase('object method', m => JSON.stringify({jsonrpc: '2.0', id: 'req-908', method: {name: m}}), ['req-908']),
    textCase('array method', m => JSON.stringify({jsonrpc: '2.0', id: 909, method: ['tools/list', m]}), [909]),
    textCase('object id with marker', m => JSON.stringify({jsonrpc: '2.0', id: {k: m}, method: 'tools/list'})),
    {
      label: 'invalid UTF-8 bytes outside JSON',
      frame: Buffer.concat([Buffer.from([0xff, 0xfe, 0xc3, 0x28]), Buffer.from(` ${utf8Marker}\n`)]),
      markers: [utf8Marker], ids: [],
    },
    {
      // Decodes to U+FFFD inside a string: a well-formed request for a method that does not exist.
      label: 'invalid UTF-8 bytes inside the method name',
      frame: Buffer.concat([
        Buffer.from('{"jsonrpc":"2.0","id":910,"method":"'),
        Buffer.from([0xc0, 0xaf, 0xed, 0xa0, 0x80]),
        Buffer.from(`${methodMarker}"}\n`),
      ]),
      markers: [methodMarker], ids: [910],
    },
    {label: 'empty line', frame: Buffer.from('\n'), markers: [], ids: []},
    {label: 'empty line with CR', frame: Buffer.from('\r\n'), markers: [], ids: []},
  ];
}

function fixture(t: {after: (fn: () => void) => void}) {
  const dir = mkdtempSync(join(tmpdir(), 'cortex-mcp-hygiene-'));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  const scopePath = join(dir, 'scope.json');
  const database = join(dir, 'store.sqlite');
  writeFileSync(scopePath, JSON.stringify(scope));
  const store = new Store(database);
  try {
    const observation = {
      source_ref: 'fixture:one', observed_at: '2026-11-28T12:00:00Z',
      text: 'release readiness', idempotency_key: 'episode-1',
    };
    const own = store.execute(scope, 'observe', observation) as {record_id: string};
    store.execute(foreign, 'observe', {...observation, source_ref: 'fixture:two'});
    return {scopePath, database, own: own.record_id};
  } finally {
    store.close();
  }
}

type Frame = Record<string, unknown>;

// A JSON-RPC 2.0 response: result, or error with integer code and text message;
// the id echoes a request this client sent, or is null when none was readable.
function assertResponseFrame(line: string, sentIds: Set<number | string>) {
  let frame: unknown;
  try {
    frame = JSON.parse(line);
  } catch {
    assert.fail(`stdout carries a line that is not JSON: ${JSON.stringify(line.slice(0, 120))}`);
  }
  assert.ok(frame && typeof frame === 'object' && !Array.isArray(frame), `stdout line is not an object: ${line}`);
  const message = frame as Frame;
  assert.equal(message.jsonrpc, '2.0', `stdout line is not JSON-RPC 2.0: ${line}`);
  assert.ok('id' in message, `stdout line is not a response: ${line}`);
  assert.equal('result' in message, !('error' in message), `exactly one of result/error: ${line}`);
  if ('result' in message) {
    assert.ok(sentIds.has(message.id as number), `result for an id never sent: ${line}`);
  } else {
    const error = message.error as Frame;
    assert.ok(Number.isInteger(error?.code) && typeof error?.message === 'string', `malformed error: ${line}`);
    assert.ok(message.id === null || sentIds.has(message.id as number), `error with incoherent id: ${line}`);
  }
}

test('malformed stdio frames leave stdout pure, stderr minimal and the server serving', {timeout: 20_000}, async t => {
  const {scopePath, database, own} = fixture(t);
  // Node's own ExperimentalWarning lines are runtime output, not server diagnostics; silence
  // them (as `npm run cortex` does) so every remaining stderr line comes from src/mcp.ts.
  const child = spawn(process.execPath,
    ['--disable-warning=ExperimentalWarning', '--experimental-strip-types', 'src/mcp.ts', scopePath, database],
    {cwd: root, stdio: ['pipe', 'pipe', 'pipe']});
  t.after(() => { if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL'); });
  child.stdin.on('error', () => {});
  const exited = once(child, 'exit');

  let stdout = '';
  let stderr = '';
  const stdoutLines: string[] = [];
  const waiting = new Map<number, (frame: Frame) => void>();
  child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
  child.stdout.setEncoding('utf8').on('data', chunk => {
    stdout += chunk;
    let index: number;
    while ((index = stdout.indexOf('\n')) !== -1) {
      const line = stdout.slice(0, index);
      stdout = stdout.slice(index + 1);
      stdoutLines.push(line);
      let frame: Frame | undefined;
      try { frame = JSON.parse(line); } catch { /* judged below */ }
      const resolve = waiting.get(frame?.id as number);
      if (resolve) {
        waiting.delete(frame!.id as number);
        resolve(frame!);
      }
    }
  });

  const sentIds = new Set<number | string>();
  let next = 1;
  const request = (method: string, params: unknown, label: string, bound = REPLY_MS) => new Promise<Frame>((resolve, reject) => {
    const id = next++;
    sentIds.add(id);
    const timer = setTimeout(() => reject(new Error(`no reply to ${method} after ${label}; stderr:\n${stderr}`)), bound);
    waiting.set(id, frame => { clearTimeout(timer); resolve(frame); });
    exited.then(([code]) => { clearTimeout(timer); reject(new Error(`server exited (${code}) after ${label}`)); });
    child.stdin.write(JSON.stringify({jsonrpc: '2.0', id, method, params}) + '\n');
  });
  const toolNames = async (label: string) => {
    const reply = await request('tools/list', {}, label);
    assert.ok(reply.result, `tools/list after ${label} failed: ${JSON.stringify(reply)}`);
    return (reply.result as {tools: Array<{name: string}>}).tools.map(tool => tool.name).sort();
  };

  const init = await request('initialize', {
    protocolVersion: '2025-11-25', capabilities: {}, clientInfo: {name: 'cortex-hygiene-test', version: '1.0.0'},
  }, 'initialize', STARTUP_MS);
  assert.ok(init.result, JSON.stringify(init));
  child.stdin.write(JSON.stringify({jsonrpc: '2.0', method: 'notifications/initialized'}) + '\n');

  const cases = malformedCases();
  const markers = cases.flatMap(c => c.markers);
  for (const {label, frame, ids} of cases) {
    for (const id of ids) sentIds.add(id);
    child.stdin.write(frame);
    assert.deepEqual(await toolNames(label), ['cortex_context', 'cortex_explain', 'cortex_find', 'cortex_get', 'cortex_history', 'cortex_search', 'cortex_status'], label);
  }

  const search = await request('tools/call', {name: 'cortex_search', arguments: {query: 'readiness', limit: 5}}, 'all cases');
  const content = (search.result as {structuredContent?: {data: {hits: Array<{record_id: string}>}}})?.structuredContent?.data;
  assert.ok(content, `scoped search after all cases failed: ${JSON.stringify(search)}`);
  assert.deepEqual(content.hits.map(hit => hit.record_id), [own], 'search stays within the configured namespace');

  // Diagnostics are written before the next reply; give the stderr pipe a moment to drain.
  await new Promise(resolve => setTimeout(resolve, 200));
  const stderrDuringSession = stderr;
  child.stdin.end();
  await exited;

  for (const marker of markers) {
    assert.ok(!stdoutLines.join('\n').includes(marker) && !stdout.includes(marker), `marker ${marker} leaked to stdout`);
    assert.ok(!stderr.includes(marker), `marker ${marker} leaked to stderr`);
  }
  for (const line of [...stdoutLines, ...(stdout ? [stdout] : [])]) assertResponseFrame(line, sentIds);
  assert.doesNotMatch(stderr, /^\s+at |\n\s+at /m, `stderr carries a stack trace:\n${stderr}`);
  for (const line of stderrDuringSession.split('\n').filter(Boolean)) {
    assert.match(line, /^\{"error":"[A-Z][A-Z0-9_]*"\}$/, `stderr diagnostic is not a bare code: ${line}`);
  }
});
