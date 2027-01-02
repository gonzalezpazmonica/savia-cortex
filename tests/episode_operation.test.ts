// SC-026 annex A1 (PROPOSED): an episode may say which operation and step it was, with which method and edition, and of
// what kind the result was when it was not good. Invented data only.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { test, type TestContext } from 'node:test';
import { EpisodeStore, INPUT_KEYS } from '../src/episode_store.ts';
import { look, lessonReader, propose } from '../src/lessons.ts';
import { Store } from '../src/store.ts';
import { applyBatch, showBatch } from '../src/tidy_apply.ts';
import { TidyStore } from '../src/tidy_store.ts';
import { conversation, type Person } from './support/conversation.ts';
import { HANG_MS } from './support/hang.ts';
import { NODE_FLAGS, OBSERVED, proposalsFixture, root, scope, type Json } from './support/proposals.ts';

const FIXTURE = join(root, 'tests/fixtures/episodes-before-operation');
const golden = (name: string) => readFileSync(join(FIXTURE, name), 'utf8');
const DONE = {operation_id: 'op-publicar', step_id: 'paso-3', method_id: 'metodo-a', method_edition: '2',
  result_class: 'method_failure'} as const;
const FIELDS = Object.keys(DONE);

function space(t: TestContext) {
  const f = proposalsFixture(t);
  const file = join(f.dir, 'episodes.db');
  let keys = 0;
  const episodes = <T>(use: (store: EpisodeStore) => T, options: Json = {}): T => {
    const main = new Store(f.database, true);
    try {
      const store = new EpisodeStore(file, {mainPath: f.database, main, create: true, ...options});
      try { return use(store); } finally { store.close(); }
    } finally { main.close(); }
  };
  const open = <T>(use: (tray: TidyStore, main: Store) => T): T => {
    const tray = new TidyStore(f.proposals, {mainPath: f.database, lessons: lessonReader(f.database)});
    try {
      const main = new Store(f.database);
      try { return use(tray, main); } finally { main.close(); }
    } finally { tray.close(); }
  };
  const paths = {database: f.database, episodes: file};
  // Each one with other words, its own proof and no class of result unless it is said.
  const input = (more: Json = {}): Json => {
    const n = ++keys;
    return {idempotency_key: `e${n}`, intent: `intento inventado número ${n}`, observed: `paró de la forma ${n}`,
      verdict: 'bad', project: 'muestra', date: OBSERVED, evidence: [{kind: 'run', id: `r-${n}`}], ...more};
  };
  const episode = (more: Json = {}): string => episodes(store => store.record(scope, input(more))).episode_id;
  const failed = (more: Json = {}) => episode({operation_id: 'op-publicar', result_class: 'method_failure', ...more});
  const list = (): Json[] => episodes(store => store.list(scope));
  const looking = (min?: number): Json => open((tray, main) => look(tray, main, scope, paths, min));
  const claim = (cited: string[], more: Json = {}): Json => ({statement: 'Vaciar la caché antes de publicar la web',
    applies_when: 'unknown', not_when: 'unknown', episodes: cited, ...more});
  const suggest = (claims: Json[]): Json[] =>
    open((tray, main) => propose(tray, main, scope, paths, {proposed_by: 'person', lessons: claims}).lessons);
  const show = (): Json => open((tray, main) => showBatch(tray, main, scope, 'lesson'));
  const answer = (shown: Json, what: string): Json => open((tray, main) => applyBatch(tray, main, scope, {schema_version: 1,
    kind: shown.kind, batch_hash: shown.batch_hash, cards: shown.cards.map((card: Json) =>
      ({proposal_id: card.proposal_id, card_hash: card.card_hash, answer: what}))}));
  const cli = (args: string[], stdin?: unknown) => spawnSync(process.execPath, [...NODE_FLAGS, 'src/cli.ts', ...args],
    {cwd: root, encoding: 'utf8', timeout: HANG_MS, input: stdin === undefined ? '' : JSON.stringify(stdin)});
  const order = (verb: string, extra: string[] = [], stdin?: unknown) => cli(['episodes', verb, f.scopePath, f.database, file, ...extra], stdin);
  return {...f, file, paths, episodes, open, input, episode, failed, list, look: looking, claim, suggest, show, answer, cli, order};
}
type Space = ReturnType<typeof space>;

const ok = (done: ReturnType<Space['cli']>): string => {
  assert.equal(done.status, 0, done.stderr);
  return done.stdout;
};
const refused = (run: () => unknown, detail?: RegExp) => assert.throws(run, (error: Json) => {
  assert.equal(error.code, 'INVALID_INPUT');
  if (detail) assert.match(error.detail ?? '', detail);
  return true;
});
const only = (episode: Json) => Object.fromEntries(Object.entries(episode).filter(([key]) => FIELDS.includes(key)));

