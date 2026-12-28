import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';

// The rule of docs/specs/test-deadlines.md: tests wait for facts, and the only deadline that ends
// a hang is the one of tests/support/hang.ts.
const root = new URL('.', import.meta.url);

test('no test declares a timeout of its own: the one cap against hangs is tests/support/hang.ts', () => {
  const offenders: string[] = [];
  for (const name of readdirSync(root, {recursive: true, encoding: 'utf8'})) {
    if (!/\.(ts|mjs|js)$/.test(name) || name === 'support/hang.ts' || name.startsWith('fixtures/')) continue;
    readFileSync(new URL(name, root), 'utf8').split('\n').forEach((line, i) => {
      // A literal 0 is "do not wait" (SQLite busy timeout), not a deadline.
      if (/\btimeout\s*[:=]\s*[1-9]/.test(line)) offenders.push(`${name}:${i + 1}`);
    });
  }
  assert.deepEqual(offenders, []);
});
