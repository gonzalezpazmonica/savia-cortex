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
  const entry = log.split('\n').find((l) => l.startsWith('- SC-007 annex A5 drafted')) ?? '';
  assert.ok(entry.length > 0);
  // The entry under test is the drafted one: the amendment's «no longer out of scope» must not satisfy it.
  assert.match(entry, /^- SC-007 annex A5 drafted/);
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

// Amendment of 2026-12-22 (operator: what was withdrawn does not come back).
const section = (title: string) => (annex.split(new RegExp(`^## ${title}`, 'm'))[1] ?? '').split(/^## /m)[0];

test('2026-12-22: A5 no longer excludes a bundle exported before a withdrawal', () => {
  assert.doesNotMatch(annex, /^## Fuera de alcance/m);
  assert.match(section('Scope'), /every bundle/i);
  assert.match(section('Scope'), /exported before a withdrawal/);
});

test('2026-12-22: the amendment is dated and gives its reason', () => {
  const amendment = section('Amendment of 2026-12-22');
  assert.match(amendment, /Que no vuelva/);
  assert.match(amendment, /Reason:/);
  assert.match(amendment, /decision 7/);
});

test('2026-12-22: restore requires a current watermark and a ledger independent of the bundle, and fails closed', () => {
  const rules = section('Proposed rules');
  for (const code of ['WITHDRAWAL_LEDGER_MISSING', 'WITHDRAWAL_WATERMARK_MISSING', 'WITHDRAWAL_LEDGER_STALE']) {
    assert.ok(rules.includes(code), `rule missing: ${code}`);
  }
  assert.match(rules, /<database>\.withdrawn/);
  // No successful restore may be left without coverage.
  assert.doesNotMatch(rules, /WITHDRAWALS_NOT_COVERED|withdrawals_covered/);
});

test('2026-12-22: the three cases of a pre-withdrawal bundle on a new instance are acceptance criteria', () => {
  assert.match(annex, /\| A5-10 \|[^\n]*ledger/i);
  assert.match(annex, /\| A5-11 \|[^\n]*WITHDRAWAL_LEDGER_MISSING/);
  assert.match(annex, /\| A5-12 \|[^\n]*WITHDRAWAL_LEDGER_STALE/);
});

test('2026-12-22: the CHANGELOG records the amendment', () => {
  const log = readFileSync(new URL('../CHANGELOG.md', import.meta.url), 'utf8');
  const entry = log.split('\n').find((l) => l.startsWith('- SC-007 annex A5 amended')) ?? '';
  assert.match(entry, /2026-12-22/);
  assert.match(entry, /not implemented/i);
});

// Review r1 of the amendment.
const rule = (n: number) => section('Proposed rules').split('\n').find((l) => l.startsWith(`${n}. `)) ?? '';

test('r1-amend P2-1: no watermark counts while the ledger is behind the visibility rule', () => {
  assert.match(rule(12), /before it commits/);
  assert.match(rule(12), /derived/);
  assert.match(rule(12), /traversal bound/);
  assert.match(rule(12), /UNAVAILABLE/);
  assert.match(annex, /\| A5-14 \|[^\n]*derived/i);
});

test('r1-amend P2-2: the order dependence of the watermark is a declared limit, with a way to a new mark', () => {
  const limit = section('Limit that remains');
  assert.match(limit, /another order/);
  assert.match(limit, /new watermark/);
  assert.match(rule(11), /another order/);
});

test('r1-amend P2-3: rule 10 decides the empty ledger and the namespace with no withdrawals has a criterion', () => {
  assert.doesNotMatch(rule(10), /is not a ledger for this rule/);
  assert.match(rule(10), /empty ledger[^.]*zero/i);
  assert.match(rule(10), /before (it|restore) opens the database/);
  assert.match(annex, /\| A5-15 \|[^\n]*no withdrawal/i);
});

test('r1-amend P3: the other failing branches of rules 7 and 11 have criteria, and the drafting is an open point', () => {
  assert.match(annex, /\| A5-16 \|[^\n]*WITHDRAWAL_LEDGER_UNREADABLE/);
  assert.match(annex, /\| A5-17 \|[^\n]*WITHDRAWAL_WATERMARK_INVALID/);
  assert.match(annex, /\| A5-18 \|[^\n]*v2 bundle[^\n]*WITHDRAWAL_LEDGER_STALE/);
  assert.match(section('Open points for the operator'), /watermark format/);
});

test('impl-r1 P2-4: A5 does not say it amends nothing in force, and says what it changes of SC-006', () => {
  const status = annex.split('\n').find((l) => l.startsWith('**Status:**')) ?? '';
  assert.doesNotMatch(status, /amends nothing in force/);
  assert.match(status, /changes the behaviour of `restore` and the bundle version of \[SC-006\]/);
  assert.match(status, /amendment SC-006 needs[^.]*pending/);
});
