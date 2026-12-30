// SC-033: what was asked and not known. All data is invented.
import { HANG_MS } from './support/hang.ts';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test, type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { ProposalStore } from '../src/proposal_store.ts';
import { Store } from '../src/store.ts';

type Json = Record<string, any>;
const root = fileURLToPath(new URL('..', import.meta.url));
const FLAGS = ['--disable-warning=ExperimentalWarning', '--experimental-strip-types'];
const scope = {principal: 'fixture', namespace: 'alpha'};
const HOURS = 'horario del taller de bicicletas';
const NOTE = 'El horario del taller de bicicletas es de nueve a dos.';
const stateDir = process.env.CORTEX_STATE_DIR!;
// The files of this feature, all of them in the state directory.
const LOG = join(stateDir, 'questions.sqlite');

function world(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'cortex-questions-'));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  const scopePath = join(dir, 'scope.json');
  const database = join(dir, 'store.sqlite');
  const proposals = join(dir, 'proposals.sqlite');
  writeFileSync(scopePath, JSON.stringify(scope), {mode: 0o600});
  new Store(database).close();
  const run = (args: string[], input?: Json) => spawnSync(process.execPath, [...FLAGS, 'src/cli.ts', ...args],
    {cwd: root, encoding: 'utf8', input: input === undefined ? '' : JSON.stringify(input), env: process.env});
  const cli = (args: string[], input?: Json) => {
    const done = run(args, input);
    assert.equal(done.status, 0, done.stderr);
    return done.stdout;
  };
  const command = (name: string, input: Json) => JSON.parse(cli([name, scopePath, database], input)) as Json;
  let n = 0;
  const note = (text: string) => command('observe', {idempotency_key: `k-${++n}`, source_ref: `synthetic:${n}`,
    observed_at: '2026-12-20T10:00:00Z', text}).record_id as string;
  const revoke = (record_id: string) => command('revoke', {record_id, expected_version: 1, reason: 'invented', idempotency_key: `r-${++n}`});
  const find = (query: string, extra: Json = {}) => command('find', {query, limit: 10, ...extra});
  const search = (query: string) => command('search', {query, limit: 10});
  const context = (intent: string) => JSON.parse(cli(['context', scopePath, database, '--json'], {intent}));
  const preguntas = (...args: string[]) => cli(['preguntas', scopePath, database, ...args]);
  const list = () => JSON.parse(preguntas('--json')) as Json;
  const asked = () => list().questions.map((one: Json) => [one.question, one.times]);
  return {dir, scopePath, database, proposals, run, cli, command, note, revoke, find, search, context, preguntas, list, asked};
}

async function connect(t: TestContext, w: ReturnType<typeof world>, ...flags: string[]) {
  const client = new Client({name: 'cortex-questions-test', version: '1.0.0'});
  await client.connect(new StdioClientTransport({command: process.execPath, cwd: root, stderr: 'ignore',
    args: [...FLAGS, 'src/mcp.ts', w.scopePath, w.database, ...flags], env: process.env as Record<string, string>}));
  t.after(() => client.close());
  const tools = (await client.listTools()).tools.map(tool => tool.name);
  const call = async (name: string, args: Json) => {
    const reply = await client.callTool({name, arguments: args}) as Json;
    assert.notEqual(reply.isError, true, JSON.stringify(reply));
    return reply.structuredContent.data as Json;
  };
  return {tools, call};
}

// How many write transactions a SQLite file has seen: bytes 24 to 27 of its header.
const writes = () => readFileSync(LOG).readUInt32BE(24);
// Every byte of every file under a folder, to look for a text that must not be there.
const bytesUnder = (path: string): string => statSync(path).isDirectory() ?
  readdirSync(path).map(name => bytesUnder(join(path, name))).join('') : readFileSync(path).toString('utf8');

test('C1: find, search and the context packet note a question they cannot answer, and only then', {timeout: HANG_MS}, t => {
  const w = world(t);
  w.note('El invernadero de prueba se riega los martes.');
  w.find('invernadero riego');
  w.search('invernadero');
  w.context('invernadero riego');
  w.find('el de la');
  assert.deepEqual(w.asked(), []);
  assert.equal(w.find(HOURS).outcome, 'nothing_relevant');
  assert.deepEqual(w.search('precio del parche').hits, []);
  assert.ok(w.context('color de la furgoneta').reasons.includes('nothing_relevant'));
  w.command('read', {schema_version: 1, steps: [{op: 'find', query: 'turno de la limpieza', limit: 5}]});
  assert.deepEqual(w.asked().map(([question]: string[]) => question).sort(),
    ['color de la furgoneta', HOURS, 'precio del parche', 'turno de la limpieza']);
});

