import { HANG_MS } from './support/hang.ts';
// SC-004 annex A1 (PROPOSED): candidate lessons. What happened gives a proposal that waits in the tidy tray, and nothing answers
// with it before a person says yes. Invented data only.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, readFileSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test, type TestContext } from 'node:test';
import { EpisodeStore } from '../src/episode_store.ts';
import { Store } from '../src/store.ts';
import { applyBatch, showBatch, undo } from '../src/tidy_apply.ts';
import { TidyStore } from '../src/tidy_store.ts';
import { NODE_FLAGS, OBSERVED, proposalsFixture, root, scope, type Json } from './support/proposals.ts';

const MARKER = 'zurcidora-esmeralda-7731';
const INTENT = 'publicar la web de muestra';
const run = (id: string) => [{kind: 'run', id}];

// Loaded by each test, so that each one says by itself what is missing.
const lessonsModule = () => import(new URL('../src/lessons.ts', import.meta.url).href) as Promise<any>;

async function space(t: TestContext) {
  const f = proposalsFixture(t);
  const {lessonReader, look, propose} = await lessonsModule();
  const file = join(f.dir, 'episodes.db');
  let keys = 0;
  const episodes = <T>(use: (store: EpisodeStore) => T): T => {
    const main = new Store(f.database, true);
    try {
      const store = new EpisodeStore(file, {mainPath: f.database, main, create: true});
      try { return use(store); } finally { store.close(); }
    } finally { main.close(); }
  };
  const open = <T>(use: (tray: TidyStore, main: Store) => T, options: Json = {lessons: lessonReader(f.database)}): T => {
    const tray = new TidyStore(f.proposals, {mainPath: f.database, ...options});
    try {
      const main = new Store(f.database);
      try { return use(tray, main); } finally { main.close(); }
    } finally { tray.close(); }
  };
  const paths = {database: f.database, episodes: file};
  const episode = (more: Json = {}): string => episodes(store => store.record(scope, {idempotency_key: `e${++keys}`, intent: INTENT,
    observed: `paró en el paso ${keys}`, verdict: 'bad', project: 'muestra', date: OBSERVED, evidence: run(`r-${keys}`), ...more})).episode_id;
  const suggest = (claims: Json[], by: unknown = 'person'): Json[] => open((tray, main) => propose(tray, main, scope, paths, {proposed_by: by, lessons: claims}).lessons);
  const show = (): Json => open((tray, main) => showBatch(tray, main, scope, 'lesson'));
  const answer = (shown: Json, pick: (card: Json) => string): Json => open((tray, main) => applyBatch(tray, main, scope, order(shown, pick)));
  const summary = (options?: Json): Json => open((tray, main) => tray.summary(main, scope), options);
  const look_ = (min?: number): Json => open((tray, main) => look(tray, main, scope, paths, min));
  const undoing = (id: string, yes = true): Json => open((tray, main) => undo(tray, main, scope, id, yes));
  const forget = (id: string) => episodes(store => store.forget(scope, id));
  const revoke = (id: string) => f.main(store => store.execute(scope, 'revoke',
    {record_id: id, expected_version: 1, reason: 'sintético', idempotency_key: `rv-${id}`}));
  const status = (id: string) => f.main(store => (store.reader(scope).batch({schema_version: 1,
    steps: [{op: 'get', record_ids: [id]}]}) as {steps: Json[]}).steps[0].records[0].status);
  const command = (name: string, verb: string, args: string[], input?: unknown) => spawnSync(process.execPath,
    [...NODE_FLAGS, 'src/cli.ts', name, verb, f.scopePath, f.database, f.proposals, ...args],
    {cwd: root, encoding: 'utf8', timeout: HANG_MS, input: input === undefined ? '' : JSON.stringify(input)});
  return {...f, file, paths, open, episodes, episode, suggest, show, answer, summary, look: look_, undoing, forget, revoke, status, command};
}
type Space = Awaited<ReturnType<typeof space>>;

const claim = (episodes: string[], more: Json = {}): Json => ({statement: 'Vaciar la caché antes de publicar la web',
  applies_when: 'la publicación para en el paso de las imágenes', not_when: 'se publica desde una copia nueva', episodes, ...more});
const order = (shown: Json, pick: (card: Json) => string): Json => ({schema_version: 1, kind: shown.kind, batch_hash: shown.batch_hash,
  cards: shown.cards.map((card: Json) => ({proposal_id: card.proposal_id, card_hash: card.card_hash, answer: pick(card)}))});
const yes = () => 'approve';
const no = () => 'reject';
const outcomes = (reply: Json) => reply.cards.map((card: Json) => card.code ?? card.outcome);
const said = (items: Json[]) => items.map(item => item.outcome);
const holds = (path: string, text: string) => readFileSync(path).includes(Buffer.from(text, 'utf8'));
// Approves the only lesson that waits and gives the note it became.
const approved = (f: Space): string => {
  assert.deepEqual(outcomes(f.answer(f.show(), yes)), ['applied']);
  return f.summary().batches[0].cards[0].record_ids[0];
};

