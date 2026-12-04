import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import {
  conditionalPower,
  lowerCritical,
  mcnemarExactPower,
  renderReport,
} from '../scripts/power_v01.ts';

const SCRIPT = 'scripts/power_v01.ts';

function run(): string {
  const result = spawnSync(process.execPath, ['--experimental-strip-types', '--disable-warning=ExperimentalWarning', SCRIPT], {
    encoding: 'utf8',
  });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
  return result.stdout;
}

test('critical values match the published two-sided 5% sign-test table', () => {
  // Two-sided alpha = 0.05 sign-test critical values (reject when the smaller
  // count is <= k), as tabulated in standard nonparametric tables and
  // recomputed independently with Python math.comb.
  const table: Record<number, number> = {5: -1, 6: 0, 8: 0, 9: 1, 11: 1, 12: 2, 15: 3, 17: 4, 20: 5, 25: 7, 30: 9};
  for (const [d, k] of Object.entries(table)) assert.equal(lowerCritical(Number(d), 0.05), k, `d=${d}`);
});

test('hand-computed reference powers', () => {
  // n <= 5: the smallest two-sided exact p-value is 2/32 > 0.05, so power is 0.
  for (let n = 0; n <= 5; n++) assert.equal(mcnemarExactPower(n, 0.5, 0.2, 0.05), 0);
  // n = 6, every pair discordant, P(C wins) = 0.75: reject only at 6-0 or 0-6.
  // Power = 0.75^6 + 0.25^6 = (729 + 1) / 4096.
  assert.ok(Math.abs(mcnemarExactPower(6, 1, 0.5, 0.05) - 730 / 4096) < 1e-12);
  // 11 discordant pairs, theta = 5/6 (15 % discordance, +10 pp): reject at B >= 10 or B <= 1.
  // (5^11 + 11*5^10 + 1 + 11*5) / 6^11 = 156250056 / 362797056.
  assert.ok(Math.abs(conditionalPower(11, 5 / 6, 0.05) - 156250056 / 362797056) < 1e-12);
});

test('power grows with the effect and, across doublings, with the number of pairs', () => {
  for (const piD of [0.1, 0.2, 0.3, 0.4]) {
    let previous = -1;
    for (let step = 0; step * 0.025 <= piD + 1e-12; step++) {
      const value = mcnemarExactPower(72, piD, step * 0.025, 0.05);
      assert.ok(value > previous, `piD=${piD} delta=${step * 0.025}`);
      previous = value;
    }
    assert.ok(mcnemarExactPower(72, piD, 0, 0.05) <= 0.05, 'size must not exceed alpha');
    const ladder = [36, 72, 144, 288, 576].map(n => mcnemarExactPower(n, piD, 0.1, 0.05));
    for (let i = 1; i < ladder.length; i++) assert.ok(ladder[i] > ladder[i - 1], `piD=${piD} n step ${i}`);
  }
});

test('the script output is deterministic and matches the published report', () => {
  const first = run();
  assert.equal(run(), first);
  assert.equal(first, renderReport());
  assert.match(first, /n = 72/);
  const report = readFileSync('docs/research/v0.1-power-analysis.md', 'utf8');
  assert.ok(report.includes(first.trim()), 'the report must embed the script output verbatim');
});

test('the report does not cite unverifiable internal documents', () => {
  const report = readFileSync('docs/research/v0.1-power-analysis.md', 'utf8');
  assert.doesNotMatch(report, /internal review|thesis-soundness/i);
});

test('CHANGELOG.md ends with exactly one newline (git diff --check clean)', () => {
  const changelog = readFileSync('CHANGELOG.md', 'utf8');
  assert.ok(changelog.endsWith('\n'));
  assert.ok(!changelog.endsWith('\n\n'), 'no blank line at end of file');
});
