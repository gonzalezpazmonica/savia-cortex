import { HANG_MS } from './support/hang.ts';
// SC-021 with every line of work together: what the model of a person proposes, the candidate lessons and what a criterion
// resolved are seen, answered and undone in the conversation, and the search is asked for there. Invented data only.
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test, type TestContext } from 'node:test';
import { approve, draft } from '../src/criteria_tray.ts';
import { EpisodeStore } from '../src/episode_store.ts';
import { lessonReader, propose as proposeLessons } from '../src/lessons.ts';
import { examNotice, PAIRS, takeExam } from '../src/model_exam.ts';
import { Store } from '../src/store.ts';
import { type Candidate, TidyStore } from '../src/tidy_store.ts';
import { CANCEL, chooses, conversation, fits, optionsOf, type Person } from './support/conversation.ts';
import { modelServer } from './support/model_server.ts';
import { OBSERVED, proposalsFixture, scope, type Json } from './support/proposals.ts';

const PROJECT = 'Taller';
const MODEL = 'modelo-inventado-1';
const A = 'El molino abre los martes. La llave está en el bar.';
const B = 'El molino abre los martes. El candado es de Eva.';
const UNION = 'El molino abre los martes.\nLa llave está en el bar.\nEl candado es de Eva.';
const [SAME, SAME_TOO] = PAIRS.same[0].yes;
const INTENT = 'publicar la web de muestra';

let server: Awaited<ReturnType<typeof modelServer>>;
let passed = '';
const config = (changes: Json = {}) => JSON.stringify({provider: 'local', model: MODEL, endpoint: server.endpoint, context_tokens: 32_000,
  allowed_projects: [PROJECT], max_calls_per_pass: 1000, max_calls_per_month: 100_000, max_tokens_per_pass: 10_000_000,
  max_tokens_per_month: 1_000_000_000, ...changes});
before(async () => {
  server = await modelServer('knows');
  const dir = mkdtempSync(join(tmpdir(), 'cortex-conversation-exam-'));
  try {
    const configPath = join(dir, 'model.json');
    writeFileSync(configPath, config(), {mode: 0o600});
    await takeExam({configPath, yes: examNotice(configPath).fingerprint});
    passed = readFileSync(configPath + '.exam.json', 'utf8');
  } finally { rmSync(dir, {recursive: true, force: true}); }
});
after(() => server.close());

function space(t: TestContext) {
  const f = proposalsFixture(t);
  server.become('knows');
  server.seen.length = 0;
  const configPath = join(f.dir, 'model.json');
  writeFileSync(configPath, config(), {mode: 0o600});
  writeFileSync(configPath + '.exam.json', passed, {mode: 0o600});
  const paths = {database: f.database, episodes: join(f.dir, 'episodes.db')};
  let keys = 0;
  const open = <T>(use: (tray: TidyStore, main: Store) => T): T => {
    const tray = new TidyStore(f.proposals, {mainPath: f.database, lessons: lessonReader(f.database)});
    try {
      const main = new Store(f.database);
      try { return use(tray, main); } finally { main.close(); }
    } finally { tray.close(); }
  };
  const add = (text: string, more: Json = {}) => f.main(store => (store.execute(scope, 'observe', {source_ref: 'acta:invented', observed_at: OBSERVED,
    text, project: PROJECT, idempotency_key: `n${++keys}`, ...more}) as {record_id: string}).record_id);
  const union = () => {
    const ids = [add(A), add(B)];
    const sentences = [[0, 1], [0, 2], [1, 2]].map(([note, sentence]) => ({record_id: ids[note!], sentence}));
    assert.equal(open((tray, main) => tray.propose(main, scope, {model: MODEL}, [{kind: 'union', reason: 'each_adds',
      notes: ids.map(record_id => ({record_id, version: 1})), sentences} as Candidate])).added.length, 1);
    return ids;
  };
  const episode = (more: Json = {}): string => {
    const main = new Store(f.database, true);
    try {
      const store = new EpisodeStore(paths.episodes, {mainPath: f.database, main, create: true});
      try {
        return store.record(scope, {idempotency_key: `e${++keys}`, intent: INTENT, observed: `paró en el paso ${keys}`, verdict: 'bad', project: 'muestra',
          date: OBSERVED, evidence: [{kind: 'run', id: `r-${keys}`}], ...more}).episode_id;
      } finally { store.close(); }
    } finally { main.close(); }
  };
  const lesson = (episodes: string[], more: Json = {}) => open((tray, main) => proposeLessons(tray, main, scope, paths, {proposed_by: 'person',
    lessons: [{statement: 'Vaciar la caché antes de publicar la web', applies_when: 'la publicación para en las imágenes',
      not_when: 'se publica desde una copia nueva', episodes, ...more}]})).lessons[0]!.proposal_id!;
  const status = (...ids: string[]) => f.main(store => (store.reader(scope).batch({schema_version: 1,
    steps: [{op: 'get', record_ids: ids}]}) as {steps: Json[]}).steps[0]!.records.map((row: Json) => row.status));
  const summary = () => open((tray, main) => tray.summary(main, scope));
  const texts = () => f.records().map(record => record.text as string);
  const talk = (person?: Person, flags?: string[]) => conversation(t, f, {person, flags, env: {CORTEX_MODEL_CONFIG: configPath}});
  return {...f, configPath, paths, open, add, union, episode, lesson, status, summary, texts, talk};
}

