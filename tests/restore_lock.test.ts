import { HANG_MS } from './support/hang.ts';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {syncBuiltinESMExports} from 'node:module';
import { type ChildProcess, spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, unlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import * as lockModule from '../src/restore_lock.ts';
import { CortexError, Store } from '../src/store.ts';
import { startTarget } from './support/restore_gate.ts';

// Restore takes an exclusive lock of the store for as long as it runs (decision of
// 2026-12-08). Every other open waits for it up to a deadline and then fails with the typed
// RESTORE_IN_PROGRESS. The restore is paused on purpose while it holds the lock, until the test
// releases it: a pause of fixed length lost the race against the boot of the other process on a
// loaded machine.
const root = new URL('..', import.meta.url).pathname;
const cli = join(root, 'src/cli.ts');
const storeModule = join(root, 'src/store.ts');
const scope = {principal: 'fixture', namespace: 'one'};
const lockOf = (database: string) => database + '.restore-lock';

function bundle() {
  const store = new Store(':memory:');
  try {
    for (let i = 0; i < 3; i++) {
      store.execute(scope, 'observe', {source_ref: `fixture:${i}`, observed_at: '2026-11-28T12:00:00Z',
        text: `lock note ${i}`, idempotency_key: `seed-${i}`});
    }
    return JSON.parse(JSON.stringify(store.execute(scope, 'export', {})));
  } finally {
    store.close();
  }
}

function setup(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'cortex-restore-lock-'));
  const children: ChildProcess[] = [];
  t.after(() => {
    for (const child of children) child.kill('SIGKILL');
    rmSync(dir, {recursive: true, force: true});
  });
  const database = startTarget(join(dir, 'store'));
  const scopeFile = join(dir, 'scope.json');
  writeFileSync(scopeFile, JSON.stringify(scope));
  const bundleFile = join(dir, 'bundle.json');
  writeFileSync(bundleFile, JSON.stringify(bundle()));

  // A restore in another process that stops while it holds the lock until `release()` is called.
  // `locked` resolves when it is paused inside the lock; `closed` resolves with its exit code.
  function pausedRestore(fail = false) {
    const releaseFile = join(dir, 'release-restore');
    const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning',
      '--experimental-strip-types', '--input-type=module', '-e', `
      const {Store} = await import(${JSON.stringify(storeModule)});
      const {existsSync, readFileSync} = await import('node:fs');
      const {atEndOfRestore} = await import(${JSON.stringify(new URL('./support/restore_pause.ts', import.meta.url).href)});
      const [database, bundleFile, releaseFile, fail] = process.argv.slice(1);
      const store = new Store(database, false, undefined, undefined, {exclusive: true});
      atEndOfRestore(() => {
          process.stdout.write('locked\\n');
          // The bound only ends an orphan left by a test run that died.
          for (let i = 0; !existsSync(releaseFile); i++) {
            if (i * 10 > ${HANG_MS}) process.exit(3);
            Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
          }
          if (fail === '1') throw new Error('restore failed half way');
      });
      try {
        store.execute(${JSON.stringify(scope)}, 'restore', JSON.parse(readFileSync(bundleFile, 'utf8')));
      } finally {
        store.close();
      }
    `, database, bundleFile, releaseFile, fail ? '1' : '0'], {stdio: ['ignore', 'pipe', 'pipe']});
    children.push(child);
    const locked = new Promise<void>(resolve => child.stdout!.once('data', () => resolve()));
    const closed = new Promise<number | null>(resolve => child.once('close', code => resolve(code)));
    return {locked, closed, release: () => writeFileSync(releaseFile, '')};
  }
  return {dir, database, scopeFile, bundleFile, pausedRestore};
}

function cliRun(h: ReturnType<typeof setup>, command: string, input: unknown, env: Record<string, string> = {}) {
  return spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', '--experimental-strip-types',
    cli, command, h.scopeFile, h.database], {input: JSON.stringify(input), encoding: 'utf8',
    env: {...process.env, ...env}});
}

// Preloaded into a CLI process: leaves a mark the first time it reads an existing restore lock,
// so the test knows the process has reached the lock without guessing how long its boot takes.
const markLockSeen = 'data:text/javascript,' + encodeURIComponent(`
  import fs from 'node:fs';
  import {syncBuiltinESMExports} from 'node:module';
  const read = fs.readFileSync;
  fs.readFileSync = (path, ...rest) => {
    const content = read(path, ...rest);
    if (String(path).endsWith('.restore-lock')) fs.writeFileSync(process.env.LOCK_SEEN_MARK, '');
    return content;
  };
  syncBuiltinESMExports();`);

