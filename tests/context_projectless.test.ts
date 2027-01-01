import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { copyFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test, type TestContext } from 'node:test';
import { runAgenda } from '../src/agenda.ts';
import { serialize } from '../src/context.ts';
import { Store } from '../src/store.ts';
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
  const intention = (text: string, project?: string) => (runAgenda(store, scope, 'add', {...observation(key(), text),
    ...(project !== undefined && {project}), type: 'intention', match: 'all', conditions: [{on: 'date', at: DUE_AT}],
    expires_at: LATER}) as {agenda_id: string}).agenda_id;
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
  w.claim({statement: 'El horno Arce puede usarse', threshold: 2, support: [{record_id: a, group: 'g'}, {record_id: b, group: 'g'}],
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
  const ask = () => ['card', 'summary'].map(layer => w.wide('horno Arce leña', {layer}));
  const before = ask();
  const gone = w.note('Leña del horno Arce\nsegunda línea');
  assert.notDeepEqual(ask(), before);
  w.revoke(gone);
  assert.deepEqual(ask(), before);
});

test('A3 C4: replaced, a note without a project gives nothing of the old text', t => {
  const w = world(t);
  const old = w.note('El horno Arce quemaba zarzaparrilla');
  const now = w.correct(old, 'El horno Arce quema leña');
  const reply = checked(w.wide('horno Arce zarzaparrilla'));
  assert.deepEqual(ids(reply), [now]);
  assert.ok(!serialize(reply).includes('quemaba') && !serialize(reply).includes(old));
  assert.deepEqual(reply.coverage.terms.find((term: Dict) => term.term === 'zarzaparrilla'), {term: 'zarzaparrilla', found: false});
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