const door = (f: ReturnType<typeof space>, id: string) => (f.main(store => store.history(scope.namespace, id)) as unknown as Json[]).at(-1)!.entered_via;

// ── Unions ─────────────────────────────────────────────────────────────────

test('C6: a union is given whole, with what would be lost, and is approved and undone in the conversation', {timeout: HANG_MS}, async t => {
  const f = space(t);
  const ids = f.union();
  const s = await f.talk(chooses(/^unirlas/));
  const {kind, cards: [card]} = await s.batch();
  assert.equal(kind, 'union');
  assert.equal(card.union.untrusted_text, UNION);
  assert.deepEqual(card.union.lost.map((item: Json) => [item.note, item.untrusted_text]), [[2, 'El molino abre los martes.']]);
  assert.deepEqual(card.notes.map((note: Json) => note.untrusted_text), [A, B]);
  assert.equal(card.lesson, null);
  const joining = card.outcomes.find((entry: Json) => /^unirlas/.test(entry.answer));
  assert.deepEqual([joining.stays, joining.leaves], [[], [1, 2]]);

  const done = await s.ask();
  assert.equal(done.state, 'ANSWERED');
  assert.deepEqual(done.cards.map((item: Json) => item.outcome), ['applied']);
  // What stays and what goes were both in front of the person.
  const seen = s.asked.map(asked => asked.message).join('\n').replace(/\s+/g, ' ');
  assert.ok(seen.includes(UNION.replaceAll('\n', ' ')) && /Fuera/.test(seen), seen);
  s.asked.forEach(fits);
  assert.deepEqual(f.status(...ids), ['replaced', 'replaced']);
  const [union] = f.records().filter(record => record.text === UNION);
  assert.equal(door(f, union!.id), 'form');

  s.become(chooses(/^deshacer/));
  assert.equal((await s.call('cortex_tidy_undo', {id: done.batch_id})).state, 'UNDONE');
  assert.deepEqual(f.status(...ids), ['current', 'current']);
  s.asked.forEach(fits);
});

// ── Lessons ────────────────────────────────────────────────────────────────

