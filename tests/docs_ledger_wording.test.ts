import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');

test('CHANGELOG decision line names the mirror copy and keeps the required ledger next to the database (r1 P2-2)', () => {
  const line = read('CHANGELOG.md').split('\n').find((l) => l.includes('aud2-cortex-main2, operator, 2026-12-17'));
  assert.ok(line, 'decision line present');
  assert.match(line, /mirror copy/);
  assert.match(line, /<database>\.withdrawn/);
  assert.doesNotMatch(line, /side record of withdrawals is kept by default/);
});

test('README does not promise an override that the preload does not do (r1 P3-1)', () => {
  const readme = read('README.md');
  assert.doesNotMatch(readme, /overriding any value the caller set/);
  assert.match(readme, /unless the caller already set a non-empty `CORTEX_STATE_DIR`/);
  assert.match(readme, /relative `XDG_STATE_HOME` is ignored/);
});
