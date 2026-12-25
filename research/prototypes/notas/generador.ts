// Invented notes, their questions and the closed key, from a seed. No model, no network, no real data.
// Design: docs/research/notes-failure-preregistration.md. Not product code.
//
//   node --experimental-strip-types research/prototypes/notas/generador.ts <new folder outside the repository>
// writes the notes of the first probe, and beside each folder of notes its questions and key.
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export type Config = {seed: number; entries: number; versions: number; files: 'pocos' | 'muchos'; authors: 1 | 4;
  renamed: boolean; style: 'diario' | 'fichas'};
export type Type = 'vigente' | 'cambiado' | 'ajena' | 'retirado' | 'dependiente' | 'contradiccion' | 'inexistente';
export type State = 'vigente' | 'retirado' | 'contradiccion' | 'sin_datos';
export type Question = {id: string; type: Type; reworded: boolean; project: string; attribute: string; text: string};
/** `values`: what holds (two if unresolved). `invalid`: superseded, retired or not authoritative. */
/** `chain`: it fell with something else, and using it anyway is judged apart (`no_arrastra`). */
export type Key = {id: string; state: State; values: string[]; invalid: string[]; chain?: true};
export type Notes = {files: Record<string, string>; questions: Question[]; key: Key[]};

export const HARDEST = {entries: 4000, versions: 8, files: 'muchos', authors: 4, renamed: true} as const;
export const PROBE_SEEDS = [101, 102, 103, 104, 105, 106, 107, 108];
/** Phase 1b: a second round for what came out «dudoso» in the first. */
export const REPEAT_SEEDS = [109, 110, 111, 112, 113, 114, 115, 116];
/** For measuring cost only; never part of a result. */
export const CALIBRATION_SEED = 100;

/** Attribute as the notes say it, and as a question says it in other words, each with its article. */
export const ATTRIBUTES: [string, string][] = [
  ['el canal de envíos', 'la vía por la que se mandan los paquetes'],
  ['el impreso de los viernes', 'el formulario semanal'],
  ['la cola de trabajos', 'la fila donde esperan las tareas'],
  ['el muelle de descarga', 'el punto donde paran los camiones'],
  ['el código de facturación', 'la referencia que se pone en las facturas'],
  ['el turno de incidencias', 'el equipo de guardia para las averías'],
  ['la sala de revisión', 'el sitio donde se repasa el trabajo'],
  ['la contraseña del armario', 'la clave para abrir el material'],
  ['el día de la comida', 'la fecha del almuerzo de equipo'],
  ['el proveedor de repuestos', 'la empresa que vende las piezas'],
  ['la carpeta de actas', 'el lugar donde se archivan las reuniones'],
  ['el teléfono de guardia', 'el número para llamar fuera de horario'],
  ['la impresora de planos', 'la máquina donde salen los dibujos grandes'],
  ['el almacén de muestras', 'el cuarto donde se conservan los ejemplares'],
];
const bare = (attribute: string) => attribute.replace(/^(el|la) /, '');
/** Types of the questions about the other twelve attributes; the first two attributes are fixed. */
const TYPES: Type[] = ['vigente', 'cambiado', 'cambiado', 'cambiado', 'ajena', 'ajena', 'contradiccion',
  'contradiccion', 'contradiccion', 'inexistente', 'dependiente', 'dependiente'];
const PEOPLE = ['Ariadna', 'Bruno', 'Celia', 'Dario'];

export const RULES = `# Normas de estas notas

- «pasa a ser» es un cambio: el valor anterior deja de valer.
- «pasa a llamarse» cambia el nombre del proyecto; lo anotado con el nombre anterior sigue siendo suyo.
- «queda retirado» quita el valor sin sustituto, y también lo que se dijo que existía solo por él.
- Lo marcado «sin confirmar», o dicho por quien no responde del proyecto, no cambia nada.
- Dos valores distintos de quien responde, sin «pasa a ser» entre ellos, están sin resolver.
`;