test('C1: over MCP the three reads note it too', {timeout: HANG_MS}, async t => {
  const w = world(t);
  const s = await connect(t, w);
  await s.call('cortex_find', {query: HOURS});
  await s.call('cortex_search', {query: 'precio del parche'});
  await s.call('cortex_context', {intent: 'color de la furgoneta'});
  assert.deepEqual(w.asked().map(([question]: string[]) => question).sort(), ['color de la furgoneta', HOURS, 'precio del parche']);
});

test('C1: the reply is the same, and arrives, when the question cannot be noted', {timeout: HANG_MS}, async t => {
  const w = world(t);
  const args = ['find', w.scopePath, w.database];
  const input = {query: HOURS, limit: 10};
  const noted = w.run(args, input);
  assert.equal(noted.status, 0, noted.stderr);
  assert.equal(w.asked().length, 1);
  // A folder where the file should be: nothing can be written there.
  rmSync(LOG);
  mkdirSync(LOG);
  t.after(() => rmSync(LOG, {recursive: true, force: true}));
  const lost = w.run(args, input);
  assert.deepEqual([lost.status, lost.stdout], [0, noted.stdout]);
  const s = await connect(t, w);
  assert.equal((await s.call('cortex_find', {query: HOURS})).outcome, 'nothing_relevant');
});

test('C2: the same words in another order, case, accents and spaces count as one', {timeout: HANG_MS}, t => {
  const w = world(t);
  const before = new Date().toISOString();
  w.find('Horario del Taller de bicicletas');
  w.find('  bicicletas   TALLER de del horárió ');
  w.search('¿horario del taller de bicicletas?');
  const [one, ...others] = w.list().questions;
  assert.deepEqual(others, []);
  assert.equal(one.times, 3);
  assert.equal(one.question, '¿horario del taller de bicicletas?');
  assert.ok(before <= one.first_asked && one.first_asked < one.last_asked && one.last_asked <= new Date().toISOString());
  // The tilde of «ñ» is a letter and not an accent.
  w.find('precio de la caña');
  w.find('precio de la cana');
  assert.equal(w.list().questions.length, 3);
});

test('C3: from the most asked, gone once it is answered, back when that note is withdrawn', {timeout: HANG_MS}, async t => {
  const w = world(t);
  w.find('precio del parche');
  for (let i = 0; i < 3; i++) w.find(HOURS);
  assert.deepEqual(w.asked(), [[HOURS, 3], ['precio del parche', 1]]);
  assert.match(w.preguntas(), /3 veces[\s\S]*horario del taller[\s\S]*1 vez[\s\S]*precio del parche/);
  const id = w.note(NOTE);
  assert.deepEqual(w.asked(), [['precio del parche', 1]]);
  assert.equal(w.find(HOURS).outcome, 'matches');
  assert.deepEqual(w.asked(), [['precio del parche', 1]]);
  w.revoke(id);
  assert.deepEqual(w.asked(), [[HOURS, 3], ['precio del parche', 1]]);

  const s = await connect(t, w, '--questions');
  assert.ok(s.tools.includes('cortex_questions'));
  const data = await s.call('cortex_questions', {});
  assert.deepEqual(data.questions.map((one: Json) => [one.untrusted_question, one.times]), [[HOURS, 3], ['precio del parche', 1]]);
  assert.equal((await s.call('cortex_questions', {limit: 1})).questions.length, 1);
});

test('C3: a question that is itself a withdrawn text is not listed, and is erased', {timeout: HANG_MS}, t => {
  const w = world(t);
  const secretive = 'El perro inventado del portero se llama Canelo';
  w.revoke(w.note(secretive));
  w.find(secretive);
  w.find(`dime si ${secretive.toLowerCase()}`);
  // Not even written: before anybody reads the list.
  assert.doesNotMatch(bytesUnder(stateDir), /canelo/i);
  // One that was noted before the note that says it was withdrawn goes when the list is read.
  const later = 'La gata inventada del portero se llama Nieve';
  w.find(later);
  w.revoke(w.note(later));
  assert.deepEqual(w.asked(), []);
  assert.doesNotMatch(bytesUnder(stateDir), /Nieve/);
  assert.doesNotMatch(w.preguntas(), /canelo/i);
  assert.doesNotMatch(bytesUnder(stateDir), /canelo/i);
});

