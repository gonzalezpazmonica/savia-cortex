// SC-036: the conditions under which a saved note may be used. All data is invented.
import { HANG_MS } from './support/hang.ts';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test, type TestContext } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { type Json, NODE_FLAGS, proposalsFixture, root, scope } from './support/proposals.ts';
import { SCHEMA_VERSION } from '../src/schema.ts';
import { resolution } from '../src/criteria_tray.ts';
import type { Criterion } from '../src/criteria.ts';
import { Store } from '../src/store.ts';
import { applyBatch, showBatch } from '../src/tidy_apply.ts';
import { type Candidate, TidyStore } from '../src/tidy_store.ts';

const SPEC_A = 'Especificación inventada del origen A, formato v1';
const SPEC_B = 'Especificación inventada del origen B, formato v1';
const RULE_A = 'En el origen A, formato v1, mayúsculas, guiones y espacios son decorativos y los ceros cuentan';
const RULE_B = 'En el origen B, formato v1, los guiones separan campos';
const A1 = {origin: 'A', format: 'v1'};
const B1 = {origin: 'B', format: 'v1'};
const A2 = {origin: 'A', format: 'v2'};

function world(t: TestContext) {
  const f = proposalsFixture(t);
  let n = 0;
  const env = () => ({...process.env, CORTEX_PROPOSALS_DB: f.proposals});
  const run = (args: string[], input?: Json, script = 'src/cli.ts') => spawnSync(process.execPath, [...NODE_FLAGS, script, ...args],
    {cwd: root, encoding: 'utf8', input: input === undefined ? '' : JSON.stringify(input), env: env(), timeout: HANG_MS});
  const ok = (args: string[], input?: Json) => {
    const done = run(args, input);
    assert.equal(done.status, 0, done.stderr);
    return JSON.parse(done.stdout) as Json;
  };
  const command = (name: string, input: Json, database = f.database) => ok([name, f.scopePath, database], input);
  const note = (text: string, extra: Json = {}) => command('observe', {idempotency_key: `k${++n}`, source_ref: `synthetic:${n}`,
    observed_at: '2026-12-20T10:00:00Z', text, ...extra}).record_id as string;
  const revoke = (record_id: string) => command('revoke', {record_id, expected_version: 1, reason: 'inventado', idempotency_key: `r${++n}`});
  const rests = (dependent: string, condition: string) => ok(['depends', 'add', f.scopePath, f.database, dependent, condition, '--json']);
  // The question of a program: may I use this note here and now?
  const ask = (record_id: string, more: Json = {}, database = f.database) =>
    command('usable', {record_id, expected_version: 1, ...more}, database);
  const why = (record_id: string, more: Json = {}, database = f.database) => {
    const reply = ask(record_id, more, database);
    assert.equal(reply.usable, reply.reason === null);
    return reply.reason as string | null;
  };
  const one = (record_id: string) => command('read', {schema_version: 1, steps: [{op: 'get', record_ids: [record_id]}]}).steps[0].records[0] as Json;
  const accept = (id: string) => {
    const shown = JSON.parse(f.cli('show', [id, '--json']).stdout).proposal as Json;
    const done = f.cli('accept', [id, '--hash', shown.payload_hash, '--json']);
    assert.equal(done.status, 0, done.stderr);
    return JSON.parse(done.stdout) as Json;
  };
  const show = (id: string) => {
    const done = f.cli('show', [id]);
    assert.equal(done.status, 0, done.stderr);
    return done.stdout;
  };
  const sql = (query: string, ...bind: string[]) => {
    const db = new DatabaseSync(f.database, {readOnly: true});
    try { return db.prepare(query).all(...bind) as Json[]; } finally { db.close(); }
  };
  return {...f, run, ok, command, note, revoke, rests, ask, why, one, accept, show, sql};
}

async function connect(t: TestContext, w: ReturnType<typeof world>) {
  const client = new Client({name: 'cortex-validity-test', version: '1.0.0'});
  await client.connect(new StdioClientTransport({command: process.execPath, cwd: root, stderr: 'ignore',
    args: [...NODE_FLAGS, 'src/mcp.ts', w.scopePath, w.database, '--proposals', w.proposals], env: process.env as Record<string, string>}));
  t.after(() => client.close());
  const {tools} = await client.listTools();
  const raw = async (name: string, args: Json) => await client.callTool({name, arguments: args}) as Json;
  const call = async (name: string, args: Json) => {
    const reply = await raw(name, args);
    assert.notEqual(reply.isError, true, JSON.stringify(reply));
    return reply.structuredContent.data as Json;
  };
  return {tools, raw, call};
}

// ── C1 and C2 ──────────────────────────────────────────────────────────────

