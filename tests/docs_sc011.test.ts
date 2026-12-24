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

test('M-1 compares against a reading that does not depend on what context cites (r1 P2-2)', () => {
  const w = line('`S` is the UTF-8 bytes');
  assert.match(w, /`find` with `limit` 5/);
  assert.match(w, /in `find` order down to and including the accepted record/);
  assert.match(w, /`W` does not depend on what `context` cites/);
  assert.doesNotMatch(w, /for each distinct record cited in that `context` answer: the cheapest/);
  assert.match(line('| M-1 |'), /`sum\(S\) \/ sum\(W\)`.*at most 0\.60/);
  // The old quotient stays only as information, and the threshold of the old base is gone.
  assert.match(spec, /cited records.*reported for information, with no threshold/);
  assert.match(line('| 5 |'), /\(a\) 0\.60 with coverage 80 %/);
});
