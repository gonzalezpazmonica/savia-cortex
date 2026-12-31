import { HANG_MS } from './support/hang.ts';
// SC-019: the tidy tray. Proposals about notes that already exist, what the person answered and how a batch is applied.
// Invented data only.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { test, type TestContext } from 'node:test';
import { parseBatch, runBatch } from '../src/batch.ts';
import { Store } from '../src/store.ts';
import { applyBatch, batchHash, showBatch, undo } from '../src/tidy_apply.ts';
import { type Candidate, type Kind, type Source, TidyStore } from '../src/tidy_store.ts';
import { NODE_FLAGS, OBSERVED, proposalsFixture, root, scope, type Json } from './support/proposals.ts';

const TUDELA = 'Las entregas a Tudela son los martes.';
const LERIN = 'Las entregas a Lerín son los jueves.';
const BRIDGE = ['El puente Norte tiene 40.000 euros de presupuesto.', 'El puente Norte tiene 55.000 euros de presupuesto.'];
const MARKER = 'zurcidora-esmeralda-7731';

function tray(t: TestContext) {
  const f = proposalsFixture(t);
  // Runs `use` with the tray and the database open, and closes both.
  const open = <T>(use: (tidy: TidyStore, main: Store) => T): T => {
    const tidy = new TidyStore(f.proposals, {mainPath: f.database});
    try {
      const main = new Store(f.database);
      try { return use(tidy, main); } finally { main.close(); }
    } finally { tidy.close(); }
  };
  const propose = (items: Candidate[], source: Source = 'rule') => open((tidy, main) => tidy.propose(main, scope, source, items));
  const show = (kind: Kind, more: Json = {}) => open((tidy, main) => showBatch(tidy, main, scope, kind, more));
  const apply = (order: Json) => open((tidy, main) => applyBatch(tidy, main, scope, order));
  const revoke = (id: string, version = 1) => f.main(store => store.execute(scope, 'revoke',
    {record_id: id, expected_version: version, reason: 'sintético', idempotency_key: `r-${id}`}));
  const correct = (id: string, text: string) => {
    const {proposal_id, payload_hash} = f.queue(store => store.create(scope, 'correct', {record_id: id, expected_version: 1, text,
      reason: 'sintético', provenance: {source_ref: 'fixture:c', observed_at: OBSERVED}, idempotency_key: `c-${id}`}));
    return f.main(main => f.queue(store => store.accept(proposal_id, payload_hash, scope, {main, identityExpired: () => false}))).applied!.record_id;
  };
  const status = (...ids: string[]) => f.main(store => (store.reader(scope).batch({schema_version: 1,
    steps: [{op: 'get', record_ids: ids}]}) as {steps: Json[]}).steps[0].records.map((row: Json) => row.status));
  const cli = (args: string[], input?: unknown) => spawnSync(process.execPath, [...NODE_FLAGS, 'src/cli.ts', 'ordenar', args[0],
    f.scopePath, f.database, f.proposals, ...args.slice(1)], {cwd: root, encoding: 'utf8', timeout: HANG_MS,
    input: input === undefined ? '' : JSON.stringify(input)});
  return {...f, open, propose, show, apply, revoke, correct, status, tidyCli: cli};
}
type Tray = ReturnType<typeof tray>;

const REASON: Record<Candidate['kind'], Candidate['reason']> = {repeated: 'same_text', similar: 'few_words', same_idea: 'same_meaning',
  contradiction: 'conflict', past_date: 'date_passed'};
const pair = (kind: Candidate['kind'], ...ids: string[]): Candidate => ({kind, reason: REASON[kind], notes: ids.map(record_id => ({record_id, version: 1}))});
// The order that a person sends for what they were shown; without an answer, the card waits.
const order = (shown: Json, answer: (card: Json) => Json = () => ({answer: 'later'})): Json => ({schema_version: 1, kind: shown.kind,
  batch_hash: shown.batch_hash, cards: shown.cards.map((card: Json) => ({proposal_id: card.proposal_id, card_hash: card.card_hash, ...answer(card)}))});
