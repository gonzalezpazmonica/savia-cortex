// The whole life of a memory, walked with the public commands only: import, propose with the form, find, correct,
// history, read at start, copy, lose the folder, recover, check and withdraw. Two rules hold at every step: a corrected
// text comes out only where the history is asked for, and a withdrawn one, with all it had been, comes out nowhere.
// Invented data only.
import { HANG_MS } from './support/hang.ts';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { ElicitRequestSchema } from '@modelcontextprotocol/sdk/types.js';

const root = fileURLToPath(new URL('..', import.meta.url));
const FLAGS = ['--disable-warning=ExperimentalWarning', '--experimental-strip-types'];
const COPY = 'scripts/copia_diaria.ts';
type Json = Record<string, any>;

// Every text has the word of its subject, so that one query finds it and one pattern tells it apart.
const IMPORTED = 'El invernadero inventado se riega los martes.';
const CORRECTED = 'El invernadero inventado se riega los jueves.';
const FORM = 'La caldera inventada se revisa en octubre.';
const TERMINAL = 'La bicicleta inventada duerme en el trastero.';
const START = {op: 'start', project: 'casa', kinds: ['fact'], max_bytes: 32768};
const QUERIES = ['invernadero', 'caldera', 'bicicleta', 'martes', 'jueves'];

function world(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'cortex-cycle-'));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  const [home, notes, copies] = ['casa', 'notas', 'copias'].map(name => join(dir, name));
  const scope = join(home, 'scope.json'), database = join(home, 'cortex.sqlite'), queue = join(home, 'proposals.sqlite');
  const env: Record<string, string> = {...process.env as Record<string, string>, CORTEX_STATE_DIR: join(dir, 'estado')};
  // An empty installation: the folder and the identity of its owner.
  const install = () => {
    mkdirSync(home, {mode: 0o700});
    writeFileSync(scope, JSON.stringify({principal: 'fixture', namespace: 'casa'}), {mode: 0o600});
  };
  install();
  for (const path of [notes, copies]) mkdirSync(path, {mode: 0o700});
  writeFileSync(join(notes, 'invernadero.md'), IMPORTED + '\n');

  // A command that must work: what it says, and what it says as JSON.
  const run = (args: string[], input?: unknown) => {
    const done = spawnSync(process.execPath, [...FLAGS, ...args],
      {cwd: root, env, encoding: 'utf8', timeout: HANG_MS, input: input === undefined ? '' : JSON.stringify(input)});
    assert.equal(done.status, 0, `${args[0]} ${args[1]}: ${done.stdout}${done.stderr}`);
    return done.stdout;
  };
  const cortex = (command: string, input: unknown = {}, base = database): Json =>
    JSON.parse(run(['src/cli.ts', command, scope, base], input));
  const steps = (asked: Json[], base?: string): Json[] => cortex('read', {schema_version: 1, steps: asked}, base).steps;
  const step = (asked: Json, base?: string): Json => steps([asked], base)[0]!;
  const proposals = (verb: string, ...more: string[]) => run(['src/cli.ts', 'proposals', verb, scope, database, queue, ...more]);
  const importNotes = () => {
    const summary = run(['src/cli.ts', 'import', notes, scope, database]);
    const yes = /--confirm ([0-9a-f]{16})/.exec(summary)?.[1];
    return summary + (yes ? run(['src/cli.ts', 'import', notes, scope, database, '--confirm', yes]) : '');
  };

  // What every read gives that nobody asked the history of.
  const given = (base = database) => JSON.stringify([
    cortex('search', {query: 'inventad', limit: 50}, base), cortex('export', {}, base), steps([
      ...QUERIES.flatMap(query => ['search', 'find'].map(op => ({op, query, limit: 10, text: true}))),
      {op: 'list', limit: 50, text: true}, START], base)]);
  const history = (id: string, base?: string) => step({op: 'history', record_id: id}, base);
  // The same for those that ask for it.
  const asked = (ids: string[], base = database) => JSON.stringify([cortex('export', {history: true}, base),
    steps([{op: 'get', record_ids: ids}, ...ids.map(id => ({op: 'history', record_id: id}))], base)]);
  return {dir, home, notes, copies, scope, database, queue, env, install, run, cortex, steps, step, proposals, importNotes, given,
    history, asked};
}