const observation = {source_ref: 'fixture:racer', observed_at: '2026-11-28T13:00:00Z',
  text: 'observation during a restore', idempotency_key: 'racer'};

test('while a restore holds the lock, an open past its deadline fails with RESTORE_IN_PROGRESS', {timeout: HANG_MS}, async t => {
  const h = setup(t);
  const restore = h.pausedRestore();
  await restore.locked;
  assert.ok(existsSync(lockOf(h.database)), 'the restore lock file exists while it runs');
  const started = Date.now();
  let error: unknown;
  try {
    new Store(h.database, false, undefined, undefined, {restoreWaitMs: 200}).close();
  } catch (caught) {
    error = caught;
  }
  assert.ok(error instanceof CortexError, String(error));
  assert.equal(error.code, 'RESTORE_IN_PROGRESS');
  assert.match(error.detail ?? '', /restore is in progress/);
  assert.ok(Date.now() - started >= 150, 'it waited for the deadline before failing');
  assert.ok(existsSync(lockOf(h.database)), 'the restore still held the lock when the open gave up');
  restore.release();
  assert.equal(await restore.closed, 0);
});

test('observe waits for a restore that ends inside the deadline and then succeeds', {timeout: HANG_MS}, async t => {
  const h = setup(t);
  const restore = h.pausedRestore();
  await restore.locked;
  const started = Date.now();
  const mark = join(h.dir, 'lock-seen');
  const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', '--experimental-strip-types',
    '--import', markLockSeen, cli, 'observe', h.scopeFile, h.database], {stdio: ['pipe', 'pipe', 'pipe'],
    env: {...process.env, CORTEX_RESTORE_WAIT_MS: String(HANG_MS), CORTEX_DIAGNOSE: '1', LOCK_SEEN_MARK: mark}});
  t.after(() => child.kill('SIGKILL'));
  const run = {status: null as number | null, stdout: '', stderr: ''};
  child.stdout.setEncoding('utf8').on('data', chunk => { run.stdout += chunk; });
  child.stderr.setEncoding('utf8').on('data', chunk => { run.stderr += chunk; });
  const observed = new Promise<void>(resolve => child.once('close', status => { run.status = status; resolve(); }));
  child.stdin.end(JSON.stringify(observation));
  while (!existsSync(mark)) {
    assert.equal(child.exitCode, null, `observe ended without meeting the lock: ${run.stderr}`);
    await delay(20);
  }
  await delay(500);
  assert.equal(child.exitCode, null, `observe did not wait for the restore: ${run.stderr}`);
  restore.release();
  await observed;
  assert.equal(run.status, 0, run.stderr);
  assert.equal(run.stderr, '');
  assert.ok(Date.now() - started >= 500, 'observe waited for the lock');
  assert.equal(JSON.parse(run.stdout).version, 1);
  assert.equal(await restore.closed, 0);
  const store = new Store(h.database, true);
  try {
    const hits = store.execute(scope, 'export', {}) as {records: unknown[]};
    assert.equal(hits.records.length, 4, 'the whole bundle plus the observation, nothing partial');
  } finally {
    store.close();
  }
});

test('observe gets the typed error when the restore outlasts its deadline', {timeout: HANG_MS}, async t => {
  const h = setup(t);
  const restore = h.pausedRestore();
  await restore.locked;
  const run = cliRun(h, 'observe', observation, {CORTEX_RESTORE_WAIT_MS: '200'});
  assert.ok(existsSync(lockOf(h.database)), 'the restore still held the lock when observe gave up');
  assert.equal(run.status, 1);
  assert.equal(run.stdout, '');
  const printed = JSON.parse(run.stderr);
  assert.equal(printed.error, 'RESTORE_IN_PROGRESS');
  assert.match(printed.detail, /restore is in progress/);
  restore.release();
  assert.equal(await restore.closed, 0);
});

test('a restore that fails half way releases the lock', {timeout: HANG_MS}, async t => {
  const h = setup(t);
  const restore = h.pausedRestore(true);
  await restore.locked;
  restore.release();
  assert.notEqual(await restore.closed, 0, 'the restore failed');
  assert.equal(existsSync(lockOf(h.database)), false, 'the lock file is gone');
  const run = cliRun(h, 'observe', observation, {CORTEX_RESTORE_WAIT_MS: '200'});
  assert.equal(run.status, 0, run.stderr);
  // The failed restore rolled back: only the observation is stored.
  const store = new Store(h.database, true);
  try {
    assert.equal((store.execute(scope, 'export', {}) as {records: unknown[]}).records.length, 1);
  } finally {
    store.close();
  }
});

