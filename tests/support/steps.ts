// How far a copy or a restore has got, watched from the process of the test: Cortex runs no code of its caller, so a
// test looks at what the program asks of SQLite and of the file system. `taking`: some sections are in the snapshot and
// others are not yet; then the snapshot is taken, a part is written, the copy is about to be published. `read`: a
// restore has read one more part.
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { basename } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export type Step = 'taking' | 'snapshot' | 'part' | 'publish' | 'read';
const PART = /^part-\d{5}\.json$/;
// How Cortex opens a part to read it, and no test does.
const READ = fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK;

// Calls `look` at each step until the function it returns is called.
export function onSteps(look: (step: Step) => void): () => void {
  const {openSync, closeSync, mkdirSync} = fs;
  const {exec} = DatabaseSync.prototype;
  const tables = new WeakMap<DatabaseSync, number>();
  const watched = new Map<number, Step>();

  DatabaseSync.prototype.exec = function (this: DatabaseSync, sql: string) {
    // The snapshot takes one table after another: before the second, the first is in and the rest are not.
    if (/^CREATE TABLE \w+ AS SELECT .* FROM src\./.test(sql)) {
      const made = (tables.get(this) ?? 0) + 1;
      tables.set(this, made);
      if (made === 2) look('taking');
    }
    return exec.call(this, sql);
  };
  fs.mkdirSync = ((path: fs.PathLike, ...rest: []) => {
    if (String(path).endsWith('.partial')) look('snapshot');
    return mkdirSync(path, ...rest);
  }) as typeof mkdirSync;
  fs.openSync = ((path: fs.PathLike, flags: fs.OpenMode, ...rest: []) => {
    const fd = openSync(path, flags, ...rest);
    const name = basename(String(path));
    // A part is opened to be written, or to be read; the folder of the copy is opened to be flushed, before it moves.
    if (PART.test(name) && (flags === 'wx' || flags === READ)) watched.set(fd, flags === 'wx' ? 'part' : 'read');
    else if (name.endsWith('.partial') && flags === fs.constants.O_RDONLY) watched.set(fd, 'publish');
    return fd;
  }) as typeof openSync;
  fs.closeSync = fd => {
    closeSync(fd);
    const step = watched.get(fd);
    watched.delete(fd);
    if (step !== undefined) look(step);
  };
  syncBuiltinESMExports();

  return () => {
    DatabaseSync.prototype.exec = exec;
    Object.assign(fs, {openSync, closeSync, mkdirSync});
    syncBuiltinESMExports();
  };
}

// The same for the length of one call.
export function watching<T>(look: (step: Step) => void, run: () => T): T {
  const stop = onSteps(look);
  try { return run(); } finally { stop(); }
}
