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

const receipt = () => read('docs/contracts/receipts/SC-006-approval.md');

test('the EC-02 grant names the live PR #60, not the closed #49 (review P1-1)', () => {
  assert.match(receipt(), /PR #60[^\n]*replac\w+[^\n]*#49/i);
  assert.doesNotMatch(receipt(), /\(PR #49\)/);
  const log = read('CHANGELOG.md');
  assert.match(log, /#60/);
  assert.doesNotMatch(log, /PR #47 and PR #49/);
});

test('ROADMAP no longer says the EC-02 dependency review and scope are missing (review P2-1)', () => {
  assert.doesNotMatch(read('ROADMAP.md'), /still needs the dependency review/);
});

test('the receipt records what the dependency review covered (review P2-2)', () => {
  const text = receipt();
  for (const [what, pattern] of [
    ['node:sqlite built into Node', /node:sqlite/],
    ['Node floor from package.json', /22\.16\.0/],
    ['experimental status', /experimental/i],
    ['FTS5 compiled into Node SQLite', /FTS5[^\n]*(compiled|bundled|built)/i],
    ['license', /MIT/],
  ] as const) assert.match(text, pattern, `receipt does not record: ${what}`);
});

test('the receipt says the two pieces are two successive EC-02 cycles (review P2-3)', () => {
  assert.match(receipt(), /two (successive )?EC-02 cycles, one per PR/i);
});

test('the receipt records both EC-02 cycles (#47 and #60) as merged, as dated facts (review P2-H)', () => {
  const text = receipt();
  assert.match(text, /PR #47[^\n]*merged/i);
  assert.match(text, /PR #60[^\n]*merged/i);
  assert.doesNotMatch(text, /#60 is still open/i);
  assert.doesNotMatch(text, /PR #60[^\n]*(still )?(needs|awaits|pending)[^\n]*review/i);
  assert.doesNotMatch(text, /Each still needs an independent review before merge/);
  assert.match(text, /G1 is met/);
});

test('the receipt links both merges by commit and says the 2026-12-02 grant reference is not recorded (review P2-2)', () => {
  const text = receipt();
  assert.match(text, /PR #47[^\n]*`32364d5`/);
  assert.match(text, /PR #60[^\n]*`552aef6`/);
  assert.match(text, /grant reference: not recorded/i);
});

test('CHANGELOG keeps both the SC-006 receipt line and the SC-003 approval line after merging main (review P2-1)', () => {
  const log = read('CHANGELOG.md');
  assert.doesNotMatch(log, /^(<<<<<<<|=======|>>>>>>>)/m);
  assert.match(log, /SC-006 receipt/);
  assert.match(log, /SC-003 \(MCP stdio interface\) approved/);
});

test('the receipt does not tie node:sqlite being experimental to --experimental-strip-types (review P2-A)', () => {
  const text = receipt();
  assert.doesNotMatch(text, /experimental[^\n]*--experimental-strip-types/i);
  assert.match(text, /ExperimentalWarning/);
  assert.match(text, /--disable-warning=ExperimentalWarning/);
});

test('the receipt states SQLite is public domain, not MIT (review P2-B)', () => {
  const text = receipt();
  assert.doesNotMatch(text, /license MIT, as Node/);
  assert.match(text, /SQLite[^\n]*public domain/i);
});

test('the receipt says the 22.16.0 floor is not verified for FTS5 (review P2-C)', () => {
  assert.match(receipt(), /22\.16\.0[^\n]*not (yet )?verified[^\n]*FTS5|FTS5[^\n]*22\.16\.0[^\n]*not (yet )?verified/i);
});

test('ROADMAP marks G1 as MET with the 2026-12-08 owner decision and the receipt link', () => {
  const row = read('ROADMAP.md').split('\n').find((l) => l.startsWith('| G1 '));
  assert.ok(row, 'G1 row missing');
  assert.match(row, /MET \(2026-12-08, \[receipt\]\(docs\/contracts\/receipts\/EC-02-G1-acceptance\.md\)\)\s*\|\s*$/);
  assert.doesNotMatch(row, /NOT STARTED|IN PROGRESS/);
});

test('ADR-003 says the EC-02 entry conditions are met, not that EC-02 is met (review P2-D)', () => {
  const adr = read('docs/adr/ADR-003-sqlite-fts5-store.md');
  assert.doesNotMatch(adr, /so EC-02 is met/);
  assert.match(adr, /EC-02 entry conditions are met/);
});

test('the H1 preregistration CHANGELOG entry does not say G1 stays open (review P1)', () => {
  const entry = read('CHANGELOG.md').split('\n').find((l) => l.includes('docs/research/h1-preregistration.md'));
  assert.ok(entry, 'CHANGELOG entry for the H1 preregistration missing');
  assert.doesNotMatch(entry, /G1 stays open/);
  assert.match(entry, /G1 is met/);
  assert.match(entry, /G2[^.]*reading only/);
});

test('the H1 preregistration notes that the thesis arXiv link for the preprint is not checked here (review P2)', () => {
  const text = read('docs/research/h1-preregistration.md');
  assert.match(text, /2608\.29606/);
  assert.match(text, /2608\.29606[^\n]*(not checked|no se comprob|not verified|no verificad)/i);
});