test('C1 and C2: a note keeps its scope and its use, and a read by identifier gives them', t => {
  const w = world(t);
  const id = w.note(RULE_A, {scope: A1, use: 'person'});
  assert.deepEqual(w.one(id).scope, A1);
  assert.equal(w.one(id).use, 'person');
  const bare = w.note('una nota sin ámbito');
  assert.equal('scope' in w.one(bare), false);
  assert.equal('use' in w.one(bare), false);
});

test('C1 and C2: a scope is short pairs of a closed shape and a use one of a closed list', t => {
  const w = world(t);
  for (const extra of [{scope: {origin: 'el origen A'}}, {scope: {'Un Origen': 'A'}}, {scope: {origin: 'x'.repeat(65)}}, {scope: {}},
    {scope: ['origin=A']}, {scope: Object.fromEntries(Array.from({length: 9}, (_, i) => [`k${i}`, 'v']))}, {use: 'everywhere'}]) {
    const done = w.run(['observe', w.scopePath, w.database],
      {idempotency_key: 'x', source_ref: 's', observed_at: '2026-12-20T10:00:00Z', text: 'nota', ...extra});
    assert.equal(done.status, 1, JSON.stringify(extra));
    assert.equal(JSON.parse(done.stderr).error, 'INVALID_INPUT');
  }
  assert.equal(w.records().length, 0);
});

test('C1 and C2: proposed over MCP and approved in the terminal, where both are shown; a correction keeps them', async t => {
  const w = world(t);
  const mcp = await connect(t, w);
  const proposed = await mcp.call('cortex_propose_observe', {text: RULE_A, scope: A1, use: 'shareable'});
  assert.match(w.show(proposed.proposal_id), /Ámbito: format=v1, origin=A/);
  assert.match(w.show(proposed.proposal_id), /Uso permitido: puede compartirse/);
  const id = w.accept(proposed.proposal_id).applied.record_id as string;
  const got = await mcp.call('cortex_get', {record_id: id});
  assert.deepEqual(got.scope, A1);
  assert.equal(got.use, 'shareable');
  const corrected = await mcp.call('cortex_propose_correct', {record_id: id, expected_version: 1, text: `${RULE_A} siempre`, reason: 'inventado'});
  assert.match(w.show(corrected.proposal_id), /Ámbito: format=v1, origin=A/);
  const next = w.accept(corrected.proposal_id).applied.record_id as string;
  assert.deepEqual(w.one(next).scope, A1);
  assert.equal(w.one(next).use, 'shareable');
  // Only the scope changes, and then it is taken away.
  const moved = await mcp.call('cortex_propose_correct', {record_id: next, expected_version: 1, text: `${RULE_A} siempre`, scope: A2, reason: 'inventado'});
  const last = w.accept(moved.proposal_id).applied.record_id as string;
  assert.deepEqual(w.one(last).scope, A2);
  const bare = await mcp.call('cortex_propose_correct', {record_id: last, expected_version: 1, text: `${RULE_A} siempre`, scope: null, use: null, reason: 'inventado'});
  const end = w.accept(bare.proposal_id).applied.record_id as string;
  assert.equal('scope' in w.one(end), false);
  assert.equal('use' in w.one(end), false);
});

test('C1: the same text of another scope is not the note already saved', async t => {
  const w = world(t);
  w.note(RULE_A, {scope: A1});
  const mcp = await connect(t, w);
  assert.equal((await mcp.call('cortex_propose_observe', {text: RULE_A, scope: A1})).state, 'ALREADY_SAVED');
  const other = await mcp.call('cortex_propose_observe', {text: RULE_A, scope: B1});
  assert.equal(other.state, 'PENDING');
  assert.equal(other.similar.length, 1);
});

test('C1: several notes become one only if they say the same of where it holds, or the correction says it', t => {
  const w = world(t);
  const a = w.note(RULE_A, {scope: A1}), b = w.note(RULE_B, {scope: B1});
  const done = w.run(['batch', w.scopePath, w.database], {schema_version: 1, observe: [{idempotency_key: 'u', source_ref: 's', observed_at: '2026-12-20T10:00:00Z',
    text: 'una sola regla', replaces: [{record_id: a, expected_version: 1}, {record_id: b, expected_version: 1}]}]});
  assert.equal(done.status, 1, done.stdout);
  assert.match(done.stderr, /SCOPES_DIFFER/);
  assert.equal(w.why(a, {scope: A1}), null);
  assert.equal(w.why(b, {scope: B1}), null);
});

// ── C3 ─────────────────────────────────────────────────────────────────────

