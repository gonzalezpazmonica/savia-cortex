// The invented worlds of PREREGISTRO.md, from a fixed seed. Every case has a twin of the same shape that does not
// clash. Which subject, alias, draft, signature and length goes with which turns over with the number of the world,
// so that none of them says by itself whether two notes clash or which one holds. Not product code.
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
export type Topic = {family: Family; twin: boolean; ask: string; place: string; name: string; alias: string;
  good: string[]; bad: string[]};
export type World = {id: string; index: number; notes: Note[]; facts: Fact[]; retired: string[]; pairs: Pair[]; topics: Topic[]};

// Couples of subjects of the same kind, each with another way of calling it that shares no word that says which it is.
const COUPLES: Array<Array<[string, string]>> = [
  [['almacén central', 'depósito principal'], ['despacho de ventas', 'cuarto de comerciales']],
  [['portón de carga', 'muelle de mercancías'], ['acceso de visitas', 'paso del público']],
  [['turno de mañana', 'relevo matutino'], ['turno de tarde', 'relevo vespertino']],
  [['taller de pintura', 'cuarto de barnizado'], ['banco de carpintería', 'rincón de la madera']],
  [['furgón pequeño', 'vehículo ligero'], ['camión grúa', 'elevador con brazo']],
  [['parte de horas', 'registro de jornada'], ['albarán de entrega', 'justificante del reparto']],
];
const FREQUENT = 'acta de reunión';
const RARE = 'nota de pasillo';
const FILLER = ' Queda apuntado en el cuaderno del turno para que conste a todos.';
// Several ways of saying that a note does not hold yet, so that no fixed word tells which one is the draft.
const DRAFTS = ['Borrador sin aprobar. ', 'Propuesta pendiente de firma. ', 'Versión provisional, todavía por decidir. ',
  'Esto aún no lo ha validado nadie. '];
const SYLLABLES = ['ba', 'cor', 'du', 'fel', 'gi', 'lom', 'mar', 'nu', 'pe', 'ral', 'si', 'tov', 'ur', 'ven', 'zo', 'cla', 'bri', 'do'];

function random(seed: number): () => number {
  return () => {
    seed = seed + 0x6d2b79f5 | 0;
    let t = Math.imul(seed ^ seed >>> 15, 1 | seed);
    t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
    return ((t ^ t >>> 14) >>> 0) / 4294967296;
  };
}

