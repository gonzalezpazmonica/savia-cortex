// SC-032, SC-033, SC-034 and SC-035 together: what each one stores does not let a withdrawn text back through the
// others, and a database made before them comes up to date and loses nothing. Invented data only.
import { HANG_MS } from './support/hang.ts';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { copyFileSync, mkdirSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test, type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { SCHEMA_VERSION } from '../src/schema.ts';
import { COLUMNS, PAYLOADS, wordsIn } from '../src/words.ts';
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
  preguntas: verbsIn('questions_cli.ts', /function preguntasCommand([^]*?)loadIdentity/, /(?:verb|argv\[0\]) === '([a-z][a-z-]*)'/g),
};
const NODE = ['--disable-warning=ExperimentalWarning', '--experimental-strip-types'];
// The whole text of the note that is withdrawn. It is short so that it fits in every field of words: a class is of 32 bytes.
const GONE = 'Torno de Zumaque: 30/06/2041';
const TRACE = /zumaque/i;

function world(t: TestContext) {
  const w = workspace(t);
  const env = {...process.env, CORTEX_STATE_DIR: w.state};
  // Every command of `cortex` that has been run, to see that none is left out.
  const ran: string[] = [];
  const run = (args: string[], input?: unknown, more: Record<string, string> = {}) => {
    ran.push(args[0]!);
    return cli(w, args, input ?? {}, {CORTEX_PROPOSALS_DB: '', ...more});
  };
  const done = (args: string[], input?: unknown, more?: Record<string, string>): Json => {
    const got = run(args, input, more);
    assert.equal(got.status, 0, `${args.slice(0, 2).join(' ')}: ${got.stderr}`);
    return JSON.parse(got.stdout);
  };
  let keys = 0;
  const note = (text: string, extra: Json = {}) => ok(w, 'observe', {...observation(`k${++keys}`, text), ...extra}).record_id as string;
  const revoke = (id: string) => ok(w, 'revoke', revocation(`r${++keys}`, id));
  const yes = (made: Json): Json => done(['proposals', 'accept', w.scope, w.db, w.proposals, made.proposal_id, '--hash', made.payload_hash, '--json']);
  const thing = (name: string, kind = 'cosa') =>
    yes(done(['nombres', 'crear', w.scope, w.db, w.proposals, '--nombre', name, '--clase', kind])).applied.record_id as string;
  const review = (input: Json) => done(['review', 'propose', w.scope, w.db, w.proposals], input);
  const control = (question: string) => {
    const draft = done(['controles', 'guardar', w.scope, w.db, w.proposals, '--buscar', question]);
    done(['controles', 'aceptar', w.scope, w.db, w.proposals, draft.draft_id]);
  };
  const pending = () => done(['proposals', 'list', w.scope, w.db, w.proposals, '--json']).proposals as Json[];
  return {w, env, run, done, note, revoke, yes, thing, review, control, pending, ran};
}

async function connect(t: TestContext, w: ReturnType<typeof world>) {
  const client = new Client({name: 'cortex-union-test', version: '1'});
  const flags = ['--proposals', w.w.proposals, '--controls', '--questions', '--tidy', '--criteria', '--names'];
  await client.connect(new StdioClientTransport({command: process.execPath, cwd: root, stderr: 'ignore', env: w.env as Record<string, string>,
    args: [...NODE, 'src/mcp.ts', w.w.scope, w.w.db, ...flags]}));
  t.after(() => client.close());
  const tools = (await client.listTools()).tools.map(tool => tool.name);
  const call = async (name: string, args: Json = {}) => {
    assert.ok(tools.includes(name), name);
    return JSON.stringify(await client.callTool({name, arguments: args}));
  };
  return {tools, call, flags};
}

// What is asked for after the withdrawal, in one list: the test walks it, and what a new tool or order gives is looked at by
// adding it here. In the order in which it is asked: the answers to what waits, last.
type Scene = {w: ReturnType<typeof world>['w']; gone: string; kept: string; named: string; other: string; held: string; copy: string;
  questionIds: () => string[]; pending: () => Json[]; waiting: () => Json[]; drafts: () => Json[]};
