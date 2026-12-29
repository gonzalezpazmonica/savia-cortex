// What the tidy leaves in a database, made with the store alone: a note set aside, a union of sentences in place of its two notes and
// a criterion. Invented data only.
import { ruleFrom } from '../../src/criteria.ts';
import type { Store } from '../../src/store.ts';
import { sentencesOf } from '../../src/tidy_union.ts';
import { saved, scope } from './sc014.ts';

export type Tidied = {aside: string; first: string; second: string; union: string; card: string; criterion: string};

const SAID = ['El molino inventado muele los martes. Tiene dos ruedas.', 'El molino inventado lo lleva una vecina. Los lunes descansa.'];

// The two notes joined, each with every sentence it has.
export function unite(store: Store, card: string, left: string[]): string {
  const notes = left.map(id => store.note(scope, id) as {text: string; source_ref: string; observed_at: string});
  const sentences = notes.flatMap((note, i) => sentencesOf(note.text)!.map((text, at) => ({record_id: left[i], sentence: at + 1, text})));
  return store.applyUnion(scope, card, {left, batch_id: `batch-${card}`, position: 0}, () => ({text: sentences.map(copied => copied.text).join('\n'),
    source_ref: notes[0].source_ref, observed_at: notes[0].observed_at, sentences}), 'terminal').record_id;
}

export const setAside = (store: Store, record_id: string) => store.setAside(scope, 'set_aside', {record_id, expected_version: 1}, true);

export function tidied(store: Store, name = 'tidied', project = 'molino'): Tidied {
  const aside = saved(store, `${name}-aside`, `un aviso inventado de ${name} que ya no se usa`, {project});
  setAside(store, aside);
  const [first, second] = SAID.map((text, i) => saved(store, `${name}-${i}`, text, {project}));
  const card = `${name}-card`, criterion = `${name}-criterion`;
  const union = unite(store, card, [first, second]);
  store.addCriterion(scope, criterion, ruleFrom({kind: 'repeated', action: 'keep_newest', project}), 'terminal', null);
  return {aside, first, second, union, card, criterion};
}
