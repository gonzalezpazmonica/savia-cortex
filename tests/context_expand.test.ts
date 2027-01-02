import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test, type TestContext } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { MAX_ADDED } from '../src/context.ts';
import { record } from '../src/review.ts';
import { Store } from '../src/store.ts';
import { NODE_FLAGS, root } from './support/proposals.ts';

// SC-011 annex A2 (PROPOSED), docs/contracts/context-v0.md: one round over what the elements rest on. All data is invented.
type Dict = Record<string, any>;
const scope = {principal: 'fixture', namespace: 'alpha'};
const foreign = {principal: 'fixture', namespace: 'beta'};
const SECTIONS = ['claims', 'notes', 'objections', 'pending', 'gaps'] as const;
const MIN = 4096, MAX = 32768;

let counter = 0;
const key = () => `x-${++counter}`;

function world(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'cortex-expand-'));
  const path = join(dir, 'store.db');
  const store = new Store(path);
  const opened = [store];
  t.after(() => { for (const one of opened) try { one.close(); } catch { /* closed */ } rmSync(dir, {recursive: true, force: true}); });
  const run = (op: string, input: Dict, at = scope) => store.execute(at, op as never, input) as Dict;
  let ref = 0;
  const note = (text: string, extra: Dict = {}, at = scope) => run('observe', {idempotency_key: key(),
    source_ref: `synthetic:${++ref}`, observed_at: '2026-12-20T10:00:00.000Z', text, ...extra}, at).record_id as string;
  const revoke = (record_id: string) => run('revoke', {record_id, expected_version: 1, reason: 'invented', idempotency_key: key()});
  const correct = (id: string, text: string) => store.acceptProposal(scope, key(), {operation: 'correct', record_id: id,
    expected_version: 1, text, change_reason: 'invented', provenance: {source_ref: 'synthetic:new', observed_at: '2026-12-20T10:00:00.000Z'}},
  () => {}).record_id;
  const claim = (spec: Dict, at = scope) => run('claim_add', {idempotency_key: key(), ...spec}, at).claim_id as string;
  const link = async (dependent_id: string, condition_id: string, group?: string) =>
    (await import('../src/dependencies_cli.ts')).depends(path, scope, 'add', {dependent_id, condition_id, group});
  const reader = (file = path) => {
    const one = new Store(file, true);
    opened.push(one);
    return (one.reader(scope) as Dict).context as (input: Dict, budget?: Dict) => Dict;
  };
  const ask = (intent: string, extra: Dict = {}) => reader()({intent, ...extra});
  const wide = (intent: string, extra: Dict = {}) => ask(intent, {expand: true, ...extra});
  return {dir, path, store, run, note, revoke, correct, claim, link, reader, ask, wide};
}

const ids = (items: Dict[]) => items.map(item => item.id);
const everyId = (reply: Dict) => SECTIONS.flatMap(name => ids(reply[name]));
const added = (reply: Dict) => SECTIONS.flatMap(name => reply[name].filter((item: Dict) => item.expanded_from !== undefined)
  .map((item: Dict) => [name, item.id, item.expanded_from]));
const code = (use: () => unknown) => {
  try { use(); } catch (error) { return (error as Dict).code; }
  return 'served';
};
// The rule says the words of the question; what makes the exception does not.
const RULE = 'Los pedidos del almacén Enebro salen siempre por la mañana';
const EXCEPTION = 'Con helada se espera al mediodía';

// ── C1 and C2 (the acceptance cases of C6 are in tests/context.test.ts) ─────

test('A2 C1: without the field, or with it false, the bytes are the same', async t => {
  const w = world(t);
  const [rule, exception] = [w.note(RULE), w.note(EXCEPTION)];
  await w.link(rule, exception);
  for (const extra of [{}, {layer: 'card'}, {max_bytes: MIN}]) {
    const plain = JSON.stringify(w.ask('almacén Enebro', extra));
    assert.equal(JSON.stringify(w.ask('almacén Enebro', {...extra, expand: false})), plain);
    assert.ok(!plain.includes('expan'));
  }
  for (const input of [{intent: 'x', expand: 'yes'}, {intent: 'x', expand: 1}, {intent: 'x', expand: null},
    {layer: 'source', record_id: rule, version: 1, expand: true}]) {
    assert.equal(code(() => w.reader()(input)), 'INVALID_INPUT', JSON.stringify(input));
  }
});

