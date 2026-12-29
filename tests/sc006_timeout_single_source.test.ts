import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

// The scenario bounds each CLI command; the acceptance test sizes its outer guard
// from that bound. Both must read one constant, or the guard stops following it.
const read = (file: string) => readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');

test('the SC-006 CLI bound is declared once and imported by the scenario and its acceptance test', () => {
  const declaration = /\bconst\s+CLI_TIMEOUT_MS\s*=/;
  const scenario = read('scripts/sc006_scenario.ts');
  const acceptance = read('tests/sc006_acceptance.test.ts');
  assert.doesNotMatch(scenario, declaration, 'scenario must not redeclare the bound');
  assert.doesNotMatch(acceptance, declaration, 'acceptance test must not redeclare the bound');
  assert.match(scenario, /import\s*\{[^}]*\bCLI_TIMEOUT_MS\b[^}]*\}\s*from\s*'\.\/sc006_limits\.ts'/);
  assert.match(acceptance, /import\s*\{[^}]*\bCLI_TIMEOUT_MS\b[^}]*\}\s*from\s*'\.\.\/scripts\/sc006_limits\.ts'/);
  assert.match(read('scripts/sc006_limits.ts'), /export\s+const\s+CLI_TIMEOUT_MS\s*=\s*HANG_MS/);
});