const outcomes = (reply: Json) => reply.cards.map((card: Json) => card.code ?? card.outcome);
const keepFirst = (card: Json) => ({answer: 'keep', record_id: card.notes[0].record_id});
const waiting = (f: Tray) => f.open((tidy, main) => tidy.summary(main, scope)).waiting;

function everyRead(f: Tray, ids: string[]) {
  const store = new Store(f.database, true);
  try {
    const read = store.reader(scope);
    return JSON.stringify([ids.map(id => store.execute(scope, 'get', {record_id: id})), store.execute(scope, 'export', {history: true}),
      ...['entregas', 'puente', MARKER].flatMap(query => [store.execute(scope, 'search', {query, limit: 50}), store.execute(scope, 'find', {query, limit: 50})]),
      read.batch({schema_version: 1, steps: [{op: 'list', limit: 50, text: true}, {op: 'get', record_ids: ids}]}),
      ids.map(id => store.history(scope.namespace, id)), read.set_aside({})]);
  } finally { store.close(); }
}

// ── C1: references, never texts ────────────────────────────────────────────

test('C1: the tray keeps references in tables of its own, no text and no hash of one, and no read changes', t => {
  const f = tray(t);
  const ids = [f.seed('a', `${TUDELA} ${MARKER}`), f.seed('b', `${LERIN} ${MARKER}`), f.seed('c', `${TUDELA} ${MARKER}`), f.seed('d', LERIN)];
  const before = everyRead(f, ids);
  const tables = () => {
    const db = new DatabaseSync(f.database, {readOnly: true});
    try { return db.prepare("SELECT name FROM sqlite_schema ORDER BY name").all().map(row => row.name); } finally { db.close(); }
  };
  const held = tables();
  f.propose([pair('repeated', ids[0], ids[2]), pair('contradiction', ids[0], ids[1])]);
  f.propose([pair('same_idea', ids[1], ids[3])], {model: 'invented-model:1'});
  const shown = f.show('contradiction');
  const all = f.show('repeated');
  assert.equal(waiting(f), 3);
  assert.equal(everyRead(f, ids), before);
  assert.deepEqual(tables(), held);

  // An answer and an application keep neither the text nor the hashes of what was shown.
  f.apply(order(shown, () => ({answer: 'both'})));
  f.apply(order(all, keepFirst));
  const db = new DatabaseSync(f.proposals, {readOnly: true});
  t.after(() => db.close());
  const names = db.prepare("SELECT name FROM sqlite_schema WHERE type='table' AND name LIKE 'tidy_%' ORDER BY name").all().map(row => String(row.name));
  assert.deepEqual(names, ['tidy_lessons', 'tidy_passes', 'tidy_proposals']);
  const rows = JSON.stringify(names.map(name => db.prepare(`SELECT * FROM ${name}`).all()));
  const main = new DatabaseSync(f.database, {readOnly: true});
  t.after(() => main.close());
  const receipts = JSON.stringify(main.prepare("SELECT * FROM receipts WHERE operation LIKE 'tidy%'").all());
  for (const secret of [MARKER, shown.batch_hash, all.batch_hash, ...[...shown.cards, ...all.cards].map((card: Json) => card.card_hash)]) {
    assert.ok(!rows.includes(secret) && !receipts.includes(secret));
    assert.ok(!readFileSync(f.proposals).includes(secret));
  }
  assert.match(rows, /invented-model:1/);
});