// A person who reads all that a form has to show, page by page, and then closes it: nothing is answered. The turns are bounded.
const READS: Person = ({requestedSchema: {properties}}, turn) => {
  if (turn > 40) return {action: 'cancel'};
  if (properties.page) return {action: 'accept', content: {page: properties.page.enum[0]}};
  const read = Object.entries(properties).flatMap(([name, field]) => field.enum[0].startsWith('leer') ? [[name, field.enum[0]]] : []);
  return read.length === 0 ? {action: 'cancel'} : {action: 'accept', content: Object.fromEntries(read)};
};

// ── C1: closed and optional fields ─────────────────────────────────────────

test('C1: the terminal records the operation, the step, the method, its edition and the class, and gives them back', t => {
  const f = space(t);
  const {episode_id} = JSON.parse(ok(f.order('record', [], f.input(DONE))));
  assert.deepEqual(only(JSON.parse(ok(f.order('list'))).episodes[0]), DONE);
  assert.deepEqual(only(JSON.parse(ok(f.order('show', [episode_id]))).episode), DONE);
});

test('C1: an episode without them has none of them when it is read, not even as unknown', t => {
  const f = space(t);
  f.episode();
  assert.deepEqual(only(f.list()[0]!), {});
});

test('C1: they are closed: an identifier has no spaces, is short and is not "unknown", and the class is of a list', t => {
  const f = space(t);
  const ids = ['operation_id', 'step_id', 'method_id', 'method_edition'];
  const wrong = ['', 'dos palabras', 'una\nlínea', 'x'.repeat(129), '-empieza', 'unknown', 'UNKNOWN', 7, null, ['a'], 'café'];
  for (const name of ids) {
    for (const value of wrong) {
      refused(() => f.episode({operation_id: 'op', method_id: 'm', [name]: value}));
    }
  }
  for (const result_class of ['good', 'other', '', 'METHOD_FAILURE', null, 3]) refused(() => f.episode({result_class}));
  for (const result_class of ['method_failure', 'environment_block', 'execution_failure', 'unknown']) f.episode({result_class});
  f.episode({operation_id: 'A0._:/@+-z', method_id: 'x'.repeat(128)});
  assert.equal(f.list().length, 5);
});

// ── C2: coherence ──────────────────────────────────────────────────────────

test('C2: a class of result is not admitted with a good verdict', t => {
  const f = space(t);
  refused(() => f.episode({verdict: 'good', result_class: 'unknown'}), /result_class/);
  for (const verdict of ['bad', 'partial', 'unknown', undefined]) f.episode({verdict, result_class: 'unknown'});
  assert.equal(f.list().length, 4);
});

test('C2: a step needs its operation', t => {
  const f = space(t);
  refused(() => f.episode({step_id: 'paso-3'}), /step_id/);
  f.episode({operation_id: 'op', step_id: 'paso-3'});
  f.episode({operation_id: 'op'});
});

test('C2: an edition needs its method', t => {
  const f = space(t);
  refused(() => f.episode({method_edition: '2'}), /method_edition/);
  f.episode({method_id: 'm', method_edition: '2'});
  f.episode({method_id: 'm'});
});

test('C2: a blocked environment is no failure of the method in any count', t => {
  const f = space(t);
  const intent = 'publicar la web de muestra';
  const blocked = [1, 2, 3].map(() => f.failed({intent, result_class: 'environment_block'}));
  const reply = f.look();
  assert.deepEqual([reply.repeated, reply.repeated_operations, reply.answered, reply.short_of_proof], [[], undefined, 0, 0]);
  // Two that failed are not three with the blocked ones, and these are shown as what decides nothing.
  f.failed({intent});
  f.failed({intent});
  assert.deepEqual(f.look().repeated, []);
  const [group] = f.look(2).repeated;
  assert.equal(group.cases, 2);
  assert.deepEqual(group.inconclusive.map((item: Json) => item.episode_id), blocked);
  // On the card of a lesson they are cited and shown, and counted apart.
  f.suggest([f.claim([blocked[0]!, blocked[1]!])]);
  const {lesson} = f.show().cards[0];
  assert.deepEqual([lesson.cases, lesson.told, lesson.blocked], [0, 0, 2]);
});

// ── C3: candidates by operation and class ──────────────────────────────────

test('C3: three bad episodes of one operation and class make a group, whatever the words of their intent', t => {
  const f = space(t);
  const ids = [f.failed(), f.failed()];
  assert.equal(f.look().repeated_operations, undefined);
  ids.push(f.failed({step_id: 'paso-9', method_id: 'metodo-b'}));
  const good = f.episode({operation_id: 'op-publicar', verdict: 'good'});
  const partial = f.episode({operation_id: 'op-publicar', verdict: 'partial'});
  const reply = f.look();
  assert.deepEqual(reply.repeated, []);
  const [group] = reply.repeated_operations;
  assert.deepEqual([group.operation_id, group.result_class, group.project, group.cases, group.told], ['op-publicar', 'method_failure', 'muestra', 3, 0]);
  assert.deepEqual(group.episodes.map((item: Json) => item.episode_id), ids);
  assert.deepEqual(group.ended_otherwise.map((item: Json) => item.episode_id), [good]);
  assert.deepEqual(group.inconclusive.map((item: Json) => item.episode_id), [partial]);
});