test('A2 C1: the support of a claim and of a gap is followed, every note of it', t => {
  const w = world(t);
  const [a, copy, b, c] = [w.note('Acta primera'), w.note('Acta primera, reenviada'), w.note('Acta segunda'), w.note('Acta tercera')];
  const stands = w.claim({statement: 'El almacén Enebro cierra en agosto', threshold: 2,
    support: [{record_id: a, group: 'a'}, {record_id: copy, derived_from: a}, {record_id: b, group: 'b'}]});
  // A claim without enough support is told because a note of it matched.
  const register = w.note('El almacén Enebro tiene un registro');
  const gap = w.claim({statement: 'El almacén Enebro abre los domingos', threshold: 3,
    support: [{record_id: register, group: 'c'}, {record_id: c, group: 'd'}]});
  const reply = w.wide('almacén Enebro');
  assert.deepEqual([ids(reply.claims), ids(reply.gaps)], [[stands], [gap]]);
  // Two of one origin count once as support, and each may say something of its own.
  assert.deepEqual(added(reply), [['notes', a, stands], ['notes', copy, stands], ['notes', b, stands], ['notes', c, gap]]);
  assert.ok(!JSON.stringify(reply).includes('abre los domingos'), 'the sentence of a claim that does not stand');
});

test('A2 C1: of a claim that waits for a condition the support is not followed', async t => {
  const w = world(t);
  const [held, other, gone] = [w.note('El almacén Enebro tiene un acta'), w.note('Acta del cuarto azul'), w.note('El termómetro funciona')];
  const said = w.claim({statement: 'Frase inventada', support: [{record_id: held, group: 'a'}, {record_id: other, group: 'b'}]});
  await w.link(said, gone);
  w.revoke(gone);
  const reply = w.wide('almacén Enebro');
  assert.deepEqual([ids(reply.pending), added(reply), reply.coverage.expansion], [[said], [], {added: 0, left_out: 0, other_project: 0}]);
  assert.ok(!everyId(reply).includes(other) && !JSON.stringify(reply).includes('cuarto azul'));
});

test('A2 C2: one round only', async t => {
  const w = world(t);
  const [rule, second, third] = [w.note(RULE), w.note(EXCEPTION), w.note('La sal está en el cuarto azul')];
  await w.link(rule, second);
  await w.link(second, third);
  const reply = w.wide('almacén Enebro');
  assert.deepEqual(added(reply), [['notes', second, rule]]);
  assert.ok(!JSON.stringify(reply).includes('cuarto azul'));
});

test('A2 C2: elements that only come together do not go over the most that is added', async t => {
  const w = world(t);
  const rule = w.note(RULE);
  const conditions = Array.from({length: MAX_ADDED - 1}, (_, i) => w.note(`Condición inventada ${i}`));
  for (const id of conditions) await w.link(rule, id);
  // The last condition is disputed: it brings a claim and its objection with it, and there is one place left.
  const [disputed, against] = [w.note('Con viento se espera a la noche'), w.note('Nunca se espera')];
  w.claim({statement: 'Se espera si hay viento', support: [{record_id: disputed, group: 'a'}], contradiction: [{record_id: against, group: 'b'}]});
  await w.link(rule, disputed);
  const reply = w.wide('almacén Enebro', {max_bytes: MAX});
  assert.deepEqual(added(reply).map(([, id]) => id), conditions);
  assert.deepEqual([reply.coverage.expansion, reply.objections], [{added: MAX_ADDED - 1, left_out: 1, other_project: 0}, []]);
});

