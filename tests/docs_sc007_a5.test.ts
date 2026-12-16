import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { test } from 'node:test';

// The SC-007 annex A5 is a public spec: its local links must resolve in this
// repository and it must not leak machine-local paths.
const url = new URL('../docs/specs/SC-007-A5-withdrawal-manifest-restore.md', import.meta.url);
const annex = readFileSync(url, 'utf8');

test('P1-1: every local markdown link in A5 resolves to a file in the repo', () => {
  const links = [...annex.matchAll(/\]\(([^)\s]+)\)/g)].map((m) => m[1]).filter((l) => !/^(https?:|mailto:|#)/.test(l));
  assert.ok(links.length > 0);
  for (const l of links) {
    const target = new URL(l.split('#')[0], url);
    assert.ok(existsSync(target), `unresolved local link ${l}`);
  }
});

test('P2-1: A5 does not cite absolute paths of the operator machine', () => {
  assert.doesNotMatch(annex, /\/home\/[a-z]+\//);
});

test('P2-2: every test file A5 cites exists in this repository tree', () => {
  const cited = [...annex.matchAll(/`((?:tests\/)[\w./-]+\.test\.ts)`/g)].map((m) => m[1]);
  assert.ok(cited.length > 0);
  for (const f of cited) {
    assert.ok(existsSync(new URL(`../${f}`, import.meta.url)), `cited test file not in repo: ${f}`);
  }
});

test('P2-3: A5 does not rely on a branch-only test as acceptance criterion', () => {
  assert.doesNotMatch(annex, /withdrawal_codex/);
});

test('A5 declares the pre-withdrawal bundle case out of scope, with its reason', () => {
  assert.match(annex, /^## Fuera de alcance/m);
  const section = annex.split(/^## Fuera de alcance/m)[1].split(/^## /m)[0];
  assert.match(section, /exported before a withdrawal/);
  assert.match(section, /Reason:/);
});

test('r1-P1: A5 does not claim a restore into the instance that withdrew (TARGET_NOT_EMPTY forbids it)', () => {
  assert.doesNotMatch(annex, /target's own withdrawals/i);
  assert.doesNotMatch(annex, /\bunion\b/i);
  assert.match(annex, /\| A5-6 \|[^\n]*TARGET_NOT_EMPTY/);
  assert.match(annex, /TARGET_NOT_EMPTY/);
  const scope = annex.split(/^## Scope/m)[1].split(/^## /m)[0];
  assert.doesNotMatch(scope, /keeps its own withdrawals when it exports and when it restores/);
});

test('r1-P2-2: the CHANGELOG entry matches the annex (out of scope, warning), not the old known failures', () => {
  const log = readFileSync(new URL('../CHANGELOG.md', import.meta.url), 'utf8');
  const entry = log.split('\n').find((l) => l.startsWith('- SC-007 annex A5')) ?? '';
  assert.ok(entry.length > 0);
  assert.doesNotMatch(entry, /known failures/);
  assert.doesNotMatch(entry, /2026-12-10/);
  assert.match(entry, /WITHDRAWALS_NOT_COVERED/);
  assert.match(entry, /out of scope/i);
  assert.match(entry, /2026-12-11/);
});

test('r1-P2-3: A5 does not depend on an unmerged branch or a file absent from the tree', () => {
  assert.doesNotMatch(annex, /6f22e77/);
  assert.doesNotMatch(annex, /agent\/fix-/);
  assert.doesNotMatch(annex, /restore-retirada-decision/);
});

test('r1-obs: the test titles A5-8 and A5-9 cite exist in the A1 test file', () => {
  const a1 = readFileSync(new URL('../tests/sc007_a1_withdrawal.test.ts', import.meta.url), 'utf8');
  const titles = [
    'rule 5: restore keeps withdrawals; export carries no withdrawn text',
    'r6: every text read path hides the derived set in the interrupted window',
    'r2 property: after a withdrawal no public operation returns text of a withdrawn or derived source',
  ];
  for (const t of titles) {
    assert.ok(annex.includes(t), `A5 no longer cites: ${t}`);
    assert.ok(a1.includes(t), `A1 test file has no test titled: ${t}`);
  }
});

test('r1-obs: A5 notes it is weaker than the SC-007 independent withdrawal watermark', () => {
  assert.match(annex, /independently retained/);
  assert.match(annex, /watermark/i);
});

test('A5 requires restore of a bundle without manifest to warn, as a verifiable criterion', () => {
  assert.match(annex, /WITHDRAWALS_NOT_COVERED/);
  assert.match(annex, /\| A5-4 \|[^\n]*WITHDRAWALS_NOT_COVERED/);
});