test('C1: a proposal is refused whole when its shape, its reason or the name of its model is not one of the known ones', t => {
  const f = tray(t);
  const [a, b] = [f.seed('a', TUDELA), f.seed('b', LERIN)];
  const wrong: unknown[] = [{...pair('contradiction', a, b), kind: 'withdraw'}, {...pair('contradiction', a, b), reason: TUDELA},
    {...pair('contradiction', a, b), reason: 'date_passed'}, pair('contradiction', a), pair('contradiction', a, a), pair('past_date', a, b),
    {...pair('contradiction', a, b), text: TUDELA}, {...pair('contradiction', a, b), notes: [{record_id: a, version: 1, text: 'x'}, {record_id: b, version: 1}]}];
  for (const item of wrong) assert.throws(() => f.propose([pair('past_date', a), item as Candidate]), {code: 'INVALID_INPUT'}, JSON.stringify(item));
  assert.throws(() => f.propose([pair('past_date', a)], {model: TUDELA}), {code: 'INVALID_INPUT'});
  assert.equal(waiting(f), 0);
  // «Repeated» takes one yes for all, so Cortex looks at the texts itself.
  assert.deepEqual(f.propose([pair('repeated', a, b)]).not_repeated, 1);
});

// ── C2: the four actions ───────────────────────────────────────────────────

test('C2: keeping one makes the other its history and creates no note', t => {
  const f = tray(t);
  const [a, b] = [f.seed('a', BRIDGE[0]), f.seed('b', BRIDGE[1])];
  f.propose([pair('contradiction', a, b)]);
  const reply = f.apply(order(f.show('contradiction'), () => ({answer: 'keep', record_id: b})));
  assert.deepEqual(outcomes(reply), ['applied']);
  assert.deepEqual(f.status(a, b), ['replaced', 'current']);
  const versions = f.main(store => store.history(scope.namespace, b));
  assert.deepEqual(versions.map(v => [v.record_id, v.text, v.reason_code, v.via]), [[a, BRIDGE[0], 'outdated', 'terminal'], [b, BRIDGE[1], null, null]]);
  assert.equal(f.records().length, 2);
});

test('C2: setting aside, both, neither and a no', t => {
  const f = tray(t);
  const ids = ['a', 'b', 'c', 'd', 'e', 'g', 'h', 'i'].map(key => f.seed(key, `Dato inventado ${key}.`));
  f.propose([pair('contradiction', ids[0], ids[1]), pair('contradiction', ids[2], ids[3]), pair('contradiction', ids[4], ids[5]),
    pair('contradiction', ids[6], ids[7])]);
  const answers = [{answer: 'neither'}, {answer: 'both'}, {answer: 'set_aside', record_id: ids[4]}, {answer: 'reject'}];
  const reply = f.apply(order(f.show('contradiction'), () => answers.shift()!));
  assert.deepEqual(outcomes(reply), ['applied', 'recorded', 'applied', 'recorded']);
  assert.deepEqual(f.status(...ids), ['set_aside', 'set_aside', 'current', 'current', 'set_aside', 'current', 'current', 'current']);
});

test('C2: joining is declared and refused, no answer withdraws, and an answer that does not fit its kind stops the order', t => {
  const f = tray(t);
  const [a, b, c] = [f.seed('a', TUDELA), f.seed('b', LERIN), f.seed('c', BRIDGE[0])];
  f.propose([pair('same_idea', a, b), pair('past_date', c)]);
  const shown = f.show('same_idea');
  assert.deepEqual(outcomes(f.apply(order(shown, () => ({answer: 'join'})))), ['JOIN_NOT_AVAILABLE']);
  for (const answer of [{answer: 'withdraw'}, {answer: 'neither'}, {answer: 'keep'}, {answer: 'keep', record_id: c}, {answer: 'both', record_id: a}, {}]) {
    const sent = order(shown);
    Object.assign(sent.cards[0], {answer: undefined}, answer);
    assert.throws(() => f.apply(sent), {code: 'INVALID_INPUT'}, JSON.stringify(answer));
  }
  assert.throws(() => f.apply(order(f.show('past_date'), () => ({answer: 'both'}))), {code: 'INVALID_INPUT'});
  assert.deepEqual(f.status(a, b, c), ['current', 'current', 'current']);
  assert.equal(waiting(f), 2);
});