test('a restore refused with TARGET_NOT_EMPTY, and one with an invalid bundle, release the lock', {timeout: HANG_MS}, t => {
  const h = setup(t);
  assert.equal(cliRun(h, 'observe', observation).status, 0);
  const refused = cliRun(h, 'restore', bundle());
  assert.deepEqual(JSON.parse(refused.stderr), {error: 'TARGET_NOT_EMPTY'});
  assert.equal(existsSync(lockOf(h.database)), false);
  const invalid = cliRun(h, 'restore', {schema_version: 1});
  assert.deepEqual(JSON.parse(invalid.stderr), {error: 'INVALID_BUNDLE'});
  assert.equal(existsSync(lockOf(h.database)), false);
  // An exclusive store that is never closed by its caller still frees the lock when the
  // restore itself throws: execute() owns the lock it takes.
  const store = new Store(h.database, false, undefined, undefined, {exclusive: true});
  assert.throws(() => store.execute(scope, 'restore', {schema_version: 1}), {code: 'INVALID_BUNDLE'});
  store.close();
  assert.equal(existsSync(lockOf(h.database)), false);
});

test('a lock left by a killed restore does not block the store', {timeout: HANG_MS}, t => {
  const h = setup(t);
  new Store(h.database).close();
  const dead = spawnSync(process.execPath, ['-e', 'process.stdout.write(String(process.pid))'], {encoding: 'utf8'});
  writeFileSync(lockOf(h.database), `${dead.stdout}\n`);
  const run = cliRun(h, 'observe', observation, {CORTEX_RESTORE_WAIT_MS: String(HANG_MS)});
  assert.equal(run.status, 0, run.stderr);
  assert.equal(existsSync(lockOf(h.database)), false);
});

test('CORTEX_RESTORE_WAIT_MS must be a positive integer', {timeout: HANG_MS}, t => {
  const h = setup(t);
  for (const bad of ['0', '-5', 'abc', '1.5', '']) {
    const run = cliRun(h, 'observe', observation, {CORTEX_RESTORE_WAIT_MS: bad});
    assert.deepEqual(JSON.parse(run.stderr), {error: 'INVALID_INPUT'}, `value ${JSON.stringify(bad)}`);
  }
});

// `clearIfStale` with `before` run before the orphan is renamed away and `after` once it has been, watched from here.
function clearing(lock: string, before?: () => void, after?: () => void): boolean {
  const rename = fs.renameSync;
  fs.renameSync = ((from: fs.PathLike, to: fs.PathLike) => {
    const retiring = String(from) === lock && String(to).startsWith(`${lock}.stale-`);
    if (retiring) before?.();
    rename(from, to);
    if (retiring) after?.();
  }) as typeof fs.renameSync;
  syncBuiltinESMExports();
  try { return lockModule.clearIfStale(lock); } finally {
    fs.renameSync = rename;
    syncBuiltinESMExports();
  }
}

function deadPid(): string {
  return spawnSync(process.execPath, ['-e', 'process.stdout.write(String(process.pid))'], {encoding: 'utf8'}).stdout;
}

test('retiring an orphan lock never removes a live lock that replaced it in between (review r1 P2-2)', {timeout: HANG_MS}, t => {
  const h = setup(t);
  const lock = lockOf(h.database);
  writeFileSync(lock, `${deadPid()}\n`);
  // Another waiter retires the orphan and takes the lock between our read and our rename.
  const cleared = clearing(lock, () => {
    unlinkSync(lock);
    writeFileSync(lock, `${process.pid}\n`);
  });
  assert.equal(cleared, false, 'a live lock is present, so the lock is not gone');
  assert.equal(readFileSync(lock, 'utf8').trim(), String(process.pid), 'the live lock is still in place');
  assert.deepEqual(readdirSync(h.dir).filter(name => name.includes('.stale-')), [], 'no grave is left behind');
});

test('an empty orphan replaced by a fresh empty lock is not retired: identity, not content (audit P2, PR #66)', {timeout: HANG_MS}, t => {
  const h = setup(t);
  const lock = lockOf(h.database);
  writeFileSync(lock, '');
  const old = new Date(Date.now() - 3_600_000);
  utimesSync(lock, old, old);
  // Between our read and our rename the orphan is retired and a live restore creates its own
  // lock, still empty (it has not written its pid yet). Same path, same content, other file.
  // The orphan is kept under another name so the new file cannot reuse its inode number.
  const cleared = clearing(lock, () => {
    renameSync(lock, `${lock}.kept`);
    writeFileSync(lock, '');
  });
  assert.equal(cleared, false, 'a live lock is present, so the lock is not gone');
  assert.equal(existsSync(lock), true, 'the live empty lock is still in place');
  assert.equal(readFileSync(lock, 'utf8'), '');
  assert.deepEqual(readdirSync(h.dir).filter(name => name.includes('.stale-')), [], 'no grave is left behind');
});