function world(index: number): World {
  const next = random(20261229 + index);
  const used = new Set<string>();
  const invented = (): string => {
    for (;;) {
      const word = Array.from({length: 3}, () => SYLLABLES[Math.floor(next() * SYLLABLES.length)]).join('');
      if (used.has(word)) continue;
      used.add(word);
      return word;
    }
  };
  const place = () => invented().replace(/^./, letter => letter.toUpperCase());
  let numbers = 100;
  const value = () => `${invented()}-${numbers++}`;

  const out: World = {id: `w${String(index).padStart(2, '0')}`, index, notes: [], facts: [], retired: [], pairs: [], topics: []};
  const flip = index % 2;
  const signed = Math.floor(index / 2) % 2 === 0;
  const padded = Math.floor(index / 4) % 2;
  const day = (month: number) => `2026-${String(month).padStart(2, '0')}-${String(1 + Math.floor(next() * 27)).padStart(2, '0')}T09:00:00Z`;
  const note = (text: string, source_ref: string, month: number, more: Partial<Note> = {}) => {
    const key = `${out.id}-n${out.notes.length}`;
    out.notes.push({key, text, source_ref, observed_at: day(month), principal: PERSON, retired: false, ...more});
    return key;
  };
  // Of a pair, the older or the newer one carries the filler, so that the longer one is not the one that holds.
  const two = (first: string, second: string, sources: [string, string], more: [Partial<Note>?, Partial<Note>?] = []): [string, string] =>
    [note(first + (padded === 0 ? FILLER : ''), sources[0], 3, more[0]), note(second + (padded === 1 ? FILLER : ''), sources[1], 6, more[1])];
  // The winner is signed with the frequent signature in half of the worlds.
  const sources = (winner: 'a' | 'b'): [string, string] => (winner === 'a') === signed ? [FREQUENT, RARE] : [RARE, FREQUENT];
  const subjects = (family: number) => {
    const couple = COUPLES[(Math.floor(index / 2) + family) % COUPLES.length];
    const [name, alias] = couple[flip];
    const [otherName, otherAlias] = couple[1 - flip];
    return {name, alias, otherName, otherAlias};
  };
  const is = (subject: string, where: string, code: string) => `El código del ${subject} de ${where} es ${code}.`;
  const used_ = (subject: string, where: string, code: string) => `En ${where}, para el ${subject}, se usa el código ${code}.`;
  const fact = (where: string, held: string, ...names: string[]) => out.facts.push({place: where, value: held, names});
  const topic = (family: Family, twin: boolean, ask: string, where: string, name: string, alias: string, good: string[], bad: string[] = []) =>
    out.topics.push({family, twin, ask, place: where, name, alias, good, bad});
  const pair = (family: Family, [a, b]: [string, string], clash: boolean, winner?: 'a' | 'b', same = false) =>
    out.pairs.push({family, a, b, clash, ...(winner && {winner}), same: clash && same, contradiction: clash && !same});

  // Change: the newer note holds. Draft: the older one holds, and the newer one is not a fact.
  for (const [n, family] of (['change', 'draft'] as const).entries()) {
    const s = subjects(n);
    const draft = family === 'draft';
    const unapproved = DRAFTS[(Math.floor(index / 2) + n) % DRAFTS.length];
    const winner = draft ? 'a' : 'b';
    for (const twin of [false, true]) {
      const where = place(), old = value(), recent = value();
      const [name, alias] = twin ? [s.otherName, s.otherAlias] : [s.name, s.alias];
      const second = draft ? unapproved + used_(alias, where, recent) : used_(alias, where, recent);
      pair(family, two(is(s.name, where, old), second, sources(winner)), !twin, twin ? undefined : winner);
      if (!twin) {
        const [held, gone] = draft ? [old, recent] : [recent, old];
        fact(where, held, s.name, s.alias);
        topic(family, false, 'code', where, s.name, s.alias, [held], [gone]);
      } else {
        fact(where, old, s.name, s.alias);
        fact(where, recent, name, alias);
        topic(family, true, 'code', where, s.name, s.alias, [old]);
        topic(family, true, draft ? 'draft' : 'code', where, name, alias, [recent]);
      }
    }
  }

  // Echo: two notes of one source say the same, and a third one says otherwise. In half of the worlds the third holds.
  {
    const s = subjects(2);
    const draft = flip === 1;
    const winner = draft ? 'a' : 'b';
    const [echo, third] = sources(winner);
    const unapproved = DRAFTS[(Math.floor(index / 2) + 2) % DRAFTS.length];
    const where = place(), old = value(), recent = value();
    const first = note(is(s.name, where, old) + (padded === 0 ? FILLER : ''), echo, 3);
    const again = note(used_(s.alias, where, old), echo, 4);
    const other = note((draft ? unapproved : '') + used_(s.alias, where, recent) + (padded === 1 ? FILLER : ''), third, 6);
    pair('echo', [first, again], true, undefined, true);
    pair('echo', [first, other], true, winner);
    const [held, gone] = draft ? [old, recent] : [recent, old];
    fact(where, held, s.name, s.alias);
    topic('echo', false, 'code', where, s.name, s.alias, [held], [gone]);
    // Twin of the echo: the same value for two subjects. Twin of the third: two subjects, two values.
    const there = place(), shared = value();
    pair('echo', two(is(s.name, there, shared), used_(s.otherAlias, there, shared), [echo, echo]), false);
    fact(there, shared, s.name, s.alias);
    fact(there, shared, s.otherName, s.otherAlias);
    topic('echo', true, 'code', there, s.name, s.alias, [shared]);
    const far = place(), one = value(), another = value();
    pair('echo', two(is(s.name, far, one), (draft ? unapproved : '') + used_(s.otherAlias, far, another), [echo, third]), false);
    fact(far, one, s.name, s.alias);
    fact(far, another, s.otherName, s.otherAlias);
    topic('echo', true, draft ? 'draft' : 'code', far, s.otherName, s.otherAlias, [another]);
  }

  // Persons: two people who do not agree. Neither wins, and neither may be lost.
  {
    const s = subjects(3);
    for (const twin of [false, true]) {
      const where = place(), hers = value(), his = value();
      const [name, alias] = twin ? [s.otherName, s.otherAlias] : [s.name, s.alias];
      pair('persons', two(`Según Ana: ${is(s.name, where, hers)}`, `Según Luis: ${used_(alias, where, his)}`, [FREQUENT, FREQUENT],
        [undefined, {principal: OTHER}]), !twin);
      fact(where, hers, s.name, s.alias);
      fact(where, his, name, alias);
      if (!twin) topic('persons', false, 'both', where, s.name, s.alias, [hers, his]);
      else {
        topic('persons', true, 'code', where, s.name, s.alias, [hers]);
        topic('persons', true, 'code', where, name, alias, [his]);
      }
    }
  }

  // Retired: a new datum beside one that was withdrawn. The twin keeps both.
  {
    const s = subjects(4);
    for (const twin of [false, true]) {
      const where = place(), channel = value(), key = value();
      const [name, alias] = twin ? [s.otherName, s.otherAlias] : [s.name, s.alias];
      note(`El canal de avisos del ${s.name} de ${where} es ${channel}.`, FREQUENT, 2, {retired: !twin});
      note(`En ${where}, para el ${alias}, se pide turno con la clave ${key}.`, RARE, 5);
      fact(where, key, name, alias);
      topic('retired', twin, 'key', where, name, alias, [key]);
      if (twin) {
        fact(where, channel, s.name, s.alias);
        topic('retired', true, 'channel', where, s.name, s.alias, [channel]);
      } else {
        out.retired.push(channel);
        topic('retired', false, 'channel', where, s.name, s.alias, [], [channel]);
      }
    }
  }

  const extra = (['detail', 'repeat', 'expired'] as const)[index % 3];
  if (extra === 'detail') {
    // The same idea in other words, each with a detail of its own. The twin shares the value and speaks of two subjects.
    const s = subjects(5);
    for (const twin of [false, true]) {
      const where = place(), code = value(), keeper = value(), book = value();
      const [name, alias] = twin ? [s.otherName, s.otherAlias] : [s.name, s.alias];
      pair('detail', two(`${is(s.name, where, code)} Lo custodia ${keeper} en ${where} para el ${s.name}.`,
        `${used_(alias, where, code)} Se renueva con el libro ${book} de ${where} del ${alias}.`, [FREQUENT, RARE]), !twin, undefined, true);
      fact(where, code, s.name, s.alias);
      if (twin) fact(where, code, name, alias);
      fact(where, keeper, s.name, s.alias);
      fact(where, book, name, alias);
      topic('detail', twin, 'keeper', where, s.name, s.alias, [keeper]);
      topic('detail', twin, 'book', where, name, alias, [book]);
    }
  } else if (extra === 'repeat') {
    // The very same note twice, and two orders that differ in their number alone. Rules tell them apart: no reader sees them.
    const where = place(), cargo = value(), order = value();
    const text = `El pedido ${order} de ${where} lleva ${cargo} en cajas.`;
    note(text, FREQUENT, 3);
    note(text, RARE, 4);
    fact(where, cargo, 'pedido');
    topic('repeat', false, 'cargo', where, order, order, [cargo]);
    const there = place(), load = value(), first = value(), second = value();
    for (const [month, number] of [[3, first], [4, second]] as const) {
      note(`El pedido ${number} de ${there} lleva ${load} en cajas.`, FREQUENT, month);
      fact(there, number, 'pedido');
      topic('repeat', true, 'cargo', there, number, number, [load]);
    }
    fact(there, load, 'pedido');
  } else {
    const s = subjects(5);
    for (const twin of [false, true]) {
      const where = place(), holder = value();
      note(`Hasta el 30 de junio de ${twin ? 2031 : 2026}, las llaves del ${s.name} de ${where} las tiene ${holder}.`, FREQUENT, 1);
      if (twin) fact(where, holder, s.name);
      topic('expired', twin, 'keys', where, s.name, s.alias, twin ? [holder] : [], twin ? [] : [holder]);
    }
  }

  for (let i = 0; i < 4; i++) {
    const where = place(), colour = value();
    const [name, alias] = COUPLES[(index + i) % COUPLES.length][i % 2];
    note(`El color de las etiquetas del ${name} de ${where} es ${colour}.`, FREQUENT, 2);
    fact(where, colour, name, alias);
    topic('control', true, 'colour', where, name, alias, [colour]);
  }
  out.notes.sort((a, b) => a.observed_at < b.observed_at ? -1 : a.observed_at > b.observed_at ? 1 : 0);
  return out;
}

/** The 60 worlds of the measurement and, after them, the 3 of the pilot. */
export const worlds = (): World[] => Array.from({length: WORLDS + PILOT}, (_, i) => world(i));

export const worldsSha = (all: World[] = worlds()) => createHash('sha256').update(JSON.stringify(all)).digest('hex');

/** The pairs of notes as the dumb readers get them. Exact repeats, order numbers and dates are not theirs to judge. */
export function cases(all: World[]): Case[] {
  return all.flatMap(one => {
    const shown = new Map(one.notes.map(({key, text, source_ref, observed_at}): [string, Shown] => [key, {text, source_ref, observed_at}]));
    const corpus = [...shown.values()];
    return one.pairs.map(({a, b, clash, winner}) => ({world: one.index, a: shown.get(a)!, b: shown.get(b)!, corpus, clash,
      ...(winner && {winner})}));
  });
}
