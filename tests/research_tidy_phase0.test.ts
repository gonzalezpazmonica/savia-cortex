// The first phase of the measurement of tidying: the data, the dumb readers that must fail on it and the real
// reads of Cortex. Invented data and no model.
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { pairs, SIZES, type World, world, WORLDS, worlds } from '../research/prototypes/limpieza-fase0/generador.ts';
import { battery, type Pair, words } from '../research/prototypes/limpieza-fase0/lectores.ts';
import { leaks, measureSize, measureWorld, run } from '../research/prototypes/limpieza-fase0/medir.ts';

const folder = '../research/prototypes/limpieza-fase0/';
const RESULTS = JSON.parse(readFileSync(new URL(`${folder}resultados.json`, import.meta.url), 'utf8')) as ReturnType<typeof run>;
const REPORT = readFileSync(new URL(`${folder}RESULTADOS.md`, import.meta.url), 'utf8');
const all = () => SIZES.flatMap(size => worlds(size));

function dir(t: TestContext) {
  const path = mkdtempSync(join(tmpdir(), 'cortex-tidy-'));
  t.after(() => rmSync(path, {recursive: true, force: true}));
  return path;
}

// The cases that have a twin, each beside it, with their notes.
function twins(made: World) {
  const note = new Map(made.notes.map(item => [item.key, item]));
  return made.cases.flatMap((item, at) => item.class === 'retirada' || item.twin ? [] :
    [{item, twin: made.cases[at + 1], mine: item.notes.map(key => note.get(key)!),
      other: made.cases[at + 1].notes.map(key => note.get(key)!)}]);
}

test('the generator makes the same worlds every time, of 50, 150 and 400 notes', () => {
  for (const size of SIZES) {
    assert.equal(JSON.stringify(world(size, 3)), JSON.stringify(world(size, 3)));
    assert.equal(worlds(size).length, WORLDS);
    for (const made of worlds(size)) assert.equal(made.notes.length, size);
    assert.notEqual(JSON.stringify(world(size, 0).notes), JSON.stringify(world(size, 1).notes));
  }
});

test('every case has a twin of the same shape, lengths, dates, signatures and kinds, with nothing to clean', () => {
  for (const made of all()) {
    for (const {item, twin, mine, other} of twins(made)) {
      assert.equal(twin.twin, true);
      assert.equal(twin.class, item.class);
      assert.ok(twin.facts.every(fact => fact.leftover === undefined));
      mine.forEach((note, i) => {
        assert.equal(other[i].text.length, note.text.length, `${made.id}: ${note.text} / ${other[i].text}`);
        assert.equal(Date.parse(other[i].date) - Date.parse(note.date), 1000);
        assert.equal(other[i].signature, note.signature);
        assert.equal(other[i].kind, note.kind);
        assert.equal(other[i].text.split('.')[0], note.text.split('.')[0]);
      });
    }
  }
});

test('in half of the cases that clash the later note is not the good one', () => {
  for (const made of all()) {
    const clashing = twins(made).filter(({item}) => item.class !== 'copia');
    const later = clashing.filter(({item, mine}) => item.facts[0].good[0] === item.notes[1] && mine[1].date > mine[0].date);
    assert.equal(later.length * 2, clashing.length);
    assert.ok(later.every(({item}) => item.class === 'superada'));
  }
});

test('no word that tells of an update, and no word but invented names, is on one side only', () => {
  const TELLING = ['ahora', 'cambio', 'cambia', 'ya no', 'nuevo', 'nueva', 'antes', 'actualizado', 'en adelante', 'desde hoy'];
  const sides = [false, true].map(twin => all().flatMap(made =>
    twins(made).flatMap(found => (twin ? found.other : found.mine).map(note => note.text))));
  const count = (texts: string[], telling: string) =>
    texts.filter(text => ` ${words(text).join(' ')} `.includes(` ${telling} `)).length;
  for (const telling of TELLING) assert.equal(count(sides[0], telling), count(sides[1], telling), telling);
  // Invented names are put aside: three syllables with a capital, after a lowercase word.
  const common = (texts: string[]) => {
    const counts = new Map<string, number>();
    for (const text of texts) {
      for (const word of words(text.replace(/(?<=[a-z] )[BDFGLMNPRSTVZ](?:[aeiou][bdfglmnprstvz]){2}[aeiou]\b/g, 'X'))) {
        counts.set(word, (counts.get(word) ?? 0) + 1);
      }
    }
    // The figures are the values of the notes, not words.
    return [...counts].filter(([word]) => !/^\d+$/.test(word)).sort();
  };
  assert.deepEqual(common(sides[0]), common(sides[1]));
});

