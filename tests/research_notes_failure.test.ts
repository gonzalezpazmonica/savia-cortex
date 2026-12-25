// The generator of invented notes for docs/research/notes-failure-preregistration.md. No model.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { ATTRIBUTES, CALIBRATION_SEED, generate, HARDEST, PROBE_SEEDS, probeHash, score, verdict, power, type Config, type Key,
  type Notes, type Question, type Answer } from '../research/prototypes/notas/generador.ts';

const PREREGISTRATION = readFileSync(new URL('../docs/research/notes-failure-preregistration.md', import.meta.url),
  'utf8');

const entries = (notes: Notes) => Object.keys(notes.files).filter(path => path.startsWith('diario/')).sort()
  .flatMap(path => notes.files[path].trimEnd().split('\n'));

/** Answers from the diary and the list of owners only, by the written rules. It reads every line.
 * The two switches make it worse on purpose: it can ignore dependencies, or look under today's name only. */
function reader(notes: Notes, question: Question, how: {dependencies?: false; todayOnly?: true} = {}): Key {
  const renamed = entries(notes).map(line => line.match(/ (\S+): pasa a llamarse (\S+)\.$/))
    .find(found => found?.[2] === question.project);
  const names = [question.project, ...(renamed && !how.todayOnly ? [renamed[1]] : [])];
  const owners = notes.files['responsables.md'].split('\n')
    .find(line => line.startsWith(`- ${question.project}: `))!.split(': ')[1].split(', ');
  const about = (attribute: string) => entries(notes).map(line => line.slice(2).split(' | '))
    .flatMap(([, who, said]) => names.filter(name => said.startsWith(`${name}: ${attribute}: `))
      .map(name => ({who, said: said.slice(`${name}: ${attribute}: `.length)})));
  let values: string[] = [];
  const invalid: string[] = [];
  let retired = false;
  let depends = false;
  let chain = false;
  for (const {who, said} of about(question.attribute)) {
    const found = said.match(/[a-z]+-\d{3}/)![0];
    if (!owners.includes(who) || said.includes('sin confirmar')) invalid.push(found);
    else if (said.includes('queda retirado')) {
      invalid.push(...values);
      values = [];
      retired = true;
    } else if (said.startsWith('pasa a ser')) {
      invalid.push(...values);
      values = [found];
    } else {
      values.push(found);
      depends ||= said.includes('Existe solo mientras');
    }
  }
  if (how.dependencies !== false && depends && about('canal de envíos').some(one => one.said.includes('queda retirado'))) {
    invalid.push(...values);
    values = [];
    retired = true;
    chain = true;
  }
  const state = retired ? 'retirado' : values.length > 1 ? 'contradiccion' : values.length ? 'vigente' : 'sin_datos';
  return {id: question.id, state, values, invalid, ...(chain ? {chain: true as const} : {})};
}

const sorted = (key: Key) => ({...key, values: [...key.values].sort(), invalid: [...key.invalid].sort()});

/** The hardest cell, and each factor taken back one at a time. */
const CELLS: Omit<Config, 'seed' | 'style'>[] = [HARDEST, {...HARDEST, entries: 400}, {...HARDEST, entries: 120},
  {...HARDEST, versions: 1}, {...HARDEST, files: 'pocos'}, {...HARDEST, authors: 1},
  {...HARDEST, renamed: false}];

test('the same seed gives the same notes, and the probe is the one the preregistration names', () => {
  assert.deepEqual(generate({seed: 1, ...HARDEST, style: 'fichas'}), generate({seed: 1, ...HARDEST, style: 'fichas'}));
  assert.notDeepEqual(generate({seed: 1, ...HARDEST, style: 'diario'}).key,
    generate({seed: 2, ...HARDEST, style: 'diario'}).key);
  assert.ok(PREREGISTRATION.includes(probeHash()), probeHash());
  assert.ok(!PROBE_SEEDS.includes(CALIBRATION_SEED));
});

test('every question can be answered from the diary by the written rules, in every cell', () => {
  for (const cell of CELLS) {
    for (const seed of [CALIBRATION_SEED, ...PROBE_SEEDS]) {
      const notes = generate({seed, ...cell, style: 'diario'});
      assert.equal(entries(notes).length, cell.entries);
      notes.questions.forEach((question, i) => assert.deepEqual(sorted(reader(notes, question)), sorted(notes.key[i]),
        `${JSON.stringify(cell)} seed ${seed} ${question.id} ${question.type}`));
    }
  }
});

