// Use counts, pending contradictions and proposals from a text working together: what each one has to keep doing now
// that the others are there. All data is invented. The model is the made-up one of tests/support.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, before, test, type TestContext } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { runAgenda } from '../src/agenda.ts';
import { examNotice, takeExam } from '../src/model_exam.ts';
import { Store } from '../src/store.ts';
import { TidyStore } from '../src/tidy_store.ts';
import { usesPath } from '../src/uses.ts';
import { HANG_MS } from './support/hang.ts';
import { modelServer } from './support/model_server.ts';
import { NODE_FLAGS, OBSERVED, proposalsFixture, root, scope, type Json } from './support/proposals.ts';

const AT_8 = 'El taller de bicicletas abre a las 8.';
const AT_9 = 'El taller de bicicletas abre a las 9.';
const CLOSES = 'El taller de bicicletas cierra los lunes de agosto.';
const MARK = (proposal: string) => ({code: 'PENDING_CONTRADICTION', message: 'Hay otra nota que dice otra cosa; está en la bandeja.',
  proposal_ids: [proposal]});

function world(t: TestContext) {
  const f = proposalsFixture(t);
  let n = 0;
  const run = (op: string, input: Json) => f.main(store => store.execute(scope, op as never, input) as Json);
  const note = (text: string, extra: Json = {}) => run('observe', {idempotency_key: `k-${++n}`, source_ref: `synthetic:${n}`,
    observed_at: OBSERVED, text, ...extra}).record_id as string;
  const revoke = (record_id: string) =>
    run('revoke', {record_id, expected_version: 1, reason: 'invented', idempotency_key: `r-${++n}`});
  const command = (args: string[], input?: Json, env: Json = {}) => {
    const done = spawnSync(process.execPath, [...NODE_FLAGS, 'src/cli.ts', ...args], {cwd: root, encoding: 'utf8',
      input: input === undefined ? '' : JSON.stringify(input), env: {...process.env, CORTEX_PROPOSALS_DB: f.proposals, ...env},
      timeout: HANG_MS});
    assert.equal(done.status, 0, done.stderr);
    return done.stdout;
  };
  const read = (...steps: Json[]) => JSON.parse(command(['read', f.scopePath, f.database], {schema_version: 1, steps})).steps as Json[];
  const context = (input: Json) => JSON.parse(command(['context', f.scopePath, f.database, '--json'], input)) as Json;
  const contradiction = (ids: string[]) => {
    const tidy = new TidyStore(f.proposals, {mainPath: f.database});
    try {
      return f.main(main => tidy.propose(main, scope, 'rule', [{kind: 'contradiction', reason: 'conflict',
        notes: ids.map(record_id => ({record_id, version: 1}))}])).added[0]!;
    } finally { tidy.close(); }
  };
  const connect = async () => {
    const client = new Client({name: 'cortex-union-test', version: '1.0.0'});
    t.after(() => client.close());
    await client.connect(new StdioClientTransport({command: process.execPath, cwd: root, stderr: 'ignore',
      env: {...process.env} as Record<string, string>,
      args: [...NODE_FLAGS, 'src/mcp.ts', f.scopePath, f.database, '--proposals', f.proposals]}));
    await client.listTools();
    return async (name: string, args: Json = {}) => {
      const reply = await client.callTool({name, arguments: args}) as Json;
      assert.ok(!reply.isError, `${name}: ${JSON.stringify(reply.content)}`);
      return reply.structuredContent.data as Json;
    };
  };
  const counts = () => {
    const found: Record<string, number> = {};
    const file = usesPath(f.database)!;
    if (!existsSync(file)) return found;
    const db = new DatabaseSync(file, {readOnly: true});
    for (const row of db.prepare('SELECT record_id, times FROM note_uses').all()) found[String(row.record_id)] = Number(row.times);
    db.close();
    return found;
  };
  const used = (id: string, times: number) => f.main(store => {
    for (let i = 0; i < times; i++) store.delivered(scope, {hits: [{record_id: id}]});
  });
  return {...f, note, revoke, command, read, context, contradiction, connect, counts, used};
}
type World = ReturnType<typeof world>;

const clash = (t: TestContext) => {
  const f = world(t);
  const [a, b] = [f.note(AT_8), f.note(AT_9)];
  return {...f, a, b, proposal: f.contradiction([a, b])};
};

const marks = (notes: Json[]) => Object.fromEntries(notes.filter(note => note.conflict).map(note => [note.id ?? note.record_id, note.conflict]));
const INTENT = 'cuando abre el taller de bicicletas';
const START = {op: 'start', project: 'taller', kinds: ['fact'], max_bytes: 4000};

