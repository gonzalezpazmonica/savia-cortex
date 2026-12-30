import { HANG_MS } from './support/hang.ts';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { Store } from '../src/store.ts';

// Startup faults of the read-only MCP server (threat model T8, C4, C11). A failed start
// must exit on its own, keep stdout free of MCP frames and report only a typed code.
const ROOT = fileURLToPath(new URL('..', import.meta.url));
const MARKER = 'SYNTHETIC-STARTUP-MARKER-41d9';
const USAGE = 'Usage: node --experimental-strip-types src/mcp.ts <scope.json> <database> [--proposals <proposal-store> [--form] [--tidy] [--criteria] [--names]]\n';
const DEADLINE_MS = 10_000;

type Run = {status: number | null, signal: NodeJS.Signals | null, stdout: string, stderr: string};

// By default stdin stays open: a server that wrongly starts keeps running and the deadline
// catches it. With `initialize`, the helper sends one MCP initialize request and closes stdin
// once the first stdout line arrives; the same deadline still kills a server that never exits.
const INITIALIZE = JSON.stringify({jsonrpc: '2.0', id: 1, method: 'initialize', params: {
  protocolVersion: '2025-06-18', capabilities: {}, clientInfo: {name: 'startup-faults-test', version: '0'},
}}) + '\n';

function mcp(args: string[], options: {initialize?: boolean} = {}): Promise<Run> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [
      '--disable-warning=ExperimentalWarning', '--experimental-strip-types', 'src/mcp.ts', ...args,
    ], {cwd: ROOT, stdio: ['pipe', 'pipe', 'pipe']});
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8').on('data', chunk => {
      stdout += chunk;
      if (options.initialize && stdout.includes('\n')) child.stdin.end();
    });
    child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error(`mcp.ts still alive after ${HANG_MS} ms: ${JSON.stringify({stdout, stderr})}`));
    }, HANG_MS);
    child.on('error', error => { clearTimeout(timer); reject(error); });
    child.on('close', (status, signal) => {
      clearTimeout(timer);
      resolve({status, signal, stdout, stderr});
    });
    if (options.initialize) child.stdin.write(INITIALIZE);
  });
}

function workspace(t: {after: (fn: () => void) => void}) {
  const dir = mkdtempSync(join(tmpdir(), 'cortex-mcp-startup-'));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  return dir;
}

function validDatabase(dir: string) {
  const database = join(dir, 'valid.sqlite');
  new Store(database).close();
  return database;
}

function assertTypedFailure(run: Run, code: string, label: string, detail?: RegExp) {
  assert.equal(run.signal, null, label);
  assert.notEqual(run.status, 0, label);
  assert.notEqual(run.status, null, label);
  assert.equal(run.stdout, '', label);
  if (detail) {
    const {error, detail: said, ...rest} = JSON.parse(run.stderr);
    assert.deepEqual([error, rest, run.stderr.split('\n').length], [code, {}, 2], label);
    assert.match(said, detail, label);
  } else assert.equal(run.stderr, JSON.stringify({error: code}) + '\n', label);
  assert.ok(!run.stderr.includes(MARKER), label);
  assert.ok(!/\bat \S|Error:/.test(run.stderr), label);
}

test('wrong argv shapes exit 2 with usage on stderr and never open the database', {timeout: HANG_MS}, async t => {
  const dir = workspace(t);
  const scope = join(dir, 'scope.json');
  writeFileSync(scope, JSON.stringify({principal: 'fixture', namespace: 'one'}));
  const database = join(dir, 'never.sqlite');
  for (const args of [
    [],
    [scope],
    [scope, database, 'extra'],
    ['', database],
    [scope, ''],
  ]) {
    const run = await mcp(args);
    const label = JSON.stringify(args);
    assert.equal(run.signal, null, label);
    assert.equal(run.status, 2, label);
    assert.equal(run.stdout, '', label);
    assert.equal(run.stderr, USAGE, label);
  }
  assert.deepEqual(readdirSync(dir), ['scope.json']);
});