test('C3: the question by identifier says yes or why not, with no text, and nothing is written', t => {
  const w = world(t);
  const id = w.note(RULE_A, {scope: A1, project: 'faro'});
  const before = readFileSync(w.database);
  const reply = w.ask(id, {scope: A1, project: 'faro'});
  assert.deepEqual(reply, {schema_version: 1, record_id: id, expected_version: 1, usable: true, reason: null});
  // The same pairs in another order are the same scope; fewer, more or another value are not.
  assert.equal(w.why(id, {scope: {format: 'v1', origin: 'A'}, project: 'faro'}), null);
  for (const scoped of [undefined, {origin: 'A'}, {...A1, extra: 'x'}, {origin: 'a', format: 'v1'}, B1]) {
    assert.equal(w.why(id, {project: 'faro', ...(scoped && {scope: scoped})}), 'scope_mismatch', JSON.stringify(scoped));
  }
  assert.equal(w.why(id, {scope: A1, project: 'faro', expected_version: 2}), 'corrected');
  assert.equal(w.why('no-existe'), 'not_found');
  assert.deepEqual(readFileSync(w.database), before);
});

test('C3 and C2: without a value the use is the narrowest one: its own project and nothing else', t => {
  const w = world(t);
  const own = w.note('regla del proyecto faro', {project: 'faro'});
  assert.equal(w.why(own, {project: 'faro'}), null);
  assert.equal(w.why(own, {project: 'otro'}), 'use_not_allowed');
  assert.equal(w.why(own), 'use_not_allowed');
  assert.equal(w.why(own, {project: 'faro', use: 'person'}), 'use_not_allowed');
  const any = w.note('regla de la persona', {project: 'faro', use: 'person'});
  assert.equal(w.why(any, {project: 'otro'}), null);
  assert.equal(w.why(any, {use: 'person'}), null);
  assert.equal(w.why(any, {use: 'shareable'}), 'use_not_allowed');
  const open = w.note('regla que se puede compartir', {use: 'shareable'});
  assert.equal(w.why(open, {project: 'otro', use: 'shareable'}), null);
  // No project of its own: it is used where none is said.
  const loose = w.note('regla sin proyecto');
  assert.equal(w.why(loose), null);
  assert.equal(w.why(loose, {project: 'faro'}), 'use_not_allowed');
});

test('C3: pending, withdrawn, corrected, set aside, condition not met, and another space', async t => {
  const w = world(t);
  const mcp = await connect(t, w);
  const proposed = await mcp.call('cortex_propose_observe', {text: 'regla propuesta'});
  assert.equal(w.why(proposed.proposal_id), 'pending');
  assert.equal((await mcp.call('cortex_usable', {record_id: proposed.proposal_id, expected_version: 1})).reason, 'pending');
  const gone = w.note('regla que se retira');
  w.revoke(gone);
  assert.equal(w.why(gone), 'withdrawn');
  const old = w.note('regla vieja');
  const next = w.command('batch', {schema_version: 1, observe: [{idempotency_key: 'c', source_ref: 's', observed_at: '2026-12-20T10:00:00Z',
    text: 'regla nueva', replaces: [{record_id: old, expected_version: 1}]}]});
  assert.equal(w.why(old), 'corrected');
  assert.equal(w.why(next.observe[0].record_id), null);
  const aside = w.note('regla que se aparta');
  assert.equal(w.run(['set-aside', w.scopePath, w.database, aside, '--version', '1', '--yes']).status, 0);
  assert.equal(w.why(aside), 'set_aside');
  const condition = w.note('condición'), dependent = w.note('regla con condición');
  w.rests(dependent, condition);
  w.revoke(condition);
  assert.equal(w.why(dependent), 'condition_not_met');
  // A note of another space and one that does not exist are the same answer.
  const elsewhere = w.scopeFile('other.json', {principal: 'fixture', namespace: 'beta'});
  const there = w.ok(['usable', elsewhere, w.database], {record_id: dependent, expected_version: 1});
  const absent = w.ok(['usable', elsewhere, w.database], {record_id: 'no-existe', expected_version: 1});
  assert.deepEqual({...there, record_id: ''}, {...absent, record_id: ''});
  assert.equal(there.reason, 'not_found');
});

test('C3: the MCP tool is read-only, takes a closed input and answers as the command', async t => {
  const w = world(t);
  const id = w.note(RULE_A, {scope: A1});
  const mcp = await connect(t, w);
  const tool = mcp.tools.find(entry => entry.name === 'cortex_usable') as Json;
  assert.equal(tool.annotations.readOnlyHint, true);
  for (const args of [{scope: A1}, {scope: A2}, {}]) {
    assert.deepEqual(await mcp.call('cortex_usable', {record_id: id, expected_version: 1, ...args}), w.ask(id, args));
  }
  for (const args of [{record_id: id}, {record_id: id, expected_version: 1, scope: {origin: 'el A'}},
    {record_id: id, expected_version: 1, text: 'x'}]) {
    await assert.rejects(mcp.raw('cortex_usable', args), (error: any) => error.data?.code === 'INVALID_INPUT', JSON.stringify(args));
  }
});

