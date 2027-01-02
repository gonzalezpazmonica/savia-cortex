import { HANG_MS } from './support/hang.ts';
import assert from 'node:assert/strict';
import {advice} from '../src/mcp_schema.ts';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { CallToolResultSchema } from '@modelcontextprotocol/sdk/types.js';
import { identityFrom, isExpired } from '../src/identity.ts';
import { Store } from '../src/store.ts';

const root = fileURLToPath(new URL('..', import.meta.url));
const base = {principal: 'fixture', namespace: 'one'};
const observation = {
  source_ref: 'fixture:one',
  observed_at: '2026-11-28T12:00:00Z',
  text: 'release readiness',
  idempotency_key: 'episode-1',
};

function workdir(t: {after: (fn: () => void) => void}) {
  const dir = mkdtempSync(join(tmpdir(), 'cortex-identity-'));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  return dir;
}

function cli(args: string[], input: string) {
  return spawnSync(process.execPath, [
    '--disable-warning=ExperimentalWarning', '--experimental-strip-types', 'src/cli.ts', ...args,
  ], {cwd: root, input, encoding: 'utf8', timeout: HANG_MS});
}

function digest(path: string) {
  return createHash('sha256').update(readFileSync(path)).digest('hex');
}

test('identityFrom keeps scopes without expires_at unexpiring', () => {
  const identity = identityFrom(base);
  assert.deepEqual(identity.scope, base);
  assert.equal(identity.expiresAt, null);
  assert.equal(isExpired(identity, () => 8.64e15), false);
});

test('an identity is valid strictly before expires_at and expired from that instant on', () => {
  const identity = identityFrom({...base, expires_at: '2026-11-30T10:00:00.500Z'});
  const at = Date.parse('2026-11-30T10:00:00.500Z');
  assert.deepEqual(identity.scope, base);
  assert.equal(identity.expiresAt, at);
  assert.equal(isExpired(identity, () => at - 1), false);
  assert.equal(isExpired(identity, () => at), true);
  assert.equal(isExpired(identity, () => at + 1), true);
});

test('expires_at accepts the store timestamp forms', () => {
  assert.equal(identityFrom({...base, expires_at: '2026-11-30T10:00:00Z'}).expiresAt,
    Date.parse('2026-11-30T10:00:00.000Z'));
  assert.equal(identityFrom({...base, expires_at: '2026-11-30T10:00:00.5Z'}).expiresAt,
    Date.parse('2026-11-30T10:00:00.500Z'));
});

const malformed: unknown[] = [
  '2026-11-30T10:00:00+02:00', // not UTC
  '2026-11-30T10:00:00+00:00', // offset form, not Z
  '2026-11-30T10:00:00', // no zone
  '2026-02-30T10:00:00Z', // impossible date
  '2026-11-30T24:00:00Z', // impossible time
  '2026-11-30 10:00:00Z',
  '2026-11-30T10:00:00.1234Z',
  'tomorrow',
  '',
  null,
  1798624800000,
];

for (const value of malformed) {
  test(`expires_at ${JSON.stringify(value)} is INVALID_INPUT`, () => {
    assert.throws(() => identityFrom({...base, expires_at: value}), {code: 'INVALID_INPUT'});
  });
}

// A misspelled key must not silently leave the identity without expiry (r1/r2 P2-6).
for (const key of ['expiresAt', 'expires-at', 'Expires_At', 'expiry', 'extra']) {
  test(`a scope file with the unknown key ${JSON.stringify(key)} is INVALID_INPUT, not unexpiring`, () => {
    assert.throws(() => identityFrom({...base, [key]: '2020-01-01T00:00:00Z'}), {code: 'INVALID_INPUT'});
  });
}

