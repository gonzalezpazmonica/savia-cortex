import { HANG_MS, measured } from './support/hang.ts';
// SC-008 annex A6: withdrawing a note that others were joined with undoes the union, so that no text of it stays inside the
// note that replaced them; and a note that replaces others does not bring a withdrawn text in. Invented data only.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { copyFileSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { parseBatch, runBatch } from '../src/batch.ts';
import { ledgerPaths } from '../src/ledger.ts';
import { Store } from '../src/store.ts';
import { NODE_FLAGS, OBSERVED, proposalsFixture, revokeInput, root, scope, type Json } from './support/proposals.ts';

type Fixture = ReturnType<typeof proposalsFixture>;
type Receipt = {proposal_id: string; payload_hash: string};
type Ended = {status: number | null; stdout: string; stderr: string};

const PHONE = ['El vivero abre a las nueve.', 'El teléfono del vivero es 555 0101.'];
const WATERING = 'Las macetas se riegan los martes. En agosto, también los viernes.';
const FENCE = 'La valla se pinta de verde.';
const GATE = 'La puerta norte se cierra a las ocho.';
// The union repeats the note to be withdrawn with other spaces and capitals, between the words of the others.
const JOINED = `${WATERING} EL   VIVERO abre\na las NUEVE. Y el  Teléfono   del VIVERO es 555 0101.`;

const reply = (run: Ended) => {
  assert.equal(run.status, 0, run.stderr);
  return JSON.parse(run.stdout) as Json;
};
const propose = (f: Fixture, operation: string, input: Json): Receipt => f.propose(operation as 'observe', input);
const accept = (f: Fixture, p: Receipt, extra: string[] = []) =>
  f.cli('accept', [p.proposal_id, '--hash', p.payload_hash, '--json', ...extra]);
const note = (key: string, text: string, more: Json = {}): Json =>
  ({source_ref: `fixture:${key}`, observed_at: OBSERVED, text, idempotency_key: key, ...more});
const targets = (ids: string[]) => ids.map(record_id => ({record_id, expected_version: 1}));
const joining = (ids: string[], text: string, key: string): Json => ({replaces: targets(ids), text, reason: 'se repiten',
  provenance: {source_ref: 'fixture:client', observed_at: OBSERVED}, idempotency_key: key});
const revoke = (id: string, version = 1, more: Json = {}) =>
  ({record_id: id, expected_version: version, reason: 'sintético', idempotency_key: `r-${id}-${version}`, ...more});
const batchOf = (observe: Json[], retire: Json[] = []) => parseBatch({schema_version: 1, observe, retire});
const withdraw = (f: Fixture, id: string, version = 1) => f.main(store => store.execute(scope, 'revoke', revoke(id, version)) as Json);

function reading<T>(path: string, use: (store: Store) => T): T {
  const store = new Store(path, true);
  try { return use(store); } finally { store.close(); }
}
function writing<T>(path: string, use: (store: Store) => T): T {
  const store = new Store(path);
  try { return use(store); } finally { store.close(); }
}
const get = (path: string, ...ids: string[]) => reading(path, store =>
  (store.reader(scope).batch({schema_version: 1, steps: [{op: 'get', record_ids: ids}]}) as {steps: Json[]}).steps[0].records as Json[]);
const status = (path: string, ...ids: string[]) => get(path, ...ids).map(row => row.status);
const exported = (path: string, input: Json = {}) => reading(path, store => store.execute(scope, 'export', input)) as Json;
const join1 = (f: Fixture, ids: string[], text: string, key: string): string =>
  f.main(store => runBatch(store, scope, batchOf([note(key, text, {replaces: targets(ids)})]))).observe[0].record_id;

const plain = (value: string) => value.replaceAll('\\n', ' ').replace(/\s+/g, ' ').toLowerCase();
// Everything a public read gives, as one text that is compared without spaces or capitals.
function said(path: string, ids: string[]): string {
  return reading(path, store => {
    const read = store.reader(scope);
    const queries = ['vivero', '555 0101', 'abre a las nueve', 'teléfono'];
    const steps = [{op: 'get', record_ids: ids}, {op: 'list', limit: 50, text: true},
      ...queries.flatMap(query => [{op: 'search', query, limit: 50, text: true}, {op: 'find', query, limit: 50, text: true}])];
    return plain(JSON.stringify([
      steps.map(step => read.batch({schema_version: 1, steps: [step]})),
      queries.map(query => [store.execute(scope, 'search', {query, limit: 50}), store.execute(scope, 'find', {query, limit: 50}).hits]),
      ids.map(id => { try { return [store.execute(scope, 'get', {record_id: id}), store.note(scope, id)]; } catch { return null; } }),
      ids.map(id => [read.history({record_id: id}), store.history(scope.namespace, id), store.supersessions(scope.namespace, id)]),
      store.supersessions(scope.namespace),
      store.execute(scope, 'export', {}), store.execute(scope, 'export', {history: true}),
    ]).replaceAll(/"terms":\[[^\]]*\]/g, ''));
  });
}
function silent(path: string, ids: string[], phrases: string[], label = '') {
  const all = said(path, ids);
  for (const phrase of phrases) assert.equal(all.includes(plain(phrase)), false, `${label} still says «${phrase}»`);
}
// No file of the fixture that starts with `prefix` holds the bytes, however they were written.
function absent(f: Fixture, words: string[], prefix = '') {
  for (const name of readdirSync(f.dir).filter(name => name.includes('.sqlite') && name.startsWith(prefix))) {
    const held = plain(readFileSync(join(f.dir, name)).toString('utf8'));
    for (const word of words) assert.equal(held.includes(plain(word)), false, `${name} holds «${word}»`);
  }
}
// Restores beside the ledger of `ledger`, as another computer would.
function restored(f: Fixture, name: string, bundle: Json, ledger = f.database, extra: string[] = []): string {
  const path = join(f.dir, `${name}.sqlite`);
  copyFileSync(ledger + '.withdrawn', path + '.withdrawn');
  reply(spawnSync(process.execPath, [...NODE_FLAGS, 'src/cli.ts', 'restore', f.scopePath, path, ...extra], {cwd: root, encoding: 'utf8',
    input: JSON.stringify(bundle), env: {...process.env, CORTEX_WITHDRAWAL_WATERMARK: bundle.watermark}}));
  return path;
}

// ── C1: nothing of a withdrawn note stays in the note that replaced it ─────

test('C1: an original of a union is withdrawn and no read, copy or restore gives a phrase of it, nor the union', t => {
  const f = proposalsFixture(t);
  const [a, b] = [f.seed('a', PHONE.join(' ')), f.seed('b', WATERING)];
  const before = exported(f.database);
  const united = join1(f, [a, b], JOINED, 'm');
  const ids = [a, b, united];
  copyFileSync(f.database, join(f.dir, 'kept'));
  const copies = [before, exported(f.database), exported(f.database, {history: true})];
  assert.ok(said(f.database, ids).includes('555 0101'));
  withdraw(f, a, 2);
  silent(f.database, ids, PHONE, 'the database');
  absent(f, ['555 0101', 'abre a las nueve']);
  assert.deepEqual(status(f.database, ...ids), ['withdrawn', 'current', 'withdrawn']);
  copies.push(exported(f.database), exported(f.database, {history: true}));
  copies.forEach((bundle, i) => {
    const path = restored(f, `copy${i}`, bundle);
    silent(path, ids, PHONE, `copy ${i}`);
    absent(f, ['555 0101', 'abre a las nueve'], `copy${i}`);
    // The one that joined the union comes back wherever the copy has its text.
    assert.equal(get(path, b)[0].text ?? null, i === 1 ? null : WATERING, `copy ${i}`);
  });
  // An old file put back beside the ledger of today says nothing of it either, before and after a write.
  copyFileSync(join(f.dir, 'kept'), f.database);
  silent(f.database, ids, PHONE, 'the old file');
  f.main(() => {});
  silent(f.database, ids, PHONE, 'the old file, opened to write');
});