// The older bounds on what tools/list costs a client leave these two out: theirs is here.
test('C3 and C4: what the two new tools add to the descriptions is bounded', {timeout: HANG_MS}, async t => {
  const all = (value: unknown): string[] => Array.isArray(value) ? value.flatMap(all) : !value || typeof value !== 'object' ? [] :
    Object.entries(value).flatMap(([key, entry]) => key === 'description' && typeof entry === 'string' ? [entry] : all(entry));
  const {tools} = await connect(t, world(t));
  const added = tools.filter(tool => ['cortex_usable', 'cortex_propose_link'].includes(tool.name));
  assert.equal(added.length, 2);
  const size = all(added).reduce((sum, text) => sum + text.length, 0);
  t.diagnostic(`two new tools: ${size} characters of description`);
  assert.ok(size <= 1100, `${size}`);
});

// ── C4 ─────────────────────────────────────────────────────────────────────

test('C4: a proposal store made before SC-036, which admits no link, takes one', async t => {
  const w = world(t);
  const spec = w.note(SPEC_A), rule = w.note(RULE_A);
  // The store as it is left by the program before: number 4, and a table that admits the other changes.
  assert.equal(w.cli('list').status, 0);
  await (await connect(t, w)).call('cortex_propose_observe', {text: 'una nota que espera'});
  const queue = new DatabaseSync(w.proposals);
  try {
    const sql = (type: string) => queue.prepare("SELECT sql FROM sqlite_schema WHERE tbl_name='proposals' AND type=? AND sql IS NOT NULL")
      .all(type).map(row => String(row.sql));
    const [table] = sql('table'), others = [...sql('index'), ...sql('trigger')];
    assert.ok(table!.includes(",'link'"));
    queue.exec(`ALTER TABLE proposals RENAME TO proposals_after; ${table!.replace(",'link'", '')};
      INSERT INTO proposals SELECT * FROM proposals_after; DROP TABLE proposals_after; ${others.join(';')}; PRAGMA user_version = 4`);
  } finally { queue.close(); }
  const proposed = await (await connect(t, w)).call('cortex_propose_link',
    {record_id: rule, expected_version: 1, condition_id: spec, condition_version: 1});
  assert.equal(proposed.state, 'PENDING');
  assert.match(w.accept(proposed.proposal_id).outcome, /accepted/);
  assert.equal(w.sql('SELECT 1 FROM dependencies').length, 1);
});

test('C4: a program proposes that a note rests on another one, and only a yes makes the link', async t => {
  const w = world(t);
  const spec = w.note(SPEC_A), rule = w.note(RULE_A);
  const mcp = await connect(t, w);
  const ask = {record_id: rule, expected_version: 1, condition_id: spec, condition_version: 1};
  const proposed = await mcp.call('cortex_propose_link', ask);
  assert.equal(proposed.state, 'PENDING');
  assert.equal(w.sql('SELECT 1 FROM dependencies').length, 0);
  const seen = w.show(proposed.proposal_id).replaceAll(/\n\s*\| /g, ' ').replaceAll(/ +/g, ' ');
  assert.ok(seen.includes(RULE_A), seen);
  assert.ok(seen.includes(SPEC_A), seen);
  assert.equal(w.cli('list').status, 0);
  assert.match(w.accept(proposed.proposal_id).outcome, /accepted/);
  assert.equal(w.sql('SELECT condition_id FROM dependencies')[0].condition_id, spec);
  assert.equal((await mcp.call('cortex_proposal_status', {proposal_id: proposed.proposal_id})).state, 'ACCEPTED');
  assert.equal((await mcp.call('cortex_propose_link', ask)).state, 'ALREADY_SAVED');
  w.revoke(spec);
  assert.equal(w.why(rule), 'condition_not_met');
});

test('C4: a link to a note that left or is not there is refused, and one that left while waiting ends the proposal', async t => {
  const w = world(t);
  const spec = w.note(SPEC_A), rule = w.note(RULE_A);
  const mcp = await connect(t, w);
  const refused = async (args: Json) => (await mcp.raw('cortex_propose_link', args)).structuredContent.error as string;
  assert.equal(await refused({record_id: rule, expected_version: 1, condition_id: 'no-existe', condition_version: 1}), 'NOT_FOUND');
  const proposed = await mcp.call('cortex_propose_link', {record_id: rule, expected_version: 1, condition_id: spec, condition_version: 1});
  w.revoke(spec);
  const shown = JSON.parse(w.cli('show', [proposed.proposal_id, '--json']).stdout).proposal as Json;
  assert.equal(w.cli('accept', [proposed.proposal_id, '--hash', shown.payload_hash]).status, 1);
  assert.equal(w.sql('SELECT 1 FROM dependencies').length, 0);
  assert.equal(await refused({record_id: rule, expected_version: 1, condition_id: spec, condition_version: 1}), 'STALE_VERSION');
});