test('the CLI refuses a scope file with a misspelled expiry key before touching the database', t => {
  const dir = workdir(t);
  const scopePath = join(dir, 'scope.json');
  const database = join(dir, 'store.sqlite');
  writeFileSync(scopePath, JSON.stringify({...base, expiresAt: '2020-01-01T00:00:00Z'}));
  const run = cli(['search', scopePath, database], JSON.stringify({query: 'readiness', limit: 1}));
  assert.equal(run.status, 1);
  assert.equal(run.stdout, '');
  assert.deepEqual(JSON.parse(run.stderr), {error: 'INVALID_INPUT'});
  assert.equal(existsSync(database), false);
});

test('the CLI rejects a malformed expires_at with INVALID_INPUT before touching the database', t => {
  const dir = workdir(t);
  const scopePath = join(dir, 'scope.json');
  const database = join(dir, 'store.sqlite');
  for (const value of ['2026-11-30T10:00:00+02:00', '2026-02-30T10:00:00Z', 'soon']) {
    writeFileSync(scopePath, JSON.stringify({...base, expires_at: value}));
    const run = cli(['search', scopePath, database], JSON.stringify({query: 'readiness', limit: 1}));
    assert.equal(run.status, 1, value);
    assert.equal(run.stdout, '', value);
    assert.deepEqual(JSON.parse(run.stderr), {error: 'INVALID_INPUT'}, value);
    assert.equal(existsSync(database), false, value);
  }
});

test('the CLI refuses an expired identity without creating the database', t => {
  const dir = workdir(t);
  const scopePath = join(dir, 'scope.json');
  const database = join(dir, 'store.sqlite');
  writeFileSync(scopePath, JSON.stringify({...base, expires_at: '2020-01-01T00:00:00Z'}));
  const run = cli(['observe', scopePath, database], JSON.stringify(observation));
  assert.equal(run.status, 1);
  assert.equal(run.stdout, '');
  assert.deepEqual(JSON.parse(run.stderr), {error: 'IDENTITY_EXPIRED'});
  assert.equal(existsSync(database), false);
  assert.equal(existsSync(database + '-wal'), false);
});

test('the CLI refuses an expired identity without reading or modifying an existing database', t => {
  const dir = workdir(t);
  const scopePath = join(dir, 'scope.json');
  const database = join(dir, 'store.sqlite');
  const store = new Store(database);
  try {
    store.execute(base, 'observe', observation);
  } finally {
    store.close();
  }
  const before = {mtimeMs: statSync(database).mtimeMs, digest: digest(database)};

  writeFileSync(scopePath, JSON.stringify({...base, expires_at: '2020-01-01T00:00:00Z'}));
  for (const [operation, input] of [
    ['observe', {...observation, idempotency_key: 'episode-2', text: 'second write'}],
    ['search', {query: 'readiness', limit: 1}],
    ['export', {}],
  ] as const) {
    const run = cli([operation, scopePath, database], JSON.stringify(input));
    assert.equal(run.status, 1, operation);
    assert.equal(run.stdout, '', operation);
    assert.deepEqual(JSON.parse(run.stderr), {error: 'IDENTITY_EXPIRED'}, operation);
    assert.doesNotMatch(run.stderr, /readiness|fixture|record/, operation);
  }
  assert.deepEqual({mtimeMs: statSync(database).mtimeMs, digest: digest(database)}, before);

  // The same scope with a future expiry still works: the refusal came from expiry alone.
  writeFileSync(scopePath, JSON.stringify({...base, expires_at: '9999-12-31T23:59:59.999Z'}));
  const ok = cli(['search', scopePath, database], JSON.stringify({query: 'readiness', limit: 1}));
  assert.equal(ok.status, 0, ok.stderr);
  assert.equal(JSON.parse(ok.stdout).hits.length, 1);
});

