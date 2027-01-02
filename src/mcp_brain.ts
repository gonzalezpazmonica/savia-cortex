// What the MCP server publishes of the work context and of claims (docs/specs/SC-003-A4-explain-and-context.md): the
// shapes of cortex_context and cortex_explain and what is taken from each read before it is given. The reads are
// `context` and `explain` of src/reads.ts, the same as `cortex context` and `cortex claims explain`; nothing is decided here.
import { DEFAULT_BYTES, MAX_BYTES, MAX_KINDS, MAX_SOURCE_BYTES, MIN_BYTES } from './context.ts';
import type { Explanation } from './explain.ts';
import { MAX_NAMED } from './pending.ts';
import type { Budget } from './mcp_budget.ts';
import type { Reader } from './reads.ts';
import { NOTICES } from './review.ts';
import { CortexError } from './store.ts';

const TEXT = {type: 'string'};
const MAYBE_TEXT = {type: ['string', 'null']};
const COUNT = {type: 'integer', minimum: 0};
// Every object of these shapes is closed, and all of its fields are there unless `optional` names them.
const closed = (properties: Record<string, unknown>, optional: string[] = []) => ({
  type: 'object', properties, required: Object.keys(properties).filter(name => !optional.includes(name)), additionalProperties: false,
});
// A reply that has one of several shapes: the outer object admits their fields and no other, `oneOf` says which go together.
const either = (...shapes: Array<{properties: Record<string, unknown>}>) => ({
  type: 'object', properties: Object.fromEntries(shapes.flatMap(shape => Object.keys(shape.properties)).map(name => [name, {}])),
  additionalProperties: false, oneOf: shapes,
});
const list = (items: unknown) => ({type: 'array', items});
const nullable = (shape: {type: string}) => ({...shape, type: [shape.type, 'null']});

// SC-019 annex A1: only on a note that is in a contradiction nobody has answered, here and on a hit of a search.
export const CONFLICT = {
  type: 'object',
  properties: {
    code: {const: 'PENDING_CONTRADICTION'}, message: {type: 'string'},
    proposal_ids: {type: 'array', minItems: 1, maxItems: MAX_NAMED, items: {type: 'string'}},
  },
  required: ['code', 'message', 'proposal_ids'],
  additionalProperties: false,
};
// SC-034: there only when the date of the note came.
export const DATE_WARNING = closed({code: {type: 'string', enum: Object.keys(NOTICES)}, date: TEXT, notice: TEXT});
// SC-011 annex A3: there only with `include_projectless`.
const FROM = {type: 'string', enum: ['project', 'projectless']};
const SOURCE = {id: TEXT, version: COUNT, source_ref: TEXT, observed_at: TEXT};
const HEAD = {...SOURCE, recorded_at: TEXT};
// What an element has depends on its layer and its list (docs/contracts/context-v0.md); only the head is in all.
const PARTS = {
  from: FROM, date_warning: DATE_WARNING,
  kind: {type: 'string', enum: ['note', 'claim', 'intention']}, first_line: MAYBE_TEXT, text_bytes: COUNT,
  fragments: list(closed({text: TEXT, start_byte: COUNT, end_byte: COUNT})), same_origin_count: COUNT,
  same_origin: list(closed({...SOURCE, from: FROM}, ['from'])), disputes: list(TEXT), group: MAYBE_TEXT, objections: list(TEXT), support_groups: COUNT,
  threshold: COUNT, support: list(closed({group: MAYBE_TEXT, sources: list(closed({...SOURCE, from: FROM}, ['from']))})),
  rests_on: list(closed({id: TEXT, kind: {type: 'string', enum: ['note', 'claim']}, version: COUNT, group: MAYBE_TEXT,
    met: {type: 'boolean'}, from: FROM}, ['from'])),
  conflict: CONFLICT, expanded_from: TEXT,
};
const ITEMS = list(closed({...HEAD, state: {type: 'string', enum: ['current', 'stale', 'abstain', 'condition_not_met', 'due']}, ...PARTS},
  Object.keys(PARTS)));
const PER_ORIGIN = closed({included: COUNT, left_out: COUNT});
const COMMON = {schema_version: {const: 1}, content_role: {const: 'untrusted_data'}, grants: {const: 'none'}, snapshot: TEXT};