test('broken scope files fail with one typed line and no scope content', {timeout: HANG_MS}, async t => {
  const dir = workspace(t);
  const database = validDatabase(dir);
  const scope = (name: string, content: string) => {
    const path = join(dir, name);
    writeFileSync(path, content);
    return path;
  };
  const directory = join(dir, 'scope-dir.json');
  mkdirSync(directory);
  const cases: Array<[string, string]> = [
    [join(dir, 'missing.json'), 'UNAVAILABLE'],
    [directory, 'UNAVAILABLE'],
    [scope('syntax.json', `{"principal": "${MARKER}", "namespace": ${MARKER}`), 'INVALID_INPUT'],
    [scope('array.json', JSON.stringify([MARKER])), 'INVALID_INPUT'],
    [scope('string.json', JSON.stringify(MARKER)), 'INVALID_INPUT'],
    [scope('null.json', 'null'), 'INVALID_INPUT'],
    [scope('no-namespace.json', JSON.stringify({principal: MARKER})), 'INVALID_INPUT'],
    [scope('long-principal.json',
      JSON.stringify({principal: MARKER + 'p'.repeat(129 - MARKER.length), namespace: 'one'})), 'INVALID_INPUT'],
    [scope('blank-namespace.json', JSON.stringify({principal: MARKER, namespace: ' \t '})), 'INVALID_INPUT'],
  ];
  for (const [path, code] of cases) {
    assertTypedFailure(await mcp([path, database]), code, path);
  }
  // Boundary control: a 128-byte principal is accepted, so the 129-byte case fails on length.
  const boundary = scope('boundary.json', JSON.stringify({principal: 'p'.repeat(128), namespace: 'one'}));
  // It answers initialize and exits 0 on EOF; what it logs while shutting down is not pinned
  // here (that belongs to the disconnect work), only that no typed error line appears.
  const run = await mcp([boundary, database], {initialize: true});
  assert.equal(run.signal, null, run.stderr);
  assert.equal(run.status, 0, run.stderr);
  const [first, ...rest] = run.stdout.split('\n');
  assert.deepEqual(rest, [''], run.stdout);
  const response = JSON.parse(first);
  assert.equal(response.id, 1, first);
  assert.equal(response.error, undefined, first);
  assert.equal(response.result.serverInfo.name, 'savia-cortex', first);
  for (const line of run.stderr.split('\n').filter(Boolean)) {
    assert.ok(!('error' in JSON.parse(line)), run.stderr);
  }
});

test('unusable database files fail UNAVAILABLE without changing bytes or adding side files', {timeout: HANG_MS}, async t => {
  const dir = workspace(t);
  const scope = join(dir, 'scope.json');
  writeFileSync(scope, JSON.stringify({principal: 'fixture', namespace: 'one'}));

  const notSqlite = join(dir, 'not-sqlite.db');
  writeFileSync(notSqlite, Buffer.concat([Buffer.from(MARKER), Buffer.alloc(4096, 0xa5)]));
  const empty = join(dir, 'empty.db');
  writeFileSync(empty, '');
  const noRecords = join(dir, 'no-records.db');
  const db = new DatabaseSync(noRecords);
  db.exec(`CREATE TABLE other (value TEXT); INSERT INTO other VALUES ('${MARKER}')`);
  db.close();

  for (const database of [notSqlite, empty, noRecords]) {
    const before = readFileSync(database);
    const entries = readdirSync(dir).sort();
    assertTypedFailure(await mcp([scope, database]), 'UNAVAILABLE', database, database === notSqlite ? /^DATABASE_DAMAGED: / : undefined);
    assert.deepEqual(readFileSync(database), before, database);
    assert.deepEqual(readdirSync(dir).sort(), entries, database);
  }
});

test('a read-only Store closes its handle when the records table is missing', t => {
  const dir = workspace(t);
  const noRecords = join(dir, 'no-records.db');
  const db = new DatabaseSync(noRecords);
  db.exec(`CREATE TABLE other (value TEXT); INSERT INTO other VALUES ('${MARKER}')`);
  db.close();
  // The runtime probe opens its own in-memory handle; stub it so only the store handle is counted.
  const close = t.mock.method(DatabaseSync.prototype, 'close');
  assert.throws(() => new Store(noRecords, true, () => undefined), /no such table: records/);
  assert.equal(close.mock.callCount(), 1);
});
