import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

// The four annexes proposed for the gaps of the adversarial conformance table
// are specifications. Each must stay a proposal, state its negative scenario
// with a closed outcome, and say which gate would run it after G1.
const annexes = [
  'SC-007-A2-cache-policy-revision.md',
  'SC-007-A3-deletion-receipt.md',
  'SC-007-A4-source-validity.md',
  'SC-006-A1-unknown-schema-restore.md',
];

for (const name of annexes) {
  const text = readFileSync(new URL(`../docs/specs/${name}`, import.meta.url), 'utf8');
  test(`${name}: proposal only, amends nothing in force`, () => {
    assert.match(text, /\*\*Status:\*\* PROPOSED\./);
    assert.match(text, /This annex amends nothing in force/);
    assert.match(text, /G1 closed/);
    assert.doesNotMatch(text, /\*\*Status:\*\* (APPROVED|IMPLEMENTED)/);
  });
  test(`${name}: tests, negative scenarios and a gate`, () => {
    const rows = text.split('\n').filter((l) => /^\| [A-Z0-9]+-\d+ \|/.test(l));
    assert.ok(rows.length >= 6, 'too few acceptance tests');
    assert.match(text, /negative scenarios are/i);
    assert.match(text, /closed failure/);
    assert.match(text, /## Cycle and gate[\s\S]*gates? G\d/);
  });
}

test('conformance table counts match its rows and the CHANGELOG', () => {
  const doc = readFileSync(new URL('../docs/research/adversarial-case-conformance.md', import.meta.url), 'utf8');
  const rows = doc.split('\n').filter((l) => /^\| ADV-\d+ \|/.test(l));
  const count = (re: RegExp) => rows.filter((l) => re.test(l)).length;
  assert.equal(rows.length, 20);
  const covered = count(/\| Covered( by text only)? \|$/);
  const partial = count(/\| Partial \|$/);
  const gap = count(/\| Gap( \(not adopted\))? \|$/);
  assert.deepEqual([covered, partial, gap], [7, 9, 4]);
  const changelog = readFileSync(new URL('../CHANGELOG.md', import.meta.url), 'utf8');
  assert.match(changelog, /7 covered, 9 partial and 4 gaps/);
});