test('C4: a question is in no copy that leaves, and the database gains no table for it', {timeout: HANG_MS}, async t => {
  const w = world(t);
  w.note('El invernadero de prueba se riega los martes.');
  w.find('contraventanas del refugio inventado');
  assert.equal(w.asked().length, 1);
  const out = join(w.dir, 'copias');
  mkdirSync(out, {mode: 0o700});
  w.command('export-set', {directory: join(out, 'partes'), history: true});
  const done = spawnSync(process.execPath, [...FLAGS, 'scripts/copia_diaria.ts', 'copiar', w.scopePath, w.database, '--destino', out],
    {cwd: root, encoding: 'utf8', env: process.env});
  assert.equal(done.status, 0, done.stderr);
  const sent = bytesUnder(out) + w.cli(['export', w.scopePath, w.database], {}) + w.cli(['check', w.scopePath, w.database]) +
    bytesUnder(w.database);
  assert.doesNotMatch(sent, /contraventanas/);
  // No tool gives the questions to an assistant unless the person asks for it at the launch.
  const s = await connect(t, w);
  assert.equal(s.tools.includes('cortex_questions'), false);
});

test('C4: deleting one or all of them is definitive', {timeout: HANG_MS}, t => {
  const w = world(t);
  w.find('portillo del palomar');
  w.find('campana de la ermita');
  w.find('campana de la ermita');
  w.find('aljibe del huerto');
  const [first] = w.list().questions;
  assert.equal(first.question, 'campana de la ermita');
  w.preguntas('borrar', first.id);
  assert.equal(w.list().questions.length, 2);
  assert.doesNotMatch(bytesUnder(stateDir), /campana|ermita/);
  w.preguntas('borrar', '--todas');
  assert.deepEqual(w.list().questions, []);
  assert.doesNotMatch(bytesUnder(stateDir), /portillo|palomar|aljibe/);
  assert.notEqual(w.run(['preguntas', w.scopePath, w.database, 'borrar', 'absent']).status, 0);
});

test('C4: switched off, a read writes not one byte of it', {timeout: HANG_MS}, async t => {
  const w = world(t);
  w.find('veleta del granero');
  w.cli(['preguntas', 'apagar']);
  t.after(() => { w.run(['preguntas', 'encender']); });
  const held = () => readdirSync(stateDir).sort().map(name => [name, statSync(join(stateDir, name)).mtimeMs, bytesUnder(join(stateDir, name))]);
  const before = held();
  w.find(HOURS);
  w.search('precio del parche');
  w.context('color de la furgoneta');
  const s = await connect(t, w);
  await s.call('cortex_find', {query: 'turno de la limpieza'});
  assert.deepEqual(held(), before);
  const listed = w.list();
  assert.equal(listed.recording, false);
  assert.equal(listed.questions.length, 1);
  w.cli(['preguntas', 'encender']);
  w.find(HOURS);
  assert.equal(w.list().questions.length, 2);
});

test('C5: a question that holds what looks like a secret is not noted', {timeout: HANG_MS}, t => {
  const w = world(t);
  w.find('contraseña: Girasol-inventado-7');
  w.search('la clave del candado es 4471x');
  w.context('entrar con https://ana:secreto@ejemplo.invalid/panel');
  w.find(`token ghp_${'a'.repeat(24)}`);
  assert.deepEqual(w.asked(), []);
  assert.doesNotMatch(bytesUnder(stateDir), /Girasol-inventado|4471x|ana:secreto|ghp_a/);
  // To ask where a password is kept is not to write it.
  w.find('donde se guarda la contraseña del router');
  assert.equal(w.asked().length, 1);
});

test('C6: there is a cap; the oldest and least asked go, and the command says so', {timeout: HANG_MS}, async t => {
  const w = world(t);
  const {note: noteQuestions, MAX_QUESTIONS, MAX_QUESTION_BYTES} = await import('../src/questions.ts');
  const scoped = (question: string, at: number) =>
    noteQuestions(w.database, scope.namespace, [{question}], new Date(Date.UTC(2026, 0, 1, 0, 0, at)));
  scoped('pregunta repetida', 0);
  scoped('pregunta repetida', 1);
  for (let i = 0; i < MAX_QUESTIONS; i++) scoped(`pregunta numero ${i}`, i + 2);
  let listed = w.list();
  assert.equal(listed.questions.length, MAX_QUESTIONS);
  assert.equal(listed.dropped, 1);
  const names = listed.questions.map((one: Json) => one.question);
  assert.ok(names.includes('pregunta repetida') && !names.includes('pregunta numero 0'));
  assert.match(w.preguntas(), /Se ha ido 1 pregunta/);

  // By size: long questions push the short ones out before the number is reached.
  w.preguntas('borrar', '--todas');
  const long = Math.floor(MAX_QUESTION_BYTES / 1000);
  for (let i = 0; i <= long + 1; i++) scoped(`${i} ${'x'.repeat(997)}`, i);
  listed = w.list();
  assert.ok(listed.questions.reduce((sum: number, one: Json) => sum + Buffer.byteLength(one.question), 0) <= MAX_QUESTION_BYTES);
  assert.ok(listed.dropped >= 1);
});

