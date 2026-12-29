import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { Protocol } from '@modelcontextprotocol/sdk/shared/protocol.js';
import {
  CallToolRequestSchema, ErrorCode, ListToolsRequestSchema, McpError, RequestSchema,
  type CallToolResult,
} from '@modelcontextprotocol/sdk/types.js';
import { isExpired, loadIdentity } from './identity.ts';
import { readBudget } from './mcp_budget.ts';
import { openProposals, PROPOSAL_MAX_BUFFER } from './mcp_propose.ts';
import { RECORD_ID, STATUS, TOOLS, envelope } from './mcp_schema.ts';
import { CortexError, Store } from './store.ts';

// Accept any tools/call params so that every malformed call reaches the handler
// and gets the same typed Cortex denial. The handler validates name, task and arguments.
const cortexCallSchema = CallToolRequestSchema.extend({params: RequestSchema.shape.params});
type Params = Record<string, unknown> | undefined;

function result(data: Record<string, unknown>): CallToolResult {
  const structuredContent = envelope(data);
  return {structuredContent, content: [{type: 'text', text: JSON.stringify(structuredContent)}]};
}

/** Runs one store read and maps its failures to the closed error set. NOT_FOUND carries no diagnostic, so it is the same for an absent and a foreign id. */
function read(run: () => unknown): CallToolResult {
  try {
    return result(run() as Record<string, unknown>);
  } catch (error) {
    if (error instanceof CortexError && error.code === 'INVALID_INPUT') throw invalidInput();
    if (error instanceof CortexError && error.code === 'NOT_FOUND') return {isError: true, content: [{type: 'text', text: 'NOT_FOUND'}]};
    if (error instanceof CortexError && (error.code === 'DEADLINE_EXCEEDED' || error.code === 'WORK_CAP_EXCEEDED')) {
      diagnostic(error.code);
      return {isError: true, content: [{type: 'text', text: error.code}]};
    }
    diagnostic('UNAVAILABLE');
    return {isError: true, content: [{type: 'text', text: 'UNAVAILABLE'}]};
  }
}

function invalidInput(): McpError {
  return new McpError(ErrorCode.InvalidParams, 'Invalid Cortex tool arguments', {code: 'INVALID_INPUT'});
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
      throw invalidInput();
    }
    super.assertTaskHandlerCapability(method);
  }
}

function diagnostic(code: string, detail?: string) {
  process.stderr.write(JSON.stringify(detail === undefined ? {error: code} : {error: code, detail}) + '\n');
}

async function main() {
  process.umask(0o077);
  const [scopePath, databasePath, flag, proposalsPath, last] = process.argv.slice(2);
  // The proposal tools exist only when the launch names a proposal store (docs/contracts/mcp-v0-proposals.md).
  // Those of the criteria (SC-029), only when it says --criteria too: they need that same store.
  const ruling = process.argv.length === 7 && last === '--criteria';
  const proposing = (process.argv.length === 6 || ruling) && flag === '--proposals' && !!proposalsPath;
  if (!(process.argv.length === 4 || proposing) || !scopePath || !databasePath) {
    process.stderr.write('Usage: node --experimental-strip-types src/mcp.ts <scope.json> <database> [--proposals <proposal-store> [--criteria]]\n');
    process.exitCode = 2;
    return;
  }

  const identity = loadIdentity(scopePath);
  const {scope} = identity;
  const budget = readBudget(process.env);
  const server = new CortexServer({name: 'savia-cortex', version: '0.1.0-preview'}, {
    capabilities: {tools: {}},
  }, () => isExpired(identity));
  const transport = new StdioServerTransport(process.stdin, process.stdout, {maxBufferSize: proposing ? PROPOSAL_MAX_BUFFER : 256 * 1024});

  // Protocol requests the SDK rejects itself (bad params of tools/list, initialize...) come back as an untyped
  // -32603 that echoes the schema error. Rewrite them to the table's INVALID_INPUT; -32601 is METHOD_NOT_FOUND.
  const send = transport.send.bind(transport);
  transport.send = (message, options) => {
    const error = (message as {error?: {code: number, message: string, data?: unknown}}).error;
    if (error && error.code !== ErrorCode.MethodNotFound && !(error.data as {code?: string} | undefined)?.code) {
      return send({...message, error: {code: ErrorCode.InvalidParams, message: 'Invalid Cortex request', data: {code: 'INVALID_INPUT'}}} as typeof message, options);
    }
    return send(message, options);
  };

  const store = new Store(databasePath, true);
  const proposals = proposing ? openProposals({
    path: proposalsPath, mainPath: databasePath, identity, diagnostic,
    clientInfo: () => server.getClientVersion(),
  }) : undefined;
  // Without the proposal tools there is no store to keep the drafts in. Loaded only then, so that no other launch takes longer.
  const criteria = ruling && proposals ? (await import('./mcp_criteria.ts')).openCriteria({scopePath, databasePath, proposalsPath, identity, diagnostic, client: {
    supported: () => { const form = server.getClientCapabilities()?.elicitation; return form !== undefined && (form.form !== undefined || form.url === undefined); },
    ask: (params, options) => server.elicitInput(params, options),
  }}) : undefined;
  const tools = [...TOOLS, ...proposals?.tools ?? [], ...criteria?.tools ?? []];
  let storeOpen = true;
  const closeStore = () => {
    if (!storeOpen) return;
    storeOpen = false;
    store.close();
    proposals?.close();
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
    if (proposals?.serves(call.name)) return proposals.handle(call);
    if (criteria?.serves(call.name)) return await criteria.handle(call, extra.signal);
    if (isExpired(identity)) return {isError: true, content: [{type: 'text', text: 'IDENTITY_EXPIRED'}]};
    if (typeof call.name !== 'string' || call.task !== undefined) throw invalidInput();
    if (!TOOLS.some(tool => tool.name === call.name)) {
      throw new McpError(ErrorCode.InvalidParams, 'Unknown Cortex tool', {code: 'UNKNOWN_TOOL'});
    }
    const args = (call.arguments === undefined ? {} : call.arguments) as Record<string, unknown>;
    if (!args || typeof args !== 'object' || Array.isArray(args)) throw invalidInput();
    switch (call.name) {
      case 'cortex_status':
        if (Object.keys(args).length > 0) throw invalidInput();
        return result(STATUS);
      case 'cortex_search':
        if (Object.keys(args).some(key => key !== 'query' && key !== 'limit')) throw invalidInput();
        return read(() => store.execute(scope, 'search', {query: args.query, limit: args.limit}, budget));
      case 'cortex_find':
        if (Object.keys(args).some(key => key !== 'query' && key !== 'limit')) throw invalidInput();
        return read(() => store.execute(scope, 'find', {query: args.query, limit: args.limit}, budget));
      case 'cortex_get': {
        // Closed input: record_id alone. A namespace or principal argument is refused before any lookup.
        const keys = Object.keys(args);
        if (keys.length !== 1 || keys[0] !== 'record_id' || typeof args.record_id !== 'string' || !RECORD_ID.test(args.record_id)) {
          throw invalidInput();
        }
        return read(() => store.execute(scope, 'get', {record_id: args.record_id}));
      }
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