test('retiring an old empty orphan never removes a fresh empty lock that replaced it (audit P2)', {timeout: HANG_MS}, t => {
  const h = setup(t);
  const lock = lockOf(h.database);
  writeFileSync(lock, '');
  const old = new Date(Date.now() - 3_600_000);
  utimesSync(lock, old, old);
  // A new owner creates its lock (still empty, same content) between our read and our rename.
  const cleared = clearing(lock, () => {
    unlinkSync(lock);
    writeFileSync(lock, '');
  });
  assert.equal(cleared, false, 'a live lock is present, so the lock is not gone');
  assert.equal(existsSync(lock), true, 'the fresh lock is still in place');
  assert.deepEqual(readdirSync(h.dir).filter(name => name.includes('.stale-')), [], 'no grave is left behind');
});

test('an empty lock older than the grace period is retired instead of blocking the store (review r1 P2-3)', {timeout: HANG_MS}, t => {
  const h = setup(t);
  new Store(h.database).close();
  const lock = lockOf(h.database);
  // A restore killed between creating the lock and writing its pid.
  writeFileSync(lock, '');
  const old = new Date(Date.now() - 3_600_000);
  utimesSync(lock, old, old);
  const run = cliRun(h, 'observe', observation, {CORTEX_RESTORE_WAIT_MS: String(HANG_MS)});
  assert.equal(run.status, 0, run.stderr);
  assert.equal(existsSync(lock), false);
});

test('a fresh empty lock is still an owner between create and write, and is waited for', {timeout: HANG_MS}, t => {
  const h = setup(t);
  new Store(h.database).close();
  writeFileSync(lockOf(h.database), '');
  assert.throws(() => new Store(h.database, false, undefined, undefined, {restoreWaitMs: 200}),
    {code: 'RESTORE_IN_PROGRESS'});
  assert.equal(existsSync(lockOf(h.database)), true);
});

test('retiring an old empty lock never removes a fresh empty lock that replaced it (review r2 P2)', {timeout: HANG_MS}, t => {
  const h = setup(t);
  const lock = lockOf(h.database);
  writeFileSync(lock, '');
  const old = new Date(Date.now() - 3_600_000);
  utimesSync(lock, old, old);
  // Another waiter retires the old file and a new restore creates an identical (empty) one.
  const cleared = clearing(lock, () => {
    const fresh = lock + '.fresh';
    writeFileSync(fresh, '');
    renameSync(fresh, lock);
  });
  assert.equal(cleared, false, 'a new lock is present, so the lock is not gone');
  assert.ok(existsSync(lock), 'the new lock was not deleted');
  assert.deepEqual(readdirSync(h.dir).filter(name => name.includes('.stale-')), [], 'no grave is left behind');
});

test('retiring an orphan lock reports the lock present when a live one appears right after (review r2 P2)', {timeout: HANG_MS}, t => {
  const h = setup(t);
  const lock = lockOf(h.database);
  writeFileSync(lock, `${deadPid()}\n`);
  const cleared = clearing(lock, undefined, () => writeFileSync(lock, `${process.pid}\n`));
  assert.equal(cleared, false, 'true would let waitForRestore proceed under a live lock');
  assert.equal(readFileSync(lock, 'utf8').trim(), String(process.pid));
});

test('a lock taken right after the orphan is renamed away is not reported as gone (Codex fusion2, PR #78)', {timeout: HANG_MS}, t => {
  const h = setup(t);
  const lock = lockOf(h.database);
  writeFileSync(lock, `${deadPid()}\n`);
  const originalRename = fs.renameSync;
  // Barrier exactly after the rename: the path is free and another process takes it before
  // clearIfStale returns to its caller.
  fs.renameSync = ((from: fs.PathLike, to: fs.PathLike) => {
    originalRename(from, to);
    if (String(from) === lock && String(to).startsWith(`${lock}.stale-`)) writeFileSync(lock, `${process.pid}\n`, {flag: 'wx'});
  }) as typeof fs.renameSync;
  syncBuiltinESMExports();
  try {
    assert.equal(lockModule.clearIfStale(lock), false, 'a live lock sits at the path, so the lock is not gone');
    assert.equal(readFileSync(lock, 'utf8').trim(), String(process.pid), 'the live lock is untouched');
    assert.deepEqual(readdirSync(h.dir).filter(name => name.includes('.stale-')), [], 'no grave is left behind');
  } finally {
    fs.renameSync = originalRename;
    syncBuiltinESMExports();
  }
});

