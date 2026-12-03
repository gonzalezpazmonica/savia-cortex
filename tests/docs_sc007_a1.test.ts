import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

// The SC-007 annex A1 is a specification. Its rules must reproduce its own
// founding scene, and its acceptance criteria must be single-valued tests.
const annex = readFileSync(new URL('../docs/specs/SC-007-A1-source-withdrawal-slice.md', import.meta.url), 'utf8');
const section = (title: string) => {
  const start = annex.indexOf(`## ${title}`);
  assert.ok(start >= 0, `missing section: ${title}`);
  const next = annex.indexOf('\n## ', start + 1);
  return annex.slice(start, next < 0 ? undefined : next);
};
const rule = (n: number) => section('Rules').split('\n').find((l) => l.startsWith(`${n}. `)) ?? '';
const acRow = (id: string) => annex.split('\n').find((l) => l.startsWith(`| ${id} |`)) ?? '';

test('P1-1: the founding scene follows from the rules as written', () => {
  // Rule 4 must let the operator withdraw a whole group, citing a correction.
  assert.match(rule(4), /group/i, 'rule 4 does not define withdrawal by group');
  assert.match(rule(4), /cit(es|ing)/i, 'rule 4 does not say a withdrawal cites its reason');
  // Step 2 must be an explicit operator action on G-A, not a derived supposition.
  const scene = section('Founding scene (synthetic fixture)');
  assert.doesNotMatch(scene, /withdraws the decisive assumption/);
  assert.match(scene, /operator withdraws[^\n]*G-A[^\n]*S3/i);
  // S3 is a correction record: it is not support, so it has no group.
  const s3 = scene.split('\n').find((l) => l.startsWith('| S3 |')) ?? '';
  assert.doesNotMatch(s3, /G-C/);
  assert.match(s3, /no group/i);
});

test('P1-1: an acceptance test walks the whole scene, steps 1 to 3', () => {
  const rows = annex.split('\n').filter((l) => /^\| A1-\d+ \|/.test(l));
  assert.ok(rows.some((r) => /S1/.test(r) && /S4/.test(r) && /S5/.test(r) && /abstain/i.test(r)), 'no end-to-end scene test');
});

test('P2-1: A1-4 has one expected outcome, the abstention of rule 3', () => {
  const row = acRow('A1-4');
  assert.ok(row, 'A1-4 missing');
  assert.doesNotMatch(row, /\bor\b/i, 'A1-4 admits two outcomes');
  assert.match(row, /abstain/i);
});

test('P2-2: unknown independence has a deterministic rule', () => {
  const r = rule(2);
  assert.doesNotMatch(r, /nearest known origin/);
  assert.match(r, /declares/i);
  assert.match(r, /no independent support/i);
});

test('P2-3: adoption rule is unambiguous and the comparator reader is bounded', () => {
  const sec = section('Comparator and adoption rule');
  assert.doesNotMatch(sec, /does not beat[^\n]*both measures/);
  assert.match(sec, /improves neither/i);
  assert.match(sec, /EC-03/);
  assert.match(sec, /local/i);
});

test('P2-4: contradiction limit is stated and A1-8 asks for both permitted sources', () => {
  assert.match(section('Scope'), /contradiction[^\n]*never changes the state/i);
  assert.match(acRow('A1-8'), /both permitted sources/);
});
