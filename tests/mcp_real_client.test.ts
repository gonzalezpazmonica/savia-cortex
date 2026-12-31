import { HANG_MS } from './support/hang.ts';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test, type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import { Store } from '../src/store.ts';
import {advice} from '../src/mcp_schema.ts';

// G2 slice S1 (docs/plans/g2-mcp-stdio.md): SC-003 A1 and A5 observed through a
// client the repository did not write, the command-line mode of
// @modelcontextprotocol/inspector, pinned in package.json. One process per
// request: the client connects, sends initialize, runs one method, exits.
// Honest limit: the inspector's client is built on the TypeScript MCP SDK, the
// same library the server uses, so it is a third-party program but not a
// second protocol implementation. tests/mcp_independent_client.test.ts is the
// one that avoids the SDK, and it is written in this repository.

const root = fileURLToPath(new URL('..', import.meta.url));
const CLIENT_PACKAGE = '@modelcontextprotocol/inspector';
const CLIENT_VERSION = '1.0.8';
const CLIENT_BIN = join(root, 'node_modules', CLIENT_PACKAGE, 'cli', 'build', 'cli.js');
const PHRASE = 'harbor lantern';
const ALLOWED_TOOLS = ['cortex_context', 'cortex_explain', 'cortex_find', 'cortex_get', 'cortex_history', 'cortex_search', 'cortex_status', 'cortex_usable'];

type Json = Record<string, unknown>;
type Run = {code: number | null, stdout: string, stderr: string};

function fixture(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'cortex-real-client-'));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  const scopePath = join(dir, 'scope.json');
  const database = join(dir, 'store.sqlite');
  writeFileSync(scopePath, JSON.stringify({principal: 'fixture', namespace: 'alpha'}), {mode: 0o600});
  const store = new Store(database);
  try {
    const observe = (namespace: string, key: string, text: string) =>
      store.execute({principal: 'fixture', namespace}, 'observe', {
        source_ref: `fixture:${key}`, observed_at: '2026-11-30T10:00:00Z', text, idempotency_key: key,
      }) as {record_id: string};
    return {
      dir, scopePath, database,
      own: observe('alpha', 'alpha-own', `${PHRASE} kept in alpha`).record_id,
      foreign: observe('beta', 'beta-foreign', `${PHRASE} kept in beta`).record_id,
    };
  } finally {
    store.close();
  }
}

/** Runs the third-party client against a fresh server process, one method per run. */
function client(scopePath: string, database: string, ...method: string[]) {
  return launch(['src/mcp.ts', scopePath, database], method);
}

/** Same, with S2 limits in the environment (the client forwards its whole environment to the server). */
function limitedClient(env: Record<string, string>, scopePath: string, database: string, ...method: string[]) {
  return launch(['src/mcp.ts', scopePath, database], method, env);
}

/** Same, with a tee in front of the server that copies the server's stdout to `log`. */
function teedClient(log: string, scopePath: string, database: string, ...method: string[]) {
  return launch(['tests/mcp_tee_server.ts', log, scopePath, database], method);
}

function launch(server: string[], method: string[], env: Record<string, string> = {}) {
  const child = spawn(process.execPath, [CLIENT_BIN, '--cli', process.execPath,
    '--disable-warning=ExperimentalWarning', '--experimental-strip-types', ...server, ...method],
  {cwd: root, stdio: ['ignore', 'pipe', 'pipe'], env: {...process.env, ...env}});
  const timer = setTimeout(() => child.kill('SIGKILL'), HANG_MS);
  let stdout = '';
  let stderr = '';
  child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk; });
  child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
  return new Promise<Run>((resolve, reject) => {
    child.once('error', reject);
    child.once('close', code => { clearTimeout(timer); resolve({code, stdout, stderr}); });
  });
}

const json = (run: Run) => {
  assert.equal(run.code, 0, `client exited ${run.code}: ${run.stderr}`);
  return JSON.parse(run.stdout) as Json;
};
const call = (name: string, args: Record<string, string | number>) =>
  ['--method', 'tools/call', '--tool-name', name, ...Object.entries(args).flatMap(([k, v]) => ['--tool-arg', `${k}=${v}`])];

