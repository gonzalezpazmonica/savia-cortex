import { createHash } from 'node:crypto';
import type { CallToolResult, Tool } from '@modelcontextprotocol/sdk/types.js';
import { isExpired, type Identity } from './identity.ts';
import {
  MAX_LABEL_BYTES, MAX_LISTED_PENDING, TOOL_VERSIONS, advice, checkArguments, envelope, envelopeSchema, invalidInput, type Pending,
  type Warning,
} from './mcp_schema.ts';
import { APPROVAL_SCHEMA, formApproval, type Approval, type FormClient } from './mcp_form.ts';
import { checkProposal, ProposalStore, refuseMainDatabase } from './proposal_store.ts';
import { correctedLabels, type Labels, NO_FIELDS } from './schema.ts';
import { bounded, CortexError, Store } from './store.ts';
import { SCOPE_SCHEMA, SCOPE_SHAPE } from './mcp_schema.ts';
import { inherited, present, saidFrom, same, USES, type Validity } from './validity.ts';

// G2 slices S6 and S7: the proposal tools of SC-008 over MCP (contract: docs/contracts/mcp-v0-proposals.md).
// Three create PENDING proposals and one reports the state of the caller's own. Nothing here accepts,
// rejects or edits: that is src/proposals_cli.ts alone. The one state a call can write is an outcome
// already fixed elsewhere (SC-008 A1: applied, restored or expired). The main database is only read.

// A 64 KiB text can take six bytes per byte once escaped in JSON; the read server's 256 KiB frame
// would cut it off before the size rule of SC-008 could answer.
export const PROPOSAL_MAX_BUFFER = 512 * 1024;
// The server answers nothing else while SQLite waits, and a disconnect must be served within 2000 ms.
// It bounds both waits of a proposal call: the proposal store and the revoke check on the main database.
const BUSY_MS = 500;

const DOMAIN = ['IDENTITY_EXPIRED', 'CONFLICT', 'LIMIT_EXCEEDED', 'NOT_FOUND', 'STALE_VERSION', 'UNAVAILABLE'] as const;
/** Every code the proposal tools emit: the first two as JSON-RPC errors, the rest as tool results. */
export const PROPOSAL_ERRORS: readonly string[] = ['INVALID_INPUT', 'UNKNOWN_TOOL', ...DOMAIN];

const OPERATIONS = {
  cortex_propose_observe: 'observe', cortex_propose_correct: 'correct', cortex_propose_revoke: 'revoke',
  cortex_propose_link: 'link',
  cortex_propose_review: 'review',
} as const;
type ToolName = keyof typeof OPERATIONS;
type Operation = typeof OPERATIONS[ToolName];
const STATUS_TOOL = 'cortex_proposal_status';
// The source of a proposal that names none. It is said, never guessed.
const UNDECLARED = 'not declared';
// How many times the same call can be proposed again after its proposals ended without leaving the note.
const MAX_ATTEMPTS = 100;
const MAX_SIMILAR = 10;

// SC-008 annex A4: the text is already in this note, so there is nothing to propose.
class AlreadySaved extends CortexError {
  readonly recordId: string;
  constructor(recordId: string) {
    super('ALREADY_SAVED');
    this.recordId = recordId;
  }
}

const text = (maxLength: number, description: string) =>
  ({type: 'string', minLength: 1, maxLength, description: `${description} Nonblank, no NUL, at most ${maxLength} UTF-8 bytes.`});
const PROVENANCE = {
  type: 'object',
  description: 'What the client claims about the origin. Stored and shown as claimed.',
  properties: {
    source_ref: text(1024, 'Claimed source. cortex_find counts notes with the same one together.'),
    observed_at: {type: 'string', description: 'RFC 3339 UTC, literal Z. Now if missing.'},
  },
  additionalProperties: false,
};
// The same fields without their words, for cortex_propose_review: the descriptions have a budget.
const BARE_PROVENANCE = {type: 'object', additionalProperties: false,
  properties: {source_ref: {type: 'string', minLength: 1, maxLength: 1024}, observed_at: {type: 'string'}}};
