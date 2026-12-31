import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import { mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync, type PathLike } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { syncBuiltinESMExports } from 'node:module';
import test from 'node:test';
import { acquireRestoreLock, clearIfStale } from '../src/restore_lock.ts';

const moduleUrl = pathToFileURL(join(import.meta.dirname, '..', 'src', 'restore_lock.ts')).href;

function fixture() {
  const dir = mkdtempSync(join(tmpdir(), 'cortex-lock-adversarial-'));
  return { dir, database: join(dir, 'store.db'), cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

function child(source: string, args: string[] = []): ChildProcess {
  return spawn(process.execPath, ['--experimental-strip-types', '--input-type=module', '-e', source, ...args], {
    stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
  });
}

function message(proc: ChildProcess): Promise<any> {
  return new Promise((resolveMessage, reject) => {
    proc.once('message', resolveMessage);
    proc.once('error', reject);
    proc.once('exit', (code) => reject(new Error(`child exited before message (${code})`)));
  });
}

function send(proc: ChildProcess, value: unknown) {
  proc.send!(value);
}

function deadPid(): string {
  return spawnSync(process.execPath, ['-e', 'process.stdout.write(String(process.pid))'], { encoding: 'utf8' }).stdout;
}

test('two synchronized restores: one acquires and the other gets RESTORE_IN_PROGRESS', async () => {
  const f = fixture();
  const source = `
    const { acquireRestoreLock } = await import(${JSON.stringify(moduleUrl)});
    process.send({ type: 'ready' });
    process.on('message', (m) => {
      if (m !== 'go') return;
      try {
        const lock = acquireRestoreLock(process.argv.at(-1), 250);
        process.send({ type: 'acquired', pid: process.pid });
        process.on('message', (next) => { if (next === 'release') { lock.release(); process.send({ type: 'released' }); process.exit(0); } });
      } catch (e) {
        process.send({ type: 'failed', code: e.code });
        process.exit(0);
      }
    });
  `;
  const a = child(source, [f.database]);
  const b = child(source, [f.database]);
  try {
    const readyA = message(a);
    const readyB = message(b);
    assert.deepEqual(await Promise.all([readyA, readyB]), [{ type: 'ready' }, { type: 'ready' }]);
    const results: any[] = [];
    const collect = (proc: ChildProcess) => new Promise<any>((resolveResult, reject) => {
      proc.on('message', (m) => { if (m?.type === 'acquired' || m?.type === 'failed') resolveResult(m); });
      proc.once('error', reject);
    });
    const resultA = collect(a);
    const resultB = collect(b);
    send(a, 'go');
    send(b, 'go');
    results.push(...await Promise.all([resultA, resultB]));
    assert.equal(results.filter((x) => x.type === 'acquired').length, 1);
    assert.equal(results.filter((x) => x.type === 'failed' && x.code === 'RESTORE_IN_PROGRESS').length, 1);
    const winner = results[0].type === 'acquired' ? a : b;
    const released = message(winner);
    send(winner, 'release');
    assert.deepEqual(await released, { type: 'released' });
  } finally {
    for (const proc of [a, b]) if (proc.exitCode === null) proc.kill('SIGKILL');
    f.cleanup();
  }
});

test('a live lock is not removed even when its content matches the owner', () => {
  const f = fixture();
  const lock = `${f.database}.restore-lock`;
  try {
    writeFileSync(lock, `${process.pid}\n`);
    assert.equal(clearIfStale(lock), false);
    assert.equal(readFileSync(lock, 'utf8'), `${process.pid}\n`);
  } finally { f.cleanup(); }
});

test('an orphan is retired when the identity read and the path match', () => {
  const f = fixture();
  const lock = `${f.database}.restore-lock`;
  try {
    writeFileSync(lock, `${deadPid()}\n`);
    assert.equal(clearIfStale(lock), true);
    assert.throws(() => readFileSync(lock), (error: any) => error?.code === 'ENOENT');
  } finally { f.cleanup(); }
});

test('retiring an orphan does not remove a replacement with another inode and the same content', () => {
  const f = fixture();
  const lock = `${f.database}.restore-lock`;
  const orphanPid = deadPid();
  try {
    writeFileSync(lock, `${orphanPid}\n`);
    const originalRename = fs.renameSync;
    let result: boolean | undefined;
    // Between the judgement of the orphan and the rename that moves it away, watched from here.
    fs.renameSync = ((from: PathLike, to: PathLike) => {
      if (String(from) === lock && String(to).startsWith(`${lock}.stale-`)) {
        // Replacing the path preserves bytes but changes the inode observed after rename.
        renameSync(lock, `${lock}.old`);
        writeFileSync(lock, `${orphanPid}\n`);
      }
      originalRename(from, to);
    }) as typeof fs.renameSync;
    syncBuiltinESMExports();
    try { result = clearIfStale(lock); } finally {
      fs.renameSync = originalRename;
      syncBuiltinESMExports();
    }
    assert.equal(result, false);
    assert.equal(readFileSync(lock, 'utf8'), `${orphanPid}\n`);
  } finally { f.cleanup(); }
});

test('a concurrent acquisition during orphan retirement is not reported as our own', () => {
  const f = fixture();
  const lock = `${f.database}.restore-lock`;
  try {
    writeFileSync(lock, `${deadPid()}\n`);
    const originalRename = fs.renameSync;
    const takeLock = `const fs=require('node:fs'); const fd=fs.openSync(process.argv.at(-1),'wx',0o600); fs.writeSync(fd,'live-owner\\n'); fs.closeSync(fd);`;
    try {
      // Interpose exactly after the filesystem rename: a separate process takes the now-free path
      // before renameSync returns to clearIfStale.
      fs.renameSync = ((from: PathLike, to: PathLike) => {
        const result = originalRename(from, to);
        if (String(from) === lock && String(to).startsWith(`${lock}.stale-`)) {
          const competitor = spawnSync(process.execPath, ['-e', takeLock, lock], { encoding: 'utf8' });
          assert.equal(competitor.status, 0, competitor.stderr);
        }
        return result;
      }) as typeof fs.renameSync;
      syncBuiltinESMExports();
      assert.throws(() => acquireRestoreLock(f.database, 150), (error: any) => error?.code === 'RESTORE_IN_PROGRESS');
      assert.equal(readFileSync(lock, 'utf8'), 'live-owner\n');
    } finally {
      fs.renameSync = originalRename;
      syncBuiltinESMExports();
    }
  } finally { f.cleanup(); }
});

test('a lock path reached through a symlink competes with the real path', () => {
  const f = fixture();
  const realLock = `${f.database}.restore-lock`;
  const aliasDatabase = join(f.dir, 'alias.db');
  const aliasLock = `${aliasDatabase}.restore-lock`;
  try {
    writeFileSync(realLock, `${process.pid}\n`);
    symlinkSync(realLock, aliasLock);
    assert.throws(() => acquireRestoreLock(aliasDatabase, 0), (error: any) => error?.code === 'RESTORE_IN_PROGRESS');
    assert.equal(readFileSync(realLock, 'utf8'), `${process.pid}\n`);
  } finally { f.cleanup(); }
});
