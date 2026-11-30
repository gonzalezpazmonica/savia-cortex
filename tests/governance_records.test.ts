import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { test } from 'node:test';

const read = (path: string) => readFileSync(path, 'utf8');
const SPEC = 'docs/specs/SC-006-deterministic-first-slice.md';
const RECEIPT = 'docs/contracts/receipts/SC-006-approval.md';

test('SC-006 records the interactive owner approval required by EC-02', () => {
  const status = read(SPEC).split('\n').find(line => line.startsWith('**Status:**'));
  assert.ok(status, 'SC-006 has a status line');
  assert.match(status, /^\*\*Status:\*\* APPROVED by the owner on 2026-12-01 \(interactive question\)/);
  assert.ok(status.includes('](../contracts/receipts/SC-006-approval.md)'), 'status links the approval receipt');
});

test('the approval receipt names the approved revision and keeps G1 open', () => {
  assert.ok(existsSync(RECEIPT), 'approval receipt exists');
  const receipt = read(RECEIPT);
  for (const field of ['Decision', 'Date', 'Mode', 'Approved revision', 'Contract']) {
    assert.match(receipt, new RegExp(`^\\| ${field} \\|`, 'm'), `receipt has field ${field}`);
  }
  assert.match(receipt, /`ca23aac1e572b5921c02c3eba682643d19c1086f`/, 'approved spec blob is pinned');
  assert.match(receipt, /\*\*G1 is not met\.\*\*/);
});

test('ROADMAP links the approval and does not mark G1 complete without execution evidence', () => {
  const roadmap = read('ROADMAP.md');
  assert.ok(roadmap.includes('](docs/contracts/receipts/SC-006-approval.md)'), 'ROADMAP links the receipt');
  const g1 = roadmap.split('\n').find(line => line.startsWith('| G1 '));
  assert.ok(g1, 'G1 row exists');
  assert.doesNotMatch(g1, /\b(DONE|MET|COMPLETE|COMPLETED|PASSED)\b/);
});
