import { HANG_MS, measured } from './support/hang.ts';
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test, type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import { Store } from '../src/store.ts';
import { DEFAULT_DEADLINE_MS, DEFAULT_WORK_CAP, readBudget } from '../src/mcp_budget.ts';

// G2 slice S2 (docs/plans/g2-mcp-stdio.md): per-call deadline, work cap and notifications/cancelled,
// SC-003 A5 and A6 and the "explicit limits" requirement. The client is hand-written, no SDK, so a
// notification can be placed in the same stdout chunk as the request it cancels.
// What cancellation can do: the store handle is synchronous, so a running scan is never interrupted.
// A cancel is honored only for a request that has not started (same input chunk) and a late one is ignored.

const root = fileURLToPath(new URL('..', import.meta.url));
const NODE_FLAGS = ['--disable-warning=ExperimentalWarning', '--experimental-strip-types'];
const scope = {principal: 'fixture', namespace: 'one'};
const BIG_ROWS = 60_000;

type Json = Record<string, any>;

/** Small base through the Store, plus `bigRows` rows inserted directly without an index (a scan-path namespace). */
function fixture(t: TestContext, bigRows = 0) {
  const dir = mkdtempSync(join(tmpdir(), 'cortex-mcp-s2-'));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  const scopePath = join(dir, 'scope.json');
  const database = join(dir, 'store.sqlite');
  writeFileSync(scopePath, JSON.stringify(scope), {mode: 0o600});
  const store = new Store(database);
  try {
    store.execute(scope, 'observe', {source_ref: 'fixture:a', observed_at: '2026-12-01T10:00:00Z',
      text: 'harbor lantern kept here', idempotency_key: 'a'});
  } finally {
    store.close();
  }
  if (bigRows > 0) {
    const raw = new DatabaseSync(database);
    try {
      raw.exec('BEGIN');
      const insert = raw.prepare('INSERT INTO records(namespace,id,version,source_ref,observed_at,recorded_at,text,withdrawn_at) VALUES(?,?,?,?,?,?,?,NULL)');
      for (let i = 0; i < bigRows; i++) {
        insert.run('big', `r${i}`, 1, `fixture:${i}`, '2026-12-01T10:00:00Z', '2026-12-01T10:00:00.000Z',
          `synthetic padding row number ${i} with some filler words to give the scan work to do`);
      }
      raw.exec('COMMIT');
    } finally {
      raw.close();
    }
  }
  return {dir, scopePath, database};
}

class Rpc {
  readonly child: ChildProcess;
  readonly exited: Promise<unknown>;
  readonly frames: Json[] = [];
  stdout = '';
  stderr = '';
  private waiters: Array<() => void> = [];

  constructor(t: TestContext, scopePath: string, database: string, env: Record<string, string> = {},
    scopeFile = scopePath) {
    this.child = spawn(process.execPath, [...NODE_FLAGS, 'src/mcp.ts', scopeFile, database],
      {cwd: root, stdio: ['pipe', 'pipe', 'pipe'], env: {...process.env, ...env}});
    t.after(() => { if (this.child.exitCode === null && this.child.signalCode === null) this.child.kill('SIGKILL'); });
    this.exited = once(this.child, 'exit');
    this.child.stdin!.on('error', () => {});
    this.child.stderr!.setEncoding('utf8').on('data', chunk => { this.stderr += chunk; });
    this.child.stdout!.setEncoding('utf8').on('data', chunk => {
      this.stdout += chunk;
      let newline: number;
      while ((newline = this.stdout.indexOf('\n')) >= 0) {
        const line = this.stdout.slice(0, newline);
        this.stdout = this.stdout.slice(newline + 1);
        this.frames.push(JSON.parse(line) as Json); // throws if stdout holds anything but a frame
      }
      for (const wake of this.waiters.splice(0)) wake();
    });
  }

  /** One write, so every message lands in the server's stdin in the same chunk. */
  write(...messages: unknown[]) { this.child.stdin!.write(messages.map(m => JSON.stringify(m) + '\n').join('')); }

  async reply(id: number) {
    const deadline = Date.now() + HANG_MS;
    for (;;) {
      const frame = this.frames.find(f => f.id === id);
      if (frame) return frame;
      if (Date.now() > deadline) throw new Error(`no reply for ${id}; stderr: ${this.stderr}`);
      await new Promise<void>(resolve => { this.waiters.push(resolve); setTimeout(resolve, 100); });
    }
  }

  async start() {
    this.write({jsonrpc: '2.0', id: 1, method: 'initialize', params: {
      protocolVersion: '2025-11-25', capabilities: {}, clientInfo: {name: 'cortex-s2-test', version: '1.0.0'}}});
    await this.reply(1);
    this.write({jsonrpc: '2.0', method: 'notifications/initialized'});
  }
}