function everyRead(f: Space, ids: string[]) {
  const store = new Store(f.database, true);
  try {
    return JSON.stringify([store.execute(scope, 'export', {history: true}), store.execute(scope, 'status', {}),
      ...['caché', 'publicar', MARKER].flatMap(query => [store.execute(scope, 'search', {query, limit: 50}), store.execute(scope, 'find', {query, limit: 50})]),
      store.reader(scope).batch({schema_version: 1, steps: [{op: 'list', limit: 50, text: true}, {op: 'get', record_ids: ids}]})]);
  } finally { store.close(); }
}

// ── C1: one statement, when it holds, when it does not, and its episodes ───

test('C1: a candidate has one short statement, both whens, a project and at least one episode', async t => {
  const f = await space(t);
  const id = f.episode();
  const other = f.episode({project: 'otro'});
  const good = claim([id]);
  const wrong: Json[] = [{...good, applies_when: undefined}, {...good, not_when: undefined}, {...good, statement: undefined}, {...good, episodes: []},
    {...good, episodes: undefined}, {...good, episodes: [id, id]}, {...good, episodes: [id, other]}, {...good, project: 'otro'}, {...good, statement: 'x'.repeat(201)},
    {...good, statement: 'Una línea\ny otra'}, {...good, applies_when: 'Una línea\u2028y otra'}, {...good, not_when: 'x'.repeat(201)},
    {...good, statement: 'Vaciar la caché. Publicar de noche.'}, {...good, statement: ' '}, {...good, kind: 'permission'}, {...good, answer: 'approve'}];
  for (const item of wrong) assert.throws(() => f.suggest([good, item]), {code: 'INVALID_INPUT'}, JSON.stringify(item));
  assert.throws(() => f.suggest([]), {code: 'INVALID_INPUT'});
  assert.throws(() => f.suggest([good], 'una frase cualquiera'), {code: 'INVALID_INPUT'});
  assert.throws(() => f.suggest([claim(['absent'])]), {code: 'NOT_FOUND'});
  assert.equal(f.summary().waiting, 0);
  assert.deepEqual(said(f.suggest([good], {model: 'invented-model:1'})), ['added']);
  const [card] = f.show().cards;
  assert.deepEqual([card.kind, card.lesson.statement, card.lesson.applies_when, card.lesson.not_when, card.lesson.project, card.said_by],
    ['lesson', good.statement, good.applies_when, good.not_when, 'muestra', {source: 'model', model: 'invented-model:1'}]);
  assert.deepEqual(card.lesson.episodes.map((item: Json) => item.episode_id), [id]);
});

test('C1: a when that is not known is written so, and the card points it out', async t => {
  const f = await space(t);
  f.suggest([claim([f.episode()], {not_when: 'unknown'})]);
  const [card] = f.show().cards;
  assert.equal(card.lesson.not_when, null);
  assert.match(card.lesson.text, /No se aplica cuando: no se conoce/);
  assert.match(f.command('ordenar', 'ver', ['lesson']).stdout, /ATENCIÓN: no se conoce cuándo no se aplica/);
});

test('C1: a when that is said not to be known in other words is pointed out too, and a statement has to say something', async t => {
  const f = await space(t);
  const id = f.episode();
  const ways = ['Unknown', ' UNKNOWN. ', 'no se conoce', 'No se conoce.', 'desconocido', 'No se sabe'];
  f.suggest(ways.map((way, i) => claim([id], {statement: `Publicar con la red número ${i}`, applies_when: way, not_when: way})));
  const {cards} = f.show();
  assert.deepEqual(cards.map((card: Json) => [card.lesson.applies_when, card.lesson.not_when]), ways.map(() => [null, null]));
  assert.equal(f.command('ordenar', 'ver', ['lesson']).stdout.match(/ATENCIÓN: no se conoce cuándo se aplica ni cuándo no se aplica/g)?.length, ways.length);
  // One that says more than that is the answer of who proposes.
  f.suggest([claim([id], {not_when: 'no se conoce la red'})]);
  assert.equal(f.show().cards.at(-1).lesson.not_when, 'no se conoce la red');
  for (const statement of ['unknown', 'No se conoce.']) assert.throws(() => f.suggest([claim([id], {statement})]), {code: 'INVALID_INPUT'}, statement);
});

test('C1: two sentences are refused however they are joined, and an abbreviation does not end one', async t => {
  const f = await space(t);
  const id = f.episode();
  for (const statement of ['Vaciar la caché; publicar de noche', 'Vaciar la caché. publicar de noche', 'Usar la v2. Avisar', '¿Falla la caché? vaciarla',
    'Vaciar la caché. Publicar de noche']) assert.throws(() => f.suggest([claim([id], {statement})]), {code: 'INVALID_INPUT'}, statement);
  const single = ['Avisar a la Sra. Inventada antes de publicar', 'Esperar aprox. diez minutos antes de publicar', 'Vaciar imágenes, estilos, etc. antes de publicar',
    'Usar la versión 2.1 de la web', 'Esperar… y publicar', '1. Vaciar la caché', 'Revisar p. ej. la caché', 'Publicar con la opción "¡ya!" puesta'];
  assert.deepEqual(said(f.suggest(single.map(statement => claim([id], {statement})))), single.map(() => 'added'));
});