test('C2: a note from which another one derives is not kept as history, which would erase the other', t => {
  const f = tray(t);
  const [a, b, d] = [f.seed('a', TUDELA), f.seed('b', LERIN), f.seed('d', 'Deriva de la segunda.')];
  f.main(store => store.execute(scope, 'claim_add', {statement: 'conclusión', idempotency_key: 'cl',
    support: [{record_id: b, group: 'g'}, {record_id: d, derived_from: b}]}));
  f.propose([pair('same_idea', a, b)]);
  const shown = f.show('same_idea');
  assert.deepEqual(shown.cards[0].notes.map((note: Json) => [note.depend_on_it, note.conclusions.length]), [[[], 0], [[d], 1]]);
  assert.deepEqual(outcomes(f.apply(order(shown, keepFirst))), ['HAS_DEPENDENTS']);
  assert.deepEqual(f.status(a, b, d), ['current', 'current', 'current']);
  assert.deepEqual(outcomes(f.apply(order(shown, () => ({answer: 'set_aside', record_id: b})))), ['applied']);
  assert.deepEqual(f.status(a, b, d), ['current', 'set_aside', 'set_aside']);
});

// ── C3: what is shown, and its hashes ──────────────────────────────────────

test('C3: a card has the whole notes read at that moment, and its hash covers all of it', t => {
  const f = tray(t);
  const long = `${TUDELA} `.repeat(400).trim();
  const [a, b] = [f.seed('a', long), f.seed('b', LERIN)];
  f.propose([pair('contradiction', a, b)]);
  const shown = f.show('contradiction');
  const [card] = shown.cards;
  assert.deepEqual([card.notes[0].text, card.notes[0].source_ref, card.notes[0].observed_at, card.notes[0].entered_via, card.notes[0].project],
    [long, 'fixture:a', '2026-12-20T09:00:00.000Z', 'direct', null]);
  assert.deepEqual([card.said_by, card.reason], [{source: 'rule', model: null}, 'conflict']);
  assert.equal(shown.batch_hash, batchHash('contradiction', [card.card_hash]));
  assert.deepEqual(f.show('contradiction'), shown);
  // One more thing on the card is another hash.
  f.main(store => store.execute(scope, 'claim_add', {statement: 'conclusión', idempotency_key: 'cl', support: [{record_id: b, group: 'g'}]}));
  assert.notEqual(f.show('contradiction').cards[0].card_hash, card.card_hash);
  assert.deepEqual(outcomes(f.apply(order(shown, keepFirst))), ['HASH_MISMATCH']);
  assert.deepEqual(f.status(a, b), ['current', 'current']);
});

test('C3: without the two hashes, or with those of another batch or order, nothing is applied', t => {
  const f = tray(t);
  const ids = ['a', 'b', 'c', 'd'].map(key => f.seed(key, `Dato inventado ${key}.`));
  f.propose([pair('contradiction', ids[0], ids[1]), pair('contradiction', ids[2], ids[3])]);
  const shown = f.show('contradiction');
  const good = order(shown, keepFirst);
  assert.throws(() => f.apply({...good, batch_hash: undefined}), {code: 'INVALID_INPUT'});
  assert.throws(() => f.apply({...good, cards: good.cards.map(({card_hash: _, ...card}: Json) => card)}), {code: 'INVALID_INPUT'});
  assert.throws(() => f.apply({...good, cards: [good.cards[0], good.cards[0]]}), {code: 'INVALID_INPUT'});
  for (const cards of [good.cards.toReversed(), good.cards.slice(1)]) assert.throws(() => f.apply({...good, cards}), {code: 'HASH_MISMATCH'});
  // The hash of a card changed, with a batch hash that fits it.
  const forged = [{...good.cards[0], card_hash: '0'.repeat(64)}, good.cards[1]];
  const reply = f.apply({...good, cards: forged, batch_hash: batchHash('contradiction', forged.map(card => card.card_hash))});
  assert.deepEqual(outcomes(reply), ['HASH_MISMATCH', 'applied']);
  assert.deepEqual(f.status(...ids), ['current', 'current', 'current', 'replaced']);
});

