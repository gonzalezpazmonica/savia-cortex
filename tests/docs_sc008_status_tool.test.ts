import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

// P2-8 of the S7 review: the documents that name the proposal tools follow what is built.
test('the documents that list the proposal tools name cortex_proposal_status', () => {
  const section = read('docs/contracts/mcp-v0.md').split('## Proposal tools')[1].split('\n## ')[0];
  assert.match(section, /cortex_proposal_status/);
  const current = read('docs/specs/SC-008-mcp-proposals.md').split('## Current state')[1].split('\n## ')[0];
  assert.match(current, /cortex_proposal_status/);
});

test('the G2 plan does not say that the grants of EC-04 cover only the read side', () => {
  assert.doesNotMatch(read('docs/plans/g2-mcp-stdio.md'), /EC-04 still covers only the read side/);
});
