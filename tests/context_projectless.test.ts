import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { copyFileSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test, type TestContext } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { runAgenda } from '../src/agenda.ts';
import { MAX_ADDED, serialize } from '../src/context.ts';
import { record } from '../src/review.ts';
import { Store } from '../src/store.ts';
import { setAside } from './support/tidied.ts';
import { NODE_FLAGS, root } from './support/proposals.ts';
import { cli, observation, saved, scope, workspace } from './support/sc014.ts';

// SC-011 annex A3, docs/contracts/context-v0.md#what-has-no-project: with `include_projectless`, what has no project
// comes with what is of the asked one. All data is invented.
type Dict = Record<string, any>;
const AT = '2026-12-20T10:00:00.000Z';
const DUE_AT = '2026-11-01T00:00:00Z';
const LATER = '2099-01-01T00:00:00Z';
const SECTIONS = ['claims', 'notes', 'objections', 'pending', 'gaps'] as const;

let counter = 0;
const key = () => `p-${++counter}`;

function world(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'cortex-projectless-'));
  const path = join(dir, 'store.db');
  const store = new Store(path);
  const opened = [store];
  t.after(() => { for (const one of opened) try { one.close(); } catch { /* closed */ } rmSync(dir, {recursive: true, force: true}); });
  const run = (op: string, input: Dict, at = scope) => store.execute(at, op as never, input) as Dict;
  let ref = 0;
  const note = (text: string, project?: string, extra: Dict = {}, at = scope) => run('observe', {idempotency_key: key(),
    source_ref: `synthetic:${++ref}`, observed_at: AT, text, ...(project !== undefined && {project}), ...extra}, at).record_id as string;
  const revoke = (record_id: string) => run('revoke', {record_id, expected_version: 1, reason: 'invented', idempotency_key: key()});
  const correct = (id: string, text: string) => store.acceptProposal(scope, key(), {operation: 'correct', record_id: id,
    expected_version: 1, text, change_reason: 'invented', provenance: {source_ref: 'synthetic:new', observed_at: AT}},
  () => {}).record_id;
  const claim = (spec: Dict) => run('claim_add', {idempotency_key: key(), ...spec}).claim_id as string;
  const link = async (dependent_id: string, condition_id: string) =>
    (await import('../src/dependencies_cli.ts')).depends(path, scope, 'add', {dependent_id, condition_id});
  const intention = (text: string, project?: string, expires_at = LATER) => (runAgenda(store, scope, 'add', {...observation(key(), text),
    ...(project !== undefined && {project}), type: 'intention', match: 'all', conditions: [{on: 'date', at: DUE_AT}],
    expires_at}) as {agenda_id: string}).agenda_id;
  const reader = () => {
    const one = new Store(path, true);
    opened.push(one);
    return (one.reader(scope) as Dict).context as (input: Dict) => Dict;
  };
  const ask = (intent: string, extra: Dict = {}) => reader()({intent, project: 'faro', ...extra});
  const wide = (intent: string, extra: Dict = {}) => ask(intent, {include_projectless: true, ...extra});
  return {dir, path, store, run, note, revoke, correct, claim, link, intention, reader, ask, wide};
}
type World = ReturnType<typeof world>;

const items = (reply: Dict): Dict[] => SECTIONS.flatMap(name => reply[name]);
const ids = (reply: Dict) => items(reply).map(item => item.id).sort();
const code = (use: () => unknown) => {
  try { use(); } catch (error) { return (error as Dict).code; }
  return 'served';
};
// Every object that names a note or a claim by `id`, however deep.
function named(value: unknown, found: Dict[] = []): Dict[] {
  if (value && typeof value === 'object') {
    if ('id' in value) found.push(value as Dict);
    for (const inside of Object.values(value)) named(inside, found);
  }
  return found;
}

// What is true of every reply that was asked with the field: where each element and each reference is from, and counts
// that are those of what is there.
function checked(reply: Dict): Dict {
  for (const one of named(reply)) assert.ok(one.from === 'project' || one.from === 'projectless', `no origin: ${JSON.stringify(one)}`);
  const {from} = reply.coverage;
  assert.deepEqual(Object.keys(from), ['project', 'projectless']);
  for (const origin of ['project', 'projectless']) {
    assert.equal(from[origin].included, items(reply).filter(item => item.from === origin).length, origin);
  }
  assert.equal(from.project.included + from.projectless.included, reply.coverage.included);
  assert.equal(from.project.left_out + from.projectless.left_out, reply.coverage.left_out);
  assert.equal(reply.grants, 'none');
  // No passage and no reference is there twice.
  for (const item of items(reply)) for (const list of [item.fragments?.map((part: Dict) => part.start_byte), item.same_origin?.map((ref: Dict) => ref.id)]) {
    if (list) assert.equal(new Set(list).size, list.length, item.id);
  }
  return reply;
}

// ── C1 ─────────────────────────────────────────────────────────────────────

// One of everything, for the bytes of a request without the field.
async function everything(w: World) {
  const a = w.note('El horno Arce calienta despacio', 'faro', {kind: 'medida'});
  const b = w.note('Una segunda lectura del horno Arce', 'faro');
  const against = w.note('El horno Arce tuvo una grieta', 'faro');
  const base = w.note('El turno de tarde sigue', 'faro');
  const waits = w.note('El horno Arce se apaga a las seis', 'faro');
  await w.link(waits, base);
  await w.link(a, b);
  w.revoke(base);
  w.note('El horno Arce es compartido por todos');
  w.note('El horno Arce es de otro obrador', 'muelle');
  w.claim({statement: `El horno Arce puede usarse. ${'Y así sigue. '.repeat(30)}`, threshold: 2, support: [{record_id: a, group: 'g'}, {record_id: b, group: 'g'}],
    contradiction: [{record_id: against, group: 'h'}]});
  w.intention('revisar la puerta del taller', 'faro');
  w.intention('revisar la llave compartida');
}

// Identifiers, dates of saving and the snapshot are of each database; the rest is said byte by byte.
function settled(reply: unknown): string {
  const seen = new Map<string, string>();
  return serialize(reply)
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, id => seen.get(id) ?? (seen.set(id, `id-${seen.size}`), `id-${seen.size - 1}`))
    .replace(/"recorded_at":"[^"]*"/g, '"recorded_at":"T"').replace(/"snapshot":"[0-9a-f]{32}"/, '"snapshot":"S"');
}
const digest = (text: string) => createHash('sha256').update(text).digest('hex').slice(0, 16);

// Taken from the code of `main` at 680e1ae, before this annex, with the scenario above.
const AS_BEFORE = {card: 'feae39edf3569d1a', summary: 'd21b2b9adeb499b0'};