test('the third-party client is pinned to an exact version, with a lockfile entry and a license that was read', () => {
  const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as {devDependencies?: Json, dependencies?: Json};
  assert.equal(pkg.devDependencies?.[CLIENT_PACKAGE], CLIENT_VERSION, 'devDependency must be an exact version');
  assert.equal(pkg.dependencies?.[CLIENT_PACKAGE], undefined, 'the client must not be a runtime dependency');
  const lock = JSON.parse(readFileSync(join(root, 'package-lock.json'), 'utf8')) as {packages: Record<string, Json>};
  const entry = lock.packages[`node_modules/${CLIENT_PACKAGE}`];
  assert.equal(entry?.version, CLIENT_VERSION);
  assert.equal(entry?.dev, true);
  assert.match(String(entry?.integrity), /^sha512-/);
  const installed = JSON.parse(readFileSync(join(root, 'node_modules', CLIENT_PACKAGE, 'package.json'), 'utf8')) as Json;
  assert.equal(installed.version, CLIENT_VERSION);
  // package.json says "SEE LICENSE IN LICENSE": the file is what governs. It is Apache-2.0 plus MIT, both
  // permissive and compatible with this MIT repository (docs/specs/SC-003-mcp-stdio.md compatibility record).
  const license = readFileSync(join(root, 'node_modules', CLIENT_PACKAGE, 'LICENSE'), 'utf8');
  assert.match(license, /Apache License\s+Version 2\.0/);
  assert.match(license, /^MIT License$/m);
  assert.doesNotMatch(license, /\b(GPL|AGPL|SSPL|Commons Clause)\b/i);
});

test('A1: a third-party client initializes, discovers exactly the allowed tools and reads in scope', {timeout: HANG_MS}, async t => {
  const {scopePath, database, own, foreign} = fixture(t);

  const list = json(await client(scopePath, database, '--method', 'tools/list')) as {tools: Array<{name: string, inputSchema: Json, annotations?: Json}>};
  assert.deepEqual(list.tools.map(tool => tool.name).sort(), ALLOWED_TOOLS, 'tool list must equal the allow-list');
  for (const tool of list.tools) {
    assert.equal(tool.inputSchema.additionalProperties, false, `${tool.name} input schema must be closed`);
    assert.equal(tool.annotations?.readOnlyHint, true, `${tool.name} must be read-only`);
    assert.doesNotMatch(Object.keys(tool.inputSchema.properties as Json).join(' '), /namespace|principal|path|file|url|sql|command|shell/i,
      `${tool.name} must not take identity, filesystem, URL, SQL or shell arguments`);
  }

  const status = json(await client(scopePath, database, ...call('cortex_status', {}))) as {structuredContent: Json};
  assert.deepEqual(status.structuredContent.data,
    {status: 'ready', mode: 'reference-read-only', can_propose: false, records: 1, pending: null, version: '0.1.0-preview'});

  const search = json(await client(scopePath, database, ...call('cortex_search', {query: PHRASE, limit: 5}))) as
    {structuredContent: {data: {hits: Array<{record_id: string}>, truncated: boolean}}};
  assert.deepEqual(search.structuredContent.data.hits.map(hit => hit.record_id), [own]);
  assert.equal(search.structuredContent.data.truncated, false);
  assert.ok(!JSON.stringify(search).includes(foreign), 'a record of another namespace must not appear');
});

test('A1: a caller-supplied namespace, an unknown tool and a malformed call are typed InvalidParams through the real client', {timeout: HANG_MS}, async t => {
  const {scopePath, database} = fixture(t);
  const cases: Array<[string, string[]]> = [
    ['forged namespace', call('cortex_search', {query: PHRASE, limit: 5, namespace: 'beta'})],
    ['forged principal', call('cortex_search', {query: PHRASE, limit: 5, principal: 'other'})],
    ['limit out of range', call('cortex_search', {query: PHRASE, limit: 0})],
    ['unknown tool', call('cortex_write', {text: 'x'})],
  ];
  for (const [label, args] of cases) {
    const run = await client(scopePath, database, ...args);
    assert.equal(run.code, 1, label);
    assert.equal(run.stdout, '', `${label}: nothing on stdout when the call is refused`);
    assert.match(run.stderr, /MCP error -32602/, label);
    assert.doesNotMatch(run.stderr, /harbor|beta|alpha|fixture|store\.sqlite|cortex-real-client/i, `${label}: error must not echo data or paths`);
  }
});

test('resources and prompts stay unsupported: MethodNotFound through the real client', {timeout: HANG_MS}, async t => {
  const {scopePath, database} = fixture(t);
  for (const method of ['resources/list', 'prompts/list']) {
    const run = await client(scopePath, database, '--method', method);
    assert.equal(run.code, 1, method);
    assert.equal(run.stdout, '', method);
    assert.match(run.stderr, /MCP error -32601/, method);
  }
});

