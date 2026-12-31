// What the union of the three lines of work left in the documents.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

test('the entry of corrections is once in the changelog, and it is the one in force', () => {
  const entries = read('CHANGELOG.md').split('\n').filter(line => line.startsWith('- A note can be corrected with one decision'));
  assert.equal(entries.length, 1, entries.join('\n'));
  assert.ok(!entries[0]!.includes('No MCP tool creates a correction yet'));
});

test('what a join leaves behind names the use counts, in both guides', () => {
  const left = read('docs/guides/join-stores.md').split('## What does not come')[1]!.split('##')[0]!;
  assert.match(left, /use counts/);
  assert.match(read('docs/guides/use-counts.md'), /join/);
});
