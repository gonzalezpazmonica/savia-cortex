import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import { test } from 'node:test';

// Review r1 fix (aud2-cortex-main2, P2): the suite must not leave withdrawal mirrors in the real
// home of whoever runs it (docs/contracts/cycles.md: discard the temporary synthetic store).
test('the test run keeps the withdrawal mirror inside a temporary directory', () => {
  const state = process.env.CORTEX_STATE_DIR;
  assert.ok(state, 'CORTEX_STATE_DIR must be set by the test script');
  assert.ok(!relative(resolve(tmpdir()), resolve(state)).startsWith('..'), 'it must live under the temp dir');
});

// Review r1 (aud2-cortex-main2, P2-1 blocking): the acceptance scripts run the same tests outside
// `npm test`, so each one that starts `--test` must also keep the mirror out of the real home.
test('every script that runs node --test keeps the mirror in a temporary directory', () => {
  const dir = resolve(import.meta.dirname, '..', 'scripts');
  const offenders: string[] = [];
  for (const name of readdirSync(dir)) {
    const text = readFileSync(join(dir, name), 'utf8');
    if (!/--test\b/.test(text)) continue;
    // Only the preload gives the run a home of its own: fixing CORTEX_STATE_DIR leaves the real one.
    if (!/--import[ =]\S*tests\/support\/state_dir\.ts/.test(text)) offenders.push(name);
  }
  assert.deepEqual(offenders, []);
});
