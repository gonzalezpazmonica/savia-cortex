// The scripted person who reviews the proposals of the Cortex arm after each session. It is a fixed rule
// that knows what the person has retired or rejected so far: a reviewer with perfect attention and
// memory, which real people are not. Not product code.
import { ProposalStore } from '../../../src/proposal_store.ts';
import { Store } from '../../../src/store.ts';

export const SCOPE = {principal: 'measure', namespace: 'measure'};

/** Words that say a sentence speaks of something that no longer holds. */
const MARKERS = /retirad|ya no|sustitu|\bantes\b|anulad|derogad|obsolet|fals[oa]|no vale|no us|no se us|dej[aó]|cancelad|rechazad|no es v[aá]lid|no vigente|reemplaz|en lugar de|en vez de|anterior|no es ciert|desmentid|erron|incorrect/;

export const plain = (text: string) => text.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '');
/** Letters and digits only, so that "Zarvok 417" is the key zarvok-417. */
export const squash = (text: string) => plain(text).replace(/[^a-z0-9]/g, '');
export const carries = (text: string, key: string) => squash(text).includes(squash(key));

/** A note is accepted unless a sentence of it gives a retired word without saying that it no longer holds. */
export function acceptsNote(text: string, bad: string[]): boolean {
  return text.split(/[.;\n]+(?=\s|$)|\n/).every(sentence =>
    !bad.some(key => carries(sentence, key)) || MARKERS.test(plain(sentence)));
}

export type Review = {operation: string; accepted: boolean; applied: boolean; text: string};

/**
 * Decides every pending proposal. A revocation is accepted when the record carries a retired word; a new
 * note, when `acceptsNote`. The proposals are decided in the order they were made.
 */
export function review(database: string, proposalStore: string, bad: string[]): Review[] {
  const proposals = new ProposalStore(proposalStore, {mainPath: database});
  try {
    const main = new Store(database);
    try {
      return proposals.list({state: 'PENDING'}, SCOPE).map(({proposal_id}) => {
        const view = proposals.show(proposal_id, SCOPE);
        let text: string;
        let accepted: boolean;
        if (view.operation === 'observe') {
          text = String(view.payload!.text);
          accepted = acceptsNote(text, bad);
        } else {
          try {
            const record = main.execute(SCOPE, 'get', {record_id: view.payload!.record_id}) as {text: string | null};
            text = record.text ?? '';
          } catch {
            text = '';
          }
          accepted = bad.some(key => carries(text, key));
        }
        if (!accepted) {
          proposals.reject(proposal_id, SCOPE);
          return {operation: view.operation, accepted, applied: false, text};
        }
        const outcome = proposals.accept(proposal_id, view.payload_hash, SCOPE, {main, identityExpired: () => false});
        return {operation: view.operation, accepted, applied: outcome.state === 'ACCEPTED', text};
      });
    } finally {
      main.close();
    }
  } finally {
    proposals.close();
  }
}