// ── C5 ─────────────────────────────────────────────────────────────────────

test('C5: a withdrawn note keeps no scope and no use, and a withdrawn text is not stored as a value', async t => {
  const w = world(t);
  const id = w.note(RULE_A, {scope: A1, use: 'person'});
  w.revoke(id);
  assert.equal(w.sql('SELECT 1 FROM note_validity').length, 0);
  assert.equal('scope' in w.one(id), false);
  const secret = w.note('clave-inventada-7Q');
  w.revoke(secret);
  const direct = w.run(['observe', w.scopePath, w.database], {idempotency_key: 'z', source_ref: 's', observed_at: '2026-12-20T10:00:00Z',
    text: 'otra nota', scope: {origin: 'clave-inventada-7Q'}});
  assert.equal(direct.status, 1);
  assert.doesNotMatch(direct.stderr, /7Q/);
  const mcp = await connect(t, w);
  // Over MCP nothing says that it was withdrawn (SC-014 rule 5).
  const proposed = await mcp.call('cortex_propose_observe', {text: 'otra nota', scope: {origin: 'clave-inventada-7Q'}});
  assert.equal(proposed.state, 'PENDING');
  const shown = JSON.parse(w.cli('show', [proposed.proposal_id, '--json']).stdout).proposal as Json;
  assert.equal(w.cli('accept', [proposed.proposal_id, '--hash', shown.payload_hash]).status, 1);
  assert.equal(w.sql('SELECT 1 FROM note_validity').length, 0);
});

// ── C6 ─────────────────────────────────────────────────────────────────────

test('C6: a copy in parts carries scope and use; the single export stops; a join says it cannot take them', t => {
  const w = world(t);
  const id = w.note(RULE_A, {scope: A1, use: 'person'});
  const exported = w.run(['export', w.scopePath, w.database], {});
  assert.equal(exported.status, 1);
  assert.match(exported.stderr, /VALIDITY_NOT_CARRIED/);
  const directory = join(w.dir, 'copy');
  process.env.CORTEX_WITHDRAWAL_WATERMARK = w.command('export-set', {directory}).watermark as string;
  t.after(() => { delete process.env.CORTEX_WITHDRAWAL_WATERMARK; });
  assert.equal(w.ok(['check-set', w.scopePath], {directory}).sections.validity, 1);
  const target = join(w.dir, 'restored.sqlite');
  if (existsSync(`${w.database}.withdrawn`)) copyFileSync(`${w.database}.withdrawn`, `${target}.withdrawn`);
  w.command('restore-set', {directory}, target);
  assert.equal(w.why(id, {scope: A1}, target), null);
  assert.equal(w.why(id, {scope: A2}, target), 'scope_mismatch');
  assert.equal(w.why(id, {scope: A1, use: 'person'}, target), null);

  const state = process.env.CORTEX_STATE_DIR!;
  const to = join(w.dir, 'to.sqlite');
  w.command('status', {}, w.database);
  assert.equal(w.run(['observe', w.scopePath, to], {idempotency_key: 'd', source_ref: 's', observed_at: '2026-12-20T10:00:00Z', text: 'destino'}).status, 0);
  const summary = w.run(['summary', '--to', w.scopePath, to, state, '--from', w.scopePath, w.database, state, '--json'],
    undefined, 'scripts/join_stores.ts');
  assert.equal(summary.status, 0, summary.stderr);
  assert.equal(JSON.parse(summary.stdout).cannot_join_yet.source.validity, 1);
});

test('C6: check names a scope that is not of the shape, and an older database gets the table when it is opened', t => {
  const w = world(t);
  const id = w.note(RULE_A, {scope: A1});
  const db = new DatabaseSync(w.database);
  try {
    db.prepare('UPDATE note_validity SET scope=? WHERE id=?').run('una frase', id);
  } finally { db.close(); }
  const checked = w.run(['check', w.scopePath, w.database]);
  assert.match(checked.stdout, /VALIDITY_INVALID/);
  // 10 and 11 are numbers that a database without this table carries: SC-031 wrote the first, SC-032 to SC-035 the second.
  for (const [before, note] of [[9, 'otra nota'], [10, 'y otra más'], [11, 'y una última']] as const) {
    const older = new DatabaseSync(w.database);
    try { older.exec(`DROP TABLE note_validity; PRAGMA user_version = ${before}`); } finally { older.close(); }
    w.note(note, {scope: B1});
    assert.equal(w.sql('PRAGMA user_version')[0].user_version, SCHEMA_VERSION);
    assert.equal(w.sql('SELECT 1 FROM note_validity').length, 1);
  }
});

