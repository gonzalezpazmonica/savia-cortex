import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {advice} from '../src/mcp_schema.ts';

const contract = readFileSync(join(import.meta.dirname, '..', 'docs/contracts/mcp-v0.md'), 'utf8');

test('the contract shows no tool error with the code alone', () => {
  for (const code of ['NOT_FOUND', 'IDENTITY_EXPIRED']) {
    assert.doesNotMatch(contract, new RegExp(`"text": "${code}"\\}\\]`), code);
    const full = JSON.stringify([{type: 'text', text: code}, advice(code)]);
    const shown = [...contract.matchAll(/`(\{"isError": true, "content": .*?\})`/g)]
      .map(match => match[1]!).filter(example => example.includes(`"${code}"`) && !example.includes('…'));
    assert.deepEqual(shown.map(example => JSON.stringify(JSON.parse(example).content)), [full], code);
  }
});

test('the contract does not pin one schema version for every tool', () => {
  assert.doesNotMatch(contract, /`schema_version` \(the string `"1"`\)/);
});