test('the MCP server checks expiry on every tools/call, not only at launch', {timeout: HANG_MS}, async t => {
  const dir = workdir(t);
  const clients: Client[] = [];
  t.after(async () => { await Promise.all(clients.map(c => c.close())); });
  const scopePath = join(dir, 'scope.json');
  const database = join(dir, 'store.sqlite');
  const store = new Store(database);
  try {
    store.execute(base, 'observe', observation);
  } finally {
    store.close();
  }

  // A loaded CI machine can start the server slower than the margin. Retry with a wider margin
  // instead of failing: a miss only means the first call came after expiry, never a false green.
  const query = {name: 'cortex_search', arguments: {query: 'READINESS', limit: 1}};
  let expiresAt = 0;
  let before;
  let client!: Client;
  for (let margin = 4000; margin <= HANG_MS; margin *= 2) {
    expiresAt = Date.now() + margin;
    writeFileSync(scopePath, JSON.stringify({...base, expires_at: new Date(expiresAt).toISOString()}));
    // A fresh Client per attempt: a closed one is not a supported thing to reconnect (r2 P2-8).
    client = new Client({name: 'cortex-identity-test', version: '1.0.0'});
    clients.push(client);
    await client.connect(new StdioClientTransport({
      command: process.execPath,
      args: ['--experimental-strip-types', 'src/mcp.ts', scopePath, database],
      cwd: root,
      stderr: 'pipe',
    }));
    before = CallToolResultSchema.parse(await client.callTool(query));
    if (Date.now() < expiresAt) break;
    await client.close();
  }
  assert.ok(before && Date.now() < expiresAt, 'the first call must finish before expiry even with the widest margin');
  assert.notEqual(before.isError, true);
  assert.equal(((before.structuredContent?.data as {hits: unknown[]}).hits).length, 1);

  await delay(Math.max(0, expiresAt - Date.now()) + 50);

  const expired = {isError: true, content: [{type: 'text', text: 'IDENTITY_EXPIRED'}, advice('IDENTITY_EXPIRED')]};
  for (const call of [
    query,
    {name: 'cortex_status', arguments: {}},
    {name: 'cortex_search', arguments: {query: 'READINESS', limit: 1, namespace: 'two'}},
    {name: 'no_such_tool', arguments: {}},
    // Expiry is the first check: a task-augmented call is IDENTITY_EXPIRED, not INVALID_INPUT (r2 P2-9).
    {name: 'cortex_search', arguments: {query: 'READINESS', limit: 1}, task: {}},
  ]) {
    const after = await client.callTool(call);
    assert.deepEqual(after, expired, call.name);
    assert.doesNotMatch(JSON.stringify(after), /readiness|hits|record_id|fixture/i, call.name);
  }

  // Discovery keeps answering after expiry.
  const {tools} = await client.listTools();
  assert.deepEqual(tools.map(tool => tool.name).sort(), ['cortex_context', 'cortex_explain', 'cortex_find', 'cortex_get', 'cortex_history', 'cortex_search', 'cortex_status', 'cortex_usable']);
});

test('expires_at accepts exactly the instants the store accepts as timestamps (P2-5)', () => {
  const cases = [
    '2026-11-30T10:00:00Z', '2026-11-30T10:00:00.5Z', '2026-11-30T10:00:00.123Z', '2026-11-30T10:00:00.1234Z',
    '2026-02-29T10:00:00Z', '2028-02-29T10:00:00Z', '2026-13-01T00:00:00Z', '2026-11-30T24:00:00Z',
    '2026-11-30T10:00:60Z', '2026-11-30T10:00:00+00:00', '2026-11-30 10:00:00Z', '2026-11-30T10:00:00z',
    '2026-11-30', '', ' 2026-11-30T10:00:00Z', 'x'.repeat(40),
  ];
  const store = new Store(':memory:');
  try {
    cases.forEach((value, i) => {
      let storeAccepts = true;
      try {
        store.execute(base, 'observe', {...observation, observed_at: value, idempotency_key: `k${i}`});
      } catch { storeAccepts = false; }
      let identityAccepts = true;
      try { identityFrom({...base, expires_at: value}); } catch { identityAccepts = false; }
      assert.equal(identityAccepts, storeAccepts, JSON.stringify(value));
    });
  } finally {
    store.close();
  }
});

