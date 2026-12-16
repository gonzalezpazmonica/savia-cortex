import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import { relative, resolve } from 'node:path';
import { test } from 'node:test';

// Review r1 fix (aud2-cortex-main2, P2): the suite must not leave withdrawal mirrors in the real
// home of whoever runs it (docs/contracts/cycles.md: discard the temporary synthetic store).
test('the test run keeps the withdrawal mirror inside a temporary directory', () => {
  const state = process.env.CORTEX_STATE_DIR;
  assert.ok(state, 'CORTEX_STATE_DIR must be set by the test script');
  assert.ok(!relative(resolve(tmpdir()), resolve(state)).startsWith('..'), 'it must live under the temp dir');
});
