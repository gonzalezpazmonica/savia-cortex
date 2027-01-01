// SC-032: things with a name. A thing has an identifier without meaning, a preferred name, a class and other names, and
// each one waits for a yes. «What do I know of X» gives the notes in use that name it. Invented data only; every base
// has its own state directory.
import { HANG_MS } from './support/hang.ts';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test, type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { ProposalStore } from '../src/proposal_store.ts';
import { Store } from '../src/store.ts';
import { scope, saved, withdrawn, workspace } from './support/sc014.ts';
import { setAside } from './support/tidied.ts';

type Json = Record<string, any>;
const root = fileURLToPath(new URL('..', import.meta.url));
const NODE = ['--disable-warning=ExperimentalWarning', '--experimental-strip-types'];

function scene(t: TestContext) {
  const w = workspace(t);
  const store = w.open();
  const env = {...process.env, CORTEX_STATE_DIR: w.state};
  const run = (args: string[], input?: string) => spawnSync(process.execPath, [...NODE, 'src/cli.ts', ...args],
    {cwd: root, encoding: 'utf8', env, input: input ?? '', timeout: HANG_MS});
  const ok = (args: string[], input?: string): Json => {
    const done = run(args, input);
    assert.equal(done.status, 0, `${args.slice(0, 2).join(' ')}: ${done.stderr}`);
    return JSON.parse(done.stdout);
  };
  const names = (verb: string, ...rest: string[]) => ok(['nombres', verb, w.scope, w.db,
    ...(['crear', 'otro', 'unir', 'sugerir'].includes(verb) ? [w.proposals] : []), ...rest]);
  const about = (asked: string): Json => names('que', asked);
  const pending = (): Json[] => ok(['proposals', 'list', w.scope, w.db, w.proposals, '--json']).proposals;
  const yes = (proposal: Json): Json => ok(['proposals', 'accept', w.scope, w.db, w.proposals, proposal.proposal_id,
    '--hash', proposal.payload_hash, '--json']);
  const thing = (name: string, kind = 'cosa'): string => yes(names('crear', '--nombre', name, '--clase', kind)).applied.record_id;
  const alias = (id: string, name: string) => yes(names('otro', id, '--nombre', name));
  return {w, store, run, ok, names, about, pending, yes, thing, alias, env};
}
type Scene = ReturnType<typeof scene>;

// Three notes of one place, each by another name, and one that only holds a name inside another word.
function workshop(s: Scene) {
  const a = saved(s.store, 'a', 'En el taller cambian las pastillas los lunes.');
  const b = saved(s.store, 'b', 'TALLERES RUÍZ cierra en agosto.');
  const c = saved(s.store, 'c', 'Llamar a Ruiz antes de ir.');
  const other = saved(s.store, 'd', 'Los talleristas del sábado son Ruizales.');
  return {a, b, c, other};
}
const ids = (notes: Json[]) => notes.map(note => note.record_id).sort();

test('C1: a thing and another name wait for a yes, and until then no read changes', t => {
  const s = scene(t);
  workshop(s);
  const proposed = s.names('crear', '--nombre', 'el taller', '--clase', 'sitio');
  assert.equal(proposed.state, 'PENDING');
  assert.equal(s.about('el taller').outcome, 'unknown');
  assert.equal(s.pending().length, 1, 'it is in the tray of the proposals');
  const shown = s.run(['proposals', 'show', s.w.scope, s.w.db, s.w.proposals, proposed.proposal_id]);
  assert.match(shown.stdout, /el taller/);
  const id = s.yes(proposed).applied.record_id;
  assert.doesNotMatch(id, /taller/, 'the identifier means nothing');
  assert.equal(s.about('el taller').thing.id, id);
  const other = s.names('otro', id, '--nombre', 'Ruiz');
  assert.equal(s.about('Ruiz').outcome, 'unknown', 'a name that waits is not a name');
  assert.deepEqual(s.about('el taller').thing.names, ['el taller']);
  s.yes(other);
  assert.deepEqual(s.about('Ruiz').thing.names, ['el taller', 'Ruiz']);
});

