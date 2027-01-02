import { HANG_MS } from './support/hang.ts';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { CallToolResultSchema, ErrorCode, LATEST_PROTOCOL_VERSION, McpError } from '@modelcontextprotocol/sdk/types.js';
import { Store } from '../src/store.ts';

function stdioTransport(scopePath: string, database: string, stderr: 'inherit' | 'pipe' = 'inherit') {
  return new StdioClientTransport({
    command: process.execPath,
    args: ['--experimental-strip-types', 'src/mcp.ts', scopePath, database],
    cwd: fileURLToPath(new URL('..', import.meta.url)),
    stderr,
  });
}

test('official MCP client discovers scoped read-only tools and sees withdrawals after restart', {timeout: HANG_MS}, async t => {
  const client = new Client({name: 'cortex-integration-test', version: '1.0.0'});
  const dir = mkdtempSync(join(tmpdir(), 'cortex-mcp-'));
  t.after(async () => {
    try {
      await client.close();
    } finally {
      rmSync(dir, {recursive: true, force: true});
    }
  });

  const scope = {principal: 'fixture', namespace: 'one'};
  const otherScope = {...scope, namespace: 'two'};
  const scopePath = join(dir, 'scope.json');
  const database = join(dir, 'store.sqlite');
  writeFileSync(scopePath, JSON.stringify(scope));

  const observation = {
    source_ref: 'fixture:one',
    observed_at: '2026-11-28T12:00:00Z',
    text: 'release readiness',
    idempotency_key: 'episode-1',
  };
  const store = new Store(database);
  let recordId: string;
  try {
    const record = store.execute(scope, 'observe', observation);
    assert.ok('record_id' in record && typeof record.record_id === 'string');
    recordId = record.record_id;
    store.execute(otherScope, 'observe', {...observation, source_ref: 'fixture:two'});
    store.execute(scope, 'observe', {
      ...observation, source_ref: 'fixture:control', text: 'release checklist', idempotency_key: 'episode-control',
    });
  } finally {
    store.close();
  }

  // Record the negotiated protocol version for the SC-003 compatibility record.
  const transport = stdioTransport(scopePath, database);
  let negotiatedProtocol: string | undefined;
  transport.setProtocolVersion = version => { negotiatedProtocol = version; };
  await client.connect(transport);
  assert.equal(negotiatedProtocol, LATEST_PROTOCOL_VERSION);
  assert.equal(LATEST_PROTOCOL_VERSION, '2025-11-25');
  assert.deepEqual(client.getServerVersion(), {name: 'savia-cortex', version: '0.1.0-preview'});
  assert.deepEqual(client.getServerCapabilities(), {tools: {}});

  const {tools, nextCursor} = await client.listTools();
  assert.deepEqual(tools.map(tool => tool.name).sort(), ['cortex_context', 'cortex_explain', 'cortex_find', 'cortex_get', 'cortex_history', 'cortex_search', 'cortex_status', 'cortex_usable']);
  assert.equal(nextCursor, undefined);

  const status = CallToolResultSchema.parse(await client.callTool({name: 'cortex_status', arguments: {}}));
  assert.notEqual(status.isError, true);
  assert.ok(status.structuredContent);
  assert.equal(status.structuredContent.schema_version, '3');
  assert.deepEqual(status.structuredContent.data, {status: 'ready', mode: 'reference-read-only',
    can_propose: false, records: 2, pending: null, version: '0.1.0-preview'});
  assert.equal((status.structuredContent.data as {mode: string}).mode, 'reference-read-only');

  const query = {query: 'READINESS', limit: 1};
  const search = CallToolResultSchema.parse(await client.callTool({name: 'cortex_search', arguments: query}));
  assert.notEqual(search.isError, true);
  assert.ok(search.structuredContent);
  const {hits, truncated} = search.structuredContent.data as {hits: Array<{record_id: string}>, truncated: boolean};
  assert.ok(Array.isArray(hits));
  assert.deepEqual(hits.map(hit => hit.record_id), [recordId]);
  assert.equal(truncated, false);

  await client.callTool({
    name: 'cortex_search',
    arguments: {...query, namespace: otherScope.namespace},
  }).then(
    result => assert.equal(result.isError, true, 'a caller-supplied namespace must be rejected'),
    error => {
      assert.ok(error instanceof McpError, String(error));
      assert.notEqual(error.code, ErrorCode.ConnectionClosed);
      assert.notEqual(error.code, ErrorCode.RequestTimeout);
    },
  );

  await client.close();
  const writer = new Store(database);
  try {
    writer.execute(scope, 'revoke', {
      record_id: recordId, expected_version: 1, reason: 'fixture withdrawal', idempotency_key: 'withdraw-1',
    });
  } finally {
    writer.close();
  }

  await client.connect(stdioTransport(scopePath, database));

  const afterWithdrawal = CallToolResultSchema.parse(await client.callTool({name: 'cortex_search', arguments: query}));
  assert.notEqual(afterWithdrawal.isError, true);
  assert.deepEqual(afterWithdrawal.structuredContent?.data, {hits: [], truncated: false});

  const control = CallToolResultSchema.parse(await client.callTool({
    name: 'cortex_search', arguments: {...query, query: 'checklist'},
  }));
  assert.notEqual(control.isError, true);
  const controlHits = (control.structuredContent?.data as {hits: Array<{record_id: string}>} | undefined)?.hits;
  assert.ok(Array.isArray(controlHits));
  assert.deepEqual(controlHits.map(hit => hit.source_ref), ['fixture:control']);
});

test('read-only MCP startup rejects a missing database without creating files', {timeout: HANG_MS}, async t => {
  const client = new Client({name: 'cortex-integration-test', version: '1.0.0'});
  const dir = mkdtempSync(join(tmpdir(), 'cortex-mcp-'));
  t.after(async () => {
    try {
      await client.close();
    } finally {
      rmSync(dir, {recursive: true, force: true});
    }
  });

  const scopePath = join(dir, 'scope.json');
  const database = join(dir, 'missing.sqlite');
  writeFileSync(scopePath, JSON.stringify({principal: 'fixture', namespace: 'one'}));

  const transport = stdioTransport(scopePath, database, 'pipe');
  let diagnostics = '';
  assert.ok(transport.stderr);
  transport.stderr.setEncoding('utf8').on('data', chunk => { diagnostics += chunk; });

  await assert.rejects(client.connect(transport), {code: ErrorCode.ConnectionClosed});
  assert.ok(diagnostics.split('\n').includes('{"error":"UNAVAILABLE"}'), diagnostics);
  assert.deepEqual(readdirSync(dir), ['scope.json']);
});