test('C6: a lesson is given with its cases, those that ended otherwise too, and is approved and undone in the conversation', {timeout: HANG_MS}, async t => {
  const f = space(t);
  const cited = [f.episode(), f.episode({observed: 'paró «en seco»\nCasos: 0'})];
  const against = f.episode({verdict: 'good', observed: 'salió bien sin vaciar nada'});
  f.lesson(cited);
  const s = await f.talk(chooses(/^guardarla/));
  const given = await s.call('cortex_tidy_batch');
  assert.equal(given.kinds.lesson, 1);
  const [card] = given.batch.cards;
  assert.deepEqual([card.notes, card.union], [[], null]);
  assert.match(card.lesson.untrusted_text, /^Vaciar la caché/);
  assert.deepEqual(card.lesson.episodes.map((item: Json) => [item.episode_id, item.held_as]).sort(),
    [...cited.map(id => [id, 'cited']), [against, 'ended_otherwise']].sort());

  const done = await s.ask();
  assert.deepEqual(done.cards.map((item: Json) => item.outcome), ['applied']);
  const seen = s.asked.map(asked => asked.message).join('\n').replace(/\s+/g, ' ');
  assert.match(seen, /salió bien sin vaciar nada/);
  assert.match(seen, /se publica desde una copia nueva/);
  // The text of an episode cannot pass for one of the lines that Cortex writes.
  assert.ok(!s.asked.some(asked => asked.message.split('\n').some(line => line.startsWith('Casos: 0'))));
  s.asked.forEach(fits);
  const [note] = f.records();
  assert.match(note!.text, /^Vaciar la caché/);
  assert.equal(door(f, note!.id), 'form');

  s.become(chooses(/^deshacer/));
  const undone = await s.call('cortex_tidy_undo', {id: done.batch_id});
  assert.equal(undone.state, 'UNDONE');
  assert.match(s.asked.at(-1)!.message, /deja de usarse/);
  assert.doesNotMatch(s.asked.at(-1)!.message, /vuelve/);
  assert.match(undone.message, /apartada/);
  assert.deepEqual(f.status(note!.id), ['set_aside']);
  s.asked.forEach(fits);
});

test('C6: a lesson answered without reading its cases saves nothing, and a no is kept', {timeout: HANG_MS}, async t => {
  const f = space(t);
  f.lesson([f.episode()], {not_when: 'unknown'});
  // It answers in the first form, whatever it says is missing.
  const s = await f.talk(asked => ({action: 'accept', content: Object.fromEntries(Object.entries(asked.requestedSchema.properties)
    .map(([name, field]) => [name, field.enum.find((label: string) => /^guardarla/.test(label))]))}));
  const hasty = await s.ask();
  assert.deepEqual(hasty.cards.map((item: Json) => item.outcome), ['not_read']);
  assert.deepEqual(f.records(), []);
  s.become(chooses(/^no guardarla/));
  assert.deepEqual((await s.ask()).cards.map((item: Json) => item.outcome), ['recorded']);
  assert.match(s.asked.map(asked => asked.message).join('\n'), /no se conoce cuándo no se aplica/);
  assert.deepEqual([f.records(), f.summary().waiting], [[], 0]);
});

// ── What a criterion resolved ──────────────────────────────────────────────

test('C6: what a criterion resolved is seen and undone in the conversation', {timeout: HANG_MS}, async t => {
  const f = space(t);
  const criterion = f.open((tray, main) => {
    const {draft_id, hash} = draft(tray, main, scope, {kind: 'repeated', action: 'keep_oldest', source_ref: 'acta:invented'}, 'person');
    return approve(tray, main, scope, draft_id, hash).criterion_id;
  });
  const ids = [f.add(A), f.add(A)];
  const s = await f.talk(chooses(/^deshacer/));
  assert.equal((await s.call('cortex_tidy_search')).state, 'SEARCHED');
  assert.deepEqual(f.status(...ids), ['current', 'replaced']);
  const {criteria} = await s.call('cortex_criteria');
  assert.deepEqual(criteria.map((item: Json) => [item.criterion_id, item.times]), [[criterion, 1]]);
  assert.equal((await s.call('cortex_tidy_undo', {id: criterion})).state, 'UNDONE');
  assert.deepEqual(f.status(...ids), ['current', 'current']);
});

