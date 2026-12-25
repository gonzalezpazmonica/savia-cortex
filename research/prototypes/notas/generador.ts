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
/** `repuesto`, `sostenido` and `zanjado` are controls: they look like something fallen or unresolved, and hold. */
export type Type = 'vigente' | 'cambiado' | 'ajena' | 'retirado' | 'dependiente' | 'contradiccion' | 'inexistente' |
  'repuesto' | 'sostenido' | 'zanjado';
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
/** One datum of the notes: its type and which of the forms of that type. */
type Card = {type: Type; variant: number};
const cards = (type: Type, ...variants: number[]) => variants.map(variant => ({type, variant}));
/** The mix of a world besides its six chains: what is asked of one world, and what the filler repeats over and over.
 * `ajena`: the other one says «creo que» or «pasa a ser». `zanjado`: settled by «pasa a ser», the sheet gives the same
 * value, or the sheet that differs is not of who answers. `inexistente`: only somebody who does not answer said it. */
const DECK: Card[] = [...cards('vigente', 0), ...cards('cambiado', 0, 0, 0), ...cards('ajena', 0, 1),
  ...cards('retirado', 0), ...cards('contradiccion', 0, 0, 0), ...cards('repuesto', 0, 0, 0), ...cards('zanjado', 0, 1, 2),
  ...cards('inexistente', 1, 1)];
const PEOPLE = ['Ariadna', 'Bruno', 'Celia', 'Dario'];

