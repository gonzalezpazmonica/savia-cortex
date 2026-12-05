import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { test } from 'node:test';

// Status documents must say what the merged tree does. Each check finds its
// sentence by pattern, never by line number.
const read = (file: string) => readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');

test('CHANGELOG records the runtime, spec and contract changes of the integration (P2-1)', () => {
  const log = read('CHANGELOG.md');
  for (const [what, pattern] of [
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

test('identity expiry is implemented where the status documents say it is (P2-2, P2-3)', () => {
  assert.ok(read('src/identity.ts').includes('expiresAt'));
  assert.match(read('src/cli.ts'), /IDENTITY_EXPIRED/);
  assert.match(read('src/mcp.ts'), /IDENTITY_EXPIRED/);
  assert.match(read('docs/contracts/mcp-v0.md'), /IDENTITY_EXPIRED/);
  assert.match(read('docs/guides/local-claude-code.md'), /expires_at/);
  assert.match(read('docs/guides/local-claude-code.md'), /IDENTITY_EXPIRED/);
});

test('the guide does not claim expiry refuses discovery, which keeps answering (r1 P2-5)', () => {
  const guide = read('docs/guides/local-claude-code.md');
  assert.doesNotMatch(guide, /refuses every request/);
  assert.match(guide, /refuses every tool call and every command[^\n]*IDENTITY_EXPIRED/);
});

test('expires_at is validated by the store timestamp validator, not a copy (r1 P2-3)', async () => {
  const store = await import('../src/store.ts');
  assert.equal(typeof (store as Record<string, unknown>).timestamp, 'function');
  assert.doesNotMatch(read('src/identity.ts'), /\\d\{4\}-\\d\\d-\\d\\dT/);
});

test('identity.ts imports timestamp from the store, however a copy would be spelled (r2 P2-10)', () => {
  const source = read('src/identity.ts');
  assert.match(source, /import\s*\{[^}]*\btimestamp\b[^}]*\}\s*from\s*'\.\/store\.ts'/);
  assert.doesNotMatch(source, /\[0-9\]\{4\}|\\d\{4\}|\bDate\.UTC\b/);
});

test('status documents only name scripts that exist in the tree', () => {
  for (const file of ['CHANGELOG.md', 'docs/guides/local-claude-code.md']) {
    for (const [script] of read(file).matchAll(/scripts\/[\w.-]+\.sh/g)) {
      assert.ok(existsSync(new URL(`../${script}`, import.meta.url)), `${file} names ${script}, which does not exist`);
    }
  }
});