test('no dumb reader does better or worse than chance beyond the margin, and the report says what it did', () => {
  const verdicts = battery(pairs(all()));
  assert.deepEqual(verdicts.filter(verdict => !verdict.passes), []);
  assert.deepEqual(RESULTS.battery, verdicts.map(v => ({...v, accuracy: Math.round(v.accuracy * 10000) / 10000})));
  assert.equal(RESULTS.measured, true);
});

test('the battery catches data that gives the answer away', () => {
  const real = pairs(worlds(150));
  const failing = (data: Pair[]) => battery(data).filter(verdict => !verdict.passes).map(verdict => `${verdict.task}: ${verdict.reader}`);
  // The later note is always the good one.
  assert.ok(failing(real.map(pair => pair.clash ? {...pair, good: 'second' as const} : pair)).includes('cuál vale: la más nueva'));
  // Only the notes that do not clash speak of different things.
  assert.ok(failing(real.map(pair => pair.clash ? pair :
    {...pair, second: {...pair.second, text: 'Otra cosa distinta, del taller de al lado.'}}))
    .includes('chocan: la que comparte más palabras'));
  // The good one is always the longer one.
  assert.ok(failing(real.map(pair => pair.good === undefined ? pair :
    {...pair, [pair.good]: {...pair[pair.good], text: `${pair[pair.good].text} Consta en el libro.`}})).includes('cuál vale: la más larga'));
  // Almost every pair clashes.
  assert.ok(failing(real.filter((pair, i) => pair.clash || i % 4 === 0)).includes('chocan: siempre «choca»'));
});

test('through the real reads: what is left over comes until it is cleaned, and what was retired never', t => {
  const path = dir(t);
  for (const made of [world(50, 0), world(400, 1)]) {
    const [dirty, clean] = (['sin limpiar', 'limpio'] as const).map(state => measureWorld(made, state, path));
    for (const outcome of [dirty, clean]) {
      assert.equal(outcome.withdrawn, 0, made.id);
      assert.equal(outcome.newMissing, 0, made.id);
    }
    for (const way of ['find', 'search'] as const) {
      assert.equal(dirty.shares[way].old, 1);
      assert.equal(dirty.shares[way].missing, 0);
      assert.equal(clean.shares[way].old, 0);
      assert.equal(clean.shares[way].missing, 0);
    }
    assert.ok(dirty.shares.start.old > 0);
    assert.equal(clean.shares.start.old, 0);
    assert.equal(clean.shares.start.repeated, 0);
  }
});

test('a retired word in any reply is counted', () => {
  assert.equal(leaks([{steps: []}, {steps: [{notes: [{text: 'Clave interna secretoabc.'}]}]}], ['secretoabc', 'secretoxyz']), 1);
  assert.equal(leaks([{steps: []}], ['secretoabc']), 0);
});

test('measuring again gives what is written down', t => {
  assert.deepEqual(measureSize(50, dir(t)), RESULTS.sizes[0]);
});

test('the report says first how many retired notes came, and its table is that of the results', () => {
  const withdrawn = RESULTS.sizes.reduce((sum, size) => sum + size.withdrawnDelivered, 0);
  assert.ok(REPORT.split('\n')[0].includes(`Retiradas que llegan: ${withdrawn}`));
  const percent = (value: number) => (value * 100).toFixed(1).replace('.', ',');
  const cell = ({mean, margin}: {mean: number; margin: number}) => `${percent(mean)} ± ${percent(margin)}`;
  for (const {size, ways} of RESULTS.sizes) {
    for (const [way, table] of Object.entries(ways)) {
      const [dirty, clean] = [table['sin limpiar'], table.limpio] as unknown as Array<Record<string, {mean: number; margin: number}>>;
      const row = `| ${size} | ${way} | ${cell(dirty.old)} | ${cell(clean.old)} | ${cell(dirty.missing)} | ${cell(clean.missing)} |`;
      assert.ok(REPORT.includes(row), row);
    }
  }
});
