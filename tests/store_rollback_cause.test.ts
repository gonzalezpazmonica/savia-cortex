// A write that fails after SQLite already undid the transaction must report what failed, not the ROLLBACK.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { Store } from '../src/store.ts';

test('a full disk is reported as such when SQLite has already rolled the transaction back', t => {
  const folder = mkdtempSync(join(tmpdir(), 'cortex-rollback-'));
  const store = new Store(join(folder, 'store.sqlite'));
  t.after(() => { store.close(); rmSync(folder, {recursive: true, force: true}); });
  const exec = DatabaseSync.prototype.exec;
  // As SQLite does on SQLITE_FULL: the transaction is gone by the time the error reaches the caller.
  const mocked = t.mock.method(DatabaseSync.prototype, 'exec', function (this: DatabaseSync, sql: string) {
    if (sql !== 'COMMIT') return exec.call(this, sql);
    exec.call(this, 'ROLLBACK');
    throw Object.assign(new Error('database or disk is full'), {errcode: 13});
  });
  assert.throws(() => store.rebuildIndex('one'), {message: 'database or disk is full', errcode: 13});
  mocked.mock.restore();
  assert.equal(store.rebuildIndex('one'), 0, 'the store still writes afterwards');
});