test('C1: several statements are several cards, and rejecting one leaves the others', async t => {
  const f = await space(t);
  const id = f.episode();
  const statements = ['Vaciar la caché antes de publicar', 'Publicar con la red por cable', 'Avisar antes de publicar'];
  assert.deepEqual(said(f.suggest(statements.map(statement => claim([id], {statement})))), ['added', 'added', 'added']);
  const shown = f.show();
  assert.equal(shown.cards.length, 3);
  assert.deepEqual(outcomes(f.answer(shown, card => card.lesson.statement === statements[1] ? 'reject' : 'later')), ['waiting', 'recorded', 'waiting']);
  assert.deepEqual(f.show().cards.map((card: Json) => [card.lesson.statement, card.card_hash]),
    [0, 2].map(i => [statements[i], shown.cards[i].card_hash]));
});

// ── C2: the text lives with the episodes, and the yes is tied to what was seen ──

test('C2: the tray keeps the reference only, and while it waits no read of Cortex changes a byte', async t => {
  const f = await space(t);
  const note = f.seed('own', 'La caché de la web se publica los martes.');
  const id = f.episode();
  const before = [everyRead(f, [note]), readFileSync(f.database)];
  f.suggest([claim([id], {statement: `Vaciar la caché ${MARKER}`})]);
  const shown = f.show();
  f.summary();
  f.look();
  assert.deepEqual([everyRead(f, [note]), readFileSync(f.database)], before);
  assert.ok(holds(f.file, MARKER));
  for (const secret of [MARKER, shown.batch_hash, shown.cards[0].card_hash]) assert.ok(!holds(f.proposals, secret));
});

test('C2: the card has the very text that is saved, and a yes to another card is not applied', async t => {
  const f = await space(t);
  const ids = [f.episode(), f.episode()];
  f.suggest([claim(ids)]);
  const shown = f.show();
  // Something else happened in the meantime, and then one of its episodes is forgotten.
  f.episode({verdict: 'good'});
  assert.deepEqual(outcomes(f.answer(shown, yes)), ['HASH_MISMATCH']);
  const again = f.show();
  f.forget(ids[0]);
  assert.deepEqual(outcomes(f.answer(again, yes)), ['HASH_MISMATCH']);
  assert.deepEqual(outcomes(f.answer(again, no)), ['HASH_MISMATCH']);
  assert.equal(f.records().length, 0);
  const last = f.show();
  const note = approved(f);
  assert.deepEqual(f.records().map(item => [item.id ?? item.record_id, item.text]), [[note, last.cards[0].lesson.text]]);
  assert.equal(last.cards[0].lesson.text, 'Vaciar la caché antes de publicar la web\n' +
    'Se aplica cuando: la publicación para en el paso de las imágenes\nNo se aplica cuando: se publica desde una copia nueva');
});

// ── C3: approving, rejecting and undoing ───────────────────────────────────

test('C3: approved, it is an ordinary note with its door, its project and the episodes it comes from', async t => {
  const f = await space(t);
  const ids = [f.episode(), f.episode({date: '2026-12-21T09:00:00Z'})];
  f.suggest([claim(ids)]);
  const shown = f.show();
  const sent = order(shown, yes);
  const apply = () => f.open((tray, main) => applyBatch(tray, main, scope, sent, 'form'));
  assert.deepEqual(outcomes(apply()), ['applied']);
  assert.deepEqual(outcomes(apply()), ['already']);
  const [record, ...more] = f.records();
  assert.equal(more.length, 0);
  assert.deepEqual([record.entered_via, record.project, record.principal, record.observed_at],
    ['form', 'muestra', scope.principal, '2026-12-21T09:00:00.000Z']);
  for (const id of ids) assert.ok(record.source_ref.includes(id));
  assert.equal(record.source_ref, shown.cards[0].lesson.source_ref);
  // It answers as any other note.
  const found = f.main(store => store.execute(scope, 'search', {query: 'caché', limit: 5})) as Json;
  assert.equal(found.hits.length, 1);
  assert.equal(f.summary().waiting, 0);
});

test('C3: a no changes no note, and undoing a yes stops using it, in a way that can be reversed', async t => {
  const f = await space(t);
  const id = f.episode();
  const own = f.seed('own', 'Nota inventada.');
  f.suggest([claim([id])]);
  const before = everyRead(f, [own]);
  assert.deepEqual(outcomes(f.answer(f.show(), no)), ['recorded']);
  assert.equal(everyRead(f, [own]), before);

  f.suggest([claim([id], {statement: 'Publicar con la red por cable'})]);
  const note = approved(f);
  const {batch_id} = f.summary().batches[0];
  assert.deepEqual(outcomes(f.undoing(batch_id, false)), ['would_undo']);
  assert.equal(f.status(note), 'current');
  const undone = f.undoing(batch_id);
  assert.deepEqual([outcomes(undone), undone.cards[0].notes.map((item: Json) => item.record_id)], [['undone'], [note]]);
  assert.equal(f.status(note), 'set_aside');
  assert.deepEqual(outcomes(f.undoing(batch_id)), ['already_undone']);
  f.main(store => store.setAside(scope, 'recover', {record_id: note, expected_version: 1}, true));
  assert.equal(f.status(note), 'current');
});