test('A2 C2: what is added counts in the work cap, and the deadline holds', async t => {
  const w = world(t);
  const rule = w.note(RULE);
  for (let i = 0; i < 6; i++) await w.link(rule, w.note(`Condición inventada ${i}`));
  // One reader for every cap, and a bounded search: a refusal of the request must not loop.
  const read = w.reader();
  const need = (expand: boolean) => {
    for (let workCap = 1; workCap <= 200; workCap++) {
      if (code(() => read({intent: 'almacén Enebro', expand}, {deadlineMs: 600_000, workCap})) === 'served') return workCap;
    }
    return assert.fail(`no cap up to 200 serves expand ${expand}`);
  };
  assert.equal(need(true), need(false) + 6);
  assert.equal(code(() => read({intent: 'almacén Enebro', expand: true}, {deadlineMs: -1, workCap: 100})), 'DEADLINE_EXCEEDED');
});

// ── C3: one test for each filter ───────────────────────────────────────────

test('A2 C3: a condition of another namespace is not fetched, named or counted', async t => {
  const w = world(t);
  const [rule, exception] = [w.note(RULE), w.note(EXCEPTION)];
  await w.link(rule, exception);
  const there = w.note('Texto de otro espacio', {}, foreign);
  const db = new DatabaseSync(w.path);
  db.prepare('UPDATE dependencies SET condition_id=? WHERE condition_id=?').run(there, exception);
  db.close();
  const reply = w.wide('almacén Enebro');
  assert.deepEqual([added(reply), reply.coverage.expansion], [[], {added: 0, left_out: 0, other_project: 0}]);
  assert.ok(!JSON.stringify(reply).includes(there) && !JSON.stringify(reply).includes('otro espacio'));
});

test('A2 C3: a condition of another project, or of none, is not fetched and is counted', async t => {
  const w = world(t);
  const rule = w.note(RULE, {project: 'uno'});
  const other = w.note('Texto del proyecto dos', {project: 'dos'});
  const none = w.note('Texto sin proyecto');
  const source = w.note('Acta del proyecto dos', {project: 'dos'});
  const said = w.claim({statement: 'Frase del proyecto dos', support: [{record_id: source, group: 'g'}]});
  for (const id of [other, none, said]) await w.link(rule, id);
  const reply = w.wide('almacén Enebro', {project: 'uno'});
  assert.deepEqual([everyId(reply), reply.coverage.expansion], [[rule], {added: 0, left_out: 0, other_project: 3}]);
  for (const part of [other, none, said, source, 'proyecto dos', 'sin proyecto']) assert.ok(!JSON.stringify(reply).includes(part), part);
  // Without a project they are all of the namespace.
  assert.deepEqual(added(w.wide('almacén Enebro')).map(([, id]) => id), [said, other, none]);
});

test('A2 C3: a withdrawn condition gives nothing, and no count either', async t => {
  const w = world(t);
  const [rule, exception] = [w.note(RULE, {project: 'uno'}), w.note(EXCEPTION, {project: 'uno'})];
  await w.link(rule, exception);
  w.revoke(exception);
  for (const extra of [{}, {project: 'uno'}]) {
    const reply = w.wide('almacén Enebro', extra);
    assert.deepEqual([added(reply), reply.coverage.expansion], [[], {added: 0, left_out: 0, other_project: 0}]);
    assert.ok(!JSON.stringify(reply).includes(exception) && !JSON.stringify(reply).includes('helada'));
  }
});

test('A2 C3: a corrected condition gives the note in force, never the old text', async t => {
  const w = world(t);
  const [rule, exception] = [w.note(RULE), w.note(EXCEPTION)];
  await w.link(rule, exception);
  const next = w.correct(exception, 'Con nieve se espera a la tarde');
  const reply = w.wide('almacén Enebro');
  assert.deepEqual(added(reply), [['notes', next, rule]]);
  assert.ok(!JSON.stringify(reply).includes('helada') && !JSON.stringify(reply).includes(exception));
});

test('A2 C3: what a newer ledger hides is not fetched or counted', async t => {
  const w = world(t);
  const [rule, exception] = [w.note(RULE), w.note(EXCEPTION)];
  await w.link(rule, exception);
  const file = join(w.dir, 'older.db');
  copyFileSync(w.path, file);
  w.revoke(exception);
  copyFileSync(`${w.path}.withdrawn`, `${file}.withdrawn`);
  const reply = w.reader(file)({intent: 'almacén Enebro', expand: true});
  assert.deepEqual([added(reply), reply.coverage.expansion], [[], {added: 0, left_out: 0, other_project: 0}]);
  assert.ok(!JSON.stringify(reply).includes(exception) && !JSON.stringify(reply).includes('helada'));
});

