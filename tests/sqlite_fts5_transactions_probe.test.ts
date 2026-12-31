import { HANG_MS } from './support/hang.ts';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

// Keeps the FTS5-in-store-transactions observations in docs/plans/reuse-ledger.md reproducible.
test('FTS5 index follows store transactions, reopen and rebuild; bm25 order leaks across namespaces', () => {
  const output = execFileSync(
    process.execPath,
    ['--no-warnings', '--experimental-strip-types', 'scripts/probe_fts5_transactions.ts'],
    {cwd: fileURLToPath(new URL('..', import.meta.url)), encoding: 'utf8', timeout: HANG_MS},
  );
  const probe = JSON.parse(output);
  assert.equal(probe.runtime.fts5, true);

  // A store write that fails after the record (and its index row) was written rolls both back.
  assert.equal(probe.rollback.error, 'probe-abort');
  assert.equal(probe.rollback.records, 0);
  assert.deepEqual(probe.rollback.matches, []);
  assert.equal(probe.rollback.integrity, 'ok');

  // Committed writes and a withdrawal are visible to a fresh process-level reopen.
  assert.deepEqual(probe.reopen.matches, ['fixture:a:kept']);
  assert.deepEqual(probe.reopen.withdrawn_matches, []);
  assert.equal(probe.reopen.integrity, 'ok');

  // Dropping the index contents and rebuilding from the canonical records gives the same answers.
  assert.deepEqual(probe.rebuild.after_delete_all, []);
  assert.deepEqual(probe.rebuild.after_rebuild, probe.reopen.matches);
  assert.deepEqual(probe.rebuild.withdrawn_after_rebuild, []);
  assert.equal(probe.rebuild.integrity, 'ok');

  // Multi-term queries filtered to one namespace never return another namespace's records.
  assert.equal(probe.bm25.foreign_hits, 0);
  assert.deepEqual(probe.bm25.and_query, ['fixture:a:both-alpha', 'fixture:a:both-beta']);
  // Shared table: the order inside namespace "a" flips when namespace "b" grows.
  assert.deepEqual(probe.bm25.shared_b_empty, ['fixture:a:both-alpha', 'fixture:a:both-beta', 'fixture:a:beta-only']);
  assert.deepEqual(probe.bm25.shared_b_crowded, ['fixture:a:both-beta', 'fixture:a:beta-only', 'fixture:a:both-alpha']);
  // Per-namespace table rebuilt from the canonical records keeps the isolated order.
  assert.deepEqual(probe.bm25.per_namespace_b_crowded, probe.bm25.shared_b_empty);
});
