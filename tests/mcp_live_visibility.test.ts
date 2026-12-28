import assert from 'node:assert/strict';
import {advice} from '../src/mcp_schema.ts';
import { type ChildProcess, spawn } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { CallToolResultSchema, type CallToolResult } from '@modelcontextprotocol/sdk/types.js';

// A running read-only MCP server must see what the local CLI writes, without a
// restart, and must never write itself (docs/plans/reference-preview.md:
// "Writes continue through the local CLI").

const root = fileURLToPath(new URL('..', import.meta.url));
const NODE_FLAGS = ['--disable-warning=ExperimentalWarning', '--experimental-strip-types'];
const CHILD_TIMEOUT_MS = 15_000;

type Run = { status: number | null; stdout: string; stderr: string };
type Live = { client: Client; transport: StdioClientTransport; stderr: () => string };

function fixture(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'cortex-mcp-live-'));
  const children: ChildProcess[] = [];
  const clients: Client[] = [];
  t.after(async () => {
    try {
      for (const client of clients) await client.close();
    } finally {
      for (const child of children) {
        if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
      }
      rmSync(dir, {recursive: true, force: true});
    }
  });

  function scope(namespace: string) {
    const path = join(dir, `scope-${namespace}.json`);
    writeFileSync(path, JSON.stringify({principal: 'fixture', namespace}));
    return path;
  }

  function cli(command: string, scopePath: string, database: string, input: unknown): Promise<Run> {
    const child = spawn(process.execPath, [...NODE_FLAGS, 'src/cli.ts', command, scopePath, database],
      {cwd: root, stdio: ['pipe', 'pipe', 'pipe'], timeout: CHILD_TIMEOUT_MS, killSignal: 'SIGKILL'});
    children.push(child);
    let stdout = '';
    let stderr = '';
    child.stdout!.setEncoding('utf8').on('data', chunk => { stdout += chunk; });
    child.stderr!.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
    child.stdin!.end(JSON.stringify(input));
    return new Promise((resolve, reject) => {
      child.once('error', reject);
      child.once('close', status => resolve({status, stdout, stderr}));
    });
  }

  async function write(command: string, scopePath: string, database: string, input: unknown) {
    const run = await cli(command, scopePath, database, input);
    assert.equal(run.status, 0, run.stderr);
    assert.equal(run.stderr, '');
    return JSON.parse(run.stdout);
  }

  async function mcp(scopePath: string, database: string): Promise<Live> {
    const client = new Client({name: 'cortex-live-visibility-test', version: '1.0.0'});
    clients.push(client);
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [...NODE_FLAGS, 'src/mcp.ts', scopePath, database],
      cwd: root,
      stderr: 'pipe',
    });
    let diagnostics = '';
    transport.stderr!.setEncoding('utf8').on('data', chunk => { diagnostics += chunk; });
    await client.connect(transport);
    return {client, transport, stderr: () => diagnostics};
  }

  return {dir, scope, write, mcp, children};
}

async function call(live: Live, name: string, args: Record<string, unknown>): Promise<CallToolResult> {
  return CallToolResultSchema.parse(await live.client.callTool({name, arguments: args}));
}

async function search(live: Live, query: string) {
  const result = await call(live, 'cortex_search', {query, limit: 50});
  assert.notEqual(result.isError, true, JSON.stringify(result));
  const {hits, truncated} = (result.structuredContent as {data: {hits: {record_id: string}[]; truncated: boolean}}).data;
  assert.equal(truncated, false);
  return hits.map(hit => hit.record_id).sort();
}

async function stop(live: Live) {
  const pid = live.transport.pid;
  await live.client.close();
  assert.ok(pid);
  assert.throws(() => process.kill(pid, 0), {code: 'ESRCH'}, 'MCP server outlived its client');
}

function observation(key: string, text: string) {
  return {source_ref: `fixture:${key}`, observed_at: '2026-11-28T12:00:00Z', text, idempotency_key: key};
}

function snapshot(dir: string, database: string) {
  return {files: readdirSync(dir).sort(), bytes: readFileSync(database).toString('base64')};
}

