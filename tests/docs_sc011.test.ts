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

test('records beyond the 20 candidates are announced and omitted counts are defined (r1 P2-3)', () => {
  assert.match(line('| `truncated` |'), /More records pass the SC-009 floor than the 20 candidates/);
  const units = line('`omitted` counts');
  assert.match(units, /first and second unit of each candidate/);
  assert.match(units, /including those not tried/);
  assert.match(units, /Third and later blocks are never counted/);
  assert.match(units, /Records past the 20th are not counted/);
  assert.match(line('| C-7 |'), /more than 20 relevant records.*`truncated`/);
});

test('a block already returned has one defined behaviour (r1 P2-4)', () => {
  const rule = line('- A block appears at most once');
  assert.match(rule, /is not repeated and is not counted in `omitted`/);
  assert.match(rule, /partner block of a record is its first block in the order of rule 3/);
  assert.match(rule, /already in the answer satisfies that side, so no further partner block is added/);
  assert.match(rule, /latest-`observed_at` rule applies only when a side has none/);
  const c3 = line('| C-3 |');
  assert.match(c3, /candidate already returned as a partner/);
  assert.match(c3, /second block of a record whose partner is already returned/);
  assert.match(c3, /no block twice/);
});

test('M-2 cannot be decided by a handful of questions (r1 P2-5)', () => {
  const rule = line('M-1 and M-2 must hold in one run');
  assert.match(rule, /at least 30 questions where `find` returns the accepted record in the first five/);
  assert.match(rule, /with fewer, the run decides nothing/);
});