test('A3 C1: a request without the field, or with it false, gives the bytes it gave before', async t => {
  const w = world(t);
  await everything(w);
  for (const layer of ['card', 'summary'] as const) {
    const plain = w.ask('horno Arce', {layer, max_bytes: 32_768});
    assert.equal(digest(settled(plain)), AS_BEFORE[layer], `${layer}: ${settled(plain)}`);
    assert.equal(serialize(w.ask('horno Arce', {layer, max_bytes: 32_768, include_projectless: false})), serialize(plain), layer);
  }
});

test('A3 C1: the field is a boolean and goes only with a project, in `card` and `summary`', t => {
  const w = world(t);
  w.note('horno');
  for (const input of [{intent: 'horno', include_projectless: true}, {intent: 'horno', include_projectless: false},
    {intent: 'horno', project: 'faro', include_projectless: 'yes'}, {intent: 'horno', project: 'faro', include_projectless: null},
    {intent: 'horno', project: 'faro', include_projectless: 1},
    {layer: 'source', record_id: 'x', version: 1, include_projectless: true}]) {
    assert.equal(code(() => w.reader()(input)), 'INVALID_INPUT', JSON.stringify(input));
  }
});

test('A3 C1, C2: with the field, what is of the project and what has none, and never what is of another', t => {
  const w = world(t);
  const mine = w.note('El horno Arce calienta despacio', 'faro');
  const shared = w.note('El horno Arce se limpia los lunes');
  const other = w.note('El horno Arce es de otro obrador', 'muelle');
  assert.deepEqual(ids(w.ask('horno Arce')), [mine]);
  for (const layer of ['card', 'summary']) {
    const reply = checked(w.wide('horno Arce', {layer}));
    assert.deepEqual(reply.notes.map((item: Dict) => [item.id, item.from]), [[mine, 'project'], [shared, 'projectless']], layer);
    assert.deepEqual(reply.coverage.from, {project: {included: 1, left_out: 0}, projectless: {included: 1, left_out: 0}});
    assert.ok(!serialize(reply).includes(other) && !serialize(reply).includes('obrador'), layer);
  }
});

test('A3 C1: a note of another project of the same origin does not lift one over the floor', t => {
  const w = world(t);
  // With seven words, a note needs two of its own and three among all of its origin.
  const ask = () => ids(checked(w.wide('alfa bravo carta delta eco faro golf')));
  const at = {source_ref: 'synthetic:hoja-unica'};
  const half = w.note('Apunte alfa y bravo', undefined, at);
  w.note('Apunte carta', 'muelle', at);
  assert.deepEqual(ask(), []);
  w.note('Apunte delta', 'faro', at);
  assert.deepEqual(ask(), [half]);
});

// ── C2: what does not fit ──────────────────────────────────────────────────

test('A3 C2: what is of the project is placed first, however much better the shared notes match, and each origin is counted', t => {
  const w = world(t);
  const mine = Array.from({length: 6}, (_, i) => w.note(`El horno, apunte ${i}. ${'Se mira cada día. '.repeat(20)}`, 'faro'));
  for (let i = 0; i < 30; i++) w.note(`El horno Arce rojo, apunte ${i}. ${'Se mira cada día. '.repeat(20)}`);
  // The same for the words that only the shared notes hold in full, and for words that both hold.
  for (const intent of ['horno Arce rojo', 'horno apunte']) {
    for (const max_bytes of [4096, 6000, 9000]) {
      const reply = checked(w.wide(intent, {max_bytes}));
      assert.ok(Buffer.byteLength(serialize(reply)) + 1 <= max_bytes, String(max_bytes));
      const {project, projectless} = reply.coverage.from;
      assert.deepEqual([project.included + project.left_out, projectless.included + projectless.left_out], [6, 30], String(max_bytes));
      // Nothing shared is in while something of the project, all of one size, is not.
      assert.ok(project.left_out === 0 || projectless.included === 0, `${max_bytes}: ${JSON.stringify(reply.coverage.from)}`);
      assert.ok(project.included > 0);
      assert.deepEqual(reply.notes.slice(0, project.included).map((item: Dict) => item.from), Array(project.included).fill('project'));
      assert.ok(reply.reasons.includes('did_not_fit'));
      assert.deepEqual(w.wide(intent, {max_bytes}), reply);
    }
  }
  const all = checked(w.wide('horno apunte', {max_bytes: 32_768}));
  assert.deepEqual(all.notes.slice(0, 6).map((item: Dict) => item.id).sort(), mine.sort());
});

test('A3 C2: a shared copy of the same origin does not take the place of the note of the project', t => {
  const w = world(t);
  const mine = w.note('El horno calienta', 'faro');
  const copy = w.note('El horno Arce rojo calienta');
  w.claim({statement: 'Frase inventada', support: [{record_id: mine, group: 'g'}, {record_id: copy, group: 'g'}]});
  const reply = checked(w.wide('horno Arce rojo calienta'));
  assert.deepEqual(reply.notes.map((item: Dict) => [item.id, item.from]), [[mine, 'project']]);
  assert.deepEqual(reply.notes[0].same_origin.map((ref: Dict) => [ref.id, ref.from]), [[copy, 'projectless']]);
});

test('A3 C2: a claim is of the project when a note that it stands on is, and each source says where it is from', t => {
  const w = world(t);
  const mine = w.note('Primera lectura', 'faro');
  const shared = w.note('Segunda lectura');
  const both = w.claim({statement: 'El horno Arce está caliente', support: [{record_id: mine, group: 'g'}, {record_id: shared, group: 'h'}]});
  const common = w.claim({statement: 'El horno Arce es de leña', support: [{record_id: shared, group: 'h'}]});
  // Without the field neither of the two that need what has no project is there.
  assert.deepEqual(w.ask('horno Arce').claims, []);
  const reply = checked(w.wide('horno Arce'));
  assert.deepEqual(reply.claims.map((item: Dict) => [item.id, item.from]), [[both, 'project'], [common, 'projectless']]);
  assert.deepEqual(reply.claims[0].support.flatMap((group: Dict) => group.sources.map((ref: Dict) => [ref.id, ref.from])),
    [[mine, 'project'], [shared, 'projectless']]);
});

test('A3 C2: what an element rests on says where it is from', async t => {
  const w = world(t);
  const rule = w.note('El horno Arce abre pronto', 'faro');
  const condition = w.note('Hay leña');
  await w.link(rule, condition);
  assert.deepEqual(w.ask('horno Arce').notes[0].rests_on, []);
  assert.deepEqual(checked(w.wide('horno Arce')).notes[0].rests_on.map((ref: Dict) => [ref.id, ref.from, ref.met]),
    [[condition, 'projectless', true]]);
});

// ── C3: every filter, of what has no project ───────────────────────────────

