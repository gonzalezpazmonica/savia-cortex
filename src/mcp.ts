import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { Protocol } from '@modelcontextprotocol/sdk/shared/protocol.js';
import {
  CallToolRequestSchema, ErrorCode, ListToolsRequestSchema, McpError, RequestSchema,
  type CallToolResult,
} from '@modelcontextprotocol/sdk/types.js';
import { isExpired, loadIdentity } from './identity.ts';
import { requireDefault } from './location.ts';
import { explainData, getData, notesInForce } from './mcp_brain.ts';
import { readBudget } from './mcp_budget.ts';
import type { FormClient } from './mcp_form.ts';
import { historyData, withNotes } from './mcp_notes.ts';
import { openProposals, PROPOSAL_MAX_BUFFER } from './mcp_propose.ts';
import {
  DEFAULT_LIMIT, TIDY_VERSIONS, TOOLS, TOOL_VERSIONS, VERSION, checkArguments, envelope, instructions, invalidInput, readTools, statusData,
  toolError, type Warning,
} from './mcp_schema.ts';
import { openTidy } from './mcp_tidy.ts';
import { noteRead } from './questions.ts';
import { refuseInsideModelCall } from './runtime.ts';
import { CortexError, Store } from './store.ts';
import { isPending, type Answer } from './validity.ts';

// Accept any tools/call params so that every malformed call reaches the handler
// and gets the same typed Cortex denial. The handler validates name, task and arguments.
const cortexCallSchema = CallToolRequestSchema.extend({params: RequestSchema.shape.params});
type Params = Record<string, unknown> | undefined;
type Scope = {principal: string, namespace: string};

type ReadTool = 'cortex_status' | 'cortex_search' | 'cortex_find' | 'cortex_get' | 'cortex_history' | 'cortex_context' |
  'cortex_explain' | 'cortex_usable';

// The store says a warning once in its life, and this server lives long: each call asks a store of its own.
// It is asked after the read, and never waits long for a lock: the reply already has its data.
const WARNINGS_BUSY_MS = 500;
function databaseWarnings(path: string, scope: Scope): Warning[] {
  let probe: Store | undefined;
  try {
    probe = new Store(path, true, undefined, WARNINGS_BUSY_MS, {restoreWaitMs: WARNINGS_BUSY_MS});
    try {
      probe.execute(scope, 'get', {record_id: '-'});
    } catch (error) {
      if (!(error instanceof CortexError && error.code === 'NOT_FOUND')) throw error;
    }
    return probe.warnings.flatMap((entry): Warning[] => {
      if (entry.warning === 'WITHDRAWAL_LEDGER_DAMAGED') return [{code: entry.warning, count: 1}];
      if (entry.warning !== 'WITHDRAWN_BY_LEDGER') return [];
      // The identifiers stop at a hundred; the sentence of the warning has the whole count.
      const count = Number(/names (\d+) record/.exec(entry.detail ?? '')?.[1] ?? entry.record_ids?.length);
      return [{code: entry.warning, count}];
    });
  } catch {
    // Not knowing is not the same as having nothing to say.
    return [{code: 'WARNINGS_UNKNOWN', count: 1}];
  } finally {
    probe?.close();
  }
}

// The ids of claims come from another tool than those of notes, so the advice differs.
function noClaim(): CallToolResult {
  const {content: [code]} = toolError('NOT_FOUND');
  return {isError: true, content: [code!, {type: 'text', text: 'change: no claim with this id is visible here. Use an id from cortex_context.'}]};
}

/** Runs one store read and maps its failures to the closed error set. NOT_FOUND carries no diagnostic, so it is the same for an absent and a foreign id. */
function read(tool: ReadTool, run: () => Record<string, unknown>, warnings: () => Warning[],
              version: string = TOOL_VERSIONS[tool]): CallToolResult {
  try {
    const data = run();
    const structuredContent = envelope(data, version, warnings());
    return {structuredContent, content: [{type: 'text', text: JSON.stringify(structuredContent)}]};
  } catch (error) {
    if (error instanceof CortexError && error.code === 'INVALID_INPUT') throw invalidInput();
    if (error instanceof CortexError && error.code === 'NOT_FOUND') return tool === 'cortex_explain' ? noClaim() : toolError('NOT_FOUND');
    if (error instanceof CortexError && (error.code === 'DEADLINE_EXCEEDED' || error.code === 'WORK_CAP_EXCEEDED')) {
      diagnostic(error.code);
      return toolError(error.code);
    }
    diagnostic('UNAVAILABLE');
    return toolError('UNAVAILABLE', error);
  }
}

// docs/contracts/mcp-v0.md declares exit within 2000 ms of a disconnect; force it before that.
const SHUTDOWN_FORCE_MS = 1500;

