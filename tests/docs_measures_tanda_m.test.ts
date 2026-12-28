import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

// Review r1 of the measures of 28 December 2026: the figures the annex says in prose must come out
// of its own tables, so they are recomputed here from the text.
const annex = readFileSync(new URL('../docs/measurements/2026-12-28-tanda-m.md', import.meta.url), 'utf8');
const rows = (text: string) => text.split('\n').filter(line => line.startsWith('|')).map(line => line.split('|').slice(1, -1).map(cell => cell.trim()));

test('r1-P2-2: the load range of the header is the lowest and highest 1-minute load written below', () => {
  const header = annex.match(/load average (\d+) to (\d+)/);
  assert.ok(header);
  const loads: number[] = [];
  // The check tables write "1 5 15" minute loads in one cell; the first is the 1-minute one.
  for (const cell of rows(annex).flat()) {
    const triple = cell.match(/^(\d+\.\d) \d+\.\d \d+\.\d$/);
    if (triple) loads.push(Number(triple[1]));
  }
  for (const cell of rows(annex).map(row => row.at(-1)!)) {
    const range = cell.match(/^(\d+) to (\d+)$/);
    if (range) loads.push(Number(range[1]), Number(range[2]));
  }
  for (const [, low, high] of annex.matchAll(/, load (\d+) to (\d+)/g)) loads.push(Number(low), Number(high));
  assert.equal(loads.length, 30, 'twenty check runs, three table ranges and two ranges in prose');
  assert.deepEqual([Number(header[1]), Number(header[2])], [Math.round(Math.min(...loads)), Math.round(Math.max(...loads))]);
});

test('r1-P2-2: "up to N times longer" is the widest gap between the medians of the two series', () => {
  const [first, second] = annex.split('**Second series**');
  assert.ok(first && second);
  const medians = (text: string) => rows(text).filter(row => /^(Empty memory|Same notes|Changes and withdrawals)$/.test(row[0]!) && row.length >= 4)
    .flatMap(row => [row[1]!, row[2]!]).map(cell => Number(cell.match(/\((\d+\.\d+) s\)$/)![1]));
  const slow = medians(first), fast = medians(second.split('## Size and margin')[0]!);
  const checks = [...annex.matchAll(/^\| \*\*median[^|]*\| \*\*(\d+\.\d+) s[^|]*\|[^|]*\| \*\*(\d+\.\d+) s/gm)];
  assert.equal(checks.length, 2);
  slow.push(Number(checks[0]![1]), Number(checks[0]![2]));
  fast.push(Number(checks[1]![1]), Number(checks[1]![2]));
  assert.equal(slow.length, 8);
  assert.equal(fast.length, 8);
  const words = ['one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten'];
  const widest = Math.round(Math.max(...slow.map((seconds, i) => seconds / fast[i]!)));
  assert.equal(annex.match(/took up to (\w+) times longer/)?.[1], words[widest - 1]);
});