test('A3 C3: namespace: what has no project in another space is not there', t => {
  const w = world(t);
  const shared = w.note('El horno Arce propio');
  w.note('El horno Arce ajeno', undefined, {}, {principal: 'fixture', namespace: 'otro'});
  const reply = checked(w.wide('horno Arce'));
  assert.deepEqual(ids(reply), [shared]);
  assert.ok(!serialize(reply).includes('ajeno'));
});

test('A3 C3: withdrawal: a withdrawn note without a project is not there', t => {
  const w = world(t);
  const shared = w.note('El horno Arce compartido');
  assert.deepEqual(ids(checked(w.wide('horno Arce'))), [shared]);
  w.revoke(shared);
  assert.deepEqual(ids(checked(w.wide('horno Arce'))), []);
});

test('A3 C3: the ledger: a note without a project that a newer ledger hides is not there', t => {
  const w = world(t);
  const mine = w.note('El horno Arce del faro', 'faro');
  const shared = w.note('El horno Arce compartido');
  const copy = join(w.dir, 'copy.db');
  w.store.close();
  copyFileSync(w.path, copy);
  const store = new Store(w.path);
  store.execute(scope, 'revoke', {record_id: shared, expected_version: 1, reason: 'invented', idempotency_key: key()});
  store.close();
  copyFileSync(w.path + '.withdrawn', copy + '.withdrawn');
  const old = new Store(copy, true);
  t.after(() => old.close());
  const reply = checked((old.reader(scope) as Dict).context({intent: 'horno Arce', project: 'faro', include_projectless: true}) as Dict);
  assert.deepEqual(ids(reply), [mine]);
  assert.ok(!serialize(reply).includes(shared) && !serialize(reply).includes('compartido'));
});

test('A3 C3: conditions: a note without a project whose condition is not met waits, and is not given as current', async t => {
  const w = world(t);
  const base = w.note('El gas está abierto');
  const shared = w.note('El horno Arce se enciende solo');
  await w.link(shared, base);
  w.revoke(base);
  const reply = checked(w.wide('horno Arce'));
  assert.deepEqual(reply.pending.map((item: Dict) => [item.id, item.state, item.from]), [[shared, 'condition_not_met', 'projectless']]);
  assert.deepEqual(reply.notes, []);
});

for (const [name, of, against] of [['of the project disputed by a note without one', 'faro', undefined],
  ['without a project disputed by a note of the asked one', undefined, 'faro']] as const) {
  test(`A3 C3: objections: a claim ${name} comes with it or not at all`, t => {
    const w = world(t);
    const support = w.note(`Lectura a favor. ${'Se mira. '.repeat(60)}`, of);
    const contrary = w.note(`Lectura en contra. ${'Se mira. '.repeat(60)}`, against);
    const claim = w.claim({statement: 'El horno Arce está caliente', support: [{record_id: support, group: 'g'}],
      contradiction: [{record_id: contrary, group: 'h'}]});
    const reply = checked(w.wide('horno Arce', {max_bytes: 32_768}));
    assert.deepEqual([reply.claims.map((item: Dict) => item.id), reply.objections.map((item: Dict) => item.id), reply.state],
      [[claim], [contrary], 'disputed']);
    assert.deepEqual([reply.claims[0].from, reply.objections[0].from], [of ? 'project' : 'projectless', against ? 'project' : 'projectless']);
    let without = 0, whole = 0;
    for (let max_bytes = 4096; max_bytes <= 9000; max_bytes += 101) {
      const small = checked(w.wide('horno Arce', {max_bytes}));
      const [has, hasAgainst] = [claim, contrary].map(id => items(small).some(item => item.id === id));
      assert.equal(has, hasAgainst, String(max_bytes));
      if (has) whole++; else without++;
    }
    assert.ok(whole > 0, `${whole} ${without}`);
  });
}

test('A3 C3: a claim with a source of another project is not there with the field either', t => {
  const w = world(t);
  const mine = w.note('Lectura a favor', 'faro');
  const foreign = w.note('Lectura en contra', 'muelle');
  w.claim({statement: 'El horno Arce está caliente', support: [{record_id: mine, group: 'g'}], contradiction: [{record_id: foreign, group: 'h'}]});
  assert.deepEqual(ids(checked(w.wide('horno Arce'))), []);
});

// ── C4: a note without a project that left says nothing of itself ──────────

test('A3 C4: withdrawn, the reply is the one there was before the note was saved, with its counts and snapshot', t => {
  const w = world(t);
  w.note('El horno Arce del faro', 'faro');
  w.note('El horno Arce de todos');
  const ask = () => ['card', 'summary'].flatMap(layer => [{}, {expand: true}].map(more => checked(w.wide('horno Arce leña', {layer, ...more}))));
  const before = ask();
  const gone = w.note('Leña del horno Arce\nsegunda línea');
  // While it stands, each of these replies gives it, as one without a project.
  for (const reply of ask()) assert.equal(items(reply).find(item => item.id === gone)?.from, 'projectless');
  assert.notDeepEqual(ask(), before);
  w.revoke(gone);
  assert.deepEqual(ask(), before);
});

test('A3 C4: replaced, a note without a project gives nothing of the old text', t => {
  const w = world(t);
  const old = w.note('El horno Arce quemaba zarzaparrilla');
  const now = w.correct(old, 'El horno Arce quema leña');
  // A database where the new text was the only one there ever was.
  const never = world(t);
  never.note('El horno Arce quema leña', undefined, {source_ref: 'synthetic:new'});
  for (const layer of ['card', 'summary']) for (const more of [{}, {expand: true}]) {
    const reply = checked(w.wide('horno Arce zarzaparrilla', {layer, ...more}));
    assert.deepEqual(items(reply).map(item => [item.id, item.from]), [[now, 'projectless']]);
    assert.ok(!serialize(reply).includes('quemaba') && !serialize(reply).includes(old));
    assert.deepEqual(reply.coverage.terms.find((term: Dict) => term.term === 'zarzaparrilla'), {term: 'zarzaparrilla', found: false});
    // Texts, origins and counts; identifiers and the snapshot are of each database.
    assert.equal(settled(reply), settled(never.wide('horno Arce zarzaparrilla', {layer, ...more})), layer);
  }
});

// ── C5: intentions ─────────────────────────────────────────────────────────

test('A3 C5: due intentions without a project come with the field, as `agenda due --project` gives them', t => {
  const w = world(t);
  const mine = w.intention('llamar al taller del faro', 'faro');
  const shared = w.intention('llamar al taller de todos');
  w.intention('llamar al taller del muelle', 'muelle');
  assert.deepEqual(w.ask('nada').pending.map((item: Dict) => item.id), [mine]);
  const agenda = runAgenda(w.store, scope, 'due', {project: 'faro'}) as {items: Dict[]};
  const reply = checked(w.wide('nada'));
  assert.deepEqual(reply.pending.map((item: Dict) => [item.id, item.kind, item.from]),
    [[mine, 'intention', 'project'], [shared, 'intention', 'projectless']]);
  assert.deepEqual(agenda.items.filter(item => item.kind === 'due').map(item => item.record_id).sort(), [mine, shared].sort());
});