// Diagnostics are best effort; a closed stderr must not crash the server.
process.stderr.on('error', () => {});

// The server declares no tasks capability. The SDK answers a task-augmented call
// with InternalError before any handler runs; report it as invalid arguments instead.
// An expired identity refuses before any other validation, so a task-augmented call passes
// through to the handler, which answers IDENTITY_EXPIRED without disclosing anything.
class CortexServer extends Server {
  private readonly expired: () => boolean;

  constructor(info: ConstructorParameters<typeof Server>[0], options: ConstructorParameters<typeof Server>[1], expired: () => boolean) {
    super(info, options);
    this.expired = expired;
  }

  protected override assertTaskHandlerCapability(method: string): void {
    if (method === 'tools/call') {
      if (this.expired()) return;
      throw invalidInput('task', 'is not supported');
    }
    super.assertTaskHandlerCapability(method);
  }
}

function diagnostic(code: string, detail?: string) {
  process.stderr.write(JSON.stringify(detail === undefined ? {error: code} : {error: code, detail}) + '\n');
}

async function main() {
  process.umask(0o077);
  refuseInsideModelCall();
  // --criteria, last, publishes those of the criteria (SC-029); --tidy, before it, those of the tidy tray (SC-021); --form,
  // before both, asks the person in the client (SC-008 A2). All off unless given.
  const argv = process.argv.slice(2);
  // SC-035: --controls, anywhere after the two paths, publishes the tools of the control questions.
  const controlling = argv.indexOf('--controls');
  if (controlling > 0) argv.splice(controlling, 1);
  // SC-033: --questions, anywhere after the first, publishes the list of what was asked and not known. Off unless given:
  // it is what hands those questions to an assistant.
  const flagAt = argv.indexOf('--questions', 1);
  const listing = flagAt > 0 && argv.splice(flagAt, 1).length === 1;
  // SC-006 annex A7: --default stands for the two paths, and --proposals after it for the queue of that memory.
  if (argv[0] === '--default') {
    const found = requireDefault();
    const queue = argv[1] === '--proposals' ? [found.proposals.path] : [];
    argv.splice(0, 1, found.identity.path, found.database.path);
    argv.splice(3, 0, ...queue);
  }
  // --names, the very last, those of the things with a name (SC-032).
  const naming = argv.length > 4 && argv.at(-1) === '--names';
  if (naming) argv.pop();
  const ruling = argv.length > 4 && argv.at(-1) === '--criteria';
  if (ruling) argv.pop();
  const tidying = argv.length > 4 && argv.at(-1) === '--tidy';
  if (tidying) argv.pop();
  const form = argv.length === 5 && argv[4] === '--form';
  if (form) argv.pop();
  const [scopePath, databasePath, flag, proposalsPath] = argv;
  // The proposal tools exist only when the launch names a proposal store (docs/contracts/mcp-v0-proposals.md).
  const proposing = argv.length === 4 && flag === '--proposals' && !!proposalsPath;
  if (!(argv.length === 2 || proposing) || !scopePath || !databasePath) {
    process.stderr.write('Usage: node --experimental-strip-types src/mcp.ts <scope.json> <database> [--proposals <proposal-store> [--form] [--tidy] [--criteria] [--names]]\n');
    process.exitCode = 2;
    return;
  }

  const identity = loadIdentity(scopePath);
  const {scope} = identity;
  const budget = readBudget(process.env);
  const transport = new StdioServerTransport(process.stdin, process.stdout, {maxBufferSize: proposing ? PROPOSAL_MAX_BUFFER : 256 * 1024});

  // Protocol requests the SDK rejects itself (bad params of tools/list, initialize...) come back as an untyped
  // -32603 that echoes the schema error. Rewrite them to the table's INVALID_INPUT; -32601 is METHOD_NOT_FOUND.
  const send = transport.send.bind(transport);
  transport.send = (message, options) => {
    const error = (message as {error?: {code: number, message: string, data?: unknown}}).error;
    if (error?.code === ErrorCode.MethodNotFound) {
      return send({...message, error: {...error, data: {action: 'change'}}} as typeof message, options);
    }
    if (error && !(error.data as {code?: string} | undefined)?.code) {
      return send({...message, error: {code: ErrorCode.InvalidParams, message: 'Invalid Cortex request. Change the request.',
        data: {code: 'INVALID_INPUT', action: 'change'}}} as typeof message, options);
    }
    return send(message, options);
  };

  const store = new Store(databasePath, true, undefined, undefined, {tray: proposing ? proposalsPath : undefined});
  const warnings = () => databaseWarnings(databasePath, scope);
  const formClient: FormClient = {
    supported: () => !!server.getClientCapabilities()?.elicitation?.form,
    ask: (params, options) => server.elicitInput(params, options),
  };
  // The client callbacks run on a call, once the server below exists. A database that cannot take proposals
  // offers no proposal tool, so the instructions follow what was opened and not the flag.
  const proposals = proposing ? openProposals({
    path: proposalsPath, mainPath: databasePath, identity, diagnostic, warnings,
    clientInfo: () => server.getClientVersion(),
    form: form ? {scopePath, client: formClient} : undefined,
  }) : undefined;
  // The tray lives in the proposal store: where that cannot be used, neither can the tray.
  // What a lesson says is in the file of the episodes, which nothing else here opens: loaded only then too.
  const tidy = tidying && proposals ? openTidy({lessons: (await import('./lessons.ts')).lessonReader(databasePath), scopePath, databasePath, proposalsPath: proposalsPath!, identity, diagnostic, warnings,
    client: form ? formClient : undefined}) : undefined;
  // Neither can the criteria, whose drafts live there too. Loaded only then, so that no other launch takes longer.
  const criteria = ruling && proposals ? (await import('./mcp_criteria.ts')).openCriteria({scopePath, databasePath, proposalsPath: proposalsPath!,
    identity, diagnostic, warnings, client: formClient}) : undefined;
  const named = naming && proposals ? (await import('./mcp_names.ts')).openNames({databasePath, proposalsPath: proposalsPath!, identity, diagnostic,
    warnings, clientInfo: () => server.getClientVersion()}) : undefined;
  const controls = controlling > 0 ? (await import('./mcp_control.ts')).openControls({scopePath, databasePath,
    proposalsPath: proposals ? proposalsPath : undefined, identity, diagnostic}) : undefined;
  const server = new CortexServer({name: 'savia-cortex', version: VERSION}, {
    capabilities: {tools: {}}, instructions: instructions(!!proposals, !!tidy),
  }, () => isExpired(identity));
  const questions = listing ? (await import('./mcp_questions.ts')).openQuestions({store, scope, database: databasePath, warnings, diagnostic}) : undefined;
  const tools = [...readTools(!!proposals, !!tidy), ...proposals?.tools ?? [], ...tidy?.tools ?? [], ...criteria?.tools ?? [], ...named?.tools ?? [],
    ...controls?.tools ?? [], ...questions ? [questions.tool] : []];
  let storeOpen = true;
  const closeStore = () => {
    if (!storeOpen) return;
    storeOpen = false;
    store.close();
    proposals?.close();
    tidy?.close();
  };
  server.onclose = closeStore;
  server.onerror = () => diagnostic('MCP_PROTOCOL_ERROR');
  let shuttingDown = false;
  // The store is synchronous and the SDK starts every queued call in one microtask run, so without a
  // yield a disconnect is not seen until the whole queue has been served. Each call waits for its own
  // turn of the event loop: stdin can then report EOF, or a cancellation, between two store reads.
  let turn = Promise.resolve();
  let pending = 0;
  const nextTurn = () => {
    pending++;
    return turn = turn.then(() => new Promise<void>(resolve => { setImmediate(() => { pending--; resolve(); }); }));
  };
  server.setRequestHandler(ListToolsRequestSchema, () => ({tools}));
  // Server.setRequestHandler wraps tools/call in its own schema check, which answers
  // malformed calls with an untyped InvalidParams that echoes the schema error.
  // Register on Protocol directly; results here are fixed shapes built by result().
  Protocol.prototype.setRequestHandler.call(server, cortexCallSchema, async ({params}: {params: Params}, extra: {signal: AbortSignal}) => {
    // A proposal call with nothing ahead of it starts at once, so a disconnect that follows it does not drop
    // it. Every other call, proposals included, waits its turn and is dropped without a reply if the client
    // disconnects first (docs/contracts/mcp-v0-proposals.md).
    const ahead = pending > 0;
    const mine = nextTurn();
    if (ahead || !proposals?.serves(params?.name)) await mine;
    // Closing the server aborts every queued call: dropped without a read and without a reply.
    if (shuttingDown) return {};
    // notifications/cancelled reached a request that has not started: skip the read. The SDK sends no reply
    // for an aborted request. A request already running is never interrupted (the store handle is synchronous).
    if (extra.signal.aborted) {
      process.stderr.write(JSON.stringify({event: 'CANCELLED_BEFORE_SERVE'}) + '\n');
      return {};
    }
    const call = params ?? {};
    // Proposal calls keep their own order of checks (SC-008): shape and size first, then expiry.
    if (proposals?.serves(call.name)) return proposals.handle(call, extra.signal);
    if (isExpired(identity)) return toolError('IDENTITY_EXPIRED');
    if (typeof call.name !== 'string') throw invalidInput('name', 'must be a string');
    if (call.task !== undefined) throw invalidInput('task', 'is not supported');
    if (tidy?.serves(call.name)) return tidy.handle(call.name as string, call.arguments, extra.signal);
    if (criteria?.serves(call.name)) return criteria.handle(call.name as string, call.arguments, extra.signal);
    if (named?.serves(call.name)) return named.handle(call.name as string, call.arguments);
    if (controls?.serves(call.name)) return controls.handle(call.name as string, call.arguments);
    if (questions && call.name === questions.tool.name) return questions.handle(call.arguments);
    if (!TOOLS.some(tool => tool.name === call.name)) {
      throw new McpError(ErrorCode.InvalidParams, 'Unknown Cortex tool. Change the request.', {code: 'UNKNOWN_TOOL', action: 'change'});
    }
    const name = call.name as ReadTool;
    const args = checkArguments(name, call.arguments === undefined ? {} : call.arguments);
    switch (name) {
      case 'cortex_status': {
        let found: Warning[] = [];
        return read(name, () => {
          // A read of the store first: a database or a ledger it cannot read is not «ready».
          try { store.execute(scope, 'get', {record_id: '-'}); } catch (error) {
            if (!(error instanceof CortexError && error.code === 'NOT_FOUND')) throw error;
          }
          found = warnings();
          return statusData(notesInForce(store.reader(scope)), proposals?.pending() ?? null, !!proposals, tidy?.count());
        }, () => found, tidy ? TIDY_VERSIONS.cortex_status : undefined);
      }
      case 'cortex_search':
      case 'cortex_find':
        return read(name, () => {
          const {query, kind, project} = args;
          const found = store.execute(scope, name === 'cortex_find' ? 'find' : 'search',
            {query, limit: args.limit ?? DEFAULT_LIMIT, kind, project}, budget) as Record<string, unknown>;
          noteRead(store, databasePath, scope.namespace, name === 'cortex_find' ? 'find' : 'search', args, found);
          const hits = withNotes(found, store.reader(scope));
          store.delivered(scope, hits);
          return hits;
        }, warnings);
      case 'cortex_get':
        // Closed input: record_id alone. A namespace or principal argument is refused before any lookup.
        return read(name, () => {
          const note = getData(store.note(scope, args.record_id as string));
          store.delivered(scope, note);
          return note;
        }, warnings);
      case 'cortex_usable':
        return read(name, () => {
          const reply = store.reader(scope).usable(args) as Answer;
          const waits = reply.reason === 'not_found' && proposing && isPending(proposalsPath!, scope, reply.record_id, store.restoreMark());
          return waits ? {...reply, reason: 'pending'} : reply;
        }, warnings);
      case 'cortex_history':
        return read(name, () => {
          const history = historyData(store.history(scope.namespace, args.record_id as string), args.record_id as string);
          store.delivered(scope, history);
          return history;
        }, warnings);
      case 'cortex_context':
        return read(name, () => {
          const packet = store.reader(scope).context(args, budget) as unknown as Record<string, unknown>;
          store.delivered(scope, packet);
          noteRead(store, databasePath, scope.namespace, 'context', args, packet);
          return packet;
        }, warnings);
      case 'cortex_explain':
        return read(name, () => explainData(store.reader(scope), args.claim_id, budget), warnings);
    }
  });

  try {
    await server.connect(transport);
  } catch (error) {
    await server.close();
    throw error;
  }

  // A disconnect is stdin EOF or a failed write to a client that went away (EPIPE).
  // In-flight responses are dropped. There is nothing to checkpoint: the main database is read-only and
  // a proposal is one synchronous transaction, committed or absent.
  const shutdown = () => {
    if (shuttingDown) return;
    shuttingDown = true;
    setTimeout(() => {
      diagnostic('SHUTDOWN_DEADLINE');
      process.exit(1);
    }, SHUTDOWN_FORCE_MS).unref();
    void server.close().catch(() => diagnostic('UNAVAILABLE')).finally(() => {
      closeStore();
      process.stderr.write(JSON.stringify({event: 'SHUTDOWN', store: storeOpen ? 'open' : 'closed'}) + '\n');
    });
  };
  process.stdout.on('error', shutdown);
  process.stdin.once('end', shutdown);
}

main().catch(error => {
  diagnostic(error instanceof CortexError ? error.code :
    error instanceof SyntaxError ? 'INVALID_INPUT' : 'UNAVAILABLE',
  error instanceof CortexError ? error.detail : undefined);
  process.exitCode = 1;
});
