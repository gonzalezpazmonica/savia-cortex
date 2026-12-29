// SC-010 annexes A2 and A3, and SC-027 annex A1: what a request of `cortex read` may be, the cursor of its `list` step and the size of its
// reply. It reads nothing: the steps are answered in src/reads.ts, and those of `start`,
// `history` and `due` in src/start.ts.
// Contract: docs/contracts/read-v1.md.
import { CortexError } from './errors.ts';
import { bounded, type Dict, integer, type LabelFilter, labelsFrom, object, sha } from './schema.ts';

export const MAX_READ_STEPS = 32;
// Identifiers asked by all the `get` steps of a request.
export const MAX_READ_IDS = 500;
// Rows all the steps may give: the identifiers of `get` and the `limit` of every other step.
export const MAX_READ_ROWS = 2000;
export const MAX_PAGE_ROWS = 500;
export const MAX_HITS = 50;
export const MAX_OUTPUT_BYTES = 8 * 1024 * 1024;
// The notes of one `start` step, and the least it may be asked for: room for the fields of one note and some text.
export const MIN_START_BYTES = 2048;
export const MAX_START_BYTES = 4 * 1024 * 1024;
export const MAX_START_KINDS = 16;
// The section of `start` that says what waits for attention has bytes of its own.
export const MIN_ATTENTION_BYTES = 1024;
export const MAX_ATTENTION_BYTES = 64 * 1024;

type Limit = 'steps' | 'record_ids' | 'rows' | 'page_rows' | 'hits' | 'output_bytes' | 'start_bytes' | 'attention_bytes';

// What a failure adds to its code: the position of a step and, for a limit, its name and value. No caller data.
export class ReadError extends CortexError {
  readonly context: {step?: number; limit?: Limit; max?: number};
  constructor(code: string, context: ReadError['context']) {
    super(code);
    this.context = context;
  }
}

const over = (step: number, limit: Limit, max: number) => new ReadError('LIMIT_EXCEEDED', {step, limit, max});

export type ReadStep =
  {op: 'get'; record_ids: string[]} |
  {op: 'search' | 'find'; query: string; limit: number; text: boolean} & LabelFilter |
  {op: 'list'; limit: number; text: boolean; source_ref?: string; cursor?: string} & LabelFilter;

export type StartStep =
  {op: 'start'; project: string; kinds: string[]; max_bytes: number; all: boolean; cursor?: string; attention?: Attention} |
  {op: 'history'; record_id: string} | {op: 'due'; project: string};
export type Attention = {max_bytes: number; proposals?: string};

const KEYS = {
  get: ['op', 'record_ids'],
  search: ['op', 'query', 'limit', 'text', 'kind', 'project'],
  find: ['op', 'query', 'limit', 'text', 'kind', 'project'],
  list: ['op', 'limit', 'text', 'source_ref', 'kind', 'project', 'cursor'],
  start: ['op', 'project', 'kinds', 'max_bytes', 'all', 'cursor', 'attention'],
  history: ['op', 'record_id'],
  due: ['op', 'project'],
};

function parseAttention(value: unknown, index: number): Attention {
  const data = closed(value, ['max_bytes', 'proposals']);
  const max_bytes = integer(data.max_bytes, MIN_ATTENTION_BYTES, Number.MAX_SAFE_INTEGER);
  if (max_bytes > MAX_ATTENTION_BYTES) throw over(index, 'attention_bytes', MAX_ATTENTION_BYTES);
  return {max_bytes, ...(data.proposals !== undefined && {proposals: bounded(data.proposals, 4096)})};
}

// `start`, `history` and `due` have no rows of their own: the bytes bound them.
function parseStartStep(value: unknown, index: number, op: 'start' | 'history' | 'due'): StartStep {
  const data = closed(value, KEYS[op]);
  if (op === 'history') return {op, record_id: bounded(data.record_id, 128)};
  if (op === 'due') return {op, project: bounded(data.project, 128)};
  const {kinds, all = false, cursor} = data;
  if (!Array.isArray(kinds) || kinds.length === 0 || kinds.length > MAX_START_KINDS || new Set(kinds).size !== kinds.length ||
      typeof all !== 'boolean' || (cursor !== undefined && !all)) throw new CortexError('INVALID_INPUT');
  const max_bytes = integer(data.max_bytes, MIN_START_BYTES, Number.MAX_SAFE_INTEGER);
  if (max_bytes > MAX_START_BYTES) throw over(index, 'start_bytes', MAX_START_BYTES);
  return {op, project: bounded(data.project, 128), kinds: kinds.map(kind => bounded(kind, 128)), max_bytes, all,
    ...(cursor !== undefined && {cursor: bounded(cursor, 1024)}),
    ...(data.attention !== undefined && {attention: parseAttention(data.attention, index)})};
}

function closed(value: unknown, keys: string[]): Dict {
  const data = object(value);
  if (Object.keys(data).some(key => !keys.includes(key))) throw new CortexError('INVALID_INPUT');
  return data;
}

