import { HANG_MS } from './support/hang.ts';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test, type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { ElicitRequestSchema } from '@modelcontextprotocol/sdk/types.js';

// SC-006 annex A7 and docs/contracts/location-v1.md: one default memory per person. Synthetic data only. Every
// process here gets a home, a data directory and a state directory inside its own temporary folder.

const root = fileURLToPath(new URL('..', import.meta.url));
const FLAGS = ['--disable-warning=ExperimentalWarning', '--experimental-strip-types'];
type Json = Record<string, any>;

function fixture(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'cortex-location-'));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  mkdirSync(join(dir, 'user'), {mode: 0o700});
  const env = {...process.env as Record<string, string>, HOME: join(dir, 'user'), XDG_DATA_HOME: join(dir, 'data'),
    XDG_STATE_HOME: join(dir, 'xdg-state'), CORTEX_STATE_DIR: join(dir, 'state'), CORTEX_HOME: ''};
  const home = join(dir, 'data', 'savia-cortex');
  return {dir, env, home, scope: join(home, 'scope.json'), database: join(home, 'cortex.sqlite'),
    proposals: join(home, 'proposals.sqlite')};
}
type Fixture = ReturnType<typeof fixture>;

function cli(f: Fixture, args: string[], input?: unknown, env: Record<string, string> = {}) {
  return spawnSync(process.execPath, [...FLAGS, 'src/cli.ts', ...args], {cwd: root, encoding: 'utf8', timeout: HANG_MS,
    env: {...f.env, ...env}, input: input === undefined ? '' : JSON.stringify(input)});
}

function ok(f: Fixture, args: string[], input?: unknown, env: Record<string, string> = {}): Json {
  const run = cli(f, args, input, env);
  assert.equal(run.status, 0, run.stderr);
  return JSON.parse(run.stdout);
}

function install(f: Fixture, ...args: string[]) {
  const run = spawnSync('bash', ['scripts/install_local.sh', ...args], {cwd: root, encoding: 'utf8', env: f.env, timeout: HANG_MS});
  assert.equal(run.status, 0, run.stderr);
  return run;
}
const create = (f: Fixture) => install(f, '--principal', 'terminal-example', '--namespace', 'work');

/** Every entry under the temporary folder, with what would change if something had written there. */
function tree(dir: string): string[] {
  return readdirSync(dir).sort().flatMap(name => {
    const path = join(dir, name);
    const info = lstatSync(path);
    const digest = info.isFile() ? createHash('sha256').update(readFileSync(path)).digest('hex') : '';
    return [`${path} ${info.mode} ${info.mtimeMs} ${digest}`, ...info.isDirectory() ? tree(path) : []];
  });
}

const note = (key: string, text: string) =>
  ({source_ref: `synthetic:${key}`, observed_at: '2026-12-27T00:00:00Z', text, idempotency_key: key});

// --- C1 ---

test('C1: where says where the default memory is and whether it exists, and only looks', t => {
  const f = fixture(t);
  const before = tree(f.dir);
  const reply = ok(f, ['where']);
  assert.deepEqual(tree(f.dir), before);
  const file = (path: string) => ({path, exists: false});
  const mirror = reply.mirror.path as string;
  assert.ok(mirror.startsWith(join(f.dir, 'state', 'withdrawn') + '/'), mirror);
  assert.deepEqual(reply, {schema_version: 1, exists: false, home: f.home, home_from: 'XDG', identity: file(f.scope),
    database: file(f.database), ledger: file(`${f.database}.withdrawn`), mirror: file(mirror),
    key: file(join(f.dir, 'state', 'withdrawal.key')), proposals: file(f.proposals)});

  create(f);
  ok(f, ['observe', f.scope, f.database], note('a', 'synthetic greenhouse'));
  const held = tree(f.dir);
  const after = ok(f, ['where']);
  assert.deepEqual(tree(f.dir), held);
  assert.equal(after.exists, true);
  assert.equal(after.identity.exists, true);
  assert.equal(after.database.exists, true);
});

