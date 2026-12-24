// The description of `cortex_find` that SC-016 proposes. It is NOT in the product: only proxy.ts
// publishes it, for the measurement. The measured figures are taken from the description in force.
import { TOOLS } from '../../../src/mcp_schema.ts';

const inForce = TOOLS.find(tool => tool.name === 'cortex_find')!.description!;

export const PROPOSED_DESCRIPTION =
  'Rank active records of the launch namespace by the words they share with a question in Spanish or English. ' +
  'It matches words, not meaning: it knows no synonyms and does not translate, so widening the search is your job. ' +
  'Call it several times (up to six): the words of the question, other words for the same thing, and the same in the ' +
  'other language. Send up to three content words per call: one shared word is then enough. ' +
  'Hits are candidates, not an answer: read them with cortex_get before answering, and if none answers, say that ' +
  'nothing stored answers it. ' +
  // The description in force ends with the warning about untrusted text, so it is not repeated here.
  inForce.slice(inForce.indexOf('PROVISIONAL'));
