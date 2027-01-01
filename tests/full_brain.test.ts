import { HANG_MS } from './support/hang.ts';
// The whole of it at once, as a person and their assistant use it: import, claim with its supports, ask for context, tidy with a
// model and by a criterion, learn from what happened, keep a commitment, copy, lose the folder, bring it back and withdraw. Each
// step is a public command or a tool of the conversation, and every yes is given in a form. What was withdrawn comes out of no
// surface of any line of work. Invented data and a made-up model only.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { after, before, test } from 'node:test';
import { examNotice, PAIRS, takeExam } from '../src/model_exam.ts';
import { chooses, conversation, fits, type Person } from './support/conversation.ts';
import { modelServer } from './support/model_server.ts';
import type { Json } from './support/proposals.ts';
import { cli, observation, revocation, workspace } from './support/sc014.ts';

const MODEL = 'modelo-inventado-1';
const [SAME, SAME_TOO] = PAIRS.same[0].yes;
const [BRIDGE, BRIDGE_TOO] = PAIRS.contradiction[0].yes;
const LESSON = 'Vaciar la caché antes de publicar la web';
// What will be withdrawn: a note that a claim, an episode and a candidate lesson repeat, and one that was joined with another.
const SECRET = 'la zarzaparrilla cobalto se guarda en el sótano';
const JOINED = ['La carbonera violeta tiene grietas.', 'La revisa Eva en mayo.'];
const OTHER = ['El almacén tiene dos puertas.', 'La luz la paga el taller.'];
const HIDDEN = ['zarzaparrilla cobalto', 'carbonera violeta'];
const day = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString();

let server: Awaited<ReturnType<typeof modelServer>>;
let passed = '';
const config = (projects: string[]) => JSON.stringify({provider: 'local', model: MODEL, endpoint: server.endpoint, context_tokens: 32_000,
  allowed_projects: projects, max_calls_per_pass: 1000, max_calls_per_month: 100_000, max_tokens_per_pass: 10_000_000, max_tokens_per_month: 1_000_000_000});
before(async () => {
  server = await modelServer('knows');
  const dir = mkdtempSync(join(tmpdir(), 'cortex-brain-exam-'));
  try {
    const configPath = join(dir, 'model.json');
    writeFileSync(configPath, config(['taller']), {mode: 0o600});
    await takeExam({configPath, yes: examNotice(configPath).fingerprint});
    passed = readFileSync(configPath + '.exam.json', 'utf8');
  } finally { rmSync(dir, {recursive: true, force: true}); }
});
after(() => server.close());