test('C3: a batch has one kind and ten cards; the repeated ones take a single yes for all', t => {
  const f = tray(t);
  const twins = Array.from({length: 12}, (_, i) => [f.seed(`a${i}`, `Nota repetida ${i}.`), f.seed(`b${i}`, `Nota repetida ${i}.`)]);
  const others = Array.from({length: 12}, (_, i) => f.seed(`o${i}`, `Hasta el ${i + 1} de junio.`));
  f.propose([...twins.map(ids => pair('repeated', ...ids)), ...others.map(id => pair('past_date', id))]);
  const first = f.show('past_date');
  assert.deepEqual([first.cards.length, first.total, first.next], [10, 12, 10]);
  assert.equal(f.show('past_date', {skip: 10}).cards.length, 2);
  assert.throws(() => f.show('past_date', {limit: 11}), {code: 'INVALID_INPUT'});

  const all = f.show('repeated');
  assert.equal(all.cards.length, 12);
  assert.throws(() => f.apply(order(all, keepFirst)), {code: 'LIMIT_EXCEEDED'});
  // Two kinds in one order, although its hashes are right.
  const mixed = [order(f.show('repeated', {limit: 1})).cards[0], order(first).cards[0]];
  assert.throws(() => f.apply({schema_version: 1, kind: 'past_date', cards: mixed,
    batch_hash: batchHash('past_date', mixed.map(card => card.card_hash))}), {code: 'INVALID_INPUT'});
  assert.throws(() => f.apply({...order(first, () => ({answer: undefined})), all: 'keep_first'}), {code: 'INVALID_INPUT'});

  const yes = {...order(all, () => ({answer: undefined})), all: 'keep_first'};
  assert.deepEqual(new Set(outcomes(f.apply(yes))), new Set(['applied']));
  assert.deepEqual(f.status(...twins.map(ids => ids[0])), twins.map(() => 'current'));
  assert.deepEqual(f.status(...twins.map(ids => ids[1])), twins.map(() => 'replaced'));
});

// ── C4: each card whole or not at all ──────────────────────────────────────

test('C4: a card whose note changed, was set aside or was withdrawn is not applied, also when it is the one that stays; the others are', t => {
  const f = tray(t);
  const ids = Array.from({length: 10}, (_, i) => f.seed(`n${i}`, `Dato inventado número ${i}.`));
  f.propose([0, 2, 4, 6, 8].map(i => pair('contradiction', ids[i], ids[i + 1])));
  const sent = order(f.show('contradiction'), keepFirst);
  const corrected = f.correct(ids[0], 'El dato cero está corregido.');
  f.revoke(ids[2]);
  f.main(store => store.setAside(scope, 'set_aside', {record_id: ids[4], expected_version: 1}, true));
  f.revoke(ids[7]);
  const reply = f.apply(sent);
  assert.deepEqual(outcomes(reply), ['CHANGED', 'CHANGED', 'CHANGED', 'CHANGED', 'applied']);
  assert.deepEqual(reply.cards.slice(0, 4).map((card: Json) => card.changed), [[{record_id: ids[0], now: 'replaced'}],
    [{record_id: ids[2], now: 'withdrawn'}], [{record_id: ids[4], now: 'set_aside'}], [{record_id: ids[7], now: 'withdrawn'}]]);
  assert.deepEqual(f.status(...ids, corrected), ['replaced', 'current', 'withdrawn', 'current', 'set_aside', 'current', 'current', 'withdrawn',
    'current', 'replaced', 'current']);
  // The old text of the corrected note is in use nowhere, and no note was created.
  assert.equal(f.records().filter(row => row.text === 'Dato inventado número 0.').length, 0);
  assert.equal(f.records().length, 11);
});

