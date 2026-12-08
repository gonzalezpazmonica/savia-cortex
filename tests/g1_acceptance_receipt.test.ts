import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

// The EC-02 G1 acceptance receipt must say what was observed. Each check finds
// its sentence by pattern, never by line number (review r1 of cortex-g1-aceptacion).
const receipt = readFileSync(new URL('../docs/contracts/receipts/EC-02-G1-acceptance.md', import.meta.url), 'utf8');

test('the receipt does not record a namespace denial that was not observed (r1 P1-1)', () => {
  // `unshare --user --net` without a uid map works on the host; only the
  // `--map-current-user` variant that offline_check.sh probes is denied.
  assert.doesNotMatch(receipt, /`unshare --user --net` is denied/);
  assert.doesNotMatch(receipt, /present, but unusable/);
  assert.doesNotMatch(receipt, /real network namespace is unavailable/);
  assert.doesNotMatch(receipt, /No network namespace\./);
  assert.match(receipt, /--map-current-user/);
});

test('the receipt records the full scenario run in a real network namespace, with a canary (r1 P1-1)', () => {
  assert.match(receipt, /unshare --user --net sh -c/);
  assert.match(receipt, /ENETUNREACH/);
  assert.match(receipt, /only interface[^\n]*\blo\b|interfaces?: `?lo`?/i);
  assert.match(receipt, /Met\*\* \|[^\n]*network namespace/);
  assert.doesNotMatch(receipt, /\*\*Met, with a limit\*\*/);
});

test('the receipt proposes that offline_check.sh falls back to the unmapped namespace (r1 P1-1)', () => {
  assert.match(receipt, /offline_check\.sh`? also try `unshare --user --net` without a uid map/);
});

test('criterion 4 cites the reproducible tests as its main evidence (r1 P2-1)', () => {
  const row = receipt.split('\n').find(l => l.startsWith('| 4 | After revocation')) ?? '';
  assert.notEqual(row, '', 'criterion 4 row not found');
  assert.match(row, /tests\/index_rebuild\.test\.ts/);
  assert.match(row, /tests\/fts_namespace_isolation\.test\.ts/);
  assert.doesNotMatch(row, /Met by direct observation/);
  assert.match(receipt, /not reproducible|cannot be reproduced|was not saved/i);
});

test('the receipt does not claim the bm25 score was unchanged on six decimals (r1 P2-2)', () => {
  assert.doesNotMatch(receipt, /did not change \(both reads/);
  assert.match(receipt, /fts_namespace_isolation\.test\.ts[^\n]*bm25|bm25[^\n]*fts_namespace_isolation\.test\.ts/);
});

// Review r2 of cortex-g1-aceptacion: texts that froze at the first run.
const changelog = readFileSync(new URL('../CHANGELOG.md', import.meta.url), 'utf8');
const row = (name: string) => receipt.split('\n').find(l => l.startsWith(`| ${name} |`)) ?? '';

test('the CHANGELOG entry for the receipt matches the final run (r2 P1-1)', () => {
  const entry = changelog.split('\n').find(l => l.includes('EC-02-G1-acceptance.md')) ?? '';
  assert.notEqual(entry, '', 'CHANGELOG entry not found');
  assert.doesNotMatch(entry, /311/);
  assert.doesNotMatch(entry, /one point/);
  assert.match(entry, /318 passing tests/);
  assert.match(entry, /index_rebuild/);
});

test('the receipt does not claim a task count it cannot support (r2 P2-1)', () => {
  const cycle = row('Cycle ID');
  const budget = row('Budget consumed');
  assert.notEqual(cycle, '', 'Cycle ID row not found');
  assert.doesNotMatch(cycle, /Third EC-02 cycle/);
  assert.doesNotMatch(budget, /Tasks: 1\b/);
  assert.match(budget, /Tasks: not recorded/);
  assert.doesNotMatch(budget, /well under the four-hour limit/);
});

test('the start-and-end row covers every run or is marked as the first run (r2 P2-2)', () => {
  const r = row('Start and end');
  assert.notEqual(r, '', 'Start and end row not found');
  assert.match(r, /first run/i);
  assert.match(r, /08:40:10Z/);
  assert.match(r, /09:27:58Z/);
  assert.match(r, /09:28:43Z/);
});
