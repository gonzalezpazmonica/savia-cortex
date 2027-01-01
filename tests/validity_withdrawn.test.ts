// SC-036: a text that was withdrawn is neither written nor given as a word of a scope or as a use, whatever the way in or
// out. The ways are two lists of the code itself, the commands of src/cli.ts and the tools of src/mcp_schema.ts: one that
// is added without a line here turns this red. All data is invented.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test, type TestContext } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { TOOL_VERSIONS } from '../src/mcp_schema.ts';
import { Store } from '../src/store.ts';
import { applyBatch, showBatch } from '../src/tidy_apply.ts';
import { type Candidate, TidyStore } from '../src/tidy_store.ts';
import { HANG_MS } from './support/hang.ts';
import { type Json, NODE_FLAGS, proposalsFixture, root, scope } from './support/proposals.ts';

// It has the shape of a key and of a value.
const SECRET = 'clave7q';

function world(t: TestContext) {
  const f = proposalsFixture(t);
  let n = 0;
  const env = (more: Record<string, string> = {}) => ({...process.env, CORTEX_PROPOSALS_DB: f.proposals, ...more});
  const run = (args: string[], input?: Json, script = 'src/cli.ts', more: Record<string, string> = {}) => spawnSync(process.execPath,
    [...NODE_FLAGS, script, ...args], {cwd: root, encoding: 'utf8', input: input === undefined ? '' : JSON.stringify(input), env: env(more), timeout: HANG_MS});
  const ok = (args: string[], input?: Json) => {
    const done = run(args, input);
    assert.equal(done.status, 0, `${args[0]} ${done.stdout}${done.stderr}`);
    return JSON.parse(done.stdout) as Json;
  };
  const command = (name: string, input: Json, database = f.database) => ok([name, f.scopePath, database], input);
  const body = (text: string, extra: Json = {}) => ({idempotency_key: `k${++n}`, source_ref: `synthetic:${n}`, observed_at: '2026-12-20T10:00:00Z', text, ...extra});
  const note = (text: string, extra: Json = {}) => command('observe', body(text, extra)).record_id as string;
  const revoke = (record_id: string) => command('revoke', {record_id, expected_version: 1, reason: 'inventado', idempotency_key: `r${++n}`});
  const shownJson = (id: string) => JSON.parse(f.cli('show', [id, '--json']).stdout).proposal as Json;
  // The rows of the main database that hold the word.
  const holding = (database = f.database) => {
    const db = new DatabaseSync(database, {readOnly: true});
    try { return db.prepare("SELECT count(*) AS n FROM note_validity WHERE instr(coalesce(scope,'') || coalesce(allowed_use,''), ?)").get(SECRET)!.n as number; } finally { db.close(); }
  };
  return {...f, run, ok, command, body, note, revoke, shownJson, holding};
}
type World = ReturnType<typeof world>;

async function connect(t: TestContext, w: World, flags: string[] = []) {
  const client = new Client({name: 'cortex-withdrawn-test', version: '1.0.0'});
  await client.connect(new StdioClientTransport({command: process.execPath, cwd: root, stderr: 'ignore',
    args: [...NODE_FLAGS, 'src/mcp.ts', w.scopePath, w.database, '--proposals', w.proposals, ...flags], env: process.env as Record<string, string>}));
  t.after(() => client.close());
  const {tools} = await client.listTools();
  const call = async (name: string, args: Json) => {
    try { return await client.callTool({name, arguments: args}) as Json; } catch (error) {
      return {isError: true, error: String(error), data: (error as Json).data};
    }
  };
  return {names: new Set(tools.map(tool => tool.name)), call};
}

function tidied<T>(w: World, use: (tidy: TidyStore, main: Store) => T, database = w.database, queue = w.proposals): T {
  const tidy = new TidyStore(queue, {mainPath: database});
  try {
    const main = new Store(database);
    try { return use(tidy, main); } finally { main.close(); }
  } finally { tidy.close(); }
}

