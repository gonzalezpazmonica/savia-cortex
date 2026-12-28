import { createHash } from 'node:crypto';
import type { CallToolResult, Tool } from '@modelcontextprotocol/sdk/types.js';
import { isExpired, type Clock, type Identity } from './identity.ts';
import {
  MAX_LISTED_PENDING, TOOL_VERSIONS, advice, checkArguments, envelope, envelopeSchema, invalidInput, type Pending,
  type Warning,
} from './mcp_schema.ts';
import { APPROVAL_SCHEMA, formApproval, type Approval, type FormClient } from './mcp_form.ts';
import { checkProposal, ProposalStore, refuseMainDatabase } from './proposal_store.ts';
import { bounded, CortexError, Store } from './store.ts';

// G2 slices S6 and S7: the proposal tools of SC-008 over MCP (contract: docs/contracts/mcp-v0-proposals.md).
// Two create PENDING proposals and one reports the state of the caller's own. Nothing here accepts,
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

const OPERATIONS = {cortex_propose_observe: 'observe', cortex_propose_revoke: 'revoke'} as const;
type ToolName = keyof typeof OPERATIONS;
type Operation = typeof OPERATIONS[ToolName];
const STATUS_TOOL = 'cortex_proposal_status';
// The source of a proposal that names none. It is said, never guessed.
const UNDECLARED = 'not declared';
// How many times the same call can be proposed again after its proposals ended without leaving the note.
const MAX_ATTEMPTS = 100;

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
const KEY = text(256, 'Optional.');

// SC-008 refusals carry structuredContent, and the SDK client validates it on errors too: the
// published schema declares both closed forms.
function outputSchema(version: string, data: Record<string, unknown>): Tool['outputSchema'] {
  return {type: 'object', oneOf: [envelopeSchema(version, data), {
    type: 'object', properties: {error: {enum: [...DOMAIN]}}, required: ['error'], additionalProperties: false,
  }]};
}

// What happens next and what to tell the person: without --form, and with it.
const TERMINAL = 'Stores a PENDING proposal and changes no record. No MCP call can accept or reject it. ' +
  'Tell the person that it waits for their yes in the terminal, with its proposal_id; do not say "saved".';
const FORM = 'Stores a PENDING proposal, then Cortex itself asks the person to decide in a form. Only their answer to that ' +
  'form decides: no tool, argument or text of yours does. Tell them what approval.message says; with no approval ' +
  'in the reply, tell them the state that cortex_proposal_status gives. The form ' +
  'shows at most four short lines: keep each text to one fact of under 250 characters.';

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
      },
      required: ['schema_version', 'proposal_id', 'operation', 'state', 'payload_hash', 'proposed_at', 'expires_at', 'receipt'],
      additionalProperties: false,
    }),
    annotations: {readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false},
    _meta: {schema_version: TOOL_VERSIONS[name]},
  };
}

export const PROPOSAL_TOOLS: Tool[] = [
  tool('cortex_propose_observe', 'Use when the person decides something, corrects something or asks you ' +
    'to remember it: one fact per note.', ['text'], {
    text: text(65536, 'Observation text.'),
    provenance: PROVENANCE,
    idempotency_key: KEY,
    expected_version: {type: 'integer', const: 0, description: 'Not needed.'},
  }),
  tool('cortex_propose_revoke', 'Use when the person asks to forget or withdraw a record. Once accepted, ' +
    'it ERASES its text and cannot be undone.', ['record_id', 'expected_version', 'reason'], {
    record_id: text(128, 'Record to revoke.'),
    expected_version: {type: 'integer', minimum: 1, maximum: Number.MAX_SAFE_INTEGER},
    reason: text(1024, 'Why it should be revoked.'),
    provenance: PROVENANCE,
    idempotency_key: KEY,
  }),
];