test('a live MCP server sees CLI observe and revoke without a restart', {timeout: 30_000}, async t => {
  const {dir, scope, write, mcp} = fixture(t);
  const one = scope('one');
  const database = join(dir, 'store.sqlite');
  const control = (await write('observe', one, database, observation('control', 'steady control note'))).record_id;

  const live = await mcp(one, database);
  assert.deepEqual(await search(live, 'harbour'), []);

  // Case 1: an observe through the CLI is visible to the next search of the same process.
  const fresh = await write('observe', one, database, observation('fresh', 'harbour inspection logged'));
  assert.deepEqual(fresh.version, 1);
  assert.deepEqual(await search(live, 'harbour'), [fresh.record_id]);

  // Case 2: revocation through the CLI hides the record from the very next search.
  await write('revoke', one, database, {
    record_id: fresh.record_id, expected_version: 1, reason: 'fixture withdrawal', idempotency_key: 'withdraw',
  });
  assert.deepEqual(await search(live, 'harbour'), []);
  assert.deepEqual(await search(live, 'note'), [control]);

  // The withdrawal marker alone hides a row, even one whose text another writer
  // left in place (the CLI also clears the text, which would hide it anyway).
  const direct = new DatabaseSync(database);
  try {
    const put = () => direct.exec(`INSERT INTO records(namespace,id,version,source_ref,observed_at,recorded_at,text,withdrawn_at)
      VALUES('one','withdrawn-with-text',2,'fixture:direct',
      '2026-11-28T12:00:00.000Z','2026-11-28T12:00:00.000Z','harbour kept text','2026-11-28T13:00:00.000Z')`);
    // The database itself refuses that row now (SC-006 A4); the reader has to hide it in one that does not.
    assert.throws(put, /impossible state/);
    direct.exec('DROP TRIGGER guard_records_insert');
    put();
  } finally {
    direct.close();
  }
  assert.deepEqual(await search(live, 'harbour'), []);

  // A second live observe after the revoke still shows up: no stale snapshot.
  const later = await write('observe', one, database, observation('later', 'harbour second pass'));
  assert.deepEqual(await search(live, 'harbour'), [later.record_id]);
  await stop(live);
});

test('two live MCP servers with different scopes each see only their namespace', {timeout: 30_000}, async t => {
  const {dir, scope, write, mcp} = fixture(t);
  const one = scope('one');
  const two = scope('two');
  const database = join(dir, 'store.sqlite');
  await write('observe', one, database, observation('seed', 'seed only'));

  const [liveOne, liveTwo] = await Promise.all([mcp(one, database), mcp(two, database)]);
  const ids: Record<string, string[]> = {one: [], two: []};
  for (const round of [1, 2]) {
    ids.one.push((await write('observe', one, database, observation(`one-${round}`, `shared beacon ${round}`))).record_id);
    ids.two.push((await write('observe', two, database, observation(`two-${round}`, `shared beacon ${round}`))).record_id);
    assert.deepEqual(await search(liveOne, 'beacon'), [...ids.one].sort());
    assert.deepEqual(await search(liveTwo, 'beacon'), [...ids.two].sort());
  }
  await Promise.all([stop(liveOne), stop(liveTwo)]);
});

// Child process that opens a write transaction with node:sqlite and keeps it open
// until its stdin closes. With `spill`, it writes enough rows past a tiny page
// cache that SQLite must flush them to the database file, which needs an
// exclusive lock in the default rollback-journal mode.
const HOLDER = `
import { DatabaseSync } from 'node:sqlite';
const db = new DatabaseSync(process.env.CORTEX_DB);
db.exec('BEGIN IMMEDIATE');
const insert = db.prepare("INSERT INTO records(namespace,id,version,source_ref,observed_at,recorded_at,text,withdrawn_at) VALUES('one',?,1,'fixture:pending','2026-11-28T12:00:00.000Z','2026-11-28T12:00:00.000Z',?,NULL)");
insert.run('pending-0', 'uncommitted beacon');
if (process.env.CORTEX_SPILL) {
  db.exec('PRAGMA cache_size=10');
  for (let i = 1; i < 200; i++) insert.run('pending-' + i, 'uncommitted beacon ' + 'x'.repeat(4000));
}
process.stdout.write('ready\\n');
process.stdin.resume();
process.stdin.on('end', () => { db.exec('ROLLBACK'); db.close(); });
`;

function hold(children: ChildProcess[], database: string, spill: boolean) {
  const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', '--input-type=module', '-e', HOLDER], {
    env: {...process.env, CORTEX_DB: database, ...(spill ? {CORTEX_SPILL: '1'} : {})},
    stdio: ['pipe', 'pipe', 'pipe'], timeout: CHILD_TIMEOUT_MS, killSignal: 'SIGKILL',
  });
  children.push(child);
  let stderr = '';
  child.stderr!.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
  const closed = new Promise<number | null>(resolve => child.once('close', resolve));
  const ready = new Promise<void>((resolve, reject) => {
    child.stdout!.setEncoding('utf8').on('data', chunk => { if (chunk.includes('ready')) resolve(); });
    child.once('close', () => reject(new Error('holder exited early: ' + stderr)));
  });
  return {ready, release: async () => { child.stdin!.end(); assert.equal(await closed, 0, stderr); }};
}