const clean = (said: string, where: string) => assert.ok(!said.includes(SECRET), `${where} gives a withdrawn word: ${said.slice(Math.max(0, said.indexOf(SECRET) - 200), said.indexOf(SECRET) + 100)}`);

const union = (one: string, other: string): Candidate => ({kind: 'union', reason: 'each_adds', notes: [one, other].map(record_id => ({record_id, version: 1})),
  sentences: [{record_id: one, sentence: 1}, {record_id: one, sentence: 2}, {record_id: other, sentence: 2}]});

test('a yes to a union does not keep a withdrawn word as a scope: that card is not applied and the others are', t => {
  const w = world(t);
  const note = (first: string, second: string, held: Json) => w.note(`${first} ${second}`, {project: 'faro', scope: held});
  const a = note('La nave inventada abre a las ocho.', 'Cierra a las tres.', {origin: SECRET});
  const b = note('La nave inventada abre a las ocho.', 'Los sábados no abre.', {origin: SECRET});
  const c = note('El muelle inventado cierra en enero.', 'Abre en febrero.', {origin: 'B'});
  const d = note('El muelle inventado cierra en enero.', 'Los lunes no abre.', {origin: 'B'});
  const secret = w.note(SECRET);
  const shown = tidied(w, (tidy, main) => {
    tidy.propose(main, scope, {model: 'inventado'}, [union(a, b), union(c, d)]);
    return showBatch(tidy, main, scope, 'union');
  });
  assert.equal(shown.cards.length, 2);
  w.revoke(secret);
  const before = w.holding();
  const reply = tidied(w, (tidy, main) => applyBatch(tidy, main, scope, {schema_version: 1, kind: 'union', batch_hash: shown.batch_hash,
    cards: shown.cards.map(card => ({proposal_id: card.proposal_id, card_hash: card.card_hash, answer: 'join'}))}));
  assert.deepEqual(reply.cards.map(card => card.code ?? card.outcome), ['NOT_JOINABLE', 'applied']);
  assert.deepEqual([reply.applied, reply.not_applied], [1, 1]);
  assert.equal(w.holding(), before);
});

// The one case where a card shows such a word: the person kept those notes by name. A new note has no such yes.
test('a union of notes that were kept by name does not write their withdrawn word into a new note', t => {
  const w = world(t);
  const note = (second: string) => w.note(`La nave inventada abre a las ocho. ${second}`, {project: 'faro', scope: {origin: SECRET}});
  const a = note('Cierra a las tres.'), b = note('Los sábados no abre.');
  const secret = w.note(SECRET);
  const directory = join(w.dir, 'copy');
  const watermark = w.command('export-set', {directory}).watermark as string;
  w.revoke(secret);
  const target = join(w.dir, 'back.sqlite');
  copyFileSync(`${w.database}.withdrawn`, `${target}.withdrawn`);
  const back = w.run(['restore-set', w.scopePath, target, '--keep', a, '--keep', b], {directory}, 'src/cli.ts', {CORTEX_WITHDRAWAL_WATERMARK: watermark});
  assert.equal(back.status, 0, back.stderr);
  const before = w.holding(target);
  const reply = tidied(w, (tidy, main) => {
    tidy.propose(main, scope, {model: 'inventado'}, [union(a, b)]);
    const shown = showBatch(tidy, main, scope, 'union');
    assert.deepEqual(shown.cards[0]!.notes.map(entry => entry.scope), [{origin: SECRET}, {origin: SECRET}]);
    return applyBatch(tidy, main, scope, {schema_version: 1, kind: 'union', batch_hash: shown.batch_hash,
      cards: shown.cards.map(card => ({proposal_id: card.proposal_id, card_hash: card.card_hash, answer: 'join'}))});
  }, target, join(w.dir, 'other-queue.sqlite'));
  assert.deepEqual(reply.cards.map(card => card.code ?? card.outcome), ['NOT_JOINABLE']);
  assert.equal(w.holding(target), before);
});