test('C1: CORTEX_HOME if it is an absolute path, else the XDG data directory', t => {
  const f = fixture(t);
  const where = (env: Record<string, string>) => {
    const {home, home_from} = ok(f, ['where'], undefined, env);
    return [home, home_from];
  };
  const chosen = join(f.dir, 'chosen');
  assert.deepEqual(where({CORTEX_HOME: chosen}), [chosen, 'CORTEX_HOME']);
  assert.deepEqual(where({CORTEX_HOME: 'relative/home'}), [f.home, 'XDG']);
  const shared = join(f.dir, 'user', '.local', 'share', 'savia-cortex');
  assert.deepEqual(where({XDG_DATA_HOME: 'relative/data'}), [shared, 'XDG']);
  assert.deepEqual(where({XDG_DATA_HOME: ''}), [shared, 'XDG']);
  // No absolute directory at all would make the memory depend on where each program was started.
  const lost = cli(f, ['where'], undefined, {XDG_DATA_HOME: '', HOME: 'relative'});
  assert.equal(lost.status, 1);
  assert.match(JSON.parse(lost.stderr).detail, /^NO_DEFAULT_LOCATION: /);
  assert.equal(cli(f, ['where', 'extra']).status, 2);
});

// --- C2 ---

const COMMANDS: string[][] = [['observe'], ['search'], ['find'], ['revoke'], ['export'], ['restore'], ['batch'], ['status'],
  ['read'], ['check'], ['proposals', 'list']];

test('C2: without a default memory --default says how to create one and creates none', {timeout: HANG_MS}, t => {
  const f = fixture(t);
  const before = tree(f.dir);
  for (const command of COMMANDS) {
    const run = cli(f, [...command, '--default'], {});
    assert.equal(run.status, 1, `${command.join(' ')}: ${run.stderr}`);
    assert.equal(run.stdout, '');
    const reply = JSON.parse(run.stderr.split('\n')[0]!);
    assert.equal(reply.error, 'UNAVAILABLE', command.join(' '));
    assert.match(reply.detail, /^NO_DEFAULT_MEMORY: .*scripts\/install_local\.sh --principal/);
  }
  for (const args of [['--default'], ['--default', '--proposals'], ['--default', '--proposals', '--form']]) {
    const run = spawnSync(process.execPath, [...FLAGS, 'src/mcp.ts', ...args],
      {cwd: root, encoding: 'utf8', env: f.env, input: '', timeout: HANG_MS});
    assert.equal(run.status, 1, run.stderr);
    assert.match(run.stderr, /NO_DEFAULT_MEMORY: .*scripts\/install_local\.sh/);
  }
  assert.deepEqual(tree(f.dir), before);
});

async function connect(t: TestContext, f: Fixture, args: string[], answer?: string) {
  const client = new Client({name: 'cortex-location-test', version: '1.0.0'}, {capabilities: answer ? {elicitation: {}} : {}});
  if (answer) client.setRequestHandler(ElicitRequestSchema, async () => ({action: 'accept', content: {decision: answer}}));
  const transport = new StdioClientTransport({command: process.execPath, cwd: root, stderr: 'pipe',
    args: [...FLAGS, 'src/mcp.ts', ...args], env: f.env});
  transport.stderr?.on('data', () => {});
  await client.connect(transport);
  t.after(() => client.close());
  const {tools} = await client.listTools();
  const call = async (name: string, input: Json): Promise<Json> => {
    const result = await client.callTool({name, arguments: input}) as Json;
    assert.notEqual(result.isError, true, JSON.stringify(result));
    return result.structuredContent.data;
  };
  return {call, tools: tools.map(tool => tool.name)};
}

test('C2: every command takes --default in place of the two paths', {timeout: HANG_MS}, t => {
  const f = fixture(t);
  create(f);
  const {record_id} = ok(f, ['observe', '--default'], note('a', 'synthetic greenhouse'));
  const ids = (reply: Json) => reply.hits.map((hit: Json) => hit.record_id);
  // The same file, whichever way it is named.
  assert.deepEqual(ids(ok(f, ['search', f.scope, f.database], {query: 'greenhouse', limit: 5})), [record_id]);
  assert.deepEqual(ids(ok(f, ['search', '--default'], {query: 'greenhouse', limit: 5})), [record_id]);
  assert.deepEqual(ids(ok(f, ['find', '--default'], {query: 'greenhouse', limit: 5})), [record_id]);
  assert.equal(ok(f, ['status', '--default'], {}).backup.records, 1);
  assert.equal(ok(f, ['check', '--default']).healthy, true);
  assert.equal(ok(f, ['check', '--default', '--repair-index']).healthy, true);
  const read = ok(f, ['read', '--default'], {schema_version: 1, steps: [{op: 'get', record_ids: [record_id]}]});
  assert.equal(read.steps[0].records[0].text, 'synthetic greenhouse');
  const batch = ok(f, ['batch', '--default'], {schema_version: 1, observe: [note('b', 'synthetic orchard')]});
  assert.equal(batch.observe.length, 1);
  const bundle = ok(f, ['export', '--default'], {});
  ok(f, ['revoke', '--default'], {record_id, expected_version: 1, reason: 'synthetic', idempotency_key: 'gone'});
  assert.deepEqual(ids(ok(f, ['search', '--default'], {query: 'greenhouse', limit: 5})), []);
  assert.equal(cli(f, ['restore', '--default'], bundle).status, 1, 'restore keeps its own rules: the target is not empty');

  // Arguments after --default are still checked, and --default is not a path in any other place.
  assert.equal(cli(f, ['search', '--default', 'extra'], {}).status, 2);
  assert.equal(cli(f, ['search', f.scope, '--default'], {}).status, 2);
});

