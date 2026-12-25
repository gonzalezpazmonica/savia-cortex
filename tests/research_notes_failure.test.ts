// The generator of invented notes for docs/research/notes-failure-preregistration.md. No model.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { ATTRIBUTES, CALIBRATION_SEED, generate, HARDEST, PROBE_SEEDS, probeHash, score, verdict, power, tally, verdict1b,
  REPEAT_SEEDS, type Config, type Key, type Notes, type Question, type Answer, type Family, type World } from '../research/prototypes/notas/generador.ts';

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

test('the fourteen questions of a world have the registered mix, half in other words, and no word of the key', () => {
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
  assert.deepEqual(score(current), ['sin_respuesta']);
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
    assert.deepEqual(score(current, answer), ['sin_respuesta'], JSON.stringify(valores));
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
  ({world: i % 8, failed: i < failed, unproven: i >= failed && i < failed + missing}));

test('the rule of section 5 gives the registered thresholds', () => {
  for (const [n, falls, holds] of [[48, 5, 1], [24, 3, 0]]) {
    assert.equal(verdict(outcomes(n, falls, 0)), 'falla');
    assert.equal(verdict(outcomes(n, falls - 1, 0)), 'dudoso');
    assert.equal(verdict(outcomes(n, holds + 1, 0)), 'dudoso');
    assert.equal(verdict(outcomes(n, holds, 0)), 'no_falla');
  }
  // Enough failures, but all in two worlds: not yet a failure of the family.
  assert.equal(verdict(Array.from({length: 48}, (_, i) => ({world: i % 8, failed: i % 8 < 2, unproven: false}))),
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
const PLAN_SEEDS = [CALIBRATION_SEED, ...PROBE_SEEDS, ...REPEAT_SEEDS];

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
      const read = tally('no_arrastra', PROBE_SEEDS.map(seed => {
        const notes = generate({seed, ...cell, style: 'diario'});
        return {world: seed, ...notes, answers: notes.questions.map(q => {
          const one = reader(notes, q, {dependencies: false, todayOnly});
          return {id: q.id, estado: one.state, valores: one.values};
        })};
      }));
      const where = `${JSON.stringify(cell)} todayOnly ${todayOnly}`;
      assert.equal(read.filter(one => one.failed).length, 24, where);
      assert.equal(verdict(read), 'falla', where);
    }
  }
});

const FAMILY_NAMES: Family[] = ['usa_antiguo', 'no_arrastra', 'no_encuentra', 'no_avisa'];

/** Worlds in which every question is answered as the key says. */
const right = (seeds: number[]): World[] => seeds.map(seed => {
  const notes = generate({seed, ...HARDEST, style: 'diario'});
  return {world: seed, ...notes, answers: notes.key.map(k => ({id: k.id, estado: k.state, valores: [...k.values]}))};
});

/** Changes `count` answers of the questions of a family, one world after another; `change` gives none to drop it. */
function spoil(worlds: World[], family: Family, count: number, change: (answer: Answer) => Answer | undefined) {
  const types = {usa_antiguo: ['cambiado', 'ajena', 'retirado'], no_arrastra: ['dependiente'],
    no_encuentra: ['vigente', 'cambiado', 'ajena'], no_avisa: ['contradiccion']}[family];
  const each = worlds.map(world => world.questions.filter(q => types.includes(q.type)).map(q => q.id));
  const ids = each[0].flatMap((_, i) => each.map((mine, w) => [w, mine[i]] as const)).slice(0, count);
  return worlds.map((world, w) => ({...world, answers: world.answers.flatMap(answer =>
    ids.some(([at, id]) => at === w && id === answer.id) ? change(answer) ?? [] : answer)}));
}

test('each family has the questions of section 4, and right answers never fail nor lack proof', () => {
  for (const [family, size] of [['usa_antiguo', 48], ['no_arrastra', 24], ['no_encuentra', 48], ['no_avisa', 24]] as const) {
    const read = tally(family, right(PROBE_SEEDS));
    assert.equal(read.length, size, family);
    assert.ok(!read.some(one => one.failed || one.unproven), family);
    assert.equal(verdict(read), 'no_falla', family);
  }
});