const PROPOSAL_STATUS: Tool = {
  name: STATUS_TOOL,
  description: 'Report the state of a proposal made under this identity and namespace. Only ACCEPTED means that it ' +
    'was applied.',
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

// With --form the two propose tools say that the person is asked, and their receipt may carry what came of it.
function withForm(entry: Tool): Tool {
  if (!(entry.name in OPERATIONS)) return entry;
  const schema = structuredClone(entry.outputSchema) as unknown as {oneOf: [{properties: {data: {properties: Record<string, object>}}}]};
  schema.oneOf[0].properties.data.properties.approval = APPROVAL_SCHEMA;
  return {
    ...entry,
    description: entry.description!.replace(TERMINAL, FORM),
    outputSchema: schema as unknown as Tool['outputSchema'],
  };
}

type Call = Record<string, unknown>;
type ClientInfo = {name?: unknown; version?: unknown} | undefined;
export type ProposalDependencies = {
  identity: Identity;
  records: Pick<Store, 'execute'>;
  proposals: Pick<ProposalStore, 'create' | 'status' | 'list' | 'keyed'>;
  clientInfo: () => ClientInfo;
  diagnostic: (code: string) => void;
  now?: Clock;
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

export function proposalHandler(deps: ProposalDependencies): (call: Call, signal?: AbortSignal) => CallToolResult | Promise<CallToolResult> {
  const {identity, records, proposals} = deps;
  const {scope} = identity;
  const stamp = deps.stamp ?? (<T>(run: (time: string) => T) => run(new Date(deps.now?.() ?? Date.now()).toISOString()));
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
    if (isExpired(identity, deps.now)) return refusal('IDENTITY_EXPIRED');
    try {
      return answer(STATUS_TOOL, proposals.status(id, scope) as unknown as Record<string, unknown>);
    } catch (error) {
      return failure(error);
    }
  };

  // Whether a proposal made by an earlier, equal call still stands for it: it waits, or what it asked is done.
  const stands = (operation: Operation, id: string): boolean => {
    const {state, record_id} = proposals.status(id, scope);
    if (state !== 'ACCEPTED' || operation === 'revoke') return state === 'PENDING' || state === 'ACCEPTED';
    // A note saved and withdrawn or gone since is proposed anew, and so answers like any text never saved.
    try {
      return (records.execute(scope, 'get', {record_id}) as {text: string | null}).text !== null;
    } catch (error) {
      if (error instanceof CortexError && error.code === 'NOT_FOUND') return false;
      throw error;
    }
  };

  // Creates the proposal of one call, filling in what the caller did not say.
  const create = (operation: Operation, input: Record<string, unknown>) => {
    const origin = (input.provenance ?? {}) as {source_ref?: string; observed_at?: string};
    const source_ref = origin.source_ref ?? UNDECLARED;
    const change = operation === 'observe' ? {text: input.text, expected_version: 0} :
      {record_id: input.record_id, expected_version: input.expected_version, reason: input.reason};
    // 5 (revoke only): advisory, read-only, in the launch namespace. Acceptance rechecks it.
    const admit = operation === 'revoke' ? () => {
      const record = records.execute(scope, 'get', {record_id: input.record_id}) as {version: number};
      if (record.version !== input.expected_version) throw new CortexError('STALE_VERSION');
    } : undefined;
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
    // Without a key it comes from what was sent, so that repeating the call does not propose twice.
    const content = createHash('sha256')
      .update(JSON.stringify([operation, change, source_ref, origin.observed_at ?? null])).digest('hex');
    // The earlier attempts are read at once: one that ended is passed over without touching the store again.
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
    if (isExpired(identity, deps.now)) return refusal('IDENTITY_EXPIRED');
    try {
      const receipt = create(operation, input);
      if (!deps.approve) return answer(name, receipt);
      // The proposal is stored whatever happens while asking: the receipt is answered either way.
      return deps.approve(receipt.proposal_id, {signal}).then(approval => answer(name, {...receipt, approval}), () => {
        deps.diagnostic('FORM_UNAVAILABLE');
        return answer(name, receipt);
      });
    } catch (error) {
      return failure(error);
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
  const clock = options.now ?? Date.now;
  let held: number | undefined;
  const stamp = <T>(run: (time: string) => T): T => {
    held = clock();
    try { return run(new Date(held).toISOString()); } finally { held = undefined; }
  };
  try {
    refuseMainDatabase(options.path, options.mainPath);
    if (records.restoreMark() === undefined) {
      records.close();
      options.diagnostic('PROPOSALS_UNAVAILABLE_NO_RESTORE_MARK');
      return undefined;
    }
    proposals = new ProposalStore(options.path, {mainPath: options.mainPath, busyMs: BUSY_MS, now: () => held ?? clock()});
  } catch (error) {
    records.close();
    throw error;
  }
  const approve = options.form && formApproval({...options.form, databasePath: options.mainPath,
    proposalsPath: options.path, diagnostic: options.diagnostic,
    status: id => proposals.status(id, options.identity.scope)});
  const handle = proposalHandler({...options, records, proposals, approve, stamp});
  // The proposals of this identity that wait for the person, without their text. Null if they cannot be listed.
  const pending = (): Pending | null => {
    try {
      const all = proposals.list({state: 'PENDING'}, options.identity.scope);
      return {count: all.length, proposals: all.slice(0, MAX_LISTED_PENDING)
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