test('A2 C3: what is added and waits for a condition is in pending, and a claim without its sentence', async t => {
  const w = world(t);
  const [rule, exception, gone] = [w.note(RULE), w.note(EXCEPTION), w.note('El termómetro funciona')];
  const source = w.note('Acta inventada');
  const said = w.claim({statement: 'Frase que ya no vale', support: [{record_id: source, group: 'g'}]});
  await w.link(exception, gone);
  await w.link(said, gone);
  await w.link(rule, exception);
  await w.link(rule, said);
  w.revoke(gone);
  // The rule waits with them: it is found all the same.
  const reply = w.wide('almacén Enebro');
  assert.deepEqual(added(reply), [['pending', exception, rule], ['pending', said, rule]]);
  assert.deepEqual(reply.pending.slice(1).map((item: Dict) => [item.state, item.first_line]), [['condition_not_met', EXCEPTION], ['condition_not_met', null]]);
  assert.ok(!JSON.stringify(reply).includes('ya no vale'));
});

test('A2 C3: the note of an intention is never brought as a note', async t => {
  const w = world(t);
  const rule = w.note(RULE);
  const {runAgenda} = await import('../src/agenda.ts') as Dict;
  const {agenda_id} = runAgenda(w.store, scope, 'add', {text: 'Revisar la caldera inventada', source_ref: 'synthetic:t',
    observed_at: '2026-12-20T10:00:00.000Z', idempotency_key: 't', type: 'intention', match: 'all',
    conditions: [{on: 'date', at: '2099-01-01T00:00:00.000Z'}], expires_at: '2099-02-01T00:00:00.000Z'});
  await w.link(rule, agenda_id);
  const reply = w.wide('almacén Enebro');
  assert.deepEqual([added(reply), reply.coverage.expansion], [[], {added: 0, left_out: 0, other_project: 0}]);
  assert.ok(!JSON.stringify(reply).includes('caldera'));
});

test('A2 C3: what is added comes with its objections, or not at all', async t => {
  const w = world(t);
  const [rule, exception] = [w.note(RULE), w.note(EXCEPTION)];
  const support = w.note('Acta inventada', {source_ref: `ref ${'s'.repeat(900)}`});
  const against = w.note(`Nunca se espera. ${'relleno inventado '.repeat(40)}`, {source_ref: `ref ${'r'.repeat(900)}`});
  const said = w.claim({statement: 'Se espera si hiela', support: [{record_id: exception, group: 'a'}, {record_id: support, group: 'c'}],
    contradiction: [{record_id: against, group: 'b'}]});
  await w.link(rule, exception);
  const reply = w.wide('almacén Enebro', {max_bytes: MAX});
  assert.deepEqual([ids(reply.claims), ids(reply.objections), reply.state], [[said], [against], 'disputed']);
  assert.deepEqual(added(reply), [['claims', said, rule], ['notes', exception, rule], ['objections', against, rule]]);
  assert.deepEqual(reply.coverage.expansion, {added: 3, left_out: 0, other_project: 0});
  const small = w.wide('almacén Enebro', {max_bytes: MIN});
  assert.deepEqual([everyId(small), small.coverage.expansion], [[rule], {added: 0, left_out: 1, other_project: 0}]);
});

test('A2 C3: a claim whose every support was withdrawn is not brought and is not counted', t => {
  return emptied(t);
});

async function emptied(t: TestContext) {
  const w = world(t);
  const rule = w.note(RULE);
  const source = w.note('Acta que se retira');
  const said = w.claim({statement: 'Frase que se apoyaba en ella', support: [{record_id: source, group: 'g'}]});
  await w.link(rule, said);
  w.revoke(source);
  const reply = w.wide('almacén Enebro');
  assert.deepEqual([added(reply), reply.coverage.expansion], [[], {added: 0, left_out: 0, other_project: 0}]);
  assert.ok(!JSON.stringify(reply).includes('se apoyaba') && !JSON.stringify(reply).includes('se retira'));
}