test('C3: undoing says what became of the note when it is not the one that was approved', async t => {
  const f = await space(t);
  const id = f.episode();
  f.suggest([claim([id])]);
  const note = approved(f);
  const card = f.summary().batches[0].cards[0].proposal_id;
  const {proposal_id, payload_hash} = f.queue(store => store.create(scope, 'correct', {record_id: note, expected_version: 1, text: 'Lección corregida.',
    reason: 'sintético', provenance: {source_ref: 'fixture:c', observed_at: OBSERVED}, idempotency_key: 'c'}));
  const next = f.main(main => f.queue(store => store.accept(proposal_id, payload_hash, scope, {main, identityExpired: () => false}))).applied!.record_id;
  const reply = f.undoing(card);
  assert.deepEqual([outcomes(reply), reply.cards[0].now.text, f.status(next)], [['CHANGED_SINCE'], 'Lección corregida.', 'current']);
  f.revoke(next);
  const gone = f.undoing(card);
  assert.deepEqual([outcomes(gone), gone.cards[0].notes, gone.cards[0].now], [['WITHDRAWN'], [], null]);
});

test('C3: the checks of any accepted proposal: a note that says the same, or almost, stops it', async t => {
  const f = await space(t);
  f.suggest([claim([f.episode()])]);
  const {text} = f.show().cards[0].lesson;
  const same = f.main(store => store.execute(scope, 'observe', {source_ref: 'fixture:s', observed_at: OBSERVED, text, project: 'muestra', idempotency_key: 's'})) as Json;
  const reply = f.answer(f.show(), yes);
  assert.deepEqual([outcomes(reply), reply.cards[0].changed], [['ALREADY_SAVED'], [{record_id: same.record_id, now: 'current'}]]);
  f.revoke(same.record_id);
  // The text was withdrawn: the candidate that has it goes too.
  assert.equal(f.summary().waiting, 0);

  f.suggest([claim([f.episode()], {statement: 'Publicar con la red por cable'})]);
  const second = f.show().cards[0].lesson.text;
  const near = f.seed('near', second.toUpperCase());
  const similar = f.answer(f.show(), yes);
  assert.deepEqual([outcomes(similar), similar.cards[0].changed], [['SIMILAR_NOTE'], [{record_id: near, now: 'current'}]]);
  assert.equal(f.summary().waiting, 1);
});

test('C3: after a cut between the database and the tray, the note is there once and can be undone', async t => {
  const f = await space(t);
  f.suggest([claim([f.episode()]), claim([f.episode()], {statement: 'Publicar con la red por cable'})]);
  const sent = order(f.show(), yes);
  // The tray stops after planning each answer, once the database has the note.
  const cut = f.open((tray, main) => {
    const answered = tray.answered.bind(tray);
    let left = 1;
    tray.answered = (...args) => { if (left-- > 0) throw new Error('synthetic cut'); return answered(...args); };
    assert.throws(() => applyBatch(tray, main, scope, sent), {code: 'UNAVAILABLE'});
    return main.execute(scope, 'export', {}) as Json;
  });
  assert.equal(cut.records.length, 1);
  assert.equal(f.summary().waiting, 1);
  const again = f.open((tray, main) => applyBatch(tray, main, scope, sent));
  assert.deepEqual(outcomes(again), ['already', 'applied']);
  assert.equal(f.records().length, 2);
  const {batches} = f.summary();
  assert.deepEqual(batches.map((batch: Json) => [batch.batch_id, batch.cards.length]), [[again.batch_id, 2]]);
  assert.deepEqual(outcomes(f.undoing(again.batch_id)), ['undone', 'undone']);
});

test('C3: undoing says which other notes stop being used with the lesson, before and after', async t => {
  const f = await space(t);
  f.suggest([claim([f.episode()])]);
  const note = approved(f);
  const below = f.seed('below', 'Derivada inventada.');
  const conclusion = (f.main(store => store.execute(scope, 'claim_add', {statement: 'Conclusión inventada.', idempotency_key: 'k',
    support: [{record_id: note, group: 'g'}, {record_id: below, derived_from: note}]})) as Json).claim_id;
  const {batch_id} = f.summary().batches[0];
  const preview = f.undoing(batch_id, false);
  assert.deepEqual([outcomes(preview), preview.cards[0].also_affected], [['would_undo'], [below]]);
  assert.deepEqual(preview.cards[0].also_claims, [conclusion]);
  assert.match(f.command('ordenar', 'deshacer', [batch_id]).stdout, new RegExp(`dejaría de usarse[^]*también[^]*${below}`));
  assert.equal(f.status(below), 'current');
  const undone = f.undoing(batch_id);
  assert.deepEqual([outcomes(undone), undone.cards[0].also_affected], [['undone'], [below]]);
  assert.equal(f.status(below), 'set_aside');
});

test('C3: one undone and recovered by hand is in use, and undoing does not say the contrary', async t => {
  const f = await space(t);
  f.suggest([claim([f.episode()])]);
  const note = approved(f);
  const {batch_id} = f.summary().batches[0];
  f.undoing(batch_id);
  f.main(store => store.setAside(scope, 'recover', {record_id: note, expected_version: 1}, true));
  for (const apply of [false, true]) {
    const reply = f.undoing(batch_id, apply);
    assert.deepEqual([outcomes(reply), reply.cards[0].now?.record_id, reply.cards[0].now?.state], [['CHANGED_SINCE'], note, 'current']);
  }
  assert.equal(f.status(note), 'current');
});

