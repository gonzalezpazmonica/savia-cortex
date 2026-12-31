import { HANG_MS } from './support/hang.ts';
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test, type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import { Store } from '../src/store.ts';
import { ERROR_TABLE, RESERVED_ERRORS, TOOL_VERSIONS } from '../src/mcp_schema.ts';

// G2 slice S3 (docs/plans/g2-mcp-stdio.md): the closed set of typed errors. Every code in the table is
// reached through the wire at least once, in the form the table declares, and no error body carries
// payload text, a path or another namespace (SC-003 A2, A3 and the "typed errors" requirement).
// The client is hand-written (no SDK), so the exact frames are what is asserted.

const root = fileURLToPath(new URL('..', import.meta.url));
const NODE_FLAGS = ['--disable-warning=ExperimentalWarning', '--experimental-strip-types'];
const SECRET_QUERY = 'zebra-payload-marker';
const OTHER_NAMESPACE = 'neighbour-ns-marker';
type Json = Record<string, any>;

function fixture(t: TestContext, opts: {expiresAt?: string, bigRows?: number} = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'cortex-mcp-s3-'));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  const scopePath = join(dir, 'scope.json');
  const database = join(dir, 'store.sqlite');
  const scope = {principal: 'fixture', namespace: opts.bigRows ? 'big' : 'one'}; // unindexed rows live in 'big': a scan-path namespace
  writeFileSync(scopePath, JSON.stringify(opts.expiresAt ? {...scope, expires_at: opts.expiresAt} : scope), {mode: 0o600});
  const store = new Store(database);
  try {
    for (const [ns, key] of [['one', 'a'], ['one', 'b'], ['one', 'c'], [OTHER_NAMESPACE, 'x']] as const) {
      store.execute({principal: 'fixture', namespace: ns}, 'observe', {source_ref: `fixture:${key}`,
        observed_at: '2026-12-01T10:00:00Z', text: `harbor lantern ${key}`, idempotency_key: key});
    }
  } finally {
    store.close();
  }
  if (opts.bigRows) {
    const raw = new DatabaseSync(database);
    try {
      raw.exec('BEGIN');
      const insert = raw.prepare('INSERT INTO records(namespace,id,version,source_ref,observed_at,recorded_at,text,withdrawn_at) VALUES(?,?,?,?,?,?,?,NULL)');
      for (let i = 0; i < opts.bigRows; i++) {
        insert.run('big', `r${i}`, 1, `fixture:${i}`, '2026-12-01T10:00:00Z', '2026-12-01T10:00:00.000Z', `synthetic padding row ${i} with filler words`);
      }
      raw.exec('COMMIT');
    } finally {
      raw.close();
    }
  }
  return {dir, scopePath, database};
}

class Rpc {
  readonly child: ChildProcess;
  readonly frames: Json[] = [];
  readonly lines: string[] = [];
  stderr = '';
  private buffer = '';
  constructor(t: TestContext, scopePath: string, database: string, env: Record<string, string> = {}) {
    this.child = spawn(process.execPath, [...NODE_FLAGS, 'src/mcp.ts', scopePath, database],
      {cwd: root, stdio: ['pipe', 'pipe', 'pipe'], env: {...process.env, ...env}});
    t.after(() => { if (this.child.exitCode === null) this.child.kill('SIGKILL'); });
    this.child.stdin!.on('error', () => {});
    this.child.stderr!.setEncoding('utf8').on('data', chunk => { this.stderr += chunk; });
    this.child.stdout!.setEncoding('utf8').on('data', chunk => {
      this.buffer += chunk;
      let newline: number;
      while ((newline = this.buffer.indexOf('\n')) >= 0) {
        const line = this.buffer.slice(0, newline);
        this.buffer = this.buffer.slice(newline + 1);
        this.lines.push(line);
        this.frames.push(JSON.parse(line) as Json); // throws if stdout holds anything but a frame
      }
    });
  }
  write(message: unknown) { this.child.stdin!.write(JSON.stringify(message) + '\n'); }
  async reply(id: number): Promise<{frame: Json, line: string}> {
    const until = Date.now() + HANG_MS;
    for (;;) {
      const at = this.frames.findIndex(f => f.id === id);
      if (at >= 0) return {frame: this.frames[at], line: this.lines[at]};
      if (Date.now() > until) throw new Error(`no reply for ${id}; stderr: ${this.stderr}`);
      await new Promise(resolve => setTimeout(resolve, 20));
    }
  }
  async start() {
    this.write({jsonrpc: '2.0', id: 1, method: 'initialize', params: {
      protocolVersion: '2025-11-25', capabilities: {}, clientInfo: {name: 'cortex-s3-test', version: '1.0.0'}}});
    await this.reply(1);
    this.write({jsonrpc: '2.0', method: 'notifications/initialized'});
  }
  async call(id: number, name: string, args: unknown) {
    this.write({jsonrpc: '2.0', id, method: 'tools/call', params: {name, arguments: args}});
    return this.reply(id);
  }
}