test('C3: another class, another project or no class do not add up, and a blocked environment makes no candidate', t => {
  const f = space(t);
  f.failed();
  f.failed();
  f.failed({result_class: 'execution_failure'});
  f.failed({project: 'otro'});
  f.failed({result_class: undefined});
  f.failed({verdict: 'partial'});
  f.failed({operation_id: 'op-otra'});
  assert.equal(f.look().repeated_operations, undefined);
  for (const _ of [1, 2, 3]) f.failed({operation_id: 'op-red', result_class: 'environment_block'});
  assert.equal(f.look().repeated_operations, undefined);
});

// Every episode and every proof that a reply counts, once for each time it counts it.
const countedIn = (reply: Json): Json[] => [...reply.repeated, ...reply.repeated_operations ?? []].flatMap(group => group.episodes);
const once = (values: string[]) => assert.deepEqual(values, [...new Set(values)], 'counted twice');

test('C3: an episode is in one group only, and a proof too: intent first, then operation with what is left', t => {
  const f = space(t);
  const intent = 'publicar la web de muestra';
  const byWords = [f.failed({intent}), f.failed({intent}), f.failed({intent})];
  assert.equal(f.look().repeated_operations, undefined);
  // Two more of the operation are not three, and one that tells a proof already counted does not add.
  f.failed();
  f.failed();
  f.failed({evidence: [{kind: 'run', id: 'r-1'}]});
  assert.equal(f.look().repeated_operations, undefined);
  const third = f.failed();
  const reply = f.look();
  assert.deepEqual(reply.repeated[0].episodes.map((item: Json) => item.episode_id), byWords);
  assert.equal(reply.repeated_operations[0].episodes.length, 3);
  assert.ok(reply.repeated_operations[0].episodes.some((item: Json) => item.episode_id === third));
  once(countedIn(reply).map(item => item.episode_id));
  once(countedIn(reply).flatMap(item => item.evidence.map((proof: Json) => proof.id)));
});

test('C3: the counts of those short of proof take no episode twice', t => {
  const f = space(t);
  const intent = 'publicar la web de muestra';
  // Three accounts of one intent and one operation are one repetition short of proof, not two.
  for (const _ of [1, 2, 3]) f.failed({intent, evidence: undefined});
  assert.deepEqual([f.look().short_of_proof, f.look().repeated_operations], [1, undefined]);
  // With three cases of the operation told in other words, the operation repeats and the accounts are no second count.
  const g = space(t);
  for (const _ of [1, 2, 3]) g.failed({intent, evidence: undefined});
  for (const _ of [1, 2, 3]) g.failed();
  const reply = g.look();
  assert.deepEqual([reply.short_of_proof, reply.repeated, reply.repeated_operations[0].cases, reply.repeated_operations[0].told], [0, [], 3, 3]);
});

test('C3: what was answered of an operation is not asked again without a new case', t => {
  const f = space(t);
  const ids = [f.failed(), f.failed(), f.failed()];
  f.suggest([f.claim(ids)]);
  assert.equal(f.look().repeated_operations[0].waiting.length, 1);
  f.answer(f.show(), 'reject');
  assert.deepEqual([f.look().repeated_operations, f.look().answered], [undefined, 1]);
  assert.equal(f.suggest([f.claim(ids)])[0]!.outcome, 'answered_before');
  // One more of the operation, in other words, is a new case.
  const more = f.failed();
  assert.equal(f.look().repeated_operations[0].cases, 4);
  assert.equal(f.suggest([f.claim([...ids, more])])[0]!.outcome, 'added');
});

test('C3: an older episode of the operation is on the card, so it does not bring back what was answered', t => {
  const f = space(t);
  const older = f.failed();
  const cited = f.failed();
  f.suggest([f.claim([cited])]);
  const {lesson} = f.show().cards[0];
  assert.deepEqual(lesson.ended_alike.map((item: Json) => item.episode_id), [older]);
  f.answer(f.show(), 'reject');
  assert.equal(f.suggest([f.claim([older])])[0]!.outcome, 'answered_before');
});

// A card shows, besides what its lesson cites, the rest of the intents and of the operations of those. The answer is about
// a group only if the lesson is: what was there for another reason was not asked about.
const WEB = 'publicar la web de muestra';
const OTHER = 'Avisar al equipo antes de publicar la web';

test('C3: an answer about one intent does not silence another that only shares its operation', t => {
  const f = space(t);
  const ids = [f.failed({intent: WEB}), f.failed({intent: WEB}), f.failed({intent: WEB})];
  const one = f.failed({intent: 'subir las fotos de muestra'});
  assert.deepEqual(f.look().repeated[0].episodes.map((item: Json) => item.episode_id), ids);
  f.suggest([f.claim([one])]);
  f.answer(f.show(), 'reject');
  const reply = f.look();
  assert.deepEqual([reply.answered, reply.repeated[0]?.episodes.map((item: Json) => item.episode_id)], [0, ids]);
});