const search = (id: number, query: string, limit = 5) =>
  ({jsonrpc: '2.0', id, method: 'tools/call', params: {name: 'cortex_search', arguments: {query, limit}}});
const status = (id: number) =>
  ({jsonrpc: '2.0', id, method: 'tools/call', params: {name: 'cortex_status', arguments: {}}});
const cancel = (requestId: number | string, reason?: string) =>
  ({jsonrpc: '2.0', method: 'notifications/cancelled', params: {requestId, ...(reason ? {reason} : {})}});

const errorText = (frame: Json) => {
  assert.equal(frame.result?.isError, true, JSON.stringify(frame));
  assert.equal(frame.result.structuredContent, undefined, 'a refused call carries no data, partial or otherwise');
  assert.equal(frame.result.content.length, 2);
  assert.match(frame.result.content[1].text, /^(retry|repair|change): /);
  return frame.result.content[0].text as string;
};

// --- configuration -------------------------------------------------------------------------

test('limits have safe defaults and strict bounds', () => {
  assert.deepEqual(readBudget({}), {deadlineMs: DEFAULT_DEADLINE_MS, workCap: DEFAULT_WORK_CAP});
  assert.ok(DEFAULT_DEADLINE_MS >= 1000 && DEFAULT_DEADLINE_MS <= 10_000, 'default deadline is seconds, not unbounded');
  assert.ok(DEFAULT_WORK_CAP >= 1000 && DEFAULT_WORK_CAP <= 1_000_000);
  assert.deepEqual(readBudget({CORTEX_MCP_DEADLINE_MS: '250', CORTEX_MCP_WORK_CAP: '10'}), {deadlineMs: 250, workCap: 10});
  for (const bad of ['', '0', '-1', '1.5', '1e3', ' 5', '0x10', 'abc', '60001', '99999999999']) {
    assert.throws(() => readBudget({CORTEX_MCP_DEADLINE_MS: bad}), {code: 'INVALID_INPUT'}, `deadline ${JSON.stringify(bad)}`);
  }
  for (const bad of ['', '0', '-1', '2.5', 'many', '1000001']) {
    assert.throws(() => readBudget({CORTEX_MCP_WORK_CAP: bad}), {code: 'INVALID_INPUT'}, `cap ${JSON.stringify(bad)}`);
  }
});

test('an invalid limit stops the server at startup with a typed diagnostic and no stdout', async t => {
  const {scopePath, database} = fixture(t);
  const rpc = new Rpc(t, scopePath, database, {CORTEX_MCP_DEADLINE_MS: 'soon'});
  await rpc.exited;
  assert.equal(rpc.child.exitCode, 1);
  assert.equal(rpc.frames.length + rpc.stdout.length, 0);
  assert.match(rpc.stderr, /"error":"INVALID_INPUT"/);
  assert.doesNotMatch(rpc.stderr, /soon/);
});

// --- limits ---------------------------------------------------------------------------------

test('a normal call is unchanged under the default limits', async t => {
  const {scopePath, database} = fixture(t);
  const rpc = new Rpc(t, scopePath, database);
  await rpc.start();
  rpc.write(status(2), search(3, 'harbor lantern'));
  assert.deepEqual((await rpc.reply(2)).result.structuredContent.data, {status: 'ready', mode: 'reference-read-only',
    can_propose: false, records: 1, pending: null, version: '0.1.0-preview'});
  const found = (await rpc.reply(3)).result;
  assert.equal(found.isError, undefined);
  assert.equal(found.structuredContent.data.hits.length, 1);
  assert.equal(found.structuredContent.data.truncated, false);
  assert.deepEqual(Object.keys(found.structuredContent.data).sort(), ['hits', 'truncated']);
  rpc.child.stdin!.end();
  await rpc.exited;
  assert.equal(rpc.child.exitCode, 0);
  assert.equal(rpc.stdout, '');
});

