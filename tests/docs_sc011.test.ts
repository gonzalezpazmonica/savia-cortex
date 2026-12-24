import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const spec = readFileSync(new URL('../docs/specs/SC-011-cited-context.md', import.meta.url), 'utf8');

const line = (start: string) => {
  const found = spec.split('\n').find((l) => l.startsWith(start));
  assert.ok(found, `line present: ${start}`);
  return found;
};

test('C-4 asks for equality only once settled, and leaves the rest to C-5 while unsettled (r1 P2-1)', () => {
  const c4 = line('| C-4 |');
  assert.match(c4, /Settled: same answer as a base that never held it/);
  assert.match(c4, /Unsettled: nothing of the withdrawn source or of what derives from it appears/);
  assert.match(c4, /follow C-5, so the answer may differ from that base/);
});