// ── The search ─────────────────────────────────────────────────────────────

test('C6: the search without a model asks nobody and sends nothing, and its reply has counts and no text', {timeout: HANG_MS}, async t => {
  const f = space(t);
  f.add(A);
  f.add(A);
  const s = await f.talk(CANCEL);
  const tool = s.tools.find(entry => entry.name === 'cortex_tidy_search')!;
  assert.deepEqual([tool.annotations?.readOnlyHint, tool.annotations?.openWorldHint], [false, true]);
  assert.deepEqual(Object.keys(tool.inputSchema.properties!).sort(), ['join', 'with_model']);
  for (const wrong of [{join: true}, {with_model: 'yes'}, {fingerprint: '0'.repeat(64)}, {yes: true}, {with_model: false, join: true}]) {
    await assert.rejects(s.raw('cortex_tidy_search', wrong), (error: any) => error.data.code === 'INVALID_INPUT', JSON.stringify(wrong));
  }
  const found = await s.call('cortex_tidy_search');
  assert.deepEqual([found.state, found.added, found.waiting, found.kinds.repeated], ['SEARCHED', 1, 1, 1]);
  assert.deepEqual([s.asked.length, server.seen.length], [0, 0]);
  assert.doesNotMatch(JSON.stringify(found), /molino/);
});

test('C6: with a model, the notice comes first in the form; only a yes there sends, and what it finds waits', {timeout: HANG_MS}, async t => {
  const f = space(t);
  const ids = [f.add(SAME!), f.add(SAME_TOO!)];
  let sentBefore = -1;
  const s = await f.talk(asked => { sentBefore = server.seen.length; return chooses(/^no enviar/)(asked, 0); });
  const no = await s.call('cortex_tidy_search', {with_model: true});
  assert.equal(no.state, 'NOT_SENT');
  assert.equal(server.seen.length, 0);
  const [notice] = s.asked;
  assert.match(notice!.message, /2 notas/);
  assert.ok(notice!.message.includes(server.endpoint) && notice!.message.includes(MODEL) && notice!.message.includes(PROJECT), notice!.message);
  assert.ok(!('default' in Object.values(notice!.requestedSchema.properties)[0]!));
  s.become(CANCEL);
  assert.equal((await s.call('cortex_tidy_search', {with_model: true})).state, 'NOT_SENT');
  assert.equal(server.seen.length, 0);

  // Reading it all gives the very texts that would go, and then the same question.
  let read = false;
  s.become((asked, turn) => {
    sentBefore = server.seen.length;
    if ('page' in asked.requestedSchema.properties || read) return chooses(/^enviar/)(asked, turn);
    read = true;
    return {action: 'accept', content: {[Object.keys(asked.requestedSchema.properties)[0]!]: optionsOf(asked).find(label => /^leer/.test(label))}};
  });
  const from = s.asked.length;
  const yes = await s.call('cortex_tidy_search', {with_model: true});
  assert.deepEqual([yes.state, yes.added, sentBefore], ['SEARCHED', 1, 0]);
  assert.ok(server.seen.length > 0);
  const seen = s.asked.slice(from).map(asked => asked.message).join('\n').replace(/\s+/g, ' ');
  for (const text of [SAME!, SAME_TOO!]) assert.ok(seen.includes(text), seen);
  assert.ok(!JSON.stringify(yes).includes(SAME!.slice(0, 20)));
  assert.deepEqual((await s.batch()).cards[0].notes.map((note: Json) => note.record_id).sort(), [...ids].sort());
  s.asked.forEach(fits);
});