test('the context packet and the start of a session mark a pending contradiction as search and find do', {timeout: HANG_MS}, async t => {
  const f = clash(t);
  const both = {[f.a]: MARK(f.proposal), [f.b]: MARK(f.proposal)};
  for (const layer of ['card', 'summary']) assert.deepEqual(marks(f.context({intent: INTENT, layer}).notes), both, layer);
  assert.deepEqual(f.context({layer: 'source', record_id: f.a, version: 1}).record.conflict, MARK(f.proposal));
  assert.deepEqual(marks(f.read(START)[0]!.notes), both);
  assert.deepEqual(marks(f.read({...START, all: true})[0]!.notes), both);
  // For a person, the same words and the card to answer.
  const said = f.command(['context', f.scopePath, f.database], {intent: INTENT});
  assert.ok(said.includes(MARK(f.proposal).message) && said.includes(f.proposal), said);
  const call = await f.connect();
  assert.deepEqual(marks((await call('cortex_context', {intent: INTENT})).notes), both);
  // With one of the two gone there is nothing to say, and nothing names it.
  f.revoke(f.b);
  for (const reply of [f.context({intent: INTENT}), f.read(START)[0]!, await call('cortex_context', {intent: INTENT})]) {
    assert.deepEqual(marks(reply.notes), {});
    assert.ok(!JSON.stringify(reply).includes(f.b));
  }
});

test('the mark counts in the bytes of the reply, and no tray means no mark', {timeout: HANG_MS}, t => {
  const f = clash(t);
  const [start] = f.read(START);
  assert.equal(start!.bytes, start!.notes.reduce((sum: number, note: Json) => sum + Buffer.byteLength(JSON.stringify(note)) + 1, 0));
  const none = JSON.parse(f.command(['context', f.scopePath, f.database, '--json'], {intent: INTENT}, {CORTEX_PROPOSALS_DB: ''}));
  assert.deepEqual(marks(none.notes), {});
});

test('every read that gives a note counts it once, at the command line and over MCP', {timeout: HANG_MS}, async t => {
  const f = world(t);
  const id = f.note('El telar inventado se enhebra en marzo.', {project: 'taller', kind: 'fact'});
  const call = await f.connect();
  const surfaces: Array<[string, () => unknown]> = [
    ['search', () => f.command(['search', f.scopePath, f.database], {query: 'telar', limit: 5})],
    ['find', () => f.command(['find', f.scopePath, f.database], {query: 'telar enhebra', limit: 5})],
    ['read get', () => f.read({op: 'get', record_ids: [id]})],
    ['read list', () => f.read({op: 'list', limit: 5})],
    ['read search', () => f.read({op: 'search', query: 'telar', limit: 5})],
    ['read find', () => f.read({op: 'find', query: 'telar', limit: 5})],
    ['read start', () => f.read(START)],
    ['read history', () => f.read({op: 'history', record_id: id})],
    ['read with two steps', () => f.read({op: 'list', limit: 5}, {op: 'get', record_ids: [id]})],
    ['context', () => f.context({intent: 'telar enhebra'})],
    ['context source', () => f.context({layer: 'source', record_id: id, version: 1})],
    ['cortex_search', () => call('cortex_search', {query: 'telar'})],
    ['cortex_find', () => call('cortex_find', {query: 'telar enhebra'})],
    ['cortex_get', () => call('cortex_get', {record_id: id})],
    ['cortex_history', () => call('cortex_history', {record_id: id})],
    ['cortex_context', () => call('cortex_context', {intent: 'telar enhebra'})],
  ];
  for (const [name, use] of surfaces) {
    const before = f.counts()[id] ?? 0;
    await use();
    assert.equal(f.counts()[id] ?? 0, before + 1, name);
  }
});