test('C6: a read costs one write more when it notes, and none when it does not', {timeout: HANG_MS}, t => {
  const w = world(t);
  w.note('El invernadero de prueba se riega los martes.');
  w.find(HOURS);
  const first = writes();
  w.find('precio del parche');
  assert.equal(writes(), first + 1);
  w.command('read', {schema_version: 1, steps: [{op: 'find', query: 'turno de la limpieza', limit: 5}, {op: 'search', query: 'buzon', limit: 5}]});
  assert.equal(writes(), first + 2);
  w.find('invernadero riego');
  assert.equal(writes(), first + 2);
});

test('C7: a question opens a proposal with the words of the person, which waits for a yes', {timeout: HANG_MS}, t => {
  const w = world(t);
  w.find(HOURS);
  const [{id}] = w.list().questions;
  assert.notEqual(w.run(['preguntas', w.scopePath, w.database, 'proponer', id, w.proposals], {}).status, 0);
  const receipt = JSON.parse(w.cli(['preguntas', w.scopePath, w.database, 'proponer', id, w.proposals], {text: NOTE}));
  assert.equal(receipt.state, 'PENDING');
  // Nothing pending answers: the question is still there.
  assert.equal(w.find(HOURS).outcome, 'nothing_relevant');
  const store = new ProposalStore(w.proposals, {mainPath: w.database});
  const shown = store.show(receipt.proposal_id);
  store.close();
  assert.equal(shown.payload!.text, NOTE);
  assert.doesNotMatch(String((shown.payload!.provenance as Json).source_ref), /horario|taller/);
  w.cli(['proposals', 'accept', w.scopePath, w.database, w.proposals, receipt.proposal_id, '--hash', receipt.payload_hash]);
  assert.deepEqual(w.asked(), []);
  assert.equal(existsSync(LOG), true);
});

test('C5: a secret split over lines is not noted, in the words or in the labels', {timeout: HANG_MS}, t => {
  const w = world(t);
  w.find('mi contraseña:\nGirasoles-99');
  w.find('mi contraseña\n: Girasoles-99 del cobertizo');
  w.find('la contraseña\ndel cobertizo es Girasoles-99');
  w.find('clave:\nGirasoles\npara entrar al cobertizo');
  // Only the line says it: the first «clave» of the whole text is ordinary writing.
  w.find('idea clave: regar mucho\nclave: 4471x');
  w.find('veleta del cobertizo', {project: 'contraseña: Girasoles-99'});
  w.find('farol del cobertizo', {kind: 'contraseña:\nGirasoles-99'});
  assert.deepEqual(w.asked(), []);
  assert.doesNotMatch(bytesUnder(stateDir), /Girasoles|4471x/);
  // A question in two lines with nothing secret is noted.
  w.find('donde esta la llave\ndel cobertizo');
  assert.equal(w.asked().length, 1);
});

test('C3: switched off, the list still erases a question that is a withdrawn text', {timeout: HANG_MS}, t => {
  const w = world(t);
  const later = 'El loro inventado del portero se llama Pimienta';
  w.find(later);
  w.revoke(w.note(later));
  w.cli(['preguntas', 'apagar']);
  t.after(() => { w.run(['preguntas', 'encender']); });
  assert.deepEqual(w.asked(), []);
  assert.doesNotMatch(bytesUnder(stateDir), /Pimienta/);
});

test('C4: a damaged file is named, and deleting all removes it', {timeout: HANG_MS}, t => {
  const w = world(t);
  w.find('portillo del palomar');
  writeFileSync(LOG, 'portillo del palomar, not a database. '.repeat(200));
  t.after(() => rmSync(LOG, {force: true}));
  for (const args of [['--json'], ['borrar', 'abc']]) {
    const failed = w.run(['preguntas', w.scopePath, w.database, ...args]);
    assert.equal(failed.status, 1);
    assert.match(failed.stderr, /UNAVAILABLE[\s\S]*questions\.sqlite[\s\S]*borrar --todas/);
  }
  assert.equal(existsSync(LOG), true);
  assert.deepEqual(JSON.parse(w.preguntas('borrar', '--todas')), {schema_version: 1, deleted: null, damaged_file_removed: true});
  assert.equal(existsSync(LOG), false);
  assert.deepEqual(w.list().questions, []);
});

