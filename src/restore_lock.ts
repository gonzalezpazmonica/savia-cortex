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
import { closeSync, fstatSync, linkSync, openSync, readFileSync, renameSync, statSync, unlinkSync, writeSync } from 'node:fs';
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

// A restore killed between creating the lock and writing its pid leaves an empty file. A
// live owner writes the pid within microseconds, so an empty lock this old has no owner.
export const EMPTY_LOCK_GRACE_MS = 5_000;

// A lock file as it was read: its identity on disk (device and inode, from fstat on the open
// descriptor, so it is the file that was read and not whatever sits at the path later) and
// its content. Content alone cannot tell two empty locks apart. The caller closes `fd`: while
// it is open the filesystem cannot give the inode number of this file to a new one.
type Seen = {fd: number; dev: number; ino: number; content: string};

function seen(lock: string): Seen | undefined {
  let fd: number;
  try {
    fd = openSync(lock, 'r');
  } catch {
    return undefined;
  }
  try {
    const {dev, ino} = fstatSync(fd);
    return {fd, dev, ino, content: readFileSync(fd, 'utf8')};
  } catch {
    closeSync(fd);
    return undefined;
  }
}

// Whether the file taken from the path is the very orphan that was judged. `judged.fd` is
// still open. A judged file with no link left was deleted, so whatever was taken is another
// file even if dev, ino and content all match. Any doubt answers no.
function isSameFile(judged: Seen, taken: Seen): boolean {
  if (taken.dev !== judged.dev || taken.ino !== judged.ino || taken.content !== judged.content) return false;
  try {
    return fstatSync(judged.fd).nlink > 0;
  } catch {
    return false;
  }
}

function isOrphan(lock: string, content: string): boolean {
  const text = content.trim();
  if (text === '') {
    // Between create and write the owner is alive; only an old empty file is an orphan.
    try {
      return Date.now() - statSync(lock).mtimeMs > EMPTY_LOCK_GRACE_MS;
    } catch {
      return false;
    }
  }
  const pid = Number(text);
  return Number.isSafeInteger(pid) && pid > 0 && !alive(pid);
}

// Removes the lock when its owner is gone. Returns true when the lock is absent afterwards.
// `afterRead` is a test seam that runs between reading the owner and removing the file.
export function clearIfStale(lock: string, afterRead?: () => void): boolean {
  const judged = seen(lock);
  if (judged === undefined) return ownerExists(lock) === false;
  try {
    return retire(lock, judged, afterRead);
  } finally {
    closeSync(judged.fd);
  }
}

function retire(lock: string, judged: Seen, afterRead?: () => void): boolean {
  if (!isOrphan(lock, judged.content)) return false;
  afterRead?.();
  const grave = `${lock}.stale-${process.pid}-${Date.now()}`;
  try {
    renameSync(lock, grave);
  } catch {
    // Somebody else removed or replaced it first; the caller looks again.
    return ownerExists(lock) === false;
  }
  // The rename takes whatever file sits at the path now. If it is not the orphan we judged
  // (see isSameFile), it is a live lock that replaced it: put it back and report the lock as
  // present.
  const taken = seen(grave);
  const same = taken !== undefined && isSameFile(judged, taken);
  if (taken !== undefined) closeSync(taken.fd);
  if (!same) {
    try {
      linkSync(grave, lock);
    } catch {
      // A newer lock already took the path; this one has nowhere to return to.
    }
    try {
      unlinkSync(grave);
    } catch {
      // Nothing left to remove.
    }
    return false;
  }
  try {
    unlinkSync(grave);
  } catch {
    // Already gone.
  }
  // Between the rename and here the path was free: another process may have taken the lock.
  // Look again and report the lock as gone only if nothing sits at the path now.
  return !ownerExists(lock);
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
