// SC-034: of the notes in force without a date, those whose text writes one limit with a full date are proposed to hold
// until that day. It only proposes, into the queue of SC-008, once for each note and day: a no is not asked again.
import { CortexError } from './errors.ts';
import { ProposalStore } from './proposal_store.ts';
import type { Scope } from './schema.ts';
import type { Store } from './store.ts';
import { currentNotes, writtenLimit } from './tidy_rules.ts';

const key = (id: string, day: string) => `written-date:${id}:${day}`;

export function suggestDates(main: Store, scope: Scope, proposalStore: string): number {
  // Left alone: a note that has a date or waits for one, and one that was answered it needs none.
  const dated = new Set([...(main.reader(scope).review({all: true}) as {items: Array<{record_id: string}>}).items.map(item => item.record_id),
    ...main.saidOfDates(scope.namespace)]);
  const found = currentNotes(main, scope).flatMap(note => {
    const day = dated.has(note.record_id) ? undefined : writtenLimit(note.text);
    // A note that holds a withdrawn text is left as it is: its proposal would show it again.
    return day && main.withdrawnBefore(scope.namespace, note.text, true).length === 0 ? [{note, day}] : [];
  });
  if (found.length === 0) return 0;
  const proposals = new ProposalStore(proposalStore, {mainPath: main.file});
  try {
    const made = proposals.keyed(scope, 'review', 'written-date:');
    let proposed = 0;
    for (const {note, day} of found) {
      if (made.has(key(note.record_id, day))) continue;
      try {
        proposals.create(scope, 'review', {record_id: note.record_id, expected_version: note.version, valid_until: day,
          provenance: {source_ref: 'cortex:written-date', observed_at: note.recorded_at}, idempotency_key: key(note.record_id, day)});
        proposed++;
      } catch (error) {
        // The queue is full: the rest is proposed another time.
        if (error instanceof CortexError && error.code === 'LIMIT_EXCEEDED') break;
        throw error;
      }
    }
    return proposed;
  } finally {
    proposals.close();
  }
}
