// What a reader of the documentation must learn about `find` before using it (SC-009 review).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { queryTerms, RULES } from '../src/relevance.ts';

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

test('the floor by document is marked as a proposal, beside the approved rule', () => {
  const text = section(spec, '## Proposed amendments, not approved');
  assert.match(text, /PROPOSED/);
  assert.match(text, /same `source_ref`/);
  assert.ok(text.includes(`${RULES.floorOwn === 2 ? 'two' : RULES.floorOwn} of its own`), 'own terms in force');
  assert.match(contract(), /same `source_ref`/);
  assert.match(contract(), /PROPOSED/);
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