test('the MCP server starts with an already expired identity but refuses every call', {timeout: HANG_MS}, async t => {
  const dir = workdir(t);
  const client = new Client({name: 'cortex-identity-test', version: '1.0.0'});
  t.after(() => client.close());
  const scopePath = join(dir, 'scope.json');
  const database = join(dir, 'store.sqlite');
  const store = new Store(database);
  try {
    store.execute(base, 'observe', observation);
  } finally {
    store.close();
  }
  writeFileSync(scopePath, JSON.stringify({...base, expires_at: '2020-01-01T00:00:00Z'}));
  await client.connect(new StdioClientTransport({
    command: process.execPath,
    args: ['--experimental-strip-types', 'src/mcp.ts', scopePath, database],
    cwd: root,
    stderr: 'pipe',
  }));
  assert.equal((await client.listTools()).tools.length, 8);
  const after = await client.callTool({name: 'cortex_search', arguments: {query: 'READINESS', limit: 1}});
  assert.deepEqual(after, {isError: true, content: [{type: 'text', text: 'IDENTITY_EXPIRED'}, advice('IDENTITY_EXPIRED')]});
});

test('the MCP server exits with INVALID_INPUT for a malformed expires_at', t => {
  const dir = workdir(t);
  const scopePath = join(dir, 'scope.json');
  const database = join(dir, 'store.sqlite');
  writeFileSync(scopePath, JSON.stringify({...base, expires_at: '2026-11-30T10:00:00+01:00'}));
  const run = spawnSync(process.execPath, [
    '--disable-warning=ExperimentalWarning', '--experimental-strip-types', 'src/mcp.ts', scopePath, database,
  ], {cwd: root, input: '', encoding: 'utf8', timeout: HANG_MS});
  assert.equal(run.status, 1);
  assert.equal(run.stdout, '');
  assert.deepEqual(JSON.parse(run.stderr), {error: 'INVALID_INPUT'});
  assert.equal(existsSync(database), false);
});

test('the MCP server exits with INVALID_INPUT for an unknown scope key (r1 P2-16)', t => {
  const dir = workdir(t);
  const scopePath = join(dir, 'scope.json');
  const database = join(dir, 'store.sqlite');
  writeFileSync(scopePath, JSON.stringify({...base, expiresAt: '2020-01-01T00:00:00Z'}));
  const run = spawnSync(process.execPath, [
    '--disable-warning=ExperimentalWarning', '--experimental-strip-types', 'src/mcp.ts', scopePath, database,
  ], {cwd: root, input: '', encoding: 'utf8', timeout: HANG_MS});
  assert.equal(run.status, 1);
  assert.equal(run.stdout, '');
  assert.deepEqual(JSON.parse(run.stderr), {error: 'INVALID_INPUT'});
  assert.equal(existsSync(database), false);
});

test('the MCP contract states that unknown scope keys are rejected at startup (r1 P2-16)', () => {
  const contract = readFileSync(join(root, 'docs/contracts/mcp-v0.md'), 'utf8');
  assert.match(contract, /any other key[^.]*`INVALID_INPUT`/i);
});

function expiryWiringProblems(source: string): string[] {
  const problems: string[] = [];
  if (/expired\s*:\s*\(\)\s*=>\s*boolean\s*=\s*\(\)\s*=>\s*false/.test(source)) problems.push('fail-open default');
  if (/server\.expired\s*=/.test(source)) problems.push('external assignment');
  // Only the third constructor argument counts; text elsewhere in the file proves nothing.
  const args = constructorArguments(source, 'new CortexServer(');
  if (args.length !== 3) {
    problems.push('no expiry argument');
    return problems;
  }
  let check = args[2];
  if (/^[A-Za-z_$][\w$]*$/.test(check)) {
    // A named check is accepted only through its own single, never reassigned definition (r2 P2-15).
    const name = check.replace(/\$/g, '\\$');
    const declarations = [...source.matchAll(new RegExp(`(?:const|let|var|function)\\s+${name}\\b`, 'g'))];
    const definition = new RegExp(`const\\s+${name}\\s*(?::[^=]+)?=\\s*([^;]+);`).exec(source);
    if (!definition || declarations.length !== 1) {
      problems.push('unresolved expiry argument');
      return problems;
    }
    if (new RegExp(`(?<![\\w$.])${name}\\s*=(?!=|>)`).test(source.replace(definition[0], ''))) {
      problems.push('reassigned expiry argument');
      return problems;
    }
    check = definition[1].trim();
  }
  if (/^\(\)\s*=>\s*(?:false|true)$/.test(check)) problems.push('constant check');
  else if (!/^\(\)\s*=>\s*isExpired\(identity\)$/.test(check)) problems.push('not derived from isExpired(identity)');
  return problems;
}