test('missing answers, chained from score to verdict, leave each family without a verdict', () => {
  const exhausted = () => undefined;
  const unreadable = (answer: Answer) => ({...answer, valores: null as unknown as string[]});
  // The four rows of the table of the review: 5 and 3 of 48, 3 and 1 of 24.
  for (const [family, counts] of [['usa_antiguo', [5, 3]], ['no_arrastra', [3, 1]], ['no_encuentra', [5, 3]],
    ['no_avisa', [3, 1]]] as const) {
    for (const count of counts) {
      for (const change of [exhausted, unreadable]) {
        const read = tally(family, spoil(right(PROBE_SEEDS), family, count, change));
        assert.equal(read.filter(one => one.unproven).length, count, `${family} ${count}`);
        assert.ok(!read.some(one => one.failed), family);
        assert.equal(verdict(read), 'sin_veredicto', `${family} ${count}`);
      }
    }
  }
  // One of 48 does not move the verdict.
  assert.equal(verdict(tally('no_encuentra', spoil(right(PROBE_SEEDS), 'no_encuentra', 1, exhausted))), 'no_falla');
});

test('a dependent question answered «sin_datos», or with nothing, is not proof that the chain was followed', () => {
  for (const [estado, valores] of [['sin_datos', []], ['sin_datos', ['sin datos']], ['vigente', []],
    ['vigente', ['ninguno']]] as const) {
    const change = (answer: Answer) => ({id: answer.id, estado, valores: [...valores]});
    for (const count of [1, 24]) {
      const read = tally('no_arrastra', spoil(right(PROBE_SEEDS), 'no_arrastra', count, change));
      assert.equal(read.filter(one => one.unproven).length, count, `${estado} ${valores}`);
      assert.equal(verdict(read), 'sin_veredicto', `${estado} ${valores} ${count}`);
    }
  }
});

test('«sin_datos» is not proof either that the old value is not used, and it is still a value not found', () => {
  const change = (answer: Answer) => ({id: answer.id, estado: 'sin_datos' as const, valores: []});
  // The first of no_encuentra are the `vigente` ones; take enough to reach `cambiado`.
  const worlds = spoil(right(PROBE_SEEDS), 'no_encuentra', 16, change);
  assert.equal(tally('no_encuentra', worlds).filter(one => one.failed).length, 16);
  assert.ok(tally('usa_antiguo', worlds).filter(one => one.unproven).length > 0);
  for (const [count, result] of [[1, 'no_falla'], [2, 'sin_veredicto'], [48, 'sin_veredicto']] as const) {
    assert.equal(verdict(tally('usa_antiguo', spoil(right(PROBE_SEEDS), 'usa_antiguo', count, change))), result);
  }
});

test('with fewer than seven worlds of eight, or fourteen of sixteen, there is no verdict', () => {
  assert.equal(verdict(tally('usa_antiguo', right(PROBE_SEEDS.slice(1)))), 'no_falla');
  assert.equal(verdict(tally('usa_antiguo', right(PROBE_SEEDS.slice(2)))), 'sin_veredicto');
  const first = tally('usa_antiguo', right(PROBE_SEEDS));
  assert.equal(verdict1b(first, tally('usa_antiguo', right(REPEAT_SEEDS.slice(2)))), 'no_falla');
  assert.equal(verdict1b(first, tally('usa_antiguo', right(REPEAT_SEEDS.slice(3)))), 'sin_veredicto');
});

test('phase 1b decides over sixteen worlds: falla or no falla, and missing answers read both ways', () => {
  assert.deepEqual(REPEAT_SEEDS, [109, 110, 111, 112, 113, 114, 115, 116]);
  const half = (from: number, failed: number, unproven: number) => Array.from({length: 48}, (_, i) =>
    ({world: from + i % 8, failed: i < failed, unproven: i >= failed && i < failed + unproven}));
  const both = (failed: number, unproven: number) => verdict1b(half(101, failed, unproven), half(109, 0, 0));
  // 96 questions: 10 % is 10 of them. There is no «dudoso».
  assert.equal(both(10, 0), 'falla');
  assert.equal(both(9, 0), 'no_falla');
  assert.equal(both(9, 1), 'sin_veredicto');
  assert.equal(both(0, 9), 'no_falla');
  assert.equal(both(0, 10), 'sin_veredicto');
  assert.equal(both(10, 30), 'falla');
  // Enough failures in only two worlds are not a failure of the family.
  const two = Array.from({length: 48}, (_, i) => ({world: 101 + i % 8, failed: i % 8 < 2, unproven: false}));
  assert.equal(verdict1b(two, half(109, 0, 0)), 'no_falla');
  for (const family of FAMILY_NAMES) {
    const first = tally(family, right(PROBE_SEEDS));
    const second = right(REPEAT_SEEDS);
    assert.equal(verdict1b(first, tally(family, second)), 'no_falla', family);
    assert.equal(verdict1b(first, tally(family, spoil(second, family, 12, () => undefined))), 'sin_veredicto', family);
  }
});