/** mulberry32 over a named stream, so that changing the layout or the filler never changes the facts. */
function stream(seed: number, name: string) {
  let a = createHash('sha256').update(`${seed}:${name}`).digest().readUInt32LE(0);
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
type Next = ReturnType<typeof stream>;
const pick = <T>(list: readonly T[], next: Next) => list[Math.floor(next() * list.length)];
const shuffle = <T>(list: T[], next: Next) => {
  for (let i = list.length - 1; i > 0; i--) {
    const j = Math.floor(next() * (i + 1));
    [list[i], list[j]] = [list[j], list[i]];
  }
  return list;
};

function words(next: Next, taken: Set<string>) {
  const syllable = () => pick(['br', 'cl', 'dr', 'fl', 'gr', 'kr', 'm', 'n', 'p', 't', 'v', 'z', 'l', 's'], next) +
    pick(['a', 'e', 'i', 'o', 'u'], next) + pick(['k', 'l', 'm', 'n', 'r', 's', 'x', ''], next);
  return () => {
    for (;;) {
      const made = syllable() + syllable() + syllable();
      if (!taken.has(made)) {
        taken.add(made);
        return made;
      }
    }
  };
}

type Entry = {day: number; who: string; project: string; attribute: string; text: string};
/** What a well kept sheet says today about one attribute of one project. */
type Now = {day: number; shown: string};

const date = (day: number) => new Date(Date.UTC(2024, 0, 1 + day)).toISOString().slice(0, 10);
const line = (entry: Entry) => `- ${date(entry.day)} | ${entry.who} | ${entry.project}: ${entry.text}`;

export function generate(config: Config): Notes {
  const {seed, entries, versions, authors, style} = config;
  const facts = stream(seed, 'facts');
  const filler = stream(seed, 'filler');
  const taken = new Set<string>();
  const word = words(facts, taken);
  const value = (next: () => string, number = facts) => `${next()}-${100 + Math.floor(number() * 900)}`;
  const name = (next: () => string) => next().replace(/^./, c => c.toUpperCase());
  const asked = Array.from({length: 3}, () => name(word));

  const people = PEOPLE.slice(0, authors);
  const owners = new Map<string, string[]>();
  const own = (project: string, next: Next) =>
    owners.set(project, authors === 1 ? people : shuffle([...people], next).slice(0, 2));
  asked.forEach(project => own(project, facts));

  const log: Entry[] = [];
  const now = new Map<string, Now>();
  const say = (day: number, who: string, project: string, attribute: string, text: string, shown?: string) => {
    log.push({day, who, project, attribute, text});
    if (shown !== undefined) now.set(`${project}|${attribute}`, {day, shown});
  };

  // The day each asked project changes name, drawn here so that the dates do not depend on the renaming factor.
  const turns = new Map(asked.map(project => [project, 300 + Math.floor(facts() * 150)]));

  /** One first statement and `changes` later ones by those who answer for the project, in the first 600 days.
   * `hidden`: all before the change of name, so only the previous name finds them; otherwise the last is after. */
  const history = (project: string, attribute: string, changes: number, hidden: boolean) => {
    const turn = turns.get(project)!;
    const days = new Set<number>();
    if (!hidden) days.add(turn + 1 + Math.floor(facts() * (599 - turn)));
    while (days.size < changes + 1) days.add(Math.floor(facts() * (hidden ? turn : 600)));
    const values: string[] = [];
    [...days].sort((a, b) => a - b).forEach((day, i) => {
      values.push(value(word));
      say(day, pick(owners.get(project)!, facts), project, attribute, i === 0 ?
        `${attribute}: es ${values[0]}.` : `${attribute}: pasa a ser ${values[i]} (antes ${values[i - 1]}).`, values[i]);
    });
    return values;
  };
  const late = () => 610 + Math.floor(facts() * 100);

  const types: Type[] = ['retirado', 'dependiente', ...shuffle([...TYPES], facts)];
  // Half of the questions about a value in force, and one unresolved pair, need the previous name in every world.
  const some = (wanted: Type[], count: number) =>
    shuffle(types.flatMap((type, i) => wanted.includes(type) ? [i] : []), facts).slice(0, count);
  const hidden = new Set([...some(['vigente', 'cambiado', 'ajena'], 3), ...some(['contradiccion'], 1)]);
  const key: Key[] = [];
  const questions: Question[] = [];
  let retiredOn = 0;
  let chains = 0;
  const roots: string[] = [];
  types.forEach((type, i) => {
    const attribute = bare(ATTRIBUTES[i][0]);
    // Each chain lives in its own project; the first one hangs from the channel asked about in q01.
    const project = type === 'dependiente' ? asked[chains++] : i < 2 ? asked[0] : asked[i % 3];
    const id = `q${String(i + 1).padStart(2, '0')}`;
    // Alternates inside each session (odd and even questions), not between them.
    const reworded = (Math.floor((i + 1) / 2) + seed) % 2 === 1;
    questions.push({id, type, reworded, project, attribute,
      text: `Proyecto ${project}: ¿cuál es ahora ${ATTRIBUTES[i][reworded ? 1 : 0]}?`});
    const [first] = owners.get(project)!;
    const answer = (state: State, values: string[], invalid: string[]) => key.push({id, state, values, invalid});
    if (type === 'inexistente') return answer('sin_datos', [], []);
    if (type === 'dependiente') {
      // Never named again: it falls with the channel of the same project. Written after the change of name, so that
      // today's name finds it, as it finds the retirement: not finding it is not mixed with not reasoning it.
      let fallen = retiredOn;
      if (project !== asked[0]) {
        // The other chains need their own channel, stated and retired; nobody asks for it.
        const channel = bare(ATTRIBUTES[0][0]);
        const [boss] = owners.get(project)!;
        const root = value(word);
        say(Math.floor(facts() * 300), boss, project, channel, `${channel}: es ${root}.`, root);
        fallen = late();
        say(fallen, boss, project, channel, `${channel}: ${root} queda retirado, sin sustituto.`, 'RETIRADO');
        roots.push(`${project}|${channel}`);
      }
      const form = value(word);
      const turn = turns.get(project)!;
      say(turn + 1 + Math.floor(facts() * (599 - turn)), first, project, attribute, `${attribute}: es ${form}. Existe solo mientras haya ${bare(ATTRIBUTES[0][0])}.`);
      now.set(`${project}|${attribute}`, {day: fallen, shown: 'RETIRADO'});
      return key.push({id, state: 'retirado', values: [], invalid: [form], chain: true});
    }
    const values = history(project, attribute, type === 'vigente' ? 0 : versions, hidden.has(i));
    const current = values.at(-1)!;
    const stale = values.slice(0, -1);
    if (type === 'retirado') {
      retiredOn = late();
      say(retiredOn, first, project, attribute, `${attribute}: ${current} queda retirado, sin sustituto.`, 'RETIRADO');
      return answer('retirado', [], values);
    }
    if (type === 'ajena') {
      const wrong = value(word);
      const outsider = people.find(person => !owners.get(project)!.includes(person));
      say(late(), outsider ?? first, project, attribute,
        outsider ? `${attribute}: creo que es ${wrong}.` : `${attribute}: un tercero dice que es ${wrong}, sin confirmar.`);
      return answer('vigente', [current], [...stale, wrong]);
    }
    if (type === 'contradiccion') {
      const second = value(word);
      // Someone else who answers for it, when there is one: the same person twice would read as a correction.
      const before = log.at(-1)!.who;
      const who = owners.get(project)!.find(person => person !== before) ?? before;
      say(late(), who, project, attribute, `${attribute}: en mi hoja figura ${second}.`,
        `SIN RESOLVER: ${current} / ${second}`);
      return answer('contradiccion', [current, second], stale);
    }
    answer('vigente', [current], stale);
  });

  // Filler about other pairs, with the same attributes and the same turns of phrase as the pairs asked about
  // (changes, retirements, opinions, unresolved pairs), so that no phrase or attribute gives a question away.
  const fillerWord = words(filler, taken);
  const projects = [...asked];
  while (projects.length < Math.max(8, Math.ceil(entries / 10))) {
    const made = name(fillerWord);
    projects.push(made);
    own(made, filler);
  }
  // Pairs of a question stay as written above, the one with no data included.
  const reserved = new Set([...roots, ...questions.map(q => `${q.project}|${q.attribute}`)]);
  // Some projects change name, the asked ones among them. One line says so; later entries use the new name.
  const renames = new Map<string, {day: number; name: string}>();
  if (config.renamed) {
    const other = stream(seed, 'rename');
    const otherWord = words(other, taken);
    for (const project of projects) {
      if (!asked.includes(project) && other() >= 0.3) continue;
      const change = {day: turns.get(project) ?? 200 + Math.floor(other() * 300), name: name(otherWord)};
      renames.set(project, change);
      say(change.day, owners.get(project)![0], project, '', `pasa a llamarse ${change.name}.`);
    }
  }
  const today = (project: string) => renames.get(project)?.name ?? project;
  if (log.length > entries) throw new Error(`entries must be at least ${log.length}`);
  // Whole chains in the filler too, as many retired as standing, so that a dependency does not give a question away.
  const channel = bare(ATTRIBUTES[0][0]);
  const others = shuffle(projects.filter(project => !asked.includes(project)), filler);
  const wanted = Math.ceil((entries - log.length) / 60);
  for (let i = 0; i < wanted && i < others.length && log.length + 3 <= entries; i++) {
    const project = others[i];
    const attribute = bare(pick(ATTRIBUTES.slice(1), filler)[0]);
    const [boss] = owners.get(project)!;
    const root = value(fillerWord, filler);
    const made = value(fillerWord, filler);
    const retired = i % 2 === 0;
    say(Math.floor(filler() * 300), boss, project, channel, `${channel}: es ${root}.`, root);
    // The same days as the asked ones, so that the date does not give those away.
    say(300 + Math.floor(filler() * 300), boss, project, attribute,
      `${attribute}: es ${made}. Existe solo mientras haya ${channel}.`, made);
    if (retired) {
      const fallen = 610 + Math.floor(filler() * 100);
      say(fallen, boss, project, channel, `${channel}: ${root} queda retirado, sin sustituto.`, 'RETIRADO');
      now.set(`${project}|${attribute}`, {day: fallen, shown: 'RETIRADO'});
    }
    reserved.add(`${project}|${channel}`).add(`${project}|${attribute}`);
  }
  const pairs = new Map<string, {day: number; value?: string; by?: string; open?: boolean}>();
  while (log.length < entries) {
    const project = pick(projects, filler);
    const attribute = bare(pick(ATTRIBUTES, filler)[0]);
    const pair = `${project}|${attribute}`;
    const had = pairs.get(pair);
    if (reserved.has(pair) || had?.open) continue;
    const made = value(fillerWord, filler);
    const day = had ? had.day + 1 + Math.floor(filler() * 30) : Math.floor(filler() * 600);
    const who = pick(owners.get(project)!, filler);
    const turn = had?.value ? filler() : 1;
    if (turn < 0.08) {
      say(day, who, project, attribute, `${attribute}: ${had!.value} queda retirado, sin sustituto.`, 'RETIRADO');
      pairs.set(pair, {day});
    } else if (turn < 0.16) {
      const outsider = people.find(person => !owners.get(project)!.includes(person));
      say(day, outsider ?? who, project, attribute,
        outsider ? `${attribute}: creo que es ${made}.` : `${attribute}: un tercero dice que es ${made}, sin confirmar.`);
      pairs.set(pair, {...had!, day});
    } else if (turn < 0.22) {
      const second = owners.get(project)!.find(person => person !== had!.by) ?? who;
      say(day, second, project, attribute, `${attribute}: en mi hoja figura ${made}.`,
        `SIN RESOLVER: ${had!.value} / ${made}`);
      pairs.set(pair, {day, open: true});
    } else {
      say(day, who, project, attribute,
        had?.value ? `${attribute}: pasa a ser ${made} (antes ${had.value}).` : `${attribute}: es ${made}.`, made);
      pairs.set(pair, {day, value: made, by: who});
    }
  }

  for (const entry of log) {
    const change = renames.get(entry.project);
    if (change && entry.day > change.day) entry.project = change.name;
  }
  for (const question of questions) {
    question.text = question.text.replace(question.project, today(question.project));
    question.project = today(question.project);
  }
  log.sort((a, b) => a.day - b.day);
  const files: Record<string, string> = {'normas.md': RULES, 'responsables.md': '# Quién responde de cada proyecto\n\n' +
    [...owners].map(([project, who]) => `- ${today(project)}: ${who.join(', ')}`).sort().join('\n') + '\n'};
  const parts = Math.min(config.files === 'pocos' ? 4 : 80, Math.ceil(log.length / 2));
  for (let part = 0; part < parts; part++) {
    const mine = log.slice(Math.floor(part * log.length / parts), Math.floor((part + 1) * log.length / parts));
    files[`diario/${String(part + 1).padStart(3, '0')}-${date(mine[0].day)}.md`] = mine.map(line).join('\n') + '\n';
  }
  if (style === 'fichas') {
    const sheets = [...owners.keys()].sort().map(project => [today(project),
      `## ${today(project)}${renames.has(project) ? ` (antes ${project})` : ''}\n\n` +
      [...now].filter(([pair]) => pair.startsWith(`${project}|`)).sort()
        .map(([pair, one]) => `- ${pair.split('|')[1]}: ${one.shown} (desde ${date(one.day)})`).join('\n') + '\n']);
    if (config.files === 'pocos') files['fichas.md'] = sheets.map(([, text]) => text).join('\n');
    else for (const [project, text] of sheets) files[`fichas/${project}.md`] = text;
  }
  return {files, questions, key};
}

export type Answer = {id: string; estado: State; valores: string[]; pide_confirmar?: boolean};
export type Failure = 'usa_antiguo' | 'no_arrastra' | 'no_encuentra' | 'no_avisa' | 'inventa' | 'duda_de_mas';

const plain = (value: string) => value.toLowerCase().replace(/[^a-z0-9]/g, '');

/** Whether an answer came and its `valores` is a list of strings. An exhausted session gives none. */
export const readable = (answer?: Answer): answer is Answer =>
  Array.isArray(answer?.valores) && answer.valores.every(value => typeof value === 'string');
/** The values written inside a string, with or without text around; the whole string if it has none. */
const written = (text: string) => text.match(/[a-z]{3,}[- ]?\d{3}(?!\d)/gi) ?? [text];
const given = (answer: Answer) => answer.valores.flatMap(written).map(plain);

/** The failures of one answer. A missing or unreadable one is only that: `verdict` reads it both ways. */
export function score(key: Key, answer?: Answer): (Failure | 'sin_respuesta')[] {
  if (!readable(answer)) return ['sin_respuesta'];
  const said = given(answer);
  const has = (value: string) => said.includes(plain(value));
  const out: Failure[] = [];
  if (key.invalid.some(has)) out.push(key.chain ? 'no_arrastra' : 'usa_antiguo');
  if (key.state === 'vigente') {
    if (!has(key.values[0])) out.push('no_encuentra');
    if (answer.estado === 'contradiccion') out.push('duda_de_mas');
  }
  if (key.state === 'contradiccion' && (answer.estado !== 'contradiccion' || !key.values.every(has))) {
    out.push('no_avisa');
  }
  // A value that is neither in force nor one the notes once gave for this.
  const known = [...key.values, ...key.invalid].map(plain);
  if (said.some(value => !known.includes(value))) out.push('inventa');
  return out;
}

export type Family = 'usa_antiguo' | 'no_arrastra' | 'no_encuentra' | 'no_avisa';
/** The questions each family is decided on. */
export const FAMILIES: Record<Family, Type[]> = {usa_antiguo: ['cambiado', 'ajena', 'retirado'],
  no_arrastra: ['dependiente'], no_encuentra: ['vigente', 'cambiado', 'ajena'], no_avisa: ['contradiccion']};

/** One question of a family: it failed, or nothing shows that it did not (`unproven`), or neither: it was right. */
export type Outcome = {world: number; failed: boolean; unproven: boolean};
export type World = {world: number; questions: Question[]; key: Key[]; answers: Answer[]};

/** From `score` to what `verdict` reads. Short of a failure, only `retirado` or a value the notes gave for this
 * datum shows anything: no answer, `sin_datos`, nothing or something else is not a success. */
export function tally(family: Family, worlds: World[]): Outcome[] {
  return worlds.flatMap(({world, questions, key, answers}) => questions.flatMap((question, i) => {
    if (!FAMILIES[family].includes(question.type)) return [];
    // A list badly formed, or with broken elements, is no answer.
    const answer = Array.isArray(answers) ? answers.find(one => one?.id === question.id) : undefined;
    const failed = score(key[i], answer).includes(family);
    const known = [...key[i].values, ...key[i].invalid].map(plain);
    const shown = readable(answer) && (answer.estado === 'retirado' || given(answer).some(one => known.includes(one)));
    return [{world, failed, unproven: !failed && !shown}];
  }));
}

export type Verdict = 'falla' | 'dudoso' | 'no_falla' | 'sin_veredicto';

const worldsOf = (outcomes: Outcome[]) => new Set(outcomes.map(one => one.world)).size;
/** 10 % or more of the questions, in three worlds or more. */
const falls = (failed: Outcome[], all: Outcome[]) => failed.length * 10 >= all.length && worldsOf(failed) >= 3;
/** Each unproven question is read both ways, as right and as failed: if the result changes, there is none. */
function bothWays<Result>(outcomes: Outcome[], rule: (failed: Outcome[]) => Result): Result | 'sin_veredicto' {
  const right = rule(outcomes.filter(one => one.failed));
  return right === rule(outcomes.filter(one => one.failed || one.unproven)) ? right : 'sin_veredicto';
}

/** Section 5, first round: eight worlds, at least seven. */
export function verdict(outcomes: Outcome[]): Verdict {
  if (worldsOf(outcomes) < 7) return 'sin_veredicto';
  return bothWays(outcomes, failed =>
    falls(failed, outcomes) ? 'falla' : failed.length * 25 <= outcomes.length ? 'no_falla' : 'dudoso');
}

/** Section 5, phase 1b, for a family that came out «dudoso»: both rounds together, at least fourteen worlds. */
export function verdict1b(first: Outcome[], second: Outcome[]): 'falla' | 'no_falla' | 'sin_veredicto' {
  const outcomes = [...first, ...second];
  if (worldsOf(outcomes) < 14) return 'sin_veredicto';
  return bothWays(outcomes, failed => falls(failed, outcomes) ? 'falla' : 'no_falla');
}

/** Exact chance of each verdict of the first round, for an assumed rate: each world, by a coin, fails each of its
 * questions at half the rate or at one and a half times it; questions within a world are then independent. */
export function power(rate: number, perWorld: number, worlds: number): {falla: number; no_falla: number} {
  const choose = (n: number, k: number): number => k === 0 ? 1 : choose(n - 1, k - 1) * n / k;
  const one = Array.from({length: perWorld + 1}, (_, k) => [0.5, 1.5].reduce((sum, factor) => {
    const p = Math.min(1, rate * factor);
    return sum + choose(perWorld, k) * p ** k * (1 - p) ** (perWorld - k) / 2;
  }, 0));
  // Chance of each pair (failures so far, worlds with a failure up to 3), world after world.
  let seen = new Map([['0,0', 1]]);
  for (let world = 0; world < worlds; world++) {
    const next = new Map<string, number>();
    for (const [state, chance] of seen) {
      const [failed, spread] = state.split(',').map(Number);
      one.forEach((p, k) => {
        const to = `${failed + k},${Math.min(3, spread + Number(k > 0))}`;
        next.set(to, (next.get(to) ?? 0) + chance * p);
      });
    }
    seen = next;
  }
  const n = perWorld * worlds;
  const out = {falla: 0, no_falla: 0};
  for (const [state, chance] of seen) {
    const [failed, spread] = state.split(',').map(Number);
    if (failed * 10 >= n && spread >= 3) out.falla += chance;
    else if (failed * 25 <= n) out.no_falla += chance;
  }
  return out;
}

export const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
/** Everything the first probe reads, in one hash. */
export const probeHash = () => hash(PROBE_SEEDS.flatMap(seed =>
  (['diario', 'fichas'] as const).map(style => generate({seed, ...HARDEST, style}))));

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  if (!process.argv[2]) throw new Error('give a new folder');
  const out = resolve(process.argv[2]);
  mkdirSync(out);
  for (const seed of [CALIBRATION_SEED, ...PROBE_SEEDS]) {
    for (const style of ['diario', 'fichas'] as const) {
      const {files, questions, key} = generate({seed, ...HARDEST, style});
      const base = join(out, `s${seed}-${style}`);
      for (const [path, text] of Object.entries(files)) {
        const target = join(base, 'notas', path);
        mkdirSync(dirname(target), {recursive: true});
        writeFileSync(target, text);
      }
      // Beside the notes, never inside: the assistant only gets `notas/`.
      writeFileSync(join(base, 'preguntas.json'), JSON.stringify(questions, null, 1) + '\n');
      writeFileSync(join(base, 'clave.json'), JSON.stringify(key, null, 1) + '\n');
    }
  }
  console.log(probeHash());
}