test('the whole cycle, with every line of work, and nothing withdrawn comes out of any of them', {timeout: 2 * HANG_MS}, async t => {
  const w = workspace(t);
  const [home, away, folder, daily] = ['memoria', 'otro-disco', 'notas', 'copias'].map(name => join(w.dir, name));
  for (const dir of [home, away, folder, daily]) mkdirSync(dir, {mode: 0o700});
  const db = join(home, 'cortex.sqlite'), queue = join(home, 'proposals.sqlite'), episodes = join(home, 'episodes.db');
  const key = join(w.state, 'withdrawal.key'), configPath = join(w.dir, 'model.json');
  const allow = (...projects: string[]) => writeFileSync(configPath, config(projects), {mode: 0o600});
  allow('taller');
  writeFileSync(configPath + '.exam.json', passed, {mode: 0o600});

  // What a person writes in a terminal: each command is a process of its own.
  const run = (args: string[], input: unknown = '', env: Record<string, string> = {}) => {
    const done = cli(w, args, input, env);
    assert.equal(done.status, 0, `${args.slice(0, 2).join(' ')}: ${done.stdout}${done.stderr}`);
    return done.stdout;
  };
  const json = (args: string[], input: unknown = '', env: Record<string, string> = {}): Json => JSON.parse(run(args, input, env));
  let keys = 0;
  const observe = (text: string, more: Json = {}): string => json(['observe', w.scope, db], {...observation(`n${++keys}`, text), source_ref: 'acta:invented', project: 'taller', ...more}).record_id;
  const claim = (statement: string, support: string[], more: Json = {}): string => json(['claims', 'add', w.scope, db, '--json'],
    {statement, support: support.map(record_id => ({record_id, group: record_id})), idempotency_key: `c${++keys}`, ...more}).claim_id;
  const status = (...record_ids: string[]): string[] => json(['read', w.scope, db], {schema_version: 1, steps: [{op: 'get', record_ids}]}).steps[0].records.map((row: Json) => row.status);
  const texts = (path = db): string[] => json(['export', w.scope, path], {}).records.flatMap((row: Json) => row.text ?? []);
  const start = () => json(['read', w.scope, db], {schema_version: 1, steps: [{op: 'start', project: 'taller', kinds: ['dato'], max_bytes: 32_768, attention: {max_bytes: 16_384}}]});
  const day_copy = (...args: string[]) => {
    const done = spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', '--experimental-strip-types', join(import.meta.dirname, '..', 'scripts/copia_diaria.ts'), ...args,
      '--destino', daily], {encoding: 'utf8', timeout: HANG_MS, env: {...process.env, CORTEX_STATE_DIR: w.state}});
    assert.equal(done.status, 0, done.stdout + done.stderr);
    return done.stdout + done.stderr;
  };
  const talk = (person: Person) => conversation(t, {scopePath: w.scope, database: db, proposals: queue}, {person, env: {CORTEX_MODEL_CONFIG: configPath}});
  const outcomes = (reply: Json) => reply.cards.map((card: Json) => card.outcome);

  // ── Import, claim with its supports and ask for context ──
  writeFileSync(join(folder, 'junta.md'), '# Depósito inventado\n\nLa junta del depósito inventado está seca.\n');
  writeFileSync(join(folder, 'tinta.md'), '# Prueba inventada\n\nLa tinta no pasa por la junta del depósito inventado.\n');
  const load = ['import', folder, w.scope, db];
  run([...load, '--confirm', /--confirm ([0-9a-f]{16})/.exec(run(load))![1]!]);
  const listed: Json[] = json(['read', w.scope, db], {schema_version: 1, steps: [{op: 'list', limit: 9, text: true}]}).steps[0].records;
  const [dry, ink] = ['seca', 'tinta'].map(word => listed.find(note => note.text.includes(word))!.record_id as string);
  const cause = claim('el depósito inventado gotea por la junta', [dry!], {contradiction: [{record_id: ink, group: 'z'}]});
  const secret = observe(SECRET);
  claim(`consta que ${SECRET}`, [dry!], {statement_from: [secret]});
  json(['revoke', w.scope, db], revocation('first', observe('una nota inventada que ya no se quiere')));
  const joined = observe(JOINED.join(' '), {project: 'sotano'}), other = observe(OTHER.join(' '), {project: 'sotano'});

  // ── Tidy with the model: look, see and approve in the conversation ──
  const same = [observe(SAME!), observe(SAME_TOO!)], bridge = [observe(BRIDGE!), observe(BRIDGE_TOO!)];
  const s = await talk(chooses(/^enviar/));
  const found = await s.call('cortex_tidy_search', {with_model: true});
  assert.deepEqual([found.state, found.kinds.same_idea, found.kinds.contradiction], ['SEARCHED', 1, 1]);
  assert.ok(!JSON.stringify(server.seen).includes('carbonera'), 'a note of a project that was not allowed never left');
  s.become(chooses(/^quedarme con la 1/));
  for (const kind of ['same_idea', 'contradiction']) assert.deepEqual(outcomes(await s.ask(kind)), ['applied'], kind);
  assert.deepEqual([status(...same).sort(), status(...bridge).sort()], [['current', 'replaced'], ['current', 'replaced']]);
  // Two notes that the model says are one idea, joined with their own sentences.
  allow('sotano');
  s.become(chooses(/^enviar/));
  server.become('yes');
  await s.call('cortex_tidy_search', {with_model: true});
  server.become('join:{"sentences":[1,2,3,4]}');
  assert.equal((await s.call('cortex_tidy_search', {with_model: true, join: true})).kinds.union, 1);
  s.become(chooses(/^unirlas/));
  assert.deepEqual(outcomes(await s.ask('union')), ['applied']);
  server.become('knows');
  assert.deepEqual(status(joined, other), ['replaced', 'replaced']);
  assert.ok(texts().includes([...JOINED, ...OTHER].join('\n')));

  // ── A criterion that the person approves settles the next case ──
  const {draft_id} = await s.call('cortex_criterion_propose', {kind: 'repeated', action: 'keep_oldest', project: 'taller'});
  s.become(chooses(/^(sí|aprobar|guardar)/));
  assert.equal((await s.call('cortex_criterion_ask', {id: draft_id, action: 'approve'})).outcome, 'approved');
  const twice = async () => {
    const text = `El taller inventado abre a las ${++keys}`;
    const ids = [observe(text), observe(text)];
    const asked = s.asked.length;
    await talking.call('cortex_tidy_search');
    assert.equal(s.asked.length, asked);
    assert.deepEqual(status(...ids), ['current', 'replaced']);
  };
  let talking = s;
  await twice();

  // ── What happened, and the lesson that a person takes from it ──
  const record = (more: Json): string => json(['episodes', 'record', w.scope, db, episodes], {idempotency_key: `e${++keys}`, intent: 'publicar la web de muestra',
    observed: `paró en el paso ${keys}`, verdict: 'bad', project: 'taller', date: '2026-12-20T09:00:00Z', evidence: [{kind: 'run', id: `r-${keys}`}], ...more}).episode_id;
  const suggest = (lesson: Json) => json(['lessons', 'propose', w.scope, db, queue, episodes, '--json'], {proposed_by: 'person', lessons: [{applies_when: 'la publicación para en las imágenes',
    not_when: 'unknown', ...lesson}]}).lessons[0].outcome;
  const cited = [record({}), record({}), record({})];
  assert.match(run(['lessons', 'look', w.scope, db, queue, episodes]), /Esto se ha repetido: 3 casos con prueba/);
  assert.equal(suggest({statement: LESSON, episodes: cited}), 'added');
  assert.ok(!texts().some(text => text.startsWith(LESSON)), 'nothing answers with it before the yes');
  s.become(chooses(/^guardarla/));
  assert.deepEqual(outcomes(await s.ask('lesson')), ['applied']);
  assert.ok(texts().some(text => text.startsWith(LESSON)));

  // ── A commitment, seen at the start of a session ──
  const {agenda_id} = json(['agenda', 'add', w.scope, db, '--json'], {...observation('a', 'llamar al taller inventado por la junta'), project: 'taller',
    type: 'commitment', match: 'all', conditions: [{on: 'note_added', project: 'taller', kind: 'dato'}], expires_at: day(200)});
  assert.ok(!JSON.stringify(start()).includes(agenda_id));
  observe('el taller inventado cierra en agosto', {kind: 'dato'});
  assert.ok(JSON.stringify(start()).includes(agenda_id));

  // ── Propose from a text, use it, clash, settle and withdraw ──
  allow('taller');
  const [CLOSED, OPEN] = PAIRS.contradiction[2].yes, RING = 'El timbre nuevo suena dos veces.';
  const minutes = join(w.dir, 'acta.txt');
  writeFileSync(minutes, `Acta inventada\n\n${CLOSED}\n${RING}\n`);
  server.become('say:' + JSON.stringify({sentences: [CLOSED, RING]}));
  // Not `run`: the made-up model is in this process, and answers while the command runs.
  const perceive = (...extra: string[]) => new Promise<string>((resolve, reject) => {
    const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', '--experimental-strip-types', join(import.meta.dirname, '..', 'src/cli.ts'),
      'perceive', minutes, w.scope, db, queue, '--project', 'taller', ...extra], {timeout: HANG_MS, env: {...process.env, CORTEX_STATE_DIR: w.state, CORTEX_MODEL_CONFIG: configPath}});
    let out = '';
    child.stdout.on('data', chunk => { out += chunk; });
    child.stderr.on('data', chunk => { out += chunk; });
    child.on('close', code => code === 0 ? resolve(out) : reject(new Error(out)));
  });
  await perceive('--huella', /Huella de este aviso: (\S+)/.exec(await perceive())![1]!);
  server.become('knows');
  const proposal = (text: string): Json => json(['proposals', 'list', w.scope, db, queue, '--all', '--json']).proposals
    .find((item: Json) => JSON.stringify(item.text ?? null).includes(text));
  const chosen = proposal(CLOSED!), ring = proposal(RING);
  run(['proposals', 'accept', w.scope, db, queue, chosen.proposal_id, '--hash', chosen.payload_hash]);
  const board = observe('Cuándo el almacén cierra se apunta en la pizarra.');
  const tray = {CORTEX_PROPOSALS_DB: queue};
  const searched = (): Json[] => json(['search', w.scope, db], {query: 'almacén cierra', limit: 5}, tray).hits;
  const closed = searched().map(hit => hit.record_id).find(id => id !== board) as string;
  assert.deepEqual(searched().map(hit => hit.record_id), [board, closed], 'the newest first');
  for (let i = 0; i < 6; i++) status(closed);
  assert.deepEqual(searched().map(hit => hit.record_id), [closed, board], 'now the most used');
  const open = observe(OPEN!);
  s.become(chooses(/^enviar/));
  assert.equal((await s.call('cortex_tidy_search', {with_model: true})).kinds.contradiction, 1);
  const marked = async () => [searched(), json(['context', w.scope, db, '--json'], {intent: 'almacén en agosto'}, tray).notes,
    json(['read', w.scope, db], {schema_version: 1, steps: [{op: 'start', project: 'taller', kinds: ['dato'], max_bytes: 32_768}]}, tray).steps[0].notes,
    (await s.call('cortex_context', {intent: 'almacén en agosto'})).notes].map(notes => (notes as Json[]).filter(note => note.conflict).length);
  // The search finds one of the two by its words; the others give both.
  assert.deepEqual(await marked(), [1, 2, 2, 2]);
  s.become(chooses(/^quedarme con la 1/));
  assert.deepEqual(outcomes(await s.ask('contradiction')), ['applied']);
  assert.deepEqual(await marked(), [0, 0, 0, 0]);
  const [kept] = [closed, open].filter(id => status(id)[0] === 'current');
  json(['revoke', w.scope, db], revocation('r-almacen', kept!));
  const note = observe(`Apunte del portal. ${RING}`);
  json(['revoke', w.scope, db], revocation('r-ring', note));
  assert.equal(proposal(RING), undefined);
  assert.equal(json(['proposals', 'show', w.scope, db, queue, ring.proposal_id, '--json']).proposal.state, 'FAILED');
  for (const id of [kept!, note]) assert.ok(!run(['uses', w.scope, db]).includes(id));
  for (const file of [db, queue]) for (const gone of [RING, CLOSED!, OPEN!]) {
    if (kept === closed || gone !== OPEN) assert.ok(!readFileSync(file).includes(gone), `${basename(file)}: ${gone}`);
  }

  // ── Copy, lose the folder and bring it back ──
  const requests = [{intent: 'cambiar la junta del depósito inventado'}, {intent: 'cambiar la junta del depósito inventado', project: 'taller'}, {intent: 'publicar la web', project: 'taller'}, {intent: 'el almacén'}]
    .flatMap(request => ['card', 'summary'].map(layer => ({...request, layer, max_bytes: 32_768})));
  const contexts = (path = db) => requests.map(request => { const {snapshot: _, ...rest} = json(['context', w.scope, path, '--json'], request); return rest; });
  const seen = contexts();
  assert.ok(JSON.stringify(seen[1]).includes(cause) && JSON.stringify(seen[3]).includes(agenda_id));
  assert.ok(JSON.stringify(seen).includes(LESSON));
  const set = join(away, 'copia');
  const {watermark} = json(['export-set', w.scope, db], {directory: set, history: true});
  day_copy('copiar', w.scope, db);
  const inside = (dir: string) => readdirSync(dir, {recursive: true, withFileTypes: true}).filter(entry => entry.isFile())
    .map(entry => readFileSync(join(entry.parentPath, entry.name), 'utf8')).join('\n');
  for (const dir of [set, daily]) for (const hidden of HIDDEN) assert.ok(inside(dir).includes(hidden), 'the copies are of before, and hold it');
  copyFileSync(db + '.withdrawn', join(away, 'withdrawn'));
  copyFileSync(key, join(away, 'withdrawal.key'));
  await s.client.close();
  for (const dir of [home, w.state]) { rmSync(dir, {recursive: true}); mkdirSync(dir, {mode: 0o700}); }
  copyFileSync(join(away, 'withdrawn'), db + '.withdrawn');
  copyFileSync(join(away, 'withdrawal.key'), key);
  assert.equal(json(['check-set', w.scope], {directory: set}).complete, true);
  json(['restore-set', w.scope, db], {directory: set}, {CORTEX_WITHDRAWAL_WATERMARK: watermark});
  assert.deepEqual(contexts(), seen);
  assert.ok(JSON.stringify(start()).includes(agenda_id));
  run(['check', w.scope, db]);
  assert.doesNotMatch(run(load), /--confirm/);
  // The criterion came back, and goes on settling.
  talking = await talk(chooses(/^deshacer/));
  await twice();
  const {criteria: [criterion]} = await talking.call('cortex_criteria');

  // ── Withdraw ──
  // The episodes and the tray went with the folder: another episode names the note, and a lesson that repeats it waits.
  const naming = record({observed: `se vio que ${SECRET}`, notes: [{record_id: secret, version: 1}]});
  assert.equal(suggest({statement: `Mirar antes si ${SECRET}`, episodes: [naming]}), 'added');
  assert.ok(JSON.stringify(await talking.batch('lesson')).includes(HIDDEN[0]!));
  assert.ok(JSON.stringify(json(['episodes', 'show', w.scope, db, episodes, naming])).includes(HIDDEN[0]!));
  json(['revoke', w.scope, db], revocation('r1', secret));
  // Its second version is the one that left it for the union.
  json(['revoke', w.scope, db], {...revocation('r2', joined), expected_version: 2});

  // The union is undone, and the other note is there again, whole and alone.
  assert.deepEqual(status(joined, other, secret), ['withdrawn', 'current', 'withdrawn']);
  assert.ok(texts().includes(OTHER.join(' ')) && !texts().some(text => text.includes('\n' + OTHER[0]!)));

  const said: Record<string, string> = {};
  const command = (args: string[], input: unknown = '') => {
    const done = cli(w, args, input);
    said[`${Object.keys(said).length} ${args.filter(arg => !arg.startsWith('/')).join(' ')}`] = done.stdout + done.stderr + '.';
  };
  const words = ['zarzaparrilla', 'cobalto', 'carbonera', 'violeta', 'sótano', 'grietas'];
  const claims: string[] = json(['claims', 'list', w.scope, db, '--json']).claims.map((item: Json) => item.claim_id);
  const every = async (path: string, tidy: boolean) => {
    command(['export', w.scope, path], {history: true});
    command(['read', w.scope, path], {schema_version: 1, steps: [{op: 'start', project: 'taller', kinds: ['dato'], max_bytes: 32_768, attention: {max_bytes: 16_384}}]});
    command(['read', w.scope, path], {schema_version: 1, steps: [{op: 'list', limit: 50, text: true}, {op: 'get', record_ids: [secret, joined, other]}]});
    for (const query of words) command(['read', w.scope, path], {schema_version: 1, steps: [{op: 'search', query, limit: 50}, {op: 'find', query, limit: 50}]});
    for (const more of [[], ['--json']]) {
      command(['claims', 'list', w.scope, path, ...more]);
      for (const id of claims) command(['claims', 'explain', w.scope, path, id, ...more]);
      command(['agenda', 'list', w.scope, path, ...more]);
      command(['research', 'list', w.scope, path, ...more]);
      for (const project of ['taller', 'sotano']) command(['context', w.scope, path, ...more], {intent: words.join(' '), project});
    }
    command(['sources', 'list', w.scope, path], {});
    command(['check', w.scope, path]);
    if (!tidy) return;
    for (const more of [[], ['--json']]) {
      command(['ordenar', 'buscar', w.scope, path, queue, ...more]);
      command(['ordenar', 'lista', w.scope, path, queue, ...more]);
      for (const kind of ['union', 'lesson', 'similar', 'same_idea']) command(['ordenar', 'ver', w.scope, path, queue, kind, ...more]);
      command(['criterio', 'lista', w.scope, path, queue, ...more]);
      command(['lessons', 'look', w.scope, path, queue, episodes, '--min', '1', ...more]);
    }
    command(['episodes', 'list', w.scope, path, episodes]);
    command(['episodes', 'show', w.scope, path, episodes, naming]);
    const calls: Array<[string, Json]> = [['cortex_status', {}], ...words.flatMap((query): Array<[string, Json]> => [['cortex_search', {query}], ['cortex_find', {query}]]),
      ...[secret, joined, other].flatMap((record_id): Array<[string, Json]> => [['cortex_get', {record_id}], ['cortex_history', {record_id}]]),
      ['cortex_context', {intent: words.join(' ')}], ...claims.map((claim_id): [string, Json] => ['cortex_explain', {claim_id}]),
      ['cortex_tidy_batch', {}], ['cortex_tidy_batch', {kind: 'lesson'}], ['cortex_tidy_batch', {kind: 'union'}], ['cortex_tidy_search', {}],
      ['cortex_criteria', {}], ['cortex_tidy_undo', {id: criterion.criterion_id}]];
    for (const [name, args] of calls) said[`${name} ${JSON.stringify(args)}`] = JSON.stringify(await talking.raw(name, args));
  };
  await every(db, true);
  // Nor does it leave for the model.
  allow('taller', 'sotano');
  talking.become(chooses(/^enviar/));
  server.seen.length = 0;
  said['search with the model'] = JSON.stringify(await talking.call('cortex_tidy_search', {with_model: true}));
  assert.ok(server.seen.length > 0);
  said['sent to the model'] = JSON.stringify(server.seen);
  said['the forms'] = JSON.stringify(talking.asked);
  // A copy of now, of either kind, does not have it.
  const late = join(away, 'copia-de-ahora');
  const {watermark: now} = json(['export-set', w.scope, db], {directory: late, history: true});
  said['the copy in parts'] = inside(late);
  const before = readdirSync(daily);
  day_copy('copiar', w.scope, db);
  const [fresh] = readdirSync(daily).filter(name => !before.includes(name));
  said['the daily copy'] = inside(join(daily, fresh!));

  // The copies of before, brought back beside the ledger of today, do not give it back either.
  const from = (name: string) => { const path = join(away, name); copyFileSync(db + '.withdrawn', path + '.withdrawn'); return path; };
  const older = from('de-la-copia-en-partes.sqlite'), oldest = from('de-la-copia-diaria.sqlite');
  json(['restore-set', w.scope, older], {directory: set}, {CORTEX_WITHDRAWAL_WATERMARK: now});
  const [first] = before.filter(name => name.startsWith('copia-'));
  rmSync(join(daily, fresh!), {recursive: true});
  said['the recovery'] = day_copy('recuperar', w.scope, oldest);
  assert.ok(existsSync(join(daily, first!)));
  for (const path of [older, oldest]) {
    await every(path, false);
    assert.deepEqual(texts(path).filter(text => text.includes(OTHER[0]!)), [OTHER.join(' ')], basename(path));
    assert.ok(texts(path).some(text => text.startsWith(LESSON)));
  }

  // The words that were asked for come back in some replies: what may not is what was withdrawn, or a sentence of it.
  for (const [name, text] of Object.entries(said)) {
    assert.ok(text.length > 1, name);
    for (const hidden of [...HIDDEN, 'se guarda en el sótano', JOINED[1]!]) assert.ok(!text.includes(hidden), `${name}: ${text.slice(Math.max(0, text.indexOf(hidden) - 200), text.indexOf(hidden) + 200)}`);
  }
  // Nor is it in the bytes of any file. Those of an episode go with the next one that is written.
  record({});
  const files = (path: string) => readdirSync(dirname(path)).filter(name => name.startsWith(basename(path))).map(name => join(dirname(path), name));
  const state = readdirSync(w.state, {recursive: true, withFileTypes: true}).filter(entry => entry.isFile()).map(entry => join(entry.parentPath, entry.name));
  // SC-033: the list of unanswered questions holds the words that were asked for above, also one by one after the
  // withdrawal. What it may not hold is a sentence of what was withdrawn.
  const asked = state.filter(file => basename(file) === 'questions.sqlite');
  assert.equal(asked.length, 1);
  // Not what the test typed itself: the words one after another are already a piece of a withdrawn sentence.
  for (const hidden of [...HIDDEN, 'se guarda en el sótano', JOINED[1]!].filter(hidden => !words.join(' ').includes(hidden))) {
    assert.ok(!readFileSync(asked[0]!).includes(hidden), `questions: ${hidden}`);
  }
  for (const file of [db, queue, episodes, older, oldest].flatMap(files).concat(state.filter(file => !asked.includes(file)))) {
    for (const hidden of ['zarzaparrilla', 'carbonera']) assert.ok(!readFileSync(file).includes(hidden), `${basename(file)}: ${hidden}`);
  }
  [...s.asked, ...talking.asked].filter(asked => !('decision' in asked.requestedSchema.properties)).forEach(fits);
});