test('A3 C5: shared intentions take no room from what the project has', t => {
  const w = world(t);
  const mine = Array.from({length: 5}, (_, i) => w.note(`El horno, apunte ${i}. ${'Se mira cada día. '.repeat(20)}`, 'faro'));
  for (let i = 0; i < 40; i++) w.intention(`tarea ${i} ${'x'.repeat(150)}`);
  const alone = checked(w.wide('horno', {max_bytes: 6000, layer: 'card'}));
  assert.equal(alone.notes.length, mine.length);
  assert.ok(alone.coverage.from.projectless.left_out > 0 && alone.coverage.from.projectless.included > 0);
});

test('A3 C2: the counts of use do not put a shared note before one of the project', t => {
  const w = world(t);
  const mine = w.note('El horno Arce calienta', 'faro');
  const shared = w.note('El horno Arce calienta');
  for (let i = 0; i < 3; i++) w.store.delivered(scope, {hits: [{record_id: shared}]});
  assert.deepEqual(checked(w.wide('horno Arce calienta')).notes.map((item: Dict) => item.id), [mine, shared]);
});

// ── a database of before kind and project ──────────────────────────────────

test('A3 C2: in a database of before projects, every note is one without a project', t => {
  const w = world(t);
  const old = w.note('El horno Arce antiguo');
  w.store.close();
  const db = new DatabaseSync(w.path);
  for (const {name} of db.prepare("SELECT name FROM sqlite_schema WHERE type='trigger' AND name LIKE 'guard_%'").all()) db.exec(`DROP TRIGGER ${name}`);
  const columns = db.prepare("SELECT name FROM pragma_table_info('records')").all().map(row => String(row.name));
  for (const name of ['kind', 'project', 'entered_via', 'principal'].filter(field => columns.includes(field))) db.exec(`ALTER TABLE records DROP COLUMN ${name}`);
  db.exec('DROP TABLE departures; PRAGMA user_version = 1');
  db.close();
  assert.deepEqual(ids(w.ask('horno Arce')), []);
  assert.deepEqual(checked(w.wide('horno Arce')).notes.map((item: Dict) => [item.id, item.from]), [[old, 'projectless']]);
  assert.deepEqual(ids(checked(w.wide('horno Arce', {kinds: ['medida']}))), []);
});

// ── C6: the command says the same ──────────────────────────────────────────

test('A3 C6: the command takes the field, says where each one is from, and refuses it without a project', t => {
  const w = workspace(t);
  const store = w.open();
  saved(store, 'a', 'El horno Arce del faro', {project: 'faro'});
  saved(store, 'b', 'El horno Arce de todos');
  store.close();
  const request = {intent: 'horno Arce', project: 'faro', include_projectless: true};
  const json = cli(w, ['context', w.scope, w.db, '--json'], request);
  assert.equal(json.status, 0, json.stderr);
  checked(JSON.parse(json.stdout));
  const words = cli(w, ['context', w.scope, w.db], request).stdout;
  assert.match(words, /de: el proyecto pedido/);
  assert.match(words, /de: sin proyecto/);
  assert.match(words, /Del proyecto: 1 dentro y 0 sin sitio\. Sin proyecto: 1 dentro y 0 sin sitio\./);
  assert.doesNotMatch(cli(w, ['context', w.scope, w.db], {intent: 'horno Arce', project: 'faro'}).stdout, /de: |sin proyecto/i);
  const refused = cli(w, ['context', w.scope, w.db], {intent: 'horno Arce', include_projectless: true});
  assert.deepEqual([refused.status, JSON.parse(refused.stderr).error], [1, 'INVALID_INPUT']);
});

// ── what is of the project loses no room to what is shared ─────────────────

const BOUNDS = Array.from({length: 197}, (_, i) => 4096 + i * 25);
// Invisible characters are escaped, six bytes each: a first line that takes far more room than another.
const HEAVY = '\u200b'.repeat(150);

// One reader for a sweep of many bounds.
const sweep = (w: World) => {
  const context = w.reader();
  return (intent: string, max_bytes: number, extra: Dict = {}) =>
    checked(context({intent, project: 'faro', include_projectless: true, max_bytes, ...extra}));
};

test('A3 C2: an intention of the project that does not fit does not give the room of the next one to a shared one', t => {
  const w = world(t);
  for (let i = 0; i < 12; i++) w.note(`El horno, apunte ${i}. ${'Se mira. '.repeat(10 + 3 * i)}`, 'faro');
  // The one that expires sooner goes first; of two with one date, the identifier, which is random, would decide.
  w.intention(`grande ${HEAVY}`, 'faro', '2098-01-01T00:00:00Z');
  const small = w.intention('chica', 'faro');
  const shared = w.intention('comun');
  const ask = sweep(w);
  let together = 0;
  for (const max_bytes of BOUNDS) {
    const got = ids(ask('horno', max_bytes));
    if (got.includes(shared)) { together++; assert.ok(got.includes(small), String(max_bytes)); }
  }
  assert.ok(together > 0);
});

test('A3 C2: after many elements of the project that do not fit, a smaller one of it still goes before anything shared', t => {
  const w = world(t);
  const small = w.note('horno', 'faro');
  for (let i = 0; i < 45; i++) w.note(`El horno, apunte ${i}. ${'Se mira cada día. '.repeat(40)}`, 'faro');
  const shared = w.note('horno');
  const ask = sweep(w);
  let together = 0;
  for (const max_bytes of BOUNDS.filter((_, i) => i % 3 === 0)) {
    const got = ids(ask('horno', max_bytes));
    if (got.includes(shared)) { together++; assert.ok(got.includes(small), String(max_bytes)); }
  }
  assert.ok(together > 0);
});

test('A3 C2: shared notes take no second passage and no reference from the notes of the project', t => {
  const w = world(t);
  const long = (name: string) => Array.from({length: 4}, (_, i) => `El horno ${name}, parte ${i}. ${'Se mira cada día. '.repeat(20)}`).join('\n\n');
  // Saved before, so that of the two the later one, the long one, is told.
  const copy = w.note('Copia de la hoja del horno', 'faro');
  const first = w.note(long('uno'), 'faro');
  w.note(long('dos'), 'faro');
  w.claim({statement: 'Frase inventada', support: [{record_id: first, group: 'g'}, {record_id: copy, group: 'g'}]});
  const own = (reply: Dict) => reply.notes.filter((item: Dict) => item.from === 'project');
  const before = BOUNDS.map(max_bytes => own(sweep(w)('horno', max_bytes)));
  assert.ok(before.some(notes => notes.some((item: Dict) => item.fragments.length === 2)));
  assert.ok(before.some(notes => notes.some((item: Dict) => item.same_origin.length === 1)));
  for (let i = 0; i < 20; i++) w.note(`El horno compartido ${i}.`);
  const ask = sweep(w);
  BOUNDS.forEach((max_bytes, i) => assert.deepEqual(own(ask('horno', max_bytes)), before[i], String(max_bytes)));
});