test('A2 C3: a condition that is disputed from another project is not brought alone', async t => {
  const w = world(t);
  const [rule, exception] = [w.note(RULE, {project: 'uno'}), w.note(EXCEPTION, {project: 'uno'})];
  const [backing, against] = [w.note('Acta inventada', {project: 'uno'}), w.note('Nunca se espera', {project: 'dos'})];
  const said = w.claim({statement: 'Se espera si hiela', support: [{record_id: exception, group: 'a'}, {record_id: backing, group: 'c'}],
    contradiction: [{record_id: against, group: 'b'}]});
  await w.link(rule, exception);
  const reply = w.wide('almacén Enebro', {project: 'uno'});
  assert.deepEqual([everyId(reply), reply.coverage.expansion], [[rule], {added: 0, left_out: 0, other_project: 1}]);
  // The rule names what it rests on, as without the field.
  for (const part of [against, said, 'helada', 'Nunca']) assert.ok(!JSON.stringify(reply).includes(part), part);
  assert.deepEqual(added(w.wide('almacén Enebro')).map(([, id]) => id), [said, exception, against]);
});

test('A2 C3: what matched the words is not marked, and is not brought twice', async t => {
  const w = world(t);
  const [rule, second] = [w.note(RULE), w.note('El almacén Enebro tiene dos puertas')];
  await w.link(rule, second);
  const reply = w.wide('almacén Enebro');
  assert.deepEqual([everyId(reply).sort(), added(reply), reply.coverage.expansion], [[rule, second].sort(), [], {added: 0, left_out: 0, other_project: 0}]);
});

// A rule of the project `uno` and an exception of its own that a claim declares disputed from `dos`.
async function disputedElsewhere(w: ReturnType<typeof world>, long: Dict = {}) {
  const uno = (text: string, extra: Dict = {}) => w.note(text, {project: 'uno', ...extra});
  const rule = uno(RULE, long.rule);
  const exception = uno(`${EXCEPTION}. ${long.filler ?? ''}`, long.exception);
  w.claim({statement: 'Se espera si hiela', support: [{record_id: exception, group: 'a'}, {record_id: uno('Acta inventada'), group: 'c'}],
    contradiction: [{record_id: w.note('Nunca se espera', {project: 'dos'}), group: 'b'}]});
  await w.link(rule, exception);
  return {uno, rule, exception};
}

test('A2 C2: what the project leaves out is counted as such at every cap, never as left without room', async t => {
  const w = world(t);
  const {rule, exception} = await disputedElsewhere(w, {filler: 'relleno inventado '.repeat(40),
    rule: {source_ref: `ref ${'r'.repeat(900)}`}, exception: {source_ref: `ref ${'\u200b'.repeat(300)}`}});
  // Without the project it is there for the reader, and at the smallest cap there is no room for it.
  assert.equal(w.wide('almacén Enebro', {max_bytes: MIN}).coverage.expansion.left_out, 1);
  const read = w.reader();
  for (let max_bytes = MIN; max_bytes <= 3 * MIN; max_bytes += 128) {
    const reply = read({intent: 'almacén Enebro', expand: true, project: 'uno', max_bytes});
    assert.deepEqual([ids(reply.notes), reply.coverage.expansion, reply.reasons], [[rule], {added: 0, left_out: 0, other_project: 1}, []], `${max_bytes}`);
    assert.ok(!everyId(reply).includes(exception), `${max_bytes}`);
  }
});

test('A2 C2: the hidden objection may be against what only comes along, and it counts the same', async t => {
  const w = world(t);
  const uno = (text: string) => w.note(text, {project: 'uno'});
  const [rule, exception, against] = [uno(RULE), uno(EXCEPTION), uno('Nunca se espera')];
  w.claim({statement: 'Se espera si hiela', support: [{record_id: exception, group: 'a'}], contradiction: [{record_id: against, group: 'b'}]});
  // The objection of the exception is itself disputed, from the other project.
  w.claim({statement: 'El acta de la espera vale', support: [{record_id: against, group: 'c'}],
    contradiction: [{record_id: w.note('No vale', {project: 'dos'}), group: 'd'}]});
  await w.link(rule, exception);
  const reply = w.wide('almacén Enebro', {project: 'uno', max_bytes: MAX});
  assert.deepEqual([everyId(reply), reply.coverage.expansion], [[rule], {added: 0, left_out: 0, other_project: 1}]);
});

