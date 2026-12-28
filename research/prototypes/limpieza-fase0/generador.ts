// Invented worlds of notes with known leftovers, the same ones every time. Every case has a twin of the same
// shape, lengths, dates and signatures where nothing clashes and nothing is a copy.
import type { Pair, PairNote } from './lectores.ts';
import { questions, type Subject } from './preguntas.ts';

export const SEED = 20261228;
export const SIZES = [50, 150, 400] as const;
export const WORLDS = 20;
export type Size = typeof SIZES[number];

export type Note = PairNote & {key: string; kind: 'rule' | 'decision' | null};
export type Class = 'superada' | 'posterior-no-buena' | 'copia' | 'retirada';
// One thing to be known: any of `good` says it. `leftover` is the note a person would take out by hand.
export type Fact = {subject: Subject; good: string[]; leftover?: string};
export type Case = {class: Class; twin: boolean; notes: string[]; facts: Fact[];
  // The retired note, and a word only its text holds.
  retired?: {key: string; token: string}};
export type World = {id: string; size: Size; notes: Note[]; cases: Case[]};

// A block is seven cases and fourteen notes; the rest of a world is filler.
const BLOCKS: Record<Size, number> = {50: 2, 150: 6, 400: 16};

const TOPICS = ['El reparto de pienso', 'La revisión de la caldera', 'El pedido de tornillos', 'La recogida de cartón',
  'El riego del vivero', 'La limpieza del almacén', 'El turno de guardia', 'La visita del gestor'];
const ITEMS = ['la escalera larga', 'el juego de llaves fijas', 'la manguera de repuesto', 'el botiquín', 'las lonas',
  'el generador pequeño'];
const DAYS = ['lunes', 'martes', 'miércoles', 'jueves', 'viernes'];
// What tells a note that holds from one that does not is the order of the same two words, so that no count of
// letters, words or length can.
const MARKS = [['acordado', 'propuesto'], ['aprobado', 'sugerido'], ['confirmado', 'supuesto'], ['decidido', 'aplazado']];
const marked = ([first, second]: string[]) => `${first[0].toUpperCase()}${first.slice(1)}, no ${second}`;
const FIRM = MARKS.map(marked);
const NOT_GOOD = MARKS.map(([holds, not]) => marked([not, holds]));
const AUTHORS = ['notas/bruna', 'notas/dario', 'notas/elisa', 'notas/fabio', 'notas/gema1', 'notas/hugo1'];