test('C1: it is the same by a yes in the terminal, by a batch and by a withdrawal with its reason', t => {
  for (const door of ['proposal', 'batch', 'withdraw'] as const) {
    const f = proposalsFixture(t);
    const [a, b, why] = [f.seed('a', PHONE.join(' ')), f.seed('b', WATERING), f.seed('why', 'nota de motivo')];
    const united = reply(accept(f, propose(f, 'correct', joining([a, b], JOINED, 'm')))).applied.record_id;
    if (door === 'proposal') reply(accept(f, propose(f, 'revoke', revokeInput(a, 'r', 2))));
    else f.main(store => door === 'batch' ? runBatch(store, scope, batchOf([], [revoke(a, 2)])) :
      store.execute(scope, 'withdraw', {record_ids: [a], reason_record_id: why, idempotency_key: 'w'}));
    silent(f.database, [a, b, united], PHONE, door);
    absent(f, ['555 0101']);
    assert.deepEqual(get(f.database, a, b, united).map(row => row.text ?? null), [null, WATERING, null], door);
  }
});

// ── C2: the others come back, and the view says it before ──────────────────

test('C2: the other originals are in force again as they were, with their own history, and can be used as before', t => {
  const f = proposalsFixture(t);
  const [a, c] = [f.seed('a', PHONE.join(' ')), f.seed('c', FENCE)];
  const old = f.main(store => (store.execute(scope, 'observe', note('b0', 'Las macetas se riegan los lunes.', {kind: 'regla', project: 'vivero'})) as Json).record_id);
  const b = reply(accept(f, propose(f, 'correct', {...joining([old], WATERING, 'b1')}))).applied.record_id;
  const look = () => [get(f.database, a, b, c, old).slice(1), reading(f.database, store => [store.note(scope, b), store.note(scope, c),
    store.history(scope.namespace, b), store.history(scope.namespace, c)])];
  const before = look();
  const united = join1(f, [a, b, c], `${JOINED} ${FENCE}`, 'm');
  withdraw(f, a, 2);
  assert.deepEqual(look(), before);
  assert.equal(get(f.database, b)[0].kind, 'regla');
  f.main(store => {
    for (const [query, id] of [['macetas', b], ['valla', c]]) {
      for (const operation of ['search', 'find'] as const) {
        assert.deepEqual((store.execute(scope, operation, {query, limit: 5}) as Json).hits.map((hit: Json) => hit.record_id), [id], query);
      }
    }
  });
  assert.deepEqual(status(f.database, united), ['withdrawn']);
  // They can be corrected, joined again and withdrawn like any other note.
  const again = join1(f, [b, c], `${WATERING} ${FENCE}`, 'm2');
  assert.deepEqual(status(f.database, b, c, again), ['replaced', 'replaced', 'current']);
  f.main(() => {});
  assert.deepEqual(status(f.database, b, c, again), ['replaced', 'replaced', 'current']);
  withdraw(f, c, 2);
  assert.deepEqual(status(f.database, b, c, again), ['current', 'withdrawn', 'withdrawn']);
  withdraw(f, b);
  silent(f.database, [a, b, c, old, united, again], [WATERING, FENCE, 'los lunes'], 'all withdrawn');
});

test('C2: before the yes the view says that the note is in a union and what happens to each note of it', t => {
  const f = proposalsFixture(t);
  const [a, b, c] = [f.seed('a', PHONE.join(' ')), f.seed('b', WATERING), f.seed('c', FENCE)];
  const united = join1(f, [a, b, c], JOINED, 'm');
  const p = propose(f, 'revoke', revokeInput(a, 'r', 2));
  const human = plain(f.cli('show', [p.proposal_id]).stdout.replaceAll('  | ', ' '));
  for (const words of ['forma parte de una unión', 'la unión se deshace', 'los otros 2 recuerdos', 'vuelven a estar vigentes', WATERING, FENCE, united]) {
    assert.ok(human.includes(plain(words)), `${words}: ${human}`);
  }
  const data = reply(f.cli('show', [p.proposal_id, '--json'])).proposal;
  assert.deepEqual([data.effect.code, data.union], ['erases', {undone: [united], returns: [b, c], also_withdrawn: [], text_not_here: [], shares_a_sentence: []}]);
  assert.match(f.cli('accept', [p.proposal_id, '--hash', p.payload_hash]).stdout, /unión se ha deshecho.*2 recuerdos/s);
  // A note that is in none says nothing of unions, and neither does one that was only corrected.
  const [alone, fixed] = [f.seed('d', GATE), f.seed('e', 'amapola')];
  join1(f, [fixed], 'amapola roja', 'm2');
  for (const [id, version] of [[alone, 1], [fixed, 2]] as const) {
    const other = propose(f, 'revoke', revokeInput(id, `r-${id}`, version));
    assert.doesNotMatch(f.cli('show', [other.proposal_id]).stdout, /unión/);
    assert.equal('union' in reply(f.cli('show', [other.proposal_id, '--json'])).proposal, false);
  }
});

test('C2: withdrawing the union itself withdraws its originals too, none comes back, and the view says so', t => {
  const f = proposalsFixture(t);
  const [a, b] = [f.seed('a', PHONE.join(' ')), f.seed('b', WATERING)];
  const united = join1(f, [a, b], JOINED, 'm');
  const p = propose(f, 'revoke', revokeInput(united, 'r'));
  assert.match(plain(f.cli('show', [p.proposal_id]).stdout), /es una unión.*no vuelven/);
  reply(accept(f, p));
  assert.deepEqual(status(f.database, a, b, united), ['withdrawn', 'withdrawn', 'withdrawn']);
  silent(f.database, [a, b, united], [...PHONE, WATERING]);
  absent(f, ['555 0101', 'macetas']);
});

test('C2: an original that repeats the whole withdrawn text goes with it, one that shares a sentence comes back, and both are said', t => {
  const f = proposalsFixture(t);
  const phone = PHONE[1];
  const a = f.seed('a', phone);
  const same = f.seed('b', 'el TELÉFONO   del vivero es 555 0101');
  const inside = f.seed('c', `${FENCE} ${phone.toUpperCase()}`);
  const other = f.seed('d', 'El teléfono del vivero es 555 01012.');
  const united = join1(f, [a, same, inside, other], `${FENCE} ${phone}`, 'm');
  const p = propose(f, 'revoke', revokeInput(a, 'r', 2));
  assert.deepEqual(reply(f.cli('show', [p.proposal_id, '--json'])).proposal.union,
    {undone: [united], returns: [other], also_withdrawn: [same, inside], text_not_here: [], shares_a_sentence: []});
  assert.match(plain(f.cli('show', [p.proposal_id]).stdout.replaceAll('  | ', ' ')), /otros 2 no vuelven.*repiten/);
  reply(accept(f, p));
  assert.deepEqual(status(f.database, a, same, inside, other, united), ['withdrawn', 'withdrawn', 'withdrawn', 'current', 'withdrawn']);
  silent(f.database, [a, same, inside, united], ['555 0101"', '555 0101.']);
  // A sentence that another original says on its own is still its own text.
  const g = proposalsFixture(t);
  const [x, y] = [g.seed('x', PHONE.join(' ')), g.seed('y', `${PHONE[0]} ${FENCE}`)];
  join1(g, [x, y], `${PHONE.join(' ')} ${FENCE}`, 'm');
  const q = propose(g, 'revoke', revokeInput(x, 'r', 2));
  assert.deepEqual(reply(g.cli('show', [q.proposal_id, '--json'])).proposal.union.shares_a_sentence, [y]);
  assert.match(plain(g.cli('show', [q.proposal_id]).stdout), /alguna frase/);
  reply(accept(g, q));
  assert.equal(get(g.database, y)[0].text, `${PHONE[0]} ${FENCE}`);
  silent(g.database, [x, y], [PHONE[1]]);
});

