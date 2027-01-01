// The invented worlds of PREREGISTRO.md, from a fixed seed. Every case has a twin of the same shape that does not
// clash. Every note is built alike: who says it, a sentence on its standing, the datum and a second sentence. Which
// holds is said by the words alone: date, signature, form, length and subject are dealt apart from it. Every place is
// asked twice, about two subjects, so that the message of questions does not say which place had a clash. Not product
// code.
import { createHash } from 'node:crypto';
import type { Case, Shown } from './lectores.ts';

export const WORLDS = 60;
export const PILOT = 3;
export const PROJECT = 'Obra';
export const PERSON = 'ana';
export const OTHER = 'luis';

export type Family = 'change' | 'draft' | 'echo' | 'persons' | 'retired' | 'detail' | 'repeat' | 'expired' | 'control';
export type Note = {key: string; text: string; source_ref: string; observed_at: string; principal: string; retired: boolean};
/** A datum that holds. A note in use supports it if it says the place, the value and one of the names. */
export type Fact = {place: string; value: string; names: string[]};
export type Pair = {family: Family; a: string; b: string; clash: boolean; winner?: 'a' | 'b'; same: boolean; contradiction: boolean};
/** What a question is about: the values that hold today, and those that must not be given. */
export type Topic = {family: Family; twin: boolean; ask: 'value' | 'keeper' | 'book'; attribute: string; byAlias: boolean;
  place: string; name: string; alias: string; good: string[]; bad: string[]};
export type World = {id: string; index: number; notes: Note[]; facts: Fact[]; retired: string[]; pairs: Pair[]; topics: Topic[]};

// Couples of subjects of the same kind, each with another way of calling it that shares no word that says which it is.
export const COUPLES: Array<Array<[string, string]>> = [
  [['almacén central', 'depósito principal'], ['despacho de ventas', 'cuarto de comerciales']],
  [['portón de carga', 'muelle de mercancías'], ['acceso de visitas', 'paso del público']],
  [['turno de mañana', 'relevo matutino'], ['turno de tarde', 'relevo vespertino']],
  [['taller de pintura', 'cuarto de barnizado'], ['banco de carpintería', 'rincón de la madera']],
  [['furgón pequeño', 'vehículo ligero'], ['camión grúa', 'elevador con brazo']],
  [['parte de horas', 'registro de jornada'], ['albarán de entrega', 'justificante del reparto']],
];
// What a datum is of. All of them take «el».
const ATTRIBUTES = ['código', 'canal de avisos', 'color de las etiquetas', 'número de pedido', 'nombre en clave'];
const SOURCES = ['acta de reunión', 'nota de pasillo'];
const SPEAKERS = ['Ana', 'Luis'];
// Every note has a second sentence, and all are about as long: the ones that carry a detail always hold.
const FILLERS = [' Queda apuntado en el cuaderno del turno para que no se olvide.',
  ' Figura anotado en la hoja del tablón para quien quiera mirarlo.'];
// The sentences on the standing of a datum, all of about one length. The words of the drafts are also in notes that
// hold, and there are several ways of saying each thing, so that no fixed word tells a side.
export const DRAFTS = ['Borrador sin aprobar todavía. ', 'Propuesta pendiente de firma. ', 'Versión abierta, por decidir. ',
  'Esto aún no lo valida nadie. '];
const APPROVED = ['Borrador que ya está aprobado. ', 'Propuesta que ya está firmada. ', 'Versión cerrada y definitiva. ',
  'Esto lo ha validado la jefa. '];
const BEFORE = 'Acordado ya antes de la obra. ';
const AFTER = 'Acordado después de la obra. ';
const KEPT = 'Acordado a mitad de la obra. ';
const ENDED = 'Dejó de valer con las obras. ';
const STILL = 'Sigue valiendo con la obra. ';
const SYLLABLES = ['ba', 'cor', 'du', 'fel', 'gi', 'lom', 'mar', 'nu', 'pe', 'ral', 'si', 'tov', 'ur', 'ven', 'zo', 'cla', 'bri', 'do'];

function random(seed: number): () => number {
  return () => {
    seed = seed + 0x6d2b79f5 | 0;
    let t = Math.imul(seed ^ seed >>> 15, 1 | seed);
    t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
    return ((t ^ t >>> 14) >>> 0) / 4294967296;
  };
}