async function mcp(t: TestContext, s: Scene, flags = ['--names']) {
  const client = new Client({name: 'cortex-names-test', version: '1'});
  await client.connect(new StdioClientTransport({command: process.execPath,
    args: [...NODE, 'src/mcp.ts', s.w.scope, s.w.db, '--proposals', s.w.proposals, ...flags], cwd: root,
    env: s.env as Record<string, string>, stderr: 'pipe'}));
  t.after(() => client.close());
  const call = async (name: string, args: Json) => await client.callTool({name, arguments: args}, undefined, {timeout: HANG_MS}) as Json;
  return {client, call, data: async (name: string, args: Json) => {
    const reply = await call(name, args);
    assert.notEqual(reply.isError, true, JSON.stringify(reply));
    return reply.structuredContent.data as Json;
  }};
}

test('C1: by MCP they are proposals too, in the same tray', async t => {
  const s = scene(t);
  workshop(s);
  const {data, client} = await mcp(t, s);
  const made = await data('cortex_propose_name', {action: 'create', name: 'el taller', class: 'sitio', idempotency_key: 'one'});
  assert.equal(made.state, 'PENDING');
  assert.equal((await data('cortex_about', {name: 'el taller'})).outcome, 'unknown');
  const [waiting] = s.pending();
  assert.equal(waiting.proposal_id, made.proposal_id);
  const id = s.yes(waiting).applied.record_id;
  const other = await data('cortex_propose_name', {action: 'alias', entity_id: id, name: 'Ruiz', idempotency_key: 'two'});
  assert.equal((await data('cortex_about', {name: 'Ruiz'})).outcome, 'unknown');
  s.yes(s.pending().find(item => item.proposal_id === other.proposal_id)!);
  assert.equal((await data('cortex_about', {name: 'Ruiz'})).thing.id, id);
  assert.ok((await client.listTools()).tools.every(tool => !/accept|approve/.test(tool.name)));
});

test('C2: what I know of a thing gives the notes in use that name it by any of its names, whole words only', async t => {
  const s = scene(t);
  const {a, b, c} = workshop(s);
  const id = s.thing('el taller', 'sitio');
  s.alias(id, 'Talleres Ruiz');
  s.alias(id, 'Ruiz');
  const answer = s.about('ruiz');
  assert.equal(answer.outcome, 'thing');
  assert.deepEqual(answer.thing, {id, name: 'el taller', class: 'sitio', names: ['el taller', 'Talleres Ruiz', 'Ruiz']});
  assert.deepEqual(ids(answer.notes), [a, b, c].sort());
  for (const note of answer.notes) assert.ok(note.source_ref && note.observed_at && note.version === 1 && note.text);
  assert.deepEqual(s.about(id), answer);
  const {data} = await mcp(t, s);
  assert.deepEqual(await data('cortex_about', {name: 'Talleres Ruíz'}), answer);
});

test('C3: two things may share a name, and then Cortex shows both and mixes nothing', t => {
  const s = scene(t);
  const gil = saved(s.store, 'g', 'Marta Gil riega las plantas.');
  const sanz = saved(s.store, 'h', 'Marta Sanz lleva las cuentas.');
  const bare = saved(s.store, 'i', 'Marta vuelve el jueves.');
  const one = s.thing('Marta Gil', 'persona'), two = s.thing('Marta Sanz', 'persona');
  s.alias(one, 'Marta');
  s.alias(two, 'Marta');
  const shared = s.about('marta');
  assert.equal(shared.outcome, 'several');
  assert.deepEqual(shared.candidates.map((found: Json) => found.id).sort(), [one, two].sort());
  assert.equal(shared.notes, undefined);
  assert.equal(shared.thing, undefined);
  const first = s.about('Marta Gil');
  assert.deepEqual(ids(first.notes), [gil]);
  // The note that says only the shared name is not given as one of either: it is told apart.
  assert.deepEqual(ids(first.shared_name_notes), [bare]);
  assert.deepEqual(ids(s.about(two).notes), [sanz]);
});

