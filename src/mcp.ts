import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { Protocol } from '@modelcontextprotocol/sdk/shared/protocol.js';
import {
  CallToolRequestSchema, ErrorCode, ListToolsRequestSchema, McpError, RequestSchema,
  type CallToolResult, type Tool,
} from '@modelcontextprotocol/sdk/types.js';
import { isExpired, loadIdentity } from './identity.ts';
import { readBudget } from './mcp_budget.ts';
import { CortexError, Store } from './store.ts';

// Accept any tools/call params so that every malformed call reaches the handler
// and gets the same typed Cortex denial. The handler validates name, task and arguments.
const cortexCallSchema = CallToolRequestSchema.extend({params: RequestSchema.shape.params});
type Params = Record<string, unknown> | undefined;

const status = {status: 'ready', mode: 'reference-read-only'};

const tools: Tool[] = [
  {
    name: 'cortex_status',
    description: 'Report whether the local Cortex reference server is ready.',
    inputSchema: {type: 'object', properties: {}, additionalProperties: false},
    outputSchema: {
      type: 'object',
      properties: {status: {const: status.status}, mode: {const: status.mode}},
      required: ['status', 'mode'],
      additionalProperties: false,
    },
    annotations: {readOnlyHint: true},
  },
  {
    name: 'cortex_search',
    description: 'Search active records in the namespace configured at launch.',
    inputSchema: {
      type: 'object',
      properties: {
        query: {
          type: 'string', minLength: 1, maxLength: 1024,
          description: 'Nonblank query without NUL characters, up to 1024 UTF-8 bytes.',
        },
        limit: {type: 'integer', minimum: 1, maximum: 50},
      },
      required: ['query', 'limit'],
      additionalProperties: false,
    },
    outputSchema: {
      type: 'object',
      properties: {
        hits: {
          type: 'array', maxItems: 50,
          items: {
            type: 'object',
            properties: {
              record_id: {type: 'string'}, version: {type: 'integer'},
              source_ref: {type: 'string'}, observed_at: {type: 'string'},
            },
            required: ['record_id', 'version', 'source_ref', 'observed_at'],
            additionalProperties: false,
          },
        },
        truncated: {type: 'boolean'},
      },
      required: ['hits', 'truncated'],
      additionalProperties: false,
    },
    annotations: {readOnlyHint: true},
  },
];

function result(structuredContent: Record<string, unknown>): CallToolResult {
  return {structuredContent, content: [{type: 'text', text: JSON.stringify(structuredContent)}]};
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
  const [scopePath, databasePath] = process.argv.slice(2);
  if (process.argv.length !== 4 || !scopePath || !databasePath) {
    process.stderr.write('Usage: node --experimental-strip-types src/mcp.ts <scope.json> <database>\n');
    process.exitCode = 2;
    return;
  }

  const identity = loadIdentity(scopePath);
  const {scope} = identity;
  const budget = readBudget(process.env);
  const server = new CortexServer({name: 'savia-cortex', version: '0.1.0-preview'}, {
    capabilities: {tools: {}},
  }, () => isExpired(identity));
  const transport = new StdioServerTransport(process.stdin, process.stdout, {maxBufferSize: 256 * 1024});

  const store = new Store(databasePath, true);
  let storeOpen = true;
  const closeStore = () => {
    if (!storeOpen) return;
    storeOpen = false;
    store.close();
  };
  server.onclose = closeStore;
  server.onerror = () => diagnostic('MCP_PROTOCOL_ERROR');
  server.setRequestHandler(ListToolsRequestSchema, () => ({tools}));
  // Server.setRequestHandler wraps tools/call in its own schema check, which answers
  // malformed calls with an untyped InvalidParams that echoes the schema error.
  // Register on Protocol directly; results here are fixed shapes built by result().
  Protocol.prototype.setRequestHandler.call(server, cortexCallSchema, ({params}: {params: Params}, extra: {signal: AbortSignal}) => {
    // notifications/cancelled reached a request that has not started: skip the read. The SDK sends no reply
    // for an aborted request. A request already running is never interrupted (the store handle is synchronous).
    if (extra.signal.aborted) {
      process.stderr.write(JSON.stringify({event: 'CANCELLED_BEFORE_SERVE'}) + '\n');
      return {};
    }
    if (isExpired(identity)) return {isError: true, content: [{type: 'text', text: 'IDENTITY_EXPIRED'}]};
    const call = params ?? {};
    if (typeof call.name !== 'string' || call.task !== undefined) throw invalidInput();
    if (call.name !== 'cortex_status' && call.name !== 'cortex_search') {
      throw new McpError(ErrorCode.InvalidParams, 'Unknown Cortex tool', {code: 'UNKNOWN_TOOL'});
    }
    const args = (call.arguments === undefined ? {} : call.arguments) as Record<string, unknown>;
    if (!args || typeof args !== 'object' || Array.isArray(args)) throw invalidInput();
    switch (call.name) {
      case 'cortex_status':
        if (Object.keys(args).length > 0) throw invalidInput();
        return result(status);
      case 'cortex_search':
        if (Object.keys(args).some(key => key !== 'query' && key !== 'limit')) throw invalidInput();
        try {
          return result(store.execute(scope, 'search', {query: args.query, limit: args.limit}, budget));
        } catch (error) {
          if (error instanceof CortexError && error.code === 'INVALID_INPUT') throw invalidInput();
          if (error instanceof CortexError && (error.code === 'DEADLINE_EXCEEDED' || error.code === 'WORK_CAP_EXCEEDED')) {
            diagnostic(error.code);
            return {isError: true, content: [{type: 'text', text: error.code}]};
          }
          diagnostic('UNAVAILABLE');
          return {isError: true, content: [{type: 'text', text: 'UNAVAILABLE'}]};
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
  // In-flight responses are dropped: the server is read-only, so there is nothing to checkpoint.
  let shuttingDown = false;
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