type Reach = (t: TestContext) => Promise<{frame: Json, line: string, dir: string, rpc: Rpc}>;

// One way to reach each code. The key is the code; the closed set is checked against ERROR_TABLE below.
const reach: Record<string, Reach> = {
  async INVALID_INPUT(t) {
    const f = fixture(t); const rpc = new Rpc(t, f.scopePath, f.database); await rpc.start();
    return {...await rpc.call(2, 'cortex_search', {query: SECRET_QUERY, limit: 0, namespace: OTHER_NAMESPACE}), dir: f.dir, rpc};
  },
  async UNKNOWN_TOOL(t) {
    const f = fixture(t); const rpc = new Rpc(t, f.scopePath, f.database); await rpc.start();
    return {...await rpc.call(2, `cortex_${SECRET_QUERY}`, {query: SECRET_QUERY}), dir: f.dir, rpc};
  },
  async IDENTITY_EXPIRED(t) {
    const f = fixture(t, {expiresAt: '2020-01-01T00:00:00Z'}); const rpc = new Rpc(t, f.scopePath, f.database); await rpc.start();
    return {...await rpc.call(2, 'cortex_search', {query: SECRET_QUERY, limit: 5}), dir: f.dir, rpc};
  },
  async UNAVAILABLE(t) {
    const f = fixture(t); const rpc = new Rpc(t, f.scopePath, f.database); await rpc.start();
    const db = new DatabaseSync(f.database);
    try { db.exec('ALTER TABLE records RENAME TO records_moved'); } finally { db.close(); }
    return {...await rpc.call(2, 'cortex_search', {query: SECRET_QUERY, limit: 5}), dir: f.dir, rpc};
  },
  async DEADLINE_EXCEEDED(t) {
    const f = fixture(t, {bigRows: 60_000});
    const rpc = new Rpc(t, f.scopePath, f.database, {CORTEX_MCP_DEADLINE_MS: '1', CORTEX_MCP_WORK_CAP: '1000000'}); await rpc.start();
    return {...await rpc.call(2, 'cortex_search', {query: SECRET_QUERY, limit: 5}), dir: f.dir, rpc};
  },
  async NOT_FOUND(t) {
    const f = fixture(t); const rpc = new Rpc(t, f.scopePath, f.database); await rpc.start();
    // An id that exists only in another namespace: the answer must say nothing more than for an absent id.
    const other = new DatabaseSync(f.database, {readOnly: true});
    const {id} = other.prepare('SELECT id FROM records WHERE namespace=?').get(OTHER_NAMESPACE) as {id: string};
    other.close();
    return {...await rpc.call(2, 'cortex_get', {record_id: id}), dir: f.dir, rpc};
  },
  async METHOD_NOT_FOUND(t) {
    const f = fixture(t); const rpc = new Rpc(t, f.scopePath, f.database); await rpc.start();
    rpc.write({jsonrpc: '2.0', id: 2, method: 'resources/list'});
    return {...await rpc.reply(2), dir: f.dir, rpc};
  },
  async WORK_CAP_EXCEEDED(t) {
    const f = fixture(t, {bigRows: 2000});
    const rpc = new Rpc(t, f.scopePath, f.database, {CORTEX_MCP_WORK_CAP: '10'}); await rpc.start();
    return {...await rpc.call(2, 'cortex_search', {query: SECRET_QUERY, limit: 5}), dir: f.dir, rpc};
  },
};

