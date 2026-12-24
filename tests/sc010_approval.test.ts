// SC-010 is approved and built: the spec, its receipt and the documents say so, and no more than that.
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { test } from 'node:test';

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const RECEIPT = 'docs/contracts/receipts/SC-010-approval.md';
const spec = () => read('docs/specs/SC-010-batch-load.md');

test('the spec is approved, links its receipt and no longer says nothing is implemented', () => {
  const status = spec().split('\n').find(line => line.startsWith('**Status:**'))!;
  assert.match(status, /^\*\*Status:\*\* APPROVED/);
  assert.ok(status.includes('](../contracts/receipts/SC-010-approval.md)'), 'status links the receipt');
  assert.match(status, /`src\/batch\.ts`/);
  assert.doesNotMatch(spec(), /This spec is not approved|Nothing here is implemented|There is no batch command/);
});

test('the receipt records the written answer verbatim, the exact scope and what it does not grant', () => {
  assert.ok(existsSync(new URL(`../${RECEIPT}`, import.meta.url)), 'receipt exists');
  const receipt = read(RECEIPT);
  for (const field of ['Decision', 'Date', 'Mode', 'Grant reference', 'Approved revision', 'Contract']) {
    assert.match(receipt, new RegExp(`^\\| ${field} \\|`, 'm'), `receipt has field ${field}`);
  }
  assert.match(receipt, /«Apruebo SC-009 y los que sean necesarios para seguir avanzando\. Necesitamos agilizar el desarrollo de Cortex»/);
  assert.match(receipt, /^\| Date \| 2026-12-23 \|$/m);
  assert.match(receipt, /does not name SC-010/);
  assert.match(receipt, /`4f9e74e[0-9a-f]*`/);
  assert.match(receipt, /## What this approval does not do/);
  assert.match(receipt, /No cycle contract/);
  for (const open of ['D2', 'D7']) assert.match(receipt, new RegExp(`${open}[^\\n]*not written`), `${open} stays pending`);
});

test('the guide states the client rules of the spec and the CHANGELOG records the build', () => {
  const guide = read('docs/guides/local-claude-code.md');
  assert.match(guide, /cortex -- batch/);
  assert.match(guide, /revision time, not the time of the run/);
  assert.match(guide, /document id, section id and the revision/);
  assert.match(guide, /restored database is not a target for resubmission/);
  assert.match(read('CHANGELOG.md'), /Implements SC-010/);
});