test('C2: a text withdrawn elsewhere while its note was history does not come back when the union is undone', t => {
  const f = proposalsFixture(t);
  const [a, b, c] = [f.seed('a', FENCE), f.seed('b', PHONE[1]), f.seed('c', WATERING)];
  const united = join1(f, [a, b, c], `${FENCE} ${WATERING}`, 'm');
  withdraw(f, f.seed('z', PHONE[1]));
  withdraw(f, a, 2);
  assert.deepEqual(status(f.database, a, b, c, united), ['withdrawn', 'withdrawn', 'current', 'withdrawn']);
  silent(f.database, [a, b, c, united], [PHONE[1], FENCE]);
});

test('C2: a union that kept the words of one of them: that one comes back and nothing takes it for a withdrawn text', t => {
  const f = proposalsFixture(t);
  const [a, b] = [f.seed('a', PHONE.join(' ')), f.seed('b', WATERING)];
  const united = join1(f, [a, b], WATERING, 'm');
  withdraw(f, a, 2);
  assert.deepEqual(get(f.database, b, united).map(row => row.text ?? null), [WATERING, null]);
  const path = restored(f, 'copy', exported(f.database));
  assert.equal(get(path, b)[0].text, WATERING);
  const other = writing(path, store => store.execute(scope, 'observe', note('n', WATERING)) as Json);
  assert.equal(get(path, other.record_id)[0].status, 'current');
});

test('C2: a batch may withdraw several originals, or one and the union, in any order', t => {
  for (const [name, order, expected] of [
    ['two originals', ['a', 'b'], ['withdrawn', 'withdrawn', 'current', 'withdrawn']],
    ['one and the union', ['a', 'm'], ['withdrawn', 'withdrawn', 'withdrawn', 'withdrawn']],
  ] as const) {
    const f = proposalsFixture(t);
    const ids: Json = {a: f.seed('a', PHONE.join(' ')), b: f.seed('b', WATERING), c: f.seed('c', FENCE)};
    ids.m = join1(f, [ids.a, ids.b, ids.c], JOINED, 'm');
    const done = f.main(store => runBatch(store, scope, batchOf([], order.map(key => revoke(ids[key], key === 'm' ? 1 : 2)))));
    assert.deepEqual(done.retire.map(row => row.state), ['withdrawn', 'withdrawn'], name);
    assert.deepEqual(status(f.database, ids.a, ids.b, ids.c, ids.m), expected, name);
    assert.equal(done.watermark, f.main(store => store.watermark(scope.namespace)), name);
  }
});

test('C2: what derives from a withdrawn note goes as before, also out of the union it was joined in', t => {
  const f = proposalsFixture(t);
  const [source, derived, c] = [f.seed('s', FENCE), f.seed('d', PHONE.join(' ')), f.seed('c', WATERING)];
  f.main(store => store.execute(scope, 'claim_add', {idempotency_key: 'k', statement: 'valla',
    support: [{record_id: source, group: 'g'}, {record_id: derived, derived_from: source}]}));
  const united = join1(f, [derived, c], JOINED, 'm');
  withdraw(f, source);
  assert.deepEqual(status(f.database, source, derived, c, united), ['withdrawn', 'withdrawn', 'current', 'withdrawn']);
  silent(f.database, [source, derived, c, united], PHONE);
});

test('C2: a union and the withdrawal of what one of its notes derives from, in one batch, leave the others in force', t => {
  const f = proposalsFixture(t);
  const [source, derived, c] = [f.seed('s', FENCE), f.seed('d', PHONE.join(' ')), f.seed('c', WATERING)];
  f.main(store => store.execute(scope, 'claim_add', {idempotency_key: 'k', statement: 'valla',
    support: [{record_id: source, group: 'g'}, {record_id: derived, derived_from: source}]}));
  const done = f.main(store => runBatch(store, scope, batchOf([note('m', JOINED, {replaces: targets([derived, c])})], [revoke(source)])));
  assert.equal(done.observe[0].state, 'withdrawn');
  for (let i = 0; i < 2; i++) {
    assert.deepEqual(status(f.database, source, derived, c, done.observe[0].record_id), ['withdrawn', 'withdrawn', 'current', 'withdrawn']);
    silent(f.database, [source, derived, c], PHONE);
    f.main(store => assert.equal((store.execute(scope, 'find', {query: 'macetas', limit: 5}) as Json).hits.length, 1));
  }
});

test('C2: an old version of a note that comes back does not keep the withdrawn text either', t => {
  const f = proposalsFixture(t);
  const [a, b0, b1] = [f.seed('a', PHONE[1]), f.seed('b0', 'Las macetas son doce.'), f.seed('c', FENCE)];
  const b2 = join1(f, [b0], `Las macetas son trece. ${PHONE[1].toUpperCase()}`, 'b2');
  const b = join1(f, [b2], WATERING, 'b');
  const united = join1(f, [a, b, b1], JOINED, 'm');
  const p = propose(f, 'revoke', revokeInput(a, 'r', 2));
  const {union} = reply(f.cli('show', [p.proposal_id, '--json'])).proposal;
  assert.deepEqual([union.returns, union.also_withdrawn], [[b, b1], [b2, b0]]);
  reply(accept(f, p));
  silent(f.database, [a, b0, b1, b2, b, united], [PHONE[1]]);
  assert.deepEqual(status(f.database, b, b1, b2, b0), ['current', 'current', 'withdrawn', 'withdrawn']);
});

test('C2: withdrawing an original and the union by name, in one order, takes all of it', t => {
  const f = proposalsFixture(t);
  const [a, b, why] = [f.seed('a', PHONE.join(' ')), f.seed('b', WATERING), f.seed('why', 'nota de motivo')];
  const united = join1(f, [a, b], JOINED, 'm');
  f.main(store => store.execute(scope, 'withdraw', {record_ids: [a, united], reason_record_id: why, idempotency_key: 'w'}));
  assert.deepEqual(status(f.database, a, b, united, why), ['withdrawn', 'withdrawn', 'withdrawn', 'current']);
});

test('C2: a copy without old texts cannot give them back: it is said, and a copy that has them does', t => {
  const f = proposalsFixture(t);
  const [a, b] = [f.seed('a', PHONE.join(' ')), f.seed('b', WATERING)];
  const united = join1(f, [a, b], JOINED, 'm');
  const [short, full] = [exported(f.database), exported(f.database, {history: true})];
  const path = restored(f, 'short', short);
  const p = propose(f, 'revoke', revokeInput(a, 'r', 2));
  // The queue belongs to the first database: only the store is asked here.
  assert.deepEqual(writing(path, store => store.undoing(scope.namespace, a)).text_not_here, [b]);
  assert.equal(reply(f.cli('reject', [p.proposal_id, '--json'])).outcome, 'rejected');
  writing(path, store => store.execute(scope, 'revoke', revoke(a, 2)));
  silent(path, [a, b, united], PHONE);
  assert.deepEqual(status(path, a, b, united), ['withdrawn', 'replaced', 'withdrawn']);
  assert.equal(get(restored(f, 'full', full, path), b)[0].text, WATERING);
});

// ── C3: the note that stays ────────────────────────────────────────────────

test('C3: a note that replaces others does not bring in a withdrawn text, whole or inside, by any door', t => {
  const f = proposalsFixture(t);
  const [a, b] = [f.seed('a', WATERING), f.seed('b', FENCE)];
  const gone = f.seed('z', PHONE[1]);
  withdraw(f, gone);
  const before = get(f.database, a, b);
  for (const [i, text] of [PHONE[1], `${WATERING} ${PHONE[1]}`, `${FENCE}\nel  TELÉFONO del vivero es\n555 0101, y nada más`,
    `Nota («${PHONE[1].slice(0, -1)}»)`].entries()) {
    for (const ids of [[a], [a, b]]) {
      const key = `${i}-${ids.length}`;
      const p = propose(f, 'correct', joining(ids, text, key));
      const run = accept(f, p);
      assert.deepEqual([run.status, JSON.parse(run.stderr.split('\n')[0]).error, JSON.parse(run.stderr.split('\n')[0]).record_ids],
        [1, 'WITHDRAWN_BEFORE', [gone]], key);
      assert.doesNotMatch(run.stderr, /555/);
      const data = reply(f.cli('show', [p.proposal_id, '--json'])).proposal;
      assert.deepEqual([data.effect.code, data.withdrawn_before.map((row: Json) => row.record_id)], ['withdrawn_before', [gone]], key);
      f.main(store => assert.throws(() => runBatch(store, scope, batchOf([note(`b${key}`, text, {replaces: targets(ids)})])), {code: 'WITHDRAWN_BEFORE'}));
      assert.deepEqual(get(f.database, a, b), before, key);
    }
  }
  // Part of a word is another word, and other words are another text.
  const near = propose(f, 'correct', joining([a], 'El teléfono del vivero es 555 01012.', 'near'));
  const next = reply(accept(f, near)).applied.record_id;
  // Said by name, as for any withdrawn text; the line to copy already says it.
  const named = propose(f, 'correct', joining([next, b], `${FENCE} ${PHONE[1]}`, 'named'));
  assert.ok(f.cli('show', [named.proposal_id]).stdout.includes(`--despite-withdrawal ${gone}`));
  assert.equal(reply(accept(f, named, ['--despite-withdrawal', gone])).outcome, 'accepted');
});