test('A5: stdout holds only protocol frames, checked on the bytes the server wrote while the real client ran', {timeout: HANG_MS}, async t => {
  const {scopePath, database, dir} = fixture(t);
  const methods = [['--method', 'tools/list'], call('cortex_status', {}), call('cortex_search', {query: PHRASE, limit: 5}),
    call('cortex_search', {query: PHRASE, limit: 0}), ['--method', 'resources/list']];
  const seen = new Set<string>();
  for (const [index, method] of methods.entries()) {
    const log = join(dir, `server-stdout-${index}.log`);
    const run = await teedClient(log, scopePath, database, ...method);
    const refused = index >= 3;
    assert.equal(run.code, refused ? 1 : 0, run.stderr);
    if (!refused) {
      JSON.parse(run.stdout); // throws if the client's stdout holds anything but one document
      assert.ok(run.stdout.trimStart().startsWith('{'), 'no banner or log line before the document');
      assert.doesNotMatch(run.stderr, /Error|ExperimentalWarning|at .*\.ts:\d+/);
    }
    // The client tolerates stray stdout lines, so the server's own bytes are what is checked: every line is one
    // JSON-RPC 2.0 object, and the first reply is the initialize result.
    const lines = readFileSync(log, 'utf8').split('\n');
    assert.equal(lines.pop(), '', 'stdout ends with a newline');
    assert.ok(lines.length >= 2, 'at least the initialize and the method replies');
    for (const line of lines) {
      const frame = JSON.parse(line) as Json;
      assert.equal(frame.jsonrpc, '2.0', line);
      assert.ok('result' in frame || 'error' in frame || typeof frame.method === 'string', line);
    }
    assert.equal((JSON.parse(lines[0]!) as {result: Json}).result.protocolVersion, '2025-11-25');
    // What the client itself sent: initialize first, then notifications/initialized, with its own identity.
    const sent = readFileSync(`${log}.in`, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line) as Json);
    assert.equal(sent[0]!.method, 'initialize');
    const init = sent[0]!.params as {protocolVersion: string, clientInfo: {name: string, version: string}};
    assert.equal(init.protocolVersion, '2025-11-25');
    assert.match(init.clientInfo.name, /inspector/i);
    assert.equal(sent[1]!.method, 'notifications/initialized');
    seen.add(`${init.clientInfo.name} ${init.clientInfo.version}`);
  }
  assert.equal(seen.size, 1, 'one client identity across the runs');
  t.diagnostic(`client identity seen by the server: ${[...seen][0]}`);
});

// Isolated on purpose: this pins a third-party message, not server behavior. If a patch release rewords it,
// only this test breaks, and the fix is to update the pattern here.
test('the pinned v1 client announces its deprecation on stderr, never on stdout', {timeout: HANG_MS}, async t => {
  const {scopePath, database} = fixture(t);
  const run = await client(scopePath, database, '--method', 'tools/list');
  assert.equal(run.code, 0, run.stderr);
  assert.match(run.stderr, /v1 is deprecated/);
  assert.doesNotMatch(run.stdout, /deprecated/);
});

test('the client reads the store read-only: a session leaves the database bytes unchanged', {timeout: HANG_MS}, async t => {
  const {scopePath, database} = fixture(t);
  const before = readFileSync(database);
  json(await client(scopePath, database, ...call('cortex_search', {query: PHRASE, limit: 5})));
  json(await client(scopePath, database, ...call('cortex_status', {})));
  assert.ok(before.equals(readFileSync(database)));
});

test('the SC-003 compatibility record has the real-client row, with its limits and the license reading', () => {
  const spec = readFileSync(join(root, 'docs', 'specs', 'SC-003-mcp-stdio.md'), 'utf8');
  const row = spec.split('\n').find(line => line.startsWith(`| \`${CLIENT_PACKAGE}\` ${CLIENT_VERSION}`));
  assert.ok(row, 'compatibility row missing');
  assert.match(row, /2025-11-25/);
  assert.match(row, /not an independent protocol implementation/);
  assert.match(row, /No cancellation|no cancellation/);
  assert.match(row, /tests\/mcp_real_client\.test\.ts/);
  assert.match(spec, /Apache-2\.0/);
  assert.match(spec, /Savia, Codex, Claude Code and OpenCode remain NOT_TESTED/);
});

