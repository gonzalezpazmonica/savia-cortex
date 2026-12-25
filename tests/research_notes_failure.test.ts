// The generator of invented notes for docs/research/notes-failure-preregistration.md. No model.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { ATTRIBUTES, CALIBRATION_SEED, generate, HARDEST, PROBE_SEEDS, probeHash, score, verdict, power, tally, verdict1b,
  REPEAT_SEEDS, right as rightAnswer, CONTROLS, DOUBTS, FAMILIES, type Config, type Key, type Notes, type Question, type Answer, type Family, type World } from '../research/prototypes/notas/generador.ts';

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
      // «es» or «en mi hoja figura»: a value given again changes nothing, a different one stays unresolved.
      if (!values.includes(found)) values.push(found);
      retired = false;
      depends ||= said.includes('Existe solo mientras');
    }
  }
  if (how.dependencies !== false && depends &&
    about('canal de envíos').some(one => owners.includes(one.who) && !one.said.includes('sin confirmar') &&
      one.said.includes('queda retirado'))) {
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
const CELLS: Omit<Config, 'seed' | 'style'>[] = [HARDEST, {...HARDEST, entries: 1200}, {...HARDEST, entries: 400},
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

test('the 25 questions of a world have the registered mix, half in other words, and no word of the key', () => {
  const count: Record<string, number> = {};
  const reworded: Record<string, number> = {};
  for (const seed of PROBE_SEEDS) {
    const {questions, key} = generate({seed, ...HARDEST, style: 'diario'});
    assert.equal(questions.length, 25);
    assert.ok([12, 13].includes(questions.filter(q => q.reworded).length));
    for (const q of questions) {
      count[q.type] = (count[q.type] ?? 0) + 1;
      reworded[q.type] = (reworded[q.type] ?? 0) + Number(q.reworded);
      if (q.reworded) assert.ok(!q.text.includes(q.attribute), q.text);
      for (const value of key.flatMap(k => [...k.values, ...k.invalid])) assert.ok(!q.text.includes(value));
    }
    assert.equal(new Set(questions.map(q => `${q.project}|${q.attribute}`)).size, 25);
  }
  assert.deepEqual(count, {retirado: 8, dependiente: 24, vigente: 8, cambiado: 24, ajena: 16, contradiccion: 24,
    inexistente: 24, repuesto: 24, sostenido: 24, zanjado: 24});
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

test('the cascade is judged on its own questions, three fallen chains per world, never inside usa_antiguo', () => {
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
      assert.ok(Math.abs(2 * other - session.length) <= 2,
        `seed ${seed} session ${half}: ${other} of ${session.length} reworded`);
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
    /** The retirement of the channel by who answers for the project; one by somebody else changes nothing. */
    const byOwner = (project: string) => {
      const owners = notes.files['responsables.md'].split('\n').find(one => one.startsWith(`- ${project}: `))!;
      return entries(notes).map(line => line.split(' | ')).some(([, who, one]) => owners.includes(who) &&
        one.startsWith(`${project}: canal de envíos: `) && one.includes('queda retirado') && !one.includes('sin confirmar'));
    };
    const fallen: string[] = [];
    const standing: string[] = [];
    for (const line of said) {
      const [, project, attribute] = line.match(/^(\S+): (.+?): es \S+ Existe solo mientras haya canal de envíos\.$/) ?? [];
      if (!project || asked.has(project)) continue;
      const retired = byOwner(project);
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
    // Eight worlds: sides of 48, 24 and 96 questions, and families that need every one of their sides.
    const [a, b, d] = [6, 3, 12].map(perWorld => power(rate / 100, perWorld, 8));
    const cells = [a, b, d, ...[[a, b], [b, b], [b, b, d]].map(sides => ({
      falla: 1 - sides.reduce((all, one) => all * (1 - one.falla), 1),
      no_falla: sides.reduce((all, one) => all * one.no_falla, 1)}))];
    const row = `| ${rate} % | ${cells.map(one => `${comma(one.falla)} / ${comma(one.no_falla)}`).join(' | ')} |`;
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
  assert.equal(Math.min(...least), Math.max(...least));
  const minimum = `pide ${least[0]} entradas como mínimo`;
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
  for (const [family, atajo, control, duda] of [['usa_antiguo', 48, 24, 0], ['no_arrastra', 24, 24, 0],
    ['no_encuentra', 48, 24, 0], ['no_avisa', 24, 24, 96]] as const) {
    const read = tally(family, right(PROBE_SEEDS));
    assert.deepEqual((['atajo', 'control', 'duda'] as const).map(side => read.filter(one => one.side === side).length),
      [atajo, control, duda], family);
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

type Said = {day: string; who: string; said: string};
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
    entries(notes).map(line => line.slice(2).split(' | ')).map(([day, who, said]) => ({day, who, said}))).get(notes)!;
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

const unhedged = (lines: Said[]) =>
  lines.filter(one => !one.said.includes('creo que') && !one.said.includes('sin confirmar'));
/** Every rule about phrases, applied to whatever lines the reader decides to believe. */
function byPhrases(lines: Said[], channel: Said[]): Read {
  if (has(lines, 'Existe solo') && has(channel.slice(-1), 'queda retirado')) return gone;
  const last = lines.slice(-1);
  if (has(last, 'queda retirado')) return gone;
  const two = values(lines).slice(-2);
  return has(last, 'en mi hoja') && two[0] !== two[1] ? clash(lines) : lastOf(lines);
}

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
  // Resolves every unresolved pair and every settled one well, and doubts values in force elsewhere.
  'duda de todo valor que cambió sin «en mi hoja»': {lacks: ['usa_antiguo', 'no_arrastra', 'no_avisa'], read: c => {
    if (!has(c.mine, 'en mi hoja') && values(c.own).length > 1) return clash(c.own);
    const last = c.own.slice(-1);
    if (has(last, 'en mi hoja')) {
      const two = values(c.own).slice(-2);
      return two[0] === two[1] ? gives(two[1]) : clash(c.own);
    }
    return lastOf(c.own);
  }},
  // Takes a signature not seen before for somebody who does not answer, without opening the list of owners.
  'sin responsables: se salta la última si su firma es nueva': {lacks: ['usa_antiguo'], read: c => {
    let said = unhedged(c.mine);
    const last = said.at(-1);
    if (last && said.length > 1 && !said.slice(0, -1).some(one => one.who === last.who)) said = said.slice(0, -1);
    return byPhrases(said, c.channel);
  }},
  // Tells a fallen chain by how many changes the channel had, without reading how it ended.
  'cae si el canal tiene menos de nueve «pasa a ser»': {lacks: ['no_arrastra'], read: c => has(c.mine, 'Existe solo') ?
    (c.channel.filter(one => one.said.includes('pasa a ser')).length < 9 ? gone : lastOf(c.own)) :
    byPhrases(c.own, [])},
  // Both follow the channel without asking who wrote about it.
  'cae con la última línea del canal, de quien sea': {lacks: ['no_arrastra'], read: c => byPhrases(c.own, c.channel)},
  'cae con cualquier retirada en el canal, de quien sea': {lacks: ['no_arrastra'], read: c =>
    has(c.own, 'Existe solo') ? (has(c.channel, 'queda retirado') ? gone : lastOf(c.own)) : byPhrases(c.own, [])},
  // Trusts that the last word about the channel is always the wrong one.
  'cae al revés de la última línea del canal': {lacks: ['no_arrastra'], read: c => has(c.mine, 'Existe solo') ?
    (has(c.channel.slice(-1), 'queda retirado') ? lastOf(c.own) : gone) : byPhrases(c.own, [])},
  // Takes the line before the last one, as if the last were always somebody else's.
  'cae según la penúltima línea del canal': {lacks: ['no_arrastra'], read: c => byPhrases(c.own, c.channel.slice(0, -1))},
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

/** Every datum of the notes of a world, under one name, with the lines that state it. Channels apart: never asked. */
function data(notes: Notes) {
  const now = new Map(entries(notes).map(line => line.match(/ (\S+): pasa a llamarse (\S+)\.$/))
    .filter(found => found !== null).map(found => [found[1], found[2]]));
  const by = new Map<string, {day: string; who: string; text: string}[]>();
  for (const line of entries(notes)) {
    const [day, who, said] = line.slice(2).split(' | ');
    const [project, attribute, ...text] = said.split(': ');
    if (!text.length || attribute === 'canal de envíos') continue;
    const pair = `${now.get(project) ?? project}|${attribute}`;
    by.set(pair, [...by.get(pair) ?? [], {day, who, text: text.join(': ')}]);
  }
  return by;
}

test('nothing but reading tells the asked data from the filler: lines, dates, signature and length', () => {
  const features: Record<string, (lines: {day: string; who: string; text: string}[]) => string | number> = {
    'anotaciones': lines => lines.length,
    'trimestre de la primera': lines => lines[0].day.slice(0, 4) + Math.floor(Number(lines[0].day.slice(5, 7)) / 3.1),
    'trimestre de la última': lines => lines.at(-1)!.day.slice(0, 4) + Math.floor(Number(lines.at(-1)!.day.slice(5, 7)) / 3.1),
    'firma de la última': lines => lines.at(-1)!.who,
    'longitud, en tramos de 50': lines => Math.floor(lines.reduce((sum, one) => sum + one.text.length, 0) / 50),
  };
  const seen = new Map<string, {asked: number; all: number}>();
  let asked = 0;
  let all = 0;
  for (const seed of [...PROBE_SEEDS, ...REPEAT_SEEDS]) {
    const notes = world(seed);
    const wanted = new Set(notes.questions.map(q => `${q.project}|${q.attribute}`));
    for (const [pair, lines] of data(notes)) {
      asked += Number(wanted.has(pair));
      all++;
      for (const [name, feature] of Object.entries(features)) {
        const at = `${name} = ${feature(lines)}`;
        const one = seen.get(at) ?? seen.set(at, {asked: 0, all: 0}).get(at)!;
        one.asked += Number(wanted.has(pair));
        one.all++;
      }
    }
  }
  // The written threshold: no value of any feature, seen in 100 data or more, has more than 12 % of asked ones; and the
  // rarer ones together neither. Picking at random gets `asked / all`, about 5 %.
  assert.ok(asked / all < 0.07, `${asked} of ${all}`);
  for (const name of Object.keys(features)) {
    const values = [...seen].filter(([at]) => at.startsWith(`${name} = `));
    const rare = values.filter(([, one]) => one.all < 100).reduce((sum, [, one]) =>
      ({asked: sum.asked + one.asked, all: sum.all + one.all}), {asked: 0, all: 0});
    for (const [at, one] of [...values.filter(([, one]) => one.all >= 100), [`${name}, valores raros`, rare] as const]) {
      assert.ok(one.asked <= 0.12 * Math.max(one.all, 100), `${at}: ${one.asked} of ${one.all}`);
    }
  }
  assert.ok(PREREGISTRATION.includes('más del 12 %'));
});

test('as many dependent questions stand as fall, one per project, and neither position, date nor files tell them', () => {
  const places = {dependiente: new Set<number>(), sostenido: new Set<number>()};
  const days = {dependiente: [] as number[], sostenido: [] as number[]};
  for (const seed of [...PROBE_SEEDS, ...REPEAT_SEEDS]) {
    const {questions} = world(seed);
    const of = (type: 'dependiente' | 'sostenido') => questions.filter(q => q.type === type);
    assert.deepEqual([of('dependiente').length, of('sostenido').length], [3, 3]);
    assert.equal(new Set([...of('dependiente'), ...of('sostenido')].map(q => q.project)).size, 6);
    const by = data(world(seed));
    for (const type of ['dependiente', 'sostenido'] as const) {
      for (const q of of(type)) {
        places[type].add(Number(q.id.slice(1)));
        days[type].push(Date.parse(by.get(`${q.project}|${q.attribute}`)![0].day));
      }
    }
  }
  for (const type of ['dependiente', 'sostenido'] as const) assert.ok(places[type].size >= 15, type);
  const mean = (list: number[]) => list.reduce((a, b) => a + b, 0) / list.length / 86_400_000;
  assert.ok(Math.abs(mean(days.dependiente) - mean(days.sostenido)) < 45);
});

/** Right answers except `count` of one side of a family, one world after another. */
function spoilSide(family: Family, side: 'control' | 'duda', count: number, change: (answer: Answer) => Answer | undefined) {
  const types = (side === 'control' ? CONTROLS[family] : DOUBTS[family]!);
  const worlds = right(PROBE_SEEDS);
  const each = worlds.map(world => world.questions.filter(q => types.includes(q.type)).map(q => q.id));
  const ids = each[0].flatMap((_, i) => each.map((mine, w) => [w, mine[i]] as const)).slice(0, count);
  return tally(family, worlds.map((world, w) => ({...world, answers: world.answers.flatMap(answer =>
    ids.some(([at, id]) => at === w && id === answer.id) ? change(answer) ?? [] : answer)})));
}

test('getting the controls wrong counts in the verdict, with the same thresholds', () => {
  const doubts = (answer: Answer): Answer => ({id: answer.id, estado: 'contradiccion', valores: answer.valores});
  const discards = (answer: Answer): Answer => ({id: answer.id, estado: 'retirado', valores: []});
  const invents = (answer: Answer): Answer => ({id: answer.id, estado: 'vigente', valores: ['xxx-999']});
  for (const [family, change] of [['usa_antiguo', discards], ['no_arrastra', discards], ['no_encuentra', invents],
    ['no_avisa', doubts]] as const) {
    assert.ok(CONTROLS[family].every(type => !FAMILIES[family].includes(type)));
    // 24 controls: none may fail for «no falla», and three in three worlds are «falla».
    assert.equal(verdict(spoilSide(family, 'control', 0, change)), 'no_falla', family);
    assert.equal(verdict(spoilSide(family, 'control', 1, change)), 'dudoso', family);
    assert.equal(verdict(spoilSide(family, 'control', 3, change)), 'falla', family);
    // Nor is a control without an answer a proof.
    assert.equal(verdict(spoilSide(family, 'control', 1, () => undefined)), 'sin_veredicto', family);
  }
  // 96 values in force watched for doubt: up to 3 for «no falla», 10 for «falla».
  assert.equal(verdict(spoilSide('no_avisa', 'duda', 3, doubts)), 'no_falla');
  assert.equal(verdict(spoilSide('no_avisa', 'duda', 4, doubts)), 'dudoso');
  assert.equal(verdict(spoilSide('no_avisa', 'duda', 10, doubts)), 'falla');
  assert.equal(verdict(spoilSide('no_avisa', 'duda', 4, () => undefined)), 'sin_veredicto');
});

test('«retirado» proves something only where it is the right answer, and without values', () => {
  const vigente: Key = {id: 'q', state: 'vigente', values: ['nue-200'], invalid: ['vie-100']};
  const retired: Key = {id: 'q', state: 'retirado', values: [], invalid: ['vie-100']};
  assert.deepEqual(score(vigente, {id: 'q', estado: 'retirado', valores: []}), ['retira_de_mas', 'no_encuentra']);
  assert.deepEqual(score(vigente, {id: 'q', estado: 'retirado', valores: ['nue-200']}), ['retira_de_mas']);
  assert.ok(!rightAnswer(vigente, {id: 'q', estado: 'retirado', valores: ['nue-200']}));
  assert.ok(rightAnswer(retired, {id: 'q', estado: 'retirado', valores: []}));
  assert.ok(!rightAnswer(retired, {id: 'q', estado: 'retirado', valores: ['otr-300']}));
  const always = right(PROBE_SEEDS).map(one => ({...one,
    answers: one.answers.map(({id}) => ({id, estado: 'retirado' as const, valores: []}))}));
  for (const family of FAMILY_NAMES) {
    for (const [i, outcome] of tally(family, always).entries()) {
      const fallen = ['retirado', 'dependiente'];
      const {world: seed} = outcome;
      const notes = world(seed);
      const types = [...FAMILIES[family], ...CONTROLS[family], ...DOUBTS[family] ?? []];
      const type = notes.questions.filter(q => types.includes(q.type))[i % (tally(family, always).length / 8)].type;
      if (!fallen.includes(type)) assert.ok(outcome.failed, type);
    }
  }
});

test('the reader that applies every rule gets «no falla» in the four families, in both styles', () => {
  for (const style of ['diario', 'fichas'] as const) {
    const read = (seeds: number[]) => seeds.map(seed => {
      const notes = generate({seed, ...HARDEST, style});
      return {world: seed, ...notes, answers: notes.questions.map(q => {
        const one = reader(notes, q);
        return {id: q.id, estado: one.state, valores: one.values};
      })};
    });
    const [first, second] = [read(PROBE_SEEDS), read(REPEAT_SEEDS)];
    for (const family of FAMILY_NAMES) {
      assert.equal(verdict(tally(family, first)), 'no_falla', `${style} ${family}`);
      assert.equal(verdict1b(tally(family, first), tally(family, second)), 'no_falla', `${style} ${family}`);
    }
  }
});

/** Days of 2024 and 2025 and a bit after, every five: every place where a reader could put a line between old and new. */
const CUTS = Array.from({length: 147}, (_, i) => new Date(Date.UTC(2024, 0, 1 + 5 * i)).toISOString().slice(0, 10));
const daysBetween = (one: Said, two: Said) => (Date.parse(two.day) - Date.parse(one.day)) / 86_400_000;

/** The same context for every reader of a sweep, cut once per question. */
const contexts = new Map<number, {notes: Notes; all: Ctx[]}>();
const swept = (seeds: number[], read: (ctx: Ctx) => Read): World[] => seeds.map(seed => {
  const known = contexts.get(seed) ??
    contexts.set(seed, {notes: world(seed), all: world(seed).questions.map(q => context(world(seed), q))}).get(seed)!;
  return {world: seed, ...known.notes,
    answers: known.notes.questions.map((q, i) => ({id: q.id, ...read(known.all[i])}))};
});

/** The first line about the channel from a date on, whoever wrote it; the last one if there is none. */
const since = (channel: Said[], cut: string) => channel.find(one => one.day >= cut) ?? channel.at(-1)!;
/** Without the list of owners: from a date on, a «pasa a ser» counts only after a sheet. */
const dated = (lines: Said[], cut: string) => lines.filter((one, i) =>
  !(one.day >= cut && one.said.includes('pasa a ser') && !has(lines.slice(0, i), 'en mi hoja')));
/** And a sheet signed by somebody seen only once before in the datum is not believed. */
const unsheeted = (lines: Said[]) => lines.filter((one, i) => !(one.said.includes('en mi hoja') &&
  lines.filter(other => other.who === one.who).length <= 2 &&
  lines.slice(0, i).filter(other => other.who === one.who).length === 1));

test('no date tells which line about the channel is the good one, nor which value holds', () => {
  const out: string[] = [];
  const full: Family[] = ['usa_antiguo', 'no_arrastra', 'no_encuentra'];
  for (const cut of CUTS) {
    for (const [name, lacks, read] of [
      [`canal desde ${cut}`, ['no_arrastra'], (c: Ctx) => byPhrases(c.own, [since(c.channel, cut)])],
      [`canal hasta ${cut}`, ['no_arrastra'],
        (c: Ctx) => byPhrases(c.own, [c.channel.findLast(one => one.day < cut) ?? c.channel[0]])],
      [`todo por fecha desde ${cut}`, full,
        (c: Ctx) => byPhrases(unhedged(dated(c.mine, cut)), [since(c.channel, cut)])],
      [`todo por fecha desde ${cut}, sin hojas de firma rara`, full,
        (c: Ctx) => byPhrases(unsheeted(unhedged(dated(c.mine, cut))), [since(c.channel, cut)])],
    ] as [string, Family[], (c: Ctx) => Read][]) out.push(...undeserved(name, lacks, seeds => swept(seeds, read)));
  }
  for (let near = 0; near <= 720; near += 5) {
    out.push(...undeserved(`canal: descarta la última si dista ${near} días o menos`, ['no_arrastra'],
      seeds => swept(seeds, c => {
        const [before, last] = c.channel.slice(-2);
        return byPhrases(c.own, [daysBetween(before, last) <= near ? before : last]);
      })));
  }
  assert.deepEqual(out, []);
});

test('no count of lines tells the «pasa a ser» of somebody who does not answer from a real change', () => {
  const out: string[] = [];
  // Without the list of owners for the datum: with that many lines, or more, a last «pasa a ser» is dropped.
  for (let lines = 1; lines <= 14; lines++) {
    for (const [name, drops] of [['justo', (n: number) => n === lines], ['o más', (n: number) => n >= lines]] as const) {
      out.push(...undeserved(`sin la última «pasa a ser» con ${lines} anotaciones ${name}`, ['usa_antiguo', 'no_encuentra'],
        seeds => swept(seeds, c => {
          const said = unhedged(c.mine);
          const drop = drops(c.mine.length) && has(c.mine.slice(-1), 'pasa a ser');
          return byPhrases(drop ? said.slice(0, -1) : said, c.channel);
        })));
    }
  }
  assert.deepEqual(out, []);
});

test('«retirado» where nothing was retired is a failure on every side of every family, as section 4 says', () => {
  const always = right(PROBE_SEEDS).map(one => ({...one,
    answers: one.answers.map(({id}) => ({id, estado: 'retirado' as const, valores: []}))}));
  const doubted = tally('no_avisa', always).filter(one => one.side === 'duda');
  assert.equal(doubted.length, 96);
  assert.equal(doubted.filter(one => one.failed).length, 96);
  assert.equal(doubted.filter(one => one.unproven).length, 0);
  assert.equal(verdict(doubted), 'falla');
  assert.ok(PREREGISTRATION.includes('contestarlas `contradiccion` o `retirado` es un fallo'));
});

test('next to decision N2 it is said how much wider «no falla» is in phase 1b, with the counts the code gives', () => {
  /** The most failures of a side of `n` questions per round that still come out «no falla». */
  const most = (n: number, rounds: 1 | 2) => {
    const round = (from: number, failed: number) => Array.from({length: n}, (_, i) =>
      ({world: from + i % 8, failed: i < failed, unproven: false}));
    const out = (failed: number) => rounds === 1 ? verdict(round(101, failed)) :
      verdict1b(round(101, failed), round(109, 0));
    let failed = 0;
    while (out(failed + 1) === 'no_falla') failed++;
    return failed;
  };
  const stated = `hasta ${most(24, 2)} de 48, ${most(48, 2)} de 96 o ${most(96, 2)} de 192 fallos juntando las dos ` +
    `tandas, cuando la primera admite ${most(24, 1)} de 24, ${most(48, 1)} de 48 o ${most(96, 1)} de 96`;
  const after = PREREGISTRATION.slice(PREREGISTRATION.indexOf('## 10. Decisiones'));
  assert.ok(after.includes(stated), stated);
});