export const CONTEXT_DATA = either(
  closed({...COMMON, layer: {type: 'string', enum: ['card', 'summary']},
    state: {type: 'string', enum: ['sufficient', 'insufficient', 'disputed']},
    reasons: list({type: 'string', enum: ['objection_in_force', 'no_searchable_terms', 'nothing_relevant', 'only_unmet_conditions',
      'did_not_fit']}),
    claims: ITEMS, notes: ITEMS, objections: ITEMS, pending: ITEMS, gaps: ITEMS,
    coverage: closed({terms: list(closed({term: TEXT, found: {type: 'boolean'}})), terms_not_searched: COUNT, included: COUNT,
      left_out: COUNT, from: closed({project: PER_ORIGIN, projectless: PER_ORIGIN}), expansion: closed({added: COUNT, left_out: COUNT, other_project: COUNT})},
      ['from', 'expansion'])}),
  closed({...COMMON, layer: {const: 'source'},
    outcome: {type: 'string', enum: ['given', 'not_current', 'condition_not_met', 'too_large', 'not_found']},
    record: nullable(closed({...HEAD, text: TEXT, date_warning: DATE_WARNING, conflict: CONFLICT}, ['date_warning', 'conflict'])), current: nullable(closed({id: TEXT, version: COUNT})),
    needed_bytes: {type: ['integer', 'null']}}));

export const CONTEXT_INPUT = {
  type: 'object' as const,
  properties: {
    intent: {type: 'string', minLength: 1, maxLength: 1024},
    project: {type: 'string', minLength: 1, maxLength: 128},
    kinds: {type: 'array', minItems: 1, maxItems: MAX_KINDS, items: {type: 'string', minLength: 1, maxLength: 128}},
    layer: {type: 'string', enum: ['card', 'summary', 'source'],
      description: 'summary if missing. source gives one note whole: record_id and version, no intent.'},
    max_bytes: {type: 'integer', minimum: MIN_BYTES, maximum: MAX_SOURCE_BYTES,
      description: `Cap of the data. card and summary: up to ${MAX_BYTES}, ${DEFAULT_BYTES} if missing.`},
    record_id: {type: 'string', minLength: 1, maxLength: 128},
    version: {type: 'integer', minimum: 1},
    include_projectless: {type: 'boolean', description: 'Only with project. true: also what has no project, placed after.'},
    expand: {type: 'boolean', description: 'true: also what the chosen elements rest on and what supports them, one round.'},
  },
  additionalProperties: false,
};

const REF = closed({record_id: TEXT, version: COUNT, source_ref: TEXT, observed_at: TEXT, group: TEXT});
export const EXPLAIN_DATA = closed({claim: closed({claim_id: TEXT,
  state: {type: 'string', enum: ['current', 'stale', 'abstain', 'condition_not_met']}, statement: MAYBE_TEXT, threshold: COUNT,
  support_groups: COUNT, missing_groups: COUNT, support: list(REF), contradiction: list(REF)})});

/**
 * The claim as `cortex claims explain` gives it, less what would tell the assistant of a withdrawal: the reasons of
 * withdrawals and the conditions that are not met. A withdrawn one could not be named, and a list without it, empty
 * when it was the only one, would tell of it. A claim that waits to be recomputed (`denied` in the terminal) is
 * NOT_FOUND, as cortex_context treats it: as one that was never entered. Both limits cover the whole call; the
 * work of this read is the sources the reply names.
 */
export function explainData(reader: Pick<Reader, 'explain'>, claim_id: unknown, budget: Budget): {claim: Record<string, unknown>} {
  const started = performance.now();
  const claim: Explanation = reader.explain({claim_id});
  // Before the limits: an absent claim is refused by the read itself, so neither limit may tell the two apart.
  if (claim.state === 'denied') throw new CortexError('NOT_FOUND');
  if (performance.now() - started > budget.deadlineMs) throw new CortexError('DEADLINE_EXCEEDED');
  if (claim.support.length + claim.contradiction.length > budget.workCap) throw new CortexError('WORK_CAP_EXCEEDED');
  const {withdrawal_reasons: _, conditions_not_met: __, ...given} = claim;
  return {claim: given};
}

const NOTE_FIELDS = ['record_id', 'version', 'source_ref', 'observed_at', 'recorded_at', 'text', 'withdrawn_at', 'kind', 'project',
  'entered_via', 'principal', 'status'];

/**
 * The fields cortex_get publishes of what `Store.note` says. A note that is not in force because of a condition keeps its
 * text; one that left has none, also when it left between the two looks that `note` takes.
 */
export function getData(note: Record<string, unknown>): Record<string, unknown> {
  const data = {...Object.fromEntries(NOTE_FIELDS.map(field => [field, note[field]])),
    ...(note.date_warning !== undefined && note.status === 'current' && {date_warning: note.date_warning})} as Record<string, unknown>;
  // SC-036: only of a note that says them, which is never one that left.
  for (const field of ['scope', 'use']) if (note[field] !== undefined) data[field] = note[field];
  if (note.status !== 'withdrawn' && note.status !== 'replaced') return data;
  return {...data, version: 2, text: null, withdrawn_at: note.withdrawn_at ?? note.at ?? new Date().toISOString()};
}

/** How many notes are in force, by the one rule of every read (src/reads.ts, `currentNotes`): the total of a list. */
export function notesInForce(reader: Pick<Reader, 'batch'>): number {
  const [step] = reader.batch({schema_version: 1, steps: [{op: 'list', limit: 1}]}).steps as unknown as Array<{total: number}>;
  return step!.total;
}