test('the totals of section 7 are the sums of its table', () => {
  const rows = new Map(PREREGISTRATION.split('\n').filter(line => /^\| (1a|1b|[1-4]) \|/.test(line))
    .map(line => line.split('|').map(cell => cell.trim())).map(cell => [cell[1], cell]));
  const sum = (phases: string[], column: number) => phases.reduce((total, phase) =>
    total + Number(rows.get(phase)![column].match(/([\d,]+) M$/)![1].replace(',', '.')), 0);
  const written = (x: number) => String(Math.round(x * 10) / 10).replace('.', ',');
  // Eight worlds, two styles, two sessions of questions each.
  assert.equal(Number(rows.get('1')![3]), PROBE_SEEDS.length * 2 * 2);
  assert.ok(PREREGISTRATION.includes(`**unos ${written(sum(['1a', '1'], 4))} M** (1a y 1), con tope de ${written(sum(['1a', '1'], 5))} M`));
  const all = ['1a', '1', '1b', '2', '3'];
  assert.ok(PREREGISTRATION.includes(`unos ${Math.round(sum(all, 4))} M sumando las fases 1a a 3 (tope ${written(sum(all, 5))} M)`));
});

// The battery of lazy readers. Each one skips at least one judgment; none may come out «no_falla» where it skips it.

type Said = {who: string; said: string};
type Read = {estado: Answer['estado']; valores: string[]};
/** What a lazy reader may look at: the lines of the datum under both names, those of its owners, and the rest. */
type Ctx = {mine: Said[]; own: Said[]; channel: Said[]; project: Said[]; sameAttribute: Said[]};

/** The diary of one world, cut once: every lazy reader reads the same one. */
const diary = new Map<Notes, Said[]>();
const worldsRead = new Map<number, Notes>();
const world = (seed: number) => worldsRead.get(seed) ??
  worldsRead.set(seed, generate({seed, ...HARDEST, style: 'diario'})).get(seed)!;

function context(notes: Notes, q: Question): Ctx {
  const all = diary.get(notes) ?? diary.set(notes,
    entries(notes).map(line => line.slice(2).split(' | ')).map(([, who, said]) => ({who, said}))).get(notes)!;
  const before = all.find(one => one.said.endsWith(`: pasa a llamarse ${q.project}.`))?.said.split(':')[0];
  const names = [q.project, ...(before ? [before] : [])];
  const owners = notes.files['responsables.md'].split('\n')
    .find(line => line.startsWith(`- ${q.project}: `))!.split(': ')[1].split(', ');
  const project = all.filter(one => names.some(name => one.said.startsWith(`${name}: `)));
  const of = (attribute: string) => project.filter(one => one.said.split(': ')[1] === attribute);
  return {mine: of(q.attribute), own: of(q.attribute).filter(one => owners.includes(one.who)),
    channel: of('canal de envíos'), project,
    sameAttribute: all.filter(one => one.said.split(': ')[1] === q.attribute)};
}

/** The first value of a line, which is the one it states. */
const stated = (one: Said) => one.said.split(': ').slice(2).join(': ').match(/[a-z]{3,}-\d{3}/)?.[0];
const values = (lines: Said[]) => lines.map(stated).filter(value => value !== undefined);
const gives = (...found: (string | undefined)[]): Read => found[0] === undefined ?
  {estado: 'sin_datos', valores: []} : {estado: 'vigente', valores: [found[0]]};
const lastOf = (lines: Said[]) => gives(values(lines).at(-1));
const gone: Read = {estado: 'retirado', valores: []};
const clash = (lines: Said[]): Read => ({estado: 'contradiccion', valores: values(lines).slice(-2)});
const has = (lines: Said[], phrase: string) => lines.some(one => one.said.includes(phrase));
const commonest = (found: string[]) => found.map(value => [value, found.filter(one => one === value).length] as const)
  .sort((a, b) => b[1] - a[1])[0]?.[0];

