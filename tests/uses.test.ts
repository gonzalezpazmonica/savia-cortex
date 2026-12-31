// SC-031, docs/specs/SC-031-use-counts.md: how many times each note was delivered, counted on this machine only and
// used to order. All data is invented. Each test has a state directory of its own.
import { timed } from './support/clock.ts';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import {basename, join} from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test, type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { Store } from '../src/store.ts';
import { HANG_MS, measured } from './support/hang.ts';
import { playing } from './support/terminal.ts';

type Json = Record<string, any>;
const root = fileURLToPath(new URL('..', import.meta.url));
const FLAGS = ['--disable-warning=ExperimentalWarning', '--experimental-strip-types'];
const scope = {principal: 'fixture', namespace: 'alpha'};
const DAY = Date.parse('2026-03-05T17:42:11Z');

function world(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'cortex-uses-'));
  const before = process.env.CORTEX_STATE_DIR;
  const state = join(dir, 'state');
  process.env.CORTEX_STATE_DIR = state;
  t.after(() => {
    process.env.CORTEX_STATE_DIR = before;
    rmSync(dir, {recursive: true, force: true});
  });
  const scopePath = join(dir, 'scope.json');
  const database = join(dir, 'store.sqlite');
  writeFileSync(scopePath, JSON.stringify(scope), {mode: 0o600});
  new Store(database).close();
  let n = 0;
  const main = <T>(run: (store: Store) => T, options: Json = {}, path = database): T => {
    const {clock = () => DAY, ...rest} = options;
    const store = timed(clock, () => new Store(path, false, undefined, undefined, rest));
    try { return run(store); } finally { store.close(); }
  };
  const run = (op: string, input: Json) => main(store => store.execute(scope, op as never, input) as Json);
  const note = (text: string, extra: Json = {}) => run('observe', {idempotency_key: `k-${++n}`,
    source_ref: `synthetic:${n}`, observed_at: '2026-01-02T10:00:00.000Z', text, ...extra}).record_id as string;
  const revoke = (record_id: string) =>
    run('revoke', {record_id, expected_version: 1, reason: 'invented', idempotency_key: `r-${++n}`});
  const cli = (args: string[], input?: Json | string) => {
    const done = spawnSync(process.execPath, [...FLAGS, 'src/cli.ts', ...args], {cwd: root, encoding: 'utf8',
      input: input === undefined ? '' : JSON.stringify(input), env: process.env});
    return {status: done.status, out: done.stdout, err: done.stderr};
  };
  const ok = (args: string[], input?: Json) => {
    const done = cli(args, input);
    assert.equal(done.status, 0, done.err);
    return done.out;
  };
  const json = (args: string[], input?: Json) => JSON.parse(ok(args, input)) as Json;
  const search = (query: string, flags: string[] = [], limit = 10) =>
    json(['search', scopePath, database, ...flags], {query, limit}).hits.map((hit: Json) => hit.record_id) as string[];
  const find = (query: string, flags: string[] = [], limit = 10) =>
    json(['find', scopePath, database, ...flags], {query, limit}).hits.map((hit: Json) => hit.record_id) as string[];
  return {dir, state, scopePath, database, main, run, note, revoke, cli, ok, json, search, find};
}
type World = ReturnType<typeof world>;

// The only file of counts of the state directory.
function countsFile(w: World): string | undefined {
  const dir = join(w.state, 'uses');
  const names = existsSync(dir) ? readdirSync(dir).filter(name => name.endsWith('.db')) : [];
  assert.ok(names.length <= 1, names.join());
  return names[0] === undefined ? undefined : join(dir, names[0]);
}
function rows(w: World): Json[] {
  const file = countsFile(w);
  if (!file) return [];
  const db = new DatabaseSync(file, {readOnly: true});
  try {
    return db.prepare('SELECT * FROM note_uses').all().map(row => ({...row}));
  } finally { db.close(); }
}
const times = (w: World) => Object.fromEntries(rows(w).map(row => [row.record_id, row.times]));
// As if a note had been delivered `count` times, on the injected day.
const used = (w: World, id: string, count: number) => w.main(store => {
  for (let i = 0; i < count; i++) store.delivered(scope, {hits: [{record_id: id}]});
});