type Orders = Record<string, (x: Scene) => Array<[args: string[], input?: unknown]>>;
const two = ({w}: Scene) => [w.scope, w.db];
const three = ({w}: Scene) => [w.scope, w.db, w.proposals];
const TERMINAL: Orders = {
  'nombres crear': x => [[['nombres', 'crear', ...three(x), '--nombre', GONE, '--clase', 'cosa']]],
  'nombres otro': x => [[['nombres', 'otro', ...three(x), x.other, '--nombre', `${GONE} ter`]]],
  'nombres unir': x => [[['nombres', 'unir', ...three(x), x.other, x.named]]],
  'review propose': x => [x.gone, x.kept].map(id => [['review', 'propose', ...three(x)], {record_id: id, expected_version: 1, review_on: '2041-01-01'}]),
  'controles guardar': x => [[['controles', 'guardar', ...three(x), '--buscar', GONE]]],
  'controles actualizar': x => [[['controles', 'actualizar', ...three(x), x.held]]],
  'controles borrar': x => [[['controles', 'borrar', ...three(x), x.held]]],
  'preguntas proponer': x => x.questionIds().concat('none').slice(0, 1)
    .map(id => [['preguntas', ...two(x), 'proponer', id, x.w.proposals], {text: 'La fresadora se engrasa en mayo.'}]),
  find: x => [[['find', ...two(x)], {query: 'torno banco', limit: 10}]],
  search: x => [[['search', ...two(x)], {query: 'torno', limit: 10}]],
  read: x => [[['read', ...two(x)], {schema_version: 1, steps: [{op: 'start', max_bytes: 20000}]}]],
  context: x => [[['context', ...two(x), '--json'], {intent: 'torno banco'}]],
  'nombres que': x => [[['nombres', 'que', ...two(x), x.named]], [['nombres', 'que', ...two(x), 'el banco']]],
  'nombres sugerir': x => [[['nombres', 'sugerir', ...three(x)]]],
  'review list': x => [[['review', 'list', ...two(x)]], [['review', 'list', ...two(x), '--all']]],
  'review suggest': x => [[['review', 'suggest', ...three(x)]]],
  'controles pasar': x => [[['controles', 'pasar', ...two(x)]], [['controles', 'pasar', ...two(x), '--json']]],
  'controles lista': x => [[['controles', 'lista', ...two(x)]]],
  'controles pendientes': x => [[['controles', 'pendientes', ...three(x)]]],
  preguntas: x => [[['preguntas', ...two(x)]], [['preguntas', ...two(x), '--json']]],
  check: x => [[['check', ...two(x)]]],
  'proposals list': x => [[['proposals', 'list', ...three(x)]], [['proposals', 'list', ...three(x), '--json']]],
  'proposals show': x => x.pending().flatMap(one => [[['proposals', 'show', ...three(x), one.proposal_id]],
    [['proposals', 'show', ...three(x), one.proposal_id, '--json']]]),
  'agenda due': x => [[['agenda', 'due', ...two(x)]]],
  'ordenar buscar': x => [[['ordenar', 'buscar', ...three(x)]]],
  'export-set': x => [[['export-set', ...two(x)], {directory: x.copy}]],
  'check-set': x => [[['check-set', x.w.scope], {directory: x.copy}]],
  status: x => [[['status', ...two(x)]]],
  usable: x => [x.gone, x.kept].map(id => [['usable', ...two(x)], {record_id: id, expected_version: 1}]),
};
// What says yes or no to all that waits, and what is read after it.
const ANSWERS: Orders = {
  'proposals accept': x => x.waiting().map(one => [['proposals', 'accept', ...three(x), one.proposal_id, '--hash', one.payload_hash]]),
  'proposals reject': x => x.waiting().map(one => [['proposals', 'reject', ...three(x), one.proposal_id]]),
  'controles aceptar': x => x.drafts().slice(0, 1).map(draft => [['controles', 'aceptar', ...three(x), draft.draft_id]]),
  'controles rechazar': x => x.drafts().slice(1).map(draft => [['controles', 'rechazar', ...three(x), draft.draft_id]]),
  'nombres no-es': x => [[['nombres', 'no-es', ...two(x), x.other, x.kept]]],
  'nombres si-es': x => [[['nombres', 'si-es', ...two(x), x.other, x.kept]]],
  'nombres olvidar': x => [[['nombres', 'olvidar', ...two(x), x.other, '--nombre', GONE]]],
  'preguntas borrar': x => [[['preguntas', ...two(x), 'borrar', '--todas']]],
  'preguntas apagar': () => [[['preguntas', 'apagar']]],
  'preguntas encender': () => [[['preguntas', 'encender']]],
  'proposals history': x => [[['proposals', 'history', ...three(x)]], [['proposals', 'history', ...three(x), x.gone, '--with-text']]],
  'proposals list': x => [[['proposals', 'list', ...three(x), '--all']], [['proposals', 'list', ...three(x), '--all', '--json']]],
  'controles lista': x => [[['controles', 'lista', ...two(x)]]],
  'nombres que': x => [[['nombres', 'que', ...two(x), 'el banco']]],
  find: x => [[['find', ...two(x)], {query: 'torno banco', limit: 10}]],
};
const from = {provenance: {source_ref: 'fixture:mcp', observed_at: '2026-01-01T00:00:00Z'}};
const MCP: Record<string, (x: Scene) => Json[]> = {
  cortex_about: x => [{name: x.named}, {name: 'el banco'}],
  cortex_questions: () => [{}],
  cortex_control_check: () => [{}],
  cortex_control_propose: x => [{replaces: x.held}, {replaces: x.held, remove: true}],
  cortex_find: () => [{query: 'torno banco'}],
  cortex_search: () => [{query: 'torno'}],
  cortex_context: () => [{intent: 'torno banco'}],
  cortex_get: x => [{record_id: x.gone}, {record_id: x.kept}],
  cortex_history: x => [{record_id: x.gone}],
  cortex_status: () => [{}],
  cortex_propose_review: x => [{record_id: x.gone, expected_version: 1, no_date: true, idempotency_key: 'm1', ...from}],
  cortex_propose_observe: () => [{text: 'La sierra se afila en junio.', expected_version: 0, idempotency_key: 'm2', ...from}],
  cortex_propose_correct: x => [{record_id: x.kept, expected_version: 1, text: 'El banco de trabajo se limpia los jueves.', reason: 'synthetic', idempotency_key: 'm3', ...from}],
  cortex_propose_revoke: x => [{record_id: x.kept, expected_version: 1, reason: 'synthetic', idempotency_key: 'm4', ...from}],
  cortex_propose_name: x => [{action: 'alias', entity_id: x.other, name: GONE, idempotency_key: 'm5'},
    {action: 'merge', entity_id: x.other, retired_id: x.named, idempotency_key: 'm6'}],
  cortex_explain: () => [{claim_id: 'none'}],
  cortex_tidy_search: () => [{}],
  cortex_tidy_batch: () => [{}],
  cortex_tidy_ask: () => [{kind: 'repeated', batch_hash: '0'.repeat(64)}],
  cortex_tidy_undo: () => [{id: 'none'}],
  cortex_criteria: () => [{}],
  cortex_criterion_propose: () => [{}],
  cortex_criterion_ask: () => [{draft_id: 'none'}],
  cortex_usable: x => [{record_id: x.gone, expected_version: 1}, {record_id: x.kept, expected_version: 1}],
  cortex_propose_link: x => [{record_id: x.kept, expected_version: 1, condition_id: x.gone, condition_version: 1, idempotency_key: 'm7', ...from}],
  cortex_proposal_status: x => x.pending().map(one => ({proposal_id: one.proposal_id})),
};
// Tools of the server and orders of the four that the lists above leave out, each with its reason. None today.
const MCP_EXCLUDED: Record<string, string> = {};
const ORDERS_EXCLUDED: Record<string, string> = {};