test('C3: a note already kept that says a withdrawn text does not take the place of others either', t => {
  const f = proposalsFixture(t);
  const [a, b] = [f.seed('a', WATERING), f.seed('b', FENCE)];
  const kept = `${GATE} ${PHONE[1]}`;
  f.seed('k', kept);
  withdraw(f, f.seed('z', PHONE[1]));
  const p = propose(f, 'correct', joining([a, b], kept, 'm'));
  assert.equal(reply(f.cli('show', [p.proposal_id, '--json'])).proposal.effect.code, 'withdrawn_before');
  const run = accept(f, p);
  assert.deepEqual([run.status, JSON.parse(run.stderr.split('\n')[0]).error], [1, 'WITHDRAWN_BEFORE']);
  assert.deepEqual(status(f.database, a, b), ['current', 'current']);
});

test('C3: the longest note is compared in seconds, and a withdrawn text is found at its end', t => {
  const f = proposalsFixture(t);
  const a = f.seed('a', WATERING);
  withdraw(f, f.seed('z', PHONE.join(' ')));
  const long = Array.from({length: 5000}, (_, i) => i % 9 === 8 ? `palabra${i}.` : `w${i}`).join(' ');
  assert.ok(Buffer.byteLength(long) < 65000);
  const started = performance.now();
  f.main(store => assert.throws(() => runBatch(store, scope, batchOf([note('l', `${long} ${PHONE.join(' ')}`, {replaces: targets([a])})])),
    {code: 'WITHDRAWN_BEFORE'}));
  measured(t, performance.now() - started, 60_000, 'the longest note compared');
});

// ── C4: cuts ───────────────────────────────────────────────────────────────

// Every cut of a command from its first ledger line to its end: before it nothing has left the transaction.
async function cuts(make: () => {f: Fixture; run: (env: Json) => Promise<{signal: NodeJS.Signals | null; stderr: string}>;
  check: (label: string, step: number) => void}) {
  const whole = make();
  const steps = join(whole.f.dir, 'steps');
  await whole.run({CORTEX_STEPS: steps});
  const all = readFileSync(steps, 'utf8').trim().split('\n');
  const from = all.indexOf('ledger');
  assert.ok(from > 0, all.join(' | '));
  let next = from;
  await Promise.all(Array.from({length: 4}, async () => {
    while (next < all.length) {
      const n = ++next;
      const one = make();
      const ended = await one.run({CORTEX_KILL_AT: String(n)});
      assert.equal(ended.signal, 'SIGKILL', `step ${n} was not reached: ${ended.stderr}`);
      one.check(`step ${n} ${all[n - 1]}`, n);
    }
  }));
}
// As it was before the withdrawal, or withdrawn: never the text in the union, or the union alone, once the ledger has it.
function wholeOrWithdrawn(path: string, [a, b, united]: string[], label: string) {
  const all = said(path, [a, b, united]);
  if (status(path, united)[0] === 'current') {
    assert.deepEqual(status(path, a, b), ['replaced', 'replaced'], label);
    assert.ok(all.includes('555 0101'), label);
  } else silent(path, [a, b, united], PHONE, label);
}

test('C4: a withdrawal cut at any step leaves the union whole or the text withdrawn, and the same order ends it', {timeout: HANG_MS}, async t => {
  await cuts(() => {
    const f = proposalsFixture(t);
    const [a, b] = [f.seed('a', PHONE.join(' ')), f.seed('b', WATERING)];
    const ids = [a, b, join1(f, [a, b], JOINED, 'm')];
    const p = propose(f, 'revoke', revokeInput(a, 'r', 2));
    return {f, run: env => f.launch('accept', [p.proposal_id, '--hash', p.payload_hash, '--json'], {hook: true, env}), check: (label, step) => {
      wholeOrWithdrawn(f.database, ids, label);
      f.main(() => {});
      wholeOrWithdrawn(f.database, ids, `${label}, opened to write`);
      if (step % 3 === 1 && status(f.database, b)[0] !== 'current') {
        // Another way on: what the warning says of the note it hides. The others are not lost with it.
        const [union] = f.main(store => store.checkLedger(scope.namespace));
        if (union !== undefined) withdraw(f, union);
        else reply(accept(f, p));
      } else reply(accept(f, p));
      assert.deepEqual(get(f.database, ...ids).map(row => [row.status, row.text ?? null]),
        [['withdrawn', null], ['current', WATERING], ['withdrawn', null]], label);
      silent(f.database, ids, PHONE, `${label}, ended`);
      absent(f, ['555 0101'], 'cortex');
    }};
  });
});

test('C4: the same with a batch, which a second order ends too', {timeout: HANG_MS}, async t => {
  await cuts(() => {
    const f = proposalsFixture(t);
    const [a, b] = [f.seed('a', PHONE.join(' ')), f.seed('b', WATERING)];
    const ids = [a, b, join1(f, [a, b], JOINED, 'm')];
    const input = JSON.stringify({schema_version: 1, retire: [revoke(a, 2)]});
    const run = (env: Json) => new Promise<{signal: NodeJS.Signals | null; stderr: string}>(resolve => {
      const child = spawn(process.execPath, [...NODE_FLAGS, '--import', './tests/support/accept_hook.ts', 'src/cli.ts', 'batch',
        f.scopePath, f.database], {cwd: root, env: {...process.env, ...env}, timeout: HANG_MS});
      let stderr = '';
      child.stdout.resume();
      child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
      child.on('close', (_, signal) => resolve({signal, stderr}));
      child.stdin.on('error', () => {}).end(input);
    });
    return {f, run, check: label => {
      wholeOrWithdrawn(f.database, ids, label);
      f.main(store => runBatch(store, scope, parseBatch(JSON.parse(input))));
      assert.deepEqual(status(f.database, ...ids), ['withdrawn', 'current', 'withdrawn'], label);
      silent(f.database, ids, PHONE, `${label}, ended`);
    }};
  });
});

test('C4: the same with a batch when the notes were replaced one after the other', {timeout: HANG_MS}, async t => {
  await cuts(() => {
    const f = proposalsFixture(t);
    const [a, b] = [f.seed('a', PHONE.join(' ')), f.seed('b', WATERING)];
    const ids = [a, b, join1(f, [a], JOINED, 'm')];
    f.main(store => store.acceptProposal(scope, 'later', {operation: 'correct', record_id: b, expected_version: 1, text: JOINED,
      change_reason: 'se repiten', provenance: {source_ref: 'fixture:client', observed_at: OBSERVED}}, () => {}));
    const input = JSON.stringify({schema_version: 1, retire: [revoke(a, 2)]});
    const run = (env: Json) => new Promise<{signal: NodeJS.Signals | null; stderr: string}>(resolve => {
      const child = spawn(process.execPath, [...NODE_FLAGS, '--import', './tests/support/accept_hook.ts', 'src/cli.ts', 'batch',
        f.scopePath, f.database], {cwd: root, env: {...process.env, ...env}, timeout: HANG_MS});
      let stderr = '';
      child.stdout.resume();
      child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
      child.on('close', (_, signal) => resolve({signal, stderr}));
      child.stdin.on('error', () => {}).end(input);
    });
    return {f, run, check: label => {
      wholeOrWithdrawn(f.database, ids, label);
      f.main(store => runBatch(store, scope, parseBatch(JSON.parse(input))));
      assert.deepEqual(status(f.database, ...ids), ['withdrawn', 'current', 'withdrawn'], label);
      silent(f.database, ids, PHONE, `${label}, ended`);
    }};
  });
});