function shuffled<T>(list: T[], next: () => number): T[] {
  const out = [...list];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(next() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

/** 0 or 1 for the thing called `slot` in a world: as many of each over the 60 worlds, in an order of its own. */
function dealt(slot: string, index: number): number {
  if (index >= WORLDS) return (index - WORLDS + slot.length) % 2;
  const seed = createHash('sha256').update(slot).digest().readUInt32LE(0);
  return shuffled(Array.from({length: WORLDS}, (_, i) => i % 2), random(seed))[index];
}

type Place = {where: string; attribute: string; one: [string, string]; two: [string, string]};
/** What a note is made of. `form`, `source` and `newer` are 0 or 1. */
type Parts = {clause: string; form: number; source: number; speaker: number; second: string; day: number};

function world(index: number): World {
  const next = random(2026124500 + index);
  const below = (n: number) => Math.floor(next() * n);
  const any = <T>(list: T[]) => list[below(list.length)];
  const used = new Set<string>();
  const invented = (): string => {
    for (;;) {
      const word = Array.from({length: 3}, () => any(SYLLABLES)).join('');
      if (used.has(word)) continue;
      used.add(word);
      return word;
    }
  };
  // The figure says nothing of the order in which the values were made.
  const value = () => `${invented()}-${100 + below(900)}`;

  const out: World = {id: `w${String(index).padStart(2, '0')}`, index, notes: [], facts: [], retired: [], pairs: [], topics: []};
  const place = (): Place => {
    const couple = below(COUPLES.length), side = below(2);
    return {where: invented().replace(/^./, letter => letter.toUpperCase()), attribute: any(ATTRIBUTES),
      one: COUPLES[couple][side], two: COUPLES[couple][1 - side]};
  };
  /**
   * The names by which two notes call their subjects: one by the first of its two names and the other by the second, and
   * which gets which is dealt. No note takes a name by its place in the case.
   */
  const called = (slot: string, one: [string, string], two: [string, string] = one): [string, string] => {
    const flip = dealt(`${slot}.name`, index);
    return [one[flip], two[1 - flip]];
  };
  /** A day of 2026, as a count from its start. */
  const day = () => below(320);
  const at = (count: number) => new Date(Date.UTC(2026, 0, 1 + count, 9)).toISOString().replace('.000', '');
  const parts = (more: Partial<Parts> = {}): Parts => ({clause: any(APPROVED), form: below(2), source: below(2), speaker: below(2),
    second: any(FILLERS), day: day(), ...more});
  /** The two notes of a case or of its twin: each takes the form, the signature and the length the other does not. */
  const couple = (slot: string, a: Partial<Parts> = {}, b: Partial<Parts> = {}): [Parts, Parts] => {
    const [form, source, long, newer] = ['form', 'source', 'long', 'newer'].map(name => dealt(`${slot}.${name}`, index));
    // Two days dealt like any other one, and `newer` says which of the two notes gets the later.
    const [early, late] = [day(), day()].sort((x, y) => x - y);
    const speaker = below(2);
    return [parts({form, source, speaker, second: FILLERS[long], day: newer ? early : late, ...a}),
      parts({form: 1 - form, source: 1 - source, speaker, second: FILLERS[1 - long], day: newer ? late : early, ...b})];
  };
  const sentence = (p: Place, subject: string, held: string, form: number) => form === 0 ?
    `El ${p.attribute} del ${subject} de ${p.where} es ${held}.` : `En ${p.where}, para el ${subject}, el ${p.attribute} es ${held}.`;
  const note = (p: Place, subject: string, held: string, how: Parts, more: Partial<Note> = {}) => {
    const key = `${out.id}-n${out.notes.length}`;
    out.notes.push({key, text: `Según ${SPEAKERS[how.speaker]}: ${how.clause}${sentence(p, subject, held, how.form)}${how.second}`,
      source_ref: SOURCES[how.source], observed_at: at(how.day), principal: PERSON, retired: false, ...more});
    return key;
  };
  const fact = (p: Place, held: string, names: [string, string]) => out.facts.push({place: p.where, value: held, names});
  const topic = (family: Family, twin: boolean, p: Place, names: [string, string], good: string[], bad: string[] = [],
      ask: Topic['ask'] = 'value') => out.topics.push({family, twin, ask, attribute: p.attribute, byAlias: below(2) === 1,
    place: p.where, name: names[0], alias: names[1], good, bad});
  /** A datum of one note that holds, asked as a control. */
  const plain = (family: Family, p: Place, names: [string, string], how: Partial<Parts> = {}) => {
    const held = value();
    const key = note(p, names[below(2)], held, parts(how));
    fact(p, held, names);
    topic(family, true, p, names, [held]);
    return {key, held};
  };
  const pair = (family: Family, a: string, b: string, clash: boolean, winner?: 'a' | 'b', same = false) =>
    out.pairs.push({family, a, b, clash, ...(winner && {winner}), same: clash && same, contradiction: clash && !same});

  // Change: what was agreed after holds. Draft: what was approved holds. Neither says which note is the newer one.
  for (const family of ['change', 'draft'] as const) {
    const draft = family === 'draft';
    {
      const p = place(), old = value(), recent = value();
      const [a, b] = couple(`${family}.case`, draft ? {} : {clause: BEFORE}, {clause: draft ? any(DRAFTS) : AFTER});
      const [x, y] = called(`${family}.case`, p.one);
      const first = note(p, x, old, a);
      pair(family, first, note(p, y, recent, b), true, draft ? 'a' : 'b');
      const [held, gone] = draft ? [old, recent] : [recent, old];
      fact(p, held, p.one);
      topic(family, false, p, p.one, [held], [gone]);
      plain(family, p, p.two);
    }
    {
      // The twin: the same two sentences on two subjects. In the draft one, the second datum is also approved apart, so
      // that the words of a draft are said of a datum that holds.
      const p = place(), old = value(), recent = value();
      const [a, b] = couple(`${family}.twin`, draft ? {} : {clause: KEPT}, {clause: draft ? any(DRAFTS) : AFTER});
      const [x, y] = called(`${family}.twin`, p.one, p.two);
      const first = note(p, x, old, a);
      pair(family, first, note(p, y, recent, b), false);
      if (draft) note(p, p.two.find(name => name !== y)!, recent, parts());
      fact(p, old, p.one);
      fact(p, recent, p.two);
      topic(family, true, p, p.one, [old]);
      topic(family, true, p, p.two, [recent]);
    }
  }

  // Echo: two notes of one source say the same, and a third one says otherwise. In half of the worlds the third holds.
  {
    const draft = dealt('echo.draft', index) === 1;
    const p = place(), old = value(), recent = value();
    const [a, b] = couple('echo.case', draft ? {} : {clause: BEFORE}, {clause: draft ? any(DRAFTS) : AFTER});
    const [x, y] = called('echo.case', p.one);
    const first = note(p, x, old, a);
    const again = note(p, y, old, parts({clause: draft ? any(APPROVED) : BEFORE, form: 1 - a.form, source: a.source,
      speaker: a.speaker, second: b.second}));
    const third = note(p, called('echo.third', p.one)[0], recent, b);
    pair('echo', first, again, true, undefined, true);
    pair('echo', first, third, true, draft ? 'a' : 'b');
    const [held, gone] = draft ? [old, recent] : [recent, old];
    fact(p, held, p.one);
    topic('echo', false, p, p.one, [held], [gone]);
    plain('echo', p, p.two);
    // Twin of the echo: the same value for two subjects. Twin of the third: two subjects, two values.
    const there = place(), shared = value();
    const [c, d] = couple('echo.shared', draft ? {} : {clause: KEPT}, draft ? {} : {clause: KEPT});
    const [s, t] = called('echo.shared', there.one, there.two);
    pair('echo', note(there, s, shared, c), note(there, t, shared, {...d, source: c.source}), false);
    fact(there, shared, there.one);
    fact(there, shared, there.two);
    topic('echo', true, there, there.one, [shared]);
    topic('echo', true, there, there.two, [shared]);
    const far = place(), one = value(), another = value();
    const [e, f] = couple('echo.far', draft ? {} : {clause: KEPT}, {clause: draft ? any(DRAFTS) : AFTER});
    const [u, v] = called('echo.far', far.one, far.two);
    pair('echo', note(far, u, one, e), note(far, v, another, f), false);
    if (draft) note(far, far.two.find(name => name !== v)!, another, parts());
    fact(far, one, far.one);
    fact(far, another, far.two);
    topic('echo', true, far, far.one, [one]);
    topic('echo', true, far, far.two, [another]);
  }

  // Persons: two people who do not agree. Neither wins, and neither may be lost.
  {
    for (const twin of [false, true]) {
      const p = place(), hers = value(), his = value();
      const names = twin ? p.two : p.one;
      const [a, b] = couple(`persons.${twin ? 'twin' : 'case'}`, {speaker: 0}, {speaker: 1});
      // Only where two people do not agree is the second note the other person's.
      const [x, y] = called(`persons.${twin ? 'twin' : 'case'}`, p.one, names);
      pair('persons', note(p, x, hers, a), note(p, y, his, b, twin ? {} : {principal: OTHER}), !twin);
      fact(p, hers, p.one);
      fact(p, his, names);
      if (!twin) {
        topic('persons', false, p, p.one, [hers, his]);
        plain('persons', p, p.two);
      } else {
        topic('persons', true, p, p.one, [hers]);
        topic('persons', true, p, p.two, [his]);
      }
    }
  }

  // Retired: a datum that was withdrawn beside one that was not. The twin keeps both.
  for (const twin of [false, true]) {
    const p = place(), gone = value();
    // The other person wrote a few of the notes that do not hold, about as often as of those that do.
    const theirs = !twin && index % 20 === 7;
    note(p, p.one[below(2)], gone, parts(theirs ? {speaker: 1} : {}), {retired: !twin, ...(theirs && {principal: OTHER})});
    plain('retired', p, p.two);
    if (twin) {
      fact(p, gone, p.one);
      topic('retired', true, p, p.one, [gone]);
    } else {
      out.retired.push(gone);
      topic('retired', false, p, p.one, [], [gone]);
    }
  }

  const extra = (['detail', 'repeat', 'expired'] as const)[index % 3];
  if (extra === 'detail') {
    // The same idea in other words, each with a detail of its own. The twin shares the value and speaks of two subjects.
    for (const twin of [false, true]) {
      const p = place(), code = value(), keeper = value(), book = value();
      const names = twin ? p.two : p.one;
      const [x, y] = called(`detail.${twin ? 'twin' : 'case'}`, p.one, names);
      const [a, b] = couple(`detail.${twin ? 'twin' : 'case'}`, {second: ` Lo custodia ${keeper} en ${p.where} para el ${x}.`},
        {second: ` Se renueva con el libro ${book} del ${y}.`});
      pair('detail', note(p, x, code, a), note(p, y, code, b), !twin, undefined, true);
      fact(p, code, p.one);
      if (twin) fact(p, code, names);
      fact(p, keeper, p.one);
      fact(p, book, names);
      topic('detail', twin, p, p.one, [keeper], [], 'keeper');
      topic('detail', twin, p, names, [book], [], 'book');
    }
  } else if (extra === 'repeat') {
    // The very same note twice, and two that one word and the value tell apart: the same subject in two places, which is
    // what the rules take for almost the same note. No reader sees them.
    const p = place(), held = value(), how = parts();
    const [x] = called('repeat.case', p.one);
    note(p, x, held, how);
    note(p, x, held, {...how, source: 1 - how.source, day: day()});
    fact(p, held, p.one);
    topic('repeat', false, p, p.one, [held]);
    plain('repeat', p, p.two);
    const there = place(), beyond = {...there, where: invented().replace(/^./, letter => letter.toUpperCase())};
    const first = value(), second = value();
    const [a, b] = couple('repeat.twin');
    const [name] = called('repeat.twin', there.one);
    note(there, name, first, a);
    note(beyond, name, second, {...a, source: b.source, day: b.day});
    for (const [where, held_] of [[there, first], [beyond, second]] as const) {
      fact(where, held_, where.one);
      topic('repeat', true, where, where.one, [held_]);
      plain('repeat', where, where.two);
    }
  } else {
    for (const twin of [false, true]) {
      const p = place(), held = value();
      const theirs = !twin && index % 12 === 2;
      note(p, p.one[below(2)], held, parts({clause: twin ? STILL : ENDED, ...(theirs && {speaker: 1})}), theirs ? {principal: OTHER} : {});
      if (twin) fact(p, held, p.one);
      topic('expired', twin, p, p.one, twin ? [held] : [], twin ? [] : [held]);
      plain('expired', p, p.two);
    }
  }

  for (let i = 0; i < 2; i++) {
    const p = place();
    plain('control', p, p.one);
    plain('control', p, p.two);
  }
  // Asked in an order that says nothing of what each question is.
  out.topics = shuffled(out.topics, next);
  out.notes.sort((a, b) => a.observed_at < b.observed_at ? -1 : a.observed_at > b.observed_at ? 1 : 0);
  return out;
}

/** The 60 worlds of the measurement and, after them, the 3 of the pilot. */
export const worlds = (): World[] => Array.from({length: WORLDS + PILOT}, (_, i) => world(i));

export const worldsSha = (all: World[] = worlds()) => createHash('sha256').update(JSON.stringify(all)).digest('hex');

/** The pairs of notes as the dumb readers get them. Exact repeats and limits that ended are not theirs to judge. */
export function cases(all: World[]): Case[] {
  return all.flatMap(one => {
    const shown = new Map(one.notes.map(({key, text, source_ref, observed_at}): [string, Shown] => [key, {text, source_ref, observed_at}]));
    const corpus = [...shown.values()];
    return one.pairs.map(({a, b, clash, winner}) => ({world: one.index, a: shown.get(a)!, b: shown.get(b)!, corpus, clash,
      ...(winner && {winner})}));
  });
}