const MONDAY = 'The invented workshop opens at nine on monday.';
const FRIDAY = 'The invented workshop opens at nine on friday.';

test('C1: the table holds a count and a day, and nothing of what was asked or of the note', t => {
  const w = world(t);
  const id = w.note('Zarzamora: the invented kiln is fired on thursdays.', {project: 'taller'});
  for (let i = 0; i < 3; i++) w.main(store => store.delivered(scope, store.execute(scope, 'find', {query: 'kiln zarzamora', limit: 5}) as Json));
  const db = new DatabaseSync(countsFile(w)!, {readOnly: true});
  const columns = db.prepare("SELECT name FROM pragma_table_info('note_uses') ORDER BY cid").all().map(row => row.name);
  const tables = db.prepare("SELECT name FROM sqlite_schema WHERE type='table'").all().map(row => row.name);
  db.close();
  assert.deepEqual(tables, ['note_uses']);
  assert.deepEqual(columns, ['namespace', 'record_id', 'version', 'times', 'last_day']);
  assert.deepEqual(rows(w), [{namespace: 'alpha', record_id: id, version: 1, times: 3, last_day: '2026-03-05'}]);
  assert.doesNotMatch(JSON.stringify(rows(w)), /zarzamora|kiln|fixture|17:42|taller/i);
});

test('C2: every read counts what it gives, once per reply; copies, status and reads for itself do not', t => {
  const w = world(t);
  // Two passages of one note that hold the words, so that the context gives it in parts.
  const id = w.note('The invented loom is threaded in march.\n\n## Loom\n\nThe loom needs blue thread.');
  w.search('loom');
  assert.deepEqual(times(w), {[id]: 1});
  w.find('loom thread');
  assert.deepEqual(times(w), {[id]: 2});
  w.json(['read', w.scopePath, w.database], {schema_version: 1,
    steps: [{op: 'find', query: 'loom', limit: 5}, {op: 'search', query: 'loom', limit: 5}]});
  assert.deepEqual(times(w), {[id]: 3});
  w.ok(['context', w.scopePath, w.database, '--json'], {intent: 'loom thread'});
  assert.deepEqual(times(w), {[id]: 4});
  w.ok(['context', w.scopePath, w.database], {layer: 'source', record_id: id, version: 1});
  assert.deepEqual(times(w), {[id]: 5});
  // A batch that lists a note and gets it delivers it once.
  w.json(['read', w.scopePath, w.database], {schema_version: 1, steps: [{op: 'list', limit: 5}, {op: 'get', record_ids: [id]}]});
  assert.deepEqual(times(w), {[id]: 6});
  // None of these gives a note to who asked.
  w.json(['export', w.scopePath, w.database], {});
  w.json(['status', w.scopePath, w.database], {});
  w.search('nothing of this');
  w.main(store => { store.execute(scope, 'find', {query: 'loom', limit: 5}); store.execute(scope, 'search', {query: 'loom', limit: 5}); });
  assert.deepEqual(times(w), {[id]: 6});
});