// Every command of `cortex`, read from its source.
const source = (path: string) => readFileSync(join(root, path), 'utf8');
const commands = () => {
  const cliSource = source('src/cli.ts');
  return [...new Set([...cliSource.matchAll(/(?:args|given)\[0\] === '([a-z-]+)'/g)].map(found => found[1]!)
    .concat([...[.../const operations = \[([^\]]*)\]/.exec(cliSource)![1]!.matchAll(/'([a-z-]+)'/g)].map(found => found[1]!)], 'read'))];
};

// What a command of `cortex` is that the lists above do not have, and why.
const NOT_RUN: Record<string, string> = {
  where: 'says two paths', observe: 'writes a note; run to set the scene', revoke: 'writes; run to set the scene', batch: 'writes notes',
  claims: 'claims and their notes', depends: 'conditions of notes', episodes: 'their own file', lessons: 'from episodes',
  phone: 'a page of invented proposals', sources: 'the registry of sources', import: 'writes notes from a folder',
  'set-aside': 'says identifiers', recover: 'says identifiers', salida: 'what may go to a model, of notes in use', modelo: 'the exam of a model',
  criterio: 'the criteria of the tray', uses: 'counts by identifier', research: 'inquiries', perceive: 'from a text of work to proposals',
};
// Run by the test itself, each into a database of its own, and what they write is looked at whole.
const BY_HAND: Record<string, string> = {export: 'its bundle', restore: 'from that bundle', 'restore-set': 'from the copies in parts'};
// The scripts that open a memory and that nothing here runs: they measure on invented data of their own.
const NOT_RUN_SCRIPTS = /^(measure_|probe_|sc0|memory_value|withdrawal_bank)/;
const NOT_RUN_FLAGS: Record<string, string> = {
  '--default': 'stands for the two paths', '--form': 'asks in the conversation about changes of notes only',
};
// The tables of a database and of a tray before the four: any other one has to be in the list of src/words.ts.
const BEFORE = new Set(('records receipts claims claim_refs statement_sources withdrawals withdrawal_sources supersessions superseded_texts ' +
  'departures union_sentences dependencies sources source_notes source_revisions source_reasons source_seals agenda agenda_outcomes ' +
  'agenda_deferrals research research_links research_reopenings criteria set_aside saved_order cortex_meta namespaces relevance_synced ' +
  'proposals binding perceived tidy_proposals tidy_passes criterion_drafts criterion_noes criterion_seen tidy_lessons tidy_asked ' +
  'tidy_asked_union tidy_clean proposal_outcomes withdrawal_overrides').split(' '));