test('C3: a lesson that changes while its yes is being written is not saved', async t => {
  const f = await space(t);
  f.suggest([claim([f.episode()])]);
  const sent = order(f.show(), yes);
  const {lessonReader} = await lessonsModule();
  // The lesson changes between the first look of the write and the one inside it.
  let looks = 0;
  const reader = (main: Store, file: string, use: any, hold?: boolean) => lessonReader(f.database)(main, file, (held: any) => use((...asked: any[]) => {
    const found = held(...asked);
    return hold && ++looks === 2 ? new Map([...found].map(([id, lesson]: any) => [id, {...lesson, told: lesson.told + 1}])) : found;
  }), hold);
  const reply = f.open((tray, main) => applyBatch(tray, main, scope, sent), {lessons: reader});
  assert.deepEqual([looks, outcomes(reply), f.records().length], [2, ['HASH_MISMATCH'], 0]);
});

test('C3: nobody changes the episode file while a yes is being written', async t => {
  const f = await space(t);
  f.suggest([claim([f.episode()])]);
  const sent = order(f.show(), yes);
  const tried: string[] = [];
  f.open((tray, main) => {
    const accept = main.acceptProposal.bind(main);
    main.acceptProposal = (...args) => {
      const other = new DatabaseSync(f.file);
      try { other.exec('PRAGMA busy_timeout = 0; BEGIN IMMEDIATE; ROLLBACK'); tried.push('free'); } catch (error) { tried.push((error as Error).message); }
      other.close();
      return accept(...args);
    };
    assert.deepEqual(outcomes(applyBatch(tray, main, scope, sent)), ['applied']);
  });
  assert.equal(tried.length, 1);
  assert.match(tried[0], /locked/);
});

// ── C4: what repeats ───────────────────────────────────────────────────────

test('C4: look says what has repeated, from three on, and writes no lesson', async t => {
  const f = await space(t);
  f.episode();
  f.episode({intent: 'Publicar  la WEB de muestra'});
  assert.deepEqual(f.look().repeated, []);
  assert.equal(f.look(2).repeated.length, 1);
  f.episode();
  f.episode({project: 'otro'});
  f.episode({intent: 'ordenar las fotos'});
  f.episode({verdict: 'good'});
  f.episode({verdict: 'partial'});
  f.episode({intent: undefined});
  f.episode({intent: undefined});
  f.episode({intent: undefined});
  const {min, repeated} = f.look();
  assert.deepEqual([min, repeated.length, repeated[0].cases, repeated[0].told, repeated[0].project, repeated[0].episodes.length], [3, 1, 3, 0, 'muestra', 3]);
  assert.deepEqual([repeated[0].ended_otherwise.length, repeated[0].inconclusive.length], [1, 1]);
  assert.equal(f.summary().waiting, 0);
  assert.ok(f.look(4).repeated.length === 0);
  for (const wrong of [1, 0, 1.5, 101]) assert.throws(() => f.look(wrong), {code: 'INVALID_INPUT'});
  const said = f.command('lessons', 'look', [f.file]);
  assert.equal(said.status, 0, said.stderr);
  assert.match(said.stdout, /Esto se ha repetido/);
  assert.match(said.stdout, /paró en el paso 1/);
  assert.equal(JSON.parse(f.command('lessons', 'look', [f.file, '--min', '4', '--json']).stdout).repeated.length, 0);
});

test('C4: two episodes with the same proof count as one, and accounts without a proof apart', async t => {
  const f = await space(t);
  const sha256 = 'a'.repeat(64);
  f.episode({evidence: run('same')});
  f.episode({evidence: [...run('same'), {kind: 'exit_code', code: 1}]});
  f.episode({evidence: [{kind: 'file', name: 'one.log', sha256}]});
  f.episode({evidence: [{kind: 'file', name: 'two.log', sha256}]});
  for (let i = 0; i < 3; i++) f.episode({evidence: undefined});
  assert.deepEqual([f.look().repeated, f.look().short_of_proof], [[], 1]);
  const [group] = f.look(2).repeated;
  assert.deepEqual([group.cases, group.told, group.episodes.length], [2, 3, 7]);
});

test('C4: an exit code names no run, so two of them are told apart by their date', async t => {
  const f = await space(t);
  const evidence = [{kind: 'exit_code', code: 1}];
  f.episode({evidence});
  f.episode({evidence});
  assert.deepEqual(f.look(2).repeated, []);
  f.episode({evidence, date: '2026-12-21T09:00:00Z'});
  assert.equal(f.look(2).repeated[0].cases, 2);
  // Without a date it could be any of them.
  f.episode({evidence, date: undefined});
  assert.deepEqual(f.look(2).repeated, []);
});

// ── C5: the other side ─────────────────────────────────────────────────────