function diagnosticsOnly(stderr: string) {
  for (const line of stderr.split('\n').filter(Boolean)) {
    assert.deepEqual(JSON.parse(line), {error: 'UNAVAILABLE'}, `unexpected stderr: ${stderr}`);
  }
}

test('a live MCP search during an open BEGIN IMMEDIATE ends in bounded time without hanging', {timeout: 30_000}, async t => {
  const {dir, scope, write, mcp, children} = fixture(t);
  const one = scope('one');
  const database = join(dir, 'store.sqlite');
  const committed = (await write('observe', one, database, observation('committed', 'committed beacon'))).record_id;
  const live = await mcp(one, database);

  // Reserved lock only: readers proceed in either journal mode and never see uncommitted rows.
  const reserved = hold(children, database, false);
  await reserved.ready;
  assert.deepEqual(await search(live, 'beacon'), [committed]);
  await reserved.release();

  // Spilled transaction: in rollback-journal mode readers are locked out until the
  // busy timeout. Which outcome a client sees depends on the journal mode, which no
  // contract fixes, so either a clean result or the UNAVAILABLE tool error is accepted.
  const exclusive = hold(children, database, true);
  await exclusive.ready;
  const started = performance.now();
  const blocked = await call(live, 'cortex_search', {query: 'beacon', limit: 50});
  assert.ok(performance.now() - started < 10_000, 'search was not bounded by the busy timeout');
  if (blocked.isError) {
    assert.deepEqual(blocked.content, [{type: 'text', text: 'UNAVAILABLE'}, advice('UNAVAILABLE', {errcode: 5})]);
    assert.equal(blocked.structuredContent, undefined);
  } else {
    const hits = (blocked.structuredContent as {data: {hits: {record_id: string}[]}}).data.hits;
    assert.deepEqual(hits.map(hit => hit.record_id), [committed]);
  }
  // The server is still responsive while the lock is held ...
  // cortex_status reads the database (SC-003-A2): it answers, ready or saying to retry, after one wait.
  const asked = performance.now();
  const status = await call(live, 'cortex_status', {});
  assert.ok(performance.now() - asked < 10_000, 'status was not bounded by the busy timeout');
  if (status.isError) assert.deepEqual(status.content, [{type: 'text', text: 'UNAVAILABLE'}, advice('UNAVAILABLE', {errcode: 5})]);
  else assert.equal((status.structuredContent as {data: {status: string}}).data.status, 'ready');
  await exclusive.release();
  // ... and serves the next search once it is released, without the rolled-back rows.
  assert.deepEqual(await search(live, 'beacon'), [committed]);
  diagnosticsOnly(live.stderr());
  await stop(live);
});

test('an MCP-only session leaves the database bytes and directory unchanged', {timeout: 30_000}, async t => {
  const {dir, scope, write, mcp} = fixture(t);
  const one = scope('one');

  // A store written by the CLI, with an active and a withdrawn record.
  const database = join(dir, 'store.sqlite');
  await write('observe', one, database, observation('kept', 'quiet ledger entry'));
  const gone = (await write('observe', one, database, observation('gone', 'quiet withdrawn entry'))).record_id;
  await write('revoke', one, database, {
    record_id: gone, expected_version: 1, reason: 'fixture withdrawal', idempotency_key: 'withdraw',
  });

  // A synthetic store holding only the records table, which the read-only server
  // accepts; a server that opened it for writing would add the missing schema.
  const minimal = join(dir, 'minimal.sqlite');
  const seed = new DatabaseSync(minimal);
  try {
    seed.exec(`CREATE TABLE records (
      namespace TEXT NOT NULL, id TEXT NOT NULL, version INTEGER NOT NULL,
      source_ref TEXT NOT NULL, observed_at TEXT NOT NULL, recorded_at TEXT NOT NULL,
      text TEXT, withdrawn_at TEXT, PRIMARY KEY(namespace, id)) STRICT`);
    seed.prepare(`INSERT INTO records VALUES('one','fixed-1',1,'fixture:minimal',
      '2026-11-28T12:00:00.000Z','2026-11-28T12:00:00.000Z','quiet minimal entry',NULL)`).run();
  } finally {
    seed.close();
  }

  for (const path of [database, minimal]) {
    const before = snapshot(dir, path);
    const live = await mcp(one, path);
    const status = await call(live, 'cortex_status', {});
    assert.notEqual(status.isError, true);
    for (const query of ['quiet', 'entry', 'absent']) await search(live, query);
    assert.deepEqual(readdirSync(dir).sort(), before.files, 'MCP created files next to the database');
    await stop(live);
    assert.deepEqual(snapshot(dir, path), before, `MCP session changed ${path}`);
  }
});
