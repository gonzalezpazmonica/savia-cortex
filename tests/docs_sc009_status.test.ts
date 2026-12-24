// What a reader of the documentation must learn about `find` before using it (SC-009 review).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { RULES } from '../src/relevance.ts';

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

test('the contract and the spec declare that edits of the index table itself are not noticed', () => {
  for (const text of [contract(), section(spec, '## Declared limits')]) {
    assert.match(text, /edited from outside/);
    assert.match(text, /fewer records/);
    assert.match(text, /`UNAVAILABLE`[^.]*writable open does not repair/);
  }
});

test('the exam report says what attests that the registration came before the run', () => {
  const text = section('docs/research/sc009-exam.md', '## What was registered before the run');
  assert.match(text, /local commit dates/);
  assert.match(text, /pushed together/);
});
