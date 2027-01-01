import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test, type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { Store } from '../src/store.ts';
import {advice} from '../src/mcp_schema.ts';

// SC-009 step 4: the MCP tool cortex_find, its closed schemas and its call limits (R-5).
const root = fileURLToPath(new URL('..', import.meta.url));
const SCOPE = {principal: 'fixture', namespace: 'one'};
type Json = Record<string, any>;

function fixture(t: TestContext, records = 5) {
  const dir = mkdtempSync(join(tmpdir(), 'cortex-sc009-mcp-'));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  const scopePath = join(dir, 'scope.json');
  const database = join(dir, 'store.sqlite');
  writeFileSync(scopePath, JSON.stringify(SCOPE), {mode: 0o600});
  new Store(database).close();
  const db = new DatabaseSync(database);
  try {
    const insert = db.prepare(`INSERT INTO records(namespace,id,version,source_ref,observed_at,recorded_at,text,withdrawn_at)
      VALUES('one',?,1,?,'2026-12-01T10:00:00Z',?,?,NULL)`);
    db.exec('BEGIN');
    for (let i = 0; i < records; i++) {
      insert.run(`id-${i}`, `fixture:${i}`, new Date(Date.UTC(2026, 0, 1, 0, 0, 0, i)).toISOString(),
        `harbor lantern ${i}\nthe lantern of the harbor`);
    }
    db.exec('COMMIT');
  } finally {
    db.close();
  }
  new Store(database).close(); // a writable open indexes what was written directly
  return {scopePath, database};
}

async function connect(t: TestContext, f: {scopePath: string; database: string}, env: Record<string, string> = {}) {
  const client = new Client({name: 'cortex-find-test', version: '1.0.0'});
  t.after(() => client.close());
  await client.connect(new StdioClientTransport({command: process.execPath, cwd: root, stderr: 'pipe',
    env: {...process.env, ...env} as Record<string, string>,
    args: ['--disable-warning=ExperimentalWarning', '--experimental-strip-types', 'src/mcp.ts', f.scopePath, f.database]}));
  return client;
}

const call = (client: Client, args: Json) => client.callTool({name: 'cortex_find', arguments: args}) as Promise<Json>;
const typed = (code: string) => ({isError: true, content: [{type: 'text', text: code}, advice(code)]});

test('cortex_find is published with closed, versioned schemas', async t => {
  const client = await connect(t, fixture(t));
  const {tools} = await client.listTools();
  assert.deepEqual(tools.map(tool => tool.name).sort(), ['cortex_context', 'cortex_explain', 'cortex_find', 'cortex_get', 'cortex_history', 'cortex_search', 'cortex_status', 'cortex_usable']);
  const tool = tools.find(value => value.name === 'cortex_find') as Json;
  assert.equal(tool.annotations.readOnlyHint, true);
  assert.equal(tool._meta.schema_version, '4');
  assert.equal(tool.inputSchema.additionalProperties, false);
  assert.deepEqual(tool.inputSchema.required, ['query']);
  const data = tool.outputSchema.properties.data;
  assert.equal(data.additionalProperties, false);
  assert.deepEqual(data.required, ['outcome', 'terms', 'ignored_terms', 'required_matches', 'hits', 'truncated']);
  assert.deepEqual(data.properties.outcome.enum, ['matches', 'nothing_relevant', 'no_searchable_terms']);
});

test('cortex_find answers in the envelope; the SDK client validates it against the published schema', async t => {
  const client = await connect(t, fixture(t));
  await client.listTools(); // the SDK validates structuredContent once it knows the output schema
  const reply = await call(client, {query: 'Where is the harbor lantern?', limit: 2});
  const body = reply.structuredContent;
  assert.deepEqual([body.schema_version, body.status, body.warnings], ['4', 'ok', []]);
  assert.deepEqual(body.data.terms, ['harbor', 'lantern']);
  assert.deepEqual(body.data.ignored_terms, ['where', 'is', 'the']);
  assert.equal(body.data.outcome, 'matches');
  assert.equal(body.data.truncated, true);
  assert.deepEqual(body.data.hits[0].matched_terms,
    [{term: 'harbor', fields: ['title', 'body']}, {term: 'lantern', fields: ['title', 'body']}]);
  assert.deepEqual(reply.content, [{type: 'text', text: JSON.stringify(body)}]);
  const none = await call(client, {query: 'the of', limit: 2});
  assert.equal(none.structuredContent.data.outcome, 'no_searchable_terms');
});

test('cortex_find refuses anything outside its closed input', async t => {
  const client = await connect(t, fixture(t));
  const many = Array.from({length: 17}, (_, i) => `word${i}`).join(' ');
  for (const args of [{limit: 1}, {query: 'harbor', limit: 0}, {query: 'harbor', limit: 51},
    {query: '  ', limit: 1}, {query: 'a\u0000b', limit: 1}, {query: many, limit: 1},
    {query: 'harbor', limit: 1, namespace: 'two'}]) {
    await assert.rejects(call(client, args), (error: Json) => error.data?.code === 'INVALID_INPUT', JSON.stringify(args));
  }
});

test('R-5: the work cap counts every record matching any term, before the floor', async t => {
  const f = fixture(t);
  const capped = await connect(t, f, {CORTEX_MCP_WORK_CAP: '4'});
  // Below the floor (nothing would be returned), and still refused: five records match one term.
  for (const query of ['harbor', 'harbor zeppelin quasar nebula walrus obsidian juniper']) {
    assert.deepEqual(await call(capped, {query, limit: 1}), typed('WORK_CAP_EXCEEDED'), query);
  }
  assert.equal((await call(capped, {query: 'zeppelin', limit: 1})).structuredContent.data.outcome, 'nothing_relevant');
  const exact = await connect(t, f, {CORTEX_MCP_WORK_CAP: '5'});
  assert.equal((await call(exact, {query: 'harbor', limit: 50})).structuredContent.data.hits.length, 5);
});

test('R-5: past the deadline the answer is the typed error with no hits', async t => {
  const f = fixture(t, 20_000);
  const late = await connect(t, f, {CORTEX_MCP_DEADLINE_MS: '1'});
  assert.deepEqual(await call(late, {query: 'harbor lantern', limit: 5}), typed('DEADLINE_EXCEEDED'));
  const store = new Store(f.database, true);
  t.after(() => store.close());
  for (const query of ['harbor', 'zeppelin', 'the']) {
    assert.throws(() => store.execute(SCOPE, 'find', {query, limit: 5}, {deadlineMs: -1, workCap: 100_000}),
      {code: 'DEADLINE_EXCEEDED'}, query);
  }
});

test('the contract and the SC-003 record describe cortex_find', async () => {
  const {readFileSync} = await import('node:fs');
  const read = (file: string) => readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');
  const contract = read('docs/contracts/mcp-v0.md');
  assert.match(contract, /^## cortex_find/m);
  assert.match(contract, /CORTEX_MCP_WORK_CAP[^\n]*/);
  for (const field of ['outcome', 'ignored_terms', 'required_matches', 'matched_terms']) assert.match(contract, new RegExp(field));
  assert.match(read('docs/specs/SC-003-mcp-stdio.md'), /cortex_find/);
});