test('C4: the change is checked in the transaction that applies it', t => {
  const f = tray(t);
  const [a, b] = [f.seed('a', TUDELA), f.seed('b', LERIN)];
  f.propose([pair('contradiction', a, b)]);
  const sent = order(f.show('contradiction'), keepFirst);
  f.open((tidy, main) => {
    // Another process corrects the note that stays once the order has already begun.
    const apply = main.applyTidy.bind(main);
    main.applyTidy = ((...args: Parameters<typeof apply>) => {
      f.main(other => runBatch(other, scope, parseBatch({schema_version: 1, retire: [], observe: [{source_ref: 'fixture:c', observed_at: OBSERVED,
        text: 'Corregida entre medias.', idempotency_key: 'c', replaces: [{record_id: a, expected_version: 1}]}]})));
      return apply(...args);
    }) as typeof apply;
    assert.deepEqual(outcomes(applyBatch(tidy, main, scope, sent)), ['CHANGED']);
  });
  assert.deepEqual(f.status(a, b), ['replaced', 'current']);
});

test('C4: the same order twice applies once, and another answer to an answered card changes nothing', t => {
  const f = tray(t);
  const [a, b, c, d] = ['a', 'b', 'c', 'd'].map(key => f.seed(key, `Dato inventado ${key}.`));
  f.propose([pair('contradiction', a, b), pair('contradiction', c, d)]);
  const shown = f.show('contradiction');
  const answers = (card: Json) => card.notes[0].record_id === a ? keepFirst(card) : {answer: 'both'};
  const first = f.apply(order(shown, answers));
  const before = JSON.stringify(f.records());
  const again = f.apply(order(shown, answers));
  assert.deepEqual([outcomes(first), outcomes(again), again.batch_id], [['applied', 'recorded'], ['already', 'already'], first.batch_id]);
  assert.deepEqual(outcomes(f.apply(order(shown, () => ({answer: 'neither'})))), ['ANSWERED_BEFORE', 'ANSWERED_BEFORE']);
  assert.equal(JSON.stringify(f.records()), before);
});

// ── C6: the answers are remembered ─────────────────────────────────────────

for (const how of ['both', 'reject', 'undo'] as const) {
  test(`C6: after «${how}» the same pair does not come back, whoever proposes it and in any order, until one of its notes changes`, t => {
    const f = tray(t);
    const [a, b] = [f.seed('a', TUDELA), f.seed('b', LERIN)];
    f.propose([pair('contradiction', a, b)]);
    const reply = f.apply(order(f.show('contradiction'), card => how === 'undo' ? keepFirst(card) : {answer: how}));
    if (how === 'undo') f.open((tidy, main) => undo(tidy, main, scope, reply.cards[0].proposal_id, true));
    assert.deepEqual(f.status(a, b), ['current', 'current']);
    // A contradiction whose answer is undone is unanswered again and waits (annex A1): it is not added twice.
    const said = how === 'undo' ? 'already_waiting' : 'answered_before';
    for (const source of ['rule', {model: 'invented-model'}] as Source[]) {
      for (const ids of [[a, b], [b, a]]) assert.equal(f.propose([pair('contradiction', ...ids)], source)[said], 1);
    }
    assert.equal(waiting(f), how === 'undo' ? 1 : 0);
    // Another kind is another question.
    assert.equal(f.propose([pair('same_idea', a, b)]).added.length, 1);
    const now = f.correct(b, 'Las entregas a Lerín son los viernes.');
    assert.equal(waiting(f), 0);
    assert.equal(f.propose([pair('contradiction', a, now)]).added.length, 1);
  });
}

// ── C7: no expiry, fifty at most ───────────────────────────────────────────