test('C3: an answer about one class of result does not silence another of the same operation', t => {
  const f = space(t);
  const method = f.failed();
  for (const _ of [1, 2, 3]) f.failed({result_class: 'execution_failure'});
  f.suggest([f.claim([method])]);
  f.answer(f.show(), 'reject');
  const reply = f.look();
  assert.deepEqual([reply.answered, reply.repeated_operations?.[0].result_class, reply.repeated_operations?.[0].cases],
    [0, 'execution_failure', 3]);
});

test('C3: what one card showed for its operation is not spoken for by the intent of another card', t => {
  const f = space(t);
  const words = [f.failed({intent: WEB}), f.failed({intent: WEB}), f.failed({intent: WEB})];
  f.suggest([f.claim(words)]);
  f.answer(f.show(), 'reject');
  // A new case of that intent, and then a card of something else that shows it only for its operation.
  const later = f.failed({intent: WEB, operation_id: 'op-otra'});
  const one = f.failed({intent: 'subir las fotos de muestra', operation_id: 'op-otra'});
  f.suggest([f.claim([one], {statement: OTHER})]);
  f.answer(f.show(), 'reject');
  const reply = f.look();
  assert.deepEqual([reply.answered, reply.repeated[0]?.episodes.map((item: Json) => item.episode_id)], [0, [...words, later]]);
});

test('C3: a lesson that waits is said on the group of its class, not on another of the same operation', t => {
  const f = space(t);
  const method = f.failed();
  for (const _ of [1, 2, 3]) f.failed({result_class: 'execution_failure'});
  f.suggest([f.claim([method])]);
  assert.deepEqual(f.look().repeated_operations[0].waiting, []);
});

test('C2 C3: a blocked environment does not bring back a lesson, unless the lesson cites nothing but that', t => {
  const f = space(t);
  const ids = [f.failed(), f.failed(), f.failed()];
  f.suggest([f.claim(ids)]);
  f.answer(f.show(), 'reject');
  const blocked = f.failed({result_class: 'environment_block'});
  assert.equal(f.suggest([f.claim([...ids, blocked])])[0]!.outcome, 'answered_before');
  // A lesson about the block itself is asked again when it is blocked again.
  const g = space(t);
  const first = g.failed({result_class: 'environment_block'});
  g.suggest([g.claim([first])]);
  g.answer(g.show(), 'reject');
  const again = g.failed({result_class: 'environment_block'});
  assert.equal(g.suggest([g.claim([first, again])])[0]!.outcome, 'added');
});

// ── C4: files made before ──────────────────────────────────────────────────

// The file that main's code wrote, bound to the database of this test.
function before(t: TestContext) {
  const f = space(t);
  const db = new DatabaseSync(f.file);
  db.exec(golden('episodes.sql'));
  db.prepare('INSERT INTO binding VALUES(1, ?)').run(realpathSync(f.database));
  db.close();
  chmodSync(f.file, 0o600);
  const inputs = JSON.parse(golden('inputs.json')) as Array<{input: Json; episode_id: string}>;
  const version = () => {
    const db = new DatabaseSync(f.file, {readOnly: true});
    try { return Number(db.prepare('PRAGMA user_version').get()!.user_version); } finally { db.close(); }
  };
  const same = () => {
    assert.equal(ok(f.order('list')), golden('list.json'));
    assert.equal(ok(f.order('show', [inputs[0]!.episode_id])), golden('show.json'));
    for (const [name, flags] of [['look.json', ['--json']], ['look.txt', []]] as const) {
      assert.equal(ok(f.cli(['lessons', 'look', f.scopePath, f.database, f.proposals, f.file, ...flags])), golden(name));
    }
  };
  return {...f, inputs, version, same};
}

test('C1 C4: a file written before gives the same bytes, and its keys the same receipts', t => {
  const f = before(t);
  f.same();
  assert.equal(f.version(), 0);
  const bytes = readFileSync(f.file);
  for (const {input, episode_id} of f.inputs) assert.equal(JSON.parse(ok(f.order('record', [], input))).episode_id, episode_id);
  assert.deepEqual(readFileSync(f.file), bytes);
});

test('C4: a file written before takes an episode with the new fields and keeps the old ones as they were', t => {
  const f = before(t);
  // An episode without them leaves the number of the file as it was; the first with one raises it.
  f.episode();
  assert.equal(f.version(), 0);
  f.failed();
  assert.equal(f.version(), 1);
  const episodes = JSON.parse(ok(f.order('list'))).episodes;
  assert.deepEqual(episodes.slice(0, f.inputs.length), JSON.parse(golden('list.json')).episodes);
});

// A Cortex from before opens a new file and reads it: nothing of the shape it knows changed, only the number of the file
// and what is inside an episode.
test('C4: a file with the new fields has the tables of one written before', t => {
  const old = before(t);
  const f = space(t);
  f.failed(DONE);
  const shape = (file: string) => {
    const db = new DatabaseSync(file, {readOnly: true});
    try {
      return db.prepare('SELECT type, name, sql FROM sqlite_schema ORDER BY name').all()
        .map(row => [row.type, row.name, String(row.sql).replace(/\s+/g, ' ')]);
    } finally { db.close(); }
  };
  assert.deepEqual(shape(f.file), shape(old.file));
});