test('C2: the MCP server takes --default, and with --proposals the queue of the default memory', {timeout: HANG_MS}, async t => {
  const f = fixture(t);
  create(f);
  ok(f, ['observe', '--default'], note('a', 'synthetic greenhouse'));
  const reading = await connect(t, f, ['--default']);
  assert.equal((await reading.call('cortex_search', {query: 'greenhouse'})).hits.length, 1);
  assert.ok(!reading.tools.includes('cortex_propose_observe'));
  assert.equal(existsSync(f.proposals), false);

  const proposing = await connect(t, f, ['--default', '--proposals']);
  const made = await proposing.call('cortex_propose_observe', {text: 'synthetic orchard'});
  assert.equal(made.state, 'PENDING');
  const listed = ok(f, ['proposals', 'list', '--default', '--json']);
  assert.deepEqual(listed.proposals.map((entry: Json) => entry.proposal_id), [made.proposal_id]);
  // With --default the queue is not named: a path after --proposals is a usage error.
  const extra = spawnSync(process.execPath, [...FLAGS, 'src/mcp.ts', '--default', '--proposals', join(f.dir, 'other.sqlite')],
    {cwd: root, encoding: 'utf8', env: f.env, input: '', timeout: HANG_MS});
  assert.equal(extra.status, 2);
  assert.equal(existsSync(join(f.dir, 'other.sqlite')), false);
});

test('C2: restore --default ends what was waiting in the default queue', {timeout: HANG_MS}, async t => {
  const f = fixture(t);
  create(f);
  ok(f, ['observe', '--default'], note('a', 'synthetic greenhouse'));
  const bundle = ok(f, ['export', '--default'], {});
  const s = await connect(t, f, ['--default', '--proposals']);
  const made = await s.call('cortex_propose_observe', {text: 'synthetic orchard'});
  // The database is lost: its ledger stays, so it is said to be lost and not taken for a memory never made.
  for (const suffix of ['', '-wal', '-shm']) rmSync(f.database + suffix, {force: true});
  const lost = cli(f, ['search', '--default'], {query: 'greenhouse', limit: 5});
  assert.match(JSON.parse(lost.stderr).detail, /^DATABASE_MISSING: /);
  assert.equal(existsSync(f.database), false);
  const watermark = bundle.watermark as string | undefined;
  // An empty CORTEX_PROPOSALS_DB names no queue, so the default one is still the queue.
  const env = {CORTEX_PROPOSALS_DB: '', ...watermark ? {CORTEX_WITHDRAWAL_WATERMARK: watermark} : {}};
  assert.deepEqual(ok(f, ['restore', '--default'], bundle, env), {restored: 1});
  const [entry] = ok(f, ['proposals', 'list', '--default', '--all', '--json']).proposals;
  assert.deepEqual([entry.proposal_id, entry.state], [made.proposal_id, 'FAILED']);
});

// --- C4 ---

