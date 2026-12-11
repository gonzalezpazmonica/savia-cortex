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

test('A5 requires restore of a bundle without manifest to warn, as a verifiable criterion', () => {
  assert.match(annex, /WITHDRAWALS_NOT_COVERED/);
  assert.match(annex, /\| A5-4 \|[^\n]*WITHDRAWALS_NOT_COVERED/);
});
