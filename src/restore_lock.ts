// Exclusive restore lock (decision of 2026-12-08: restore/observe race, third round).
//
// A restore takes `<database>.restore-lock` for as long as it runs, including the opening of
// the store. Every other open of the same database (observe, search, export, the MCP server)
// waits for the file to disappear, up to a configurable deadline, and then fails with the
// typed error RESTORE_IN_PROGRESS. Nothing here retries without bound and nothing turns a
// failure into a success.
//
// The lock is a file created with O_EXCL (`wx`); Node has no flock. It holds the pid of the
// owner. A lock whose pid no longer exists (a restore killed with SIGKILL) is stale and is
// removed by the next process that meets it. PID reuse by an unrelated live process would keep
// such a lock alive until that process ends; the wait is bounded, so the effect is a typed
// error, never a hang.
import { closeSync, openSync, readFileSync, renameSync, unlinkSync, writeSync } from 'node:fs';
import { CortexError } from './errors.ts';

export const RESTORE_WAIT_MS = 10_000;
export const READ_RESTORE_WAIT_MS = 3_000;
const POLL_MS = 20;
const suffix = '.restore-lock';

export type RestoreLock = { release(): void };

function sleep(ms: number) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

export function lockPathFor(database: string): string | undefined {
  // In-memory and temporary databases are private to one connection: nothing can race them.
  if (database === '' || database === ':memory:' || database.startsWith('file:')) return undefined;
  return database + suffix;
}

function ownerOf(lock: string): number | undefined {
  try {
    const pid = Number(readFileSync(lock, 'utf8').trim());
    return Number.isSafeInteger(pid) && pid > 0 ? pid : undefined;
  } catch {
    return undefined;
  }
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

// Removes the lock when its owner is gone. Returns true when the lock is absent afterwards.
export function clearIfStale(lock: string): boolean {
  const pid = ownerOf(lock);
  // Unreadable or half-written content: the owner is between create and write; not stale.
  if (pid === undefined) return ownerExists(lock) === false;
  if (alive(pid)) return false;
  const grave = `${lock}.stale-${process.pid}-${Date.now()}`;
  try {
    renameSync(lock, grave);
    unlinkSync(grave);
  } catch {
    // Somebody else removed or replaced it first; the caller looks again.
  }
  return true;
}

function ownerExists(lock: string): boolean {
  try {
    readFileSync(lock);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== 'ENOENT';
  }
}

function busy(): CortexError {
  return new CortexError('RESTORE_IN_PROGRESS', 'a restore is in progress on this store; retry later');
}

// Waits until no restore holds the lock. Throws RESTORE_IN_PROGRESS at the deadline.
export function waitForRestore(database: string, waitMs: number): void {
  const lock = lockPathFor(database);
  if (lock === undefined) return;
  const deadline = Date.now() + waitMs;
  while (ownerExists(lock) && !clearIfStale(lock)) {
    if (Date.now() >= deadline) throw busy();
    sleep(POLL_MS);
  }
}

// Takes the lock, waiting for a previous holder up to the same deadline.
export function acquireRestoreLock(database: string, waitMs: number): RestoreLock {
  const lock = lockPathFor(database);
  if (lock === undefined) return {release() {}};
  const deadline = Date.now() + waitMs;
  for (;;) {
    try {
      const fd = openSync(lock, 'wx', 0o600);
      try {
        writeSync(fd, `${process.pid}\n`);
      } finally {
        closeSync(fd);
      }
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      if (clearIfStale(lock)) continue;
      if (Date.now() >= deadline) throw busy();
      sleep(POLL_MS);
    }
  }
  let released = false;
  return {
    release() {
      if (released) return;
      released = true;
      // Only our own lock: a stale-cleanup by someone else must not delete a newer one.
      if (ownerOf(lock) !== process.pid) return;
      try {
        unlinkSync(lock);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      }
    },
  };
}
