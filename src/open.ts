// What is checked of the database file before and after it is opened. A check that fails throws, and the store
// closes what it had opened. A new check is one more entry of BEFORE_OPEN or AFTER_OPEN.
import { existsSync, type Stats, statSync } from 'node:fs';
import type { DatabaseSync } from 'node:sqlite';
import { CortexError, databaseError } from './errors.ts';
import * as fts from './fts.ts';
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
  let file, loss;
  try {
    file = statSync(path, {throwIfNoEntry: false});
    loss = exclusive ? undefined : lossOf(file, opening);
    if (loss !== undefined) {
      waitForRestore(path, waitMs);
      file = statSync(path, {throwIfNoEntry: false});
      loss = lossOf(file, opening);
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

const RECOVER = 'Put a copy of the database back in its place, or run restore with the latest export';

function lossOf(file: Stats | undefined, {path, ledgersBefore}: Opening): string | undefined {
  // A ledger that cannot be looked at (a closed state directory) is no trace of an earlier database.
  if (file === undefined && ledgersBefore.some(ledger => existsSync(ledger))) {
    return 'DATABASE_MISSING: there is no database at that path, but there was one: its withdrawal ledger, or the ' +
      `mirror of it, is still there. Nothing was created. ${RECOVER}. To start an empty database, use another path`;
  }
  if (file?.isFile() && file.size === 0 && ledgersBefore.includes(path + '.withdrawn')) {
    return `DATABASE_EMPTIED: the database file is empty but its withdrawal ledger exists. ${RECOVER}`;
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