test('A3 C2: the reply with the counts of both origins stays within `max_bytes`', t => {
  const w = world(t);
  const mine = w.note('horno de a favor', 'faro');
  const against = w.note('horno en contra', 'faro');
  w.claim({statement: 'El horno está caliente', support: [{record_id: mine, group: 'g'}], contradiction: [{record_id: against, group: 'h'}]});
  for (let i = 0; i < 60; i++) w.note(`horno ${'x'.repeat(i)}`);
  const ask = sweep(w);
  for (let max_bytes = 5000; max_bytes <= 6000; max_bytes++) {
    const reply = ask('horno', max_bytes, {layer: 'card'});
    assert.ok(Buffer.byteLength(serialize(reply)) + 1 <= max_bytes, String(max_bytes));
  }
});

// ── whose a claim is, when what it stands on waits or left ─────────────────

// A note of the project that rests on a claim, and the claim on the given notes.
async function resting(w: World, sources: string[]) {
  const claim = w.claim({statement: `Frase inventada ${++counter}`,
    support: sources.map((record_id, i) => ({record_id, group: `g${i}`}))});
  const dependent = w.note('El horno Arce abre', 'faro');
  await w.link(dependent, claim);
  return claim;
}
const rested = (reply: Dict) => items(reply).flatMap(item => item.rests_on ?? []).map((ref: Dict) => [ref.id, ref.from]);

for (const [name, project, from] of [['of the project', 'faro', 'project'], ['without a project', undefined, 'projectless'],
  ['of another project', 'muelle', undefined]] as const) {
  test(`A3 C2, C3: a claim ${name} whose source waits for a condition is told as what it is`, async t => {
    const w = world(t);
    const base = w.note('El gas está abierto');
    const source = w.note('Lectura primera', project);
    await w.link(source, base);
    const claim = await resting(w, [source]);
    w.revoke(base);
    const reply = checked(w.wide('horno Arce abre'));
    assert.deepEqual(rested(reply), from ? [[claim, from]] : []);
    if (!from) assert.ok(!serialize(reply).includes(claim));
  });
}

test('A3 C3: a claim with a waiting source of another project is not brought by the field', async t => {
  const w = world(t);
  const base = w.note('El gas está abierto');
  const shared = w.note('Lectura compartida');
  const mine = w.note('Lectura propia', 'faro');
  const foreign = w.note('Lectura ajena', 'muelle');
  await w.link(foreign, base);
  const claim = (statement: string, own: string) => w.claim({statement, support: [{record_id: own, group: 'g'}, {record_id: foreign, group: 'h'}]});
  const brought = claim('El horno Arce es de leña', shared);
  const had = claim('El horno Arce está caliente', mine);
  w.revoke(base);
  assert.deepEqual(w.ask('horno Arce').claims.map((item: Dict) => item.id), [had]);
  const reply = checked(w.wide('horno Arce'));
  // What the project had without the field it keeps.
  assert.deepEqual(reply.claims.map((item: Dict) => [item.id, item.from]), [[had, 'project']]);
  assert.ok(!serialize(reply).includes(brought));
});

test('A3 C3: a claim with a set aside source of another project is not brought by the field', async t => {
  const w = world(t);
  const foreign = w.note('Lectura ajena', 'muelle');
  const claim = await resting(w, [foreign]);
  setAside(w.store, foreign);
  assert.ok(!serialize(checked(w.wide('horno Arce abre'))).includes(claim));
});

test('A3 C4: with the field, a claim that no note in force stands on is not named: nothing says whose it was', async t => {
  const w = world(t);
  const foreign = w.note('Lectura ajena', 'muelle');
  const claim = await resting(w, [foreign]);
  w.revoke(foreign);
  const reply = checked(w.wide('horno Arce abre'));
  assert.deepEqual(rested(reply), []);
  assert.ok(!serialize(reply).includes(claim));
});

test('A3 C4: a source derived from a withdrawn one, or hidden by a newer ledger, does not say whose a claim was', async t => {
  const w = world(t);
  const origin = w.note('Lectura primera');
  const derived = w.note('Lectura copiada', 'faro');
  const chained = w.claim({statement: 'Frase inventada', support: [{record_id: origin, group: 'g'}, {record_id: derived, derived_from: origin}]});
  const source = w.note('Lectura segunda', 'faro');
  const hidden = await resting(w, [source]);
  const dependent = w.note('El horno Arce cierra', 'faro');
  await w.link(dependent, chained);
  const copy = join(w.dir, 'copy.db');
  w.store.close();
  copyFileSync(w.path, copy);
  const store = new Store(w.path);
  for (const record_id of [origin, source]) store.execute(scope, 'revoke', {record_id, expected_version: 1, reason: 'invented', idempotency_key: key()});
  const live = (store.reader(scope) as Dict).context({intent: 'horno Arce', project: 'faro', include_projectless: true}) as Dict;
  assert.deepEqual(rested(checked(live)), []);
  store.close();
  copyFileSync(w.path + '.withdrawn', copy + '.withdrawn');
  const old = new Store(copy, true);
  t.after(() => old.close());
  const reply = checked((old.reader(scope) as Dict).context({intent: 'horno Arce', project: 'faro', include_projectless: true}) as Dict);
  assert.deepEqual(rested(reply), []);
  for (const id of [chained, hidden]) assert.ok(!serialize(reply).includes(id), id);
});

test('A3 C4: a withdrawn note without a project is named nowhere, whatever it was to the notes of the project', async t => {
  const w = world(t);
  const mine = w.note('El horno Arce calienta', 'faro');
  const ruled = w.note('El horno Arce abre pronto', 'faro');
  const condition = w.note('Hay leña');
  const copy = w.note('Copia de la lectura');
  const support = w.note('Segunda lectura');
  const against = w.note('Lectura en contra');
  await w.link(ruled, condition);
  w.claim({statement: 'Frase inventada', support: [{record_id: mine, group: 'g'}, {record_id: copy, group: 'g'}]});
  w.claim({statement: 'El horno Arce está caliente', support: [{record_id: mine, group: 'g'}, {record_id: support, group: 'h'}],
    contradiction: [{record_id: against, group: 'i'}]});
  const before = serialize(w.wide('horno Arce', {max_bytes: 32_768}));
  for (const id of [condition, copy, support, against]) assert.ok(before.includes(id), id);
  for (const id of [condition, copy, support, against]) {
    w.revoke(id);
    for (const layer of ['card', 'summary']) assert.ok(!serialize(w.wide('horno Arce', {layer, max_bytes: 32_768})).includes(id), `${layer}: ${id}`);
  }
});

