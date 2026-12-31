// An ordinary open that meets the empty file a restore has just created waits for that restore and
// looks again, instead of answering DATABASE_EMPTIED. The interleaving is forced through a test seam:
// the restore takes the lock and creates the file after the open has waited and before it reads the size.
import { HANG_MS } from './support/hang.ts';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, writeFileSync } from 'node:fs';
import { test, type TestContext } from 'node:test';
import { Store } from '../src/store.ts';
import { absentTarget } from './support/restore_gate.ts';
import { beforeFileCheck } from './support/before_file_check.ts';

const lockOf = (database: string) => database + '.restore-lock';

// The restore, as another process: it holds the lock, ends a moment later and releases it. With
// `writes` it leaves a database behind; without, it failed and the file stays empty.
function restoreElsewhere(t: TestContext, database: string, end: 'writes' | 'fails' | 'hangs') {
  const script = `
    const {DatabaseSync} = require('node:sqlite');
    const {unlinkSync} = require('node:fs');
    const [database, end] = process.argv.slice(1);
    setTimeout(() => {
      if (end === 'hangs') return;
      if (end === 'writes') {
        const db = new DatabaseSync(database);
        db.exec('CREATE TABLE written_by_restore (x)');
        db.close();
      }
      unlinkSync(database + '.restore-lock');
    }, end === 'hangs' ? ${HANG_MS} : 200);
  `;
  const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', '-e', script, database, end],
    {stdio: 'ignore'});
  t.after(() => { child.kill('SIGKILL'); });
  writeFileSync(lockOf(database), `${child.pid}\n`, {mode: 0o600, flag: 'wx'});
  writeFileSync(database, '', {mode: 0o600, flag: 'wx'});
}

function open(database: string, meanwhile: () => void, restoreWaitMs = HANG_MS) {
  return beforeFileCheck(meanwhile, () => new Store(database, false, () => undefined, undefined, {restoreWaitMs}));
}

test('an open that meets the file a running restore has just created waits for it', t => {
  const database = absentTarget();
  const store = open(database, () => restoreElsewhere(t, database, 'writes'));
  t.after(() => store.close());
  assert.equal(existsSync(lockOf(database)), false, 'the open went on only after the restore ended');
});

test('a restore that leaves the file empty still ends in DATABASE_EMPTIED', t => {
  const database = absentTarget();
  assert.throws(() => open(database, () => restoreElsewhere(t, database, 'fails')),
    {code: 'UNAVAILABLE', detail: /^DATABASE_EMPTIED/});
  assert.equal(existsSync(lockOf(database)), false);
});

test('a restore that does not end is waited for only up to the limit', t => {
  const database = absentTarget();
  assert.throws(() => open(database, () => restoreElsewhere(t, database, 'hangs'), 300),
    {code: 'RESTORE_IN_PROGRESS'});
});