test('the SC-003 record quotes the whole license, the audit warnings and the untested Node floor (review P2-1, P2-3, P2-4)', () => {
  const spec = readFileSync(join(root, 'docs', 'specs', 'SC-003-mcp-stdio.md'), 'utf8');
  assert.match(spec, /CC-BY-4\.0/, 'the LICENSE also licenses documentation (except specifications) under CC-BY-4.0');
  assert.match(spec, /npm audit/, 'the advisories the dependency adds are recorded');
  assert.match(spec, /6 high/);
  assert.match(spec, /3 moderate/);
  assert.match(spec, /development only|dev-only|only in development/i);
  assert.match(spec, /Node(\.js)? 22\.16[^\n]*(not run|not been run|NOT_TESTED|pending)/i, 'the declared Node floor was not run with the client');
});

test('the G2 plan no longer calls the inspector a client that is not the server\'s SDK (review P2-2)', () => {
  const plan = readFileSync(join(root, 'docs', 'plans', 'g2-mcp-stdio.md'), 'utf8');
  assert.doesNotMatch(plan, /through a client that is not the server's own SDK/);
  assert.doesNotMatch(plan, /a client that is not the server's SDK\s*\|/);
  assert.doesNotMatch(plan, /Not verified in this cycle \(to be read at the pinned version\)/);
  assert.match(plan, /same (TypeScript )?SDK/i, 'the plan says the inspector shares the server SDK');
  assert.match(plan, /hand-written client[^\n]*(protocol independence|independen)/i, 'A1 independence rests on the hand-written client');
});

test('the client banner is checked on its own, so a patch release that rewords it does not break the A5 test (review P2-5)', () => {
  const source = readFileSync(join(root, 'tests', 'mcp_real_client.test.ts'), 'utf8');
  const a5 = source.slice(source.indexOf("test('A5:"), source.indexOf('// Isolated on purpose'));
  assert.doesNotMatch(a5, /deprecated/, 'the A5 test must not depend on the banner text');
});

// G2 slice S2: limits observed through the third-party client. One method per process, so this client cannot send
// notifications/cancelled; cancellation is covered by tests/mcp_cancellation.test.ts (hand-written client).
function bigFixture(t: TestContext) {
  const base = fixture(t);
  const scopePath = join(base.dir, 'big-scope.json');
  writeFileSync(scopePath, JSON.stringify({principal: 'fixture', namespace: 'big'}), {mode: 0o600});
  const raw = new DatabaseSync(base.database);
  try {
    raw.exec('BEGIN');
    const insert = raw.prepare('INSERT INTO records(namespace,id,version,source_ref,observed_at,recorded_at,text,withdrawn_at) VALUES(?,?,?,?,?,?,?,NULL)');
    for (let i = 0; i < 60_000; i++) {
      insert.run('big', `r${i}`, 1, `fixture:${i}`, '2026-12-01T10:00:00Z', '2026-12-01T10:00:00.000Z', `synthetic padding row ${i} with filler words`);
    }
    raw.exec('COMMIT');
  } finally {
    raw.close();
  }
  return {scopePath, database: base.database};
}

test('S2: through the third-party client a call over the deadline and a call over the work cap are typed tool errors, with no data', {timeout: HANG_MS}, async t => {
  const {scopePath, database} = bigFixture(t);
  const cases: Array<[string, Record<string, string>]> = [
    ['DEADLINE_EXCEEDED', {CORTEX_MCP_DEADLINE_MS: '1', CORTEX_MCP_WORK_CAP: '1000000'}],
    ['WORK_CAP_EXCEEDED', {CORTEX_MCP_WORK_CAP: '1000'}],
  ];
  for (const [code, env] of cases) {
    const run = await limitedClient(env, scopePath, database, ...call('cortex_search', {query: 'zz', limit: 5}));
    const reply = JSON.parse(run.stdout) as {isError?: boolean, structuredContent?: unknown, content: Array<{text: string}>};
    assert.equal(reply.isError, true, `${code}: exit ${run.code}, stderr ${run.stderr}`);
    assert.equal(reply.structuredContent, undefined, `${code}: no partial hits`);
    assert.deepEqual(reply.content.map(c => c.text), [code, advice(code).text]);
    assert.doesNotMatch(run.stdout, /synthetic|big|fixture/);
  }
});

test('S2: the same client gets the unchanged answer under default limits and under limits that are not reached', {timeout: HANG_MS}, async t => {
  const {scopePath, database, own} = fixture(t);
  for (const env of [{}, {CORTEX_MCP_DEADLINE_MS: '30000', CORTEX_MCP_WORK_CAP: '10'}]) {
    const search = json(await limitedClient(env, scopePath, database, ...call('cortex_search', {query: PHRASE, limit: 5}))) as
      {structuredContent: {data: {hits: Array<{record_id: string}>, truncated: boolean}}};
    assert.deepEqual(search.structuredContent.data.hits.map(hit => hit.record_id), [own]);
    assert.equal(search.structuredContent.data.truncated, false);
  }
});

// G2 slice S3: the envelope and the typed errors as a third-party client sees them. No network is involved:
// the client launches the server on stdio (scripts/test_mcp_real_client_offline.sh runs this file in a network namespace).
const VERSIONS: Record<string, string> = {cortex_status: '2', cortex_search: '3', cortex_find: '3', cortex_get: '5', cortex_history: '2', cortex_usable: '2', cortex_context: '2', cortex_explain: '2'};
test('S3: the third-party client reads the versioned envelope and the published output schemas', {timeout: HANG_MS}, async t => {
  const {scopePath, database, own} = fixture(t);
  const list = json(await client(scopePath, database, '--method', 'tools/list')) as {tools: Array<{name: string, outputSchema: Json, _meta?: Json}>};
  for (const tool of list.tools) {
    assert.deepEqual((tool.outputSchema.properties as Json).schema_version, {const: VERSIONS[tool.name]}, tool.name);
    assert.equal(tool._meta?.schema_version, VERSIONS[tool.name], tool.name);
  }
  const status = json(await client(scopePath, database, ...call('cortex_status', {}))) as {structuredContent: Json};
  assert.deepEqual(status.structuredContent, {schema_version: '2', status: 'ok', warnings: [], data: {status: 'ready', mode: 'reference-read-only',
    can_propose: false, records: 1, pending: null, version: '0.1.0-preview'}});
  const search = json(await client(scopePath, database, ...call('cortex_search', {query: PHRASE, limit: 5}))) as {structuredContent: Json};
  assert.equal(search.structuredContent.schema_version, '3');
  assert.deepEqual((search.structuredContent.data as {hits: Array<{record_id: string}>}).hits.map(hit => hit.record_id), [own]);
});

test('S3: through the third-party client, invalid input and an unknown tool are distinct typed denials and echo nothing of the payload', {timeout: HANG_MS}, async t => {
  const {scopePath, database} = fixture(t);
  // The inspector prints the JSON-RPC code and message but not the error's data member, so the typed code in
  // `data` is asserted with the hand-written client (tests/mcp_error_table.test.ts). Here: code and message.
  const cases: Array<[string, string, Record<string, string | number>]> = [
    ['Invalid Cortex tool arguments', 'cortex_search', {query: 'zebra-payload-marker', limit: 0}],
    ['Invalid Cortex tool arguments', 'cortex_search', {query: 'zebra-payload-marker', limit: 1, namespace: 'beta'}],
    ['Unknown Cortex tool', 'cortex_nope', {}],
  ];
  for (const [message, tool, args] of cases) {
    const run = await client(scopePath, database, ...call(tool, args));
    assert.equal(run.code, 1, run.stderr);
    assert.match(run.stdout + run.stderr, new RegExp(`MCP error -32602: MCP error -32602: ${message}[:.][^\\n]*\\n`));
    assert.equal(run.stdout, '', 'a denial writes no result to the client output');
    assert.doesNotMatch(run.stderr, /zebra|beta|store\.sqlite|SQLITE/, `${message}: no payload or path in the answer`);
  }
});

test('S3: through the third-party client an expired identity is a typed tool error with no data', {timeout: HANG_MS}, async t => {
  const {dir, database} = fixture(t);
  const scopePath = join(dir, 'expired-scope.json');
  writeFileSync(scopePath, JSON.stringify({principal: 'fixture', namespace: 'alpha', expires_at: '2020-01-01T00:00:00Z'}), {mode: 0o600});
  const reply = JSON.parse((await client(scopePath, database, ...call('cortex_search', {query: PHRASE, limit: 5}))).stdout) as
    {isError?: boolean, structuredContent?: unknown, content: Array<{text: string}>};
  assert.equal(reply.isError, true);
  assert.equal(reply.structuredContent, undefined);
  assert.deepEqual(reply.content.map(c => c.text), ['IDENTITY_EXPIRED', advice('IDENTITY_EXPIRED').text]);
});

// G2 slice S4: cortex_get and the equal denial as a third-party client sees them. No network is involved.
// The client prints the whole tool result, so the NOT_FOUND text and the absence of any data are observed here.
test('S4: through the third-party client cortex_get returns the own record, in the envelope', {timeout: HANG_MS}, async t => {
  const {scopePath, database, own} = fixture(t);
  const run = json(await client(scopePath, database, ...call('cortex_get', {record_id: own}))) as {structuredContent: Json};
  const body = run.structuredContent as {schema_version: string, status: string, warnings: unknown[], data: Json};
  assert.equal(body.schema_version, '5');
  assert.equal(body.status, 'ok');
  assert.deepEqual(Object.keys(body.data).sort(), ['entered_via', 'kind', 'observed_at', 'principal', 'project', 'record_id', 'recorded_at',
    'source_ref', 'status', 'text', 'version', 'withdrawn_at']);
  assert.equal(body.data.record_id, own);
  assert.equal(body.data.text, `${PHRASE} kept in alpha`);
  const list = json(await client(scopePath, database, '--method', 'tools/list')) as {tools: Array<{name: string, outputSchema: Json}>};
  assert.ok(list.tools.some(tool => tool.name === 'cortex_get'), 'cortex_get is published');
});

test('S4: through the third-party client an absent id and an id of another namespace are the same bytes, with no data', {timeout: HANG_MS}, async t => {
  const {scopePath, database, foreign} = fixture(t);
  const absent = await client(scopePath, database, ...call('cortex_get', {record_id: '00000000-0000-4000-8000-000000000000'}));
  const other = await client(scopePath, database, ...call('cortex_get', {record_id: foreign}));
  assert.equal(absent.code, 0, absent.stderr);
  assert.equal(other.stdout, absent.stdout, 'a foreign id differs from an absent id');
  const reply = JSON.parse(absent.stdout) as {isError?: boolean, structuredContent?: unknown, content: Array<{text: string}>};
  assert.equal(reply.isError, true);
  assert.equal(reply.structuredContent, undefined);
  assert.deepEqual(reply.content.map(c => c.text), ['NOT_FOUND', advice('NOT_FOUND').text]);
  assert.doesNotMatch(other.stdout + other.stderr, /beta|kept in|fixture:/i, 'nothing of the other namespace');
});

test('S4: through the third-party client a forged namespace, a forged principal and a bad id are InvalidParams, and an expired identity is typed', {timeout: HANG_MS}, async t => {
  const {dir, scopePath, database, own} = fixture(t);
  for (const args of [{record_id: own, namespace: 'beta'}, {record_id: own, principal: 'other'}, {record_id: 'a b'}, {record_id: 'x'.repeat(129)}]) {
    const run = await client(scopePath, database, ...call('cortex_get', args));
    assert.equal(run.code, 1, JSON.stringify(args));
    assert.equal(run.stdout, '');
    assert.match(run.stderr, /MCP error -32602: MCP error -32602: Invalid Cortex tool arguments: [^\n]+\n/);
    assert.doesNotMatch(run.stderr, /harbor|beta|alpha|store\.sqlite/i);
  }
  const expired = join(dir, 'expired-scope.json');
  writeFileSync(expired, JSON.stringify({principal: 'fixture', namespace: 'alpha', expires_at: '2020-01-01T00:00:00Z'}), {mode: 0o600});
  const reply = JSON.parse((await client(expired, database, ...call('cortex_get', {record_id: own}))).stdout) as
    {isError?: boolean, structuredContent?: unknown, content: Array<{text: string}>};
  assert.equal(reply.isError, true);
  assert.equal(reply.structuredContent, undefined);
  assert.deepEqual(reply.content.map(c => c.text), ['IDENTITY_EXPIRED', advice('IDENTITY_EXPIRED').text]);
});

// SC-009: cortex_find as a third-party client sees it. No network is involved.
test('SC-009: through the third-party client cortex_find ranks the own record only, in the envelope', {timeout: HANG_MS}, async t => {
  const {scopePath, database, own, foreign} = fixture(t);
  const run = json(await client(scopePath, database, ...call('cortex_find', {query: `where is ${PHRASE}?`, limit: 5}))) as
    {structuredContent: {schema_version: string, data: {outcome: string, hits: Array<{record_id: string}>}}};
  assert.equal(run.structuredContent.schema_version, '3');
  assert.equal(run.structuredContent.data.outcome, 'matches');
  assert.deepEqual(run.structuredContent.data.hits.map(hit => hit.record_id), [own]);
  assert.ok(!JSON.stringify(run).includes(foreign), 'a record of another namespace must not appear');
});
