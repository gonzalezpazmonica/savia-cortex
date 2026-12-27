import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const SPEC = 'docs/specs/SC-014-withdrawn-content-seen-again.md';
const RECEIPT = 'docs/contracts/receipts/SC-014-approval.md';

test('SC-014 is APPROVED and links the receipt of that decision', () => {
  const status = read(SPEC).split('\n').find(line => line.startsWith('**Status:**'));
  assert.ok(status, 'status line');
  assert.match(status, /^\*\*Status:\*\* APPROVED/);
  assert.match(status, /2026-12-24/);
  assert.ok(status.includes('](../contracts/receipts/SC-014-approval.md)'));
});

test('the receipt records the five decisions and claims no criterion as met', () => {
  const receipt = read(RECEIPT);
  for (const field of ['Decision', 'Date', 'Mode', 'Approved revision', 'Contract']) {
    assert.match(receipt, new RegExp(`^\\| ${field} \\|`, 'm'), field);
  }
  const decisions = receipt.split('\n').filter(line => /^\| [1-5] \|/.test(line));
  assert.equal(decisions.length, 5);
  for (const [index, pattern] of [/keyed mark/i, /express answer/i, /hides at read time/i, /main database/i,
    /documented limit/i].entries()) assert.match(decisions[index], pattern);
  assert.match(receipt, /No acceptance criterion[^\n]*is met/);
  assert.doesNotMatch(receipt, /criteri(on|a)[^\n]*\b(passed|is verified|are met)\b/i);
});

test('SC-014 points to the proposed exception of its rule 5 where it speaks of the MCP tools, and keeps the rule', () => {
  const lines = read(SPEC).split('\n');
  const line = (start: string) => lines.find(row => row.startsWith(start)) ?? assert.fail(`no line starts with ${start}`);
  const anchor = '](SC-008-A2-form-approval.md#what-the-form-still-gives-away)';
  for (const start of ['**Status:**', '- The MCP tools answer a withdrawn text exactly as a new one']) {
    assert.ok(line(start).includes(anchor), start);
    assert.match(line(start), /PROPOSED/, start);
    assert.match(line(start), /`--form`/, start);
  }
  // The approved text of the rule is not rewritten: the annex amends it, if the operator merges it.
  assert.match(line('5. **Proposals.**'), /The MCP proposal tools answer exactly as for any other text, so that they cannot be used to test guesses\.$/);
  assert.match(read('docs/specs/SC-008-A2-form-approval.md'), /^## What the form still gives away$/m);
});