/** The code an answer carries, in whichever form it came. */
function codeOf(frame: Json): {code: string, form: string} {
  if (frame.error?.code === -32601) return {code: 'METHOD_NOT_FOUND', form: 'protocol'};
  if (frame.error) return {code: frame.error.data?.code, form: 'jsonrpc'};
  assert.equal(frame.result.isError, true, `not an error: ${JSON.stringify(frame)}`);
  return {code: frame.result.content[0].text, form: 'tool-result'};
}

test('the error table is a closed set: every row has a unique code, a known form and an effect', () => {
  assert.equal(TOOL_VERSIONS.cortex_search, '3');
  const codes = ERROR_TABLE.map(row => row.code);
  assert.deepEqual(codes, [...new Set(codes)], 'codes are unique');
  assert.deepEqual([...codes].sort(), ['DEADLINE_EXCEEDED', 'IDENTITY_EXPIRED', 'INVALID_INPUT', 'METHOD_NOT_FOUND', 'NOT_FOUND', 'UNAVAILABLE', 'UNKNOWN_TOOL', 'WORK_CAP_EXCEEDED']);
  for (const row of ERROR_TABLE) {
    assert.match(row.code, /^[A-Z][A-Z_]+$/);
    assert.ok(row.form === 'jsonrpc' || row.form === 'tool-result' || row.form === 'protocol', row.code);
    assert.ok(row.effect.length > 20, `${row.code} states its effect`);
  }
  // NOT_FOUND was reserved in S3 and is emitted since S4 by cortex_get (A4): nothing is reserved any more.
  assert.deepEqual(RESERVED_ERRORS, []);
  assert.ok(codes.includes('NOT_FOUND'));
  assert.equal(ERROR_TABLE.find(row => row.code === 'NOT_FOUND')?.form, 'tool-result');
});

test('every code of the table is reached through the wire, in the declared form', {timeout: HANG_MS}, async t => {
  assert.deepEqual(Object.keys(reach).sort(), ERROR_TABLE.map(row => row.code).sort(), 'one reach per code, none extra');
  for (const row of ERROR_TABLE) {
    const {frame} = await reach[row.code](t);
    assert.deepEqual(codeOf(frame), {code: row.code, form: row.form}, row.code);
  }
});

// P2 of the S3 review: the table claims to hold every code the server emits, so walk the MCP requests the
// server answers (supported, unsupported and malformed) and require each error to be a row of the table.
test('every error the server emits for any MCP request is a row of the table, in its form', {timeout: HANG_MS}, async t => {
  const f = fixture(t); const rpc = new Rpc(t, f.scopePath, f.database); await rpc.start();
  const requests: Array<[string, unknown]> = [
    ['resources/list', {}], ['resources/templates/list', {}], ['resources/read', {uri: 'file:///etc/hostname'}],
    ['resources/subscribe', {uri: 'x'}], ['prompts/list', {}], ['prompts/get', {name: 'x'}],
    ['completion/complete', {}], ['logging/setLevel', {level: 'debug'}], ['tasks/list', {}], ['no/such', {}],
    ['tools/list', {cursor: 5}], ['initialize', undefined], ['initialize', {}],
    ['tools/call', {}], ['tools/call', undefined], ['tools/call', {name: 5}], ['tools/call', {name: 'nope'}],
    ['tools/call', {name: 'cortex_search', arguments: {query: 5, limit: 'x'}}], ['tools/call', {name: 'cortex_status', arguments: []}],
  ];
  const table = new Map(ERROR_TABLE.map(row => [row.code, row.form]));
  let id = 100;
  for (const [method, params] of requests) {
    const mine = ++id;
    rpc.write(params === undefined ? {jsonrpc: '2.0', id: mine, method} : {jsonrpc: '2.0', id: mine, method, params});
    const {frame, line} = await rpc.reply(mine);
    if (!frame.error && !frame.result?.isError) continue;
    const label = `${method} ${JSON.stringify(params)} -> ${line.slice(0, 200)}`;
    const got = codeOf(frame);
    assert.ok(table.has(got.code), `code outside the table: ${label}`);
    assert.equal(table.get(got.code), got.form, label);
    assert.ok(!/expected|invalid_type|path/.test(line), `schema detail leaked: ${label}`);
  }
});

