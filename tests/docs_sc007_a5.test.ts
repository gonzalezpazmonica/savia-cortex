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
