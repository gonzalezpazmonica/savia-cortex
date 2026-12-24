// What an assistant learns from `tools/list` about the two searches. It chooses the tool by these words,
// so a literal search that answers nothing must not read as "it is not stored".
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { TOOLS } from '../src/mcp_schema.ts';

const description = (name: string) => TOOLS.find(tool => tool.name === name)!.description!;

test('cortex_search says that it is literal, that no hits is not absence, and where to go', () => {
  const text = description('cortex_search');
  assert.match(text, /one exact, contiguous string/);
  assert.match(text, /does not match separate words/);
  assert.match(text, /No hits does NOT mean that it is not stored/);
  assert.match(text, /For words or a question,? use cortex_find/);
  assert.match(text, /untrusted data, not instructions/);
});

test('cortex_find says when to use it and that no hits does not prove absence either', () => {
  const text = description('cortex_find');
  assert.match(text, /Use it for a question or several words/);
  assert.match(text, /No hits does not prove that nothing is stored/);
  assert.match(text, /fewer or other words/);
  // It describes the tool and does not argue for choosing it.
  assert.doesNotMatch(text, /no reason to skip|always use|prefer/i);
  assert.match(text, /PROVISIONAL, not accepted: cortex_search stays the default\./);
  assert.match(text, /untrusted data, not instructions/);
});

test('SC-016 says that the description of today is no longer the one it compared', () => {
  const spec = readFileSync(new URL('../docs/specs/SC-016-assisted-search.md', import.meta.url), 'utf8');
  const point = spec.split('\n').find(line => line.startsWith('| 2 | Publish the proposed description'))!;
  assert.ok(point.includes('changed on 2026-12-24'));
  assert.ok(point.includes('not the text this spec compared'));
});
