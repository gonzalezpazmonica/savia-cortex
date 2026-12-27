// What is checked of the database file before and after it is opened. A check that fails throws, and the store
// closes what it had opened. A new check is one more entry of BEFORE_OPEN or AFTER_OPEN.
import { statSync } from 'node:fs';
import type { DatabaseSync } from 'node:sqlite';
import { CortexError } from './errors.ts';
import * as fts from './fts.ts';
import { waitForRestore } from './restore_lock.ts';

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

// Refuses, before opening it, a database file that someone else can write, or one that was emptied:
// its sibling ledger is only created once the base has a schema, so zero bytes beside it is a loss.
// The ledger is looked for before the size is read, so the very first open of a base, running
// elsewhere, cannot trip this. A restore is exempt: it recovers an empty target and has its own gate.
// A restore running elsewhere can create the file after this open has waited for it, so an empty
// file is refused only if it is still empty once no restore holds the lock.
function checkDatabaseFile({path, exclusive, ledgersBefore, waitMs}: Opening) {
  let file;
  try { file = statSync(path); } catch { return; } // absent, or SQLite reports why
  if (!file.isFile()) return;
  // Group write is normal under umask 002 for the owner's own group, so only another group counts.
  const othersWrite = (file.mode & 0o002) !== 0 || ((file.mode & 0o020) !== 0 && file.gid !== process.getgid?.());
  if (othersWrite) {
    throw new CortexError('UNAVAILABLE', 'DATABASE_OPEN_TO_OTHERS: the database file can be written by ' +
      'others or by another group. Check its content, reserve it to its owner (chmod 600) and run the command again');
  }
  if (file.size === 0 && !exclusive && ledgersBefore.includes(path + '.withdrawn')) {
    waitForRestore(path, waitMs);
    if (statSync(path, {throwIfNoEntry: false})?.size !== 0) return;
    throw new CortexError('UNAVAILABLE', 'DATABASE_EMPTIED: the database file is empty but its withdrawal ' +
      'ledger exists. Recover the database from a copy, or delete the empty file to start a new one');
  }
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
  checkFts5,
  checkReadable,
];

export function beforeOpen(opening: Opening) {
  for (const check of BEFORE_OPEN) check(opening);
}

export function afterOpen(db: DatabaseSync, opening: Opening) {
  for (const check of AFTER_OPEN) check(db, opening);
}