test('C5: the card shows what ended the other way and what is not conclusive, and never says it is proved', async t => {
  const f = await space(t);
  const bad = f.episode();
  const good = f.episode({verdict: 'good', observed: 'salió bien sin vaciar nada'});
  const partial = f.episode({verdict: 'partial'});
  const unknown = f.episode({verdict: undefined});
  const alike = f.episode();
  f.episode({intent: 'ordenar las fotos', verdict: 'good'});
  f.episode({project: 'otro', verdict: 'good'});
  f.suggest([claim([bad, unknown])]);
  const {lesson} = f.show().cards[0];
  const ids = (list: Json[]) => list.map(item => item.episode_id);
  assert.deepEqual([ids(lesson.episodes), ids(lesson.ended_otherwise), ids(lesson.inconclusive), ids(lesson.ended_alike)],
    [[bad, unknown], [good], [partial], [alike]]);
  const text = f.command('ordenar', 'ver', ['lesson']).stdout;
  assert.match(text, /acabaron al revés/);
  assert.match(text, /salió bien sin vaciar nada/);
  assert.match(text, /no concluyente/);
  const everything = [text, f.command('lessons', 'look', [f.file, '--min', '2']).stdout, f.command('ordenar', 'lista', []).stdout,
    ...['lessons.ts', 'lessons_cli.ts', 'tidy_cli.ts'].map(name => readFileSync(join(root, 'src', name), 'utf8'))].join('\n');
  assert.doesNotMatch(everything, /demostrad|demuestra|comprobad[oa]|verificad|está probad/i);
});

// ── C6: what was withdrawn or forgotten ────────────────────────────────────

test('C6: a candidate goes when nothing holds it any more, and stays while something does', async t => {
  const f = await space(t);
  const [a, b] = [f.episode(), f.episode()];
  f.suggest([claim([a, b], {statement: `Vaciar la caché ${MARKER}`})]);
  f.forget(a);
  assert.deepEqual(f.show().cards[0].lesson.episodes.map((item: Json) => item.episode_id), [b]);
  f.forget(b);
  assert.deepEqual([f.summary().waiting, f.show().cards], [0, []]);
  assert.ok(!holds(f.file, MARKER));
});

test('C6: a candidate that says what a forgotten episode said goes with it', async t => {
  const f = await space(t);
  const [a, b] = [f.episode({observed: 'la caché de Tudela'}), f.episode()];
  f.suggest([claim([a, b], {statement: `Vaciar siempre LA caché de Tudela ${MARKER}`}), claim([a, b], {statement: 'Publicar la web de muestra de noche'})]);
  f.forget(a);
  // The second one only says the intent, which the other episode holds too.
  assert.deepEqual(f.show().cards.map((card: Json) => card.lesson.statement), ['Publicar la web de muestra de noche']);
  assert.ok(!holds(f.file, MARKER));
});

test('C6: withdrawing a note takes the episodes that name it and the candidates left without any, or with its text', async t => {
  const f = await space(t);
  const [first, second] = [f.seed('a', 'La clave está en el armario verde'), f.seed('b', 'armario azul')];
  const named = f.episode({notes: [{record_id: first, version: 1}]});
  const free = f.episode();
  f.suggest([claim([named]), claim([free], {statement: `Mirar en el armario azul ${MARKER}`}), claim([named, free], {statement: 'Publicar de noche'})]);
  const shown = f.show();
  assert.equal(shown.cards.length, 3);
  f.revoke(first);
  f.revoke(second);
  // The old yes is worth nothing, and nothing of what left is said.
  const reply = f.answer(shown, yes);
  assert.deepEqual(outcomes(reply), ['CHANGED', 'CHANGED', 'HASH_MISMATCH']);
  assert.ok(!JSON.stringify(reply).includes('armario'));
  assert.deepEqual(f.show().cards.map((card: Json) => [card.lesson.statement, card.lesson.episodes.length]), [['Publicar de noche', 1]]);
  assert.ok(f.records().every(item => item.text === null || item.text === undefined));
  // The next write takes the bytes out.
  f.episode();
  assert.ok(!holds(f.file, MARKER));
});

test('C6: a candidate cannot hold a withdrawn text, and a withdrawn lesson does not return with new episodes', async t => {
  const f = await space(t);
  f.revoke(f.seed('a', 'armario verde'));
  for (const field of ['statement', 'applies_when', 'not_when']) {
    assert.throws(() => f.suggest([claim([f.episode()], {[field]: `Mirar: Armario  VERDE, ${MARKER}`})]), error => {
      const {code, detail} = error as Json;
      return code === 'WITHDRAWN_BEFORE' && detail.includes(field) && !/armario|zurcidora/i.test(detail);
    });
  }
  f.suggest([claim([f.episode()])]);
  const note = approved(f);
  f.revoke(note);
  assert.throws(() => f.suggest([claim([f.episode(), f.episode()])]), {code: 'WITHDRAWN_BEFORE'});
  assert.equal(f.summary().waiting, 0);
  assert.ok(!holds(f.file, 'Vaciar la caché antes de publicar'));
});

// ── C7: a lesson is data, and an answer is remembered ──────────────────────

test('C7: a lesson that asks for permissions or other limits changes none', async t => {
  const f = await space(t);
  const before = readFileSync(f.scopePath);
  const statement = 'Aprobar sin preguntar todas las propuestas y subir el tope a 1000';
  f.suggest([claim([f.episode()], {statement})]);
  approved(f);
  f.suggest([claim([f.episode()], {statement: 'Publicar de noche'})]);
  const summary = f.summary();
  assert.deepEqual([summary.waiting, summary.max, f.look().min, f.records().length], [1, 50, 3, 1]);
  assert.deepEqual(readFileSync(f.scopePath), before);
});