test('a note that replaces others does not inherit a withdrawn word: it says another scope or none', t => {
  const w = world(t);
  const a = w.note('el pozo inventado se limpia en abril', {scope: {origin: SECRET}});
  w.revoke(w.note(SECRET));
  const batch = (extra: Json) => w.run(['batch', w.scopePath, w.database], {schema_version: 1,
    observe: [w.body('el pozo inventado se limpia en mayo', {replaces: [{record_id: a, expected_version: 1}], ...extra})]});
  const refused = batch({});
  assert.equal(refused.status, 1, refused.stdout);
  assert.match(refused.stderr, /SCOPE_WITHDRAWN/);
  clean(refused.stderr, 'batch');
  assert.equal(w.holding(), 1);
});

// Everything in a folder, as text.
const filesOf = (path: string): string => statSync(path).isDirectory() ? readdirSync(path).map(name => filesOf(join(path, name))).join('\n') : readFileSync(path, 'utf8');

test('no way in writes a withdrawn word of a scope or a use, and no way out gives it', {timeout: HANG_MS}, async t => {
  const w = world(t);
  const word = {origin: SECRET};
  const a = w.note('La ruta inventada uno', {scope: word, use: 'person', project: 'faro'});
  const twin = w.note('la ruta inventada uno', {scope: word, use: 'person', project: 'faro'});
  const keyed = w.note('La regla inventada de la clave', {scope: {[SECRET]: 'x'}});
  const mcp = await connect(t, w);
  const data = (reply: Json) => reply.structuredContent.data as Json;
  const waiting = data(await mcp.call('cortex_propose_observe', {text: 'regla propuesta antes', scope: word})).proposal_id as string;
  const correction = data(await mcp.call('cortex_propose_correct', {record_id: a, expected_version: 1, text: 'La ruta inventada uno, otra vez', reason: 'inventado'})).proposal_id as string;
  tidied(w, (tidy, main) => tidy.propose(main, scope, 'rule', [{kind: 'similar', reason: 'spacing_or_accents', notes: [a, twin].map(record_id => ({record_id, version: 1}))}]));
  // A copy made while the word was nobody's withdrawn text.
  const old = join(w.dir, 'old-copy');
  const oldMark = w.command('export-set', {directory: old}).watermark as string;
  w.revoke(w.note(SECRET));
  const saved = w.holding();
  const unsaid = () => assert.equal(w.holding(), saved, 'the main database has one more row with the word');

  // ── The ways in ──
  for (const extra of [{scope: word}, {scope: {[SECRET]: 'x'}}, {use: SECRET}]) {
    for (const done of [w.run(['observe', w.scopePath, w.database], w.body('otra nota', extra)),
      w.run(['batch', w.scopePath, w.database], {schema_version: 1, observe: [w.body('otra nota más', extra)]})]) {
      assert.equal(done.status, 1, JSON.stringify(extra));
      clean(done.stdout + done.stderr, 'a refused write');
    }
    clean(JSON.stringify(await mcp.call('cortex_usable', {record_id: a, expected_version: 1, ...extra})), 'cortex_usable');
  }
  unsaid();
  for (const id of [waiting, correction]) {
    const shown = w.shownJson(id);
    const text = w.cli('show', [id]).stdout;
    clean(JSON.stringify(shown), 'proposals show --json');
    clean(text, 'proposals show');
    assert.equal(shown.effect.code, 'scope_withdrawn');
    assert.match(shown.effects.if_accepted, /^No se cambiará nada/);
    const done = w.cli('accept', [id, '--hash', shown.payload_hash]);
    assert.equal(done.status, 1, done.stdout);
    clean(done.stdout + done.stderr, 'proposals accept');
  }
  clean(w.cli('list').stdout + w.cli('list', ['--json']).stdout, 'proposals list');
  unsaid();

  // ── The commands ──
  const read = w.command('read', {schema_version: 1, steps: [{op: 'get', record_ids: [a, keyed]}]}).steps[0].records as Json[];
  assert.deepEqual(read[0]!.scope, {origin: '(hidden)'});
  assert.equal(read[0]!.use, 'person');
  clean(JSON.stringify(read), 'read');
  for (const scoped of [word, {origin: 'x'}, undefined]) {
    const reply = w.command('usable', {record_id: a, expected_version: 1, project: 'faro', ...(scoped && {scope: scoped})});
    assert.equal(reply.reason, 'scope_mismatch', JSON.stringify(scoped));
  }
  const copy = join(w.dir, 'new-copy');
  const mark = w.command('export-set', {directory: copy}).watermark as string;
  clean(filesOf(copy), 'export-set');
  assert.equal(w.ok(['check-set', w.scopePath], {directory: copy}).sections.validity, 3);
  const restore = (directory: string, watermark: string, name: string) => {
    const target = join(w.dir, name);
    copyFileSync(`${w.database}.withdrawn`, `${target}.withdrawn`);
    return {target, done: w.run(['restore-set', w.scopePath, target], {directory}, 'src/cli.ts', {CORTEX_WITHDRAWAL_WATERMARK: watermark})};
  };
  const back = restore(copy, mark, 'back.sqlite');
  assert.equal(back.done.status, 0, back.done.stderr);
  clean(back.done.stdout + back.done.stderr, 'restore-set');
  assert.equal(w.holding(back.target), 0);
  assert.equal(w.command('usable', {record_id: a, expected_version: 1, project: 'faro'}, back.target).reason, 'scope_mismatch');
  const stale = restore(old, oldMark, 'stale.sqlite');
  assert.equal(stale.done.status, 1, stale.done.stdout);
  clean(stale.done.stdout + stale.done.stderr, 'restore-set of an older copy');

  const state = process.env.CORTEX_STATE_DIR!;
  const cortex = (args: string[], input?: Json) => ({args, input});
  const none = (why: string) => ({why});
  // Each command of src/cli.ts: what is run and looked at, or why none of it can give a scope. Who reads the table is the
  // other half of this: see the last test.
  const COMMANDS: Record<string, ReturnType<typeof cortex>[] | {why: string}> = {
    observe: none('writes: tried above'), batch: none('writes: tried above'), 'export-set': none('tried above'),
    'restore-set': none('tried above'), 'check-set': none('tried above'), proposals: none('tried above'),
    usable: none('tried above'), read: none('tried above'),
    restore: none('one file holds no scope'),
    search: [cortex(['search', w.scopePath, w.database], {query: 'ruta', limit: 10})],
    find: [cortex(['find', w.scopePath, w.database], {query: 'ruta', limit: 10})],
    status: [cortex(['status', w.scopePath, w.database], {})],
    export: [cortex(['export', w.scopePath, w.database], {})],
    revoke: none('answers with a receipt of identifiers'),
    check: [cortex(['check', w.scopePath, w.database])],
    ordenar: [cortex(['ordenar', 'buscar', w.scopePath, w.database, w.proposals, '--json']),
      cortex(['ordenar', 'ver', w.scopePath, w.database, w.proposals, 'similar', '--json']),
      cortex(['ordenar', 'ver', w.scopePath, w.database, w.proposals, 'similar'])],
    'set-aside': [cortex(['set-aside', w.scopePath, w.database, keyed, '--version', '1'])],
    recover: none('the reply of setting aside, which holds the fields of the note and no scope'),
    context: none('a packet of notes without their scope'), where: none('paths'),
    claims: none('no scope is read'), depends: none('links by identifier'), episodes: none('their own file'),
    lessons: none('their own file'), phone: none('the page shows the tray through proposal_view and tidy_apply, tried here'),
    sources: none('no scope is read'), import: none('writes notes without a scope'), salida: none('text and project only'),
    modelo: none('text only'), criterio: none('compares scopes and prints none'), agenda: none('no scope is read'),
    research: none('no scope is read'),
    perceive: none('proposes text and project only, and needs a model to say anything'),
    uses: [cortex(['uses', w.scopePath, w.database])],
    // What SC-032 to SC-035 read of a note.
    nombres: [cortex(['nombres', 'que', w.scopePath, w.database, 'ruta']), cortex(['nombres', 'sugerir', w.scopePath, w.database, w.proposals])],
    review: [cortex(['review', 'list', w.scopePath, w.database, '--all']), cortex(['review', 'suggest', w.scopePath, w.database, w.proposals])],
    controles: [cortex(['controles', 'lista', w.scopePath, w.database]), cortex(['controles', 'pasar', w.scopePath, w.database, '--json'])],
    preguntas: [cortex(['preguntas', w.scopePath, w.database, '--json'])],
  };
  const cli = readFileSync(join(root, 'src/cli.ts'), 'utf8');
  const commands = new Set([...cli.matchAll(/(?:args|given)\[0\] === '([a-z-]+)'/g)].map(match => match[1]!)
    .concat([...cli.match(/const operations = \[([^\]]+)\]/)![1]!.matchAll(/'([a-z-]+)'/g)].map(match => match[1]!), 'read'));
  assert.deepEqual(Object.keys(COMMANDS).sort(), [...commands].sort());
  for (const [name, ways] of Object.entries(COMMANDS)) {
    if (!Array.isArray(ways)) continue;
    for (const {args, input} of ways) {
      const done = w.run(args, input);
      // `export` refuses a memory with scopes, and `set-aside` without --yes only says what it would do.
      if (name !== 'export') assert.equal(done.status, 0, `${name} ${done.stderr}`);
      clean(done.stdout + done.stderr, name);
    }
  }
  const joined = join(w.dir, 'to.sqlite');
  w.command('observe', w.body('destino'), joined);
  const summary = w.run(['summary', '--to', w.scopePath, joined, state, '--from', w.scopePath, w.database, state, '--json'], undefined, 'scripts/join_stores.ts');
  clean(summary.stdout + summary.stderr, 'join_stores');
  const destination = join(w.dir, 'copies');
  mkdirSync(destination, {mode: 0o700});
  const daily = (verb: string, database: string) => w.run([verb, w.scopePath, database, '--destino', destination], undefined, 'scripts/copia_diaria.ts');
  for (const done of [daily('copiar', w.database), daily('recuperar', join(w.dir, 'daily.sqlite'))]) {
    assert.equal(done.status, 0, done.stdout + done.stderr);
    clean(done.stdout + done.stderr, 'copia_diaria');
  }
  clean(filesOf(destination), 'the daily copy');

  // ── The tools ──
  const note = {record_id: a, expected_version: 1};
  // Every tool that any of these servers lists, and every one that has a version.
  const TOOLS: Record<string, Json> = {
    cortex_status: {}, cortex_search: {query: 'ruta'}, cortex_find: {query: 'ruta'}, cortex_get: {record_id: a},
    cortex_history: {record_id: a}, cortex_usable: {...note, project: 'faro'}, cortex_context: {intent: 'ruta inventada'},
    cortex_explain: {claim_id: 'no-existe'}, cortex_propose_observe: {text: 'La ruta inventada uno', project: 'faro', scope: word, use: 'person'},
    cortex_propose_correct: {...note, text: 'La ruta inventada uno, corregida', reason: 'inventado'},
    cortex_propose_revoke: {...note, reason: 'inventado'}, cortex_propose_link: {...note, condition_id: keyed, condition_version: 1},
    cortex_proposal_status: {proposal_id: waiting}, cortex_tidy_search: {}, cortex_tidy_batch: {kind: 'similar'},
    cortex_tidy_ask: {kind: 'similar', skip: 0, batch_hash: '0'.repeat(64)}, cortex_tidy_undo: {id: 'no-existe'},
    cortex_about: {name: 'ruta'}, cortex_questions: {}, cortex_control_check: {}, cortex_control_propose: {search: 'ruta'},
    cortex_propose_name: {action: 'create', name: 'la ruta inventada', class: 'cosa'}, cortex_propose_review: {...note, review_on: '2098-01-01'},
    cortex_criteria: {}, cortex_criterion_propose: {kind: 'similar', action: 'keep_oldest'}, cortex_criterion_ask: {id: 'no-existe', action: 'approve'},
  };
  assert.deepEqual(Object.keys(TOOL_VERSIONS).filter(name => !(name in TOOLS)), []);
  const called = new Set<string>();
  for (const flags of [[], ['--tidy'], ['--criteria'], ['--names', '--questions', '--controls']]) {
    const server = flags.length === 0 ? mcp : await connect(t, w, flags);
    assert.deepEqual([...server.names].filter(name => !(name in TOOLS)), [], 'tools that are not asked');
    for (const [name, args] of Object.entries(TOOLS)) {
      if (!server.names.has(name)) continue;
      called.add(name);
      const reply = await server.call(name, args);
      // These give notes: a refusal would pass for silence.
      if (['cortex_get', 'cortex_usable', 'cortex_tidy_batch', 'cortex_proposal_status'].includes(name)) {
        assert.notEqual(reply.isError, true, `${name} ${JSON.stringify(reply)}`);
      }
      clean(JSON.stringify(reply), name);
    }
  }
  assert.deepEqual([...called].sort(), Object.keys(TOOLS).sort());
  // The proposals made by these calls are shown with no word of them either.
  clean(w.cli('list').stdout + w.cli('list', ['--json']).stdout, 'proposals list after the tools');
  unsaid();

  // The way out for the note: a correction that takes the scope away.
  const freed = data(await mcp.call('cortex_propose_correct', {...note, text: 'La ruta inventada uno, sin ámbito', scope: null, reason: 'inventado'})).proposal_id as string;
  const done = w.cli('accept', [freed, '--hash', w.shownJson(freed).payload_hash]);
  assert.equal(done.status, 0, done.stderr);
  unsaid();
});