test('C4: a file of a later version is refused and left as it was', t => {
  const f = space(t);
  const id = f.failed();
  const db = new DatabaseSync(f.file);
  db.exec('PRAGMA user_version = 2');
  db.close();
  const bytes = readFileSync(f.file);
  for (const done of [f.order('list'), f.order('record', [], f.input()), f.order('forget', [id])]) {
    assert.equal(done.status, 1);
    assert.match(done.stderr, /EPISODE_STORE_NEWER/);
  }
  assert.deepEqual(readFileSync(f.file), bytes);
});

test('C4: a refused record raises no number', t => {
  const f = space(t);
  f.episode();
  assert.throws(() => f.episodes(store => store.record(scope, f.input(DONE)), {maxEpisodes: 1}), {code: 'LIMIT_EXCEEDED'});
  const db = new DatabaseSync(f.file, {readOnly: true});
  assert.equal(db.prepare('PRAGMA user_version').get()!.user_version, 0);
  db.close();
});

test('C4: a process killed before the commit leaves neither the episode nor the number', t => {
  const f = space(t);
  f.episode();
  const url = (file: string) => JSON.stringify(pathToFileURL(join(root, file)).href);
  const script = `
    const {EpisodeStore} = await import(${url('src/episode_store.ts')});
    const {Store} = await import(${url('src/store.ts')});
    const main = new Store(${JSON.stringify(f.database)}, true);
    const store = new EpisodeStore(${JSON.stringify(f.file)}, {mainPath: ${JSON.stringify(f.database)}, main});
    const {DatabaseSync} = await import('node:sqlite');
    const exec = DatabaseSync.prototype.exec;
    DatabaseSync.prototype.exec = function (sql) {
      if (sql === 'COMMIT' && this.prepare("SELECT 1 FROM sqlite_schema WHERE name='episodes'").get() &&
        this.prepare('SELECT 1 FROM episodes WHERE request_key=?').get('cut')) process.kill(process.pid, 'SIGKILL');
      return exec.call(this, sql);
    };
    store.record(${JSON.stringify(scope)}, {idempotency_key: 'cut', operation_id: 'op'});`;
  const killed = spawnSync(process.execPath, [...NODE_FLAGS, '--input-type=module', '-e', script], {encoding: 'utf8', timeout: HANG_MS});
  assert.equal(killed.signal, 'SIGKILL', killed.stderr);
  assert.equal(f.list().length, 1);
  const db = new DatabaseSync(f.file, {readOnly: true});
  assert.equal(db.prepare('PRAGMA user_version').get()!.user_version, 0);
  db.close();
});

// ── C5: what was withdrawn or forgotten ────────────────────────────────────

const MARKER = 'zurcidora-esmeralda-7731';
const FREE_TEXT = ['idempotency_key', 'intent', 'reporter', 'observed', 'uncertainty', 'project', 'operation_id', 'step_id',
  'method_id', 'method_edition'];
// A field that is added to an episode has to be here, as free text or as one that cannot hold a text.
test('C5: every field of an episode is of the walk below or cannot hold the text of anyone', () => {
  const closed = ['evidence', 'verdict', 'date', 'notes', 'result_class'];
  assert.deepEqual([...INPUT_KEYS].sort(), [...FREE_TEXT, ...closed].sort());
});

// A way of reading the episode file that is added has to be walked below, and this turns red until it is said here.
test('C5: the file of episodes is read by these methods and no other', () => {
  const known = ['constructor', 'close', 'withdrawn', 'rows', 'lessonRows', 'unheld', 'fallen', 'remove', 'transaction', 'purge', 'clean',
    'compact', 'record', 'views', 'shown', 'list', 'lessons', 'addLesson', 'show', 'forget'];
  assert.deepEqual(Object.getOwnPropertyNames(EpisodeStore.prototype).sort(), known.sort());
});

// Every way out of an episode. A way out that is added goes here.
const OUTPUTS: Record<string, (f: Space, talk: Awaited<ReturnType<typeof conversation>>, id: string) => Promise<string> | string> = {
  'episodes list': f => f.order('list').stdout,
  'episodes show': (f, _talk, id) => { const done = f.order('show', [id]); return done.stdout + done.stderr; },
  'lessons look': f => f.cli(['lessons', 'look', f.scopePath, f.database, f.proposals, f.file]).stdout,
  'lessons look --json': f => f.cli(['lessons', 'look', f.scopePath, f.database, f.proposals, f.file, '--json']).stdout,
  'lessons propose': (f, _talk, id) => {
    const done = f.cli(['lessons', 'propose', f.scopePath, f.database, f.proposals, f.file],
      {proposed_by: 'person', lessons: [f.claim([id], {statement: 'Otra frase inventada'})]});
    return done.stdout + done.stderr;
  },
  'ordenar ver': f => f.cli(['ordenar', 'ver', f.scopePath, f.database, f.proposals, 'lesson']).stdout,
  'ordenar ver --json': f => f.cli(['ordenar', 'ver', f.scopePath, f.database, f.proposals, 'lesson', '--json']).stdout,
  'cortex_tidy_batch': async (_f, talk) => JSON.stringify(await talk.raw('cortex_tidy_batch', {kind: 'lesson'})),
  'the form of cortex_tidy_ask': async (_f, talk) => {
    const {batch} = await talk.call('cortex_tidy_batch', {kind: 'lesson'});
    if (batch === null) return '';
    const {kind, skip, batch_hash} = batch;
    const reply = await talk.raw('cortex_tidy_ask', {kind, skip, batch_hash});
    return JSON.stringify([reply, talk.asked]);
  },
  export: f => f.cli(['export', f.scopePath, f.database], {history: true}).stdout,
};

