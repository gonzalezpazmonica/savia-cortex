import { ErrorCode, McpError, type CallToolResult, type Tool } from '@modelcontextprotocol/sdk/types.js';
import { isExpired, type Clock, type Identity } from './identity.ts';
import { envelope, envelopeSchema, SCHEMA_VERSION } from './mcp_schema.ts';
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
const STATUS_TOOL = 'cortex_proposal_status';

const text = (maxLength: number, description: string) =>
  ({type: 'string', minLength: 1, maxLength, description: `${description} Nonblank, no NUL, at most ${maxLength} UTF-8 bytes.`});
const PROVENANCE = {
  type: 'object',
  description: 'What the client claims about the origin. Stored and shown as claimed.',
  properties: {
    source_ref: text(1024, 'Claimed source. cortex_find counts notes with the same one together.'),
    observed_at: {type: 'string', description: 'RFC 3339 UTC timestamp with a literal Z.'},
  },
  required: ['source_ref', 'observed_at'],
  additionalProperties: false,
};
const KEY = text(256, 'Repeating a call with the same key and content returns the original receipt.');

// SC-008 refusals carry structuredContent, and the SDK client validates it on errors too: the
// published schema declares both closed forms.
function outputSchema(data: Record<string, unknown>): Tool['outputSchema'] {
  return {type: 'object', oneOf: [envelopeSchema(data), {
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

function tool(name: ToolName, description: string, properties: Record<string, object>): Tool {
  const operation = OPERATIONS[name];
  return {
    name,
    description: `${description} ${TERMINAL}`,
    inputSchema: {type: 'object', properties, required: Object.keys(properties), additionalProperties: false},
    outputSchema: outputSchema({
      type: 'object',
      properties: {
        schema_version: {const: 1}, proposal_id: {type: 'string'}, operation: {const: operation}, state: {const: 'PENDING'},
        payload_hash: {type: 'string'}, proposed_at: {type: 'string'}, expires_at: {type: 'string'}, receipt: {type: 'string'},
      },
      required: ['schema_version', 'proposal_id', 'operation', 'state', 'payload_hash', 'proposed_at', 'expires_at', 'receipt'],
      additionalProperties: false,
    }),
    annotations: {readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false},
    _meta: {schema_version: SCHEMA_VERSION},
  };
}

export const PROPOSAL_TOOLS: Tool[] = [
  tool('cortex_propose_observe', 'Use when the person decides something, corrects something or asks you ' +
    'to remember it: one fact per note.', {
    text: text(65536, 'Observation text.'),
    provenance: PROVENANCE,
    idempotency_key: KEY,
    expected_version: {type: 'integer', const: 0, description: 'Must be 0: the record does not exist yet.'},
  }),
  tool('cortex_propose_revoke', 'Use when the person asks to forget or withdraw a record. Once accepted, ' +
    'it ERASES its text and cannot be undone.', {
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
  outputSchema: outputSchema({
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
  _meta: {schema_version: SCHEMA_VERSION},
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
  proposals: Pick<ProposalStore, 'create' | 'status'>;
  clientInfo: () => ClientInfo;
  diagnostic: (code: string) => void;
  now?: Clock;
  approve?: (id: string, request: {signal?: AbortSignal}) => Promise<Approval>;
};

function refusal(code: string): CallToolResult {
  return {isError: true, structuredContent: {error: code}, content: [{type: 'text', text: code}]};
}

function invalidInput(): McpError {
  return new McpError(ErrorCode.InvalidParams, 'Invalid Cortex tool arguments', {code: 'INVALID_INPUT'});
}

// The declared client name and version are untrusted and optional: one the store cannot hold is left out.
function declared(value: unknown): string | undefined {
  try { return bounded(value, 256); } catch { return undefined; }
}

export function proposalHandler(deps: ProposalDependencies): (call: Call, signal?: AbortSignal) => CallToolResult | Promise<CallToolResult> {
  const {identity, records, proposals} = deps;
  const {scope} = identity;
  const answer = (data: Record<string, unknown>): CallToolResult => {
    const structuredContent = envelope(data);
    return {structuredContent, content: [{type: 'text', text: JSON.stringify(structuredContent)}]};
  };
  const failure = (error: unknown): CallToolResult => {
    const code = error instanceof CortexError && (DOMAIN as readonly string[]).includes(error.code) ? error.code : 'UNAVAILABLE';
    if (code === 'UNAVAILABLE') deps.diagnostic(code);
    return refusal(code);
  };
  const status = (call: Call): CallToolResult => {
    const input = call.arguments as Record<string, unknown> | undefined;
    let id: string;
    try {
      if (call.task !== undefined || !input || Array.isArray(input) || Object.keys(input).join() !== 'proposal_id') throw invalidInput();
      id = bounded(input.proposal_id, 128);
    } catch { throw invalidInput(); }
    if (isExpired(identity, deps.now)) return refusal('IDENTITY_EXPIRED');
    try {
      return answer(proposals.status(id, scope) as unknown as Record<string, unknown>);
    } catch (error) {
      return failure(error);
    }
  };
  return (call, signal) => {
    if (call.name === STATUS_TOOL) return status(call);
    const operation = OPERATIONS[call.name as ToolName];
    const input = call.arguments as Record<string, unknown>;
    // SC-008 order of checks. 1: shape and size, before any storage access.
    if (call.task !== undefined) throw invalidInput();
    try { checkProposal(operation, input); } catch { throw invalidInput(); }
    // 2: identity, before any read or write; a replay is refused too.
    if (isExpired(identity, deps.now)) return refusal('IDENTITY_EXPIRED');
    // 5 (revoke only): advisory, read-only, in the launch namespace. Acceptance rechecks it.
    const admit = operation === 'revoke' ? () => {
      const record = records.execute(scope, 'get', {record_id: input.record_id}) as {version: number};
      if (record.version !== input.expected_version) throw new CortexError('STALE_VERSION');
    } : undefined;
    try {
      const client = deps.clientInfo();
      // 3, 4 and 6 (idempotency, limits, insert) happen inside create, in one transaction.
      const receipt = proposals.create(scope, operation, input,
        {clientName: declared(client?.name), clientVersion: declared(client?.version)}, admit);
      if (!deps.approve) return answer(receipt);
      // The proposal is stored whatever happens while asking: the receipt is answered either way.
      return deps.approve(receipt.proposal_id, {signal}).then(approval => answer({...receipt, approval}), () => {
        deps.diagnostic('FORM_UNAVAILABLE');
        return answer(receipt);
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
export function openProposals(options: Omit<ProposalDependencies, 'proposals' | 'records' | 'approve'> &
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
  const handle = proposalHandler({...options, records, proposals, approve});
  return {
    tools: options.form ? PROPOSAL_TOOLS.map(withForm) : PROPOSAL_TOOLS,
    serves: (name: unknown) => PROPOSAL_TOOLS.some(entry => entry.name === name),
    handle,
    close: () => { records.close(); proposals.close(); },
  };
}