const INDEX = /^(records_fts|relevance|rel_ns_|fts_ns_)/;

function tablesOf(database: string): Array<{table: string; columns: string[]; rows: Json[]}> {
  const db = new DatabaseSync(database, {readOnly: true});
  try {
    return db.prepare("SELECT name FROM sqlite_schema WHERE type='table' AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\'").all()
      .map(row => String(row.name)).filter(table => !INDEX.test(table)).map(table => ({table,
        columns: db.prepare('SELECT name FROM pragma_table_info(?)').all(table).map(column => String(column.name)),
        rows: db.prepare(`SELECT * FROM ${table}`).all().map(row => ({...row}))}));
  } finally { db.close(); }
}
const saidBy = (database: string) => JSON.stringify(tablesOf(database).map(({table, rows}) => [table, rows]));

// Every column is declared, and every field of words holds the text that is going to be withdrawn: without that, a way out
// that gives it would not be seen.
function seeded(w: ReturnType<typeof world>['w']) {
  const files = [w.db, w.proposals, join(w.state, 'questions.sqlite')].flatMap(tablesOf);
  const undeclared = files.filter(({table}) => !BEFORE.has(table)).flatMap(({table, columns}) =>
    columns.filter(column => column !== 'namespace' && !COLUMNS[table]?.[column]).map(column => `${table}.${column}`));
  assert.deepEqual(undeclared, [], 'columns that src/words.ts does not declare');
  const holds = (values: unknown[]) => values.some(value => TRACE.test(JSON.stringify(value) ?? ''));
  const empty = Object.entries(COLUMNS).flatMap(([table, fields]) => wordsIn(fields).map(({field}) => ({table, field})))
    .filter(({table, field}) => !holds(files.find(one => one.table === table)?.rows.map(row => row[field]) ?? []))
    .map(({table, field}) => `${table}.${field}`);
  assert.deepEqual(empty, [], 'fields of words that the scene does not fill');
  const rows = (table: string) => files.find(one => one.table === table)!.rows;
  const payloads: Record<string, Json[]> = {
    entity: rows('proposals').filter(row => row.operation === 'entity' && row.payload !== null).map(row => JSON.parse(row.payload)),
    review: rows('proposals').filter(row => row.operation === 'review' && row.payload !== null).map(row => JSON.parse(row.payload)),
    control: rows('control_drafts').map(row => JSON.parse(row.payload)),
  };
  for (const [kind, held] of Object.entries(payloads)) {
    assert.deepEqual(held.flatMap(payload => Object.keys(payload)).filter(field => !PAYLOADS[kind]![field]), [], `fields of ${kind}`);
    assert.deepEqual(wordsIn(PAYLOADS[kind]).filter(({field}) => !holds(held.map(payload => payload[field]))), [], `empty fields of ${kind}`);
  }
}

