import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { TOOLS } from '../src/mcp_schema.ts';

// R-9: SC-009 adds one tool and changes none. The hashes are of each published tool object
// (name, description, schemas, annotations, version) as of commit 764d3ed, before SC-009.
const BEFORE: Record<string, string> = {
  cortex_status: '21c5954f6b036897919ae6743ce7deeeb418a86c6edc9284257b4b698d3f14a6',
  cortex_search: 'b0ab070197df6dccdba216be3052fbe577a9c957705efbaefca89b3739466f8b',
  cortex_get: 'f4481edd23a3532998a7655eb28ddc5d33d1c222114c49101a64b6f14f2c57b3',
};

test('R-9: the three earlier tools are published unchanged and cortex_find is the only new one', () => {
  assert.deepEqual(TOOLS.map(tool => tool.name).sort(), [...Object.keys(BEFORE), 'cortex_find'].sort());
  for (const tool of TOOLS.filter(value => value.name !== 'cortex_find')) {
    assert.equal(createHash('sha256').update(JSON.stringify(tool)).digest('hex'), BEFORE[tool.name], tool.name);
  }
});