test('A2 C2: with the most already added, what the project leaves out is still counted as such', async t => {
  const w = world(t);
  const uno = (text: string) => w.note(text, {project: 'uno'});
  const rule = uno(RULE);
  const conditions = Array.from({length: MAX_ADDED}, (_, i) => uno(`Condición inventada ${i}`));
  for (const id of conditions) await w.link(rule, id);
  const exception = uno(EXCEPTION);
  w.claim({statement: 'Se espera si hiela', support: [{record_id: exception, group: 'a'}, {record_id: uno('Acta inventada'), group: 'c'}],
    contradiction: [{record_id: w.note('Nunca se espera', {project: 'dos'}), group: 'b'}]});
  await w.link(rule, exception);
  const reply = w.wide('almacén Enebro', {project: 'uno', max_bytes: MAX});
  assert.deepEqual(added(reply).map(([, id]) => id), conditions);
  assert.deepEqual([reply.coverage.expansion, reply.reasons, reply.state], [{added: MAX_ADDED, left_out: 0, other_project: 1}, [], 'sufficient']);
});

test('A2 C2: a copy that matched the words and is added is not told as one that did not', t => {
  const w = world(t);
  const [a, copy] = [w.note('El almacén Enebro, primera'), w.note('El almacén Enebro, reenviada')];
  const said = w.claim({statement: 'Frase inventada', support: [{record_id: a, group: 'a'}, {record_id: copy, derived_from: a}]});
  const brought = added(w.wide('almacén Enebro'));
  assert.equal(brought.length, 1);
  assert.deepEqual([brought[0][0], brought[0][2], [a, copy].includes(brought[0][1])], ['notes', said, true]);
  const file = join(w.dir, 'scope.json');
  writeFileSync(file, JSON.stringify(scope));
  const shown = spawnSync(process.execPath, [...NODE_FLAGS, 'src/cli.ts', 'context', file, w.path],
    {cwd: root, encoding: 'utf8', env: process.env, input: JSON.stringify({intent: 'almacén Enebro', expand: true})});
  assert.equal(shown.status, 0, shown.stderr);
  assert.ok(shown.stdout.includes(`traído por ampliación desde ${said}`), shown.stdout);
  assert.ok(!shown.stdout.includes('no por las palabras'), shown.stdout);
});

// ── C4 ─────────────────────────────────────────────────────────────────────

test('A2 C4: the snapshot moves with what the packet shows and with nothing else', async t => {
  const w = world(t);
  const [rule, exception] = [w.note(RULE), w.note(EXCEPTION)];
  await w.link(rule, exception);
  const first = w.wide('almacén Enebro');
  assert.notEqual(first.snapshot, w.ask('almacén Enebro').snapshot);
  w.note('Algo sin relación');
  w.note(RULE, {}, foreign);
  assert.equal(JSON.stringify(w.wide('almacén Enebro')), JSON.stringify(first));
  // A card does not show what an element rests on, so a link of the second round changes nothing there.
  const card = () => w.wide('almacén Enebro', {layer: 'card'});
  const carded = card();
  const extra = w.note('Con viento se espera a la noche');
  await w.link(exception, extra);
  assert.equal(JSON.stringify(card()), JSON.stringify(carded), 'a second round is not shown');
  await w.link(rule, extra);
  assert.notEqual(card().snapshot, carded.snapshot);
});

test('A2 C4: the snapshot moves when only the element that something came from changes', async t => {
  const w = world(t);
  const second = w.note('El almacén Enebro tiene dos puertas');
  const first = w.note(RULE);
  const exception = w.note(EXCEPTION);
  await w.link(second, exception);
  const card = () => w.wide('almacén Enebro', {layer: 'card'});
  const before = card();
  assert.deepEqual(added(before), [['notes', exception, second]]);
  await w.link(first, exception);
  const after = card();
  assert.deepEqual(added(after), [['notes', exception, first]]);
  assert.notEqual(after.snapshot, before.snapshot);
});