test('C4: old files put back, from before the union and from inside it, and a mirror that missed a line', t => {
  const f = proposalsFixture(t);
  const [a, b] = [f.seed('a', PHONE.join(' ')), f.seed('b', WATERING)];
  const [loose, joined] = [join(f.dir, 'loose'), join(f.dir, 'joined')];
  copyFileSync(f.database, loose);
  const united = join1(f, [a, b], JOINED, 'm');
  copyFileSync(f.database, joined);
  const mirror = ledgerPaths(f.database)[1];
  const early = readFileSync(mirror);
  withdraw(f, a, 2);
  // The mirror as it was before the withdrawal: the file beside the database says more, and completes it.
  writeFileSync(mirror, early);
  assert.deepEqual(status(f.database, a, b, united), ['withdrawn', 'current', 'withdrawn']);
  f.main(() => {});
  assert.deepEqual(new Set(readFileSync(mirror, 'utf8').split('\n')), new Set(readFileSync(f.database + '.withdrawn', 'utf8').split('\n')));
  // Only the mirror is left.
  rmSync(f.database + '.withdrawn');
  f.main(() => {});
  assert.deepEqual(status(f.database, a, b, united), ['withdrawn', 'current', 'withdrawn']);
  copyFileSync(loose, f.database);
  assert.deepEqual(status(f.database, a, b), ['withdrawn', 'current']);
  silent(f.database, [a, b], PHONE);
  copyFileSync(joined, f.database);
  assert.deepEqual(status(f.database, a, united), ['withdrawn', 'withdrawn']);
  silent(f.database, [a, b, united], PHONE);
  withdraw(f, a, 2);
  assert.deepEqual(get(f.database, b)[0].text, WATERING);
  // And joined again after it came back, a file from before that second union hides what it replaced.
  copyFileSync(f.database, joined);
  const second = join1(f, [b, f.seed('c', FENCE)], `${WATERING} ${FENCE}`, 'm2');
  copyFileSync(joined, f.database);
  assert.deepEqual(status(f.database, b, second), ['replaced', 'not_found']);
});

// ── C5: a union of unions ──────────────────────────────────────────────────

function threeLevels(f: Fixture) {
  const [a, b, c, d] = [f.seed('a', PHONE.join(' ')), f.seed('b', WATERING), f.seed('c', FENCE), f.seed('d', GATE)];
  const one = join1(f, [a, b], JOINED, 'm1');
  const two = join1(f, [one, c], `${JOINED} ${FENCE}`, 'm2');
  const three = join1(f, [two, d], `${JOINED} ${FENCE} ${GATE}`, 'm3');
  return {a, b, c, d, one, two, three};
}

test('C5: withdrawing the furthest original undoes every union above it, and each other original comes back', t => {
  const f = proposalsFixture(t);
  const {a, b, c, d, one, two, three} = threeLevels(f);
  const all = [a, b, c, d, one, two, three];
  const full = exported(f.database, {history: true});
  const p = propose(f, 'revoke', revokeInput(a, 'r', 2));
  assert.deepEqual(reply(f.cli('show', [p.proposal_id, '--json'])).proposal.union,
    {undone: [one, two, three], returns: [b, c, d], also_withdrawn: [], text_not_here: [], shares_a_sentence: []});
  reply(accept(f, p));
  for (const path of [f.database, restored(f, 'full', full), restored(f, 'after', exported(f.database, {history: true}))]) {
    assert.deepEqual(get(path, ...all).map(row => row.text ?? null), [null, WATERING, FENCE, GATE, null, null, null], path);
    silent(path, all, PHONE, path);
  }
  absent(f, ['555 0101']);
});

test('C5: from the middle, only the unions above are undone and what the withdrawn note replaced goes with it', t => {
  const f = proposalsFixture(t);
  const {a, b, c, d, one, two, three} = threeLevels(f);
  withdraw(f, c, 2);
  // The first union did not have it: it is in force again, with its originals as its history.
  assert.deepEqual(status(f.database, a, b, c, d, one, two, three), ['replaced', 'replaced', 'withdrawn', 'current', 'current', 'withdrawn', 'withdrawn']);
  silent(f.database, [a, b, c, d, one, two, three], [FENCE]);
  assert.equal(get(f.database, one)[0].earlier_versions, 2);
  withdraw(f, one);
  assert.deepEqual(status(f.database, a, b, d, one), ['withdrawn', 'withdrawn', 'current', 'withdrawn']);
  silent(f.database, [a, b, one], PHONE);
});

test('C5: a union corrected afterwards goes too, and a correction before the union does not', t => {
  const f = proposalsFixture(t);
  const [first, b] = [f.seed('a', PHONE.join(' ')), f.seed('b', WATERING)];
  const fixed = join1(f, [first], GATE, 'c1');
  const united = join1(f, [fixed, b], `${GATE} ${WATERING}`, 'm');
  const after = join1(f, [united], `${GATE} ${WATERING} ${FENCE}`, 'c2');
  withdraw(f, first, 2);
  assert.deepEqual(status(f.database, first, fixed, b, united, after), ['withdrawn', 'current', 'current', 'withdrawn', 'withdrawn']);
  silent(f.database, [first, fixed, b, united, after], PHONE);
  assert.deepEqual(reading(f.database, store => store.history(scope.namespace, fixed)).map(row => row.text), [null, GATE]);
});

// ── Notes that one note replaced at different times ────────────────────────

// Corrects a note with the very text of one already kept: no other note is created, and that one replaces it too.
function joinLater(f: Fixture, id: string, text: string, kept: string) {
  const done = reply(accept(f, propose(f, 'correct', joining([id], text, `later-${id}`))));
  assert.deepEqual([done.already_saved, done.applied.record_id], [true, kept]);
}
// By the terminal, by a batch or by a withdrawal with its reason.
function leave(f: Fixture, id: string, door: string) {
  if (door === 'proposal') reply(accept(f, propose(f, 'revoke', revokeInput(id, `r-${id}`, 2))));
  else if (door === 'batch') f.main(store => runBatch(store, scope, batchOf([], [revoke(id, 2)])));
  else {
    const why = f.seed('why', 'nota de motivo');
    f.main(store => store.execute(scope, 'withdraw', {record_ids: [id], reason_record_id: why, idempotency_key: 'w'}));
  }
}
const DOORS = ['proposal', 'batch', 'withdraw'];

test('C1: a note that joined a union later is withdrawn and the union does not go on saying it', t => {
  for (const door of DOORS) {
    const f = proposalsFixture(t);
    const [a, b, c] = [f.seed('a', FENCE), f.seed('b', WATERING), f.seed('c', PHONE.join(' '))];
    const text = `${FENCE} ${JOINED}`;
    const united = join1(f, [a, b], text, 'm');
    joinLater(f, c, text, united);
    const copies = [exported(f.database), exported(f.database, {history: true})];
    leave(f, c, door);
    const ids = [a, b, c, united];
    assert.deepEqual(get(f.database, ...ids).map(row => row.text ?? null), [FENCE, WATERING, null, null], door);
    silent(f.database, ids, PHONE, door);
    absent(f, ['555 0101']);
    copies.forEach((bundle, i) => {
      const path = restored(f, `later${i}`, bundle);
      silent(path, ids, PHONE, `copy ${i}`);
      assert.deepEqual(get(path, a, b).map(row => row.text ?? null), i === 1 ? [FENCE, WATERING] : [null, null], `copy ${i}`);
    });
  }
});

