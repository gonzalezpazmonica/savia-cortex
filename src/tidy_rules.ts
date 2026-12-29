// SC-020: what the rules find to tidy. Nothing is found yet: the tests of this piece come first.
import type { Scope } from './schema.ts';
import type { Store } from './store.ts';
import type { Card } from './tidy_apply.ts';
import type { Kind, TidyStore } from './tidy_store.ts';

export type Report = {notes: number; compared: number; possible: number; added: number; waiting: number; kinds: Record<Kind, number>;
  left_out: number; apart: number; other_kind: number; contradictions: 'not_searched'};

export function limitPassed(_text: string, _now: Date): boolean {
  return false;
}

export function remarks(_card: Card): Array<{says: string; words?: string}> {
  return [];
}

export function searchNotes(_tray: TidyStore, _main: Store, _scope: Scope, _now: Date): Report {
  return {notes: 0, compared: 0, possible: 0, added: 0, waiting: 0,
    kinds: {repeated: 0, similar: 0, same_idea: 0, contradiction: 0, past_date: 0}, left_out: 0, apart: 0, other_kind: 0,
    contradictions: 'not_searched'};
}