// ── within a turn, what is of the project goes before what is shared ────────

// Four passages of about `size` times 18 bytes, each with the word searched.
const pages = (name: string, size: number) => Array.from({length: 4}, (_, i) => `El horno ${name}, parte ${i}. ${'Se mira cada día. '.repeat(size)}`).join('\n\n');
// What hangs from the elements of a reply, each with whose it is and the bytes it takes.
const extras = (reply: Dict) => items(reply).flatMap(item => [
  ...(item.same_origin ?? []).map((ref: Dict) => ({key: `${item.id} ref ${ref.id}`, from: ref.from, bytes: Buffer.byteLength(serialize(ref)) + 1})),
  ...(item.fragments ?? []).slice(1).map((part: Dict) => ({key: `${item.id} passage`, from: item.from, bytes: Buffer.byteLength(serialize(part)) + 1}))]);

// A reference or a passage of the project is left out only when the shared ones did not take the room it needed: they are
// smaller together than it is.
function noSharedExtraBeforeTheProject(w: World, intent: string) {
  const ask = sweep(w);
  const all = extras(ask(intent, 32_768));
  let shared = 0, missed = 0;
  for (const max_bytes of BOUNDS) {
    const reply = ask(intent, max_bytes);
    const given = extras(reply);
    const taken = given.filter(one => one.from === 'projectless').reduce((sum, one) => sum + one.bytes, 0);
    if (taken > 0) shared++;
    for (const one of all.filter(one => one.from === 'project' && items(reply).some(item => one.key.startsWith(item.id)))) {
      if (given.some(other => other.key === one.key)) continue;
      missed++;
      assert.ok(one.bytes > taken, `${max_bytes}: ${one.key} takes ${one.bytes} and the shared ones ${taken}`);
    }
  }
  assert.ok(shared > 0 && missed > 0, `${shared} ${missed}`);
}

test('A3 C2: the shared copies that hang from a note of the project take no room from its references and passages', t => {
  const w = world(t);
  const own = w.note('Copia de la hoja del horno', 'faro');
  const first = w.note(pages('uno', 12), 'faro');
  w.note(pages('dos', 12), 'faro');
  const copies = Array.from({length: 12}, (_, i) => w.note(`horno copia ${i}`));
  w.claim({statement: 'Frase inventada', support: [first, own, ...copies].map(record_id => ({record_id, group: 'g'}))});
  noSharedExtraBeforeTheProject(w, 'horno');
});

test('A3 C2: the second passage of a shared objection comes after the passages of the project', t => {
  const w = world(t);
  const mine = w.note('Lectura a favor', 'faro');
  const against = w.note(pages('en contra', 28));
  w.claim({statement: 'El horno está caliente', support: [{record_id: mine, group: 'g'}], contradiction: [{record_id: against, group: 'h'}]});
  for (const name of ['uno', 'dos', 'tres']) w.note(pages(name, 8), 'faro');
  noSharedExtraBeforeTheProject(w, 'horno');
});

// ── what the contract says that it may change, and nothing else ─────────────

// What a reply holds of the project: its elements, and the references and passages of the project that they have.
const held = (reply: Dict) => [...items(reply).filter(item => item.from === 'project').map(item => String(item.id)),
  ...extras(reply).filter(one => one.from === 'project').map(one => one.key)];

// Over many bounds and both layers: what the reply of the project had before `add` and has not after it.
async function lost(w: World, intent: string, add: () => void | Promise<void>): Promise<string[]> {
  const take = () => {
    const ask = sweep(w);
    return ['card', 'summary'].flatMap(layer => BOUNDS.map(max_bytes => ({layer, max_bytes, has: held(ask(intent, max_bytes, {layer}))})));
  };
  const before = take();
  await add();
  const after = take();
  return before.flatMap(({layer, max_bytes, has}, i) => has.filter(one => !after[i].has.includes(one)).map(one => `${layer} ${max_bytes}: ${one}`));
}

// A project with claims and notes of several sizes, copies of one origin and intentions.
function ofTheProject(w: World) {
  const notes = [1, 9, 3, 14, 5, 2, 11].map((size, i) => w.note(pages(`nota ${i}`, size), 'faro'));
  const copy = w.note('Copia de la hoja del horno', 'faro');
  w.claim({statement: `El horno Arce puede usarse. ${'Y así sigue. '.repeat(30)}`, support: [{record_id: notes[3], group: 'g'}, {record_id: copy, group: 'g'}]});
  w.claim({statement: `El horno Arce está limpio. ${'Y así sigue. '.repeat(55)}`, support: [{record_id: notes[1], group: 'h'}]});
  w.claim({statement: `El horno Arce tira bien. ${'Y así sigue. '.repeat(80)}`, threshold: 2, support: [{record_id: notes[5], group: 'i'}]});
  w.intention('revisar la puerta', 'faro');
  return notes;
}

test('A3 C2: shared notes, claims, disputes, waiting notes and intentions of their own take nothing from the project', async t => {
  const w = world(t);
  ofTheProject(w);
  // A term of the project alone: the `found` of one that only a shared note holds would move what fits by a byte.
  assert.deepEqual(await lost(w, 'horno', async () => {
    const shared = Array.from({length: 12}, (_, i) => w.note(`El horno Arce de todos, ${i}. ${'Se mira. '.repeat(i * 4)}`));
    for (let i = 0; i < 6; i++) w.claim({statement: `El horno Arce es de leña ${i}`, support: [{record_id: shared[i], group: `s${i}`}]});
    w.claim({statement: 'El horno Arce es de ladrillo', support: [{record_id: shared[6], group: 'a'}],
      contradiction: [{record_id: shared[7], group: 'b'}]});
    const base = w.note('El gas está abierto');
    const waits = w.note('El horno Arce se enciende solo');
    await w.link(waits, base);
    w.revoke(base);
    for (let i = 0; i < 8; i++) w.intention(`tarea común ${i}`);
  }), []);
});

test('A3 C2: shared notes do not change the turns between the claims and the notes of the project', async t => {
  const w = world(t);
  const support = w.note('Lectura a favor', 'faro');
  for (const name of ['uno', 'dos', 'tres']) {
    w.claim({statement: `El horno ${name}. ${'Y así sigue. '.repeat(40)}`, support: [{record_id: support, group: 'g'}]});
    w.note(pages(name, 12), 'faro');
  }
  assert.deepEqual(await lost(w, 'horno', () => { for (let i = 0; i < 8; i++) w.note(`El horno de todos ${i}.`); }), []);
});