test('C1: two notes that one replaced one after the other are a union, whichever of them is withdrawn', t => {
  for (const door of DOORS) {
    for (const first of [true, false]) {
      const f = proposalsFixture(t);
      const [a, b] = [f.seed('a', PHONE.join(' ')), f.seed('b', WATERING)];
      const [one, two] = first ? [a, b] : [b, a];
      const united = join1(f, [one], JOINED, 'm');
      joinLater(f, two, JOINED, united);
      leave(f, a, door);
      const label = `${door}, ${first ? 'first' : 'later'}`;
      assert.deepEqual(get(f.database, a, b, united).map(row => row.text ?? null), [null, WATERING, null], label);
      silent(f.database, [a, b, united], PHONE, label);
      absent(f, ['555 0101']);
    }
  }
});

test('C2: a note that joined a union later comes back like the others, and the view names it before the yes', t => {
  const f = proposalsFixture(t);
  const [a, b, c] = [f.seed('a', PHONE.join(' ')), f.seed('b', WATERING), f.seed('c', FENCE)];
  const text = `${JOINED} ${FENCE}`;
  const united = join1(f, [a, b], text, 'm');
  joinLater(f, c, text, united);
  const p = propose(f, 'revoke', revokeInput(a, 'r', 2));
  assert.deepEqual(reply(f.cli('show', [p.proposal_id, '--json'])).proposal.union,
    {undone: [united], returns: [b, c], also_withdrawn: [], text_not_here: [], shares_a_sentence: []});
  const human = plain(f.cli('show', [p.proposal_id]).stdout.replaceAll('  | ', ' '));
  for (const words of ['los otros 2 recuerdos', c, FENCE]) assert.ok(human.includes(plain(words)), `${words}: ${human}`);
  reply(accept(f, p));
  assert.deepEqual(get(f.database, a, b, c, united).map(row => row.text ?? null), [null, WATERING, FENCE, null]);
  f.main(store => assert.deepEqual((store.execute(scope, 'find', {query: 'valla', limit: 5}) as Json).hits.map((hit: Json) => hit.record_id), [c]));
});

test('C2: withdrawing a note that replaced others at different times says that it is a union, and none comes back', t => {
  const f = proposalsFixture(t);
  const [a, b] = [f.seed('a', PHONE.join(' ')), f.seed('b', WATERING)];
  const united = join1(f, [a], JOINED, 'm');
  joinLater(f, b, JOINED, united);
  const p = propose(f, 'revoke', revokeInput(united, 'r'));
  assert.match(plain(f.cli('show', [p.proposal_id]).stdout), /es una unión.*no vuelven/);
  reply(accept(f, p));
  assert.deepEqual(status(f.database, a, b, united), ['withdrawn', 'withdrawn', 'withdrawn']);
});

test('C2: a yes to replacing a note by one kept does not undo itself when that one had replaced a note derived from it', t => {
  for (const levels of [1, 2]) {
    const f = proposalsFixture(t);
    const [source, derived, c] = [f.seed('s', FENCE), f.seed('d', PHONE.join(' ')), f.seed('c', WATERING)];
    f.main(store => store.execute(scope, 'claim_add', {idempotency_key: 'k', statement: 'valla',
      support: [{record_id: source, group: 'g'}, {record_id: derived, derived_from: source}]}));
    const text = 'La valla y las macetas se cuidan en marzo.';
    const first = join1(f, [derived, c], levels === 1 ? text : GATE, 'm');
    const kept = levels === 1 ? first : join1(f, [first], text, 'm2');
    joinLater(f, source, text, kept);
    // The same as naming them all at once: the derived one is withdrawn and the text that was said yes to stays.
    assert.deepEqual(get(f.database, source, derived, c, kept).map(row => [row.status, row.text ?? null]),
      [['replaced', null], ['withdrawn', null], ['replaced', null], ['current', text]], String(levels));
    silent(f.database, [source, derived, c, kept], PHONE);
  }
});

test('C5: a union above another that got one of its notes later is undone too, and all the others come back', t => {
  const f = proposalsFixture(t);
  const [a, b, c, d] = [f.seed('a', PHONE.join(' ')), f.seed('b', WATERING), f.seed('c', FENCE), f.seed('d', GATE)];
  const one = join1(f, [a], JOINED, 'm1');
  joinLater(f, b, JOINED, one);
  const text = `${JOINED} ${FENCE}`;
  const two = join1(f, [one], text, 'm2');
  joinLater(f, c, text, two);
  joinLater(f, d, text, two);
  withdraw(f, a, 2);
  assert.deepEqual(get(f.database, a, b, c, d, one, two).map(row => row.text ?? null), [null, WATERING, FENCE, GATE, null, null]);
  silent(f.database, [a, b, c, d, one, two], PHONE);
});

test('C2: what undoes a union names the notes that come back and the ones that go with it, without their text', t => {
  const f = proposalsFixture(t);
  const [a, same, c] = [f.seed('a', 'martes'), f.seed('b', 'La reunión es el martes a las diez.'), f.seed('c', FENCE)];
  const united = join1(f, [a, same, c], `martes ${FENCE}`, 'm');
  const warnings = f.main(store => {
    runBatch(store, scope, batchOf([], [revoke(a, 2)]));
    return store.warnings.filter(warning => warning.warning === 'UNION_UNDONE');
  });
  assert.equal(warnings.length, 1);
  assert.deepEqual([warnings[0].record_ids, warnings[0].withdrawn_ids], [[c], [united, same]]);
  assert.doesNotMatch(JSON.stringify(warnings), /martes|valla/);
});

test('C2: what the view says does not depend on the union having been made by the same open store', t => {
  const f = proposalsFixture(t);
  const [old, b] = [f.seed('a', PHONE[1]), f.seed('b', WATERING)];
  const fixed = join1(f, [old], GATE, 'c');
  f.main(store => {
    const united = store.acceptProposal(scope, 'm', {operation: 'correct', replaces: targets([fixed, b]), text: `${GATE} ${WATERING}`,
      change_reason: 'se repiten', provenance: {source_ref: 'fixture:client', observed_at: OBSERVED}}, () => {}).record_id;
    const told = store.undoing(scope.namespace, old);
    assert.deepEqual([told.undone, told.returns], [[united], [fixed, b]]);
    store.execute(scope, 'revoke', revoke(old, 2));
  });
  assert.deepEqual(status(f.database, old, fixed, b), ['withdrawn', 'current', 'current']);
});

// ── A batch that joins or corrects notes and withdraws one ─────────────────

// `old`, corrected to `fixed`, and `b`: what the orders below join. A note says what it derives from while it is in force.
function corrected(f: Fixture, meanwhile: (old: string, b: string) => void = () => {}) {
  const [old, b] = [f.seed('a', PHONE.join(' ')), f.seed('b', WATERING)];
  meanwhile(old, b);
  return {old, b, fixed: join1(f, [old], FENCE, 'c1')};
}
const derives = (f: Fixture, child: string, from: string, key = 'k') => f.main(store => store.execute(scope, 'claim_add',
  {idempotency_key: key, statement: `afirmación ${key}`, support: [{record_id: from, group: 'g'}, {record_id: child, derived_from: from}]}));