test('C4: a note that was withdrawn or set aside does not come out, and nothing tells that it was there', t => {
  const s = scene(t);
  const gone = saved(s.store, 'x', 'La furgoneta Canela pierde aceite.');
  const aside = saved(s.store, 'y', 'La furgoneta Canela tiene la baca rota.');
  const never = s.thing('Pimienta', 'vehículo');
  const id = s.thing('Canela', 'vehículo');
  assert.equal(s.about('Canela').notes.length, 2);
  withdrawn(s.store, 'w', gone);
  setAside(s.store, aside);
  const left = s.about('Canela'), empty = s.about('Pimienta');
  const plain = ({thing: {id: _, names: __, name: ___, ...thing}, ...answer}: Json) => ({...answer, thing});
  assert.deepEqual(plain(left), plain(empty), 'as a thing that no note ever named');
  assert.deepEqual(left.notes, []);
  assert.ok(never !== id && !JSON.stringify(left).includes(gone) && !JSON.stringify(left).includes(aside));
});

test('C4: a name that holds a withdrawn text is not given', t => {
  const s = scene(t);
  const word = saved(s.store, 'x', 'Zarzamora');
  const id = s.thing('la huerta', 'sitio');
  s.alias(id, 'huerta Zarzamora');
  withdrawn(s.store, 'w', word);
  assert.deepEqual(s.about(id).thing.names, ['la huerta']);
  assert.equal(s.about('huerta Zarzamora').outcome, 'unknown');
  const directory = join(s.w.dir, 'copy');
  s.ok(['export-set', s.w.scope, s.w.db], JSON.stringify({directory}));
  for (const file of readdirSync(directory)) assert.doesNotMatch(readFileSync(join(directory, file), 'utf8'), /Zarzamora/);
});

test('C5: a note can be told not to be of a thing, a name undone and two things joined', t => {
  const s = scene(t);
  const {a, b, c} = workshop(s);
  const id = s.thing('el taller', 'sitio');
  const before = s.about('el taller');
  s.alias(id, 'Ruiz');
  assert.deepEqual(ids(s.about(id).notes), [a, b, c].sort());
  s.names('no-es', id, c);
  assert.deepEqual(ids(s.about(id).notes), [a, b].sort());
  s.names('si-es', id, c);
  assert.deepEqual(ids(s.about(id).notes), [a, b, c].sort());
  s.names('olvidar', id, '--nombre', 'ruiz');
  assert.deepEqual(s.about('el taller'), before);
  assert.equal(s.about('Ruiz').outcome, 'unknown');
  assert.equal(s.run(['nombres', 'olvidar', s.w.scope, s.w.db, id, '--nombre', 'el taller']).status, 1, 'its last name stays');

  const other = s.thing('Talleres Ruiz', 'sitio');
  const joining = s.names('unir', id, other);
  assert.equal(s.about('Talleres Ruiz').thing.id, other, 'it waits');
  s.yes(joining);
  const joined = s.about('Talleres Ruiz');
  assert.equal(joined.thing.id, id);
  assert.deepEqual(joined.thing.names, ['el taller', 'Talleres Ruiz']);
  assert.deepEqual(joined.thing.earlier_ids, [other]);
  assert.equal(s.about(other).thing.id, id);
  assert.ok(![id, other].includes(s.thing('Talleres Ruiz hijo')));
});

test('C6: search and find answer the same with things as without them', t => {
  const s = scene(t);
  workshop(s);
  const read = () => ['search', 'find'].map(operation => s.store.execute(scope, operation, {query: 'Ruiz', limit: 10}));
  const before = read();
  s.alias(s.thing('el taller'), 'Ruiz');
  assert.deepEqual(read(), before);
});

