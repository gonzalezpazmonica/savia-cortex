// SC-007 annex A5: a restore needs the withdrawal ledger of the source next to the target, and the
// watermark the operator retained. Suites whose subject is something else about restore supply both
// through here. Importing this file plays the operator who retained the zero watermark, which every
// ledger reaches; the gate itself is tested in tests/sc007_a5_*.test.ts, which set their own.
import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../../src/store.ts';

process.env.CORTEX_WITHDRAWAL_WATERMARK = '0:e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';

// Carries the ledger of `source` to `target`; with no source, the empty ledger of a source that
// withdrew nothing. Must run before the target database is opened.
export function carryLedger(target: string, source?: string): string {
  if (source === undefined) writeFileSync(target + '.withdrawn', '', {mode: 0o600});
  else copyFileSync(source + '.withdrawn', target + '.withdrawn');
  return target;
}

const dirs: string[] = [];
process.on('exit', () => { for (const dir of dirs) rmSync(dir, {recursive: true, force: true}); });

// The same for a target that a command other than `restore` opens too: its database exists and is empty. A
// ledger without its database is a lost database, which only a restore opens (SC-006 annex A3).
export function startTarget(target: string, source?: string): string {
  new Store(target).close();
  return carryLedger(target, source);
}

function freshPath(): string {
  const dir = mkdtempSync(join(tmpdir(), 'cortex-target-'));
  dirs.push(dir);
  return join(dir, 'target.db');
}

// A fresh and empty target database, on disk, that already holds its ledger.
export function ledgeredTarget(source?: string): string {
  return startTarget(freshPath(), source);
}

// A path that holds the ledger and no database.
export function absentTarget(source?: string): string {
  return carryLedger(freshPath(), source);
}