test('C5: one batch that joins notes and withdraws an old version of one leaves the same as two batches', t => {
  // The whole old text, and only a sentence of it.
  for (const text of [`${JOINED} ${FENCE}`, `${WATERING} ${PHONE[1]} ${FENCE}`]) {
    for (const together of [false, true]) {
      const f = proposalsFixture(t);
      const {old, b, fixed} = corrected(f);
      const full = exported(f.database, {history: true});
      const join = note('m', text, {replaces: targets([fixed, b])});
      const warnings: Json[] = [];
      const united = f.main(store => {
        const [first, ...rest] = together ? [batchOf([join], [revoke(old, 2)])] : [batchOf([join]), batchOf([], [revoke(old, 2)])];
        const done = runBatch(store, scope, first);
        for (const batch of rest) runBatch(store, scope, batch);
        warnings.push(...store.warnings.filter(warning => warning.warning === 'UNION_UNDONE'));
        if (together) assert.deepEqual([done.observe[0].state, done.retire[0].state], ['withdrawn', 'withdrawn']);
        return done.observe[0].record_id;
      });
      const all = [old, fixed, b, united];
      const label = `${together ? 'one batch' : 'two'}: ${text}`;
      assert.deepEqual(get(f.database, ...all).map(row => row.text ?? null), [null, FENCE, WATERING, null], label);
      assert.deepEqual(warnings.map(warning => [warning.record_ids, warning.withdrawn_ids]), [[[fixed, b], [united]]], label);
      silent(f.database, all, PHONE, label);
      absent(f, ['555 0101']);
      for (const [name, bundle] of [['before', full], ['after', exported(f.database, {history: true})]] as const) {
        const path = restored(f, name, bundle);
        silent(path, [old, fixed, b], PHONE, `${label}, ${name}`);
        assert.deepEqual(status(path, old, fixed, b), ['withdrawn', 'current', 'current'], `${label}, ${name}`);
      }
      f.main(() => {});
      assert.deepEqual(status(f.database, ...all), ['withdrawn', 'current', 'current', 'withdrawn'], label);
    }
  }
});

test('C5: it is the same when the old version goes because it derives from what the batch withdraws', t => {
  for (const levels of [1, 2]) {
    const f = proposalsFixture(t);
    const [source, middle] = [f.seed('s', GATE), f.seed('n', 'Nota de en medio.')];
    const {old, b, fixed} = corrected(f, (old, b) => {
      if (levels === 1) derives(f, old, source);
      else { derives(f, middle, source, 'k1'); derives(f, old, middle, 'k2'); }
      // It derives from one of the joined notes too: that alone would not undo it.
      derives(f, old, b, 'k3');
    });
    const done = f.main(store => runBatch(store, scope, batchOf([note('m', `${JOINED} ${FENCE}`, {replaces: targets([fixed, b])})], [revoke(source)])));
    const all = [source, old, fixed, b, done.observe[0].record_id];
    assert.deepEqual(status(f.database, ...all), ['withdrawn', 'withdrawn', 'current', 'current', 'withdrawn'], String(levels));
    silent(f.database, all, PHONE, String(levels));
  }
});

test('C5: and when it derives from a note that another item of the batch replaces', t => {
  const f = proposalsFixture(t);
  const source = f.seed('s', GATE);
  const {old, b, fixed} = corrected(f, old => derives(f, old, source));
  const done = f.main(store => runBatch(store, scope, batchOf([note('m', `${JOINED} ${FENCE}`, {replaces: targets([fixed, b])}),
    note('n', 'La puerta norte se cierra a las siete.', {replaces: targets([source])})])));
  const [united, next] = done.observe.map(row => row.record_id);
  assert.deepEqual(status(f.database, source, old, fixed, b, united, next), ['replaced', 'withdrawn', 'current', 'current', 'withdrawn', 'current']);
  silent(f.database, [source, old, fixed, b, united, next], PHONE);
});

test('C2: a union is not undone by an old version that goes only because of the union itself', t => {
  for (const door of ['proposal', 'batch', 'batch that withdraws another']) {
    const f = proposalsFixture(t);
    const {old, b, fixed} = corrected(f, (old, b) => derives(f, old, b));
    const [text, other] = [`${JOINED} ${FENCE}`, f.seed('o', GATE)];
    const united = door === 'proposal' ? reply(accept(f, propose(f, 'correct', joining([fixed, b], text, 'm')))).applied.record_id :
      f.main(store => runBatch(store, scope, batchOf([note('m', text, {replaces: targets([fixed, b])})],
        door === 'batch' ? [] : [revoke(other)]))).observe[0].record_id;
    assert.deepEqual(status(f.database, old, fixed, b, united), ['withdrawn', 'replaced', 'replaced', 'current'], door);
  }
});

test('C3: a batch does not write, in place of others, a note that says a text that it withdraws itself', t => {
  const f = proposalsFixture(t);
  const {old, b, fixed} = corrected(f);
  const [gone, source, child] = [f.seed('z', PHONE[1]), f.seed('s', GATE), f.seed('d', 'La llave está en el cajón.')];
  derives(f, child, source);
  const ids = [old, b, fixed, gone, source, child];
  const before = get(f.database, ...ids);
  const says = `${WATERING} el  TELÉFONO del vivero es 555 0101`;
  const refused = (observe: Json[], retire: Json[], items: Json[]) => {
    f.main(store => assert.throws(() => runBatch(store, scope, batchOf(observe, retire)), (error: any) => {
      assert.deepEqual([error.code, error.context], ['WITHDRAWN_BEFORE', {items}]);
      assert.doesNotMatch(String(error.detail), /555|vivero|cajón/);
      return true;
    }));
    assert.deepEqual(get(f.database, ...ids), before);
  };
  const plain = note('n', 'Nota nueva.');
  refused([plain, note('m', says, {replaces: targets([b, fixed])})], [revoke(gone)], [{list: 'observe', index: 1, record_ids: [gone]}]);
  refused([note('m', says, {replaces: targets([b])})], [revoke(gone)], [{list: 'observe', index: 0, record_ids: [gone]}]);
  // An old version of the very note that is corrected, and what derives from the one withdrawn.
  refused([note('m', `${FENCE} ${PHONE.join(' ')}`, {replaces: targets([fixed])})], [revoke(old, 2)], [{list: 'observe', index: 0, record_ids: [old]}]);
  refused([note('m', `${WATERING} La llave está en el cajón.`, {replaces: targets([b])})], [revoke(source)], [{list: 'observe', index: 0, record_ids: [child]}]);
  // Other words are no reason to stop, and naming the record lets it in, with the answer kept.
  const done = f.main(store => runBatch(store, scope, batchOf([note('m', says, {replaces: targets([b]), despite_withdrawal: [gone]}),
    note('m2', 'El teléfono del vivero es 555 01012.', {replaces: targets([fixed])})], [revoke(gone)])));
  assert.deepEqual(done.observe.map(row => row.state), ['active', 'active']);
  assert.deepEqual(f.main(store => store.answers(scope.namespace)).map(row => [row.record_id, row.withdrawn_id, row.answer]),
    [[done.observe[0].record_id, gone, 'despite_withdrawal']]);
});

test('C3: a batch on an old file still stops at a text that only the ledger knows as withdrawn, and names every item', t => {
  const f = proposalsFixture(t);
  const [a, b, gone, other] = [f.seed('a', WATERING), f.seed('b', FENCE), f.seed('z', PHONE[1]), f.seed('y', GATE)];
  withdraw(f, other);
  copyFileSync(f.database, join(f.dir, 'kept'));
  withdraw(f, gone);
  copyFileSync(join(f.dir, 'kept'), f.database);
  const late = note('m', `${WATERING} ${PHONE[1]}`, {replaces: targets([a])});
  for (const [observe, items] of [[[late], [[0, gone]]], [[late, note('n', GATE)], [[0, gone], [1, other]]]] as const) {
    f.main(store => assert.throws(() => runBatch(store, scope, batchOf([...observe])), (error: any) => {
      assert.deepEqual([error.code, error.context.items], ['WITHDRAWN_BEFORE', items.map(([index, id]) => ({list: 'observe', index, record_ids: [id]}))]);
      return true;
    }));
    assert.deepEqual(status(f.database, a, b, gone), ['current', 'current', 'withdrawn']);
  }
});

