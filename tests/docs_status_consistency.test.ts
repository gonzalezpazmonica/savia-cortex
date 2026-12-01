import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

// Status documents must say what the merged tree does. Each check finds its
// sentence by pattern, never by line number.
const read = (file: string) => readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');

test('CHANGELOG records the runtime, spec and contract changes of the integration (P2-1)', () => {
  const log = read('CHANGELOG.md');
  for (const [what, pattern] of [
    ['FTS5 index per namespace', /FTS5 index/i],
    ['UNAVAILABLE on a read-only base without index', /UNAVAILABLE/],
    ['identity expiry', /expires_at[\s\S]*IDENTITY_EXPIRED|IDENTITY_EXPIRED[\s\S]*expires_at/],
    ['local installer', /scripts\/install_local\.sh|local installer/i],
    ['offline check script', /scripts\/offline_check\.sh/],
    ['ADR-003', /ADR-003/],
    ['SC-006 approval', /SC-006[^\n]*approv/i],
    ['SC-008 spec', /SC-008/],
  ] as const) assert.match(log, pattern, `CHANGELOG does not record: ${what}`);
});

test('ROADMAP, ADR-003 and the SC-006 receipt match the merged state (P2-2)', () => {
  const roadmap = read('ROADMAP.md');
  assert.doesNotMatch(roadmap, /Merge the SC-005 capability ledger \(draft PR/);
  assert.doesNotMatch(roadmap, /also needs SC-006 approved interactively/);
  assert.doesNotMatch(read('docs/adr/ADR-003-sqlite-fts5-store.md'), /SC-005 and SC-006 stay PROPOSED/);
  assert.doesNotMatch(read('docs/contracts/receipts/SC-006-approval.md'), /unmerged draft branch/);
});

test('one coherent Node.js floor story: 22.16.0 everywhere it is stated (P2-3)', () => {
  assert.doesNotMatch(read('CHANGELOG.md'), /Node\.js 22\.13 to 22\.15/);
  assert.doesNotMatch(read('src/store.ts'), /22\.13-22\.15/);
  const floor = JSON.parse(read('package.json')).engines.node.replace(/^>=/, '');
  const guide = read('docs/guides/local-claude-code.md');
  assert.doesNotMatch(guide, /22\.13\.0/);
  assert.match(guide, new RegExp(floor.replaceAll('.', '\\.')));
});

test('the MCP contract documents the check order for an expired identity (P2-6)', () => {
  const contract = read('docs/contracts/mcp-v0.md');
  assert.match(contract, /IDENTITY_EXPIRED/);
  assert.match(contract, /task[\s\S]{0,200}INVALID_INPUT[\s\S]{0,300}IDENTITY_EXPIRED|IDENTITY_EXPIRED[\s\S]{0,300}task[\s\S]{0,200}INVALID_INPUT/);
});