// The MCP server with the form, and a person who answers what `answer` says to each one.
async function assistant(t: TestContext, w: ReturnType<typeof world>) {
  const person = {answer: '', asked: [] as Json[]};
  const client = new Client({name: 'cycle-test', version: '1.0.0'}, {capabilities: {elicitation: {}}});
  client.setRequestHandler(ElicitRequestSchema, async request => {
    person.asked.push(request.params as Json);
    return (person.answer === '' ? {action: 'cancel'} : {action: 'accept', content: {decision: person.answer}}) as never;
  });
  await client.connect(new StdioClientTransport({command: process.execPath, cwd: root, stderr: 'ignore', env: w.env,
    args: [...FLAGS, 'src/mcp.ts', w.scope, w.database, '--proposals', w.queue, '--form']}));
  t.after(() => client.close());
  const raw = async (name: string, args: Json) => await client.callTool({name, arguments: args}) as Json;
  const call = async (name: string, args: Json, answer = ''): Promise<Json> => {
    person.answer = answer;
    const reply = await raw(name, args);
    assert.notEqual(reply.isError, true, JSON.stringify(reply));
    return reply.structuredContent.data;
  };
  return {raw, call, person, close: () => client.close()};
}

test('the whole cycle: a corrected text is only history, a withdrawn one is nowhere', {timeout: HANG_MS}, async t => {
  const w = world(t);

  // Import: a direct write, after the yes to its summary.
  assert.match(w.importNotes(), /entran: 1\b/);
  const [imported] = w.cortex('search', {query: 'invernadero', limit: 5}).hits.map((hit: Json) => hit.record_id) as string[];

  // Propose by MCP: one note accepted in the form, and one left there and accepted at the terminal.
  const first = await assistant(t, w);
  const formed = await first.call('cortex_propose_observe', {text: FORM}, 'guardar');
  assert.equal(formed.approval.state, 'ACCEPTED');
  const waiting = await first.call('cortex_propose_observe', {text: TERMINAL});
  assert.equal(waiting.approval.state, 'PENDING');
  assert.doesNotMatch(w.given(), /trastero/, 'nothing is saved without a yes');
  const accepted = JSON.parse(w.proposals('accept', waiting.proposal_id, '--hash', waiting.payload_hash, '--json')).applied.record_id;

  // Find, as an assistant does.
  const hits = (await first.call('cortex_find', {query: 'cuándo se riega el invernadero'})).hits as Json[];
  assert.deepEqual(hits.map(hit => hit.record_id), [imported]);

  // Correct, with one yes in the form that shows both texts.
  const correction = await first.call('cortex_propose_correct',
    {record_id: imported, expected_version: 1, text: CORRECTED, reason: 'cambió el turno'}, 'corregir');
  assert.equal(correction.approval.state, 'ACCEPTED');
  const current = correction.approval.record_id as string;
  const [formShown] = first.person.asked.slice(-1);
  assert.ok(formShown!.message.includes(IMPORTED) && formShown!.message.includes(CORRECTED));

  // History: the old text comes out here, by both ways of asking, and in no other read.
  const texts = (said: Json) => said.versions.map((version: Json) => version.text);
  assert.deepEqual(texts(w.history(current)), [IMPORTED, CORRECTED]);
  assert.match(JSON.stringify(await first.call('cortex_history', {record_id: current})), /martes/);
  assert.match(w.proposals('history', current, '--with-text'), /martes/);
  const onlyHistory = (base?: string) => {
    const said = w.given(base);
    assert.doesNotMatch(said, /los martes/);
    assert.match(said, /los jueves/);
  };
  onlyHistory();
  assert.doesNotMatch(JSON.stringify(await first.call('cortex_find', {query: 'riega los martes'})), /los martes\./);

  // Read at start: what is in force, and that one of them has an earlier version.
  const start = w.step(START);
  assert.deepEqual(start.notes.map((note: Json) => note.text).sort(), [TERMINAL, FORM, CORRECTED].sort());
  assert.equal(start.with_earlier_versions, 1);

  // Each note says its door, the replaced one too: that of a direct write, and that of its replacement.
  const doors = () => {
    const {records, departures} = w.cortex('export', {});
    return {entered: Object.fromEntries(records.map((note: Json) => [note.id, note.entered_via])),
      left: departures.map((way: Json) => [way.record_id, way.how, way.via])};
  };
  const DOORS = {entered: {[imported]: 'direct', [formed.approval.record_id]: 'form', [accepted]: 'terminal', [current]: 'form'},
    left: [[imported, 'replaced', 'form']]};
  assert.deepEqual(doors(), DOORS);
  const before = w.history(current);
  await first.close();

  // Copy, lose the folder, and recover.
  assert.match(w.run([COPY, 'copiar', w.scope, w.database, '--destino', w.copies]), /copia buena/);
  rmSync(w.home, {recursive: true});
  w.install();
  assert.match(w.run([COPY, 'recuperar', w.scope, w.database, '--destino', w.copies]), /recuperados y comparados 4 recuerdos/);
  onlyHistory();
  assert.deepEqual(w.history(current), before, 'the history comes back as history');
  assert.deepEqual(doors(), DOORS);

  // Check.
  const healthy = (base: string) => assert.deepEqual(w.cortex('check', undefined, base), {healthy: true, notes: 4, problem_count: 0, problems: []});
  healthy(w.database);

  // Withdraw, with one yes that says it takes the earlier version too.
  const second = await assistant(t, w);
  const withdrawal = await second.call('cortex_propose_revoke',
    {record_id: current, expected_version: 1, reason: 'ya no hace falta'}, 'retirar');
  assert.equal(withdrawal.approval.state, 'ACCEPTED');
  assert.match(second.person.asked.at(-1)!.requestedSchema.properties.decision.title, /y su versión anterior/);

  // From here on neither text comes out, not even where the history is asked for.
  const nowhere = (base = w.database) => {
    const said = w.given(base);
    assert.doesNotMatch(said + w.asked([imported, current], base), /riega los/);
    assert.match(said, /caldera[^]*trastero|trastero[^]*caldera/, 'the other notes are still there');
    const gone = w.steps([imported, current].map(id => ({op: 'history', record_id: id})), base);
    for (const {status, versions} of gone) assert.deepEqual([status, versions], ['withdrawn', []]);
  };
  nowhere();
  for (const [name, args] of [['cortex_find', {query: 'riega invernadero'}], ['cortex_search', {query: 'invernadero'}],
    ['cortex_history', {record_id: current}], ['cortex_get', {record_id: imported}]] as const) {
    // A note that is gone may be said to be gone, or not to be there: never what it was.
    assert.doesNotMatch(JSON.stringify(await second.raw(name, args)), /riega los/, name);
  }
  await second.close();
  assert.doesNotMatch(w.proposals('history', current, '--with-text') + w.proposals('history') + w.proposals('list', '--all', '--json'), /riega los/);
  for (const name of readdirSync(w.home)) {
    assert.ok(!readFileSync(join(w.home, name)).includes('riega los'), `${name} holds a withdrawn text`);
  }

  // The copy of before the withdrawal, restored beside the ledger of today: by hand and with the command of the guide.
  const [older] = readdirSync(w.copies).filter(name => name.startsWith('copia-'));
  const partsOf = (name: string) => readdirSync(join(w.copies, name, 'partes')).map(file => readFileSync(join(w.copies, name, 'partes', file), 'utf8')).join('');
  assert.match(partsOf(older!), /los martes[^]*los jueves|los jueves[^]*los martes/, 'that copy still has both');
  const [byHand, byGuide] = ['a-mano.sqlite', 'con-la-guia.sqlite'].map(name => join(w.dir, name));
  for (const base of [byHand!, byGuide!]) copyFileSync(w.database + '.withdrawn', base + '.withdrawn');
  const restored = spawnSync(process.execPath, [...FLAGS, 'src/cli.ts', 'restore-set', w.scope, byHand!], {cwd: root, encoding: 'utf8',
    timeout: HANG_MS, input: JSON.stringify({directory: join(w.copies, older!, 'partes')}),
    env: {...w.env, CORTEX_WITHDRAWAL_WATERMARK: readFileSync(join(w.copies, older!, 'marca.txt'), 'utf8').trim()}});
  assert.equal(restored.status, 0, restored.stderr);
  assert.match(w.run([COPY, 'recuperar', w.scope, byGuide!, '--destino', w.copies]), /1 recuerdos retirados después de la copia/);
  for (const base of [byHand!, byGuide!]) {
    nowhere(base);
    healthy(base);
  }

  // Nor by the next copy or by importing the same folder again, which still has the first text.
  w.run([COPY, 'copiar', w.scope, w.database, '--destino', w.copies]);
  const newest = readdirSync(w.copies).filter(name => name.startsWith('copia-')).sort().at(-1)!;
  assert.notEqual(newest, older);
  assert.doesNotMatch(partsOf(newest), /riega los/);
  assert.doesNotMatch(w.importNotes(), /riega los/);
  nowhere();
});