test('waitForRestore keeps waiting when a live lock appears right after the orphan is retired (Codex fusion2, PR #78)', {timeout: HANG_MS}, t => {
  const h = setup(t);
  const lock = lockOf(h.database);
  writeFileSync(lock, `${deadPid()}\n`);
  const originalRename = fs.renameSync;
  fs.renameSync = ((from: fs.PathLike, to: fs.PathLike) => {
    originalRename(from, to);
    if (String(from) === lock && String(to).startsWith(`${lock}.stale-`)) writeFileSync(lock, `${process.pid}\n`, {flag: 'wx'});
  }) as typeof fs.renameSync;
  syncBuiltinESMExports();
  try {
    assert.throws(() => lockModule.waitForRestore(h.database, 150), {code: 'RESTORE_IN_PROGRESS'});
    assert.equal(existsSync(lock), true);
  } finally {
    fs.renameSync = originalRename;
    syncBuiltinESMExports();
  }
});

// Retires an old empty orphan that is deleted and replaced by a fresh empty lock in between,
// with fstat reporting the orphan's dev and ino for the replacement whenever `collides` says
// so. `released` tells whether the descriptor used to judge the orphan was already closed.
function retireWithInodeCollision(t: TestContext, collides: (released: boolean) => boolean) {
  const h = setup(t);
  const lock = lockOf(h.database);
  writeFileSync(lock, '');
  const old = new Date(Date.now() - 3_600_000);
  utimesSync(lock, old, old);
  const originalFstat = fs.fstatSync;
  const originalClose = fs.closeSync;
  let judged: {fd: number; dev: number; ino: number} | undefined;
  let released = false;
  let replaced = false;
  fs.fstatSync = ((fd: number) => {
    const stats = originalFstat(fd);
    judged ??= {fd, dev: stats.dev, ino: stats.ino};
    if (replaced && (released || fd !== judged.fd) && collides(released)) {
      Object.assign(stats, {dev: judged.dev, ino: judged.ino});
    }
    return stats;
  }) as typeof fs.fstatSync;
  fs.closeSync = (fd: number) => {
    if (fd === judged?.fd) released = true;
    originalClose(fd);
  };
  syncBuiltinESMExports();
  try {
    const cleared = clearing(lock, () => {
      unlinkSync(lock);
      writeFileSync(lock, '');
      replaced = true;
    });
    assert.equal(cleared, false, 'a new lock is present, so the lock is not gone');
    assert.equal(existsSync(lock), true, 'the new empty lock is still in place');
    assert.equal(readFileSync(lock, 'utf8'), '');
    assert.deepEqual(readdirSync(h.dir).filter(name => name.includes('.stale-')), [], 'no grave is left behind');
  } finally {
    fs.fstatSync = originalFstat;
    fs.closeSync = originalClose;
    syncBuiltinESMExports();
  }
}

// A filesystem such as ext4 hands a freed inode number to the next file, but never while a
// descriptor still refers to the old one. tmpfs does not reuse numbers, so this is modelled.
test('a new lock that reuses the inode of the orphan is not retired (Codex fusion112, PR #78)', {timeout: HANG_MS}, t => {
  retireWithInodeCollision(t, released => released);
});

// Fail closed even where identity cannot be trusted at all: the judged orphan has no link left.
test('a new lock is not retired even if dev, ino and content all match the deleted orphan (PR #78)', {timeout: HANG_MS}, t => {
  retireWithInodeCollision(t, () => true);
});

// Outside the repository root a path resolved against the CWD points nowhere (review r1 P2-4).
test('the adversarial lock suite does not depend on the working directory', {timeout: HANG_MS}, t => {
  const h = setup(t);
  const env = {...process.env};
  delete env.NODE_TEST_CONTEXT; // otherwise the nested runner reports to this one and exits 0
  const run = spawnSync(process.execPath, ['--experimental-strip-types', '--test', '--test-reporter=tap',
    '--test-name-pattern=two synchronized restores', join(import.meta.dirname, 'restore_lock_adversarial.test.ts')],
    {cwd: h.dir, env, encoding: 'utf8'});
  assert.equal(run.status, 0, run.stdout + run.stderr);
  assert.match(run.stdout, /^# pass 1$/m, 'the two-process test ran');
});