test('the note of an intention that asks for attention counts, from the due step and from the section of a start', {timeout: HANG_MS}, t => {
  const f = world(t);
  f.main(store => runAgenda(store, scope, 'add', {type: 'intention', source_ref: 'synthetic:agenda', observed_at: OBSERVED,
    text: 'Encargar la pieza inventada del telar.', project: 'taller', conditions: [{on: 'date', at: '2020-01-01T00:00:00Z'}],
    expires_at: '2099-01-01T00:00:00Z', idempotency_key: 'intent'}));
  const [due] = f.read({op: 'due', project: 'taller'});
  const id = due!.items[0].record_id as string;
  assert.deepEqual(f.counts(), {[id]: 1}, 'due');
  // A long fact takes all the room of the notes: the text of the intention comes only in the section.
  const long = f.note('Un dato inventado muy largo del telar. '.repeat(100), {project: 'taller', kind: 'fact'});
  const [start] = f.read({...START, max_bytes: 2048, attention: {max_bytes: 4096}});
  assert.deepEqual(start!.notes.map((note: Json) => note.record_id), [long]);
  assert.equal(start!.attention.items[0].record_id, id);
  assert.deepEqual(f.counts(), {[id]: 2, [long]: 1}, 'start with attention');
  // Both in one reply, and the note among the notes too: once.
  f.read({...START, max_bytes: 32_000, attention: {max_bytes: 4096}}, {op: 'due', project: 'taller'});
  assert.deepEqual(f.counts(), {[id]: 3, [long]: 2}, 'once per reply');
  // An item without the text of a note gives no note.
  f.main(store => store.delivered(scope, {steps: [{op: 'due', items: [{claim_id: 'invented'}, {record_id: id, untrusted_text: ''}]}]}));
  assert.deepEqual(f.counts(), {[id]: 3, [long]: 2});
});

test('what the tray shows is not a delivery, nor is a status or a copy', {timeout: HANG_MS}, async t => {
  const f = clash(t);
  const call = await f.connect();
  f.command(['ordenar', 'ver', f.scopePath, f.database, f.proposals, 'contradiction']);
  f.command(['export', f.scopePath, f.database], {});
  f.command(['status', f.scopePath, f.database], {});
  await call('cortex_status');
  assert.deepEqual(f.counts(), {});
});

test('the order by use and the mark live together: neither moves a note past a more pertinent one', {timeout: HANG_MS}, t => {
  const f = clash(t);
  const better = f.note(CLOSES);
  f.used(f.b, 30);
  const find = (flags: string[] = []) => JSON.parse(f.command(['find', f.scopePath, f.database, ...flags],
    {query: 'cierra lunes agosto taller bicicletas', limit: 5})).hits as Json[];
  const [used, plain] = [find(), find(['--no-uses'])];
  const ids = (hits: Json[]) => hits.map(hit => hit.record_id);
  assert.equal(ids(used)[0], better);
  assert.deepEqual([...ids(used)].sort(), [...ids(plain)].sort());
  assert.deepEqual(marks(used), {[f.a]: MARK(f.proposal), [f.b]: MARK(f.proposal)});
  // The two of the clash rank the same: the most used of them goes first, still behind the other.
  const rest = (hits: Json[]) => ids(hits).filter(id => id !== better);
  assert.deepEqual(rest(used), [f.b, f.a]);
  const context = f.context({intent: 'cierra lunes agosto taller bicicletas'});
  assert.equal(context.notes[0].id, better);
  assert.deepEqual(context.notes.slice(1).map((note: Json) => note.id), [f.b, f.a]);
  assert.deepEqual(marks(context.notes), {[f.a]: MARK(f.proposal), [f.b]: MARK(f.proposal)});
});

// ── proposals made from a text ─────────────────────────────────────────────

const PROJECT = 'Taller';
const DELIVERY = 'El proveedor entrega los martes.';
const SUNDAY = 'Se decidió no abrir los domingos.';
let server: Awaited<ReturnType<typeof modelServer>>;
let config = '', passed = '';
before(async () => {
  server = await modelServer('knows');
  config = JSON.stringify({provider: 'local', model: 'modelo-inventado-1', endpoint: server.endpoint, context_tokens: 32_000,
    allowed_projects: [PROJECT], max_calls_per_pass: 1000, max_calls_per_month: 100_000, max_tokens_per_pass: 10_000_000,
    max_tokens_per_month: 1_000_000_000});
  const dir = mkdtempSync(join(tmpdir(), 'cortex-union-exam-'));
  try {
    const configPath = join(dir, 'model.json');
    writeFileSync(configPath, config, {mode: 0o600});
    await takeExam({configPath, yes: examNotice(configPath).fingerprint});
    passed = readFileSync(configPath + '.exam.json', 'utf8');
  } finally { rmSync(dir, {recursive: true, force: true}); }
});
after(() => server.close());