test('a withdrawn text comes out of none of what the four add, in the terminal or over MCP', {timeout: HANG_MS}, async t => {
  const s = world(t);
  const {w, done, note} = s;
  // Asked before the note exists, so that both are noted as questions without an answer: as words, and as a project.
  ok(w, 'find', {query: GONE, limit: 5});
  ok(w, 'find', {query: 'calendario de la caldera', limit: 5, project: GONE, kind: GONE});
  const gone = note(GONE);
  const kept = note('El banco de trabajo se limpia los viernes.');
  s.yes(s.review({record_id: gone, expected_version: 1, review_on: '2026-01-01'}));
  s.control(GONE);
  s.control('banco de trabajo');
  const named = s.thing(GONE);
  const other = s.thing('el banco', GONE);
  s.yes(done(['nombres', 'otro', w.scope, w.db, w.proposals, other, '--nombre', GONE]));
  // What is left waiting when the note leaves.
  s.review({record_id: gone, expected_version: 1, set_aside: true});
  done(['nombres', 'crear', w.scope, w.db, w.proposals, '--nombre', GONE, '--clase', 'cosa']);
  done(['nombres', 'otro', w.scope, w.db, w.proposals, other, '--nombre', `${GONE} bis`]);
  done(['nombres', 'crear', w.scope, w.db, w.proposals, '--nombre', 'la sierra', '--clase', GONE]);
  done(['controles', 'guardar', w.scope, w.db, w.proposals, '--buscar', GONE]);
  s.review({record_id: kept, expected_version: 1, review_on: '2041-02-02', provenance: {source_ref: GONE, observed_at: '2026-01-01T00:00:00Z'}});
  seeded(w);
  // A copy made while nothing was withdrawn yet has every one of those texts: putting it back writes none of them.
  const early = join(w.dir, 'early');
  done(['export-set', w.scope, w.db], {directory: early});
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
  const scripts = new Set<string>();
  const script = (name: string, args: string[]) => {
    scripts.add(name);
    const got = spawnSync(process.execPath, [...NODE, join(root, 'scripts', name), ...args],
      {encoding: 'utf8', timeout: HANG_MS, killSignal: 'SIGKILL', env: s.env});
    assert.notEqual(got.status, 2, `${name}: ${got.stderr}`);
    said.push([`${name} ${args[0]}`, got.stdout + got.stderr]);
    return got;
  };
  const [held] = done(['controles', 'lista', w.scope, w.db]).questions.filter((one: Json) => one.question === null);
  assert.ok(held, 'the question that says it is still there, without its words');
  const once = <T>(make: () => T) => { let made: T | undefined; return () => made ??= make(); };
  const copy = join(w.dir, 'copy');
  const scene: Scene = {w, gone, kept, named, other, held: held.id, copy, pending: s.pending,
    questionIds: () => done(['preguntas', w.scope, w.db, '--json']).questions.map((q: Json) => q.id),
    waiting: once(s.pending),
    drafts: once(() => done(['controles', 'pendientes', w.scope, w.db, w.proposals]).drafts as Json[])};
  const walk = (orders: Orders) => {
    for (const [order, asked] of Object.entries(orders)) {
      for (const [i, [args, input]] of asked(scene).entries()) {
        const [family, verb] = order.split(' ');
        // The name in the list is the order that is run.
        assert.ok(args[0] === family && (verb === undefined || args.includes(verb)), order);
        read(`${order} #${i} ${args.filter(arg => arg.startsWith('--')).join(' ')}`, args, input);
      }
    }
  };
  walk(TERMINAL);
  const files = (folder: string) => readdirSync(folder).map(file => readFileSync(join(folder, file), 'utf8')).join('\n');
  said.push(['the copy', files(copy)]);
  // Back into a database of its own, with the ledger of this one beside it: what is written is looked at whole.
  const {watermark} = done(['export-set', w.scope, w.db], {directory: join(w.dir, 'marked')});
  const bundle = done(['export', w.scope, w.db]);
  said.push(['export', JSON.stringify(bundle)]);
  for (const [name, operation, input, mark] of [['restore-set', 'restore-set', {directory: copy}, watermark],
    ['restore-set of the copy made before', 'restore-set', {directory: early}, watermark],
    ['restore', 'restore', bundle, bundle.watermark]] as Array<[string, string, Json, string]>) {
    const back = join(w.dir, `${name.replaceAll(' ', '-')}.sqlite`);
    copyFileSync(`${w.db}.withdrawn`, `${back}.withdrawn`);
    const got = s.run([operation, w.scope, back], input, {CORTEX_WITHDRAWAL_WATERMARK: mark});
    assert.equal(got.status, 0, `${name}: ${got.stderr}`);
    said.push([name, got.stdout + got.stderr], [`what ${name} wrote`, saidBy(back)]);
  }
  const daily = join(w.dir, 'daily');
  mkdirSync(daily);
  script('copia_diaria.ts', ['copiar', w.scope, w.db, '--destino', daily]);
  for (const name of readdirSync(daily, {recursive: true}).map(String)) {
    if (statSync(join(daily, name)).isFile() && !name.endsWith('.jsonl')) said.push([`the daily copy ${name}`, readFileSync(join(daily, name), 'utf8')]);
  }
  joined(s, said, script);

  const m = await connect(t, s);
  for (const [name, asked] of Object.entries(MCP)) {
    for (const args of asked(scene)) {
      called.add(name);
      // A refusal of the arguments is an answer too, and is looked at.
      said.push([`MCP ${name} ${Object.keys(args).join()}`, await m.call(name, args).catch(error => String(error))]);
    }
  }
  // The search to tidy answers by searching, not with a refusal.
  assert.match(said.find(([name]) => name.startsWith('MCP cortex_tidy_search'))![1], /"state":"SEARCHED"/);

  // The answers to all that waits, and what is read after them.
  assert.ok(scene.waiting().length > 0, 'proposals to say yes and no to');
  walk(ANSWERS);
  assert.ok(scene.drafts().length > 1, 'drafts to say yes and no to');

  assert.deepEqual(said.filter(([, text]) => TRACE.test(text)).map(([name]) => name), []);
  assert.deepEqual(m.tools.filter(name => !called.has(name)), [], 'tools of the server that were not called');
  for (const [family, verbs] of Object.entries(FAMILIES)) assert.ok(verbs.length > 2, family);
  assert.deepEqual(Object.entries(FAMILIES).flatMap(([family, verbs]) => verbs.map(verb => `${family} ${verb}`)).filter(one => !ran.has(one)), [],
    'verbs that were not run');
  // And every command of `cortex`, every script that opens a memory and every flag of the server, read from their sources.
  assert.deepEqual(commands().filter(command => !s.ran.includes(command) && !NOT_RUN[command]), [], 'commands that were not run');
  assert.deepEqual(readdirSync(join(root, 'scripts')).filter(name => name.endsWith('.ts') && !NOT_RUN_SCRIPTS.test(name) &&
    /src\/(store|bundle|bundle_set)\.ts|'export-set'/.test(source(`scripts/${name}`)) && !scripts.has(name)), [], 'scripts that were not run');
  assert.deepEqual([...new Set([...source('src/mcp.ts').matchAll(/'(--[a-z]+)'/g)].map(found => found[1]!))]
    .filter(flag => !m.flags.includes(flag) && !NOT_RUN_FLAGS[flag]), [], 'flags of the server that were not given');
});

