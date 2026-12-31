// SC-032, SC-033, SC-034 and SC-035 together: what each one stores does not let a withdrawn text back through the
// others, and a database made before them comes up to date and loses nothing. Invented data only.
import { HANG_MS } from './support/hang.ts';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { copyFileSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test, type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { SCHEMA_VERSION } from '../src/schema.ts';
import { cli, observation, ok, proposal, revocation, scope, workspace } from './support/sc014.ts';

type Json = Record<string, any>;
const root = fileURLToPath(new URL('..', import.meta.url));
// Every verb of the families of commands that the four bring or change, read from their own sources.
const verbsIn = (file: string, list: RegExp, verb: RegExp) =>
  [...list.exec(readFileSync(join(root, 'src', file), 'utf8'))![1]!.matchAll(verb)].map(found => found[1]!);
const FAMILIES: Record<string, string[]> = {
  nombres: verbsIn('names_cli.ts', /const VERBS[^=]*= \{\n([^]*?)\n\};/, /^ {2}'?([a-z-]+)'?:/gm),
  controles: verbsIn('control_cli.ts', /const VERBS = \[([^\]]*)\]/, /'([a-z-]+)'/g),
  proposals: verbsIn('proposals_cli.ts', /const VERBS = \[([^\]]*)\]/, /'([a-z-]+)'/g),
  review: verbsIn('review_cli.ts', /!\[([^\]]*)\]\.includes\(verb\)/, /'([a-z-]+)'/g),
  preguntas: verbsIn('questions_cli.ts', /PREGUNTAS_USAGE = `([^`]*)`/, /(?:<database> |cortex preguntas |\|)(borrar|proponer|apagar|encender)/g),
};
const NODE = ['--disable-warning=ExperimentalWarning', '--experimental-strip-types'];
// The whole text of the note that is withdrawn. It is short so that it fits in a name, a kind, a project and a question.
const GONE = 'El torno de Zumaque vence el 30/06/2041';
const TRACE = /zumaque/i;

function world(t: TestContext) {
  const w = workspace(t);
  const env = {...process.env, CORTEX_STATE_DIR: w.state};
  const run = (args: string[], input?: unknown) => cli(w, args, input ?? {}, {CORTEX_PROPOSALS_DB: ''});
  const done = (args: string[], input?: unknown): Json => {
    const got = run(args, input);
    assert.equal(got.status, 0, `${args.slice(0, 2).join(' ')}: ${got.stderr}`);
    return JSON.parse(got.stdout);
  };
  let keys = 0;
  const note = (text: string, extra: Json = {}) => ok(w, 'observe', {...observation(`k${++keys}`, text), ...extra}).record_id as string;
  const revoke = (id: string) => ok(w, 'revoke', revocation(`r${++keys}`, id));
  const yes = (made: Json): Json => done(['proposals', 'accept', w.scope, w.db, w.proposals, made.proposal_id, '--hash', made.payload_hash, '--json']);
  const thing = (name: string) => yes(done(['nombres', 'crear', w.scope, w.db, w.proposals, '--nombre', name, '--clase', 'cosa'])).applied.record_id as string;
  const review = (input: Json) => done(['review', 'propose', w.scope, w.db, w.proposals], input);
  const control = (question: string) => {
    const draft = done(['controles', 'guardar', w.scope, w.db, w.proposals, '--buscar', question]);
    done(['controles', 'aceptar', w.scope, w.db, w.proposals, draft.draft_id]);
  };
  const pending = () => done(['proposals', 'list', w.scope, w.db, w.proposals, '--json']).proposals as Json[];
  return {w, env, run, done, note, revoke, yes, thing, review, control, pending};
}

async function connect(t: TestContext, w: ReturnType<typeof world>) {
  const client = new Client({name: 'cortex-union-test', version: '1'});
  await client.connect(new StdioClientTransport({command: process.execPath, cwd: root, stderr: 'ignore', env: w.env as Record<string, string>,
    args: [...NODE, 'src/mcp.ts', w.w.scope, w.w.db, '--proposals', w.w.proposals, '--controls', '--questions', '--tidy', '--names']}));
  t.after(() => client.close());
  const tools = (await client.listTools()).tools.map(tool => tool.name);
  const call = async (name: string, args: Json = {}) => {
    assert.ok(tools.includes(name), name);
    return JSON.stringify(await client.callTool({name, arguments: args}));
  };
  return {tools, call};
}

test('a withdrawn text comes out of none of what the four add, in the terminal or over MCP', {timeout: HANG_MS}, async t => {
  const s = world(t);
  const {w, done, note} = s;
  // Asked before the note exists, so that both are noted as questions without an answer: as words, and as a project.
  ok(w, 'find', {query: GONE, limit: 5});
  ok(w, 'find', {query: 'calendario de la caldera', limit: 5, project: GONE});
  const gone = note(GONE);
  const kept = note('El banco de trabajo se limpia los viernes.');
  s.yes(s.review({record_id: gone, expected_version: 1, review_on: '2026-01-01'}));
  s.control(GONE);
  s.control('banco de trabajo');
  const named = s.thing(GONE);
  const other = s.thing('el banco');
  s.yes(done(['nombres', 'otro', w.scope, w.db, w.proposals, other, '--nombre', GONE]));
  // What is left waiting when the note leaves.
  s.review({record_id: gone, expected_version: 1, set_aside: true});
  done(['nombres', 'crear', w.scope, w.db, w.proposals, '--nombre', GONE, '--clase', 'cosa']);
  done(['nombres', 'otro', w.scope, w.db, w.proposals, other, '--nombre', `${GONE} bis`]);
  done(['controles', 'guardar', w.scope, w.db, w.proposals, '--buscar', GONE]);
  s.revoke(gone);

  const said: Array<[string, string]> = [];
  // What was asked after the withdrawal, to see that nothing is left without being asked.
  const ran = new Set<string>(), called = new Set<string>();
  const read = (name: string, args: string[], input?: unknown) => {
    // `preguntas` takes its verb after the two files; the others, first.
    ran.add(`${args[0]} ${args[0] === 'preguntas' && args[1] === w.scope ? args[3] : args[1]}`);
    const got = s.run(args, input);
    assert.notEqual(got.status, 2, `${name}: ${got.stderr}`);
    said.push([name, got.stdout + got.stderr]);
  };
  const [held] = done(['controles', 'lista', w.scope, w.db]).questions.filter((one: Json) => one.question === null);
  assert.ok(held, 'the question that says it is still there, without its words');
  read('nombres crear', ['nombres', 'crear', w.scope, w.db, w.proposals, '--nombre', GONE, '--clase', 'cosa']);
  read('nombres otro', ['nombres', 'otro', w.scope, w.db, w.proposals, other, '--nombre', `${GONE} ter`]);
  read('nombres unir', ['nombres', 'unir', w.scope, w.db, w.proposals, other, named]);
  for (const id of [gone, kept]) read('review propose', ['review', 'propose', w.scope, w.db, w.proposals], {record_id: id, expected_version: 1, review_on: '2041-01-01'});
  read('controles guardar', ['controles', 'guardar', w.scope, w.db, w.proposals, '--buscar', GONE]);
  read('controles actualizar', ['controles', 'actualizar', w.scope, w.db, w.proposals, held.id]);
  read('controles borrar', ['controles', 'borrar', w.scope, w.db, w.proposals, held.id]);
  for (const one of done(['preguntas', w.scope, w.db, '--json']).questions.map((q: Json) => q.id).concat('none').slice(0, 1)) {
    read('preguntas proponer', ['preguntas', w.scope, w.db, 'proponer', one, w.proposals], {text: 'La fresadora se engrasa en mayo.'});
  }
  read('find', ['find', w.scope, w.db], {query: 'torno banco', limit: 10});
  read('search', ['search', w.scope, w.db], {query: 'torno', limit: 10});
  read('start', ['read', w.scope, w.db], {schema_version: 1, steps: [{op: 'start', max_bytes: 20000}]});
  read('context', ['context', w.scope, w.db, '--json'], {intent: 'torno banco'});
  read('nombres que id', ['nombres', 'que', w.scope, w.db, named]);
  read('nombres que', ['nombres', 'que', w.scope, w.db, 'el banco']);
  read('nombres sugerir', ['nombres', 'sugerir', w.scope, w.db, w.proposals]);
  read('review list', ['review', 'list', w.scope, w.db]);
  read('review list --all', ['review', 'list', w.scope, w.db, '--all']);
  read('review suggest', ['review', 'suggest', w.scope, w.db, w.proposals]);
  for (const verb of ['pasar', 'lista']) read(`controles ${verb}`, ['controles', verb, w.scope, w.db]);
  read('controles pasar --json', ['controles', 'pasar', w.scope, w.db, '--json']);
  read('controles pendientes', ['controles', 'pendientes', w.scope, w.db, w.proposals]);
  read('preguntas', ['preguntas', w.scope, w.db]);
  read('preguntas --json', ['preguntas', w.scope, w.db, '--json']);
  read('check', ['check', w.scope, w.db]);
  read('proposals list', ['proposals', 'list', w.scope, w.db, w.proposals]);
  read('proposals list --json', ['proposals', 'list', w.scope, w.db, w.proposals, '--json']);
  for (const one of s.pending()) {
    read(`proposals show ${one.operation}`, ['proposals', 'show', w.scope, w.db, w.proposals, one.proposal_id]);
    read(`proposals show ${one.operation} --json`, ['proposals', 'show', w.scope, w.db, w.proposals, one.proposal_id, '--json']);
  }
  read('agenda due', ['agenda', 'due', w.scope, w.db]);
  read('ordenar buscar', ['ordenar', 'buscar', w.scope, w.db, w.proposals]);
  const copy = join(w.dir, 'copy');
  read('export-set', ['export-set', w.scope, w.db], {directory: copy});
  said.push(['the copy', readdirSync(copy).map(file => readFileSync(join(copy, file), 'utf8')).join('\n')]);

  const m = await connect(t, s);
  const from = {provenance: {source_ref: 'fixture:mcp', observed_at: '2026-01-01T00:00:00Z'}};
  for (const [name, args] of [
    ['cortex_about', {name: named}], ['cortex_about', {name: 'el banco'}], ['cortex_questions', {}], ['cortex_control_check', {}],
    ['cortex_control_propose', {replaces: held.id}], ['cortex_control_propose', {replaces: held.id, remove: true}],
    ['cortex_find', {query: 'torno banco'}], ['cortex_search', {query: 'torno'}], ['cortex_context', {intent: 'torno banco'}],
    ['cortex_get', {record_id: gone}], ['cortex_get', {record_id: kept}], ['cortex_history', {record_id: gone}],
    ['cortex_status', {}],
    ['cortex_propose_review', {record_id: gone, expected_version: 1, no_date: true, idempotency_key: 'm1',
      provenance: {source_ref: 'fixture:mcp', observed_at: '2026-01-01T00:00:00Z'}}],
    ['cortex_propose_observe', {text: 'La sierra se afila en junio.', expected_version: 0, idempotency_key: 'm2', ...from}],
    ['cortex_propose_correct', {record_id: kept, expected_version: 1, text: 'El banco de trabajo se limpia los jueves.', reason: 'synthetic', idempotency_key: 'm3', ...from}],
    ['cortex_propose_revoke', {record_id: kept, expected_version: 1, reason: 'synthetic', idempotency_key: 'm4', ...from}],
    ['cortex_propose_name', {action: 'alias', entity_id: other, name: GONE, idempotency_key: 'm5'}],
    ['cortex_propose_name', {action: 'merge', entity_id: other, retired_id: named, idempotency_key: 'm6'}],
    ['cortex_explain', {claim_id: 'none'}], ['cortex_tidy_search', {}], ['cortex_tidy_batch', {}],
    ['cortex_tidy_ask', {kind: 'repeated', batch_hash: '0'.repeat(64)}], ['cortex_tidy_undo', {id: 'none'}],
    ...s.pending().map(one => ['cortex_proposal_status', {proposal_id: one.proposal_id}]),
  ] as Array<[string, Json]>) {
    called.add(name);
    said.push([`MCP ${name} ${Object.keys(args).join()}`, await m.call(name, args)]);
  }

  // The answers to all that waits, and what is read after them.
  for (const one of s.pending()) {
    const id = one.proposal_id as string;
    read(`proposals accept ${one.operation}`, ['proposals', 'accept', w.scope, w.db, w.proposals, id, '--hash', one.payload_hash]);
    read(`proposals reject ${one.operation}`, ['proposals', 'reject', w.scope, w.db, w.proposals, id]);
  }
  const drafts = done(['controles', 'pendientes', w.scope, w.db, w.proposals]).drafts as Json[];
  assert.ok(drafts.length > 1, 'drafts to say yes and no to');
  for (const [i, draft] of drafts.entries()) {
    const verb = i === 0 ? 'aceptar' : 'rechazar';
    read(`controles ${verb}`, ['controles', verb, w.scope, w.db, w.proposals, draft.draft_id]);
  }
  for (const verb of ['no-es', 'si-es']) read(`nombres ${verb}`, ['nombres', verb, w.scope, w.db, other, kept]);
  read('nombres olvidar', ['nombres', 'olvidar', w.scope, w.db, other, '--nombre', GONE]);
  read('preguntas borrar', ['preguntas', w.scope, w.db, 'borrar', '--todas']);
  for (const verb of ['apagar', 'encender']) read(`preguntas ${verb}`, ['preguntas', verb]);
  read('proposals history', ['proposals', 'history', w.scope, w.db, w.proposals]);
  read('proposals history --with-text', ['proposals', 'history', w.scope, w.db, w.proposals, gone, '--with-text']);
  read('proposals list --all', ['proposals', 'list', w.scope, w.db, w.proposals, '--all']);
  read('proposals list --all --json', ['proposals', 'list', w.scope, w.db, w.proposals, '--all', '--json']);
  read('controles lista after', ['controles', 'lista', w.scope, w.db]);
  read('nombres que after', ['nombres', 'que', w.scope, w.db, 'el banco']);
  read('find after', ['find', w.scope, w.db], {query: 'torno banco', limit: 10});

  assert.deepEqual(said.filter(([, text]) => TRACE.test(text)).map(([name]) => name), []);
  assert.deepEqual(m.tools.filter(name => !called.has(name)), [], 'tools of the server that were not called');
  for (const [family, verbs] of Object.entries(FAMILIES)) assert.ok(verbs.length > 2, family);
  assert.deepEqual(Object.entries(FAMILIES).flatMap(([family, verbs]) => verbs.map(verb => `${family} ${verb}`)).filter(one => !ran.has(one)), [],
    'verbs that were not run');
});

// The database as a program before these four left it: number 10, none of their tables, and the tray of proposals that
// only knows the three changes of a note.
function asBefore(database: string, tray: string) {
  const db = new DatabaseSync(database);
  db.exec('DROP TABLE entity_exclusions; DROP TABLE entity_names; DROP TABLE entities; DROP TABLE note_reviews; DROP TABLE control_questions; PRAGMA user_version = 10');
  db.close();
  const queue = new DatabaseSync(tray);
  const sql = (type: string) => queue.prepare('SELECT sql FROM sqlite_schema WHERE tbl_name=\'proposals\' AND type=? AND sql IS NOT NULL').all(type)
    .map(row => String(row.sql));
  const [table] = sql('table'), others = [...sql('index'), ...sql('trigger')];
  assert.match(table!, /'observe','revoke','correct','entity','review'/);
  queue.exec(`ALTER TABLE proposals RENAME TO proposals_after; ${table!.replace(",'entity','review'", '')};
    INSERT INTO proposals SELECT * FROM proposals_after; DROP TABLE proposals_after; ${others.join(';')}; PRAGMA user_version = 2`);
  queue.close();
}

const dump = (database: string, tables: string[]) => {
  const db = new DatabaseSync(database, {readOnly: true});
  try {
    return Object.fromEntries(tables.map(table => [table, db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all().map(row => ({...row}))]));
  } finally { db.close(); }
};
const rows = (database: string, sql: string) => {
  const db = new DatabaseSync(database, {readOnly: true});
  try { return db.prepare(sql).all().map(row => ({...row})); } finally { db.close(); }
};

test('a database made before the four comes up to date, loses nothing, and takes the four at once', {timeout: HANG_MS}, t => {
  const s = world(t);
  const {w, done, note} = s;
  const first = note('El taller abre a las ocho.', {kind: 'horario', project: 'taller'});
  const gone = note(GONE);
  s.revoke(gone);
  const queue = (key: string, text: string) => {
    const store = w.open();
    store.close();
    return done(['review', 'propose', w.scope, w.db, w.proposals], {...proposal(key, text), idempotency_key: randomUUID()});
  };
  const waiting = queue('w', 'La caldera se revisa en octubre.');
  // A copy of a database with nothing of the four is the one that was made before them: it names none of their sections.
  const old = join(w.dir, 'old-copy');
  const {watermark} = done(['export-set', w.scope, w.db], {directory: old});
  assert.deepEqual(['entities', 'entity_names', 'entity_exclusions', 'reviews', 'control_questions']
    .filter(name => name in JSON.parse(readFileSync(join(old, 'manifest.json'), 'utf8')).sections), []);
  // A restore into a new path needs the withdrawal ledger of the source beside it.
  copyFileSync(`${w.db}.withdrawn`, join(w.dir, 'old.sqlite.withdrawn'));
  const oldBack = cli(w, ['restore-set', w.scope, join(w.dir, 'old.sqlite')], {directory: old}, {CORTEX_WITHDRAWAL_WATERMARK: watermark});
  assert.equal(oldBack.status, 0, oldBack.stderr);
  asBefore(w.db, w.proposals);
  const tables = ['records', 'receipts', 'departures'];
  const before = dump(w.db, tables);

  // The yes to what was waiting brings both files up to date.
  const saved = s.yes(waiting).applied.record_id as string;
  assert.deepEqual(rows(w.db, 'PRAGMA user_version'), [{user_version: SCHEMA_VERSION}]);
  const after = dump(w.db, tables);
  assert.deepEqual(after.records.slice(0, before.records.length), before.records);
  assert.deepEqual(after.departures, before.departures);
  assert.equal(after.records.length, before.records.length + 1);

  // One of each of the four.
  s.yes(s.review({record_id: first, expected_version: 1, review_on: '2041-06-30'}));
  const named = s.thing('el taller');
  s.control('taller');
  ok(w, 'find', {query: 'precio del parche', limit: 5});
  assert.equal(done(['preguntas', w.scope, w.db, '--json']).questions.length, 1);
  assert.deepEqual(done(['check', w.scope, w.db]).problems, []);

  // The copy in parts carries the three that are in the database; the questions without an answer are of this machine.
  const copy = join(w.dir, 'copy');
  const made = done(['export-set', w.scope, w.db], {directory: copy});
  const {sections} = JSON.parse(readFileSync(join(copy, 'manifest.json'), 'utf8'));
  assert.deepEqual([sections.entities, sections.entity_names, sections.reviews, sections.control_questions], [1, 1, 1, 1]);
  const restored = join(w.dir, 'restored.sqlite');
  copyFileSync(`${w.db}.withdrawn`, `${restored}.withdrawn`);
  const back = cli(w, ['restore-set', w.scope, restored], {directory: copy}, {CORTEX_WITHDRAWAL_WATERMARK: made.watermark});
  assert.equal(back.status, 0, back.stderr);
  const four = ['entities', 'entity_names', 'note_reviews', 'control_questions'];
  assert.deepEqual(dump(restored, four), dump(w.db, four));
  assert.equal(done(['nombres', 'que', w.scope, restored, named]).notes.length, 1);
  assert.equal(done(['review', 'list', w.scope, restored, '--all']).total, 1);
  assert.equal(done(['controles', 'pasar', w.scope, restored, '--json']).changed, 0);
  assert.ok(saved);
});