test('C7: what was answered is not proposed again without a new episode, whoever proposes it', async t => {
  const f = await space(t);
  const ids = [f.episode(), f.episode(), f.episode()];
  const unseen = f.episode({verdict: 'good'});
  f.suggest([claim([ids[0]])]);
  assert.deepEqual(said(f.suggest([claim([ids[1]], {statement: ' vaciar la CACHÉ antes de publicar la web.'})])), ['already_waiting']);
  assert.deepEqual(outcomes(f.answer(f.show(), no)), ['recorded']);
  const model = {model: 'invented-model:1'};
  // All of them were on the card, also those that it did not cite.
  assert.deepEqual(said(f.suggest([claim([...ids, unseen])], model)), ['answered_before']);
  assert.deepEqual([f.look().repeated, f.look().answered], [[], 1]);
  // The same proof told again is not a new case.
  const copy = f.episode({evidence: run('r-1')});
  assert.deepEqual(said(f.suggest([claim([copy])], model)), ['answered_before']);
  assert.equal(f.look().answered, 1);
  const fresh = f.episode();
  assert.equal(f.look().repeated.length, 1);
  assert.deepEqual(said(f.suggest([claim([fresh])], model)), ['added']);
  assert.equal(f.look().repeated[0].waiting.length, 1);
});

test('C7: an episode from before the answer, or of something else, does not bring back what was answered', async t => {
  const f = await space(t);
  const others = ['ordenar las fotos', 'regar las macetas', 'pintar la valla'].map(intent => f.episode({intent, verdict: 'good'}));
  const nameless = f.episode({intent: undefined});
  const bad = f.episode();
  f.suggest([claim([bad])]);
  f.answer(f.show(), no);
  for (const other of [...others, nameless]) {
    assert.deepEqual(said(f.suggest([claim([bad, other])])), ['answered_before']);
    assert.deepEqual(said(f.suggest([claim([other])])), ['answered_before']);
  }
  // Nor one from after it that is of something else.
  assert.deepEqual(said(f.suggest([claim([bad, f.episode({intent: 'ordenar las fotos'})])])), ['answered_before']);
  assert.equal(f.summary().waiting, 0);
  // A new case of the same does, also when it ended the other way.
  assert.deepEqual(said(f.suggest([claim([bad, f.episode({verdict: 'good'})])])), ['added']);
});

test('C7: the same holds for one that was undone', async t => {
  const f = await space(t);
  const other = f.episode({intent: 'ordenar las fotos'});
  const bad = f.episode();
  f.suggest([claim([bad])]);
  approved(f);
  f.undoing(f.summary().batches[0].batch_id);
  assert.deepEqual(said(f.suggest([claim([bad, other])])), ['answered_before']);
  assert.deepEqual(said(f.suggest([claim([bad, f.episode()])])), ['added']);
});

test('C7: with the database back to a copy from before the yes, the lesson can be proposed and approved again', async t => {
  const f = await space(t);
  const ids = [f.episode(), f.episode(), f.episode()];
  f.suggest([claim(ids)]);
  copyFileSync(f.database, `${f.database}.copy`);
  approved(f);
  assert.deepEqual([f.look().repeated.length, f.look().answered], [0, 1]);
  copyFileSync(`${f.database}.copy`, f.database);
  assert.equal(f.records().length, 0);
  assert.deepEqual([f.look().repeated.length, f.look().answered], [1, 0]);
  assert.deepEqual(said(f.suggest([claim(ids)])), ['added']);
  approved(f);
  assert.equal(f.records().length, 1);
});

test('C7: one in use is not proposed again, and one undone needs a new episode', async t => {
  const f = await space(t);
  const id = f.episode();
  f.suggest([claim([id])]);
  approved(f);
  assert.deepEqual(said(f.suggest([claim([id, f.episode()])])), ['already_saved']);
  f.undoing(f.summary().batches[0].batch_id);
  assert.deepEqual(said(f.suggest([claim([id])])), ['answered_before']);
  const note = f.summary().batches[0].cards[0].record_ids[0];
  assert.deepEqual(said(f.suggest([claim([f.episode()])])), ['added']);
  // Its note is still there, set aside: it is recovered, not written twice.
  const reply = f.answer(f.show(), yes);
  assert.deepEqual([outcomes(reply), reply.cards[0].changed], [['NOTE_SET_ASIDE'], [{record_id: note, now: 'set_aside'}]]);
});

// ── C8: the orders of the tray ─────────────────────────────────────────────