test('C7: a proposal waits however long, and goes by itself when a note of it changes, is set aside or is withdrawn', t => {
  const f = tray(t);
  const ids = Array.from({length: 8}, (_, i) => f.seed(`n${i}`, `Dato inventado número ${i}.`));
  f.propose([0, 2, 4, 6].map(i => pair('contradiction', ids[i], ids[i + 1])));
  const db = new DatabaseSync(f.proposals);
  db.exec("UPDATE tidy_proposals SET proposed_at='2020-01-01T00:00:00.000Z'");
  db.close();
  assert.equal(waiting(f), 4);
  f.correct(ids[1], 'Otra cosa.');
  f.main(store => store.setAside(scope, 'set_aside', {record_id: ids[2], expected_version: 1}, true));
  f.revoke(ids[5]);
  assert.deepEqual(f.show('contradiction').cards.map((card: Json) => card.notes[0].record_id), [ids[6]]);
  assert.equal(waiting(f), 1);
});

test('C7: there are fifty at once, and it is said how many were left out', t => {
  const f = tray(t);
  const ids = f.main(store => Array.from({length: 53}, (_, i) => (store.execute(scope, 'observe', {source_ref: 'fixture:n', observed_at: OBSERVED,
    text: `Hasta el día ${i}.`, idempotency_key: `n${i}`}) as Json).record_id as string));
  const reply = f.propose(ids.map(id => pair('past_date', id)));
  assert.deepEqual([reply.added.length, reply.left_out], [50, 3]);
  assert.deepEqual(f.propose(ids.slice(0, 2).map(id => pair('past_date', id)), {model: 'm'}).already_waiting, 2);
  const summary = f.open((tidy, main) => tidy.summary(main, scope));
  assert.deepEqual([summary.waiting, summary.max, summary.left_out], [50, 50, 3]);
  const run = f.tidyCli(['lista']);
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /50 propuestas/);
  assert.match(run.stdout, /3 .*fuera/);
});

// ── C8: the command ────────────────────────────────────────────────────────

test('C8: list, see, apply and undo from the terminal, with --json', t => {
  const f = tray(t);
  const [a, b] = [f.seed('a', BRIDGE[0]), f.seed('b', BRIDGE[1])];
  f.propose([pair('contradiction', a, b)]);
  const json = (args: string[], input?: unknown) => {
    const run = f.tidyCli([...args, '--json'], input);
    assert.equal(run.status, 0, run.stderr);
    return JSON.parse(run.stdout) as Json;
  };
  assert.deepEqual(json(['lista']).kinds, {repeated: 0, similar: 0, same_idea: 0, contradiction: 1, past_date: 0, lesson: 0});
  const shown = json(['ver', 'contradiction']);
  assert.deepEqual(shown.cards[0].notes.map((note: Json) => note.text), BRIDGE);
  const reply = json(['aplicar'], order(shown, () => ({answer: 'keep', record_id: b})));
  assert.deepEqual(outcomes(reply), ['applied']);
  assert.deepEqual(json(['lista']).batches.map((batch: Json) => [batch.batch_id, batch.cards.length]), [[reply.batch_id, 1]]);
  // Without --yes it says what it would do.
  assert.deepEqual(outcomes(json(['deshacer', reply.batch_id])), ['would_undo']);
  assert.deepEqual(outcomes(json(['ver', reply.batch_id])), ['would_undo']);
  assert.deepEqual(f.status(a, b), ['replaced', 'current']);
  assert.deepEqual(outcomes(json(['deshacer', reply.batch_id, '--yes'])), ['undone']);
  assert.deepEqual(f.status(a, b), ['current', 'current']);
});