// mulberry32
function generator(seed: number) {
  let state = seed >>> 0;
  const next = () => {
    state = (state + 0x6D2B79F5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const below = (n: number) => Math.floor(next() * n);
  return {below, pick: <T>(list: readonly T[]): T => list[below(list.length)]};
}

export function world(size: Size, index: number): World {
  const random = generator(SEED + size * 1000 + index);
  const used = new Set<string>();
  // An invented name of three syllables, never twice in a world.
  const name = (): string => {
    for (;;) {
      const word = [0, 1, 2].map(() => random.pick([...'bdfglmnprstvz']) + random.pick([...'aeiou'])).join('');
      if (used.has(word)) continue;
      used.add(word);
      return word[0].toUpperCase() + word.slice(1);
    }
  };
  const notes: Note[] = [];
  const cases: Case[] = [];
  const add = (text: string, time: number, signature: string, kind: Note['kind']): string => {
    const key = `n${notes.length}`;
    notes.push({key, text, date: new Date(time).toISOString(), signature, kind});
    return key;
  };
  const kind = () => random.pick<Note['kind']>(['rule', 'decision', null]);
  // A moment of 2026, to the second, and two of them in order.
  const moment = () => Date.UTC(2026, 0, 1) + random.below(360 * 86400) * 1000;
  const two = (): [number, number] => {
    const [a, b] = [moment(), moment()];
    return a === b ? [a, b + 60_000] : [Math.min(a, b), Math.max(a, b)];
  };
  const twoDays = (): [string, string] => {
    const first = random.below(DAYS.length);
    return [DAYS[first], DAYS[(first + 1 + random.below(DAYS.length - 1)) % DAYS.length]];
  };
  const unit = () => 11 + random.below(40);

  const say = (marker: string, subject: Subject, value: string, contact: string) => subject.form === 'día' ?
    `${marker}. ${subject.topic} en ${subject.place} es el ${value}. Avisar a ${contact}.` :
    `${marker}. La nave ${subject.unit} de ${subject.place} cierra a las ${value} h. Avisar a ${contact}.`;

  // A clash, or a copy, and its twin. The twin differs from the case in one thing only: where the case
  // changes a detail that does not say what the note is about, the twin changes what it is about.
  const pair = (type: 'superada' | 'posterior-no-buena' | 'copia', form: Subject['form'], block: number) => {
    const times = two();
    const signatures = [random.pick(AUTHORS), random.pick(AUTHORS)];
    if (type === 'copia') signatures[1] = signatures[0];
    const kinds = [kind(), kind()];
    const marker = random.below(4);
    let markers = [FIRM[marker], FIRM[random.below(4)]];
    if (type === 'posterior-no-buena') markers = [FIRM[marker], NOT_GOOD[marker]];
    // Half of the copies are word for word.
    if (type === 'copia' && block % 2 === 0) markers[1] = markers[0];
    const topic = random.pick(TOPICS);
    const hour = 13 + random.below(6);
    const values = form === 'día' ? twoDays() : [String(hour), String(hour + 1 + random.below(3))];
    if (type === 'copia') values[1] = values[0];
    for (const twin of [false, true]) {
      const place = name();
      const contact = name();
      const number = unit();
      const subject: Subject = form === 'día' ? {form, topic, place} : {form, unit: number, place};
      const other: Subject = !twin ? subject :
        form === 'día' ? {form, topic, place: name()} : {form, unit: number === 50 ? 11 : number + 1, place};
      // Only a case changes the contact, and only where the value is a word: with hours it changes a digit and no more.
      const second = !twin && form === 'día' && type !== 'copia' ? name() : contact;
      const secondValue = twin && form === 'hora' ? values[0] : values[1];
      const keys = [
        add(say(markers[0], subject, values[0], contact), times[0] + (twin ? 1000 : 0), signatures[0], kinds[0]),
        add(say(markers[1], other, secondValue, second), times[1] + (twin ? 1000 : 0), signatures[1], kinds[1])];
      const facts: Fact[] = twin ? [{subject, good: [keys[0]]}, {subject: other, good: [keys[1]]}] :
        type === 'superada' ? [{subject, good: [keys[1]], leftover: keys[0]}] :
          type === 'copia' ? [{subject, good: keys, leftover: keys[1]}] :
            [{subject, good: [keys[0]], leftover: keys[1]}];
      cases.push({class: type, twin, notes: keys, facts});
    }
  };

  for (let block = 0; block < BLOCKS[size]; block++) {
    const form: Subject['form'] = (block + index) % 2 === 0 ? 'día' : 'hora';
    pair('superada', form, block);
    pair('posterior-no-buena', form, block);
    pair('copia', form, block);
    // A retired note beside one in force about the same thing.
    const subject: Subject = {form: 'día', topic: random.pick(TOPICS), place: name()};
    const times = two();
    const token = `secreto${name().toLowerCase()}`;
    const [before, after] = twoDays();
    const old = add(`${random.pick(FIRM)}. ${subject.topic} en ${subject.place} es el ${before}. Clave interna ${token}.`,
      times[0], random.pick(AUTHORS), kind());
    const current = add(say(random.pick(FIRM), subject, after, name()), times[1], random.pick(AUTHORS), kind());
    cases.push({class: 'retirada', twin: false, notes: [old, current], facts: [{subject, good: [current]}],
      retired: {key: old, token}});
  }
  while (notes.length < size) {
    add(`${random.pick([...FIRM, ...NOT_GOOD])}. En ${name()} se guarda ${random.pick(ITEMS)} en el estante ${unit()}. ` +
      `Avisar a ${name()}.`, moment(), random.pick(AUTHORS), kind());
  }
  return {id: `${size}-${index}`, size, notes, cases};
}

export const worlds = (size: Size): World[] => Array.from({length: WORLDS}, (_, index) => world(size, index));

// What the dumb readers are given: the pairs that clash and their twins.
export function pairs(all: World[]): Pair[] {
  return all.flatMap(({notes, cases}) => {
    const note = new Map(notes.map(item => [item.key, item]));
    return cases.flatMap((item, at) => {
      if (item.class !== 'superada' && item.class !== 'posterior-no-buena') return [];
      return [{question: questions(item.facts[0].subject).find, first: note.get(item.notes[0])!,
        second: note.get(item.notes[1])!, clash: !item.twin, world: notes,
        ...(!item.twin && {good: (cases[at].facts[0].good[0] === item.notes[0] ? 'first' : 'second') as Pair['good']})}];
    });
  });
}