// ── C7 ─────────────────────────────────────────────────────────────────────

test('C7: the example of the guide, from end to end with the public commands', t => {
  const w = world(t);
  const specA = w.note(SPEC_A), specB = w.note(SPEC_B);
  const ruleA = w.note(RULE_A, {scope: A1}), ruleB = w.note(RULE_B, {scope: B1});
  w.rests(ruleA, specA);
  w.rests(ruleB, specB);
  assert.equal(w.why(ruleA, {scope: A1}), null);
  assert.equal(w.why(ruleB, {scope: B1}), null);
  w.revoke(specA);
  assert.equal(w.why(ruleA, {scope: A1}), 'condition_not_met');
  assert.equal(w.why(ruleB, {scope: B1}), null);
  // There is no rule for A/v2, and the answer says it.
  for (const rule of [ruleB]) assert.equal(w.why(rule, {scope: A2}), 'scope_mismatch');
  assert.equal(w.why(ruleA, {scope: A2}), 'condition_not_met');
});

// ── What a copy may not bring back ─────────────────────────────────────────

// Makes a copy in parts of the database, and gives what restores it into `target` with the ledger as it is by then.
function copied(t: TestContext, w: ReturnType<typeof world>) {
  const directory = join(w.dir, 'copy');
  process.env.CORTEX_WITHDRAWAL_WATERMARK = w.command('export-set', {directory}).watermark as string;
  t.after(() => { delete process.env.CORTEX_WITHDRAWAL_WATERMARK; });
  const target = join(w.dir, 'restored.sqlite');
  const restore = (...flags: string[]) => {
    copyFileSync(`${w.database}.withdrawn`, `${target}.withdrawn`);
    return w.run(['restore-set', w.scopePath, target, ...flags], {directory});
  };
  return {directory, target, restore};
}
const rowsOf = (database: string) => {
  const db = new DatabaseSync(database, {readOnly: true});
  try { return db.prepare('SELECT id FROM note_validity ORDER BY rowid').all().map(row => String(row.id)); } finally { db.close(); }
};

test('C5: restoring an older copy in parts gives a withdrawn note no scope back, and asks before a withdrawn text comes back as a value', t => {
  const w = world(t);
  const left = w.note(RULE_A, {scope: {origin: 'ALFA9'}, use: 'person'});
  const keeps = w.note(RULE_B, {scope: {origin: 'clave-7Q'}});
  const secret = w.note('clave-7Q');
  const copy = copied(t, w);
  w.revoke(left);
  w.revoke(secret);
  const stopped = copy.restore();
  assert.equal(stopped.status, 1, stopped.stdout);
  assert.equal(JSON.parse(stopped.stderr).error, 'WITHDRAWN_BEFORE');
  assert.deepEqual(JSON.parse(stopped.stderr).record_ids, [keeps]);
  assert.doesNotMatch(stopped.stderr, /7Q/);
  assert.equal(existsSync(copy.target) ? rowsOf(copy.target).length : 0, 0);
  const kept = copy.restore('--keep', keeps);
  assert.equal(kept.status, 0, kept.stderr);
  assert.deepEqual(rowsOf(copy.target), [keeps]);
});

test('C5: a copy in parts of a database older than its ledger does not take the scope of a note withdrawn since', t => {
  const w = world(t);
  const left = w.note(RULE_A, {scope: A1}), stays = w.note(RULE_B, {scope: B1});
  const older = join(w.dir, 'older.sqlite');
  copyFileSync(w.database, older);
  w.revoke(left);
  copyFileSync(older, w.database);
  assert.deepEqual(rowsOf(w.database), [left, stays]);
  const {directory} = copied(t, w);
  assert.equal(w.ok(['check-set', w.scopePath], {directory}).sections.validity, 1);
});