// Each way in which the field may leave the project with less, with the words of the contract that say it.
const NAMED: Array<[string, RegExp, (w: World, notes: string[]) => void | Promise<void>]> = [
  ['a shared objection in the unit', /A unit is whole/, (w, notes) => {
    const against = w.note(pages('en contra', 20));
    w.claim({statement: 'El horno Arce está caliente', support: [{record_id: notes[0], group: 'u'}], contradiction: [{record_id: against, group: 'v'}]});
  }],
  ['shared sources cited in `support`', /cites in `support` every one of its sources, those without a project too/, (w, notes) => {
    const copies = Array.from({length: 12}, (_, i) => w.note(`copia ${i}`));
    w.claim({statement: 'Frase inventada', support: [notes[2], ...copies].map(record_id => ({record_id, group: 'c'}))});
  }],
  ['shared conditions named in `rests_on`', /`rests_on` names the conditions without a project/, async (w, notes) => {
    for (let i = 0; i < 12; i++) await w.link(notes[0], w.note(`condición ${i}`));
  }],
  ['two of the project of one origin through a shared one', /count as one origin/, (w, notes) => {
    const common = w.note('hoja común');
    w.claim({statement: 'Frase inventada', support: [notes[0], common, notes[4]].map(record_id => ({record_id, group: 'o'}))});
  }],
];

for (const [name, words, add] of NAMED) {
  test(`A3 C2: the contract names what the project may lose: ${name}`, async t => {
    const w = world(t);
    const notes = ofTheProject(w);
    assert.ok((await lost(w, 'horno Arce', () => add(w, notes))).length > 0);
    assert.match(readFileSync(new URL('../docs/contracts/context-v0.md', import.meta.url), 'utf8'), words);
  });
}

test('A3 C2: two notes of the project that a shared one makes of one origin are told as one, in `card` and `summary`', t => {
  const w = world(t);
  const first = w.note('El horno Arce calienta', 'faro');
  const second = w.note('El horno Arce enfría', 'faro');
  const common = w.note('Hoja común');
  w.claim({statement: 'Frase inventada', support: [first, second, common].map(record_id => ({record_id, group: 'g'}))});
  const at = {max_bytes: 32_768};
  assert.deepEqual(w.ask('horno Arce', at).notes.map((item: Dict) => item.id), [second, first]);
  for (const layer of ['card', 'summary']) {
    const reply = checked(w.wide('horno Arce', {...at, layer}));
    assert.deepEqual([reply.notes.map((item: Dict) => item.id), reply.notes[0].same_origin_count, reply.coverage.from.project.left_out],
      [[second], 1, 0], layer);
    if (layer === 'summary') assert.ok(reply.notes[0].same_origin.some((ref: Dict) => ref.id === first && ref.from === 'project'));
    else assert.ok(!serialize(reply).includes(first));
  }
});

// ── what waits of another project is never seen ─────────────────────────────

test('A3 C1: with the field, a note of another project that waits is not seen, nor is what rests on it', async t => {
  const w = world(t);
  const base = w.note('El gas está abierto');
  const waits = w.note('El horno Arce del muelle se enciende solo', 'muelle');
  const condition = w.note('Hay carbón en el muelle', 'muelle');
  const mine = w.note('El horno Arce abre pronto', 'faro');
  await w.link(waits, base);
  await w.link(mine, condition);
  w.revoke(base);
  for (const layer of ['card', 'summary']) {
    const reply = checked(w.wide('horno Arce', {layer, max_bytes: 32_768}));
    assert.deepEqual(ids(reply), [mine], layer);
    for (const id of [waits, condition]) assert.ok(!serialize(reply).includes(id), `${layer}: ${id}`);
  }
});

// ── with `expand` (SC-011 annex A2) ─────────────────────────────────────────

const followed = (w: World, intent: string, extra: Dict = {}) => {
  const reply = checked(w.wide(intent, {expand: true, ...extra}));
  assert.equal(reply.coverage.expansion.added, items(reply).filter(item => item.expanded_from !== undefined).length);
  return reply;
};
const brought = (reply: Dict) => items(reply).filter(item => item.expanded_from !== undefined)
  .map(item => [item.id, item.from, item.expanded_from]).sort();

test('A3 with A2: what is followed from a note without a project keeps every filter, and says where it is from', async t => {
  const w = world(t);
  const rule = w.note('Los pedidos del almacén Enebro salen por la mañana');
  const shared = w.note('Con helada se espera');
  const mine = w.note('La sal está en el cuarto azul', 'faro');
  const other = w.note('La llave del obrador', 'muelle');
  const disputed = w.note('Con viento se espera');
  const against = w.note('Nunca se espera');
  const claim = w.claim({statement: 'Frase inventada', support: [{record_id: disputed, group: 'a'}], contradiction: [{record_id: against, group: 'b'}]});
  const elsewhere = w.note('Con niebla se espera');
  const theirs = w.note('Objeción del obrador', 'muelle');
  w.claim({statement: 'Otra frase', support: [{record_id: elsewhere, group: 'c'}], contradiction: [{record_id: theirs, group: 'd'}]});
  const second = w.note('El segundo escalón');
  await w.link(shared, second);
  for (const id of [shared, mine, other, disputed, elsewhere]) await w.link(rule, id);
  const gone = w.note('El termómetro azul funciona');
  const waits = w.note('El almacén Enebro abre de noche');
  await w.link(waits, gone);
  w.revoke(gone);

  for (const layer of ['card', 'summary']) {
    const reply = followed(w, 'almacén Enebro', {layer, max_bytes: 32_768});
    assert.deepEqual(brought(reply), [[shared, 'projectless', rule], [mine, 'project', rule], [disputed, 'projectless', rule],
      [against, 'projectless', rule], [claim, 'projectless', rule]].sort(), layer);
    assert.deepEqual(reply.objections.map((item: Dict) => item.id), [against], layer);
    assert.deepEqual(reply.coverage.expansion, {added: 5, left_out: 0, other_project: 2}, layer);
    assert.deepEqual(reply.pending.map((item: Dict) => item.id), [waits], layer);
    // One round only, and what another project disputes is not brought: both stay references, never elements.
    for (const id of [second, elsewhere]) assert.ok(!ids(reply).includes(id), `${layer}: ${id}`);
    for (const hidden of [other, theirs, gone, 'obrador', 'escalón', 'termómetro', 'niebla']) {
      assert.ok(!serialize(reply).includes(hidden), `${layer}: ${hidden}`);
    }
  }
});

test('A3 with A2: what the project is followed to comes before what has none, and what has none after what matched', async t => {
  const w = world(t);
  const mine = w.note('El almacén Enebro abre', 'faro');
  const matched = w.note('El almacén Enebro se barre');
  const own = w.note('La sal está en el cuarto azul', 'faro');
  const shared = w.note('Con helada se espera');
  await w.link(mine, shared);
  await w.link(mine, own);
  assert.deepEqual(followed(w, 'almacén Enebro').notes.map((item: Dict) => item.id), [mine, own, matched, shared]);
});

