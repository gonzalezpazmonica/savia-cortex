import assert from 'node:assert/strict';
import { type ChildProcess, spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { CortexError, Store } from '../src/store.ts';

// A restore holds the write lock for as long as its commits take, and a commit is bound
// by fsync. On a slow or shared disk that outlasted busy_timeout, a racing observe came
// back as a bare {"error":"UNAVAILABLE"} (CI run 48041144262). The lock is held here by
// another process on purpose, so the contention is the same on every machine.
const cli = new URL('../src/cli.ts', import.meta.url).pathname;
const scope = {principal: 'fixture', namespace: 'one'};

function setup(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'cortex-busy-'));
  const children: ChildProcess[] = [];
  t.after(() => {
    for (const child of children) child.kill('SIGKILL');
    rmSync(dir, {recursive: true, force: true});
  });
  const database = join(dir, 'store');
  new Store(database).close();
  writeFileSync(join(dir, 'scope.json'), JSON.stringify(scope));

  // Another process takes the write lock on `database` and keeps it for `ms`.
  async function hold(statement: 'BEGIN IMMEDIATE' | 'BEGIN EXCLUSIVE', ms: number) {
    const child = spawn(process.execPath, ['-e', `
      const {DatabaseSync} = require('node:sqlite');
      const db = new DatabaseSync(process.argv[1]);
      db.exec(process.argv[2]);
      process.stdout.write('held\\n');
      setTimeout(() => { db.exec('COMMIT'); db.close(); }, Number(process.argv[3]));
    `, database, statement, String(ms)], {stdio: ['ignore', 'pipe', 'inherit']});
    children.push(child);
    await new Promise(resolve => child.stdout!.once('data', resolve));
    // Resolves once the lock is held; `released` resolves once it is given back.
    return {released: new Promise<void>(resolve => child.once('close', () => resolve()))};
  }
  return {dir, database, hold, scope: join(dir, 'scope.json')};
}

function caught(open: () => Store): unknown {
  try {
    open().close();
  } catch (error) {
    return error;
  }
  assert.fail('expected the store to fail');
}

test('observe waits for a writer that holds the lock longer than the old 3 s limit', {timeout: 30_000}, async t => {
  const h = setup(t);
  const {released} = await h.hold('BEGIN IMMEDIATE', 4000);
  const started = Date.now();
  const run = spawn(process.execPath, [
    '--disable-warning=ExperimentalWarning', '--experimental-strip-types', cli, 'observe', h.scope, h.database,
  ], {stdio: ['pipe', 'pipe', 'pipe'], env: {...process.env, CORTEX_DIAGNOSE: '1'}});
  t.after(() => run.kill('SIGKILL'));
  let stdout = '', stderr = '';
  run.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk; });
  run.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
  run.stdin.end(JSON.stringify({source_ref: 'fixture:1', observed_at: '2026-11-28T12:00:00Z',
    text: 'synthetic note', idempotency_key: 'k1'}));
  const status = await new Promise(resolve => run.once('close', resolve));
  await released;
  assert.equal(status, 0, stderr);
  assert.equal(JSON.parse(stdout).version, 1);
  assert.ok(Date.now() - started >= 3500, 'it must have waited for the writer, not skipped it');
});

test('the wait is bounded: a lock held past the limit fails explicitly, with its cause', {timeout: 30_000}, async t => {
  const h = setup(t);
  const {released} = await h.hold('BEGIN IMMEDIATE', 1500);
  const started = Date.now();
  const error = caught(() => {
    const store = new Store(h.database, false, undefined, 300);
    try {
      store.execute(scope, 'observe', {source_ref: 'fixture:1', observed_at: '2026-11-28T12:00:00Z',
        text: 'synthetic note', idempotency_key: 'k1'});
      return store;
    } catch (cause) {
      store.close();
      throw cause;
    }
  });
  const waited = Date.now() - started;
  // The CLI maps this raw SQLite error to UNAVAILABLE and, with CORTEX_DIAGNOSE=1, names it.
  assert.equal((error as {errcode?: number}).errcode, 5, 'SQLITE_BUSY is the named cause');
  assert.ok(waited >= 250 && waited < 1400, `waited ${waited} ms: bounded by the limit, not by the writer`);
  await released;
});

test('a lock that outlasts the wait on the very first read keeps its cause (not read as a missing FTS5)', {timeout: 30_000}, async t => {
  const h = setup(t);
  const {released} = await h.hold('BEGIN EXCLUSIVE', 1500);
  const error = caught(() => new Store(h.database, false, undefined, 200));
  assert.ok(error instanceof CortexError);
  assert.equal(error.code, 'UNAVAILABLE');
  assert.equal(error.detail, undefined);
  assert.equal((error.cause as {errcode?: number} | undefined)?.errcode, 5);
  await released;
});