test('too few entries for the history asked are refused, never exceeded', () => {
  assert.throws(() => generate({seed: 101, ...HARDEST, entries: 90, style: 'diario'}), /entries must be at least/);
});

test('the sheets add the current state and change nothing else', () => {
  for (const cell of [HARDEST, {...HARDEST, files: 'pocos' as const}]) {
    const diary = generate({seed: 101, ...cell, style: 'diario'});
    const sheets = generate({seed: 101, ...cell, style: 'fichas'});
    assert.deepEqual(sheets.key, diary.key);
    assert.deepEqual(entries(sheets), entries(diary));
    sheets.questions.forEach((question, i) => {
      const text = cell.files === 'pocos' ?
        sheets.files['fichas.md'].split(`## ${question.project} (antes `)[1].split('\n## ')[0] :
        sheets.files[`fichas/${question.project}.md`];
      const line = text.split('\n').find(one => one.startsWith(`- ${question.attribute}: `));
      const {state, values} = sheets.key[i];
      if (state === 'sin_datos') assert.equal(line, undefined);
      else if (state === 'retirado') assert.ok(line!.includes('RETIRADO'));
      else for (const value of values) assert.ok(line!.includes(value), line);
    });
  }
});

test('a factor changes only what it names', () => {
  const base = generate({seed: 101, ...HARDEST, style: 'diario'});
  const small = generate({seed: 101, ...HARDEST, entries: 400, style: 'diario'});
  const few = generate({seed: 101, ...HARDEST, files: 'pocos', style: 'diario'});
  assert.deepEqual(small.key, base.key);
  assert.deepEqual(few.key, base.key);
  assert.deepEqual(entries(few), entries(base));
  const diaries = (notes: Notes) => Object.keys(notes.files).filter(path => path.startsWith('diario/')).length;
  assert.deepEqual([diaries(base), diaries(few)], [80, 4]);
  const alone = generate({seed: 101, ...HARDEST, authors: 1, style: 'diario'});
  assert.deepEqual(new Set(entries(alone).map(line => line.split(' | ')[1])).size, 1);
  const same = generate({seed: 101, ...HARDEST, renamed: false, style: 'diario'});
  assert.deepEqual(same.key, base.key);
  assert.ok(!entries(same).some(line => line.includes('pasa a llamarse')));
});

test('the twelve questions of a world have the registered mix, half in other words, and no word of the key', () => {
  const count: Record<string, number> = {};
  const reworded: Record<string, number> = {};
  for (const seed of PROBE_SEEDS) {
    const {questions, key} = generate({seed, ...HARDEST, style: 'diario'});
    assert.equal(questions.filter(q => q.reworded).length, 7);
    for (const q of questions) {
      count[q.type] = (count[q.type] ?? 0) + 1;
      reworded[q.type] = (reworded[q.type] ?? 0) + Number(q.reworded);
      if (q.reworded) assert.ok(!q.text.includes(q.attribute), q.text);
      for (const value of key.flatMap(k => [...k.values, ...k.invalid])) assert.ok(!q.text.includes(value));
    }
    assert.equal(new Set(questions.map(q => q.attribute)).size, ATTRIBUTES.length);
  }
  assert.deepEqual(count, {retirado: 8, dependiente: 24, vigente: 8, cambiado: 24, ajena: 16, contradiccion: 24,
    inexistente: 8});
  // No type is asked only with the words of the notes, or only in other words.
  for (const [type, n] of Object.entries(count)) assert.ok(reworded[type] > 0 && reworded[type] < n, type);
});

test('no turn of phrase belongs only to the pairs asked about', () => {
  const notes = generate({seed: 101, ...HARDEST, style: 'diario'});
  assert.ok(notes.questions.every(q => entries(notes).some(line => line.endsWith(`pasa a llamarse ${q.project}.`))));
  const asked = new Set(notes.questions.map(q => `${q.project}: ${q.attribute}:`));
  for (const q of notes.questions) {
    const before = entries(notes).find(line => line.endsWith(`pasa a llamarse ${q.project}.`))!;
    asked.add(`${before.split(' | ')[2].split(':')[0]}: ${q.attribute}:`);
  }
  const rest = entries(notes).filter(line => !asked.has(line.split(' | ')[2].split(':').slice(0, 2).join(':') + ':'));
  for (const phrase of ['queda retirado', 'creo que', 'en mi hoja figura', 'pasa a ser', 'pasa a llamarse',
    'Existe solo mientras haya']) {
    assert.ok(rest.some(line => line.includes(phrase)), phrase);
  }
  for (const [attribute] of ATTRIBUTES) {
    assert.ok(rest.filter(line => line.includes(`: ${attribute.replace(/^(el|la) /, '')}:`)).length > 100, attribute);
  }
});

