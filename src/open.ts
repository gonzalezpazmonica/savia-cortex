// What is checked of the database file before and after it is opened. A check that fails throws, and the store
// closes what it had opened. A new check is one more entry of BEFORE_OPEN or AFTER_OPEN.
import { existsSync, readlinkSync, realpathSync, type Stats, statSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { CortexError, databaseError, RECOVER } from './errors.ts';
import * as fts from './fts.ts';
import { ledgerPaths, onDisk } from './ledger.ts';
import { waitForRestore } from './restore_lock.ts';
import { checkVersion } from './schema.ts';

export type Opening = {
  path: string;
  readOnly: boolean;
  // Opened to restore: the restore lock is held.
  exclusive: boolean;
  // The withdrawal ledger and its mirror, those that were on disk before this store opened the database.
  ledgersBefore: string[];
  // Longest wait for a restore running elsewhere.
  waitMs: number;
};

// Fail closed before the caller's database file is opened or created.
export function checkRuntime(runtimeProblem: () => string | undefined) {
  const problem = runtimeProblem();
  if (problem !== undefined) throw new CortexError('UNAVAILABLE', problem);
}

// Refuses, before opening it, a database file that someone else can write, or one that was lost: absent
// or emptied. Its sibling ledger is only created once the base has a schema, and its mirror once something was
// withdrawn, so either of them without the file, or the sibling beside zero bytes, is a loss (SC-006 A3).
// The ledgers are looked for before the file is, so the very first open of a base, running
// elsewhere, cannot trip this. A restore is exempt: it recovers a lost target and has its own gate.
// A restore running elsewhere can create the file after this open has waited for it, so a lost
// file is refused only if it is still lost once no restore holds the lock.
function checkDatabaseFile(opening: Opening) {
  const {path, exclusive, waitMs} = opening;
  const traces = tracesOf(opening);
  let file, loss;
  try {
    file = statSync(path, {throwIfNoEntry: false});
    loss = exclusive ? undefined : lossOf(file, traces);
    if (loss !== undefined) {
      waitForRestore(path, waitMs);
      file = statSync(path, {throwIfNoEntry: false});
      loss = lossOf(file, traces);
    }
  } catch (error) {
    if (error instanceof CortexError) throw error;
    return; // SQLite reports why
  }
  if (loss !== undefined) throw new CortexError('UNAVAILABLE', loss);
  if (!file?.isFile()) return;
  // Group write is normal under umask 002 for the owner's own group, so only another group counts.
  const othersWrite = (file.mode & 0o002) !== 0 || ((file.mode & 0o020) !== 0 && file.gid !== process.getgid?.());
  if (othersWrite) {
    throw new CortexError('UNAVAILABLE', 'DATABASE_OPEN_TO_OTHERS: the database file can be written by ' +
      'others or by another group. Check its content, reserve it to its owner (chmod 600) and run the command again');
  }
}

// The ledger beside the database and all of its ledgers, the mirror included, that were there before the file is
// looked at. Through a link they are also those of the file it leads to: once that file is gone, the name of the
// link says nothing of them.
type Traces = {siblings: string[]; all: string[]};

function tracesOf({path, ledgersBefore}: Opening): Traces {
  // An in-memory database has no ledger.
  const own = ledgerPaths(path);
  const target = own.length === 0 ? [] : ledgerPaths(linkTarget(path));
  return {siblings: [...own.slice(0, 1), ...target.slice(0, 1)],
    all: [...ledgersBefore, ...target.filter(file => onDisk(file))]};
}

// Where a chain of links ends, also when nothing is there. A circle ends anywhere: SQLite reports it.
// A «..» goes up from the folder that a link leads to, so the system resolves each folder, from a path that is
// not simplified before: `resolve`, `join` and the plain `realpathSync` take «..» away by the text alone.
function linkTarget(path: string): string {
  let current = path;
  for (let hops = 0; hops < 40; hops++) {
    let folder;
    try { folder = realpathSync.native(dirname(current)); } catch { break; }
    current = join(folder, basename(current));
    let link;
    try { link = readlinkSync(current); } catch { break; }
    current = isAbsolute(link) ? link : `${folder}/${link}`;
  }
  return resolve(current);
}

const RECOVERY = RECOVER[0].toUpperCase() + RECOVER.slice(1);

function lossOf(file: Stats | undefined, {siblings, all}: Traces): string | undefined {
  // A ledger that cannot be looked at (a closed state directory) is no trace of an earlier database.
  if (file === undefined && all.some(ledger => existsSync(ledger))) {
    return 'DATABASE_MISSING: there is no database at that path, but there was one: its withdrawal ledger, or the ' +
      `mirror of it, is still there. Nothing was created. ${RECOVERY}. To start an empty database, use another path`;
  }
  if (file?.isFile() && file.size === 0 && siblings.some(ledger => all.includes(ledger))) {
    return `DATABASE_EMPTIED: the database file is empty but its withdrawal ledger exists. ${RECOVERY}`;
  }
  return undefined;
}

function checkFts5(db: DatabaseSync) {
  fts.assertFts5(db, cause => new CortexError('UNAVAILABLE', undefined, cause));
}

// A reader creates nothing, so the table it reads has to be there.
function checkReadable(db: DatabaseSync, {readOnly}: Opening) {
  if (!readOnly) return;
  db.prepare('SELECT namespace,id,version,source_ref,observed_at,recorded_at,text,withdrawn_at FROM records LIMIT 0');
}

// In order, once no restore is running and before the file is opened or created.
export const BEFORE_OPEN = [
  checkDatabaseFile,
];

// In order, on the open connection and before anything is written.
export const AFTER_OPEN = [
  checkVersion,
  checkFts5,
  checkReadable,
];

export function beforeOpen(opening: Opening) {
  for (const check of BEFORE_OPEN) check(opening);
}

export function afterOpen(db: DatabaseSync, opening: Opening) {
  try {
    for (const check of AFTER_OPEN) check(db, opening);
  } catch (error) {
    throw databaseError(error);
  }
}