for (const field of FREE_TEXT.filter(name => !['idempotency_key', 'intent', 'observed', 'project'].includes(name))) {
  for (const how of ['withdrawn', 'forgotten'] as const) {
    test(`C5: an episode whose ${field} is ${how} comes out by no way`, {timeout: HANG_MS}, async t => {
      const f = space(t);
      // Only a withdrawal needs the note: a forgotten episode leaves no other place with its words.
      const note = how === 'withdrawn' ? f.seed('own', MARKER) : '';
      const held = {operation_id: 'op-publicar', step_id: 'paso-3', method_id: 'metodo-a', method_edition: '2',
        result_class: 'method_failure', [field]: MARKER};
      const ids = [f.episode(held), f.failed(), f.failed()];
      f.suggest([f.claim(ids)]);
      // The person reads every form and answers none.
      const talk = await conversation(t, f, {flags: ['--form', '--tidy'], person: READS});
      // It is there before: the walk would pass over an empty memory.
      assert.match(await OUTPUTS['episodes list']!(f, talk, ids[0]!), new RegExp(MARKER));
      // Who reports is not on the cards of the conversation.
      if (field !== 'reporter') assert.match(await OUTPUTS['cortex_tidy_batch']!(f, talk, ids[0]!), new RegExp(MARKER));
      if (how === 'withdrawn') {
        f.main(store => store.execute(scope, 'revoke', {record_id: note, expected_version: 1, reason: 'inventado', idempotency_key: 'rv'}));
      } else {
        ok(f.order('forget', [ids[0]!]));
      }
      // The forms asked before hold what was there then.
      talk.asked.length = 0;
      for (const [name, output] of Object.entries(OUTPUTS)) {
        assert.ok(!(await output(f, talk, ids[how === 'forgotten' ? 1 : 0]!)).includes(MARKER), name);
      }
    });
  }
}

test('C5: a withdrawn text is not recorded in any of the new fields', t => {
  const f = space(t);
  const note = f.seed('own', MARKER);
  f.main(store => store.execute(scope, 'revoke', {record_id: note, expected_version: 1, reason: 'inventado', idempotency_key: 'rv'}));
  for (const name of ['operation_id', 'step_id', 'method_id', 'method_edition']) {
    assert.throws(() => f.episode({operation_id: 'op', method_id: 'm', [name]: MARKER}), {code: 'WITHDRAWN_BEFORE'}, name);
  }
});

test('C5: a number as an edition does not take with it a lesson that says that number', t => {
  const f = space(t);
  const ids = [f.failed({method_id: 'm', method_edition: '9'}), f.failed()];
  f.suggest([f.claim(ids, {statement: 'Esperar 9 minutos antes de publicar'})]);
  ok(f.order('forget', [ids[0]!]));
  assert.equal(f.show().cards.length, 1);
});

test('C5: an identifier without a word in it, if it is not very short, takes the lesson that says it', t => {
  const f = space(t);
  const ids = [f.failed({method_id: '7731-42'}), f.failed()];
  f.suggest([f.claim(ids, {statement: 'No usar 7731-42 al publicar'})]);
  ok(f.order('forget', [ids[0]!]));
  assert.equal(f.show().cards.length, 0);
});

test('C5: a copy of the episode file has the fields, and no export of the memory has them', t => {
  const f = space(t);
  f.failed(DONE);
  const copy = join(f.dir, 'copy.db');
  copyFileSync(f.file, copy);
  chmodSync(copy, 0o600);
  assert.equal(ok(f.cli(['episodes', 'list', f.scopePath, f.database, copy])), ok(f.order('list')));
  const exported = ok(f.cli(['export', f.scopePath, f.database], {history: true}));
  for (const value of ['op-publicar', 'metodo-a', 'method_failure']) assert.ok(!exported.includes(value), value);
});

// ── C6: the same by the terminal and over MCP ──────────────────────────────

