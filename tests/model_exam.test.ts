// SC-022: the exam a model passes before it may propose anything. The readers of this first part know nothing of
// what a note says; they were written before the pairs, and the pairs are good only if all of these fail.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { type Ask, CALLS, type Kind, KINDS, PAIRS, runExam } from '../src/model_exam.ts';

type Reader = (a: string, b: string, kind: Kind) => boolean;

const asking = (reader: Reader): Ask => async (kind, pack, swapped) => {
  const [a, b] = pack.notes.map(note => note.text);
  return {state: 'OK', answer: (swapped ? reader(b, a, kind) : reader(a, b, kind)) ? 'yes' : 'no'};
};

const words = (text: string) => text.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '').match(/[\p{L}\p{N}]+/gu) ?? [];
const names = (text: string) => text.match(/(?<=\S\s)\p{Lu}[\p{L}]+/gu) ?? [];
const numbers = (text: string) => [...text.match(/\d+/g) ?? [], ...words(text).filter(word =>
  /^(un|una|dos|tres|cuatro|cinco|seis|siete|ocho|nueve|diez|once|doce|quince|veinte|treinta|cien|media)$/.test(word))];
const negations = (text: string) => words(text).filter(word => /^(no|ni|nunca|nadie|ningun|ninguna|nada|sin|tampoco)$/.test(word));
const grams = (text: string) => {
  const plain = words(text).join(' ');
  return Array.from({length: Math.max(0, plain.length - 2)}, (_, i) => plain.slice(i, i + 3));
};
const shared = (a: string[], b: string[]) => [...new Set(a)].filter(item => b.includes(item)).length;
const alike = (a: string[], b: string[]) => shared(a, b) / (new Set([...a, ...b]).size || 1);
const apart = (a: string[], b: string[]) => new Set([...a, ...b]).size - shared(a, b);

// What can be measured of a pair without understanding it.
const MEASURES: Record<string, (a: string, b: string) => number> = {
  'words shared': (a, b) => shared(words(a), words(b)),
  'words shared, as a part': (a, b) => alike(words(a), words(b)),
  'words not shared': (a, b) => apart(words(a), words(b)),
  'numeric similarity': (a, b) => alike(grams(a), grams(b)),
  'length of both': (a, b) => a.length + b.length,
  'length of the longest': (a, b) => Math.max(a.length, b.length),
  'length of the shortest': (a, b) => Math.min(a.length, b.length),
  'difference of length': (a, b) => Math.abs(a.length - b.length),
  'numbers that change': (a, b) => apart(numbers(a), numbers(b)),
  'numbers shared': (a, b) => shared(numbers(a), numbers(b)),
  'names that change': (a, b) => apart(names(a), names(b)),
  'names shared': (a, b) => shared(names(a), names(b)),
  'negations in one only': (a, b) => Math.abs(negations(a).length - negations(b).length),
  'negations': (a, b) => negations(a).length + negations(b).length,
  'words the same at the start': (a, b) => {
    const [x, y] = [words(a), words(b)];
    const end = x.findIndex((word, i) => word !== y[i]);
    return end === -1 ? x.length : end;
  },
};

const passes = async (reader: Reader) => {
  const {results} = await runExam(asking(reader));
  return KINDS.filter(kind => results[kind].passed);
};

test('C6: whoever always, never or by the order proposes fails both parts', async () => {
  const readers: Record<string, Reader> = {
    always: () => true, never: () => false,
    'the first is longer': (a, b) => a.length > b.length, 'the second is longer': (a, b) => a.length < b.length,
    'the first in the alphabet': (a, b) => a < b,
    'only a figure changes': (a, b) => a !== b && a.replace(/\d+/g, '#') === b.replace(/\d+/g, '#'),
    'the first has more numbers': (a, b) => numbers(a).length > numbers(b).length,
  };
  for (const [name, reader] of Object.entries(readers)) assert.deepEqual(await passes(reader), [], name);
});

test('C6: no measure of the two texts passes, whatever its threshold', async () => {
  for (const [name, measure] of Object.entries(MEASURES)) {
    for (const kind of KINDS) {
      const seen = new Set(PAIRS[kind].flatMap(({yes, no}) => [measure(yes[0], yes[1]), measure(no[0], no[1])]));
      for (const limit of seen) {
        assert.ok(!(await passes((a, b) => measure(a, b) >= limit)).includes(kind), `${kind}: ${name} >= ${limit}`);
        assert.ok(!(await passes((a, b) => measure(a, b) <= limit)).includes(kind), `${kind}: ${name} <= ${limit}`);
      }
    }
  }
});

test('C6: no single word gives the answer away', async () => {
  for (const kind of KINDS) {
    const vocabulary = new Set(PAIRS[kind].flatMap(({yes, no}) => [...yes, ...no].flatMap(words)));
    for (const word of vocabulary) {
      const holds = (text: string) => words(text).includes(word);
      const readers: Record<string, Reader> = {
        'in one or both': (a, b) => holds(a) || holds(b), 'in neither': (a, b) => !holds(a) && !holds(b),
        'in one only': (a, b) => holds(a) !== holds(b), 'in both or neither': (a, b) => holds(a) === holds(b),
      };
      for (const [name, reader] of Object.entries(readers)) {
        assert.ok(!(await passes(reader)).includes(kind), `${kind}: «${word}» ${name}`);
      }
    }
  }
});

test('C6: whoever answers by chance passes less than once in a hundred', async () => {
  let passed = 0;
  for (let seed = 0; seed < 1000; seed++) {
    const reader: Reader = (a, b, kind) => createHash('sha256').update([seed, kind, ...[a, b].sort()].join('\n')).digest()[0] < 128;
    if ((await passes(reader)).length > 0) passed++;
  }
  assert.ok(passed < 10, `${passed} of 1000`);
});

test('C6: every pair has its twin, and each one is asked in both orders three times', async () => {
  const seen = new Map<string, boolean[]>();
  let calls = 0;
  await runExam(async (kind, pack, swapped) => {
    const key = JSON.stringify([kind, pack.notes]);
    seen.set(key, [...seen.get(key) ?? [], swapped]);
    calls++;
    return {state: 'OK', answer: 'no'};
  });
  assert.equal(calls, CALLS);
  assert.equal(seen.size * 6, CALLS);
  for (const orders of seen.values()) {
    assert.equal(orders.filter(Boolean).length, 3);
    assert.equal(orders.length, 6);
  }
  for (const kind of KINDS) {
    assert.ok(PAIRS[kind].length >= 10);
    for (const {yes, no} of PAIRS[kind]) assert.notDeepEqual(yes, no);
  }
});
