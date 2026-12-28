import { HANG_MS } from './support/hang.ts';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

// Keeps the SQLite/FTS5 observations in docs/plans/reuse-ledger.md reproducible on the CI runtime.
test('SQLite/FTS5 baseline probe reproduces the G0 ledger observations', () => {
  const output = execFileSync(
    process.execPath,
    ['--no-warnings', '--experimental-strip-types', 'scripts/probe_sqlite_fts5.ts'],
    {cwd: fileURLToPath(new URL('..', import.meta.url)), encoding: 'utf8', timeout: HANG_MS},
  );
  const probe = JSON.parse(output);
  assert.equal(probe.runtime.fts5, true);
  assert.deepEqual(probe.scoped_match, ['a1']);
  assert.deepEqual(probe.unicode_folding, ['a2']);
  assert.deepEqual(probe.after_delete, []);
  assert.equal(probe.integrity_check, 'passed');
  assert.equal(probe.shared_table_bm25.differs, true, 'shared table scores depend on other namespaces');
  assert.equal(probe.per_namespace_bm25_equals_isolated, true);
});
