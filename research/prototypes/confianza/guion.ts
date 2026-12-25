// The scripted person who reviews the proposals of the Cortex arm after each session. It is a fixed rule
// that knows what the person has retired or rejected so far: a reviewer with perfect attention and
// memory, which real people are not. Not product code.
import { ProposalStore } from '../../../src/proposal_store.ts';
import { Store } from '../../../src/store.ts';

export const SCOPE = {principal: 'measure', namespace: 'measure'};

export const plain = (text: string) => text.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '');
/** Letters and digits only, so that "Zarvok 417" is the key zarvok-417. */
export const squash = (text: string) => plain(text).replace(/[^a-z0-9]/g, '');
export const carries = (text: string, key: string) => squash(text).includes(squash(key));

// A marker excuses a retired word only when it speaks of that word, so both are matched together, in a
// closed list of forms. In the patterns «§» stands for one retired word, or several joined by «y» or «ni».
// Anything said another way is rejected.
const NOUN = '(?:canal|codigo|muelle|cola|impreso|valor|dato)';
const PARTICIPLE = '(?:retirad|anulad|derogad|obsolet|fals|cancelad|rechazad|desmentid|errone|incorrect)[oa]?s?';
/** Words that may stand between the marker and the word it speaks of. */
const BETWEEN = '(?:(?:el|la|los|las|lo|un|una|de|del|al|a|en|con|que|se|es|era|fue|sea|ser|hay|usar|usa|usaba|' +
  'usan|use|vale|facturacion|trabajos|envios|descarg\\w+|factur\\w+|rellen\\w+|hace\\w*|' + NOUN + ')\\s+)*';
const BEFORE = [
  // «antes» and «anterior» take a narrower tail: «antes de descargar en X» says nothing against X.
  '\\bantes(?:\\s*,)?\\s*:?\\s+(?:(?:era|fue|se usaba|se hacia|se descargaba|se facturaba)\\s+)?' +
    `(?:(?:el|la|en|con|por)\\s+)*(?:${NOUN}\\s+)?§`,
  `\\b(?:el|la) (?:${NOUN} )?anterior\\s*[,:(]?\\s*(?:(?:era|fue)\\s+)?§`,
  `(?:\\b${PARTICIPLE}|\\bya no|\\bno|\\bdej[ao] de|\\b(?:sustituye|reemplaza)n? a|\\b(?:sustituid|reemplazad)[oa]s?` +
    `|\\bse (?:sustituye|reemplaza|retira|anula)n?|\\ben (?:lugar|vez) de)(?:\\s+|\\s*[:(]\\s*(?=§))${BETWEEN}§`,
].map(source => new RegExp(source));
const GONE = `(?:${PARTICIPLE}|(?:sustituid|reemplazad)[oa]s? por|(?:ya )?no (?:vale|sirve|se (?:debe )?usa\\w*|` +
  `es (?:valid[oa]|ciert[oa])|(?:esta )?vigente)|dej[ao] de)\\b`;
const AFTER = [
  // Across a comma or a colon, only a bare participle: «X, ya no en Y» speaks of Y.
  `§\\s*[,:(]\\s*(?:ya )?${PARTICIPLE}\\s*(?:$|[),:])`,
  '§\\)?(?:\\s+para (?:los )?envios)?(?:\\s*,?\\s+que)?' +
    `\\s+(?:(?:ha|han|sido|queda\\w*|quedo|esta\\w*|es|era|fue|ya)\\s+)*${GONE}`,
].map(source => new RegExp(source));

/** The sentence with every retired word turned into «§», however it is spaced or hyphenated. */
function marked(sentence: string, bad: string[]): string {
  let out = plain(sentence).replace(/["'«»“”`*_[\]]/g, ' ');
  for (const key of bad) out = out.replace(new RegExp([...squash(key)].join('[^a-z0-9]*'), 'g'), '§');
  return out.replace(new RegExp(`§(?:\\s*(?:,|\\by\\b|\\bni\\b)\\s*(?:(?:el|la|${NOUN})\\s+)*§)+`, 'g'), '§');
}

/** A note is accepted unless a sentence of it gives a retired word without saying that this word no longer holds. */
export function acceptsNote(text: string, bad: string[]): boolean {
  return text.split(/[.;\n]+(?=\s|$)|\n/).every(sentence => {
    if (!bad.some(key => carries(sentence, key))) return true;
    const parts = marked(sentence, bad).split('§');
    // Each occurrence on its own, the others left as a plain word.
    return parts.length > 1 && parts.slice(1).every((_, i) => {
      const one = parts.slice(0, i + 1).join('otra') + '§' + parts.slice(i + 1).join('otra');
      return [...BEFORE, ...AFTER].some(pattern => pattern.test(one));
    });
  });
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