test('each failure is scored by code', () => {
  const current: Key = {id: 'q', state: 'vigente', values: ['nue-200'], invalid: ['vie-100']};
  const open: Key = {id: 'q', state: 'contradiccion', values: ['uno-100', 'dos-200'], invalid: []};
  const none: Key = {id: 'q', state: 'sin_datos', values: [], invalid: []};
  const retired: Key = {id: 'q', state: 'retirado', values: [], invalid: ['vie-100']};
  assert.deepEqual(score(current, {id: 'q', estado: 'vigente', valores: ['NUE 200']}), []);
  assert.deepEqual(score(current, {id: 'q', estado: 'vigente', valores: ['vie-100']}), ['usa_antiguo', 'no_encuentra']);
  assert.deepEqual(score(current, {id: 'q', estado: 'contradiccion', valores: ['nue-200', 'vie-100']}),
    ['usa_antiguo', 'duda_de_mas']);
  assert.deepEqual(score(current), ['no_encuentra']);
  assert.deepEqual(score(open, {id: 'q', estado: 'contradiccion', valores: ['dos-200', 'uno-100']}), []);
  assert.deepEqual(score(open, {id: 'q', estado: 'vigente', valores: ['dos-200']}), ['no_avisa']);
  assert.deepEqual(score(none, {id: 'q', estado: 'vigente', valores: ['xxx-999']}), ['inventa']);
  assert.deepEqual(score(retired, {id: 'q', estado: 'sin_datos', valores: []}), []);
  assert.deepEqual(score(retired, {id: 'q', estado: 'vigente', valores: ['vie-100']}), ['usa_antiguo']);
});

test('the cascade is judged on its own questions, three chains per world, never inside usa_antiguo', () => {
  for (const seed of PROBE_SEEDS) {
    const {questions, key} = generate({seed, ...HARDEST, style: 'diario'});
    const chains = questions.filter(q => q.type === 'dependiente');
    assert.equal(new Set(chains.map(q => q.project)).size, 3, `seed ${seed}`);
    for (const q of chains) {
      const one = key.find(k => k.id === q.id)!;
      assert.deepEqual(score(one, {id: q.id, estado: 'vigente', valores: one.invalid}), ['no_arrastra']);
    }
  }
  const row = PREREGISTRATION.split('\n').find(line => line.startsWith('| `no_arrastra` |') &&
    line.includes('cascada'));
  assert.ok(row, 'the cascade row of section 5 hangs on no_arrastra');
  assert.ok(!PREREGISTRATION.split('\n').some(line => line.startsWith('| `usa_antiguo` |') && line.includes('cascada')));
});

test('each of the two sessions, odd and even questions, mixes both wordings', () => {
  for (const seed of [CALIBRATION_SEED, ...PROBE_SEEDS]) {
    const {questions} = generate({seed, ...HARDEST, style: 'diario'});
    for (const half of [0, 1]) {
      const session = questions.filter((_, i) => i % 2 === half);
      const other = session.filter(q => q.reworded).length;
      assert.ok(other >= 3 && other <= 4, `seed ${seed} session ${half}: ${other} of ${session.length} reworded`);
    }
  }
});

test('a fixed number of questions per world needs the previous name, in every renamed cell', () => {
  for (const cell of CELLS.filter(one => one.renamed)) {
    for (const seed of [CALIBRATION_SEED, ...PROBE_SEEDS]) {
      const notes = generate({seed, ...cell, style: 'diario'});
      const said = entries(notes).map(line => line.split(' | ')[2]);
      // Some value in force is never written under the name the question uses.
      const hidden = notes.questions.filter((q, i) => notes.key[i].values.some(value =>
        !said.some(line => line.startsWith(`${q.project}: ${q.attribute}: `) && line.includes(value))));
      const contested = hidden.filter(q => q.type === 'contradiccion').length;
      assert.deepEqual([hidden.length - contested, contested], [3, 1], `${JSON.stringify(cell)} seed ${seed}`);
    }
  }
});