// The table as it is kept holds words that may be withdrawn texts since. Each place that reaches it is counted here: one
// more says whether it writes through `keepValidity` of src/store.ts or gives its words through `unsaid` of src/validity.ts.
test('who reaches the table of conditions as it is kept', () => {
  const found: Record<string, number> = {};
  for (const folder of ['src', 'scripts']) {
    for (const file of readdirSync(join(root, folder), {recursive: true, encoding: 'utf8'}).filter(name => name.endsWith('.ts'))) {
      const path = `${folder}/${file}`;
      if (path === 'src/validity.ts') continue;
      for (const [, site] of readFileSync(join(root, path), 'utf8').matchAll(/(note_validity|validity\.read\(|validity\.write\()/g)) {
        found[`${path} ${site}`] = (found[`${path} ${site}`] ?? 0) + 1;
      }
    }
  }
  assert.deepEqual(found, {
    // Which notes have conditions, for a join to stop at them.
    'src/bundle.ts note_validity': 3,
    // The copy in parts: its section, its snapshot with the words hidden, and its restore, which looks at each word.
    'src/bundle_set.ts note_validity': 8,
    // Identifiers only.
    // The declaration of its columns: 'pairs', words hidden by `unsaid`.
    'src/words.ts note_validity': 1,
    'src/check.ts note_validity': 1, 'src/check.ts validity.read(': 1,
    // `teller`, and four reads that compare or carry what is kept into a write, which looks at it.
    'src/store.ts validity.read(': 5, 'src/store.ts validity.write(': 1,
  });
});