// An error met while a step is checked or answered says which step it was.
export function atStep<T>(step: number, apply: () => T): T {
  try {
    return apply();
  } catch (error) {
    // UNAVAILABLE is about the store, not about the step that happened to meet it.
    if (error instanceof ReadError || !(error instanceof CortexError) || error.code === 'UNAVAILABLE') throw error;
    throw new ReadError(error.code, {step});
  }
}

function parseStep(value: unknown, index: number): ReadStep {
  const op = object(value).op;
  if (op !== 'get' && op !== 'search' && op !== 'find' && op !== 'list') throw new CortexError('INVALID_INPUT');
  const data = closed(value, KEYS[op]);
  if (op === 'get') {
    const asked = data.record_ids;
    if (!Array.isArray(asked) || asked.length === 0) throw new CortexError('INVALID_INPUT');
    if (asked.length > MAX_READ_IDS) throw over(index, 'record_ids', MAX_READ_IDS);
    return {op, record_ids: asked.map(id => bounded(id, 128))};
  }
  const [name, max] = op === 'list' ? ['page_rows', MAX_PAGE_ROWS] as const : ['hits', MAX_HITS] as const;
  const limit = integer(data.limit, 1, Number.MAX_SAFE_INTEGER);
  if (limit > max) throw over(index, name, max);
  const text = data.text === undefined ? false : data.text;
  if (typeof text !== 'boolean') throw new CortexError('INVALID_INPUT');
  if (op !== 'list') return {op, query: bounded(data.query, 1024), limit, text, ...labelsFrom(data)};
  return {op, limit, text, ...labelsFrom(data),
    ...(data.source_ref !== undefined && {source_ref: bounded(data.source_ref, 1024)}),
    ...(data.cursor !== undefined && {cursor: bounded(data.cursor, 1024)})};
}

// Every shape and every limit but the bytes of the reply, before anything is read.
export function parseRead(input: unknown): ReadStep[] {
  return parse(input, false) as ReadStep[];
}

// The same for a request that may also have `start`, `history` and `due` steps (src/start.ts).
export function parseReadWithStart(input: unknown): Array<ReadStep | StartStep> {
  return parse(input, true);
}

function parse(input: unknown, more: boolean): Array<ReadStep | StartStep> {
  const data = closed(input, ['schema_version', 'steps']);
  const {steps} = data;
  if (data.schema_version !== 1 || !Array.isArray(steps) || steps.length === 0) throw new CortexError('INVALID_INPUT');
  if (steps.length > MAX_READ_STEPS) throw over(MAX_READ_STEPS, 'steps', MAX_READ_STEPS);
  let asked = 0;
  let rows = 0;
  return steps.map((value, index) => atStep(index, () => {
    const op = object(value).op;
    if (more && (op === 'start' || op === 'history' || op === 'due')) return parseStartStep(value, index, op);
    const step = parseStep(value, index);
    const count = step.op === 'get' ? step.record_ids.length : step.limit;
    if (step.op === 'get') asked += count;
    rows += count;
    if (asked > MAX_READ_IDS) throw over(index, 'record_ids', MAX_READ_IDS);
    if (rows > MAX_READ_ROWS) throw over(index, 'rows', MAX_READ_ROWS);
    return step;
  }));
}

// Counts the reply as it is built, so that one too large is refused and never cut. It counts a separator for
// every part, so it may say more than the reply takes, never less.
export function meter() {
  let bytes = 64;
  return <T>(step: number, part: T): T => {
    bytes += Buffer.byteLength(JSON.stringify(part), 'utf8') + 1;
    if (bytes > MAX_OUTPUT_BYTES) throw over(step, 'output_bytes', MAX_OUTPUT_BYTES);
    return part;
  };
}

// The last note a page gave: its position and id, the filter it was listed with and which restore of the
// database it was. Notes are never deleted from the table and a new one takes a later position, so what
// follows a position is what was not listed yet.
export type Anchor = {position: number; id: string};
type Listing = {namespace: string; source_ref?: string; mark: string} & LabelFilter;

const filterOf = ({namespace, source_ref, kind, project}: Listing) =>
  sha([namespace, source_ref ?? null, kind ?? null, project ?? null]).slice(0, 16);

export function writeCursor(listing: Listing, {position, id}: Anchor): string {
  return Buffer.from(JSON.stringify([1, position, id, filterOf(listing), listing.mark])).toString('base64url');
}

// INVALID_INPUT for what is not a cursor of this listing, STALE_CURSOR for one of another restore. Whether the
// note it names is still in that position is for the reader to check.
export function readCursor(listing: Listing, cursor: string): Anchor {
  let parts: unknown;
  try {
    parts = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
  } catch {
    throw new CortexError('INVALID_INPUT');
  }
  if (!Array.isArray(parts) || parts.length !== 5 || parts[0] !== 1 || parts[3] !== filterOf(listing)) {
    throw new CortexError('INVALID_INPUT');
  }
  if (parts[4] !== listing.mark) throw new CortexError('STALE_CURSOR');
  return {position: integer(parts[1], 1, Number.MAX_SAFE_INTEGER), id: bounded(parts[2], 128)};
}