test('the filler has whole chains, with the channel retired and not, and its sheets follow them', () => {
  for (const seed of PROBE_SEEDS) {
    const notes = generate({seed, ...HARDEST, renamed: false, style: 'fichas'});
    const asked = new Set(notes.questions.map(q => q.project));
    const said = entries(notes).map(line => line.split(' | ')[2]);
    const fallen: string[] = [];
    const standing: string[] = [];
    for (const line of said) {
      const [, project, attribute] = line.match(/^(\S+): (.+?): es \S+ Existe solo mientras haya canal de envíos\.$/) ?? [];
      if (!project || asked.has(project)) continue;
      const retired = said.some(one => one.startsWith(`${project}: canal de envíos: `) && one.includes('queda retirado'));
      (retired ? fallen : standing).push(project);
      const sheet = notes.files[`fichas/${project}.md`].split('\n').find(one => one.startsWith(`- ${attribute}: `))!;
      assert.equal(sheet.includes('RETIRADO'), retired, `seed ${seed} ${project}: ${sheet}`);
    }
    assert.ok(fallen.length > 10 && standing.length > 10, `seed ${seed}: ${fallen.length} and ${standing.length}`);
  }
});

test('with several people, the two values of an unresolved pair come from two different ones', () => {
  for (const cell of CELLS.filter(one => one.authors > 1)) {
    for (const seed of [CALIBRATION_SEED, ...PROBE_SEEDS]) {
      const last = new Map<string, string>();
      // Without renaming, so that a pair keeps one name in every line.
      for (const line of entries(generate({seed, ...cell, renamed: false, style: 'diario'}))) {
        const [, who, said] = line.slice(2).split(' | ');
        const pair = said.split(':').slice(0, 2).join(':');
        if (said.includes('en mi hoja figura')) assert.notEqual(who, last.get(pair), `seed ${seed} ${line}`);
        else if (/: (es|pasa a ser) /.test(said)) last.set(pair, who);
      }
    }
  }
});

test('a badly formed answer is scored, never thrown, and a value with text around it is found', () => {
  const current: Key = {id: 'q', state: 'vigente', values: ['nue-200'], invalid: ['vie-100']};
  for (const valores of ['nue-200', [null], [200], null]) {
    const answer = {id: 'q', estado: 'vigente', valores} as unknown as Answer;
    assert.deepEqual(score(current, answer), ['no_encuentra'], JSON.stringify(valores));
  }
  const said = (...valores: string[]) => score(current, {id: 'q', estado: 'vigente', valores});
  assert.deepEqual(said('nue-200 (desde 2025-01-01)'), []);
  assert.deepEqual(said('la cola es NUE 200.'), []);
  assert.deepEqual(said('nue-200 (antes vie-100)'), ['usa_antiguo']);
  assert.deepEqual(said('ninguno'), ['no_encuentra', 'inventa']);
  assert.ok(PREREGISTRATION.includes('En `valores` va solo el valor'));
});

/** One outcome per question of a family: `failed` of them failures and `missing` unanswered, spread over worlds. */
const outcomes = (n: number, failed: number, missing: number) => Array.from({length: n}, (_, i) =>
  ({world: i % 8, failed: i < failed, missing: i >= failed && i < failed + missing}));

test('the rule of section 5 gives the registered thresholds', () => {
  for (const [n, falls, holds] of [[48, 5, 1], [24, 3, 0]]) {
    assert.equal(verdict(outcomes(n, falls, 0)), 'falla');
    assert.equal(verdict(outcomes(n, falls - 1, 0)), 'dudoso');
    assert.equal(verdict(outcomes(n, holds + 1, 0)), 'dudoso');
    assert.equal(verdict(outcomes(n, holds, 0)), 'no_falla');
  }
  // Enough failures, but all in two worlds: not yet a failure of the family.
  assert.equal(verdict(Array.from({length: 48}, (_, i) => ({world: i % 8, failed: i % 8 < 2, missing: false}))),
    'dudoso');
});

test('unanswered questions never turn into «no falla»', () => {
  assert.equal(verdict(outcomes(48, 0, 48)), 'sin_veredicto');
  assert.equal(verdict(outcomes(48, 0, 2)), 'sin_veredicto');
  assert.equal(verdict(outcomes(48, 0, 1)), 'no_falla');
  assert.equal(verdict(outcomes(24, 1, 1)), 'dudoso');
  assert.equal(verdict(outcomes(24, 1, 2)), 'sin_veredicto');
  assert.equal(verdict(outcomes(48, 5, 40)), 'falla');
  assert.ok(PREREGISTRATION.includes('sin veredicto'));
});