test('deadline: a scan over a large namespace that outlasts the deadline answers DEADLINE_EXCEEDED and the next call works', {timeout: HANG_MS}, async t => {
  const {dir, database} = fixture(t, BIG_ROWS);
  const bigScope = join(dir, 'big-scope.json');
  writeFileSync(bigScope, JSON.stringify({principal: 'fixture', namespace: 'big'}), {mode: 0o600});
  const rpc = new Rpc(t, bigScope, database, {CORTEX_MCP_DEADLINE_MS: '1', CORTEX_MCP_WORK_CAP: '1000000'}, bigScope);
  await rpc.start();
  rpc.write(search(2, 'zz'));          // under 3 characters: full scan of the namespace
  assert.equal(errorText(await rpc.reply(2)), 'DEADLINE_EXCEEDED');
  rpc.write(status(3));
  assert.equal((await rpc.reply(3)).result.structuredContent.data.status, 'ready');
  assert.match(rpc.stderr, /"error":"DEADLINE_EXCEEDED"/);
  assert.doesNotMatch(rpc.stderr, /synthetic|zz|big/, 'diagnostics carry the code only');
  rpc.child.stdin!.end();
  await rpc.exited;
  assert.equal(rpc.child.exitCode, 0);
  assert.equal(rpc.stdout, '');
});

test('work cap: a search that would examine more rows than the cap is refused before the scan, typed', {timeout: HANG_MS}, async t => {
  const {dir, database} = fixture(t, BIG_ROWS);
  const bigScope = join(dir, 'big-scope.json');
  writeFileSync(bigScope, JSON.stringify({principal: 'fixture', namespace: 'big'}), {mode: 0o600});
  const rpc = new Rpc(t, bigScope, database, {CORTEX_MCP_WORK_CAP: '1000'}, bigScope);
  await rpc.start();
  const started = performance.now();
  rpc.write(search(2, 'zz'));
  assert.equal(errorText(await rpc.reply(2)), 'WORK_CAP_EXCEEDED');
  measured(t, performance.now() - started, 5000, 'work cap refusal');
  assert.match(rpc.stderr, /"error":"WORK_CAP_EXCEEDED"/);
  // The cap is on rows examined, not on the query: the same server still answers a call inside the cap.
  rpc.write(status(3));
  assert.equal((await rpc.reply(3)).result.isError, undefined);
  rpc.child.stdin!.end();
  await rpc.exited;
  assert.equal(rpc.child.exitCode, 0);
});

test('work cap: a namespace exactly at the cap is served, one row over is refused', {timeout: HANG_MS}, async t => {
  const {dir, database} = fixture(t, 50);
  const bigScope = join(dir, 'big-scope.json');
  writeFileSync(bigScope, JSON.stringify({principal: 'fixture', namespace: 'big'}), {mode: 0o600});
  const exact = new Rpc(t, bigScope, database, {CORTEX_MCP_WORK_CAP: '50'}, bigScope);
  await exact.start();
  exact.write(search(2, 'zz'));
  assert.equal((await exact.reply(2)).result.isError, undefined);
  exact.child.stdin!.end();
  await exact.exited;
  const over = new Rpc(t, bigScope, database, {CORTEX_MCP_WORK_CAP: '49'}, bigScope);
  await over.start();
  over.write(search(2, 'zz'));
  assert.equal(errorText(await over.reply(2)), 'WORK_CAP_EXCEEDED');
  over.child.stdin!.end();
  await over.exited;
});

test('the limits do not change the order of checks: an expired identity still answers IDENTITY_EXPIRED first', async t => {
  const {dir, database} = fixture(t);
  const expired = join(dir, 'expired.json');
  writeFileSync(expired, JSON.stringify({...scope, expires_at: '2020-01-01T00:00:00Z'}), {mode: 0o600});
  const rpc = new Rpc(t, expired, database, {CORTEX_MCP_WORK_CAP: '1'}, expired);
  await rpc.start();
  rpc.write(search(2, 'harbor lantern'));
  assert.equal(errorText(await rpc.reply(2)), 'IDENTITY_EXPIRED');
  rpc.child.stdin!.end();
  await rpc.exited;
});

// --- cancellation ---------------------------------------------------------------------------

test('cancel of a pending request: no reply, no store read, the others in the same chunk are answered', async t => {
  const {scopePath, database} = fixture(t);
  const rpc = new Rpc(t, scopePath, database);
  await rpc.start();
  rpc.write(search(2, 'harbor lantern'), search(3, 'harbor lantern'), cancel(2, 'user changed their mind'));
  assert.equal((await rpc.reply(3)).result.structuredContent.data.hits.length, 1);
  rpc.write(status(4));
  await rpc.reply(4);
  assert.equal(rpc.frames.some(f => f.id === 2), false, 'a cancelled request gets no response');
  assert.equal(rpc.stderr.match(/"event":"CANCELLED_BEFORE_SERVE"/g)?.length, 1, 'the handler skipped the read once');
  assert.doesNotMatch(rpc.stderr, /changed their mind|harbor|"id"/, 'the reason and payload are not echoed');
  rpc.child.stdin!.end();
  await rpc.exited;
  assert.equal(rpc.child.exitCode, 0);
  assert.equal(rpc.stdout, '');
});