const KEY = text(256, 'Optional.');
// SC-006 annex A4: fields of the note, never labels inside its text.
const label = (what: string) => ({type: 'string', minLength: 1, maxLength: MAX_LABEL_BYTES, description: what});
// Only cortex_propose_observe describes them: the descriptions have a budget (tests/mcp_instructions.test.ts).
const day = (description?: string) => ({type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$', ...(description && {description})});
const DATES = {valid_until: day('YYYY-MM-DD'), review_on: day('YYYY-MM-DD')};
const SAID_DATES = {valid_until: day('YYYY-MM-DD it holds until.'), review_on: day('YYYY-MM-DD to check it. Not both.')};
const ONLY_TRUE = (what: string) => ({type: 'boolean', const: true, description: what});
const KIND = label('Optional, such as decision or rule. Not in the text.');
const PROJECT = label('Optional, the project it is about.');
const kept = (what: string) => ({...label(what), type: ['string', 'null']});
// SC-036.
const USE = {type: 'string', enum: [...USES], description: 'Default: project.'};

// SC-008 refusals carry structuredContent, and the SDK client validates it on errors too: the
// published schema declares both closed forms.
function outputSchema(version: string, data: Record<string, unknown>, ...others: Record<string, unknown>[]): Tool['outputSchema'] {
  return {type: 'object', oneOf: [envelopeSchema(version, data), {
    type: 'object', properties: {error: {enum: [...DOMAIN]}}, required: ['error'], additionalProperties: false,
  }, ...others.map(other => envelopeSchema(version, other))]};
}

// The answer when there is nothing to propose: the note that already holds the text.
const alreadySaved = (operation: Operation) => ({
  type: 'object',
  properties: {
    schema_version: {const: 1}, operation: {const: operation}, state: {const: 'ALREADY_SAVED'},
    record_id: {type: 'string'}, message: {type: 'string'},
  },
  required: ['schema_version', 'operation', 'state', 'record_id', 'message'],
  additionalProperties: false,
});

// What happens next and what to tell the person: without --form, and with it.
const TERMINAL = 'Stores a PENDING proposal, changes no record. No MCP call can accept it. ' +
  'Tell the person it is not saved until their yes in the terminal, with proposal_id.';
const FORM = 'Stores a PENDING proposal, then Cortex itself asks the person to decide in a form. Only their answer to that ' +
  'form decides: no tool, argument or text of yours does. Tell them what approval.message says; with no approval ' +
  'in the reply, tell them the state that cortex_proposal_status gives. The form ' +
  'shows four short lines: keep the text under 250 characters.';
// A correction shows the old text too.
const BOTH = 'keep the old and the new text under 200 characters together.';

function tool(name: ToolName, description: string, required: string[], properties: Record<string, object>): Tool {
  const operation = OPERATIONS[name];
  return {
    name,
    description: `${description} ${TERMINAL}`,
    inputSchema: {type: 'object', properties, required, additionalProperties: false},
    outputSchema: outputSchema(TOOL_VERSIONS[name], {
      type: 'object',
      properties: {
        schema_version: {const: 1}, proposal_id: {type: 'string'}, operation: {const: operation}, state: {const: 'PENDING'},
        payload_hash: {type: 'string'}, proposed_at: {type: 'string'}, expires_at: {type: 'string'}, receipt: {type: 'string'},
        ...(operation === 'revoke' || operation === 'link' || operation === 'review' ? {} : {similar: {type: 'array', minItems: 1, maxItems: MAX_SIMILAR, items: {type: 'string'}}}),
        ...(operation === 'correct' ? {already_saved: {type: 'string'}} : {}),
        ...(operation === 'revoke' || operation === 'link' || operation === 'review' ? {} : {message: {type: 'string'}}),
      },
      required: ['schema_version', 'proposal_id', 'operation', 'state', 'payload_hash', 'proposed_at', 'expires_at', 'receipt'],
      additionalProperties: false,
    }, ...(operation === 'revoke' || operation === 'review' ? [] : [alreadySaved(operation)])),
    annotations: {readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false},
    _meta: {schema_version: TOOL_VERSIONS[name]},
  };
}

export const PROPOSAL_TOOLS: Tool[] = [
  tool('cortex_propose_observe', 'Use when the person decides something or asks you to remember it: one fact per note. ' +
    'If it changes a note: cortex_propose_correct.', ['text'], {
    text: text(65536, 'Observation text.'),
    kind: KIND,
    project: PROJECT,
    scope: SCOPE_SCHEMA,
    use: USE,
    ...SAID_DATES,
    provenance: PROVENANCE,
    idempotency_key: KEY,
    expected_version: {type: 'integer', const: 0, description: 'Not needed.'},
  }),
  tool('cortex_propose_correct', 'Use when a fact in a note changed (read the note first). A yes replaces the text; the ' +
    'old one is kept as history and no longer found. To leave no trace: cortex_propose_revoke.',
  ['record_id', 'expected_version', 'text', 'reason'], {
    record_id: text(128, 'Record.'),
    expected_version: {type: 'integer', minimum: 1, maximum: Number.MAX_SAFE_INTEGER},
    text: text(65536, 'The whole new text.'),
    kind: kept('Kept if missing; null removes it.'),
    project: kept('As kind.'),
    scope: {...SCOPE_SHAPE, type: ['object', 'null']},
    use: {type: ['string', 'null'], enum: [...USES, null]},
    reason: text(1024, 'Why it changes.'),
    ...DATES,
    provenance: PROVENANCE,
    idempotency_key: KEY,
  }),
  tool('cortex_propose_revoke', 'Use when the person asks to forget or withdraw a record. ' +
    'A yes ERASES its text and cannot be undone, earlier versions too. If it changed: cortex_propose_correct.', ['record_id', 'expected_version', 'reason'], {
    record_id: text(128, 'Record to revoke.'),
    expected_version: {type: 'integer', minimum: 1, maximum: Number.MAX_SAFE_INTEGER},
    reason: text(1024, 'Why it should be revoked.'),
    provenance: PROVENANCE,
    idempotency_key: KEY,
  }),
  tool('cortex_propose_link', 'Use when a note only holds while another one does, such as a rule taken from a specification. ' +
    'A yes stops giving the first one as current once the second is corrected or withdrawn.',
  ['record_id', 'expected_version', 'condition_id', 'condition_version'], {
    record_id: text(128, 'The note that depends.'),
    expected_version: {type: 'integer', minimum: 1, maximum: Number.MAX_SAFE_INTEGER},
    condition_id: text(128, 'The note it rests on.'),
    condition_version: {type: 'integer', minimum: 1, maximum: Number.MAX_SAFE_INTEGER},
    provenance: PROVENANCE,
    idempotency_key: KEY,
  }),
  tool('cortex_propose_review', 'Date a note or answer its date: a date, set_aside or no_date.', ['record_id', 'expected_version'], {
    record_id: {type: 'string', minLength: 1, maxLength: 128},
    expected_version: {type: 'integer', minimum: 1, maximum: Number.MAX_SAFE_INTEGER},
    ...DATES,
    still_valid: ONLY_TRUE('Checked.'),
    set_aside: ONLY_TRUE('Stop using it; recoverable.'),
    no_date: ONLY_TRUE('No date.'),
    provenance: BARE_PROVENANCE,
    idempotency_key: KEY,
  }),
];

const PROPOSAL_STATUS: Tool = {
  name: STATUS_TOOL,
  description: 'The state of a proposal of this identity and namespace. Only ACCEPTED means that it was applied.',
  inputSchema: {type: 'object', properties: {proposal_id: text(128, 'Proposal to look up.')},
    required: ['proposal_id'], additionalProperties: false},
  outputSchema: outputSchema(TOOL_VERSIONS.cortex_proposal_status, {
    type: 'object',
    properties: {
      proposal_id: {type: 'string'}, state: {enum: ['PENDING', 'ACCEPTED', 'REJECTED', 'EXPIRED', 'FAILED']},
      record_id: {type: 'string'}, version: {type: 'integer'}, error: {type: 'string'},
    },
    required: ['proposal_id', 'state'],
    additionalProperties: false,
  }),
  // Not read-only: it may record an outcome already fixed (SC-008 A1).
  annotations: {readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false},
  _meta: {schema_version: TOOL_VERSIONS.cortex_proposal_status},
};
PROPOSAL_TOOLS.push(PROPOSAL_STATUS);

// With --form the propose tools say that the person is asked, and their receipt may carry what came of it.
function withForm(entry: Tool): Tool {
  if (!(entry.name in OPERATIONS) || entry.name === 'cortex_propose_link') return entry;
  const schema = structuredClone(entry.outputSchema) as unknown as {oneOf: [{properties: {data: {properties: Record<string, object>}}}]};
  schema.oneOf[0].properties.data.properties.approval = APPROVAL_SCHEMA;
  return {
    ...entry,
    description: entry.description!.replace(TERMINAL, entry.name === 'cortex_propose_correct' ?
      FORM.replace(/keep the text .*$/, BOTH) : FORM),
    outputSchema: schema as unknown as Tool['outputSchema'],
  };
}

type Call = Record<string, unknown>;
type ClientInfo = {name?: unknown; version?: unknown} | undefined;
export type ProposalDependencies = {
  identity: Identity;
  records: Pick<Store, 'execute' | 'note' | 'sameText' | 'reader'>;
  proposals: Pick<ProposalStore, 'create' | 'status' | 'list' | 'keyed'>;
  clientInfo: () => ClientInfo;
  diagnostic: (code: string) => void;
  approve?: (id: string, request: {signal?: AbortSignal}) => Promise<Approval>;
  warnings?: () => Warning[];
  // Runs a creation with the clock of the store stopped, so that a time the server fills in is the one the
  // proposal is dated with: a repeat of the call can then say it again.
  stamp?: <T>(run: (time: string) => T) => T;
};

function refusal(code: string, error?: unknown): CallToolResult {
  return {isError: true, structuredContent: {error: code}, content: [{type: 'text', text: code}, advice(code, error)]};
}

// The declared client name and version are untrusted and optional: one the store cannot hold is left out.
function declared(value: unknown): string | undefined {
  try { return bounded(value, 256); } catch { return undefined; }
}

// SC-036: whether a correction leaves where the note holds and what it is for as they are.
function keptAsItIs(record: Validity, input: Record<string, unknown>): boolean {
  const before = present(record);
  return same(inherited([before], saidFrom(input, true)), before);
}

export function proposalHandler(deps: ProposalDependencies): (call: Call, signal?: AbortSignal) => CallToolResult | Promise<CallToolResult> {
  const {identity, records, proposals} = deps;
  const {scope} = identity;
  const stamp = deps.stamp ?? (<T>(run: (time: string) => T) => run(new Date().toISOString()));
  const answer = (tool: ToolName | typeof STATUS_TOOL, data: Record<string, unknown>): CallToolResult => {
    const version = TOOL_VERSIONS[tool];
    const structuredContent = envelope(data, version, version === '1' ? [] : deps.warnings?.());
    return {structuredContent, content: [{type: 'text', text: JSON.stringify(structuredContent)}]};
  };
  const failure = (error: unknown): CallToolResult => {
    const code = error instanceof CortexError && (DOMAIN as readonly string[]).includes(error.code) ? error.code : 'UNAVAILABLE';
    if (code === 'UNAVAILABLE') deps.diagnostic(code);
    return refusal(code, error);
  };
  const status = (call: Call): CallToolResult => {
    if (call.task !== undefined) throw invalidInput('task', 'is not supported');
    const id = checkArguments(STATUS_TOOL, call.arguments).proposal_id as string;
    if (isExpired(identity)) return refusal('IDENTITY_EXPIRED');
    try {
      return answer(STATUS_TOOL, proposals.status(id, scope) as unknown as Record<string, unknown>);
    } catch (error) {
      return failure(error);
    }
  };

  // Whether a proposal made by an earlier, equal call still stands for it: it waits, or what it asked is done.
  const stands = (operation: Operation, id: string): boolean => {
    const {state, record_id} = proposals.status(id, scope);
    // A link may be taken away later: only one that waits stands, and `admit` says when it is there.
    if (operation === 'link') return state === 'PENDING';
    if (state !== 'ACCEPTED' || operation === 'revoke') return state === 'PENDING' || state === 'ACCEPTED';
    // A note saved and withdrawn or gone since is proposed anew, and so answers like any text never saved.
    try {
      return (records.execute(scope, 'get', {record_id}) as {text: string | null}).text !== null;
    } catch (error) {
      if (error instanceof CortexError && error.code === 'NOT_FOUND') return false;
      throw error;
    }
  };

  // The notes a reader is served that already hold the text of this call, or almost. A text withdrawn before is
  // not among them, and nothing here says so (SC-014 rule 5).
  const notesLike = (operation: Operation, input: Record<string, unknown>) => {
    if (operation === 'revoke' || operation === 'link' || operation === 'review') return undefined;
    const replaced = operation === 'correct' ? input.record_id as string : undefined;
    let before: Labels = NO_FIELDS;
    // A note that is not there is refused later, in the order of SC-008.
    if (replaced !== undefined) {
      try { before = records.note(scope, replaced); } catch (error) {
        if (!(error instanceof CortexError && error.code === 'NOT_FOUND')) throw error;
      }
    }
    let held: Validity = {};
    try { held = inherited([present(before as Validity)], saidFrom(input, true)); } catch (error) {
      if (!(error instanceof CortexError)) throw error;
    }
    return records.sameText(scope.namespace, input.text as string, replaced, correctedLabels(input, before), held);
  };

  // Creates the proposal of one call, filling in what the caller did not say.
  const create = (operation: Operation, input: Record<string, unknown>, holder: string | undefined) => {
    const origin = (input.provenance ?? {}) as {source_ref?: string; observed_at?: string};
    const source_ref = origin.source_ref ?? UNDECLARED;
    // Only what was given, so that a call without kind and project is the one it always was.
    const labels = Object.fromEntries(['kind', 'project', 'scope', 'use', 'valid_until', 'review_on'].filter(key => input[key] !== undefined)
      .map(key => [key, input[key]]));
    const change = operation === 'review' ? Object.fromEntries(['record_id', 'expected_version', 'valid_until', 'review_on', 'still_valid',
      'set_aside', 'no_date'].filter(key => input[key] !== undefined).map(key => [key, input[key]])) :
      operation === 'observe' ? {text: input.text, expected_version: 0, ...labels} :
      operation === 'link' ? {record_id: input.record_id, expected_version: input.expected_version,
        condition_id: input.condition_id, condition_version: input.condition_version} :
      {record_id: input.record_id, expected_version: input.expected_version,
        ...(operation === 'correct' ? {text: input.text, ...labels} : {}), reason: input.reason};
    // 5: advisory, read-only, in the launch namespace. Acceptance rechecks it.
    const admit = () => {
      if (operation === 'observe') {
        if (holder !== undefined) throw new AlreadySaved(holder);
        return;
      }
      const record = records.note(scope, input.record_id as string);
      if (record.version !== input.expected_version) throw new CortexError('STALE_VERSION');
      if (operation === 'link') {
        const condition = records.note(scope, input.condition_id as string);
        if (condition.version !== input.condition_version) throw new CortexError('STALE_VERSION');
        const {conditions} = records.reader(scope).depends({id: input.record_id});
        if (conditions.some(link => link.condition_id === input.condition_id && link.version === input.condition_version)) {
          throw new AlreadySaved(input.record_id as string);
        }
        // A circle, a note set aside or no room: a yes would not link, so the person is not asked.
        const refused = records.linkRefusal(scope.namespace, input);
        // Set aside: it has its version and is not in use, which these tools say as a note that changed.
        if (refused) throw refused.code === 'ALREADY_REVOKED' ? new CortexError('STALE_VERSION') : refused;
        return;
      }
      if (operation === 'review') {
        if (record.status !== 'current') throw new CortexError('NOT_FOUND');
        return;
      }
      const after = correctedLabels(input, record);
      if (operation === 'correct' && record.text?.normalize('NFC') === (input.text as string).normalize('NFC') &&
          after.kind === record.kind && after.project === record.project && keptAsItIs(record as Validity, input)) {
        throw new AlreadySaved(input.record_id as string);
      }
    };
    const client = deps.clientInfo();
    const meta = {clientName: declared(client?.name), clientVersion: declared(client?.version)};
    const request = (key: string, observed_at: string) =>
      ({...change, provenance: {source_ref, observed_at}, idempotency_key: key});

    // 3, 4 and 6 (idempotency, limits, insert) happen inside create, in one transaction.
    // `madeAt` is the time of the proposal already stored under the key, if any.
    const under = (key: string, madeAt?: string) => stamp(now => {
      try {
        return proposals.create(scope, operation, request(key, origin.observed_at ?? madeAt ?? now), meta, admit);
      } catch (error) {
        if (origin.observed_at !== undefined || !(error instanceof CortexError) || error.code !== 'CONFLICT') throw error;
        // The key may be of this same call, made when the server filled another time: that of its creation.
        for (const made of proposals.list({}, scope)) {
          const same = request(key, made.proposed_at);
          const hash = createHash('sha256').update(JSON.stringify(checkProposal(operation, same).payload)).digest('hex');
          if (made.operation !== operation || made.payload_hash !== hash) continue;
          try { return proposals.create(scope, operation, same, meta, admit); } catch (again) {
            if (!(again instanceof CortexError) || again.code !== 'CONFLICT') throw again;
          }
        }
        throw error;
      }
    });

    if (input.idempotency_key !== undefined) return under(input.idempotency_key as string);
    // Without a key nobody asks for an earlier receipt back: a text kept since then is said to be kept.
    if (operation === 'observe' && holder !== undefined) throw new AlreadySaved(holder);
    // The key comes from what was sent, so that repeating the call does not propose twice.
    const content = createHash('sha256')
      .update(JSON.stringify([operation, change, source_ref, origin.observed_at ?? null])).digest('hex');
    // The earlier attempts are read at once. One that ended without a yes is passed over without touching the store
    // again; one that was accepted is looked at again, because its note may have been withdrawn since.
    const prefix = `auto:${content}:`;
    const made = proposals.keyed(scope, operation, prefix);
    for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
      const key = `${prefix}${attempt}`;
      const known = made.get(key);
      if (known) {
        if (known.state === 'PENDING' || known.state === 'ACCEPTED') {
          if (stands(operation, known.proposal_id)) return under(key, known.proposed_at);
        }
        continue;
      }
      // New, unless another process made it meanwhile.
      const receipt = under(key);
      if (stands(operation, receipt.proposal_id)) return receipt;
    }
    throw new CortexError('LIMIT_EXCEEDED', 'ATTEMPTS');
  };

  return (call, signal) => {
    if (call.name === STATUS_TOOL) return status(call);
    const name = call.name as ToolName;
    const operation = OPERATIONS[name];
    // SC-008 order of checks. 1: shape and size, before any storage access.
    if (call.task !== undefined) throw invalidInput('task', 'is not supported');
    const input = checkArguments(name, call.arguments);
    // 2: identity, before any read or write; a replay is refused too.
    if (isExpired(identity)) return refusal('IDENTITY_EXPIRED');
    try {
      const notes = notesLike(operation, input);
      const holder = notes?.identical[0];
      const created = create(operation, input, holder);
      // Read now, as the warnings are: a replay repeats the receipt, not this.
      const receipt = {...created,
        ...(notes && !holder && notes.similar.length > 0 ? {similar: notes.similar.slice(0, MAX_SIMILAR),
          message: 'Ya hay algún recuerdo casi igual: solo cambian espacios, mayúsculas, acentos, tipo o proyecto. Díselo a la persona, que elige.'} : {}),
        // The note to correct is not the one that holds the new text: the correction still replaces it.
        ...(operation === 'correct' && holder ? {already_saved: holder, message: 'El texto nuevo ya está guardado en el recuerdo ' +
          `${holder}. Si la persona dice que sí, no se crea otro y el corregido pasa a la historia.`} : {})};
      if (!deps.approve) return answer(name, receipt);
      // The proposal is stored whatever happens while asking: the receipt is answered either way.
      return deps.approve(receipt.proposal_id, {signal}).then(approval => answer(name, {...receipt, approval}), () => {
        deps.diagnostic('FORM_UNAVAILABLE');
        return answer(name, receipt);
      });
    } catch (error) {
      // A circle is refused as arguments that cannot be; said out here, past the store that would hide it.
      if (error instanceof CortexError && error.detail?.startsWith('CIRCLE')) {
        throw invalidInput('condition_id', 'already rests on record_id: the link would be a circle');
      }
      if (!(error instanceof AlreadySaved)) return failure(error);
      const dated = input.valid_until !== undefined || input.review_on !== undefined ?
        ' La fecha tampoco: propónla con cortex_propose_review.' : '';
      return answer(name, {schema_version: 1, operation, state: 'ALREADY_SAVED', record_id: error.recordId,
        message: operation === 'link' ? 'Ese enlace ya está puesto: no se ha propuesto nada.' :
          `Ese texto ya está guardado en el recuerdo ${error.recordId}: no se ha propuesto nada.${dated}`});
    }
  };
}

/**
 * Opens the proposal store named at launch; it refuses the main database, files open to others and a store
 * of another database. Undefined on a database without a restore mark: this process cannot create one, so
 * no proposal tool is offered and no store is created (SC-008 A1, G6).
 */
export function openProposals(options: Omit<ProposalDependencies, 'proposals' | 'records' | 'approve' | 'stamp'> &
  {path: string; mainPath: string; form?: {scopePath: string; client: FormClient}}) {
  // The read tools keep their longer wait on their own connection.
  const records = new Store(options.mainPath, true, undefined, BUSY_MS);
  let proposals: ProposalStore;
  try {
    refuseMainDatabase(options.path, options.mainPath);
    if (records.restoreMark() === undefined) {
      records.close();
      options.diagnostic('PROPOSALS_UNAVAILABLE_NO_RESTORE_MARK');
      return undefined;
    }
    proposals = new ProposalStore(options.path, {mainPath: options.mainPath, busyMs: BUSY_MS});
  } catch (error) {
    records.close();
    throw error;
  }
  const approve = options.form && formApproval({...options.form, databasePath: options.mainPath,
    proposalsPath: options.path, diagnostic: options.diagnostic,
    status: id => proposals.status(id, options.identity.scope)});
  const handle = proposalHandler({...options, records, proposals, approve, stamp: run => proposals.stamped(run)});
  // The proposals of this identity that wait for the person, without their text. Null if they cannot be listed.
  const pending = (): Pending | null => {
    try {
      const all = proposals.list({state: 'PENDING'}, options.identity.scope);
      // SC-032: those of a thing with a name are counted and not listed, so that the published shape of the status stays.
      return {count: all.length, proposals: all.filter(item => item.operation !== 'entity').slice(0, MAX_LISTED_PENDING)
        .map(({proposal_id, operation, expires_at}) => ({proposal_id, operation, expires_at}))};
    } catch {
      options.diagnostic('UNAVAILABLE');
      return null;
    }
  };
  return {
    tools: options.form ? PROPOSAL_TOOLS.map(withForm) : PROPOSAL_TOOLS,
    serves: (name: unknown) => PROPOSAL_TOOLS.some(entry => entry.name === name),
    handle,
    pending,
    close: () => { records.close(); proposals.close(); },
  };
}