// Two sentences of an invented file, proposed by `cortex perceive`.
async function perceived(t: TestContext) {
  const f = world(t);
  const configPath = join(f.dir, 'model.json');
  writeFileSync(configPath, config, {mode: 0o600});
  writeFileSync(configPath + '.exam.json', passed, {mode: 0o600});
  const file = join(f.dir, 'acta.txt');
  writeFileSync(file, `Acta del taller\n\n${DELIVERY}\n${SUNDAY}\n`);
  server.become('say:' + JSON.stringify({sentences: [DELIVERY, SUNDAY]}));
  // Asynchronous: the made-up server is in this process.
  const perceive = (extra: string[]) => new Promise<string>((resolve, reject) => {
    const child = spawn(process.execPath, [...NODE_FLAGS, 'src/cli.ts', 'perceive', file, f.scopePath, f.database, f.proposals,
      '--project', PROJECT, ...extra], {cwd: root, env: {...process.env, CORTEX_MODEL_CONFIG: configPath}, timeout: HANG_MS});
    let out = '';
    child.stdout.on('data', chunk => { out += chunk; });
    child.stderr.on('data', chunk => { out += chunk; });
    child.on('error', reject);
    child.on('close', status => status === 0 ? resolve(out) : reject(new Error(out)));
  });
  const fingerprint = /Huella de este aviso: (\S+)/.exec(await perceive([]))![1]!;
  await perceive(['--huella', fingerprint]);
  const listed = () => f.queue(store => store.list().map(item => store.show(item.proposal_id)));
  const of = (text: string) => listed().find(item => item.payload?.text === text)!;
  return {...f, listed, of};
}

const holds = (path: string, text: string) => existsSync(path) && readFileSync(path).includes(text);
const noTextLeft = (f: World, text: string) => {
  for (const path of [f.proposals, `${f.proposals}-journal`, f.database]) assert.ok(!holds(path, text), path);
  const state = process.env.CORTEX_STATE_DIR!;
  for (const name of readdirSync(state, {recursive: true, encoding: 'utf8', withFileTypes: false})) {
    const path = join(state, name);
    if (!existsSync(path) || /\/$/.test(path)) continue;
    try { assert.ok(!holds(path, text), path); } catch (error) { if ((error as {code?: string}).code !== 'EISDIR') throw error; }
  }
};

test('what perceive proposes is in the same tray and tools as any proposal', {timeout: HANG_MS}, async t => {
  const f = await perceived(t);
  const call = await f.connect();
  const status = await call('cortex_status');
  assert.deepEqual(status.pending.proposals.map((item: Json) => item.proposal_id).sort(), f.listed().map(item => item.proposal_id).sort());
  const [first, second] = [f.of(DELIVERY), f.of(SUNDAY)];
  assert.equal((await call('cortex_proposal_status', {proposal_id: first.proposal_id})).state, 'PENDING');
  assert.equal(f.cli('accept', [first.proposal_id, '--hash', first.payload_hash]).status, 0);
  assert.equal(f.cli('reject', [second.proposal_id]).status, 0);
  assert.equal((await call('cortex_proposal_status', {proposal_id: first.proposal_id})).state, 'ACCEPTED');
  assert.equal((await call('cortex_proposal_status', {proposal_id: second.proposal_id})).state, 'REJECTED');
});

// How the person withdraws a note whose text holds a sentence that waits.
const ways: Record<string, (f: World, id: string) => void> = {
  'in the terminal, without naming the proposals': (f, id) => {
    f.command(['revoke', f.scopePath, f.database], {record_id: id, expected_version: 1, reason: 'invented', idempotency_key: 'w'},
      {CORTEX_PROPOSALS_DB: ''});
  },
  'by saying yes to a proposal to withdraw it': (f, id) => {
    const made = f.propose('revoke', {record_id: id, expected_version: 1, reason: 'invented', idempotency_key: 'w',
      provenance: {source_ref: 'fixture:client', observed_at: OBSERVED}});
    const accepted = f.cli('accept', [made.proposal_id, '--hash', f.shown(made.proposal_id).payload_hash]);
    assert.equal(accepted.status, 0, accepted.stderr);
  },
};
for (const [how, withdraw] of Object.entries(ways)) {
  test(`a sentence proposed from a text leaves with the note that holds it, withdrawn ${how}`, {timeout: HANG_MS}, async t => {
    const f = await perceived(t);
    const waiting = f.of(DELIVERY);
    const id = f.note(`Apunte del almacén. ${DELIVERY} Siempre por la mañana.`, {project: PROJECT});
    f.used(id, 2);
    withdraw(f, id);
    const after = f.shown(waiting.proposal_id);
    assert.deepEqual([after.state, after.payload], ['FAILED', null]);
    // It cannot be approved, not even naming the withdrawal.
    f.cli('accept', [waiting.proposal_id, '--hash', waiting.payload_hash, '--despite-withdrawal', id]);
    assert.ok(!f.records().some(record => record.text === DELIVERY));
    noTextLeft(f, DELIVERY);
    assert.equal(f.counts()[id], undefined);
    // The other sentence of the same file still waits.
    assert.equal(f.of(SUNDAY).state, 'PENDING');
  });
}