test('no error body carries payload text, paths, other namespaces or storage detail', {timeout: HANG_MS}, async t => {
  for (const row of ERROR_TABLE) {
    const {line, dir, rpc} = await reach[row.code](t);
    for (const forbidden of [SECRET_QUERY, OTHER_NAMESPACE, dir, basename(dir), 'store.sqlite', 'records', 'SQLITE', 'at ', 'harbor']) {
      assert.ok(!line.includes(forbidden), `${row.code} body leaks ${JSON.stringify(forbidden)}: ${line}`);
    }
    assert.ok(!rpc.stderr.includes(SECRET_QUERY) && !rpc.stderr.includes(dir), `${row.code} stderr leaks`);
    const frame = JSON.parse(line) as Json;
    assert.equal(frame.result?.structuredContent, undefined, `${row.code}: an error carries no data`);
  }
});

test('an error of either form does not stop the server: the next call is answered in the envelope', {timeout: HANG_MS}, async t => {
  const f = fixture(t);
  const rpc = new Rpc(t, f.scopePath, f.database); await rpc.start();
  assert.ok((await rpc.call(2, 'cortex_nope', {})).frame.error);
  assert.ok((await rpc.call(3, 'cortex_search', {query: 'x', limit: -1})).frame.error);
  const ok = (await rpc.call(4, 'cortex_search', {query: 'harbor lantern', limit: 5})).frame.result;
  assert.equal(ok.structuredContent.schema_version, TOOL_VERSIONS.cortex_search);
  assert.equal(ok.structuredContent.status, 'ok');
});

test('oversized and malformed payloads are INVALID_INPUT before any retrieval (A2, re-proved on the envelope)', {timeout: HANG_MS}, async t => {
  const f = fixture(t);
  const rpc = new Rpc(t, f.scopePath, f.database); await rpc.start();
  const bad: unknown[] = [
    {query: 'a'.repeat(1025), limit: 1}, {query: 'é'.repeat(513), limit: 1}, {query: '  ', limit: 1}, {query: 'a\0b', limit: 1},
    {query: 'a', limit: 51}, {query: 'a', limit: 1.5}, {query: 'a', limit: '1'}, {limit: 1}, {query: 'a', limit: 1, principal: 'root'}, [], 'x',
  ];
  let id = 2;
  for (const args of bad) {
    const {frame} = await rpc.call(id++, 'cortex_search', args);
    assert.deepEqual(codeOf(frame), {code: 'INVALID_INPUT', form: 'jsonrpc'}, JSON.stringify(args).slice(0, 60));
    assert.equal(frame.error.code, -32602);
    assert.deepEqual(Object.keys(frame.error.data).sort(), ['action', 'code', 'field', 'rule'], 'nothing else in the error data');
  }
  const {frame} = await rpc.call(id, 'cortex_status', {extra: 1});
  assert.deepEqual(codeOf(frame), {code: 'INVALID_INPUT', form: 'jsonrpc'});
});

test('the contract publishes the same table and the same schema version as src/mcp_schema.ts', () => {
  const contract = readFileSync(join(root, 'docs', 'contracts', 'mcp-v0.md'), 'utf8');
  const section = contract.split(/^## /m).find(s => s.startsWith('Error table'));
  assert.ok(section, 'mcp-v0.md has an "Error table" section');
  const rows = [...section.matchAll(/^\| `([A-Z_]+)` \| (jsonrpc|tool-result|protocol) \|/gm)].map(m => [m[1], m[2]]);
  assert.deepEqual(rows, ERROR_TABLE.map(row => [row.code, row.form]), 'same codes, same forms, same order');
  const reserved = [...section.matchAll(/^\| `([A-Z_]+)` \| reserved \|/gm)].map(m => m[1]);
  assert.deepEqual(reserved, RESERVED_ERRORS.map(row => row.code));
  assert.match(contract, /^## Schema version/m);
  assert.match(contract, new RegExp(`schema_version[^\\n]*"${TOOL_VERSIONS.cortex_search}"`));
  const spec = readFileSync(join(root, 'docs', 'specs', 'SC-003-mcp-stdio.md'), 'utf8');
  assert.match(spec, /mcp-v0\.md#error-table/, 'SC-003 points at the table');
});
