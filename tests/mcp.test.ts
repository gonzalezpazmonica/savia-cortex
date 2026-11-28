import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { CallToolResultSchema, ErrorCode, McpError } from '@modelcontextprotocol/sdk/types.js';
import { Store } from '../src/store.ts';

test('official MCP client discovers read-only tools and searches within its configured namespace', {timeout: 15_000}, async t => {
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
  } finally {
    store.close();
  }

  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ['--experimental-strip-types', 'src/mcp.ts', scopePath, database],
    cwd: fileURLToPath(new URL('..', import.meta.url)),
  });
  await client.connect(transport);

  const {tools, nextCursor} = await client.listTools();
  assert.deepEqual(tools.map(tool => tool.name).sort(), ['cortex_search', 'cortex_status']);
  assert.equal(nextCursor, undefined);

  const status = CallToolResultSchema.parse(await client.callTool({name: 'cortex_status', arguments: {}}));
  assert.notEqual(status.isError, true);
  assert.ok(status.structuredContent);
  assert.equal(status.structuredContent.status, 'ready');
  assert.equal(status.structuredContent.mode, 'reference-read-only');

  const query = {query: 'READINESS', limit: 1};
  const search = CallToolResultSchema.parse(await client.callTool({name: 'cortex_search', arguments: query}));
  assert.notEqual(search.isError, true);
  assert.ok(search.structuredContent);
  const {hits, truncated} = search.structuredContent;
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
});