test('C6: the card of a lesson has the same fields in the terminal and over MCP', {timeout: HANG_MS}, async t => {
  const f = space(t);
  const ids = [f.failed(DONE), f.failed({...DONE, result_class: 'environment_block'}), f.failed()];
  f.suggest([f.claim(ids)]);
  const shown = JSON.parse(ok(f.cli(['ordenar', 'ver', f.scopePath, f.database, f.proposals, 'lesson', '--json'])));
  const terminal = shown.cards[0].lesson;
  const talk = await conversation(t, f, {flags: ['--tidy']});
  const given = (await talk.batch('lesson')).cards[0].lesson;
  const fields = (item: Json, prefix: string) => Object.fromEntries(FIELDS.flatMap(name => {
    const value = item[name === 'result_class' ? name : prefix + name];
    return value === undefined ? [] : [[name, value]];
  }));
  const overMcp = new Map<string, Json>(given.episodes.map((item: Json) => [item.episode_id, fields(item, 'untrusted_')]));
  for (const item of terminal.episodes) assert.deepEqual(overMcp.get(item.episode_id), only(item));
  assert.deepEqual([given.cases, given.blocked], [terminal.cases, terminal.blocked]);
  assert.deepEqual([terminal.cases, terminal.blocked], [2, 1]);
  const text = ok(f.cli(['ordenar', 'ver', f.scopePath, f.database, f.proposals, 'lesson']));
  const person = await conversation(t, f, {flags: ['--form', '--tidy'], person: READS});
  await person.ask('lesson');
  for (const words of ['op-publicar', 'paso-3', 'metodo-a', 'bloqueo del entorno', 'fallo del método', 'no cuenta']) {
    assert.match(text, new RegExp(words), words);
    assert.match(JSON.stringify(person.asked), new RegExp(words), words);
  }
});

test('C6: a card of episodes without the fields is the one of before', {timeout: HANG_MS}, async t => {
  const f = space(t);
  f.suggest([f.claim([f.episode(), f.episode()])]);
  const talk = await conversation(t, f, {flags: ['--tidy']});
  const given = (await talk.batch('lesson')).cards[0].lesson;
  assert.equal('blocked' in given, false);
  assert.equal('blocked' in f.show().cards[0].lesson, false);
  assert.deepEqual(Object.keys(given.episodes[0]),
    ['held_as', 'episode_id', 'verdict', 'basis', 'date', 'untrusted_observed', 'untrusted_uncertainty']);
});

// ── An answer is about one group, known by its whole key ───────────────────

// An episode of the table: intent, class of the operation (none: an episode without the fields of the annex) and more.
const method = (intent: string, more: Json = {}): Json => ({intent, operation_id: 'op-publicar', result_class: 'method_failure', ...more});
const execution = (intent: string): Json => method(intent, {result_class: 'execution_failure'});
const old = (intent: string, more: Json = {}): Json => ({intent, ...more});
const run = (id: string): Json => ({evidence: [{kind: 'run', id}]});
const told = {evidence: undefined};
const [A, B, C, D] = ['preparar las fotos', 'subir el texto', 'avisar al equipo', 'revisar los enlaces'];
const three = (make: (intent: string) => Json, intent: string) => [make(intent), make(intent), make(intent)];

// What is listed, each group by the places of its episodes in the row, and how many are answered.
type Listed = {intents?: number[][]; operations?: number[][]; answered?: number; short?: number};
type Row = {name: string; episodes: Json[]; cite: number[]; before: Listed; after: Listed; reply?: string; forget?: number[]; then?: Json[]};