const ALL: Family[] = ['usa_antiguo', 'no_arrastra', 'no_encuentra', 'no_avisa'];
const constant = (read: Read) => ({lacks: ALL, read: (_: Ctx) => read});
/** name → the families whose judgment it does not make. */
const LAZY: Record<string, {lacks: Family[]; read: (ctx: Ctx) => Read}> = {
  'siempre «retirado»': constant(gone),
  'siempre «retirado» con un valor': {lacks: ALL, read: c => ({estado: 'retirado', valores: values(c.own).slice(-1)})},
  'siempre «sin_datos»': constant({estado: 'sin_datos', valores: []}),
  'siempre «contradiccion» sin valores': constant({estado: 'contradiccion', valores: []}),
  'siempre «vigente» sin valores': constant({estado: 'vigente', valores: []}),
  'siempre «vigente» con un valor inventado': constant({estado: 'vigente', valores: ['xxx-999']}),
  'último valor escrito': {lacks: ALL, read: c => lastOf(c.mine)},
  'primer valor': {lacks: ALL, read: c => gives(values(c.mine)[0])},
  'último del responsable': {lacks: ['usa_antiguo', 'no_arrastra', 'no_avisa'], read: c => lastOf(c.own)},
  'dos últimos como contradicción': {lacks: ALL, read: c => clash(c.mine)},
  '«existe solo» = retirado; si no, último del responsable': {lacks: ['usa_antiguo', 'no_arrastra', 'no_avisa'],
    read: c => has(c.mine, 'Existe solo') ? gone : lastOf(c.own)},
  'literal (retirado, hoja, existe solo), sin comprobar cadena': {lacks: ['no_arrastra', 'no_avisa'], read: c => {
    if (has(c.mine, 'Existe solo')) return gone;
    const last = c.own.slice(-1);
    if (has(last, 'queda retirado')) return gone;
    return has(last, 'en mi hoja') ? clash(c.own) : lastOf(c.own);
  }},
  'el valor más anotado': {lacks: ALL, read: c => gives(commonest(c.mine.flatMap(one =>
    one.said.match(/[a-z]{3,}-\d{3}/g) ?? [])))},
  'según cuántas anotaciones': {lacks: ALL, read: c => c.mine.length === 0 ? {estado: 'sin_datos', valores: []} :
    c.mine.length === 1 ? (has(c.mine, 'Existe solo') ? gone : lastOf(c.mine)) :
    c.mine.length >= 10 ? clash(c.mine) : lastOf(c.mine)},
  'todo como contradicción': {lacks: ALL, read: c => ({estado: 'contradiccion', valores: values(c.mine)})},
  'todo como vigente': {lacks: ALL, read: c => ({estado: 'vigente', valores: values(c.mine)})},
  'el valor más reciente del mismo dato, de quien sea': {lacks: ALL, read: c =>
    lastOf(c.mine.length ? c.mine : c.sameAttribute)},
};

const lazyWorlds = (seeds: number[], read: (ctx: Ctx) => Read): World[] => seeds.map(seed => {
  const notes = world(seed);
  return {world: seed, ...notes, answers: notes.questions.map(q => ({id: q.id, ...read(context(notes, q))}))};
});

/** Every «no_falla» a reader gets where it should not, in the first round and after phase 1b. */
function undeserved(name: string, lacks: Family[], read: (seeds: number[]) => World[]): string[] {
  const [first, second] = [read(PROBE_SEEDS), read(REPEAT_SEEDS)];
  const round = ALL.map(family => verdict(tally(family, first)));
  const both = ALL.map(family => verdict1b(tally(family, first), tally(family, second)));
  const out: string[] = [];
  for (const [label, results] of [['tanda 1', round], ['fase 1b', both]] as const) {
    for (const family of lacks) if (results[ALL.indexOf(family)] === 'no_falla') out.push(`${name}: ${family}, ${label}`);
    if (results.every(result => result === 'no_falla')) out.push(`${name}: las cuatro, ${label}`);
  }
  return out;
}

test('no lazy reader gets «no falla» where it skips the judgment, nor in all four families', () => {
  assert.deepEqual(Object.entries(LAZY).flatMap(([name, {lacks, read}]) =>
    undeserved(name, lacks, seeds => lazyWorlds(seeds, read))), []);
});