test('C3: use only breaks ties, and never changes which notes are given', t => {
  const w = world(t);
  const notes = [w.note(MONDAY), w.note(FRIDAY)];
  const today = {search: w.search('workshop opens', ['--no-uses']), find: w.find('workshop opens', ['--no-uses']),
    one: w.find('workshop opens', ['--no-uses'], 1)};
  const other = today.find[1];
  used(w, other, 12);
  assert.deepEqual(w.find('workshop opens'), [other, today.find[0]]);
  assert.deepEqual(w.search('workshop opens'), [today.search.find(id => id === other), today.search.find(id => id !== other)]);
  assert.deepEqual(w.find('workshop opens', ['--no-uses']), today.find);
  assert.deepEqual(w.search('workshop opens', ['--no-uses']), today.search);
  // With a limit the set is that of today's order, although the note left out is the used one.
  used(w, notes.find(id => id !== today.one[0])!, 40);
  assert.deepEqual(w.find('workshop opens', [], 1), today.one);
  const read = w.json(['read', w.scopePath, w.database], {schema_version: 1, steps: [{op: 'find', query: 'workshop opens', limit: 5}]});
  assert.deepEqual(read.steps[0].hits.map((hit: Json) => hit.record_id).sort(), [...notes].sort());
  const plain = w.json(['read', w.scopePath, w.database, '--no-uses'], {schema_version: 1, steps: [{op: 'find', query: 'workshop opens', limit: 5}]});
  assert.deepEqual(plain.steps[0].hits.map((hit: Json) => hit.record_id), today.find);
});

test('C3: a more relevant note stays first however much another is used', t => {
  const w = world(t);
  const both = w.note('The invented workshop opens at nine and sells clay.');
  const one = w.note('The invented workshop sells paint, brushes, paper and many other small things on the side.');
  used(w, one, 30);
  assert.deepEqual(w.find('workshop opens clay sells'), [both, one]);
});

test('C3: the context gives the same notes, the used one first among equals', t => {
  const w = world(t);
  w.note(MONDAY);
  w.note(FRIDAY);
  const ask = (flags: string[]) => JSON.parse(w.ok(['context', w.scopePath, w.database, '--json', ...flags], {intent: 'workshop opens'})) as Json;
  const today = ask(['--no-uses']).notes.map((item: Json) => item.id);
  used(w, today[1], 9);
  assert.deepEqual(ask([]).notes.map((item: Json) => item.id), [today[1], today[0]]);
  assert.deepEqual(ask(['--no-uses']).notes.map((item: Json) => item.id), today);
});

test('C4: a note that was never used is found, listed and told as never used', t => {
  const w = world(t);
  const old = w.note('An invented glaze recipe nobody has asked for.', {project: 'taller', observed_at: '2019-01-01T00:00:00.000Z'});
  const often = w.note('The invented kiln is fired on thursdays.', {project: 'taller'});
  used(w, often, 50);
  const report = w.ok(['uses', w.scopePath, w.database, '--project', 'taller']);
  assert.match(report, new RegExp(`50 veces.*2026-03-05.*${often}`));
  const never = report.slice(report.indexOf('Sin ninguna entrega'));
  assert.ok(never.includes(old) && !never.includes(often), report);
  assert.doesNotMatch(report, /glaze|kiln/);
  assert.deepEqual(w.search('glaze'), [old]);
  assert.deepEqual(w.find('glaze recipe'), [old]);
  const listed = w.json(['read', w.scopePath, w.database], {schema_version: 1, steps: [{op: 'list', limit: 10}]});
  assert.ok(listed.steps[0].records.some((note: Json) => note.record_id === old));
});

test('C5: a withdrawal takes the count with it in the same cut; a note that waits keeps it', t => {
  const w = world(t);
  const gone = w.note('The invented ferry leaves at seven.', {project: 'ruta'});
  const waits = w.note('The invented bridge toll is waived.', {project: 'ruta'});
  used(w, gone, 3);
  used(w, waits, 5);
  w.revoke(gone);
  assert.deepEqual(times(w), {[waits]: 5});
  // It rests on a claim with one origin of the two it needs, so it is set apart until another one comes.
  const first = w.note('First invented sighting of the barrier.');
  const claim = w.run('claim_add', {idempotency_key: 'c-1', statement: 'The invented barrier is open', threshold: 2,
    support: [{record_id: first, group: 'a'}]}).claim_id as string;
  w.ok(['depends', 'add', w.scopePath, w.database, waits, claim]);
  assert.deepEqual(w.find('bridge toll'), []);
  const report = w.ok(['uses', w.scopePath, w.database, '--project', 'ruta']);
  assert.ok(!report.includes(gone) && !report.includes(waits), report);
  assert.equal(times(w)[waits], 5);
  const second = w.note('Second invented sighting of the barrier.');
  w.run('claim_add', {idempotency_key: 'c-2', statement: 'The invented barrier stays open', threshold: 1, support: [{record_id: second}]});
  w.ok(['depends', 'remove', w.scopePath, w.database, waits, claim]);
  assert.deepEqual(w.find('bridge toll'), [waits]);
  assert.equal(times(w)[waits], 6);
});