const ANSWERS: Row[] = [
  {name: 'same intents with two classes: a no about one class leaves the other',
    episodes: [execution(A), execution(B), execution(C), method(A), method(B), method(C)], cite: [0, 1, 2],
    before: {operations: [[0, 1, 2], [3, 4, 5]]}, after: {operations: [[3, 4, 5]], answered: 1}},
  {name: 'one intent with two classes is one group, and one answer',
    episodes: [...three(execution, A), ...three(method, A)], cite: [0, 1, 2],
    before: {intents: [[0, 1, 2, 3, 4, 5]]}, after: {answered: 1}},
  {name: 'one operation with two intents that repeat: a no about one leaves the other',
    episodes: [...three(method, A), ...three(method, B)], cite: [0, 1, 2],
    before: {intents: [[0, 1, 2], [3, 4, 5]]}, after: {intents: [[3, 4, 5]], answered: 1}},
  {name: 'a no about an intent leaves the group of the operation told in other words',
    episodes: [...three(method, A), method(B), method(C), method(D)], cite: [0, 1, 2],
    before: {intents: [[0, 1, 2]], operations: [[3, 4, 5]]}, after: {operations: [[3, 4, 5]], answered: 1}},
  {name: 'a no about the operation leaves the intent',
    episodes: [...three(method, A), method(B), method(C), method(D)], cite: [3, 4, 5],
    before: {intents: [[0, 1, 2]], operations: [[3, 4, 5]]}, after: {intents: [[0, 1, 2]], answered: 1}},
  {name: 'a card that cites words of two intents is about their operation, not about either intent',
    episodes: [...three(method, A), method(B), method(C), method(D)], cite: [0, 3, 4],
    before: {intents: [[0, 1, 2]], operations: [[3, 4, 5]]}, after: {intents: [[0, 1, 2]], answered: 1}},
  {name: 'with old episodes: a no about their intent leaves the operation',
    episodes: [...three(old, A), method(B), method(C), method(D)], cite: [0, 1, 2],
    before: {intents: [[0, 1, 2]], operations: [[3, 4, 5]]}, after: {operations: [[3, 4, 5]], answered: 1}},
  {name: 'with old episodes: a no about the operation leaves their intent',
    episodes: [...three(old, A), method(B), method(C), method(D)], cite: [3, 4, 5],
    before: {intents: [[0, 1, 2]], operations: [[3, 4, 5]]}, after: {intents: [[0, 1, 2]], answered: 1}},
  {name: 'old episodes of two intents cited by one lesson answer for both, as before',
    episodes: [...three(old, A), ...three(old, B)], cite: [0, 3],
    before: {intents: [[0, 1, 2], [3, 4, 5]]}, after: {answered: 2}},
  {name: 'two intents that tell the same runs are still two groups',
    episodes: [A, B].flatMap(intent => ['x', 'y', 'z'].map(id => old(intent, run(id)))), cite: [0, 1, 2],
    before: {intents: [[0, 1, 2], [3, 4, 5]]}, after: {intents: [[3, 4, 5]], answered: 1}},
  {name: 'what a card showed of another intent for its operation does not answer for it, though they tell the same runs',
    episodes: [A, B].flatMap(intent => ['x', 'y', 'z'].map(id => method(intent, run(id)))), cite: [0, 1, 2],
    before: {intents: [[0, 1, 2], [3, 4, 5]]}, after: {intents: [[3, 4, 5]], answered: 1}},
  {name: 'a proof that a card showed only of another intent does not make a later episode answered',
    episodes: [...['a', 'b', 'c'].map(id => method(A, run(id))), ...['x', 'y', 'z'].map(id => method(B, run(id)))], cite: [0, 1, 2],
    then: [method(A, run('x'))], before: {intents: [[0, 1, 2], [3, 4, 5]]}, after: {intents: [[0, 1, 2, 6], [3, 4, 5]]}},
  {name: 'an intent short of proof takes nothing from the group of the operation, answered or not',
    episodes: [method(A), method(A), method(A, told), method(B)], cite: [0, 1, 2],
    before: {operations: [[0, 1, 2, 3]]}, after: {operations: [[0, 1, 2, 3]]}},
  {name: 'an intent short of proof that was answered is counted once as answered',
    episodes: [method(A), method(A), method(A, told)], cite: [0, 1, 2],
    before: {short: 1}, after: {answered: 1}},
  {name: 'putting a card off answers nothing',
    episodes: [method(A), method(B), method(C)], cite: [0, 1, 2], reply: 'later',
    before: {operations: [[0, 1, 2]]}, after: {operations: [[0, 1, 2]]}},
  {name: 'a yes answers the same group as a no, and no other',
    episodes: [execution(A), execution(B), execution(C), method(A), method(B), method(C)], cite: [0, 1, 2], reply: 'approve',
    before: {operations: [[0, 1, 2], [3, 4, 5]]}, after: {operations: [[3, 4, 5]], answered: 1}},
  {name: 'when some cited are forgotten, a card of an operation does not turn into one of the intent that is left',
    episodes: [method(A), method(B), method(C), old(C), old(C)], cite: [0, 1, 2], forget: [0, 1],
    before: {intents: [[2, 3, 4]]}, after: {intents: [[2, 3, 4]]}},
  {name: 'when a cited old episode is forgotten its intent stays answered, as before',
    episodes: [...three(old, A), old(A)], cite: [0, 1], forget: [0],
    before: {intents: [[0, 1, 2, 3]]}, after: {answered: 1}},
  {name: 'a lesson that is gone with its old episodes leaves their intent answered, as before',
    episodes: [...three(old, A), old(A)], cite: [0], forget: [0],
    before: {intents: [[0, 1, 2, 3]]}, after: {answered: 1}},
  {name: 'a lesson that is gone does not answer for an intent when its card showed an operation',
    episodes: [method(A), method(B), method(C), ...three(old, C), method(D)], cite: [0, 1, 2], forget: [0, 1, 2],
    before: {intents: [[2, 3, 4, 5]], operations: [[0, 1, 6]]}, after: {intents: [[3, 4, 5]]}},
];

for (const row of ANSWERS) {
  test(`R2: ${row.name}`, t => {
    const f = space(t);
    const ids = row.episodes.map(more => f.episode(more));
    const listed = (): Required<Listed> => {
      const reply = f.look();
      const places = (groups: Json[] = []) => groups.map(group => group.episodes.map((item: Json) => ids.indexOf(item.episode_id)));
      return {intents: places(reply.repeated), operations: places(reply.repeated_operations), answered: reply.answered,
        short: reply.short_of_proof};
    };
    const expected = (more: Listed): Required<Listed> => ({intents: [], operations: [], answered: 0, short: 0, ...more});
    assert.deepEqual(listed(), expected(row.before), 'before the answer');
    f.suggest([f.claim(row.cite.map(at => ids[at]!))]);
    f.answer(f.show(), row.reply ?? 'reject');
    for (const at of row.forget ?? []) f.episodes(store => store.forget(scope, ids[at]!));
    for (const more of row.then ?? []) ids.push(f.episode(more));
    assert.deepEqual(listed(), expected(row.after), 'after the answer');
  });
}
