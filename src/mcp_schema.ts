import type { Tool } from '@modelcontextprotocol/sdk/types.js';

// Published schemas, envelope and error set of the MCP server (G2 slice S3,
// docs/contracts/mcp-v0.md "Schema version" and "Error table"). One place, so the contract, the tests
// and the server cannot drift: tests/mcp_error_table.test.ts ties the contract table to ERROR_TABLE.

/** Version of every tool input and output schema. Moving from the unversioned preview to the envelope is version "1". */
export const SCHEMA_VERSION = '1';

export type ErrorForm = 'jsonrpc' | 'tool-result' | 'protocol';
export type ErrorRow = {code: string, form: ErrorForm, effect: string};

/**
 * The closed set of codes the server emits. `jsonrpc`: a JSON-RPC error, code -32602, with `error.data = {code}`.
 * `protocol`: a JSON-RPC error whose code is the standard one (-32601) and whose body is the fixed text "Method not found".
 * `tool-result`: a tool result with `isError: true`, one text item holding the code, and no `structuredContent`.
 * No body carries payload text, paths, other namespaces or storage detail.
 */
export const ERROR_TABLE: readonly ErrorRow[] = [
  {code: 'INVALID_INPUT', form: 'jsonrpc', effect: 'The arguments broke the closed input schema or a bound. Refused before any store read.'},
  {code: 'UNKNOWN_TOOL', form: 'jsonrpc', effect: 'The tool name is not published. Refused before any store read.'},
  {code: 'METHOD_NOT_FOUND', form: 'protocol', effect: 'The method is not served (resources, prompts, completion, logging, tasks or anything unknown). Nothing is read.'},
  {code: 'IDENTITY_EXPIRED', form: 'tool-result', effect: 'The launch identity is past expires_at. Checked first on every call; no store read, no data.'},
  {code: 'UNAVAILABLE', form: 'tool-result', effect: 'The store failed. Redacted: the code only, no detail; the server keeps serving.'},
  {code: 'DEADLINE_EXCEEDED', form: 'tool-result', effect: 'The search took longer than the per-call deadline. The late result is dropped whole.'},
  {code: 'WORK_CAP_EXCEEDED', form: 'tool-result', effect: 'The search would examine more rows than the work cap. Refused before the scan.'},
];

/** Codes the contract names but this server cannot emit yet: cortex_get arrives in S4 (SC-003 A4). */
export const RESERVED_ERRORS: readonly {code: string, slice: string}[] = [{code: 'NOT_FOUND', slice: 'S4'}];

export type Envelope<T> = {schema_version: string, status: 'ok', data: T, warnings: never[]};

/** Wraps the data of a successful read. request_id, provenance and receipt_ref are left to the write slices. */
export function envelope<T extends Record<string, unknown>>(data: T): Envelope<T> {
  return {schema_version: SCHEMA_VERSION, status: 'ok', data, warnings: []};
}

function envelopeSchema(data: Record<string, unknown>) {
  return {
    type: 'object',
    properties: {
      schema_version: {const: SCHEMA_VERSION},
      status: {const: 'ok'},
      data,
      warnings: {type: 'array', maxItems: 0},
    },
    required: ['schema_version', 'status', 'data', 'warnings'],
    additionalProperties: false,
  } as Tool['outputSchema'];
}

export const STATUS = {status: 'ready', mode: 'reference-read-only'};

export const TOOLS: Tool[] = [
  {
    name: 'cortex_status',
    description: 'Report whether the local Cortex reference server is ready.',
    inputSchema: {type: 'object', properties: {}, additionalProperties: false},
    outputSchema: envelopeSchema({
      type: 'object',
      properties: {status: {const: STATUS.status}, mode: {const: STATUS.mode}},
      required: ['status', 'mode'],
      additionalProperties: false,
    }),
    annotations: {readOnlyHint: true},
    _meta: {schema_version: SCHEMA_VERSION},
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
    outputSchema: envelopeSchema({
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
    }),
    annotations: {readOnlyHint: true},
    _meta: {schema_version: SCHEMA_VERSION},
  },
];