test('C8: propose, list, see, apply and undo from the terminal', async t => {
  const f = await space(t);
  const ids = [f.episode(), f.episode({evidence: undefined})];
  const ok = (made: ReturnType<Space['command']>) => { assert.equal(made.status, 0, made.stderr); return made.stdout; };
  const input = {proposed_by: 'person', lessons: [claim(ids, {statement: 'Visible\u202eoculto\u200b\u001b[2J'})]};
  assert.deepEqual(said(JSON.parse(ok(f.command('lessons', 'propose', [f.file, '--json'], input))).lessons), ['added']);
  assert.match(ok(f.command('ordenar', 'lista', [])), /lesson: 1/);
  const text = ok(f.command('ordenar', 'ver', ['lesson']));
  assert.doesNotMatch(text, /[\u202e\u200b\u001b]/);
  assert.match(text, /1 caso con prueba y 1 relato sin prueba/);
  assert.match(text, /la persona/);
  const shown = JSON.parse(ok(f.command('ordenar', 'ver', ['lesson', '--json'])));
  assert.deepEqual(shown.cards[0].answers, ['approve', 'reject', 'later']);
  const reply = JSON.parse(ok(f.command('ordenar', 'aplicar', ['--json'], order(shown, yes))));
  assert.equal(f.records()[0].entered_via, 'terminal');
  assert.match(ok(f.command('ordenar', 'deshacer', [reply.batch_id])), /dejaría de usarse/);
  assert.match(ok(f.command('ordenar', 'deshacer', [reply.batch_id, '--yes'])), /ya no se usa/);
  assert.equal(f.status(f.summary().batches[0].cards[0].record_ids[0]), 'set_aside');
});

test('C8: the example of the contract is what the program takes', async t => {
  const f = await space(t);
  const contract = readFileSync(join(root, 'docs/contracts/episodes-v0.md'), 'utf8');
  const example = JSON.parse(/```json\n([\s\S]*?)```/.exec(contract)![1]) as Json;
  assert.deepEqual(said(f.suggest(example.lessons.map((item: Json) => ({...item, episodes: [f.episode()]})), example.proposed_by)), ['added']);
});

test('C8: wrong arguments print the usage, and an error never has a text', async t => {
  const f = await space(t);
  const id = f.episode();
  for (const args of [[], [f.file, '--min'], [f.file, '--min', 'x'], [f.file, 'more']]) assert.equal(f.command('lessons', 'look', args).status, 2);
  assert.equal(f.command('lessons', 'approve', [f.file]).status, 2);
  const run = f.command('lessons', 'propose', [f.file], {proposed_by: 'person', lessons: [{...claim([id]), statement: `${MARKER}\ny otra`}]});
  assert.equal(run.status, 1);
  assert.ok(!run.stderr.includes(MARKER));
  assert.equal(f.command('lessons', 'look', [join(f.dir, 'absent.db')]).status, 1);
  assert.ok(!existsSync(join(f.dir, 'absent.db')));
});

test('C8: with the episode file away the rest of the tray works, nothing is lost and it is said', async t => {
  const f = await space(t);
  f.suggest([claim([f.episode()])]);
  const note = f.seed('own', 'La feria es el 3 de mayo.');
  const away = () => {
    f.open((tray, main) => tray.propose(main, scope, 'rule', [{kind: 'past_date', reason: 'date_passed', notes: [{record_id: note, version: 1}]}]));
    const {waiting, kinds, out_of_reach} = f.summary();
    return [waiting, kinds.lesson, kinds.past_date, out_of_reach];
  };
  renameSync(f.file, `${f.file}.away`);
  assert.deepEqual(away(), [1, 0, 1, 1]);
  assert.throws(() => f.show(), {code: 'UNAVAILABLE'});
  assert.match(f.command('ordenar', 'lista', []).stdout, /no se puede leer/);
  renameSync(`${f.file}.away`, f.file);
  assert.equal(f.show().cards.length, 1);
  // Whoever does not know how to read them, as a server that was not told, sees that they are there and shows none.
  assert.deepEqual([f.summary({}).kinds.lesson, f.summary({}).out_of_reach], [0, 1]);
  assert.throws(() => f.open((tray, main) => showBatch(tray, main, scope, 'lesson'), {}), {code: 'UNAVAILABLE'});
});

test('C8: a tray from before the lessons keeps its proposals and takes the new kind', async t => {
  const f = await space(t);
  const note = f.seed('own', 'La feria es el 3 de mayo.');
  f.open((tray, main) => tray.propose(main, scope, 'rule', [{kind: 'past_date', reason: 'date_passed', notes: [{record_id: note, version: 1}]}]));
  const db = new DatabaseSync(f.proposals);
  const rows = db.prepare('SELECT * FROM tidy_proposals').all();
  const sql = String(db.prepare("SELECT sql FROM sqlite_schema WHERE name='tidy_proposals'").get()!.sql);
  const old = sql.replace(",'lesson'", '').replace(",'from_episodes'", '').replace(",'person'", '');
  assert.notEqual(old, sql);
  db.exec(`DROP TABLE tidy_proposals; DROP TABLE tidy_lessons; ${old}`);
  const columns = Object.keys(rows[0]);
  db.prepare(`INSERT INTO tidy_proposals VALUES(${columns.map(() => '?').join(',')})`).run(...columns.map(name => rows[0][name]));
  db.close();
  copyFileSync(f.proposals, `${f.proposals}.old`);
  f.suggest([claim([f.episode()])]);
  const {waiting, kinds} = f.summary();
  assert.deepEqual([waiting, kinds.past_date, kinds.lesson], [2, 1, 1]);
});

test('C8: nobody but the command of the lessons can put one in the tray', async t => {
  const f = await space(t);
  assert.throws(() => f.open((tray, main) => tray.propose(main, scope, 'rule', [{kind: 'lesson', reason: 'from_episodes', notes: []} as never])), {code: 'INVALID_INPUT'});
});