test('C4: a terminal consumer and an MCP consumer share one memory, and each note says door and identity',
  {timeout: HANG_MS}, async t => {
    const f = fixture(t);
    create(f);
    // The second consumer has its own identity in the same namespace and asks Cortex where the memory is.
    const where = ok(f, ['where']);
    const other = join(f.dir, 'assistant.json');
    writeFileSync(other, JSON.stringify({principal: 'assistant-example', namespace: 'work'}), {mode: 0o600});
    const assistant = await connect(t, f, [other, where.database.path, '--proposals', where.proposals.path, '--form'], 'guardar');

    const typed = ok(f, ['observe', '--default'], note('a', 'The invented release is frozen on Fridays.')).record_id as string;
    const made = await assistant.call('cortex_propose_observe', {text: 'The invented release notes go in English.', kind: 'rule'});
    assert.equal(made.approval.state, 'ACCEPTED');
    const spoken = made.approval.record_id as string;
    const who = {[typed]: ['direct', 'terminal-example'], [spoken]: ['form', 'assistant-example']};
    const both = [typed, spoken].sort();
    const start = {op: 'start', project: 'demo', kinds: ['rule'], max_bytes: 4096};

    // The terminal searches, reads and starts.
    const found = ok(f, ['search', '--default'], {query: 'invented release', limit: 5});
    assert.deepEqual(found.hits.map((hit: Json) => hit.record_id).sort(), both);
    const read = ok(f, ['read', '--default'], {schema_version: 1, steps: [{op: 'get', record_ids: both}, start]});
    assert.deepEqual(read.steps[1].notes.map((entry: Json) => entry.record_id).sort(), both);
    for (const record of read.steps[0].records) {
      assert.deepEqual([record.entered_via, record.principal], who[record.record_id as string]);
    }

    // The assistant searches and reads over MCP, and starts with `cortex read` and its own identity.
    const hits = await assistant.call('cortex_search', {query: 'invented release'});
    assert.deepEqual(hits.hits.map((hit: Json) => hit.record_id).sort(), both);
    for (const record_id of both) {
      const record = await assistant.call('cortex_get', {record_id});
      assert.deepEqual([record.entered_via, record.principal], who[record_id]);
    }
    const started = ok(f, ['read', other, where.database.path], {schema_version: 1, steps: [start]});
    assert.deepEqual(started.steps[0].notes.map((entry: Json) => entry.record_id).sort(), both);
  });

const observing = (f: Fixture, input: unknown) => new Promise<{status: number | null; stderr: string}>(done => {
  const child = spawn(process.execPath, [...FLAGS, 'src/cli.ts', 'observe', '--default'], {cwd: root, env: f.env});
  let stderr = '';
  child.stderr.on('data', chunk => { stderr += chunk; });
  child.stdout.resume();
  child.on('close', status => done({status, stderr}));
  child.stdin.end(JSON.stringify(input));
});

test('C4: two writes at once are both kept; one that meets a busy database says so and is kept when repeated',
  {timeout: HANG_MS}, async t => {
    const f = fixture(t);
    create(f);
    const count = () => ok(f, ['status', '--default'], {}).backup.records as number;
    const writes = await Promise.all([observing(f, note('a', 'first synthetic')), observing(f, note('b', 'second synthetic'))]);
    assert.deepEqual(writes.map(write => write.status), [0, 0], writes.map(write => write.stderr).join(''));
    assert.equal(count(), 2);

    const holder = new DatabaseSync(f.database);
    let refused;
    try {
      holder.exec('BEGIN IMMEDIATE');
      refused = await observing(f, note('c', 'third synthetic'));
    } finally {
      holder.close();
    }
    assert.equal(refused.status, 1);
    assert.match(JSON.parse(refused.stderr).detail, /^DATABASE_BUSY: /);
    assert.equal((await observing(f, note('c', 'third synthetic'))).status, 0);
    assert.equal(count(), 3);
  });

// --- C5 ---

const doc = (path: string) => readFileSync(join(root, path), 'utf8').replace(/\s+/g, ' ');

test('C5: the annex and the guide say that the default memory does not separate confidentiality levels', () => {
  for (const path of ['docs/specs/SC-006-A7-default-location.md', 'docs/guides/local-claude-code.md']) {
    const text = doc(path);
    assert.match(text, /does not separate confidentiality levels/, path);
    assert.match(text, /every connected consumer can read all of it/, path);
    assert.match(text, /only for work data/, path);
    assert.match(text, /another database with explicit paths/, path);
  }
  assert.match(doc('docs/specs/SC-006-A7-default-location.md'), /Status: PROPOSED/);
});

test('C5: location-v1 promises the fields that where prints and the --default argument', t => {
  const f = fixture(t);
  const contract = doc('docs/contracts/location-v1.md');
  const reply = ok(f, ['where']);
  for (const key of Object.keys(reply)) assert.ok(contract.includes(`\`${key}\``), key);
  for (const word of ['cortex where', '--default', 'CORTEX_HOME', 'XDG_DATA_HOME', 'NO_DEFAULT_MEMORY', 'NO_DEFAULT_LOCATION']) {
    assert.ok(contract.includes(word), word);
  }
});
