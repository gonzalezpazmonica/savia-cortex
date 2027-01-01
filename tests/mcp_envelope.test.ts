import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { Store } from '../src/store.ts';
import { TOOL_VERSIONS, envelope } from '../src/mcp_schema.ts';

// G2 slice S3: the versioned envelope of tool output (docs/contracts/mcp-v0.md "Schema version" and
// "Common response"). Moving to the envelope is a schema version change of the preview: version "1".

const root = fileURLToPath(new URL('..', import.meta.url));
const scope = {principal: 'fixture', namespace: 'one'};
type Json = Record<string, any>;

async function connect(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'cortex-mcp-env-'));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  const scopePath = join(dir, 'scope.json');
  const database = join(dir, 'store.sqlite');
  writeFileSync(scopePath, JSON.stringify(scope), {mode: 0o600});
  const store = new Store(database);
  try {
    for (const key of ['a', 'b', 'c']) {
      store.execute(scope, 'observe', {source_ref: `fixture:${key}`, observed_at: '2026-12-01T10:00:00Z',
        text: `harbor lantern ${key}`, idempotency_key: key});
    }
  } finally {
    store.close();
  }
  const client = new Client({name: 'cortex-envelope-test', version: '1.0.0'});
  t.after(() => client.close());
  await client.connect(new StdioClientTransport({command: process.execPath, cwd: root, stderr: 'pipe',
    args: ['--disable-warning=ExperimentalWarning', '--experimental-strip-types', 'src/mcp.ts', scopePath, database]}));
  return client;
}

test('envelope() wraps data with the schema version, status ok and no warnings', () => {
  assert.deepEqual(envelope({a: 1}, '7'), {schema_version: '7', status: 'ok', data: {a: 1}, warnings: []});
});

test('cortex_status answers in the envelope, and the text content mirrors it', async t => {
  const client = await connect(t);
  const reply = await client.callTool({name: 'cortex_status', arguments: {}}) as Json;
  assert.deepEqual(reply.structuredContent, {schema_version: '3', status: 'ok', warnings: [],
    data: {status: 'ready', mode: 'reference-read-only', can_propose: false, records: 3, pending: null, version: '0.1.0-preview'}});
  assert.deepEqual(reply.content, [{type: 'text', text: JSON.stringify(reply.structuredContent)}]);
});

test('cortex_search answers in the envelope; hits and truncated move under data', async t => {
  const client = await connect(t);
  const reply = await client.callTool({name: 'cortex_search', arguments: {query: 'harbor lantern', limit: 2}}) as Json;
  const body = reply.structuredContent;
  assert.deepEqual(Object.keys(body).sort(), ['data', 'schema_version', 'status', 'warnings']);
  assert.equal(body.schema_version, '4');
  assert.equal(body.status, 'ok');
  assert.deepEqual(body.warnings, []);
  assert.deepEqual(Object.keys(body.data).sort(), ['hits', 'truncated']);
  assert.equal(body.data.hits.length, 2);
  assert.equal(body.data.truncated, true);
  for (const hit of body.data.hits) assert.deepEqual(Object.keys(hit).sort(), ['kind', 'observed_at', 'project', 'record_id', 'source_ref', 'untrusted_first_line', 'version']);
  assert.deepEqual(reply.content, [{type: 'text', text: JSON.stringify(body)}]);
  const empty = await client.callTool({name: 'cortex_search', arguments: {query: 'nothingmatches', limit: 2}}) as Json;
  assert.deepEqual(empty.structuredContent, {schema_version: '4', status: 'ok', warnings: [], data: {hits: [], truncated: false}});
});

test('published schemas are versioned and closed: output schemas require the envelope keys and pin the version', async t => {
  const client = await connect(t);
  const {tools} = await client.listTools();
  assert.deepEqual(tools.map(tool => tool.name).sort(), ['cortex_context', 'cortex_explain', 'cortex_find', 'cortex_get', 'cortex_history', 'cortex_search', 'cortex_status', 'cortex_usable']);
  for (const tool of tools) {
    const out = tool.outputSchema as Json;
    assert.equal(out.additionalProperties, false, `${tool.name} output closed`);
    assert.deepEqual([...out.required].sort(), ['data', 'schema_version', 'status', 'warnings']);
    assert.deepEqual(out.properties.schema_version, {const: TOOL_VERSIONS[tool.name as keyof typeof TOOL_VERSIONS]});
    assert.deepEqual(out.properties.status, {const: 'ok'});
    assert.deepEqual(out.properties.warnings.items.properties.code.enum,
      ['WITHDRAWN_BY_LEDGER', 'WITHDRAWAL_LEDGER_DAMAGED', 'WARNINGS_UNKNOWN']);
    assert.deepEqual(Object.keys(out.properties.warnings.items.properties), ['code', 'count']);
    assert.equal(out.properties.warnings.items.additionalProperties, false);
    assert.equal(out.properties.data.additionalProperties, false, `${tool.name} data closed`);
    assert.equal((tool.inputSchema as Json).additionalProperties, false, `${tool.name} input closed`);
    assert.equal((tool._meta as Json)?.schema_version, TOOL_VERSIONS[tool.name as keyof typeof TOOL_VERSIONS], `${tool.name} declares its schema version in _meta`);
  }
  const search = tools.find(tool => tool.name === 'cortex_search')!;
  assert.equal((search.outputSchema as Json).properties.data.properties.hits.maxItems, 50);
  assert.deepEqual((search.inputSchema as Json).properties.limit, {type: 'integer', minimum: 1, maximum: 50, description: '10 if missing.'});
  assert.equal((search.inputSchema as Json).properties.query.maxLength, 1024);
});

test('the client-side validation of the output schema accepts both tools (the SDK client throws on a mismatch)', async t => {
  const client = await connect(t);
  await client.listTools(); // the client caches output validators from the list
  await client.callTool({name: 'cortex_status', arguments: {}});
  await client.callTool({name: 'cortex_search', arguments: {query: 'harbor', limit: 50}});
});

test('the contract documents the envelope it ships and the fields it leaves to the write slices', () => {
  const contract = readFileSync(join(root, 'docs', 'contracts', 'mcp-v0.md'), 'utf8');
  const section = contract.split(/^## /m).find(s => s.startsWith('Schema version'));
  assert.ok(section, 'Schema version section');
  for (const field of ['schema_version', 'status', 'data', 'warnings']) assert.match(section, new RegExp('`' + field + '`'));
  for (const later of ['request_id', 'provenance', 'receipt_ref']) assert.match(section, new RegExp(later), `${later} is stated as not shipped yet`);
  assert.match(section, /version `?"?1"?`? is the first/i);
  assert.match(section, /schema version change/i, 'the move from the unversioned preview is recorded as one');
});
