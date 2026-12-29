// SC-023: what is worked out here, without a model, around what a model is asked: which pairs of notes it is worth asking
// about, and what a card says of who and where its notes come from. It loads nothing that reaches a model, so whoever shows
// the tray can use it. docs/contracts/tidy-v0.md describes it.
import { queryTerms, terms } from './relevance.ts';
import type { Scope } from './schema.ts';
import { loose, type Store, type TidyNote } from './store.ts';
import type { Card } from './tidy_apply.ts';
import type { Remark } from './tidy_rules.ts';
import { KIND_NAMES, type TidyStore } from './tidy_store.ts';

export type Compared = Pick<TidyNote, 'record_id' | 'version' | 'text' | 'source_ref' | 'observed_at' | 'kind' | 'project' | 'principal'>;

// Each note is set against this many of its own project, the most alike.
export const NEIGHBOURS = 5;

// ── Choosing ───────────────────────────────────────────────────────────────

const STEM = 5;
const stem = (term: string) => [...term].slice(0, STEM).join('');
// The words that say what a note is about, cut so that «entrega» and «entregas» are one.
const stems = (text: string) => queryTerms(text).searched.map(stem);

export type Pair = {older: number; newer: number; likeness: number};

// Of notes of one project, oldest first: each one with its NEIGHBOURS most alike among those that `may` go together. The
// likeness only chooses what is asked about. It is kept nowhere, and no proposal says it.
function nearest(notes: Compared[], may: (a: Compared, b: Compared) => boolean): Pair[] {
  const counted = notes.map(({text}) => {
    const found = new Map<string, number>();
    for (const name of stems(text)) found.set(name, (found.get(name) ?? 0) + 1);
    return found;
  });
  const holders = new Map<string, Array<[number, number]>>();
  counted.forEach((found, i) => { for (const [name, n] of found) holders.get(name)?.push([i, n]) ?? holders.set(name, [[i, n]]); });
  // A word of few notes says more than one that all of them have.
  const weight = (name: string, n: number) => (1 + Math.log(n)) * Math.log(1 + notes.length / holders.get(name)!.length);
  const size = counted.map(found => Math.sqrt([...found].reduce((sum, [name, n]) => sum + weight(name, n) ** 2, 0)) || 1);
  const pairs = new Map<string, Pair>();
  counted.forEach((found, i) => {
    const shared = new Float64Array(notes.length);
    for (const [name, n] of found) for (const [j, m] of holders.get(name)!) shared[j] += weight(name, n) * weight(name, m);
    const others = [...shared.keys()].filter(j => j !== i && may(notes[i], notes[j]))
      .map(j => ({j, likeness: shared[j] / (size[i] * size[j])})).sort((a, b) => b.likeness - a.likeness || a.j - b.j);
    for (const {j, likeness} of others.slice(0, NEIGHBOURS)) {
      const [older, newer] = i < j ? [i, j] : [j, i];
      pairs.set(`${older}:${newer}`, {older, newer, likeness});
    }
  });
  return [...pairs.values()];
}

export type Choice = {pairs: Array<[Compared, Compared]>; possible: number};

// The pairs worth asking about, the most alike first, and how many there are in all. Notes of two projects are never a pair.
export function chooseCandidates(notes: Compared[], may: (a: Compared, b: Compared) => boolean): Choice {
  const projects = Map.groupBy(notes, note => note.project);
  const found: Array<Pair & {among: Compared[]}> = [];
  let possible = 0;
  for (const among of projects.values()) {
    possible += among.length * (among.length - 1) / 2;
    for (const pair of nearest(among, may)) found.push({...pair, among});
  }
  return {possible, pairs: found.sort((a, b) => b.likeness - a.likeness)
    .map(({among, older, newer}) => [among[older], among[newer]])};
}

// ── Where two notes come from ──────────────────────────────────────────────

// One person, and known. Only then may one of the two be kept in place of the other.
export const samePerson = (a: Compared, b: Compared) => a.principal !== null && a.principal === b.principal;
const day = (note: Pick<Compared, 'observed_at'>) => note.observed_at.slice(0, 10);
export const sameDay = (a: Compared, b: Compared) => day(a) === day(b);
const sameSource = (a: string, b: string) => loose(a) === loose(b);