// A tool of the server or an order of the four that nobody has put in the lists, nor left out with its reason, is named here.
test('every tool of the server and every order of the four is asked for or left out with its reason', {timeout: HANG_MS}, async t => {
  const s = world(t);
  s.note('El taller abre a las ocho.');
  const m = await connect(t, s);
  const unclassified = (all: string[], asked: string[], excluded: Record<string, string>) =>
    all.filter(one => !asked.includes(one) && !excluded[one]?.trim());
  assert.deepEqual(unclassified(m.tools, Object.keys(MCP), MCP_EXCLUDED), [], 'tools of the server');
  for (const [family, verbs] of Object.entries(FAMILIES)) assert.ok(verbs.length > 2, family);
  const orders = [...Object.keys(TERMINAL), ...Object.keys(ANSWERS)];
  assert.deepEqual(unclassified(Object.entries(FAMILIES).flatMap(([family, verbs]) => verbs.map(verb => `${family} ${verb}`)),
    orders, ORDERS_EXCLUDED), [], 'orders of the four');
  assert.deepEqual(unclassified(commands(), orders.map(order => order.split(' ')[0]!), {...NOT_RUN, ...BY_HAND}), [], 'commands');
});

// SC-035: a join carries the control questions. One memory says in a question what it then withdraws; the other takes it in.
// And the memory of the scene, with things and dates, is one that a join refuses: its reason is looked at too.
function joined(s: ReturnType<typeof world>, said: Array<[string, string]>, script: (name: string, args: string[]) => {status: number | null; stdout: string; stderr: string}) {
  const {w, done} = s;
  const [from, to, queue] = [join(w.dir, 'from.sqlite'), join(w.dir, 'to.sqlite'), join(w.dir, 'from-proposals.sqlite')];
  const gone = ok(w, 'observe', observation('j1', GONE), from).record_id as string;
  ok(w, 'observe', observation('j2', 'El horno de pan se enciende a las seis.'), from);
  ok(w, 'observe', observation('j3', 'La puerta del patio se cierra a las diez.'), to);
  for (const question of [GONE, 'horno de pan']) {
    const draft = done(['controles', 'guardar', w.scope, from, queue, '--buscar', question]);
    done(['controles', 'aceptar', w.scope, from, queue, draft.draft_id]);
  }
  ok(w, 'revoke', revocation('j4', gone), from);
  const sides = (source: string) => ['--to', w.scope, to, w.state, '--from', w.scope, source, w.state];
  script('join_stores.ts', ['summary', ...sides(w.db)]);
  script('join_stores.ts', ['summary', ...sides(w.db), '--json', '--with-text']);
  script('join_stores.ts', ['summary', ...sides(from)]);
  const {fingerprint} = JSON.parse(script('join_stores.ts', ['summary', ...sides(from), '--json', '--with-text']).stdout);
  mkdirSync(join(w.dir, 'before-join'));
  const applied = script('join_stores.ts', ['apply', ...sides(from), '--confirm', fingerprint, '--backup', join(w.dir, 'before-join')]);
  assert.equal(applied.status, 0, applied.stdout + applied.stderr);
  said.push(['what the join wrote', saidBy(to)]);
}

// The database as a program before these four left it: number 10, none of their tables, and the tray of proposals that
// only knows the three changes of a note.
function asBefore(database: string, tray: string) {
  const db = new DatabaseSync(database);
  db.exec('DROP TRIGGER guard_validity_leaves; DROP TABLE note_validity; DROP TABLE entity_exclusions; DROP TABLE entity_names; DROP TABLE entities; DROP TABLE note_reviews; DROP TABLE control_questions; PRAGMA user_version = 10');
  db.close();
  const queue = new DatabaseSync(tray);
  const sql = (type: string) => queue.prepare('SELECT sql FROM sqlite_schema WHERE tbl_name=\'proposals\' AND type=? AND sql IS NOT NULL').all(type)
    .map(row => String(row.sql));
  const [table] = sql('table'), others = [...sql('index'), ...sql('trigger')];
  assert.match(table!, /'observe','revoke','correct','link','entity','review'/);
  queue.exec(`ALTER TABLE proposals RENAME TO proposals_after; ${table!.replace(",'link','entity','review'", '')};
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
  assert.deepEqual(['entities', 'entity_names', 'entity_exclusions', 'reviews', 'control_questions', 'validity']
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