test('C7: Cortex proposes names only when asked, with how many notes and never their text', t => {
  const s = scene(t);
  const one = saved(s.store, 'a', 'Ayer vino Nicolás Ferrer con la escalera grande.');
  saved(s.store, 'b', 'Pedir a Nicolás Ferrer las llaves del cobertizo.');
  saved(s.store, 'c', 'Hoy no hubo nada que contar.');
  assert.ok(!existsSync(s.w.proposals), 'nothing is proposed on its own');
  const asked = s.names('sugerir');
  assert.deepEqual(asked.candidates, [{name: 'Nicolás Ferrer', notes: 2}]);
  const [waiting] = s.pending();
  assert.doesNotMatch(JSON.stringify(waiting), /escalera|cobertizo/);
  assert.equal(s.about('Nicolás Ferrer').outcome, 'unknown');
  assert.equal(s.names('sugerir').candidates.length, 0, 'not twice');
  withdrawn(s.store, 'w', one);
  assert.deepEqual(s.pending(), [], 'a suggestion that lost a note goes, with its name and its count');
});

test('a join of two bases stops, and a copy in parts carries the things, which the check reads', t => {
  const s = scene(t);
  workshop(s);
  const id = s.thing('el taller', 'sitio');
  s.alias(id, 'Ruiz');
  s.names('no-es', id, saved(s.store, 'e', 'Ruiz es también el apellido del cartero.'));
  const answer = s.about(id);
  assert.equal(s.store.joining(scope, side => side.notYet.names, true), 1);
  const checked = s.ok(['check', s.w.scope, s.w.db]);
  assert.deepEqual(checked.problems, []);
  const directory = join(s.w.dir, 'copy');
  s.env.CORTEX_WITHDRAWAL_WATERMARK = s.ok(['export-set', s.w.scope, s.w.db], JSON.stringify({directory})).watermark;
  const target = join(s.w.dir, 'restored.sqlite');
  copyFileSync(`${s.w.db}.withdrawn`, `${target}.withdrawn`);
  s.ok(['restore-set', s.w.scope, target], JSON.stringify({directory}));
  assert.deepEqual(s.ok(['nombres', 'que', s.w.scope, target, id]), answer);
});

// The tray still waits for a proposal that the database already applied: what a cut between the two leaves.
function appliedWithoutTheTray(s: Scene, proposed: Json) {
  const tray = new DatabaseSync(s.w.proposals);
  const payload = JSON.parse(String(tray.prepare('SELECT payload FROM proposals WHERE id=?').get(proposed.proposal_id)!.payload));
  tray.close();
  s.store.acceptProposal(scope, proposed.proposal_id, payload, () => {});
}

test('after a cut at the yes of a suggestion, a note that leaves does not stop the tray from opening', t => {
  const s = scene(t);
  const one = saved(s.store, 'a', 'Ayer vino Nicolás Ferrer con la escalera grande.');
  saved(s.store, 'b', 'Pedir a Nicolás Ferrer las llaves del cobertizo.');
  s.names('sugerir');
  appliedWithoutTheTray(s, s.pending()[0]);
  withdrawn(s.store, 'w', one);
  assert.deepEqual(s.pending(), []);
  assert.deepEqual(s.pending(), [], 'nor the next time');
  const [ended] = s.ok(['proposals', 'list', s.w.scope, s.w.db, s.w.proposals, '--all', '--json']).proposals;
  assert.equal(ended.state, 'ACCEPTED', 'the yes that the database holds');
  s.thing('el taller');
});

// The bytes of the proposal store and of whatever SQLite leaves beside it.
const atRest = (s: Scene) => readdirSync(s.w.dir).filter(file => file.startsWith('proposals.sqlite'))
  .map(file => readFileSync(join(s.w.dir, file), 'utf8')).join('');

