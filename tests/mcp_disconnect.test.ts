import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { Store } from '../src/store.ts';

// Declared in docs/contracts/mcp-v0.md (Disconnect): the process exits and closes the store
// within this many milliseconds of the client disconnecting, even with calls in flight.
const DISCONNECT_DEADLINE_MS = 2000;

const repo = fileURLToPath(new URL('..', import.meta.url));
const scope = {principal: 'fixture', namespace: 'one'};

function fixture(t: {after: (fn: () => void) => void}) {
  const dir = mkdtempSync(join(tmpdir(), 'cortex-mcp-disconnect-'));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  const scopePath = join(dir, 'scope.json');
  const database = join(dir, 'store.sqlite');
  writeFileSync(scopePath, JSON.stringify(scope));
  const store = new Store(database);
  try {
    // Enough synthetic hits that responses are still being written when the client goes away.
    for (let i = 0; i < 120; i++) {
      store.execute(scope, 'observe', {
        source_ref: `fixture:${i}`,
        observed_at: '2026-11-28T12:00:00Z',
        text: `release readiness ${'note '.repeat(i % 40)}${i}`,
        idempotency_key: `episode-${i}`,
      });
    }
  } finally {
    store.close();
  }
  return {scopePath, database};
}

type Disconnect = 'stdin-eof' | 'client-crash' | 'stdout-closed';

async function disconnectDuringCalls(t: {after: (fn: () => void) => void}, how: Disconnect) {
  const {scopePath, database} = fixture(t);
  const child = spawn(process.execPath, ['--experimental-strip-types', 'src/mcp.ts', scopePath, database], {
    cwd: repo, stdio: ['pipe', 'pipe', 'pipe'],
  });
  // Never leave the server behind if an assertion fails.
  t.after(() => { if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL'); });
  let stderr = '';
  child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
  child.stdin.on('error', () => {});
  const exited = once(child, 'exit') as Promise<[number | null, NodeJS.Signals | null]>;
  const send = (message: unknown) => child.stdin.write(JSON.stringify(message) + '\n');

  send({jsonrpc: '2.0', id: 1, method: 'initialize', params: {
    protocolVersion: '2025-11-25', capabilities: {}, clientInfo: {name: 'cortex-disconnect-test', version: '1.0.0'},
  }});
  await once(child.stdout, 'data');
  send({jsonrpc: '2.0', method: 'notifications/initialized'});
  for (let id = 2; id < 42; id++) {
    send({jsonrpc: '2.0', id, method: 'tools/call', params: {name: 'cortex_search', arguments: {query: 'readiness', limit: 50}}});
  }

  const disconnectedAt = performance.now();
  if (how !== 'stdout-closed') child.stdin.end();
  if (how !== 'stdin-eof') child.stdout.destroy();

  const deadline = new Promise<never>((_, reject) => {
    const timer = setTimeout(() => reject(new Error(`server still running ${DISCONNECT_DEADLINE_MS} ms after ${how}`)),
      DISCONNECT_DEADLINE_MS);
    exited.finally(() => clearTimeout(timer));
  });
  const [code, signal] = await Promise.race([exited, deadline]);
  const elapsed = performance.now() - disconnectedAt;

  assert.ok(elapsed <= DISCONNECT_DEADLINE_MS, `exit took ${elapsed.toFixed(0)} ms`);
  assert.equal(signal, null);
  assert.equal(code, 0, `clean exit expected after ${how}; stderr:\n${stderr}`);
  assert.doesNotMatch(stderr, /^\s+at /m, 'diagnostics must not leak stack traces');
  assert.doesNotMatch(stderr, /EPIPE/);
  const events = stderr.split('\n').filter(line => line.startsWith('{')).map(line => JSON.parse(line));
  assert.deepEqual(events.filter(event => 'event' in event), [{event: 'SHUTDOWN', store: 'closed'}]);
  // The exit event means the child was reaped; no process with that pid remains.
  assert.throws(() => process.kill(child.pid!, 0), {code: 'ESRCH'});
}

for (const how of ['stdin-eof', 'client-crash', 'stdout-closed'] as const) {
  test(`MCP server closes the store and exits within the deadline after ${how} during calls`, {timeout: 15_000},
    t => disconnectDuringCalls(t, how));
}