test('C5: a withdrawal is done although the counts cannot be written, and the next writer forgets them', t => {
  const w = world(t);
  const gone = w.note('The invented ferry leaves at seven.', {project: 'ruta'});
  used(w, gone, 3);
  const file = countsFile(w)!;
  chmodSync(file, 0o400);
  w.revoke(gone);
  assert.deepEqual(w.find('ferry'), []);
  assert.ok(!w.ok(['uses', w.scopePath, w.database]).includes(gone));
  chmodSync(file, 0o600);
  w.main(() => {});
  assert.deepEqual(times(w), {});
});

test('C6: reading answers the same when the counts or the database cannot be written', async t => {
  const w = world(t);
  const id = w.note(MONDAY);
  const reply = () => w.cli(['find', w.scopePath, w.database], {query: 'workshop', limit: 5});
  const well = reply();
  const file = countsFile(w)!;
  const same = () => {
    const done = reply();
    assert.deepEqual([done.status, done.out, done.err], [0, well.out, well.err]);
  };
  chmodSync(file, 0o400);
  same();
  chmodSync(file, 0o600);
  // Another process holds the file.
  const holder = new DatabaseSync(file);
  holder.exec('BEGIN EXCLUSIVE');
  same();
  holder.exec('ROLLBACK');
  holder.close();
  writeFileSync(file, 'not a database');
  same();
  rmSync(file);
  mkdirSync(file);
  same();
  rmSync(file, {recursive: true});
  // A database opened only to be read, on a file nobody can write.
  chmodSync(w.database, 0o400);
  const store = new Store(w.database, true);
  try {
    const found = store.reader(scope).find({query: 'workshop', limit: 5});
    store.delivered(scope, found as Json);
    assert.equal(found.hits.length, 1);
  } finally {
    store.close();
    chmodSync(w.database, 0o600);
  }
  assert.ok(id);
});

test('C7: the counts are shown by reference and set to zero only after a written yes', async t => {
  const w = world(t);
  const mine = w.note('The invented kiln is fired on thursdays.', {project: 'taller'});
  const other = w.note('The invented ferry leaves at seven.', {project: 'ruta'});
  used(w, mine, 2);
  used(w, other, 4);
  const args = ['uses', 'forget', w.scopePath, w.database, '--project', 'taller'];
  // No terminal: nothing is asked and nothing is deleted.
  assert.equal(w.cli(args).status, 1);
  const {usesCommand} = await import('../src/uses_cli.ts');
  const said: string[] = [];
  const io = (answer: string) => ({out: (text: string) => { said.push(text); }, err: (text: string) => { said.push(text); },
    ask: async (question: string) => { said.push(question); return answer; }});
  await playing(io('no'),
      () => usesCommand(args.slice(1)));
  assert.deepEqual(times(w), {[mine]: 2, [other]: 4});
  await playing(io('borrar'),
      () => usesCommand(args.slice(1)));
  assert.deepEqual(times(w), {[other]: 4});
  assert.match(said.join(''), /taller/);
  process.exitCode = 0;
});