// ── C5: the command and MCP ────────────────────────────────────────────────

test('A2 C5: the command and cortex_context give the same, and the input stays closed', async t => {
  const w = world(t);
  const [rule, exception] = [w.note(RULE), w.note(EXCEPTION)];
  await w.link(rule, exception);
  const file = join(w.dir, 'scope.json');
  writeFileSync(file, JSON.stringify(scope));
  const input = {intent: 'almacén Enebro', expand: true};
  const cli = (args: string[]) => spawnSync(process.execPath, [...NODE_FLAGS, 'src/cli.ts', 'context', file, w.path, ...args],
    {cwd: root, encoding: 'utf8', env: process.env, input: JSON.stringify(input)});
  const json = cli(['--json']);
  assert.equal(json.status, 0, json.stderr);
  const shown = cli([]);
  assert.ok(shown.stdout.includes(`traído por ampliación desde ${rule}`), shown.stdout);
  const client = new Client({name: 'cortex-expand-test', version: '1.0.0'});
  await client.connect(new StdioClientTransport({command: process.execPath, stderr: 'ignore', cwd: root,
    args: [...NODE_FLAGS, 'src/mcp.ts', file, w.path], env: {...process.env as Record<string, string>}}));
  t.after(() => client.close());
  const tool = (await client.listTools()).tools.find(one => one.name === 'cortex_context') as Dict;
  assert.deepEqual([tool.inputSchema.additionalProperties, tool.inputSchema.properties.expand.type], [false, 'boolean']);
  const reply = await client.callTool({name: 'cortex_context', arguments: input}) as Dict;
  assert.deepEqual(reply.structuredContent.data, JSON.parse(json.stdout));
  assert.deepEqual(added(reply.structuredContent.data), [['notes', exception, rule]]);
  await assert.rejects(client.callTool({name: 'cortex_context', arguments: {intent: 'x', expand: 'yes'}}));
});

// ── SC-036: a note that says where it holds and what for ───────────────────

test('A2 C3: a note that cannot be used here is brought as it is when the words match it', async t => {
  const w = world(t);
  const rule = w.note(RULE, {project: 'uno'});
  const limits = {project: 'uno', scope: {origin: 'enebro-norte'}, use: 'project'};
  const [exception, gone] = [w.note(EXCEPTION, limits), w.note('El termómetro funciona', {project: 'uno'})];
  await w.link(rule, exception);
  const db = new DatabaseSync(w.path);
  record(db, scope.namespace, exception, {review_on: '2026-01-01'}, 'terminal');
  db.close();
  const usable = () => (w.store.reader(scope) as Dict).usable({record_id: exception, expected_version: 1,
    scope: {origin: 'enebro-sur'}, project: 'uno'});
  const both = () => {
    const kept = [];
    for (const layer of ['card', 'summary']) {
      const brought = w.wide('almacén Enebro', {layer});
      const matched = w.ask('helada mediodía', {layer});
      const find = (reply: Dict) => SECTIONS.flatMap(name => reply[name].map((item: Dict) => ({name, item})))
        .find(one => one.item.id === exception)!;
      const {expanded_from, ...item} = find(brought).item;
      assert.equal(expanded_from, rule, layer);
      assert.deepEqual({name: find(brought).name, item}, find(matched), layer);
      // Neither way tells the conditions: they are what cortex_usable is asked with.
      for (const reply of [brought, matched]) assert.ok(!JSON.stringify(reply).includes('enebro-norte'), layer);
      kept.push({name: find(brought).name, item});
    }
    return kept;
  };
  assert.equal(usable().reason, 'scope_mismatch');
  for (const {name, item} of both()) assert.deepEqual([name, item.date_warning !== undefined], ['notes', true]);
  // One that rests on what was withdrawn waits, by either way.
  await w.link(exception, gone);
  w.revoke(gone);
  assert.equal(usable().reason, 'condition_not_met');
  for (const {name, item} of both()) assert.deepEqual([name, item.state], ['pending', 'condition_not_met']);
});