test('the tray keeps no suggested name in clear, and still does not propose it twice', t => {
  const s = scene(t);
  const notes = [saved(s.store, 'a', 'Ayer vino Nicolás Zarzamora con la escalera.'), saved(s.store, 'b', 'Pedir a Nicolás Zarzamora las llaves.')];
  saved(s.store, 'c', 'Llamar luego a Elvira Membrillo.');
  saved(s.store, 'd', 'Hoy vino Elvira Membrillo.');
  assert.equal(s.names('sugerir').candidates.length, 2);
  const refused = s.pending().find(item => JSON.stringify(s.run(['proposals', 'show', s.w.scope, s.w.db, s.w.proposals, item.proposal_id]).stdout)
    .includes('Membrillo'))!;
  s.ok(['proposals', 'reject', s.w.scope, s.w.db, s.w.proposals, refused.proposal_id, '--json']);
  assert.deepEqual(s.names('sugerir').candidates, [], 'neither the one that waits nor the one that got a no');
  notes.forEach((note, i) => withdrawn(s.store, `w${i}`, note));
  assert.deepEqual(s.pending(), []);
  assert.doesNotMatch(atRest(s), /zarzamora|membrillo/i);
});

test('a candidate too long to be a name is left out, and the others are proposed', t => {
  const s = scene(t);
  const long = 'Archivo Comarcal Inventado Valle Ribera Monte Pradera Alameda Cerrado Molino Fuente Puente Camino Sendero ' +
    'Huerto Granero Lagar Bodega Corral Establo Pajar';
  assert.ok(Buffer.byteLength(long) > 128);
  for (const key of ['a', 'b']) saved(s.store, key, `Ir al ${long}. Preguntar por Nicolás Ferrer.`);
  assert.deepEqual(s.names('sugerir').candidates, [{name: 'Nicolás Ferrer', notes: 2}]);
});

test('«si-es» brings back a note that was corrected after the «no-es», and says when there was nothing to undo', t => {
  const s = scene(t);
  const first = saved(s.store, 'a', 'Ruiz abre los lunes.');
  const id = s.thing('Ruiz');
  s.names('no-es', id, first);
  const next = s.store.acceptProposal(scope, 'correction', {operation: 'correct', record_id: first, expected_version: 1, text: 'Ruiz abre los martes.',
    change_reason: 'synthetic', provenance: {source_ref: 'fixture:b', observed_at: '2026-01-02T00:00:00Z'}}, () => {}).record_id;
  assert.deepEqual(s.about(id).notes, [], 'what was said of a note holds for the one that corrected it');
  assert.equal(s.names('si-es', id, next).outcome, 'included');
  assert.deepEqual(ids(s.about(id).notes), [next]);
  for (const record of [next, 'a-note-that-never-was']) {
    const again = s.run(['nombres', 'si-es', s.w.scope, s.w.db, id, record]);
    assert.equal(again.status, 1, record);
    assert.match(again.stderr, /NOT_FOUND/);
  }
});

test('the status counts the proposals of names without listing them, and the contract says so', async t => {
  const s = scene(t);
  const {data} = await mcp(t, s);
  await data('cortex_propose_name', {action: 'create', name: 'el taller', class: 'sitio', idempotency_key: 'one'});
  const {pending} = await data('cortex_status', {});
  assert.deepEqual(pending, {count: 1, proposals: []});
  const contract = readFileSync(join(root, 'docs/contracts/mcp-v0.md'), 'utf8');
  assert.match(contract, /proposals of a thing with a name[^.]*counted[^.]*not listed/i);
});

test('the tray reads the notes once for all the suggestions that wait', t => {
  const s = scene(t);
  for (const key of ['a', 'b']) saved(s.store, key, 'Vino Nicolás Ferrer con Elvira Membrillo, y luego Tomás Alameda.');
  assert.equal(s.names('sugerir').candidates.length, 3);
  const reader = Store.prototype.reader;
  let reads = 0;
  t.mock.method(Store.prototype, 'reader', function (this: Store, ...args: Parameters<Store['reader']>) {
    const made = reader.apply(this, args);
    return {...made, name_count: (data: object) => { reads++; return made.name_count(data); }};
  });
  const proposals = new ProposalStore(s.w.proposals, {mainPath: s.w.db});
  t.after(() => proposals.close());
  assert.equal(proposals.list({state: 'PENDING'}).length, 3);
  assert.equal(reads, 1);
});