test('C8: the counts travel in no copy', t => {
  const w = world(t);
  const id = w.note(MONDAY);
  used(w, id, 7);
  const bundle = w.json(['export', w.scopePath, w.database], {});
  assert.doesNotMatch(JSON.stringify(bundle), /note_uses|last_day|"times"/);
  mkdirSync(join(w.dir, 'other'));
  const copy = join(w.dir, 'other', 'store.sqlite');
  w.main(() => {}, {}, copy);
  process.env.CORTEX_WITHDRAWAL_WATERMARK = bundle.watermark;
  t.after(() => { delete process.env.CORTEX_WITHDRAWAL_WATERMARK; });
  w.main(store => store.execute(scope, 'restore', bundle), {}, copy);
  const report = w.ok(['uses', w.scopePath, copy]);
  assert.match(report.slice(report.indexOf('Sin ninguna entrega')), new RegExp(id));
  assert.match(report, /ninguna todavía/);
});

test('C9: the number goes up, and a database of any earlier number is brought up every time', t => {
  const w = world(t);
  const number = (sql = 'PRAGMA user_version') => {
    const db = new DatabaseSync(w.database);
    try { return Number(db.prepare(sql).get()?.user_version ?? 0); } finally { db.close(); }
  };
  assert.equal(number(), 11);
  for (const before of [0, 6, 7, 9]) {
    number(`PRAGMA user_version = ${before}`);
    const id = w.note(`The invented number ${before} kiln.`);
    used(w, id, 1);
    assert.equal(number(), 11);
    assert.equal(times(w)[id], 1);
  }
});

test('C10: MCP counts and orders the same way, with the same shapes, and leaves the database as it was', {timeout: HANG_MS}, async t => {
  const w = world(t);
  w.note(MONDAY);
  w.note(FRIDAY);
  const today = w.find('workshop opens', ['--no-uses']);
  used(w, today[1], 5);
  const before = times(w);
  const bytes = readFileSync(w.database);
  const client = new Client({name: 'cortex-uses-test', version: '1.0.0'});
  await client.connect(new StdioClientTransport({command: process.execPath, cwd: root, stderr: 'ignore',
    args: [...FLAGS, 'src/mcp.ts', w.scopePath, w.database], env: {...process.env as Record<string, string>}}));
  t.after(() => client.close());
  await client.listTools();
  const call = async (name: string, args: Json) => {
    const reply = await client.callTool({name, arguments: args}) as Json;
    assert.notEqual(reply.isError, true, JSON.stringify(reply));
    return reply.structuredContent.data as Json;
  };
  assert.deepEqual((await call('cortex_find', {query: 'workshop opens'})).hits.map((hit: Json) => hit.record_id), [today[1], today[0]]);
  await call('cortex_search', {query: 'workshop'});
  await call('cortex_context', {intent: 'workshop opens'});
  await call('cortex_get', {record_id: today[0]});
  await call('cortex_status', {});
  // find, search, context and get count; status does not.
  assert.deepEqual(times(w), {[today[0]]: before[today[0]] + 4, [today[1]]: before[today[1]] + 3});
  assert.ok(bytes.equals(readFileSync(w.database)), 'the MCP server does not write the database');
});

// A withdrawal of a note whose count is in `file`: done, with nothing of the text left in the database.
function withdrawn(w: World, id: string) {
  const db = new DatabaseSync(w.database, {readOnly: true});
  try {
    assert.deepEqual({...db.prepare('SELECT version, text FROM records WHERE id=?').get(id)}, {version: 2, text: null});
  } finally { db.close(); }
}

test('C5: a counts file damaged inside does not stop a withdrawal', t => {
  const w = world(t);
  const gone = w.note('The invented ferry leaves at seven.', {project: 'ruta'});
  used(w, gone, 3);
  const file = countsFile(w)!;
  // The header and the schema stay; the pages of the table and of its index are broken.
  const bytes = readFileSync(file);
  assert.ok(bytes.length > 4096);
  writeFileSync(file, bytes.fill(0xff, 4096));
  w.revoke(gone);
  withdrawn(w, gone);
  assert.deepEqual(w.find('ferry'), []);
  // The database is still written after it.
  assert.ok(w.note('The invented bridge toll is waived.'));
});