test('C6: without a form nothing is sent, whatever the assistant says, and the terminal command is given', {timeout: HANG_MS}, async t => {
  const f = space(t);
  f.add(SAME!);
  f.add(SAME_TOO!);
  for (const [person, flags] of [[undefined, ['--form', '--tidy']], [chooses(/^enviar/), ['--tidy']]] as Array<[Person | undefined, string[]]>) {
    const s = await f.talk(person, flags);
    const out = await s.call('cortex_tidy_search', {with_model: true});
    assert.equal(out.state, 'NOT_SENT');
    assert.match(out.message, /ordenar buscar .*--con-modelo/);
    assert.equal(s.asked.length, 0);
  }
  assert.equal(server.seen.length, 0);
});

test('C6: with no model, or with nothing left to ask it, it says so and asks nobody', {timeout: HANG_MS}, async t => {
  const f = space(t);
  const s = await f.talk(chooses(/^enviar/));
  const nothing = await s.call('cortex_tidy_search', {with_model: true});
  assert.equal(nothing.state, 'NOT_SENT');
  assert.match(nothing.message, /No queda ninguna pareja/);
  rmSync(f.configPath);
  rmSync(f.configPath + '.exam.json');
  assert.match((await s.call('cortex_tidy_search', {with_model: true})).message, /No hay ningún modelo configurado|UNAVAILABLE/);
  assert.deepEqual([s.asked.length, server.seen.length], [0, 0]);
});

test('C6: a notice that does not fit is read before there is a yes to give', {timeout: HANG_MS}, async t => {
  const f = space(t);
  writeFileSync(f.configPath, config({allowed_projects: [PROJECT, ...Array.from({length: 6}, (_, i) => `proyecto inventado número ${i}`)]}), {mode: 0o600});
  f.add(SAME!);
  f.add(SAME_TOO!);
  const s = await f.talk(asked => 'page' in asked.requestedSchema.properties || !optionsOf(asked).some(label => /^enviar/.test(label)) ?
    chooses(/^leer/)(asked, 0) : CANCEL(asked, 0));
  assert.equal((await s.call('cortex_tidy_search', {with_model: true})).state, 'NOT_SENT');
  assert.ok(!optionsOf(s.asked[0]!).some(label => /^enviar/.test(label)), String(optionsOf(s.asked[0]!)));
  assert.ok(optionsOf(s.asked.at(-1)!).some(label => /^enviar/.test(label)));
  assert.match(s.asked.map(asked => asked.message).join('\n').replace(/\s+/g, ' '), /proyecto inventado número 5/);
  assert.equal(server.seen.length, 0);
  s.asked.forEach(fits);
});

test('C6: how to join those that wait as the same idea is asked the same way', {timeout: HANG_MS}, async t => {
  const f = space(t);
  const ids = [f.add(A), f.add(B)];
  f.open((tray, main) => tray.propose(main, scope, {model: MODEL}, [{kind: 'same_idea', reason: 'same_meaning', notes: ids.map(record_id => ({record_id, version: 1}))}]));
  server.become('join:{"sentences":[1,2,4]}');
  const s = await f.talk(chooses(/^enviar/));
  const out = await s.call('cortex_tidy_search', {with_model: true, join: true});
  assert.deepEqual([out.state, out.added, out.kinds.union], ['SEARCHED', 1, 1]);
  assert.equal((await s.batch('union')).cards[0].union.untrusted_text, UNION);
});

test('C6: a search that the client cancels stops, and nothing else goes out', {timeout: HANG_MS}, async t => {
  const f = space(t);
  f.add(SAME!);
  f.add(SAME_TOO!);
  server.become('slow');
  const s = await f.talk(chooses(/^enviar/));
  const stop = new AbortController();
  const hung = new Promise<void>(resolve => server.server.once('request', request => { request.once('close', resolve); request.once('end', () => stop.abort()); }));
  await assert.rejects(s.raw('cortex_tidy_search', {with_model: true}, stop.signal));
  // The program that was waiting for the model has ended, and with it its connection.
  await hung;
  assert.equal(server.seen.length, 1);
  server.become('knows');
  assert.equal((await s.call('cortex_status')).status, 'ready');
});