test('C4: a batch that joins notes and withdraws an old version, cut at any step, and the same order ends it', {timeout: HANG_MS}, async t => {
  await cuts(() => {
    const f = proposalsFixture(t);
    const {old, b, fixed} = corrected(f);
    const input = JSON.stringify({schema_version: 1, observe: [note('m', `${JOINED} ${FENCE}`, {replaces: targets([fixed, b])})], retire: [revoke(old, 2)]});
    const run = (env: Json) => new Promise<{signal: NodeJS.Signals | null; stderr: string}>(resolve => {
      const child = spawn(process.execPath, [...NODE_FLAGS, '--import', './tests/support/accept_hook.ts', 'src/cli.ts', 'batch',
        f.scopePath, f.database], {cwd: root, env: {...process.env, ...env}, timeout: HANG_MS});
      let stderr = '';
      child.stdout.resume();
      child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
      child.on('close', (_, signal) => resolve({signal, stderr}));
      child.stdin.on('error', () => {}).end(input);
    });
    const ids = [old, fixed, b];
    return {f, run, check: label => {
      // Not begun, or withdrawn; the union is served in neither.
      if (status(f.database, old)[0] === 'withdrawn') silent(f.database, ids, PHONE, label);
      else assert.deepEqual(status(f.database, ...ids), ['replaced', 'current', 'current'], label);
      const {observe} = f.main(store => runBatch(store, scope, parseBatch(JSON.parse(input))));
      assert.deepEqual(status(f.database, ...ids, observe[0].record_id), ['withdrawn', 'current', 'current', 'withdrawn'], label);
      silent(f.database, [...ids, observe[0].record_id], PHONE, `${label}, ended`);
      absent(f, ['555 0101'], 'cortex');
    }};
  });
});

// ── What a batch takes away without its being asked for by name ────────────

const CALL = 'Llamar al vivero: 555 0101. Riego los martes.';
// `a` and `b` joined into a note that words them again, and `x`, which the batches below replace.
function reworded(f: Fixture, union = CALL) {
  const [a, b, x] = [f.seed('a', PHONE.join(' ')), f.seed('b', WATERING), f.seed('x', 'Nota de contacto.')];
  return {a, b, x, united: join1(f, [a, b], union, 'm')};
}
// The batch stops at the note `index`, names `records`, and leaves `ids` as they were.
function stops(f: Fixture, observe: Json[], retire: Json[], records: string[], ids: string[], label: string, index = 0) {
  const before = get(f.database, ...ids);
  f.main(store => assert.throws(() => runBatch(store, scope, batchOf(observe, retire)), (error: any) => {
    assert.deepEqual([error.code, error.context], ['WITHDRAWN_BEFORE', {items: [{list: 'observe', index, record_ids: records}]}], label);
    return true;
  }, label));
  assert.deepEqual(get(f.database, ...ids), before, label);
}

test('C3: a batch does not write the text of a union that it undoes, whether it names it or not', t => {
  for (const named of [false, true]) {
    const f = proposalsFixture(t);
    const {a, b, x, united} = reworded(f);
    const says = note('n', `Contacto. ${CALL}`, {replaces: targets([x])});
    const retire = [revoke(a, 2), ...(named ? [revoke(united)] : [])];
    stops(f, [says], retire, [united], [a, b, x, united], String(named));
  }
  // The union first: it takes the original with it, and nothing is written either.
  const f = proposalsFixture(t);
  const {a, b, x, united} = reworded(f);
  const before = get(f.database, a, b, x, united);
  f.main(store => assert.throws(() => runBatch(store, scope,
    batchOf([note('n', `Contacto. ${CALL}`, {replaces: targets([x])})], [revoke(united), revoke(a, 2)])), {code: 'ALREADY_REVOKED'}));
  assert.deepEqual(get(f.database, a, b, x, united), before);
  // Naming the union lets it in, and the answer is kept.
  const done = f.main(store => runBatch(store, scope,
    batchOf([note('n', `Contacto. ${CALL}`, {replaces: targets([x]), despite_withdrawal: [united]})], [revoke(a, 2)])));
  assert.equal(done.observe[0].state, 'active');
  assert.deepEqual(f.main(store => store.answers(scope.namespace)).map(row => [row.record_id, row.withdrawn_id, row.answer]),
    [[done.observe[0].record_id, united, 'despite_withdrawal']]);
});

test('C3: a union that says the very same as a note that comes back does not stop that text', t => {
  const f = proposalsFixture(t);
  const {a, b, x, united} = reworded(f, WATERING);
  const done = f.main(store => runBatch(store, scope,
    batchOf([note('n', `Contacto. ${WATERING}`, {replaces: targets([x])})], [revoke(a, 2)])));
  assert.deepEqual([done.observe[0].state, ...status(f.database, a, b, united)], ['active', 'withdrawn', 'current', 'withdrawn']);
});

test('C3: what a batch takes away by replacing a source stops the other notes, not the one that replaces the source', t => {
  for (const union of [false, true]) {
    const f = proposalsFixture(t);
    const [s, d, b, x] = [f.seed('s', GATE), f.seed('d', PHONE[1]), f.seed('b', WATERING), f.seed('x', 'Nota de contacto.')];
    derives(f, d, s);
    const gone = union ? join1(f, [d, b], CALL, 'm') : d;
    const text = union ? CALL : PHONE[1];
    const source = (more: string, extra: Json = {}) => note('s2', `La puerta norte se cierra a las siete. ${more}`, {replaces: targets([s]), ...extra});
    stops(f, [source(''), note('n', `Contacto. ${text}`, {replaces: targets([x])})], [], [gone], [s, d, b, x, gone], `union ${union}`, 1);
    // The note that replaces the source says it before it goes, as it would in a batch of its own.
    const done = f.main(store => runBatch(store, scope, batchOf([source(text)])));
    assert.deepEqual([done.observe[0].state, ...status(f.database, gone)], ['active', 'withdrawn'], `union ${union}`);
  }
});

test('C2: a batch that is refused does not say that it undid a union', t => {
  const f = proposalsFixture(t);
  const {a, b, x, united} = reworded(f);
  f.main(store => {
    assert.throws(() => runBatch(store, scope, batchOf([note('n', PHONE.join(' '), {replaces: targets([x])})], [revoke(a, 2)])),
      {code: 'WITHDRAWN_BEFORE'});
    assert.deepEqual(store.warnings.filter(warning => warning.warning === 'UNION_UNDONE'), []);
    // What is saved says it, once.
    runBatch(store, scope, batchOf([], [revoke(a, 2)]));
    assert.equal(store.warnings.filter(warning => warning.warning === 'UNION_UNDONE').length, 1);
  });
  assert.deepEqual(status(f.database, a, b, united), ['withdrawn', 'current', 'withdrawn']);
});

// ── The schema ─────────────────────────────────────────────────────────────

test('the tables let a replaced note come back only with its own text and once what replaced it is withdrawn', t => {
  const f = proposalsFixture(t);
  const [a, b] = [f.seed('a', PHONE.join(' ')), f.seed('b', WATERING)];
  join1(f, [a, b], JOINED, 'm');
  const db = new DatabaseSync(f.database);
  t.after(() => db.close());
  assert.equal(db.prepare('PRAGMA user_version').get()!.user_version, 10);
  for (const sql of [`UPDATE records SET version=1, text='${WATERING}', withdrawn_at=NULL WHERE id='${b}'`,
    `DELETE FROM supersessions WHERE old_id='${b}'`, `DELETE FROM departures WHERE id='${b}'`]) {
    assert.throws(() => db.exec(sql), /impossible/, sql);
  }
});

test('a database of the version before gets the new rules when it is opened for writing', t => {
  const f = proposalsFixture(t);
  const [a, b] = [f.seed('a', PHONE.join(' ')), f.seed('b', WATERING)];
  const united = join1(f, [a, b], JOINED, 'm');
  const db = new DatabaseSync(f.database);
  // As version 3 had them: no way back for any note.
  for (const [name, on] of [['guard_records_update', 'UPDATE ON records WHEN OLD.version<>1 AND NEW.version=1'],
    ['guard_replacement_delete', 'DELETE ON supersessions'], ['guard_departure_delete', 'DELETE ON departures']]) {
    db.exec(`DROP TRIGGER ${name}; CREATE TRIGGER ${name} BEFORE ${on} BEGIN SELECT RAISE(ABORT, 'impossible'); END;`);
  }
  db.exec('PRAGMA user_version = 3');
  db.close();
  withdraw(f, a, 2);
  assert.deepEqual(status(f.database, a, b, united), ['withdrawn', 'current', 'withdrawn']);
});
