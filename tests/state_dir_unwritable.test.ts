import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { Store } from '../src/store.ts';

// Review r1 fix (aud2-cortex-main2, P1): the state-directory mirror is defence in depth. A state
// directory that cannot be written must not stop the Store from opening or from withdrawing.
const dirs: string[] = [];
after(() => { for (const dir of dirs) rmSync(dir, {recursive: true, force: true}); });
const scope = {principal: 'p', namespace: 'ns'};
const AT = '2026-01-01T00:00:00Z';

function unwritableState(): string {
  const dir = mkdtempSync(join(tmpdir(), 'cortex-nostate-'));
  dirs.push(dir);
  // A regular file where a directory is needed: mkdir fails for every user, root included.
  writeFileSync(join(dir, 'blocker'), 'x');
  return join(dir, 'blocker', 'state');
}

test('an unwritable state directory does not stop open, revoke or restore', () => {
  const saved = process.env.CORTEX_STATE_DIR;
  process.env.CORTEX_STATE_DIR = unwritableState();
  try {
    const dir = mkdtempSync(join(tmpdir(), 'cortex-nostate-db-'));
    dirs.push(dir);
    const path = join(dir, 'a.db');
    const store = new Store(path);
    try {
      const id = (store.execute(scope, 'observe', {
        idempotency_key: 'a', source_ref: 'fixture:a', observed_at: AT, text: 'nostateword text'}) as {record_id: string}).record_id;
      const bundle = store.execute(scope, 'export', {}) as Record<string, unknown>;
      store.execute(scope, 'revoke', {idempotency_key: 'r', record_id: id, expected_version: 1, reason: 'x'});
      assert.match(readFileSync(path + '.withdrawn', 'utf8'), new RegExp(id));
      store.execute(scope, 'restore', bundle);
      assert.equal((store.execute(scope, 'get', {record_id: id}) as Record<string, unknown>).text, null);
    } finally { store.close(); }
  } finally {
    if (saved === undefined) delete process.env.CORTEX_STATE_DIR; else process.env.CORTEX_STATE_DIR = saved;
  }
});