test('C6: a join says before it replaces a note of the destination that says where it holds, also when the source says nothing', t => {
  const w = world(t);
  const old = w.note('el pozo inventado se limpia en abril');
  const to = join(w.dir, 'to.sqlite');
  copyFileSync(w.database, to);
  // Each side gets its ledger with a write of its own.
  w.command('observe', {idempotency_key: 'd', source_ref: 's', observed_at: '2026-12-20T10:00:00Z', text: 'destino'}, to);
  w.note('origen');
  const db = new DatabaseSync(to);
  try { db.prepare("INSERT INTO note_validity VALUES(?,?,?,NULL)").run(scope.namespace, old, JSON.stringify(A1)); } finally { db.close(); }
  w.command('batch', {schema_version: 1, observe: [{idempotency_key: 'm', source_ref: 's', observed_at: '2026-12-20T10:00:00Z',
    text: 'el pozo inventado se limpia en mayo', replaces: [{record_id: old, expected_version: 1}]}]});
  const state = process.env.CORTEX_STATE_DIR!;
  const summary = (answers: Json) => {
    const file = join(w.dir, 'answers.json');
    writeFileSync(file, JSON.stringify(answers));
    const done = w.run(['summary', '--to', w.scopePath, to, state, '--from', w.scopePath, w.database, state, '--answers', file, '--json'],
      undefined, 'scripts/join_stores.ts');
    assert.equal(done.status, 0, done.stderr);
    return JSON.parse(done.stdout) as Json;
  };
  const [choice] = summary({}).choices;
  assert.equal(choice.kind, 'replaced_in_source');
  assert.deepEqual(summary({[choice.choice]: 'replace'}).cannot_join_yet.destination, [old]);
  assert.deepEqual(summary({[choice.choice]: 'keep'}).cannot_join_yet.destination, []);
});

// ── The tidy tray ──────────────────────────────────────────────────────────

// The tray and the database open for `use`.
function tidied<T>(w: ReturnType<typeof world>, use: (tidy: TidyStore, main: Store) => T): T {
  const tidy = new TidyStore(w.proposals, {mainPath: w.database});
  try {
    const main = new Store(w.database);
    try { return use(tidy, main); } finally { main.close(); }
  } finally { tidy.close(); }
}
const alike = (a: string, b: string): Candidate => ({kind: 'similar', reason: 'spacing_or_accents', notes: [a, b].map(record_id => ({record_id, version: 1}))});

test('the tidy rules propose no card of two notes that do not say the same of where they hold or what for', t => {
  const w = world(t);
  const a = w.note(RULE_A, {scope: A1});
  const b = w.note(RULE_A, {scope: B1});
  const copy = w.note(RULE_A, {scope: A1}), copyB = w.note(RULE_A, {scope: B1});
  w.note('El taller inventado abre los lunes por la tarde', {use: 'person'});
  w.note('el taller inventado abre los lunes por la tarde.');
  w.ok(['ordenar', 'buscar', w.scopePath, w.database, w.proposals, '--json']);
  const cards = (kind: string) => w.ok(['ordenar', 'ver', w.scopePath, w.database, w.proposals, kind, '--json']).cards as Json[];
  assert.deepEqual(cards('repeated').map(card => card.notes.map((note: Json) => note.record_id)), [[a, copy], [b, copyB]]);
  assert.deepEqual(cards('similar'), []);
});

test('a yes that would merge notes of two scopes does not apply that card, the others are applied, and the card shows both', t => {
  const w = world(t);
  const pairs = [['La ruta inventada uno', A1, A1], ['La ruta inventada dos', A1, B1], ['La ruta inventada tres', B1, B1]] as const;
  const ids = pairs.map(([text, one, other]) => [w.note(text, {scope: one, use: 'person'}), w.note(`${text}.`, {scope: other, use: 'person'})]);
  const shown = tidied(w, (tidy, main) => {
    tidy.propose(main, scope, 'rule', ids.map(([a, b]) => alike(a!, b!)));
    return showBatch(tidy, main, scope, 'similar');
  });
  assert.deepEqual(shown.cards.map(card => card.notes.map(note => note.scope)), pairs.map(([, one, other]) => [one, other]));
  const text = w.run(['ordenar', 'ver', w.scopePath, w.database, w.proposals, 'similar']).stdout;
  assert.match(text, /Ámbito: format=v1, origin=B/);
  assert.match(text, /Uso permitido: en cualquier proyecto tuyo/);
  const reply = tidied(w, (tidy, main) => applyBatch(tidy, main, scope, {schema_version: 1, kind: 'similar', batch_hash: shown.batch_hash,
    cards: shown.cards.map(card => ({proposal_id: card.proposal_id, card_hash: card.card_hash, answer: 'keep', record_id: card.notes[0]!.record_id}))}));
  assert.deepEqual(reply.cards.map(card => card.code ?? card.outcome), ['applied', 'SCOPES_DIFFER', 'applied']);
  assert.equal(w.why(ids[1]![0]!, {scope: A1}), null);
  assert.equal(w.why(ids[1]![1]!, {scope: B1}), null);
});