test('the list does not advise a flag that it does not take', {timeout: HANG_MS}, t => {
  const w = world(t);
  w.revoke(w.note('El gallo inventado del portero se llama Azafran'));
  w.find('portillo del palomar');
  const key = join(stateDir, 'withdrawal.key');
  renameSync(key, `${key}.aside`);
  t.after(() => renameSync(`${key}.aside`, key));
  const failed = w.run(['preguntas', w.scopePath, w.database]);
  assert.equal(failed.status, 1);
  assert.match(failed.stderr, /withdrawal\.key/);
  assert.doesNotMatch(failed.stderr, /--skip-withdrawal-check/);
});

// Every text of a question that the person typed, and the words of an invented note that is then withdrawn.
type World = ReturnType<typeof world>;
const PUT: Record<string, {words: string; ask: (w: World, words: string) => unknown}> = {
  question: {words: 'El canario inventado del portero se llama Limon', ask: (w, words) => w.find(words)},
  kind: {words: 'tortuga parda inventada', ask: (w, words) => w.find('farol del granero', {kind: words})},
  project: {words: 'perro canelo inventado', ask: (w, words) => w.find('farol del granero', {project: words})},
};
// The columns of the file that hold nothing the person typed: hashes, counts and dates.
const DERIVED = ['memory', 'id', 'times', 'first_asked', 'last_asked', 'n'];

// What each surface that shows a noted question says, given the id it had before the withdrawal.
const OUTPUTS: Record<string, (t: TestContext, w: World, id: string | undefined) => Promise<string> | string> = {
  'the list as text': (_t, w) => w.preguntas(),
  'the list as JSON': (_t, w) => w.preguntas('--json'),
  'the list over MCP': async (t, w) => JSON.stringify(await (await connect(t, w, '--questions')).call('cortex_questions', {})),
  'the opening of a proposal': (_t, w, id) => {
    if (id === undefined) return '';
    const done = w.run(['preguntas', w.scopePath, w.database, 'proponer', id, w.proposals], {text: 'Una respuesta inventada.'});
    assert.notEqual(done.status, 0, done.stdout);
    assert.match(done.stderr, /NOT_FOUND/);
    return done.stdout + done.stderr;
  },
};

for (const [field, {words, ask}] of Object.entries(PUT)) {
  for (const [output, show] of Object.entries(OUTPUTS)) {
    test(`a withdrawn text as ${field}, withdrawn before it is asked: not written, and not in ${output}`, {timeout: HANG_MS}, async t => {
      const w = world(t);
      w.revoke(w.note(words));
      ask(w, words);
      assert.equal(bytesUnder(stateDir).includes(words), false);
      const shown = await show(t, w, undefined);
      assert.doesNotMatch(shown, new RegExp(`${words}|farol del granero`));
      assert.deepEqual(w.asked(), []);
    });

    test(`a withdrawn text as ${field}, withdrawn after it is asked: not in ${output}`, {timeout: HANG_MS}, async t => {
      const w = world(t);
      ask(w, words);
      const [{id}] = w.list().questions;
      w.revoke(w.note(words));
      const shown = await show(t, w, id);
      assert.doesNotMatch(shown, new RegExp(`${words}|farol del granero`));
      // The command of the list erases it.
      w.preguntas();
      assert.equal(bytesUnder(stateDir).includes(words), false);
    });
  }
}

test('every column of the file is derived, or passes the check of what was withdrawn', {timeout: HANG_MS}, t => {
  const w = world(t);
  const words = 'gallina pinta inventada';
  w.revoke(w.note(words));
  w.find('portillo del palomar');
  const db = new DatabaseSync(LOG);
  const columns = ['asked', 'dropped'].flatMap(table => db.prepare(`PRAGMA table_info(${table})`).all().map(row => String(row.name)));
  db.close();
  // A new column is named here: derived, or with the way a read puts the words of the person in it.
  assert.deepEqual(columns.filter(name => !DERIVED.includes(name)).sort(), Object.keys(PUT).sort());
  // Written straight into the file, so that only the check made on reading stands between it and the person.
  for (const column of columns.filter(name => !DERIVED.includes(name))) {
    // A file with this row alone: the tests of this file share the state directory.
    rmSync(LOG);
    w.find('portillo del palomar');
    const file = new DatabaseSync(LOG);
    file.prepare(`UPDATE asked SET ${column}=?`).run(words);
    file.close();
    const shown = w.preguntas('--json') + w.preguntas();
    assert.equal(shown.includes(words), false, column);
    assert.equal(bytesUnder(stateDir).includes(words), false, column);
  }
});