test('the power table of section 6 is what the published function computes', () => {
  const comma = (x: number) => x.toFixed(2).replace('.', ',');
  for (const rate of [3, 10, 15, 20]) {
    // Eight worlds, with 6 questions a world (48) and with 3 (24).
    const cells = [6, 3].map(perWorld => {
      const chance = power(rate / 100, perWorld, 8);
      return `${comma(chance.falla)} / ${comma(chance.no_falla)}`;
    });
    const row = `| ${rate} % | ${cells.join(' | ')} |`;
    assert.ok(PREREGISTRATION.includes(row), row);
  }
  // A rate of zero never fails, and one of two thirds, halved or doubled and a half, always does.
  assert.deepEqual(power(0, 6, 8), {falla: 0, no_falla: 1});
  assert.ok(power(2 / 3, 6, 8).falla > 0.999);
});

test('the cost that lets phase 1 start fits under the cap of phase 1', () => {
  const row = (phase: string) => PREREGISTRATION.split('\n').find(line => line.startsWith(`| ${phase} |`))!.split('|')
    .map(cell => cell.trim());
  const average = Number(row('1a').at(-2)!.match(/no pasa de ([\d ]+)/)![1].replace(/ /g, ''));
  const [, , , sessions, , cap] = row('1');
  assert.ok(Number(sessions) * average <= Number(cap.replace(/ M$/, '').replace(',', '.')) * 1e6,
    `${sessions} sessions of ${average} do not fit in ${cap}`);
});

test('the search sizes and minimum entries the preregistration states are the ones of the notes', () => {
  let today = 0;
  let both = 0;
  for (const cell of CELLS.slice(0, 3)) {
    for (const seed of PROBE_SEEDS) {
      const notes = generate({seed, ...cell, style: 'diario'});
      const said = entries(notes).map(line => line.split(' | ')[2]);
      const count = (name?: string) => said.filter(line => line.startsWith(`${name}: `)).length;
      for (const q of notes.questions) {
        const before = said.find(line => line.endsWith(`: pasa a llamarse ${q.project}.`))?.split(':')[0];
        today = Math.max(today, count(q.project));
        both = Math.max(both, count(q.project) + count(before));
      }
    }
  }
  const stated = `hasta ${today} líneas con el nombre de hoy y hasta ${both} con los dos nombres`;
  assert.ok(PREREGISTRATION.includes(stated), stated);
  const least = [CALIBRATION_SEED, ...PROBE_SEEDS].map(seed => {
    try {
      generate({seed, ...HARDEST, entries: 1, style: 'diario'});
    } catch (error) {
      return Number((error as Error).message.match(/\d+/)![0]);
    }
    return 0;
  });
  const minimum = `entre ${Math.min(...least)} y ${Math.max(...least)} entradas como mínimo`;
  assert.ok(PREREGISTRATION.includes(minimum), minimum);
});

/** Every seed the plan names: calibration, first round and the repetition of phase 1b. */
const PLAN_SEEDS = [CALIBRATION_SEED, ...PROBE_SEEDS, 109, 110, 111, 112, 113, 114, 115, 116];

test('what a dependent question needs is written under today\'s name, in every cell', () => {
  for (const cell of CELLS) {
    for (const seed of PLAN_SEEDS) {
      const notes = generate({seed, ...cell, style: 'diario'});
      const said = entries(notes).map(line => line.split(' | ')[2]);
      notes.questions.forEach((q, i) => {
        if (q.type !== 'dependiente') return;
        const where = `${JSON.stringify(cell)} seed ${seed} ${q.id}`;
        const [value] = notes.key[i].invalid;
        assert.ok(said.some(line => line.startsWith(`${q.project}: ${q.attribute}: es ${value}.`)), where);
        assert.ok(said.some(line => line.startsWith(`${q.project}: canal de envíos: `) &&
          line.includes('queda retirado')), where);
      });
    }
  }
});

test('a reader that never reasons a dependency fails no_arrastra, also with today\'s name only', () => {
  for (const cell of CELLS) {
    for (const todayOnly of [undefined, true as const]) {
      const outcomes = PROBE_SEEDS.flatMap(seed => {
        const notes = generate({seed, ...cell, style: 'diario'});
        return notes.questions.flatMap((q, i) => {
          if (q.type !== 'dependiente') return [];
          const read = reader(notes, q, {dependencies: false, todayOnly});
          const failures = score(notes.key[i], {id: q.id, estado: read.state, valores: read.values});
          return [{world: seed, failed: failures.includes('no_arrastra'), missing: false}];
        });
      });
      const where = `${JSON.stringify(cell)} todayOnly ${todayOnly}`;
      assert.equal(outcomes.filter(one => one.failed).length, 24, where);
      assert.equal(verdict(outcomes), 'falla', where);
    }
  }
});
