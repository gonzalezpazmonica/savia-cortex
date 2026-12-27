// What a reader of the documentation must learn about `find` before using it (SC-009 review).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { TOOLS } from '../src/mcp_schema.ts';
import { queryTerms, RULES } from '../src/relevance.ts';
import { READ_BUSY_TIMEOUT_MS } from '../src/store.ts';

const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
// The text from a heading up to the next heading.
const section = (path: string, heading: string) => {
  const after = read(path).split(`\n${heading}\n`)[1];
  assert.ok(after !== undefined, `${path} has no heading ${heading}`);
  return after.split(/^#{1,4} /m)[0];
};
const spec = 'docs/specs/SC-009-relevance-search.md';
const contract = () => section('docs/contracts/mcp-v0.md', '## cortex_find');

test('the guide, the contract and the spec status say that find failed its acceptance exam', () => {
  for (const text of [section('docs/guides/local-claude-code.md', '### Ask with your own words: `find`'), contract()]) {
    assert.match(text, /failed its acceptance exam/);
    assert.match(text, /\(\.\.\/research\/sc009-exam\.md\)/);
  }
  const status = read(spec).split('\n').find(line => line.startsWith('**Status:**'))!;
  assert.match(status, /APPROVED/);
  assert.match(status, /not accepted/);
  assert.match(status, /\(\.\.\/research\/sc009-exam\.md\)/);
});

test('the spec gives the numbers in force beside the ones it was approved with, and links the change', () => {
  const rules = section(spec, '## Matching rules');
  assert.ok(rules.includes(`max(${RULES.stemKeeps}, length − ${RULES.stemDrops})`), 'prefix in force');
  assert.ok(rules.includes(`up to ${RULES.floorOneUpTo} terms`), 'floor in force');
  assert.match(rules, /\(\.\.\/research\/sc009-development\.md\)/);
});

test('the contract and the spec say what is compared with the records and what is not', () => {
  for (const text of [contract(), section(spec, '## Declared limits')]) {
    assert.match(text, /compares? (the rows of )?the index with the records/);
    assert.match(text, /`_data`, `_idx` and `_docsize`[^.]*not compared/);
  }
});

test('the spec declares that two forms of a word count as two matches', () => {
  assert.deepEqual(queryTerms('limite limitado').searched, ['limite', 'limitado']);
  assert.match(section(spec, '## Declared limits'), /two forms of the same word count as two terms/);
});

test('the floor by document is an approved amendment, beside the approved rule', () => {
  const text = section(spec, '## Amendments approved on 2026-12-24');
  assert.equal(text.match(/^[1-4]\. /gm)?.length, 4);
  assert.match(text, /same `source_ref`/);
  assert.ok(text.includes(`${RULES.floorOwn === 2 ? 'two' : RULES.floorOwn} of its own`), 'own terms in force');
  assert.match(text, /\(\.\.\/contracts\/receipts\/SC-009-provisional\.md\)/);
  assert.match(contract(), /same `source_ref`/);
  for (const value of [read(spec), contract()]) assert.doesNotMatch(value, /PROPOSED|not approved by the operator/);
});

// The last measurement of the code (docs/research/sc009-after-exam.md) beside the thresholds of the spec.
const FIGURES = [/28 of 45[^.;]*62 %[^.;]*70 %/, /4 of 12[^.;]*33 %[^.;]*60 %/, /17 of 32[^.;]*53 %[^.;]*60 %/];

test('the guide and the contract say find is provisional, with its figures; the tool description, without them', () => {
  const guide = section('docs/guides/local-claude-code.md', '### Ask with your own words: `find`');
  for (const text of [guide, contract()]) {
    assert.match(text, /PROVISIONAL, not accepted/i);
    for (const figure of FIGURES) assert.match(text, figure);
    assert.match(text, /already used/);
    assert.match(text, /`?(cortex_)?search`? (stays|is still) the default/);
  }
  // SC-003-A1: the description says provisional; the exam that find failed is in the contract.
  const tool = TOOLS.find(value => value.name === 'cortex_find')!.description!;
  assert.match(tool, /PROVISIONAL, not accepted/);
  assert.doesNotMatch(tool, /%/);
  assert.match(contract(), /25 of 45 \(55\.6 %, threshold 70 %\)/);
  assert.match(read('docs/research/sc009-exam.md'), /25 of 45 \(55\.6 %\)/);
});

test('the receipt records what is approved and what is not, and accepts nothing', () => {
  const path = 'docs/contracts/receipts/SC-009-provisional.md';
  assert.match(read(path), /not a signed acceptance/);
  assert.match(section(path, '## Approved'), /four amendments/);
  assert.match(section(path, '## Approved'), /provisional/i);
  const not = section(path, '## Not approved');
  assert.match(not, /SC-009 is still not accepted/);
  assert.match(not, /[Tt]hresholds do not change/);
  for (const figure of FIGURES) assert.match(read(path), figure);
  assert.match(read(spec).split('\n').find(line => line.startsWith('**Status:**'))!, /PROVISIONAL/);
});

test('the batch spec warns that its times were taken without the index of find, and what was done about B12', () => {
  const text = section('docs/specs/SC-010-batch-load.md', '### Times with the relevance index of `find`');
  assert.match(text, /measured without the relevance index/);
  assert.match(text, /B12[^.]*failed[^.]*`UNAVAILABLE`/);
  assert.match(text, /\(SC-009-relevance-search\.md\)/);
  assert.match(text, new RegExp(`reader now waits ${READ_BUSY_TIMEOUT_MS / 1000} s`));
  // Why not another layout of the index: the floor without it, and what writes it.
  assert.match(text, /secure_delete/);
  assert.match(text, /no relevance index/);
});

test('the contract says what the wait for a lock does to replies and to a disconnect', () => {
  const seconds = READ_BUSY_TIMEOUT_MS / 1000;
  for (const heading of ['## Disconnect', '## Call limits and cancellation']) {
    assert.match(section('docs/contracts/mcp-v0.md', heading), new RegExp(`waits? (for )?(up to )?${seconds} s [^.]*lock`), heading);
  }
  assert.match(section('docs/contracts/mcp-v0.md', '## Disconnect'), /2000 ms[^.]*not (met|kept)/);
});

test('the threat coverage note gives the wait in force for a reader', () => {
  const line = read('docs/research/threat-coverage-v0.md').split('\n').find(value => value.includes('READ_BUSY_TIMEOUT_MS'))!;
  const inForce = String(READ_BUSY_TIMEOUT_MS).replace(/\B(?=(\d{3})+$)/g, ' ');
  assert.match(line, new RegExp(`now ${inForce} ms`));
});

test('the batch spec records the accepted departure from D3, the repeated runs of B12 and what revoke does now', () => {
  const b12 = section('docs/specs/SC-010-batch-load.md', '### Times with the relevance index of `find`');
  assert.match(b12, /departs from D3[^.]*operator accepted[^.]*2026-12-24/);
  assert.match(b12, /20 consecutive runs[^.]*no `UNAVAILABLE`/);
  assert.match(b12, /15 [^.]*3\.5 to 12[^.]*58 to 88/);
  const over = section('docs/specs/SC-010-batch-load.md', '### A record with more derived records than the limit');
  assert.match(over, /`revoke`[^.]*now[^.]*`cache_spill=OFF`/);
  const receipt = section('docs/contracts/receipts/SC-009-provisional.md', '## Approved');
  assert.match(receipt, new RegExp(`${READ_BUSY_TIMEOUT_MS / 1000} s[^.]*D3`));
  assert.match(receipt, /disconnect[^.]*that long/);
  assert.match(section('docs/contracts/mcp-v0.md', '## Disconnect'), /operator accepted[^.]*2026-12-24/);
  for (const path of ['docs/specs/SC-010-batch-load.md', 'docs/contracts/receipts/SC-009-provisional.md',
    'docs/contracts/mcp-v0.md']) {
    assert.doesNotMatch(read(path), /not yet confirmed|pending the operator/, path);
  }
});

test('the work after the exam publishes both halves and claims no acceptance', () => {
  const text = read('docs/research/sc009-after-exam.md');
  assert.match(text, /Nothing here is acceptance evidence/);
  assert.match(text, /\| tune \|/);
  assert.match(text, /\| check \|/);
});

test('the exam report says what attests that the registration came before the run', () => {
  const text = section('docs/research/sc009-exam.md', '## What was registered before the run');
  assert.match(text, /local commit dates/);
  assert.match(text, /pushed together/);
});