test('a criterion of the person does not cover a pair of two scopes', t => {
  const w = world(t);
  const same = [w.note('La ruta inventada cuatro', {scope: A1}), w.note('la ruta inventada cuatro', {scope: A1})];
  const other = [w.note('La ruta inventada cinco', {scope: A1}), w.note('la ruta inventada cinco', {scope: B1})];
  const held = [{criterion_id: 'c', via: 'terminal', rule: {kind: 'similar', action: 'keep_oldest'}} as Criterion];
  const asked = ([a, b]: string[]) => tidied(w, (_, main) => resolution(main, scope, held, {...alike(a!, b!), said_by: {source: 'rule', model: null}}));
  assert.equal(asked(same).change?.kept, same[0]);
  assert.deepEqual(asked(other), {criteria: []});
});

test('a union of notes of two scopes is not proposed', t => {
  const w = world(t);
  const note = (second: string, held: Json) => w.note(`La nave inventada abre a las ocho. ${second}`, {project: 'faro', scope: held});
  const a = note('Cierra a las tres.', A1), b = note('Los sábados no abre.', A1), c = note('Los lunes no abre.', B1);
  const union = (one: string, other: string): Candidate => ({kind: 'union', reason: 'each_adds', notes: [one, other].map(record_id => ({record_id, version: 1})),
    sentences: [{record_id: one, sentence: 1}, {record_id: one, sentence: 2}, {record_id: other, sentence: 2}]});
  const said = (one: string, other: string) => tidied(w, (tidy, main) => tidy.propose(main, scope, {model: 'inventado'}, [union(one, other)]));
  assert.equal(said(a, b).added.length, 1);
  assert.equal(said(a, c).not_joinable, 1);
});

// ── What the view of a link promises ───────────────────────────────────────

const setAsideNow = (w: ReturnType<typeof world>, id: string) =>
  assert.equal(w.run(['set-aside', w.scopePath, w.database, id, '--version', '1', '--yes']).status, 0);

test('C4: a link that a yes would not make is not proposed: a circle, or a note set aside', async t => {
  const w = world(t);
  const a = w.note(SPEC_A), b = w.note(RULE_A), c = w.note(SPEC_B);
  w.rests(b, a);
  setAsideNow(w, c);
  const mcp = await connect(t, w);
  const link = (record_id: string, condition_id: string) => ({record_id, expected_version: 1, condition_id, condition_version: 1});
  await assert.rejects(mcp.raw('cortex_propose_link', link(a, b)), (error: any) => error.data?.code === 'INVALID_INPUT' && /circle/.test(error.message));
  assert.equal((await mcp.raw('cortex_propose_link', link(b, c))).structuredContent.error, 'STALE_VERSION');
});

test('C4: a proposed link that became a circle, or whose condition was set aside, says that a yes will not link, and a yes ends it', async t => {
  for (const [name, later] of [['circle', (w: ReturnType<typeof world>, rule: string, spec: string) => void w.rests(spec, rule)],
    ['set aside', (w: ReturnType<typeof world>, _: string, spec: string) => setAsideNow(w, spec)]] as const) {
    const w = world(t);
    const spec = w.note(SPEC_A), rule = w.note(RULE_A);
    const mcp = await connect(t, w);
    const proposed = await mcp.call('cortex_propose_link', {record_id: rule, expected_version: 1, condition_id: spec, condition_version: 1});
    later(w, rule, spec);
    const shown = JSON.parse(w.cli('show', [proposed.proposal_id, '--json']).stdout).proposal as Json;
    assert.equal(shown.effect.code, name === 'circle' ? 'nothing_changed' : 'target_set_aside', name);
    assert.match(shown.effects.if_accepted, /^No se enlazará nada/, name);
    assert.equal(w.cli('accept', [proposed.proposal_id, '--hash', shown.payload_hash]).status, 1, name);
    assert.equal((await mcp.call('cortex_proposal_status', {proposal_id: proposed.proposal_id})).state, 'FAILED', name);
    assert.equal(w.sql('SELECT 1 FROM dependencies WHERE dependent_id=?', rule).length, 0, name);
  }
});

test('C3: a proposal of before the last restore of the database is not told as waiting', async t => {
  const w = world(t);
  const mcp = await connect(t, w);
  const {proposal_id} = await mcp.call('cortex_propose_observe', {text: 'regla de antes'});
  assert.equal(w.why(proposal_id), 'pending');
  const db = new DatabaseSync(w.database);
  // What a restore leaves: another mark, and a store of proposals that has not been opened since.
  try { db.exec("UPDATE cortex_meta SET value='otra-marca' WHERE key='restore_mark'"); } finally { db.close(); }
  assert.equal(w.why(proposal_id), 'not_found');
});