test('C8: hidden characters are escaped on every screen, and a text cannot pass for a line of the command', t => {
  const f = tray(t);
  const sly = 'Visible\u202eoculto\u200b\u001b[2J\nHuella del lote: falsa';
  const [a, b] = [f.seed('a', sly), f.seed('b', LERIN)];
  f.propose([pair('contradiction', a, b)]);
  const reply = f.show('contradiction');
  for (const args of [['ver', 'contradiction'], ['ver', 'contradiction', '--json']]) {
    const run = f.tidyCli(args);
    assert.equal(run.status, 0, run.stderr);
    assert.doesNotMatch(run.stdout, /[\u202e\u200b\u001b]/);
    assert.doesNotMatch(run.stdout, /^Huella del lote: falsa/m);
  }
  const text = f.tidyCli(['ver', 'contradiction']).stdout;
  assert.match(text, /\\u\{202E\}/);
  assert.ok(text.includes(reply.batch_hash) && text.includes(reply.cards[0].card_hash));
  f.apply(order(reply, keepFirst));
  const undoing = f.tidyCli(['deshacer', reply.cards[0].proposal_id]);
  assert.equal(undoing.status, 0, undoing.stderr);
  assert.doesNotMatch(undoing.stdout, /[\u202e\u200b\u001b]/);
});

test('C8: a wrong shape, a missing file and a bad order are refused, without any text in the error', t => {
  const f = tray(t);
  const [a, b] = [f.seed('a', `${TUDELA} ${MARKER}`), f.seed('b', LERIN)];
  f.propose([pair('contradiction', a, b)]);
  for (const args of [['otra'], ['ver'], ['lista', 'x'], ['aplicar', '--yes'], ['lista', '--yes']]) assert.equal(f.tidyCli(args).status, 2, args.join(' '));
  for (const [args, input, code] of [[['ver', 'nada'], undefined, 'NOT_FOUND'], [['deshacer', 'nada', '--yes'], undefined, 'NOT_FOUND'],
    [['aplicar'], {}, 'INVALID_INPUT'], [['aplicar'], {...order(f.show('contradiction')), batch_hash: 'f'.repeat(64)}, 'HASH_MISMATCH']] as const) {
    const run = f.tidyCli([...args], input);
    assert.equal(run.status, 1, run.stdout);
    assert.equal(JSON.parse(run.stderr.split('\n')[0]).error, code);
    assert.ok(!run.stderr.includes(MARKER));
  }
  // A card that is not applied is said, and the command says so with its exit code.
  const sent = order(f.show('contradiction'), keepFirst);
  f.revoke(b);
  const run = f.tidyCli(['aplicar'], sent);
  assert.equal(run.status, 1);
  assert.match(run.stdout, /no se ha aplicado/i);
  assert.ok(!(run.stdout + run.stderr).includes(MARKER));
});

test('C8: the example of the contract is what the program takes and gives', t => {
  const f = tray(t);
  const [a, b] = [f.seed('a', BRIDGE[0]), f.seed('b', BRIDGE[1])];
  f.propose([pair('contradiction', a, b)]);
  const shown = f.show('contradiction');
  const contract = readFileSync(new URL('../docs/contracts/tidy-v0.md', import.meta.url), 'utf8');
  const [batch, sent, reply] = [...contract.matchAll(/```json\n([\s\S]*?)```/g)].map(found => JSON.parse(found[1]) as Json);
  const keys = (value: Json) => Object.keys(value).sort();
  assert.deepEqual([keys(batch), keys(batch.cards[0]), keys(batch.cards[0].notes[0])], [keys(shown), keys(shown.cards[0]), keys(shown.cards[0].notes[0])]);
  assert.equal(batch.batch_hash, batchHash(batch.kind, batch.cards.map((card: Json) => card.card_hash)));
  assert.deepEqual([keys(sent), sent.batch_hash], [keys(order(shown)), batch.batch_hash]);
  const applied = f.apply(order(shown, () => ({answer: 'keep', record_id: b})));
  assert.deepEqual([keys(reply), keys(reply.cards[0])], [keys(applied), keys(applied.cards[0])]);
});