// Splits the arguments of the first call that starts with `opening`, honouring nesting.
function constructorArguments(source: string, opening: string): string[] {
  const start = source.indexOf(opening);
  if (start < 0) return [];
  const args: string[] = [];
  let depth = 1;
  let current = '';
  for (let i = start + opening.length; i < source.length; i++) {
    const c = source[i];
    if ('([{'.includes(c)) depth++;
    else if (')]}'.includes(c)) {
      depth--;
      if (depth === 0) {
        if (current.trim()) args.push(current.trim());
        return args;
      }
    }
    if (c === ',' && depth === 1) {
      args.push(current.trim());
      current = '';
    } else current += c;
  }
  return [];
}

test('CortexServer receives its expiry check through the constructor and has no fail-open default', () => {
  const source = readFileSync(join(root, 'src/mcp.ts'), 'utf8');
  assert.deepEqual(expiryWiringProblems(source), []);
});

test('the expiry wiring guard accepts equivalent refactors and still rejects a fail-open check', () => {
  const source = readFileSync(join(root, 'src/mcp.ts'), 'utf8');
  const wired = '() => isExpired(identity)';
  assert.ok(source.includes(wired));
  const extracted = source.replace(`}, ${wired});`, '}, check);').replace('  const server =', `  const check = ${wired};\n  const server =`);
  assert.notEqual(extracted, source);
  assert.deepEqual(expiryWiringProblems(extracted), []);
  assert.notDeepEqual(expiryWiringProblems(source.replace(`}, ${wired});`, '}, () => false);')), []);
  assert.notDeepEqual(expiryWiringProblems(source.replace(`}, ${wired});`, '});')), []);
});

test('the expiry wiring guard inspects the constructor argument, not the rest of the file', () => {
  const source = readFileSync(join(root, 'src/mcp.ts'), 'utf8');
  const wired = '() => isExpired(identity)';
  // Missing argument while another matching arrow survives elsewhere in the file.
  const missing = source.replace(`}, ${wired});`, '});') + `\nconst unrelated = ${wired};\n`;
  assert.notDeepEqual(expiryWiringProblems(missing), []);
  // A constant check passed through a variable while another matching arrow survives.
  const viaVariable = source.replace(`}, ${wired});`, '}, check);').replace('  const server =', '  const check = () => false;\n  const server =')
    + `\nconst unrelated = ${wired};\n`;
  assert.notDeepEqual(expiryWiringProblems(viaVariable), []);
});

test('the expiry wiring guard resolves the name once and rejects decoys and reassignment (r2 P2-15)', () => {
  const source = readFileSync(join(root, 'src/mcp.ts'), 'utf8');
  const wired = '() => isExpired(identity)';
  const named = source.replace(`}, ${wired});`, '}, check);');
  // Decoy: a module-level honest `check` while the one passed to the constructor is constant.
  const decoy = `const check = ${wired};\n` + named.replace('  const server =', '  const check = () => false;\n  const server =');
  assert.notDeepEqual(expiryWiringProblems(decoy), []);
  // Reassignment after an honest definition.
  const reassigned = named.replace('  const server =', `  let check = ${wired};\n  check = () => false;\n  const server =`);
  assert.notDeepEqual(expiryWiringProblems(reassigned), []);
});
