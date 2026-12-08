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

test('the approval receipt names the approved revision and records the G1 decision', () => {
  assert.ok(existsSync(RECEIPT), 'approval receipt exists');
  const receipt = read(RECEIPT);
  for (const field of ['Decision', 'Date', 'Mode', 'Approved revision', 'Contract']) {
    assert.match(receipt, new RegExp(`^\\| ${field} \\|`, 'm'), `receipt has field ${field}`);
  }
  assert.match(receipt, /`ca23aac1e572b5921c02c3eba682643d19c1086f`/, 'approved spec blob is pinned');
  assert.match(receipt, /\*\*G1 decision \(2026-12-08\): G1 is met\.\*\*/);
});

test('ROADMAP links the approval and marks G1 MET only with the acceptance receipt link', () => {
  const roadmap = read('ROADMAP.md');
  assert.ok(roadmap.includes('](docs/contracts/receipts/SC-006-approval.md)'), 'ROADMAP links the receipt');
  const g1 = roadmap.split('\n').find(line => line.startsWith('| G1 '));
  assert.ok(g1, 'G1 row exists');
  assert.match(g1, /\bMET\b.*EC-02-G1-acceptance\.md/);
});
