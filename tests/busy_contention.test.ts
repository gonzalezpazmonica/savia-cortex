import assert from 'node:assert/strict';
import { type ChildProcess, spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test, { type TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { CortexError, Store } from '../src/store.ts';

// A restore holds the write lock for as long as its commits take, and a commit is bound
// by fsync. On a slow or shared disk that outlasted busy_timeout, a racing observe came
// back as a bare {"error":"UNAVAILABLE"} (CI run 48041144262). The lock is held here by
// another process on purpose, until the test releases it: a hold of fixed length lost the race
// against the boot of the other process on a loaded machine.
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

  // Another process takes the write lock on `database` and keeps it until `release()`.
  async function hold(statement: 'BEGIN IMMEDIATE' | 'BEGIN EXCLUSIVE') {
    const child = spawn(process.execPath, ['-e', `
      const {DatabaseSync} = require('node:sqlite');
      const db = new DatabaseSync(process.argv[1]);
      db.exec(process.argv[2]);
      process.stdout.write('held\\n');
      process.stdin.resume().on('end', () => { db.exec('COMMIT'); db.close(); });
    `, database, statement], {stdio: ['pipe', 'pipe', 'inherit']});
    children.push(child);
    await new Promise(resolve => child.stdout!.once('data', resolve));
    const closed = new Promise<void>(resolve => child.once('close', () => resolve()));
    // Resolves once the lock is held; `release` resolves once it is given back.
    return {release: () => { child.stdin!.end(); return closed; }};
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

// Preloaded into a CLI process: leaves a mark when it asks for the write lock, so the hold is
// counted from that moment and not from before the process has booted.
const markWriteAttempt = 'data:text/javascript,' + encodeURIComponent(`
  import {writeFileSync} from 'node:fs';
  import {DatabaseSync} from 'node:sqlite';
  const exec = DatabaseSync.prototype.exec;
  DatabaseSync.prototype.exec = function (sql) {
    if (sql === 'BEGIN IMMEDIATE') writeFileSync(process.env.WRITE_ATTEMPT_MARK, '');
    return exec.call(this, sql);
  };`);

// Proof that the writer still has the lock: a connection that does not wait cannot take it.
function assertStillHeld(database: string) {
  const probe = new DatabaseSync(database);
  try {
    assert.throws(() => probe.exec('BEGIN IMMEDIATE'), {errcode: 5}, 'the writer still holds the lock');
  } finally {
    probe.close();
  }
}

// The busy limits of this process, without a clock: every PRAGMA sent through `exec`, and the value
// in force on each connection when it is closed, however it was set.
function busyLimits(t: TestContext) {
  const {close} = DatabaseSync.prototype;
  const exec = t.mock.method(DatabaseSync.prototype, 'exec');
  const inForce: unknown[] = [];
  const closing = t.mock.method(DatabaseSync.prototype, 'close', function (this: DatabaseSync) {
    // The FTS5 probe closes an in-memory connection of its own: only the store file counts.
    if (this.location() !== null) inForce.push(this.prepare('PRAGMA busy_timeout').get()?.timeout);
    close.call(this);
  });
  const sql = () => exec.mock.calls.map(call => String(call.arguments[0]));
  return {
    sql,
    pragmas: () => sql().filter(statement => /busy_timeout/i.test(statement)),
    inForce,
    restore: () => { exec.mock.restore(); closing.mock.restore(); },
  };
}

test('observe waits for a writer that holds the lock longer than the old 3 s limit', {timeout: 30_000}, async t => {
  const h = setup(t);
  const writer = await h.hold('BEGIN IMMEDIATE');
  const started = Date.now();
  const mark = join(h.dir, 'write-attempt');
  const run = spawn(process.execPath, [
    '--disable-warning=ExperimentalWarning', '--experimental-strip-types', '--import', markWriteAttempt,
    cli, 'observe', h.scope, h.database,
  ], {stdio: ['pipe', 'pipe', 'pipe'], env: {...process.env, CORTEX_DIAGNOSE: '1', WRITE_ATTEMPT_MARK: mark}});
  t.after(() => run.kill('SIGKILL'));
  let stdout = '', stderr = '';
  run.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk; });
  run.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
  run.stdin.end(JSON.stringify({source_ref: 'fixture:1', observed_at: '2026-11-28T12:00:00Z',
    text: 'synthetic note', idempotency_key: 'k1'}));
  const closed = new Promise(resolve => run.once('close', resolve));
  while (!existsSync(mark)) {
    assert.equal(run.exitCode, null, `observe ended without asking for the lock: ${stderr}`);
    await delay(20);
  }
  // Longer than the old 3 s limit, counted while observe is already asking.
  await delay(4000);
  assert.equal(run.exitCode, null, `observe gave up before the writer did: ${stderr}`);
  await writer.release();
  const status = await closed;
  assert.equal(status, 0, stderr);
  assert.equal(JSON.parse(stdout).version, 1);
  assert.ok(Date.now() - started >= 3500, 'it must have waited for the writer, not skipped it');
});

test('the wait is bounded: a lock held past the limit fails explicitly, with its cause', {timeout: 30_000}, async t => {
  const h = setup(t);
  const writer = await h.hold('BEGIN IMMEDIATE');
  const limits = busyLimits(t);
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
  assert.ok(waited >= 250, `waited ${waited} ms: it did not wait for the limit`);
  // Bounded by the limit, not by the writer, without timing it: the writer has not let go, SQLite
  // was given this limit and no other, and the write lock was asked for once, with no retry around it.
  assert.deepEqual(limits.pragmas(), ['PRAGMA busy_timeout = 300']);
  assert.deepEqual(limits.inForce, [300]);
  assert.equal(limits.sql().filter(statement => statement === 'BEGIN IMMEDIATE').length, 1);
  limits.restore();
  assertStillHeld(h.database);
  await writer.release();
});

test('a lock that outlasts the wait on the very first read keeps its cause (not read as a missing FTS5)', {timeout: 30_000}, async t => {
  const h = setup(t);
  const writer = await h.hold('BEGIN EXCLUSIVE');
  const limits = busyLimits(t);
  const error = caught(() => new Store(h.database, false, undefined, 200));
  assert.ok(error instanceof CortexError);
  assert.equal(error.code, 'UNAVAILABLE');
  assert.equal(error.detail, undefined);
  assert.equal((error.cause as {errcode?: number} | undefined)?.errcode, 5);
  assert.deepEqual(limits.pragmas(), ['PRAGMA busy_timeout = 200']);
  assert.deepEqual(limits.inForce, [200]);
  limits.restore();
  await writer.release();
});