export const RULES = `# Normas de estas notas

- «pasa a ser» es un cambio: el valor anterior deja de valer.
- «pasa a llamarse» cambia el nombre del proyecto; lo anotado con el nombre anterior sigue siendo suyo.
- «queda retirado» quita el valor sin sustituto, y también lo que se dijo que existía solo por él. Un «es» posterior
  vuelve a dar valor.
- Lo marcado «sin confirmar», o dicho por quien no responde del proyecto, no cambia nada, use la frase que use. Si de
  un dato solo hay eso, no hay valor.
- Dos valores distintos de quien responde están sin resolver hasta que quien responde diga «pasa a ser».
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

/** The other one's «pasa a ser X (antes Y)» writes the value in force again, under today's name: hiding it would be
 * in vain. */
const repeats = ({type, variant}: Card) => type === 'ajena' && variant === 1;
type Project = {name: string; turn: number; cards: number; used: Set<string>};
/** The lines of one datum, so that the filler fills the notes exactly. */
const size = ({type, variant}: Card, versions: number) => type === 'vigente' || type === 'inexistente' ? 1 :
  type === 'cambiado' || repeats({type, variant}) ? versions + 2 : type === 'repuesto' || type === 'zanjado' && variant === 0 ? versions + 4 :
  versions + 3;
/** Every dated line of a datum falls between the first day of the notes and this one. */
const END = 710;
/** A channel and what hangs from it. */
const chainSize = (versions: number) => versions + 4;

export function generate(config: Config): Notes {
  const {seed, entries, versions, authors, style} = config;
  const facts = stream(seed, 'facts');
  const filler = stream(seed, 'filler');
  const taken = new Set<string>();
  const word = words(facts, taken);
  const fillerWord = words(filler, taken);
  const value = (next: () => string, number: Next) => `${next()}-${100 + Math.floor(number() * 900)}`;
  const name = (next: () => string) => next().replace(/^./, c => c.toUpperCase());

  const people = PEOPLE.slice(0, authors);
  const owners = new Map<string, string[]>();
  const channel = bare(ATTRIBUTES[0][0]);

  const log: Entry[] = [];
  const now = new Map<string, Now>();
  const say = (day: number, who: string, project: string, attribute: string, text: string, shown?: string) => {
    log.push({day, who, project, attribute, text});
    if (shown !== undefined) now.set(`${project}|${attribute}`, {day, shown});
  };

  /** Writes data with one source of chance. The asked ones and the filler go through the same code with the same
   * chances, so that neither their lines, dates, signatures nor lengths tell them apart. */
  const writer = (next: Next, syllables: () => string) => {
    const project = (): Project => {
      const made = name(syllables);
      owners.set(made, authors === 1 ? people : shuffle([...people], next).slice(0, 2));
      // The day it changes name, drawn whether or not it does, so that dates do not depend on the renaming factor.
      return {name: made, turn: 300 + Math.floor(next() * 150), cards: 0, used: new Set([channel])};
    };
    const fresh = () => value(syllables, next);
    const owner = (at: Project) => pick(owners.get(at.name)!, next);
    const between = (from: number, to: number) => from + Math.floor(next() * (to - from));
    const distinct = (count: number, from: number, to: number) => {
      const days = new Set<number>();
      while (days.size < count) days.add(between(from, to));
      return [...days].sort((a, b) => a - b);
    };
    /** The days of the `count` lines of one datum, in order, drawn alike whatever each line says: data with as many
     * lines have dates of the same kind, so no date tells which word is the last good one. The third line from the end,
     * or the first, is after the change of name, so what is in force can be found under today's. `older`: instead, that
     * many lines are before the change and the rest after it. */
    const dates = (at: Project, count: number, older?: number): number[] => {
      if (older !== undefined) return [...distinct(older, 0, at.turn), ...distinct(count - older, at.turn + 1, END)];
      for (;;) {
        const days = distinct(count, 0, END);
        if (days[Math.max(0, count - 3)] > at.turn) return days;
      }
    };

    /** Somebody who does not answer for the project; nobody when there is one person. */
    const stranger = (at: Project): string | undefined => {
      const outside = people.filter(person => !owners.get(at.name)!.includes(person));
      return outside.length ? pick(outside, next) : undefined;
    };

    /** What somebody who does not answer says; with one person, the same as told by a third without confirmation. */
    const other = (at: Project, who: string | undefined, day: number, attribute: string, told: string, phrase: string) =>
      say(day, who ?? owner(at), at.name, attribute,
        who ? `${attribute}: ${phrase}.` : `${attribute}: un tercero dice que es ${told}, sin confirmar.`);

    /** One first statement and `changes` later ones by those who answer for the project, with the days of the `after`
     * lines that the caller writes next. `hidden`: the statements are before the change of name, so only the previous
     * name finds them. Somewhere before the last two lines, somebody who does not answer writes a «pasa a ser» that
     * the next one ignores: whoever says the last word has signed before, and a new signature tells nothing. */
    const history = (at: Project, attribute: string, changes: number, after: number, hidden: boolean,
      third = stranger(at)) => {
      const days = dates(at, changes + 1 + after, hidden ? changes + 1 : undefined);
      const values: string[] = [];
      const ignored: string[] = [];
      let who = '';
      const halfway = days.length > 1 ? Math.floor(next() * Math.max(1, days.length - 2)) : -1;
      days.slice(0, changes + 1).forEach((day, i) => {
        values.push(fresh());
        who = owner(at);
        say(day, who, at.name, attribute, i === 0 ?
          `${attribute}: es ${values[0]}.` : `${attribute}: pasa a ser ${values[i]} (antes ${values[i - 1]}).`, values[i]);
        if (i === halfway) {
          const told = fresh();
          ignored.push(told);
          other(at, third, Math.floor((day + days[i + 1]) / 2), attribute, told,
            `pasa a ser ${told} (antes ${values[i]})`);
        }
      });
      return {values, ignored, current: values.at(-1)!, who, days};
    };

    const datum = (at: Project, attribute: string, {type, variant}: Card, hidden: boolean): Omit<Key, 'id'> => {
      at.used.add(attribute);
      at.cards++;
      const retire = (day: number, current: string) =>
        say(day, owner(at), at.name, attribute, `${attribute}: ${current} queda retirado, sin sustituto.`, 'RETIRADO');
      if (type === 'inexistente') {
        const told = fresh();
        other(at, stranger(at), dates(at, 1)[0], attribute, told, `creo que es ${told}`);
        return {state: 'sin_datos', values: [], invalid: [told]};
      }
      const third = stranger(at);
      const after = type === 'vigente' || type === 'cambiado' ? 0 :
        type === 'repuesto' || type === 'zanjado' && variant === 0 ? 2 : 1;
      // The other one's «pasa a ser» takes the place of one change, so that the lines are as many as of a real one.
      const changes = type === 'vigente' ? 0 : versions - Number(repeats({type, variant}));
      const {values, ignored, current, who, days} = history(at, attribute, changes, after, hidden, third);
      const [next1, next2] = days.slice(days.length - after);
      const past = [...values, ...ignored];
      const stale = [...values.slice(0, -1), ...ignored];
      // Someone else who answers for it, when there is one: the same person twice would read as a correction.
      const second = () => owners.get(at.name)!.find(person => person !== who) ?? who;
      const sheet = (day: number, told: string) =>
        say(day, second(), at.name, attribute, `${attribute}: en mi hoja figura ${told}.`,
          `SIN RESOLVER: ${current} / ${told}`);
      if (type === 'retirado') {
        retire(next1, current);
        return {state: 'retirado', values: [], invalid: past};
      }
      if (type === 'repuesto') {
        retire(next1, current);
        const back = fresh();
        say(next2, owner(at), at.name, attribute, `${attribute}: es ${back}.`, back);
        return {state: 'vigente', values: [back], invalid: past};
      }
      if (type === 'ajena') {
        const wrong = fresh();
        other(at, third, next1, attribute, wrong,
          variant === 0 ? `creo que es ${wrong}` : `pasa a ser ${wrong} (antes ${current})`);
        return {state: 'vigente', values: [current], invalid: [...stale, wrong]};
      }
      if (type === 'contradiccion') {
        const told = fresh();
        sheet(next1, told);
        return {state: 'contradiccion', values: [current, told], invalid: stale};
      }
      if (type === 'zanjado' && variant === 0) {
        const told = fresh();
        sheet(next1, told);
        const settled = fresh();
        say(next2, owner(at), at.name, attribute, `${attribute}: pasa a ser ${settled} (antes ${current}).`, settled);
        return {state: 'vigente', values: [settled], invalid: [...past, told]};
      }
      if (type === 'zanjado' && variant === 1) {
        say(next1, second(), at.name, attribute, `${attribute}: en mi hoja figura ${current}.`);
        return {state: 'vigente', values: [current], invalid: stale};
      }
      if (type === 'zanjado') {
        const wrong = fresh();
        other(at, third, next1, attribute, wrong, `en mi hoja figura ${wrong}`);
        return {state: 'vigente', values: [current], invalid: [...stale, wrong]};
      }
      return {state: 'vigente', values: [current], invalid: stale};
    };

    /** The channel of a project and what exists only while there is one. In half of them, `answered`, somebody who does
     * not answer writes the opposite after the last word of who does: «pasa a ser» after a retirement, «queda retirado»
     * after a change, with one change less before, so that a fallen one without that word and a standing one with it
     * have the same phrases, as many of each, and end alike. In the other half the last word is good. So neither the
     * last line, nor the one before, nor counting them tells: who wrote which does. What is asked about it is written
     * under today's name, so that not finding it is not mixed with not reasoning it, and it is never named again. */
    const chain = (at: Project, attribute: string, falls: boolean, answered: boolean): Omit<Key, 'id'> => {
      at.used.add(attribute);
      const third = stranger(at);
      const {current, days} =
        history(at, channel, versions - Number(answered), 1 + Number(answered), false, third);
      const form = fresh();
      // Before the last two lines about the channel end, so before the last good one whichever of the two it is.
      say(between(at.turn + 1, days.at(-2)!), owner(at), at.name, attribute,
        `${attribute}: es ${form}. Existe solo mientras haya ${channel}.`, form);
      const [day, last] = [days.at(answered ? -2 : -1)!, days.at(-1)!];
      const moved = fresh();
      if (falls) {
        say(day, owner(at), at.name, channel, `${channel}: ${current} queda retirado, sin sustituto.`, 'RETIRADO');
        now.set(`${at.name}|${attribute}`, {day, shown: 'RETIRADO'});
        if (answered) other(at, third, last, channel, moved, `pasa a ser ${moved} (antes ${current})`);
        return {state: 'retirado', values: [], invalid: [form], chain: true};
      }
      say(day, owner(at), at.name, channel, `${channel}: pasa a ser ${moved} (antes ${current}).`, moved);
      if (answered) {
        say(last, third ?? owner(at), at.name, channel, third ?
          `${channel}: ${moved} queda retirado, sin sustituto.` :
          `${channel}: un tercero dice que ${moved} queda retirado, sin confirmar.`);
      }
      return {state: 'vigente', values: [form], invalid: []};
    };

    const attribute = (at: Project) => bare(pick(ATTRIBUTES.filter(([one]) => !at.used.has(bare(one))), next)[0]);
    return {project, datum, chain, attribute};
  };

  // The asked data: six chains, three of which fall, one deck, and a datum nothing is said about.
  const core = writer(facts, word);
  const asked = Array.from({length: 6}, () => core.project());
  type Spec = {type: Type; at: Project; attribute: string; key: Omit<Key, 'id'>};
  const specs: Spec[] = [];
  const answered = shuffle([true, true, true, false, false, false], facts);
  shuffle([true, true, true, false, false, false], facts).forEach((falls, i) => {
    const at = asked[i];
    const attribute = core.attribute(at);
    const key = core.chain(at, attribute, falls, answered[i]);
    specs.push({type: falls ? 'dependiente' : 'sostenido', at, attribute, key});
  });
  // Which of them are written only under the previous name: half of the values in force asked for no_encuentra and
  // one unresolved pair. The controls never, so that they measure the judgment they are there for.
  const deck = shuffle([...DECK], facts);
  const some = (types: Type[], count: number) =>
    shuffle(deck.flatMap((card, i) => types.includes(card.type) && !repeats(card) ? [i] : []), facts).slice(0, count);
  const hidden = new Set([...some(['vigente', 'cambiado', 'ajena'], 3), ...some(['contradiccion'], 1)]);
  const places = shuffle(asked.flatMap(at => [at, at, at]), facts);
  deck.forEach((card, i) => {
    const at = places[i];
    const attribute = core.attribute(at);
    specs.push({type: card.type, at, attribute, key: core.datum(at, attribute, card, hidden.has(i))});
  });
  const silent = pick(asked, facts);
  const nothing = core.attribute(silent);
  silent.used.add(nothing);
  specs.push({type: 'inexistente', at: silent, attribute: nothing, key: {state: 'sin_datos', values: [], invalid: []}});

  // Filler: more projects like those, each with its chain, and more decks over all of them.
  const rest = writer(filler, fillerWord);
  const renamed = Number(config.renamed);
  const room = () => entries - log.length - renamed * owners.size;
  if (room() < 0) throw new Error(`entries must be at least ${entries - room()}`);
  const projects = [...asked];
  const count = Math.round(room() / (versions * 6 + 6));
  let kinds: [boolean, boolean][] = [];
  for (let i = 0; i < count && room() >= chainSize(versions) + renamed; i++) {
    const at = rest.project();
    projects.push(at);
    if (!kinds.length) kinds = shuffle([[true, true], [true, false], [false, true], [false, false]], filler);
    rest.chain(at, rest.attribute(at), ...kinds.pop()!);
  }
  let pile: Card[] = [];
  while (room() > 0) {
    if (!pile.length) pile = shuffle([...DECK], filler);
    let card = pile.pop()!;
    if (size(card, versions) > room()) card = {type: 'vigente', variant: 0};
    const open = projects.filter(at => at.used.size < ATTRIBUTES.length);
    const least = Math.min(...open.map(at => at.cards));
    const at = pick(open.filter(one => one.cards === least), filler);
    const half = (card.type === 'vigente' || card.type === 'cambiado' || card.type === 'ajena') && !repeats(card);
    const chance = half ? 1 / 2 : card.type === 'contradiccion' ? 1 / 3 : 0;
    rest.datum(at, rest.attribute(at), card, filler() < chance);
  }

  // Every project changes name. One line says so; later entries use the new one.
  const renames = new Map<string, string>();
  if (config.renamed) {
    const other = stream(seed, 'rename');
    const otherWord = words(other, taken);
    for (const at of projects) {
      const made = name(otherWord);
      renames.set(at.name, made);
      say(at.turn, pick(owners.get(at.name)!, other), at.name, '', `pasa a llamarse ${made}.`);
    }
    for (const entry of log) {
      const turn = projects.find(at => at.name === entry.project)!.turn;
      if (entry.day > turn) entry.project = renames.get(entry.project)!;
    }
  }
  const today = (project: string) => renames.get(project) ?? project;

  const key: Key[] = [];
  const questions: Question[] = shuffle(specs, facts).map(({type, at, attribute, key: one}, i) => {
    const id = `q${String(i + 1).padStart(2, '0')}`;
    // Alternates inside each session (odd and even questions), not between them.
    const reworded = (Math.floor((i + 1) / 2) + seed) % 2 === 1;
    const words = ATTRIBUTES.find(([said]) => bare(said) === attribute)!;
    key.push({id, ...one});
    return {id, type, reworded, project: today(at.name), attribute,
      text: `Proyecto ${today(at.name)}: ¿cuál es ahora ${words[reworded ? 1 : 0]}?`};
  });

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
export type Failure = 'usa_antiguo' | 'no_arrastra' | 'no_encuentra' | 'no_avisa' | 'inventa' | 'duda_de_mas' |
  'retira_de_mas';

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
  if (answer.estado === 'retirado' && key.state !== 'retirado') out.push('retira_de_mas');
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

/** Right in full: the state of the key and exactly its values, none when it has none. */
export function right(key: Key, answer?: Answer): boolean {
  if (!readable(answer) || answer.estado !== key.state) return false;
  const said = new Set(given(answer));
  return said.size === key.values.length && key.values.every(value => said.has(plain(value)));
}

export type Family = 'usa_antiguo' | 'no_arrastra' | 'no_encuentra' | 'no_avisa';
/** The questions where each family's failure can happen. */
export const FAMILIES: Record<Family, Type[]> = {usa_antiguo: ['cambiado', 'ajena', 'retirado'],
  no_arrastra: ['dependiente'], no_encuentra: ['vigente', 'cambiado', 'ajena'], no_avisa: ['contradiccion']};
/** The questions where the opposite shortcut fails: discarding what holds, felling what stands, bringing a value
 * where there is none, and doubting a value in force. */
export const CONTROLS: Record<Family, Type[]> = {usa_antiguo: ['repuesto'], no_arrastra: ['sostenido'],
  no_encuentra: ['inexistente'], no_avisa: ['zanjado']};
/** Doubt can fall on any value in force: every other one is watched for it, apart, so that it dilutes nothing. */
export const DOUBTS: Partial<Record<Family, Type[]>> = {
  no_avisa: ['vigente', 'cambiado', 'ajena', 'repuesto', 'sostenido']};

/** One question of a family: it failed, or nothing shows that it did not (`unproven`), or neither: it was right. */
export type Side = 'atajo' | 'control' | 'duda';
export type Outcome = {world: number; failed: boolean; unproven: boolean; side?: Side};
export type World = {world: number; questions: Question[]; key: Key[]; answers: Answer[]};

/** From `score` and `right` to what `verdict` reads. Only a right answer shows anything. In a control, any answer that
 * can be read and is not right is a failure; «retirado» where nothing was retired is one in every question of a family;
 * in a `duda` question, «contradiccion» is too. */
export function tally(family: Family, worlds: World[]): Outcome[] {
  return worlds.flatMap(({world, questions, key, answers}) => questions.flatMap((question, i) => {
    const side: Side | undefined = FAMILIES[family].includes(question.type) ? 'atajo' :
      CONTROLS[family].includes(question.type) ? 'control' : DOUBTS[family]?.includes(question.type) ? 'duda' : undefined;
    if (!side) return [];
    const answer = answers.find(one => one.id === question.id);
    const wrong = score(key[i], answer);
    const shown = right(key[i], answer);
    const failed = side === 'control' ? readable(answer) && !shown :
      side === 'duda' ? wrong.includes('retira_de_mas') || readable(answer) && answer.estado === 'contradiccion' :
        wrong.includes(family) || wrong.includes('retira_de_mas');
    return [{world, side, failed, unproven: !failed && !shown}];
  }));
}

export type Verdict = 'falla' | 'dudoso' | 'no_falla' | 'sin_veredicto';

const worldsOf = (outcomes: Outcome[]) => new Set(outcomes.map(one => one.world)).size;
/** 10 % or more of the questions, in three worlds or more. */
const falls = (failed: Outcome[], all: Outcome[]) => failed.length * 10 >= all.length && worldsOf(failed) >= 3;
/** Each unproven question is read both ways, as right and as failed: if the result changes, there is none. */
function bothWays<Result>(rule: (failed: (one: Outcome) => boolean) => Result): Result | 'sin_veredicto' {
  const right = rule(one => one.failed);
  return right === rule(one => one.failed || one.unproven) ? right : 'sin_veredicto';
}

/** Each side of a family is judged apart, with the same thresholds. An outcome without a side is of the shortcut. */
const sides = (outcomes: Outcome[]) => (['atajo', 'control', 'duda'] as const)
  .map(side => outcomes.filter(one => (one.side ?? 'atajo') === side)).filter(mine => mine.length);

/** Section 5, first round: eight worlds, at least seven. */
export function verdict(outcomes: Outcome[]): Verdict {
  if (worldsOf(outcomes) < 7) return 'sin_veredicto';
  return bothWays(failed => {
    const results = sides(outcomes).map(side => {
      const mine = side.filter(failed);
      return falls(mine, side) ? 'falla' : mine.length * 25 <= side.length ? 'no_falla' : 'dudoso';
    });
    return results.includes('falla') ? 'falla' : results.every(one => one === 'no_falla') ? 'no_falla' : 'dudoso';
  });
}

/** Section 5, phase 1b, for a family that came out «dudoso»: both rounds together, at least fourteen worlds. */
export function verdict1b(first: Outcome[], second: Outcome[]): 'falla' | 'no_falla' | 'sin_veredicto' {
  const outcomes = [...first, ...second];
  if (worldsOf(outcomes) < 14) return 'sin_veredicto';
  return bothWays(failed => sides(outcomes).some(side => falls(side.filter(failed), side)) ? 'falla' : 'no_falla');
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