test('A3 with A2: the condition of the project is not left out for a shared note, nor for a passage', async t => {
  const w = world(t);
  const long = (start: string) => `${start} ${'Se mira cada día. '.repeat(28)}`;
  const mine = w.note(`${long('El almacén Enebro abre.')}\n\n${long('El almacén Enebro cierra.')}`, 'faro');
  const own = w.note('La sal.', 'faro');
  await w.link(mine, own);
  for (let i = 0; i < 12; i++) w.note(long(`El almacén Enebro, apunte ${i}.`));
  let shared = 0, passage = 0;
  for (let max_bytes = 4096; max_bytes <= 9000; max_bytes += 64) {
    const reply = followed(w, 'almacén Enebro', {max_bytes});
    const second = items(reply).some(item => item.fragments?.length === 2);
    shared += Number(reply.coverage.from.projectless.included > 0);
    passage += Number(second);
    if (second || reply.coverage.from.projectless.included > 0) {
      assert.ok(ids(reply).includes(own), `${max_bytes}: ${JSON.stringify(reply.coverage)}`);
    }
  }
  assert.ok(shared > 0 && passage > 0);
});

test('A3 with A2: the most that is added counts both origins, those of the project first, and both counts add up', async t => {
  const w = world(t);
  const rule = w.note('Los pedidos del almacén Enebro salen por la mañana', 'faro');
  const mine: string[] = [], shared: string[] = [];
  for (let i = 0; i < 9; i++) {
    shared.push(w.note(`Condición común ${i}`));
    mine.push(w.note(`Condición propia ${i}`, 'faro'));
    await w.link(rule, shared[i]);
    await w.link(rule, mine[i]);
  }
  const reply = followed(w, 'almacén Enebro', {max_bytes: 32_768});
  assert.deepEqual(brought(reply).map(([id]) => id), [...mine, ...shared.slice(0, MAX_ADDED - 9)].sort());
  assert.deepEqual(reply.coverage.expansion, {added: MAX_ADDED, left_out: 18 - MAX_ADDED, other_project: 0});
  assert.deepEqual(reply.coverage.from, {project: {included: 10, left_out: 0}, projectless: {included: MAX_ADDED - 9, left_out: 0}});
  assert.deepEqual([reply.coverage.included, reply.coverage.left_out, reply.reasons], [MAX_ADDED + 1, 0, ['did_not_fit']]);
});

test('A3 with A2: a note without a project whose date came, or that waits, is told as one of the project is', async t => {
  const w = world(t);
  const limits = {scope: {origin: 'enebro-sur'}, use: 'project'};
  const dated = [undefined, 'faro'].map(project => w.note('Con helada se espera', project, limits));
  const resting = [undefined, 'faro'].map(project => w.note('La sal está en el cuarto azul', project, limits));
  const rules = [undefined, 'faro'].map(project => w.note('El almacén Enebro abre', project));
  const gone = w.note('El termómetro funciona', 'faro');
  for (const i of [0, 1]) {
    await w.link(rules[i], dated[i]);
    await w.link(resting[i], gone);
  }
  const db = new DatabaseSync(w.path);
  for (const id of dated) record(db, scope.namespace, id, {review_on: '2026-01-01'}, 'terminal');
  db.close();
  w.revoke(gone);
  const reply = followed(w, 'almacén Enebro sal', {max_bytes: 32_768});
  const told = (id: string) => {
    const {state, date_warning, from: _from, id: _id, ...rest} = items(reply).find(item => item.id === id)!;
    return {state, date_warning, expanded: rest.expanded_from !== undefined};
  };
  assert.deepEqual(told(dated[0]), told(dated[1]));
  assert.ok(told(dated[0]).date_warning && told(dated[0]).expanded);
  assert.deepEqual(told(resting[0]), told(resting[1]));
  assert.equal(told(resting[0]).state, 'condition_not_met');
  const usable = (record_id: string, project?: string) => (w.store.reader(scope) as Dict).usable({record_id, expected_version: 1,
    scope: limits.scope, ...(project && {project})}).reason;
  assert.deepEqual([usable(dated[0]), usable(dated[1], 'faro')], ['review_date_passed', 'review_date_passed']);
});

// With both, one more thing the project may lose, by the rule of one round.
test('A3 with A2: a note of the project that only arrives by expansion with the field is not followed, as the contract says', async t => {
  const w = world(t);
  const first = w.note('El horno Arce calienta', 'faro');
  const second = w.note('El horno Arce enfría', 'faro');
  const condition = w.note('La sal está en el cuarto azul', 'faro');
  const common = w.note('Hoja común');
  w.claim({statement: 'Frase inventada', support: [first, second, common].map(record_id => ({record_id, group: 'g'}))});
  await w.link(first, condition);
  const at = {expand: true, max_bytes: 32_768};
  assert.ok(ids(w.ask('horno Arce', at)).includes(condition));
  const reply = followed(w, 'horno Arce', {max_bytes: 32_768});
  assert.ok(items(reply).some(item => item.id === first && item.expanded_from !== undefined));
  assert.ok(!ids(reply).includes(condition));
  assert.deepEqual([reply.coverage.left_out, reply.coverage.expansion.left_out], [0, 0]);
  assert.match(readFileSync(new URL('../docs/contracts/context-v0.md', import.meta.url), 'utf8'), /so what it rests on is not followed/);
});

test('A3 with A2: the command and cortex_context give the same with both fields', async t => {
  const w = workspace(t);
  const store = w.open();
  const rule = saved(store, 'a', 'El horno Arce del faro', {project: 'faro'});
  const condition = saved(store, 'b', 'Hay leña seca');
  (await import('../src/dependencies_cli.ts')).depends(w.db, scope, 'add', {dependent_id: rule, condition_id: condition});
  store.close();
  const request = {intent: 'horno Arce', project: 'faro', include_projectless: true, expand: true};
  const json = cli(w, ['context', w.scope, w.db, '--json'], request);
  assert.equal(json.status, 0, json.stderr);
  const reply = checked(JSON.parse(json.stdout));
  assert.deepEqual(brought(reply), [[condition, 'projectless', rule]]);
  assert.ok(cli(w, ['context', w.scope, w.db], request).stdout.includes(`  de: sin proyecto\n  traído por ampliación desde ${rule}`));
  const client = new Client({name: 'cortex-projectless-test', version: '1.0.0'});
  await client.connect(new StdioClientTransport({command: process.execPath, stderr: 'ignore', cwd: root,
    args: [...NODE_FLAGS, 'src/mcp.ts', w.scope, w.db], env: {...process.env as Record<string, string>}}));
  t.after(() => client.close());
  await client.listTools();
  const served = await client.callTool({name: 'cortex_context', arguments: request}) as Dict;
  assert.deepEqual(served.structuredContent.data, reply);
});