test('cancel of a pending large scan skips the scan: no deadline error, no reply', {timeout: HANG_MS}, async t => {
  const {dir, database} = fixture(t, BIG_ROWS);
  const bigScope = join(dir, 'big-scope.json');
  writeFileSync(bigScope, JSON.stringify({principal: 'fixture', namespace: 'big'}), {mode: 0o600});
  const rpc = new Rpc(t, bigScope, database, {CORTEX_MCP_DEADLINE_MS: '1', CORTEX_MCP_WORK_CAP: '1000000'}, bigScope);
  await rpc.start();
  rpc.write(search(2, 'zz'), cancel(2));
  rpc.write(status(3));
  await rpc.reply(3);
  assert.equal(rpc.frames.some(f => f.id === 2), false);
  assert.doesNotMatch(rpc.stderr, /DEADLINE_EXCEEDED/, 'the scan never ran');
  assert.match(rpc.stderr, /CANCELLED_BEFORE_SERVE/);
  rpc.child.stdin!.end();
  await rpc.exited;
});

test('cancel that arrives late, for an unknown id, a string id or a repeat is ignored without a second response', async t => {
  const {scopePath, database} = fixture(t);
  const rpc = new Rpc(t, scopePath, database);
  await rpc.start();
  rpc.write(search(2, 'harbor lantern'));
  const first = await rpc.reply(2);
  rpc.write(cancel(2), cancel(2), cancel(999), cancel('2'), cancel('nope'),
    {jsonrpc: '2.0', method: 'notifications/cancelled', params: {}},
    {jsonrpc: '2.0', method: 'notifications/cancelled'});
  rpc.write(search(3, 'harbor lantern'));
  const second = await rpc.reply(3);
  assert.deepEqual(second.result, first.result);
  assert.equal(rpc.frames.filter(f => f.id === 2).length, 1, 'no second response for the request cancelled after it finished');
  assert.equal(rpc.frames.filter(f => f.id === 3).length, 1);
  assert.equal(rpc.frames.filter(f => f.error).length, 0, 'a notification never produces an error frame');
  assert.doesNotMatch(rpc.stderr, /CANCELLED_BEFORE_SERVE/);
  rpc.child.stdin!.end();
  await rpc.exited;
  assert.equal(rpc.child.exitCode, 0);
  assert.equal(rpc.stdout, '');
});

test('a cancelled request id can be reused by the next request', async t => {
  const {scopePath, database} = fixture(t);
  const rpc = new Rpc(t, scopePath, database);
  await rpc.start();
  rpc.write(search(2, 'harbor lantern'), cancel(2));
  rpc.write(status(3));
  await rpc.reply(3);
  rpc.write(search(2, 'harbor lantern'));
  const again = await rpc.reply(2);
  assert.equal(again.result.structuredContent.data.hits.length, 1);
  rpc.child.stdin!.end();
  await rpc.exited;
});

test('A6: a disconnect while deadline-bound scans are queued still exits within the declared 2000 ms', {timeout: HANG_MS}, async t => {
  const {dir, database} = fixture(t, BIG_ROWS);
  const bigScope = join(dir, 'big-scope.json');
  writeFileSync(bigScope, JSON.stringify({principal: 'fixture', namespace: 'big'}), {mode: 0o600});
  const rpc = new Rpc(t, bigScope, database, {CORTEX_MCP_DEADLINE_MS: '1', CORTEX_MCP_WORK_CAP: '1000000'}, bigScope);
  await rpc.start();
  for (let id = 2; id < 12; id++) rpc.write(search(id, 'zz'));
  const at = performance.now();
  rpc.child.stdin!.end();
  await Promise.race([rpc.exited, new Promise((_, reject) => setTimeout(() => reject(new Error('server outlived the disconnect')), HANG_MS).unref())]);
  measured(t, performance.now() - at, 2000, 'exit after the disconnect');
  assert.equal(rpc.child.exitCode, 0, rpc.stderr);
  assert.doesNotMatch(rpc.stderr, /^\s+at /m);
  // The same property without a clock: queued calls are dropped, not run before the disconnect is
  // seen. Every scan that runs under a 1 ms deadline leaves one DEADLINE_EXCEEDED line, so this
  // counts the scans run. One may already be running and one more may start while EOF is in transit.
  const scans = rpc.stderr.match(/"error":"DEADLINE_EXCEEDED"/g)?.length ?? 0;
  assert.ok(scans <= 2, `${scans} of 10 queued scans ran although the client had disconnected`);
  // A call dropped by the disconnect is not a client cancellation.
  assert.doesNotMatch(rpc.stderr, /CANCELLED_BEFORE_SERVE/);
});