test('what was said of a note holds for the one that corrected it', t => {
  const s = scene(t);
  const first = saved(s.store, 'a', 'Ruiz abre los lunes.');
  const id = s.thing('Ruiz');
  s.names('no-es', id, first);
  s.store.acceptProposal(scope, 'correction', {operation: 'correct', record_id: first, expected_version: 1, text: 'Ruiz abre los martes.',
    change_reason: 'synthetic', provenance: {source_ref: 'fixture:b', observed_at: '2026-01-02T00:00:00Z'}}, () => {});
  assert.deepEqual(s.about(id).notes, []);
});

test('after a join the preferred name is that of the thing that stays, although the other one is older', t => {
  const s = scene(t);
  const older = s.thing('Talleres Ruiz'), stays = s.thing('el taller');
  s.yes(s.names('unir', stays, older));
  assert.equal(s.about(stays).thing.name, 'el taller');
  assert.deepEqual(s.about(stays).thing.names, ['el taller', 'Talleres Ruiz']);
});

test('the database refuses to delete a thing, to give its row another identifier and to change a joined one', t => {
  const s = scene(t);
  const id = s.thing('el taller'), other = s.thing('Talleres Ruiz');
  s.yes(s.names('unir', id, other));
  const db = new DatabaseSync(s.w.db);
  t.after(() => db.close());
  for (const [sql, value] of [['DELETE FROM entities WHERE id=?', id], ["UPDATE entities SET id='e-again' WHERE id=?", id],
    ["UPDATE entities SET namespace='elsewhere' WHERE id=?", id], ['UPDATE entities SET merged_into=NULL WHERE id=?', other]]) {
    assert.throws(() => db.prepare(sql).run(value), /impossible change of a thing/, sql);
  }
});

test('a name that holds a text withdrawn after the notes were written is not suggested', t => {
  const s = scene(t);
  for (const key of ['a', 'b']) saved(s.store, key, 'Pedir a Nicolás Zarzamora las llaves.');
  withdrawn(s.store, 'w', saved(s.store, 'x', 'Zarzamora'));
  assert.deepEqual(s.names('sugerir').candidates, []);
});

test('a copy made before a withdrawal does not bring back a name that holds the withdrawn text', t => {
  const s = scene(t);
  const word = saved(s.store, 'x', 'Zarzamora');
  s.alias(s.thing('la huerta'), 'huerta Zarzamora');
  const directory = join(s.w.dir, 'copy');
  s.ok(['export-set', s.w.scope, s.w.db], JSON.stringify({directory}));
  s.env.CORTEX_WITHDRAWAL_WATERMARK = withdrawn(s.store, 'w', word).watermark;
  const target = join(s.w.dir, 'restored.sqlite');
  copyFileSync(`${s.w.db}.withdrawn`, `${target}.withdrawn`);
  s.ok(['restore-set', s.w.scope, target], JSON.stringify({directory}));
  const db = new DatabaseSync(target);
  t.after(() => db.close());
  assert.deepEqual(db.prepare('SELECT name FROM entity_names').all().map(row => row.name), ['la huerta']);
});

test('a copy is not restored over a database that already has things', t => {
  const s = scene(t);
  workshop(s);
  const directory = join(s.w.dir, 'copy');
  s.env.CORTEX_WITHDRAWAL_WATERMARK = s.ok(['export-set', s.w.scope, s.w.db], JSON.stringify({directory})).watermark;
  const target = join(s.w.dir, 'target.sqlite');
  s.w.open(target).close();
  // A thing and nothing else: no note and no receipt, which would stop the restore on their own.
  const db = new DatabaseSync(target);
  db.prepare("INSERT INTO entities VALUES('ns','e-held','sitio',NULL,'2026-01-01T00:00:00Z')").run();
  db.close();
  const done = s.run(['restore-set', s.w.scope, target], JSON.stringify({directory}));
  assert.equal(done.status, 1);
  assert.match(done.stderr, /TARGET_NOT_EMPTY/);
});