// ── What a card says besides its notes ─────────────────────────────────────

const NEGATIONS = new Set(['no', 'ni', 'nunca', 'jamas', 'tampoco', 'nada', 'nadie', 'ningun', 'ninguno', 'ninguna', 'sin']);
// The words of a text that the other does not have, with the small words that lead to them: «antes de mediodía».
export function onlyIn(text: string, other: string): string[] {
  const there = new Set(terms(other).map(stem));
  const found: string[] = [];
  let run: string[] = [], lead: string[] = [];
  const close = () => { if (run.length > 0) found.push(run.join(' ')); run = []; lead = []; };
  for (const word of text.split(/\s+/u).filter(Boolean)) {
    const own = terms(word);
    const says = own.filter(term => NEGATIONS.has(term) || /\p{N}/u.test(term) || queryTerms(term).searched.length > 0);
    if (says.some(term => !there.has(stem(term)))) {
      run.push(...lead, word);
      lead = [];
    } else if (says.length === 0 && own.length > 0) lead.push(word);
    else close();
    if (/[.,;:!?]$/u.test(word)) close();
  }
  close();
  return found.map(words => words.replace(/[.,;:!?]+$/u, ''));
}

// Of the notes that wait with this one or against the same other one, those that name the same source: they are one voice.
function echoes(tray: TidyStore, main: Store, scope: Scope, [a, b]: [TidyNote, TidyNote]): Array<[string, string]> {
  const near = new Map([[a.record_id, new Set<string>()], [b.record_id, new Set<string>()]]);
  for (const kind of KIND_NAMES) {
    for (const {notes} of tray.waiting(main, scope, kind)) {
      if (notes.length !== 2) continue;
      const ids = notes.map(note => note.record_id);
      for (const [id, against] of [ids, ids.toReversed()]) {
        // `id` says the same as one of the card, or clashes with the other one of it.
        const beside = kind === 'contradiction' ? against === a.record_id ? b.record_id : against === b.record_id ? a.record_id : undefined : against;
        if (id !== a.record_id && id !== b.record_id && beside !== undefined) near.get(beside)?.add(id);
      }
    }
  }
  return [a, b].flatMap(note => {
    const ids = [...near.get(note.record_id)!];
    return ids.filter(id => {
      // One that changed a moment ago is no support of anything.
      try { return sameSource(main.tidyNotes(scope.namespace, [id])[0].source_ref, note.source_ref); } catch { return false; }
    }).map((id): [string, string] => [note.record_id, id]);
  });
}

// What a card of a model adds to its two notes, read now and kept nowhere.
export function cardRemarks(tray: TidyStore, main: Store, scope: Scope, {kind, notes}: Card): Remark[] {
  if (kind !== 'same_idea' && kind !== 'contradiction') return [];
  const [a, b] = notes as [TidyNote, TidyNote];
  if (kind === 'same_idea') {
    const lines = [...onlyIn(a.text, b.text).map(words => `solo en la primera: ${words}`), ...onlyIn(b.text, a.text).map(words => `solo en la segunda: ${words}`)];
    return [{says: '¿Con cuál te quedas? La otra pasa a su historia, con lo que solo dice ella.'},
      ...(lines.length === 0 ? [] : [{says: 'Palabras que solo están en una de las dos:', words: lines.join('\n')}])];
  }
  const said: Remark[] = [{says: '¿Cuál vale? La primera o la segunda (keep, con su número), las dos (both) o ninguna (neither).'}];
  if (!sameDay(a, b)) said.push({says: `La primera es del ${day(a)} y la segunda del ${day(b)}. La fecha no dice cuál vale.`});
  if (!samePerson(a, b)) {
    said.push({says: a.principal === null || b.principal === null ? 'No consta de quién es alguna de las dos:' : 'Son de personas distintas:',
      words: [a, b].map((note, i) => `${i === 0 ? 'la primera' : 'la segunda'}: ${note.principal ?? '(no consta)'}`).join('\n')});
  }
  for (const [id, other] of echoes(tray, main, scope, [a, b])) {
    said.push({says: `Esta otra nota viene de la misma fuente que la ${id === a.record_id ? 'primera' : 'segunda'}. Son un solo apoyo, no dos:`, words: other});
  }
  return said;
}