test('C5: a counts file that another process is reading does not stop a withdrawal', t => {
  const w = world(t);
  const gone = w.note('The invented ferry leaves at seven.', {project: 'ruta'});
  used(w, gone, 3);
  const reader = new DatabaseSync(countsFile(w)!, {readOnly: true});
  try {
    reader.exec('BEGIN');
    reader.prepare('SELECT * FROM note_uses').all();
    w.revoke(gone);
  } finally { reader.close(); }
  withdrawn(w, gone);
  w.main(() => {});
  assert.deepEqual(times(w), {});
});

test('C5: a withdrawal does not wait for the counts as long as it waits for the database', t => {
  const w = world(t);
  const gone = w.note('The invented ferry leaves at seven.', {project: 'ruta'});
  used(w, gone, 3);
  const holder = new DatabaseSync(countsFile(w)!);
  // The database is given a long wait, so that the bound does not depend on how fast the machine is.
  const store = timed(() => DAY, () => new Store(w.database, false, undefined, 20_000));
  try {
    holder.exec('BEGIN EXCLUSIVE');
    // How long each connection to the counts is told to wait, which the machine does not stretch.
    const waits: number[] = [];
    const exec = DatabaseSync.prototype.exec;
    t.mock.method(DatabaseSync.prototype, 'exec', function (this: DatabaseSync, sql: string) {
      const wait = /busy_timeout\s*=\s*(\d+)/.exec(sql);
      if (wait && this.location()?.endsWith(basename(countsFile(w)!))) waits.push(Number(wait[1]));
      return exec.call(this, sql);
    });
    const start = performance.now();
    store.execute(scope, 'revoke', {record_id: gone, expected_version: 1, reason: 'invented', idempotency_key: 'r-held'});
    measured(t, performance.now() - start, 10_000, 'withdrawal with the counts held');
    assert.ok(waits.length > 0 && waits.every(wait => wait < 20_000), `${waits}`);
  } finally {
    store.close();
    holder.close();
  }
  withdrawn(w, gone);
});

test('C6: counting a delivery never fails, whatever the reply or the clock', t => {
  const w = world(t);
  w.main(store => store.delivered(scope, {steps: [{op: 'search'}]}));
  w.main(store => store.delivered(scope, {hits: [{record_id: 'invented'}]}), {clock: () => Number.NaN});
  assert.deepEqual(times(w), {});
});

test('C7: the report says in which time the day is told', t => {
  const w = world(t);
  used(w, w.note(MONDAY), 1);
  assert.match(w.ok(['uses', w.scopePath, w.database]), /UTC/);
});

test('C8: a copy in parts carries no count, and the restored notes start at zero', t => {
  const w = world(t);
  const ids = [w.note(MONDAY), w.note(FRIDAY)];
  used(w, ids[0], 7);
  const set = join(w.dir, 'set');
  const {watermark} = w.main(store => store.execute(scope, 'export-set' as never, {directory: set}) as Json);
  const files = readdirSync(set);
  assert.ok(files.length > 1, files.join());
  for (const name of files) assert.doesNotMatch(readFileSync(join(set, name), 'utf8'), /note_uses|last_day|"times"/);
  mkdirSync(join(w.dir, 'other'));
  const copy = join(w.dir, 'other', 'store.sqlite');
  w.main(() => {}, {}, copy);
  process.env.CORTEX_WITHDRAWAL_WATERMARK = watermark;
  t.after(() => { delete process.env.CORTEX_WITHDRAWAL_WATERMARK; });
  const restored = timed(() => DAY, () => new Store(copy, false, undefined, undefined, {exclusive: true}));
  try { restored.execute(scope, 'restore-set' as never, {directory: set}); } finally { restored.close(); }
  const report = w.ok(['uses', w.scopePath, copy]);
  assert.match(report, /ninguna todavía/);
  for (const id of ids) assert.ok(report.slice(report.indexOf('Sin ninguna entrega')).includes(id), report);
  // The counts of the database it was copied from stay.
  assert.deepEqual(times(w), {[ids[0]]: 7});
});
