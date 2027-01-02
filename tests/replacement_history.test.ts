// SC-008 annex A5: why a note is no longer current, what replaced it and what was decided before, also after a restore;
// and one note that replaces several with one yes. Invented data only.
import { HANG_MS } from './support/hang.ts';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createHash, createHmac } from 'node:crypto';
import { copyFileSync, existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test, type TestContext } from 'node:test';
import { parseBatch, runBatch } from '../src/batch.ts';
import { SCHEMA_VERSION } from '../src/schema.ts';
import { Store } from '../src/store.ts';
import { NODE_FLAGS, OBSERVED, observeInput, proposalsFixture, revokeInput, root, scope, type Json } from './support/proposals.ts';

const TUESDAY = 'El invernadero de prueba se riega los martes';
const THURSDAY = 'El invernadero de prueba se riega los jueves';
const FRIDAY = 'El invernadero de prueba se riega los viernes';
const CODES = ['wrong', 'outdated', 'duplicate', 'private', 'other'];
const INSTANT = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/;
const invalid = {code: 'INVALID_INPUT'};

type Fixture = ReturnType<typeof proposalsFixture>;
type Receipt = {proposal_id: string; payload_hash: string};
type Ended = {status: number | null; stdout: string; stderr: string};

const reply = (run: Ended) => {
  assert.equal(run.status, 0, run.stderr);
  return JSON.parse(run.stdout) as Json;
};
const propose = (f: Fixture, operation: string, input: Json): Receipt => f.propose(operation as 'observe', input);
const accept = (f: Fixture, p: Receipt, extra: string[] = []) =>
  f.cli('accept', [p.proposal_id, '--hash', p.payload_hash, '--json', ...extra]);
const correction = (target: string | string[], text: string, key: string, more: Json = {}): Json => ({
  ...(typeof target === 'string' ? {record_id: target, expected_version: 1} :
    {replaces: target.map(record_id => ({record_id, expected_version: 1}))}),
  text, reason: 'cambió el turno', provenance: {source_ref: 'fixture:client', observed_at: OBSERVED}, idempotency_key: key, ...more});
const correct = (f: Fixture, target: string | string[], text: string, key: string, more: Json = {}): string =>
  reply(accept(f, propose(f, 'correct', correction(target, text, key, more)))).applied.record_id;
const note = (key: string, text: string, more: Json = {}): Json =>
  ({source_ref: `fixture:${key}`, observed_at: OBSERVED, text, idempotency_key: key, ...more});
const revoke = (id: string, version = 1, more: Json = {}) =>
  ({record_id: id, expected_version: version, reason: 'sintético', idempotency_key: `r-${id}-${version}`, ...more});
const batchOf = (observe: Json[], retire: Json[] = []) => ({schema_version: 1, observe, retire});

function reading<T>(path: string, use: (store: Store) => T): T {
  const store = new Store(path, true);
  try { return use(store); } finally { store.close(); }
}
// `get` of `cortex read`, for a reader that cannot write.
const get = (path: string, ...ids: string[]) => reading(path, store =>
  (store.reader(scope).batch({schema_version: 1, steps: [{op: 'get', record_ids: ids}]}) as {steps: Json[]}).steps[0].records as Json[]);
const texts = (path: string, id: string) => reading(path, store => store.history(scope.namespace, id).map(version => version.text));
const exported = (path: string, input: Json = {}) => reading(path, store => store.execute(scope, 'export', input)) as Json;
const sha = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const seal = ({sha256, ...body}: Json) => ({...body, sha256: sha(body)});

// Restores beside the ledger of today, as another computer would: `ledger` is the database it belongs to.
function restore(f: Fixture, name: string, bundle: Json, ledger = f.database, extra: string[] = []): {path: string; run: Ended} {
  const path = join(f.dir, `${name}.sqlite`);
  copyFileSync(ledger + '.withdrawn', path + '.withdrawn');
  const run = spawnSync(process.execPath, [...NODE_FLAGS, 'src/cli.ts', 'restore', f.scopePath, path, ...extra], {cwd: root, encoding: 'utf8',
    input: JSON.stringify(bundle), env: {...process.env, CORTEX_WITHDRAWAL_WATERMARK: bundle.watermark}});
  return {path, run};
}
const restored = (f: Fixture, name: string, bundle: Json, ledger?: string) => {
  const {path, run} = restore(f, name, bundle, ledger);
  reply(run);
  return path;
};
// No file of the fixture that starts with `prefix` holds the bytes.
function absent(f: Fixture, words: string[], prefix = '') {
  for (const name of readdirSync(f.dir).filter(name => name.includes('.sqlite') && name.startsWith(prefix))) {
    const bytes = readFileSync(join(f.dir, name));
    for (const word of words) assert.equal(bytes.includes(Buffer.from(word)), false, `${name} holds «${word}»`);
  }
}

// ── C1: when, by which door and why ────────────────────────────────────────

test('C1: every withdrawal keeps when, by which door and one reason of the closed list; the free one is not kept', t => {
  const f = proposalsFixture(t);
  const ids = CODES.map((code, i) => f.seed(code, `amapola ${i}`));
  const free = 'porque lo dijo Zutanita';
  f.main(store => {
    store.execute(scope, 'revoke', revoke(ids[0], 1, {reason: free, reason_code: CODES[0]}));
    runBatch(store, scope, parseBatch(batchOf([], [revoke(ids[1], 1, {reason: free, reason_code: CODES[1]})])));
  });
  reply(accept(f, propose(f, 'revoke', {...revokeInput(ids[2]), reason: free, reason_code: CODES[2]})));
  const form = propose(f, 'revoke', {...revokeInput(ids[3], 'form'), reason: free, reason_code: CODES[3]});
  f.main(main => f.queue(queue => queue.accept(form.proposal_id, form.payload_hash, scope,
    {main, identityExpired: () => false, door: 'form'})));
  // Without a code, as every consumer of today asks: none of the four was given.
  f.main(store => store.execute(scope, 'revoke', revoke(ids[4], 1, {reason: free})));
  const got = get(f.database, ...ids);
  assert.deepEqual(got.map(({at, ...row}) => row), ['direct', 'direct', 'terminal', 'form', 'direct'].map((via, i) =>
    ({record_id: ids[i], status: 'withdrawn', reason_code: CODES[i], via, replaced_by: null, current: null})));
  for (const row of got) assert.match(row.at, INSTANT);
  absent(f, [free, 'Zutanita']);
});

test('C1: a reason that is not of the list is refused by every door, and nothing is withdrawn', t => {
  const f = proposalsFixture(t);
  const id = f.seed('a', TUESDAY);
  for (const reason_code of ['Wrong', '', 'because', null, 7, ['wrong']]) {
    f.main(store => assert.throws(() => store.execute(scope, 'revoke', revoke(id, 1, {reason_code})), invalid));
    assert.throws(() => parseBatch(batchOf([], [revoke(id, 1, {reason_code})])), invalid);
    assert.throws(() => propose(f, 'revoke', {...revokeInput(id), reason_code}), invalid);
    assert.throws(() => propose(f, 'correct', correction(id, FRIDAY, 'c', {reason_code})), invalid);
    // A reason of a replacement, on a note that replaces none.
    assert.throws(() => parseBatch(batchOf([note('n', FRIDAY, {reason_code: 'wrong'})])), invalid);
  }
  assert.equal(get(f.database, id)[0].status, 'current');
});

test('C1: the reason binds the key and the yes, and a request without it is the one it always was', t => {
  const f = proposalsFixture(t);
  const id = f.seed('a', TUESDAY);
  const plain = propose(f, 'revoke', revokeInput(id, 'plain'));
  assert.equal(plain.payload_hash, sha({operation: 'revoke', record_id: id, expected_version: 1, reason: 'dato sintético equivocado',
    provenance: {source_ref: 'fixture:client', observed_at: '2026-12-20T09:00:00.000Z'}}));
  const coded = propose(f, 'revoke', {...revokeInput(id, 'coded'), reason_code: 'private'});
  assert.notEqual(coded.payload_hash, plain.payload_hash);
  assert.match(f.cli('show', [coded.proposal_id]).stdout, /no debe guardarse/);
  assert.equal(reply(f.cli('show', [coded.proposal_id, '--json'])).proposal.reason_code, 'private');
  f.main(store => {
    const first = store.execute(scope, 'revoke', revoke(id, 1, {reason_code: 'wrong'}));
    assert.deepEqual(store.execute(scope, 'revoke', revoke(id, 1, {reason_code: 'wrong'})), first);
    assert.throws(() => store.execute(scope, 'revoke', revoke(id, 1, {reason_code: 'private'})), {code: 'CONFLICT'});
  });
});

test('C1: correcting is not withdrawing: get tells one from the other, also what derives from it', t => {
  const f = proposalsFixture(t);
  const [first, derived, gone] = [f.seed('a', TUESDAY), f.seed('d', 'resumen del riego'), f.seed('g', 'amapola')];
  f.main(store => store.execute(scope, 'claim_add', {idempotency_key: 'k', statement: 'riego',
    support: [{record_id: first, group: 'g'}, {record_id: derived, derived_from: first}]}));
  const second = correct(f, first, THURSDAY, 'c', {reason_code: 'outdated'});
  f.main(store => store.execute(scope, 'revoke', revoke(gone, 1, {reason_code: 'wrong'})));
  const [a, d, g] = get(f.database, first, derived, gone);
  assert.deepEqual([a.status, a.reason_code, a.via, a.replaced_by, a.current], ['replaced', 'outdated', 'terminal', second, second]);
  assert.deepEqual([d.status, d.reason_code, d.via, d.replaced_by, d.current], ['withdrawn', 'outdated', 'terminal', null, null]);
  assert.deepEqual([g.status, g.reason_code, g.replaced_by], ['withdrawn', 'wrong', null]);
  assert.doesNotMatch(JSON.stringify([a, d, g]), /martes|resumen|amapola/);
});

test('C1: the reasons written before are erased if they repeat a withdrawn text; the others stay here and are not copied', t => {
  const f = proposalsFixture(t);
  const withdrawnText = 'la amapola azul se planta en marzo';
  f.main(store => store.execute(scope, 'revoke', revoke((store.execute(scope, 'observe', note('g', withdrawnText)) as Json).record_id)));
  const [a, b] = [f.seed('a', TUESDAY), f.seed('b', 'otra nota')];
  correct(f, a, THURSDAY, 'c1');
  correct(f, b, 'otra nota cambiada', 'c2');
  // As the version before left them: a free text beside the link, and a database that nobody has looked at.
  const db = new DatabaseSync(f.database);
  const put = db.prepare('UPDATE supersessions SET reason=? WHERE old_id=?');
  put.run(`antes ponía «${withdrawnText.toUpperCase()}», y no`, a);
  put.run('cambió el proveedor', b);
  db.exec("DELETE FROM cortex_meta WHERE key<>'restore_mark'; PRAGMA user_version = 2");
  db.close();
  f.main(() => {});
  assert.deepEqual(f.main(store => store.supersessions(scope.namespace)).map(row => row.reason), [null, 'cambió el proveedor']);
  absent(f, ['AMAPOLA AZUL']);
  assert.match(f.cli('history').stdout, /cambió el proveedor/);
  assert.doesNotMatch(JSON.stringify([exported(f.database, {history: true}), get(f.database, a, b)]), /proveedor|AMAPOLA/);
});

// A database with a withdrawn text and three replaced notes, `reasons` beside their links as the version before left them.
// `whenCompared` runs, with another connection that never waits, each time the next open makes a mark to compare one.
function oldReasons(t: TestContext, reasons: Array<string | null>, whenCompared: (other: DatabaseSync, ids: string[]) => void) {
  const f = proposalsFixture(t);
  f.main(store => store.execute(scope, 'revoke', revoke((store.execute(scope, 'observe', note('g', AZURE)) as Json).record_id)));
  const ids = reasons.map((_, i) => f.seed(`o${i}`, `nota ${i}`));
  ids.forEach((id, i) => correct(f, id, `nota cambiada ${i}`, `c${i}`));
  const other = new DatabaseSync(f.database);
  t.after(() => other.close());
  ids.forEach((id, i) => other.prepare(PUT_REASON).run(reasons[i], id));
  other.exec("DELETE FROM cortex_meta WHERE key='reasons_checked'; PRAGMA busy_timeout = 0");
  const hmac = Object.getPrototypeOf(createHmac('sha256', 'k'));
  const update = hmac.update;
  t.mock.method(hmac, 'update', function (this: unknown, ...given: unknown[]) {
    whenCompared(other, ids);
    return update.apply(this, given);
  });
  f.main(() => {});
  t.mock.restoreAll();
  return f.main(store => store.supersessions(scope.namespace)).map(row => row.reason);
}
const AZURE = 'la amapola azul se planta en marzo';
const PUT_REASON = 'UPDATE supersessions SET reason=? WHERE old_id=?';

test('C1: another command can write while the reasons written before are compared', t => {
  let [compared, locked] = [0, 0];
  const left = oldReasons(t, [`antes ponía «${AZURE}», y no`, 'cambió el proveedor', `era ${AZURE}`], other => {
    compared += 1;
    try { other.exec('BEGIN IMMEDIATE; ROLLBACK'); } catch { locked += 1; }
  });
  assert.ok(compared > 3, `${compared} marks were made`);
  assert.equal(locked, 0, `${locked} of ${compared} comparisons kept the others from writing`);
  assert.deepEqual(left, [null, 'cambió el proveedor', null]);
});

test('C1: a reason that an older program writes while the others are compared is compared too', t => {
  let written = false;
  const left = oldReasons(t, ['cambió el proveedor', null], (other, ids) => {
    if (!written) other.prepare(PUT_REASON).run(`era ${AZURE}`, ids[1]);
    written = true;
  });
  assert.equal(written, true);
  assert.deepEqual(left, ['cambió el proveedor', null]);
});

// Every stretch of a reason that is mostly punctuation or single letters is a candidate: 1024 bytes of them would keep
// the first open busy for many minutes. Past a ceiling the reason is erased without comparing, the safe side.
const PROSE = 'porque el equipo de prueba cambió de proveedor en otoño, y el riego pasó a otro turno; '.repeat(11).slice(0, 1000);

test('C1: an old reason with too many places to cut is erased without comparing them all; long prose is compared and kept', t => {
  let compared = 0;
  const left = oldReasons(t, ['a.'.repeat(512), PROSE], () => {
    compared += 1;
    assert.ok(compared <= 100_000, 'the comparison of one reason has no ceiling');
  });
  assert.deepEqual(left, [null, PROSE]);
  assert.ok(compared > 1000, `${compared} marks were made`);
});

test('C1: with nothing withdrawn, an old reason with many places to cut is kept', t => {
  const f = proposalsFixture(t);
  const id = f.seed('a', TUESDAY);
  correct(f, id, THURSDAY, 'c');
  const db = new DatabaseSync(f.database);
  db.prepare(PUT_REASON).run('a.'.repeat(512), id);
  db.exec("DELETE FROM cortex_meta WHERE key='reasons_checked'");
  db.close();
  assert.deepEqual(f.main(store => store.supersessions(scope.namespace)).map(row => row.reason), ['a.'.repeat(512)]);
});

// ── C2: what get and the history say ───────────────────────────────────────

test('C2: the chain reaches the note in force through corrections, and says that there is none once it is withdrawn', t => {
  const f = proposalsFixture(t);
  const first = f.seed('a', TUESDAY);
  const second = correct(f, first, THURSDAY, 'c1', {reason_code: 'wrong'});
  const third = correct(f, second, FRIDAY, 'c2', {reason_code: 'outdated'});
  let [a, b, c] = get(f.database, first, second, third);
  assert.deepEqual([a.status, a.reason_code, a.replaced_by, a.current], ['replaced', 'wrong', second, third]);
  assert.deepEqual([b.status, b.reason_code, b.replaced_by, b.current], ['replaced', 'outdated', third, third]);
  assert.deepEqual([c.status, c.text, c.replaces, c.earlier_versions], ['current', FRIDAY, [second], 2]);
  const plain = get(f.database, f.seed('p', 'amapola'))[0];
  assert.deepEqual([plain.replaces, plain.earlier_versions], [[], 0]);
  // An old version withdrawn alone: it is no longer history, and what is in force does not change.
  f.main(store => store.execute(scope, 'revoke', revoke(first, 2, {reason_code: 'private'})));
  [a, b, c] = get(f.database, first, second, third);
  assert.deepEqual([a.status, a.reason_code, a.replaced_by, a.current], ['withdrawn', 'private', second, third]);
  assert.deepEqual([b.status, c.replaces, c.earlier_versions], ['replaced', [second], 1]);
  f.main(store => store.execute(scope, 'revoke', revoke(third, 1, {reason_code: 'wrong'})));
  [a, b, c] = get(f.database, first, second, third);
  assert.deepEqual([a, b, c].map(row => [row.status, row.reason_code, row.replaced_by, row.current]),
    [['withdrawn', 'private', second, null], ['withdrawn', 'wrong', third, null], ['withdrawn', 'wrong', null, null]]);
});

test('C2: beside a newer ledger get says replaced or withdrawn, and that the rest is not stated', t => {
  const f = proposalsFixture(t);
  const [first, gone] = [f.seed('a', TUESDAY), f.seed('g', 'amapola')];
  copyFileSync(f.database, join(f.dir, 'kept-copy'));
  correct(f, first, THURSDAY, 'c');
  f.main(store => store.execute(scope, 'revoke', revoke(gone, 1, {reason_code: 'wrong'})));
  copyFileSync(join(f.dir, 'kept-copy'), f.database);
  const unknown = {reason_code: null, via: 'unknown', at: null, replaced_by: null, current: null};
  assert.deepEqual(get(f.database, first, gone),
    [{record_id: first, status: 'replaced', ...unknown}, {record_id: gone, status: 'withdrawn', ...unknown}]);
});

test('C2: the old text comes out through the history read alone, twenty versions at a time', t => {
  const f = proposalsFixture(t);
  let id = f.seed('n0', 'amapola número 0');
  const ids = [id];
  f.main(store => {
    for (let i = 1; i < 25; i++) {
      const done = runBatch(store, scope, parseBatch(batchOf([note(`n${i}`, `amapola número ${i}`,
        {replaces: [{record_id: id, expected_version: 1}]})])));
      ids.push(id = done.observe[0].record_id);
    }
  });
  const pages = reading(f.database, store => {
    const read = store.reader(scope);
    const first = read.history({record_id: ids[3]}) as Json;
    assert.deepEqual([first.total, first.versions.length, first.next], [25, 20, 20]);
    const last = read.history({record_id: ids[3], skip: first.next}) as Json;
    assert.deepEqual([last.total, last.versions.length, last.next], [25, 5, null]);
    for (const bad of [{}, {record_id: ''}, {record_id: id, skip: -1}, {record_id: id, skip: 1.5}, {record_id: id, limit: 100}]) {
      assert.throws(() => read.history(bad), invalid);
    }
    assert.throws(() => read.history({record_id: id, namespace: 'other'}), {code: 'UNAUTHORIZED'});
    assert.deepEqual(read.history({record_id: 'absent'}), {total: 0, versions: [], next: null});
    assert.deepEqual(store.reader({...scope, namespace: 'other'}).history({record_id: id}), {total: 0, versions: [], next: null});
    const steps = [{op: 'get', record_ids: ids}, {op: 'list', limit: 50, text: true}, {op: 'search', query: 'amapola', limit: 50, text: true},
      {op: 'find', query: 'amapola número', limit: 50, text: true}];
    assert.deepEqual([...JSON.stringify([read.batch({schema_version: 1, steps}), store.execute(scope, 'export', {})])
      .matchAll(/amapola número (\d+)/g)].map(found => found[1]), ['24', '24', '24', '24', '24']);
    return [...first.versions, ...last.versions] as Json[];
  });
  assert.deepEqual(pages.map(version => [version.record_id, version.text]), ids.map((name, i) => [name, `amapola número ${i}`]));
  assert.deepEqual([pages[0].state, pages[0].reason_code, pages[0].via, pages[24].state], ['replaced', 'other', 'direct', 'current']);
  // The terminal gives all of them, page after page.
  assert.equal(reply(f.cli('history', [id, '--with-text', '--json'])).versions.length, 25);
});

// ── C3: one note for several ───────────────────────────────────────────────

const several = (f: Fixture) => [f.seed('a', TUESDAY), f.seed('b', THURSDAY), f.seed('c', `${THURSDAY}\ny también los domingos`)];
const MERGED = 'El invernadero de prueba se riega martes y jueves';

test('C3: the view shows the whole text of every note and how many they are, and one yes replaces them all', t => {
  const f = proposalsFixture(t);
  const ids = several(f);
  const p = propose(f, 'correct', correction(ids, MERGED, 'm', {reason_code: 'duplicate'}));
  const human = f.cli('show', [p.proposal_id]).stdout;
  for (const text of [TUESDAY, THURSDAY, 'y también los domingos', MERGED, ...ids, 'estaba repetido']) assert.ok(human.includes(text), text);
  assert.match(human, /3 recuerdos/);
  assert.match(human, /se conservan como historia/);
  assert.match(human, /todos a la vez o ninguno/);
  const data = reply(f.cli('show', [p.proposal_id, '--json'])).proposal;
  assert.deepEqual([data.effect.code, data.replaces.map((row: Json) => [row.record_id, row.text.exact])],
    ['replaces', [[ids[0], TUESDAY], [ids[1], THURSDAY], [ids[2], `${THURSDAY}\ny también los domingos`]]]);
  assert.match(f.cli('accept', [p.proposal_id, '--hash', p.payload_hash]).stdout, /3 recuerdos/);
  const merged = reply(accept(f, p)).applied.record_id;
  const [now, ...old] = get(f.database, merged, ...ids);
  assert.deepEqual([now.text, now.replaces, now.earlier_versions], [MERGED, ids, 3]);
  for (const row of old) assert.deepEqual([row.status, row.reason_code, row.replaced_by], ['replaced', 'duplicate', merged]);
  assert.deepEqual(texts(f.database, ids[1]), [TUESDAY, THURSDAY, `${THURSDAY}\ny también los domingos`, MERGED]);
  // Withdrawing it erases them all.
  const leaving = propose(f, 'revoke', revokeInput(merged, 'r'));
  assert.equal(reply(f.cli('show', [leaving.proposal_id, '--json'])).proposal.previous_versions, 3);
  reply(accept(f, leaving));
  assert.deepEqual(texts(f.database, ids[0]), [null, null, null, null]);
  absent(f, ['se riega']);
});

test('C3: from one to twenty notes, none twice; a list of one is the same request as naming it', t => {
  const f = proposalsFixture(t);
  const ids = f.main(store => runBatch(store, scope, parseBatch(batchOf(Array.from({length: 21}, (_, i) => note(`n${i}`, `amapola ${i}`))))))
    .observe.map(row => row.record_id);
  for (const target of [[], ids, [ids[0], ids[0]]]) {
    assert.throws(() => propose(f, 'correct', correction(target, MERGED, 'x')), invalid, String(target.length));
    const replaces = target.map(record_id => ({record_id, expected_version: 1}));
    assert.throws(() => parseBatch(batchOf([note('x', MERGED, {replaces})])), invalid);
  }
  assert.throws(() => propose(f, 'correct', {...correction([ids[0]], MERGED, 'x'), record_id: ids[1]}), invalid);
  assert.throws(() => propose(f, 'correct', {...correction([ids[0]], MERGED, 'x'), replaces: [{record_id: ids[0]}]}), invalid);
  const hashes = [ids[20], [ids[20]]].map((target, i) => propose(f, 'correct', correction(target, MERGED, `one-${i}`)).payload_hash);
  assert.equal(hashes[0], hashes[1]);
  const merged = correct(f, ids.slice(0, 20), MERGED, 'twenty');
  assert.deepEqual([get(f.database, merged)[0].earlier_versions, get(f.database, ids[20])[0].status], [20, 'current']);
});

test('C3: one note that cannot be replaced leaves all of them as they were', t => {
  const f = proposalsFixture(t);
  const ids = several(f);
  const before = get(f.database, ...ids);
  const waiting = propose(f, 'correct', correction(ids, MERGED, 'm'));
  const missing = propose(f, 'correct', correction([ids[0], 'no-such-note'], MERGED, 'n'));
  const stale = propose(f, 'correct', {...correction(ids, MERGED, 's'),
    replaces: [...ids.slice(1), ids[0]].map((record_id, i) => ({record_id, expected_version: i === 2 ? 2 : 1}))});
  for (const [p, code] of [[missing, 'NOT_FOUND'], [stale, 'STALE_VERSION']] as const) {
    assert.match(reply(f.cli('show', [p.proposal_id, '--json'])).proposal.effect.code, /^nothing_/);
    const run = accept(f, p);
    assert.deepEqual([run.status, JSON.parse(run.stdout).error], [1, code]);
    assert.deepEqual(get(f.database, ...ids), before);
  }
  f.main(store => {
    for (const [observe, retire, code] of [
      [[note('x', MERGED, {replaces: [{record_id: ids[0], expected_version: 1}, {record_id: 'no-such-note', expected_version: 1}]})], [], 'NOT_FOUND'],
      [[note('x', MERGED, {replaces: [{record_id: ids[0], expected_version: 1}, {record_id: ids[1], expected_version: 2}]})], [], 'STALE_VERSION'],
      [[note('x', MERGED, {replaces: [{record_id: ids[0], expected_version: 1}]})], [revoke('no-such-note')], 'NOT_FOUND'],
    ] as Array<[Json[], Json[], string]>) {
      assert.throws(() => runBatch(store, scope, parseBatch(batchOf(observe, retire))), {code});
    }
  });
  // The same note asked to leave twice in one batch.
  const twice = {replaces: [{record_id: ids[0], expected_version: 1}]};
  assert.throws(() => parseBatch(batchOf([note('x', MERGED, twice)], [revoke(ids[0])])), invalid);
  assert.throws(() => parseBatch(batchOf([note('x', MERGED, twice), note('y', FRIDAY, twice)])), invalid);
  assert.deepEqual(get(f.database, ...ids), before);
  // One of them withdrawn while the person was reading.
  f.main(store => store.execute(scope, 'revoke', revoke(ids[2])));
  assert.equal(JSON.parse(accept(f, waiting).stdout).error, 'STALE_VERSION');
  assert.deepEqual(get(f.database, ids[0], ids[1]), before.slice(0, 2));
});

test('C3: the merged note keeps the kind and project that all of them share', t => {
  const f = proposalsFixture(t);
  const ids = f.main(store => ['regla', 'dato'].map((kind, i) => (store.execute(scope, 'observe',
    note(`n${i}`, `amapola ${i}`, {kind, project: 'alfa'})) as Json).record_id as string));
  const p = propose(f, 'correct', correction(ids, MERGED, 'm'));
  const data = reply(f.cli('show', [p.proposal_id, '--json'])).proposal;
  assert.deepEqual([data.kind, data.project.exact, data.replaces.map((row: Json) => row.kind.exact)], [null, 'alfa', ['regla', 'dato']]);
  const [now] = get(f.database, reply(accept(f, p)).applied.record_id);
  assert.deepEqual([now.kind, now.project], [null, 'alfa']);
});

test('C3: a batch replaces and retires at once, answers the same again, and without a link it still erases', t => {
  const f = proposalsFixture(t);
  const [a, b, c] = several(f);
  const [plain, other] = [f.seed('p', 'amapola suelta'), f.seed('o', 'amapola otra')];
  const input = JSON.stringify(batchOf([
    note('m', MERGED, {reason_code: 'duplicate', replaces: [a, b].map(record_id => ({record_id, expected_version: 1}))}),
    note('s', 'amapola nueva')], [revoke(plain, 1, {reason_code: 'wrong'})]));
  const send = () => spawnSync(process.execPath, [...NODE_FLAGS, 'src/cli.ts', 'batch', f.scopePath, f.database],
    {cwd: root, encoding: 'utf8', input});
  const first = reply(send());
  const again = reply(send());
  assert.deepEqual(again.observe, first.observe.map((row: Json) => ({...row, replayed: true})));
  assert.equal(again.watermark, first.watermark);
  // The code it gives is the one a later command finds.
  assert.equal(first.watermark, f.main(store => store.watermark(scope.namespace)));
  const merged = first.observe[0].record_id;
  const [now, ra, rb, rp, rc] = get(f.database, merged, a, b, plain, c);
  assert.deepEqual([now.replaces, now.earlier_versions, now.entered_via], [[a, b], 2, 'direct']);
  assert.deepEqual([ra, rb].map(row => [row.status, row.reason_code, row.via, row.replaced_by]),
    Array(2).fill(['replaced', 'duplicate', 'direct', merged]));
  assert.deepEqual([rp.status, rp.replaced_by, rc.status], ['withdrawn', null, 'current']);
  assert.deepEqual(texts(f.database, plain), [null]);
  absent(f, ['amapola suelta']);
  // Another list under the same key is another request.
  f.main(store => assert.throws(() => runBatch(store, scope, parseBatch(batchOf([note('m', MERGED,
    {reason_code: 'duplicate', replaces: [{record_id: other, expected_version: 1}]})]))), {code: 'CONFLICT'}));
  // A batch that only replaces gives the code too: the ledger names the notes it replaced.
  const only = f.main(store => runBatch(store, scope, parseBatch(batchOf([note('z', 'amapola última',
    {replaces: [{record_id: other, expected_version: 1}]})]))));
  assert.equal(only.watermark, f.main(store => store.watermark(scope.namespace)));
  f.main(store => assert.throws(() => store.execute(scope, 'observe', note('q', FRIDAY,
    {replaces: [{record_id: merged, expected_version: 1}]})), invalid));
});

// Every cut of a command from its first ledger line to its end: before it nothing has left the transaction.
async function cuts(make: () => {f: Fixture; run: (env: Json) => Promise<{signal: NodeJS.Signals | null; stderr: string}>;
  check: (label: string) => void}) {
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
      one.check(`step ${n} ${all[n - 1]}`);
    }
  }));
}
// All of them current and no new one, or the new one current and all of them its history.
function allOrNone(f: Fixture, ids: string[], label: string): boolean {
  const rows = get(f.database, ...ids);
  const by = reading(f.database, store => store.sameText(scope.namespace, MERGED).identical);
  if (by.length === 0) assert.deepEqual(rows.map(row => row.status), ids.map(() => 'current'), label);
  else {
    assert.deepEqual(rows.map(row => [row.status, row.current]), ids.map(() => ['replaced', by[0]]), label);
    assert.equal(texts(f.database, by[0]).filter(text => text !== null).length, ids.length + 1, label);
  }
  return by.length > 0;
}

test('C3: a yes to several notes cut at any step replaces all of them or none', {timeout: HANG_MS}, async t => {
  await cuts(() => {
    const f = proposalsFixture(t);
    const ids = several(f);
    const p = propose(f, 'correct', correction(ids, MERGED, 'm'));
    return {f, run: env => f.launch('accept', [p.proposal_id, '--hash', p.payload_hash, '--json'], {hook: true, env}), check: label => {
      const done = allOrNone(f, ids, label);
      const said = f.cli('reject', [p.proposal_id]);
      assert.equal(allOrNone(f, ids, label), done, label);
      if (!done) assert.match(said.stdout, /No se ha cambiado ningún recuerdo/, label);
    }};
  });
});

test('C3: a batch that replaces several and retires another, cut at any step, does all or nothing', {timeout: HANG_MS}, async t => {
  await cuts(() => {
    const f = proposalsFixture(t);
    const ids = several(f);
    const gone = f.seed('g', 'amapola suelta');
    const input = JSON.stringify(batchOf([note('m', MERGED, {replaces: ids.map(record_id => ({record_id, expected_version: 1}))})], [revoke(gone)]));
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
      const done = allOrNone(f, ids, label);
      if (done) assert.equal(get(f.database, gone)[0].status, 'withdrawn', label);
      // Sent again, it ends in the same place whatever the cut left.
      f.main(store => runBatch(store, scope, parseBatch(JSON.parse(input))));
      assert.equal(allOrNone(f, ids, label), true, label);
      assert.equal(get(f.database, gone)[0].status, 'withdrawn', label);
      absent(f, ['amapola suelta']);
    }};
  });
});

// ── C4: the copy ───────────────────────────────────────────────────────────

// A note replaced twice, one replaced and then withdrawn, one withdrawn and one never touched.
function varied(t: TestContext) {
  const f = proposalsFixture(t);
  const first = f.seed('a', TUESDAY);
  const second = correct(f, first, THURSDAY, 'c1', {reason_code: 'wrong'});
  const third = correct(f, second, FRIDAY, 'c2', {reason_code: 'outdated'});
  const old = f.seed('o', 'amapola vieja');
  const now = correct(f, old, 'amapola nueva', 'c3');
  f.main(store => store.execute(scope, 'revoke', revoke(old, 2, {reason_code: 'private'})));
  const gone = f.seed('g', 'amapola retirada');
  reply(accept(f, propose(f, 'revoke', {...revokeInput(gone), reason_code: 'duplicate'})));
  return {f, chain: [first, second, third], old, now, gone, live: f.seed('l', 'amapola viva')};
}
const every = (v: ReturnType<typeof varied>) => [...v.chain, v.old, v.now, v.gone, v.live];

test('C4: a plain copy leaves the replaced texts out, says how many, and brings back why, by which door, when and by what', t => {
  const v = varied(t);
  const bundle = exported(v.f.database);
  assert.deepEqual([bundle.schema_version, bundle.history, bundle.history_left_out], [4, [], 2]);
  assert.doesNotMatch(JSON.stringify(bundle), /martes|jueves|amapola vieja|amapola retirada/);
  assert.equal(reading(v.f.database, store => (store.execute(scope, 'status', {}) as Json).backup.bytes), Buffer.byteLength(JSON.stringify(bundle)));
  const path = restored(v.f, 'plain', bundle);
  assert.deepEqual(get(path, ...every(v)), get(v.f.database, ...every(v)));
  const versions = reading(path, store => store.history(scope.namespace, v.chain[2]));
  assert.deepEqual(versions.map(version => [version.record_id, version.state, version.text, version.reason_code]),
    [[v.chain[0], 'replaced', null, 'wrong'], [v.chain[1], 'replaced', null, 'outdated'], [v.chain[2], 'current', FRIDAY, null]]);
  const human = spawnSync(process.execPath, [...NODE_FLAGS, 'src/cli.ts', 'export', v.f.scopePath, path], {cwd: root, encoding: 'utf8', input: '{}'});
  // Exported again it is the same copy, and it still says what it does not have.
  assert.deepEqual(reply(human), bundle);
  assert.deepEqual([exported(path, {history: true}).history, exported(path, {history: true}).history_left_out], [[], 2]);
  // An old version whose text is not here can still be withdrawn, so that no other copy brings it back.
  f2(path, store => store.execute(scope, 'revoke', revoke(v.chain[0], 2, {reason_code: 'private'})));
  assert.deepEqual([get(path, v.chain[0])[0].status, get(path, v.chain[2])[0].earlier_versions], ['withdrawn', 1]);
  const back = restored(v.f, 'after', exported(v.f.database, {history: true}), path);
  assert.deepEqual(texts(back, v.chain[2]), [null, THURSDAY, FRIDAY]);
});
const f2 = <T>(path: string, use: (store: Store) => T): T => {
  const store = new Store(path);
  try { return use(store); } finally { store.close(); }
};

test('C4: a copy with the history brings the old texts back as history, never as current', t => {
  const v = varied(t);
  const bundle = exported(v.f.database, {history: true});
  assert.deepEqual([bundle.history.map((row: Json) => row.text).sort(), bundle.history_left_out], [[THURSDAY, TUESDAY], 0]);
  assert.doesNotMatch(JSON.stringify(bundle), /amapola vieja|amapola retirada/);
  assert.doesNotMatch(JSON.stringify(bundle.records), /martes|jueves/);
  const path = restored(v.f, 'full', bundle);
  assert.deepEqual(get(path, ...every(v)), get(v.f.database, ...every(v)));
  assert.deepEqual(reading(path, store => store.history(scope.namespace, v.chain[0])),
    reading(v.f.database, store => store.history(scope.namespace, v.chain[0])));
  assert.deepEqual(exported(path, {history: true}), bundle);
  reading(path, store => {
    for (const operation of ['search', 'find'] as const) {
      for (const query of ['martes', 'jueves']) assert.deepEqual((store.execute(scope, operation, {query, limit: 5}) as Json).hits, []);
    }
  });
  // Withdrawn there, all of it goes.
  f2(path, store => store.execute(scope, 'revoke', revoke(v.chain[2])));
  absent(v.f, ['se riega los'], 'full');
  for (const history of ['yes', 1, null]) assert.throws(() => exported(v.f.database, {history}), invalid);
});

test('C4: the order of the versions of notes replaced within one instant survives the copy', t => {
  const f = proposalsFixture(t);
  const ids = several(f);
  const merged = correct(f, ids, MERGED, 'm');
  const last = correct(f, merged, FRIDAY, 'n');
  const path = restored(f, 'copy', exported(f.database, {history: true}));
  assert.deepEqual(reading(path, store => store.history(scope.namespace, last).map(version => version.record_id)), [...ids, merged, last]);
});

test('C4: the copies of versions 1, 2 and 3 are restored, and what they do not say is said not to be stated', t => {
  const v = varied(t);
  const {departures, history, history_left_out, ...rest} = exported(v.f.database);
  const three = seal({...rest, schema_version: 3});
  const plain = rest.records.map(({kind, project, entered_via, principal, ...row}: Json) => row);
  const base = {namespace: scope.namespace, records: plain, record_hashes: plain.map(sha)};
  const copies = [three, seal({schema_version: 2, ...base, withdrawals: rest.withdrawals, withdrawal_hashes: rest.withdrawal_hashes, watermark: rest.watermark}),
    {...seal({schema_version: 1, ...base})}];
  for (const copy of copies) {
    const path = join(v.f.dir, `v${copy.schema_version}.sqlite`);
    copyFileSync(v.f.database + '.withdrawn', path + '.withdrawn');
    reply(spawnSync(process.execPath, [...NODE_FLAGS, 'src/cli.ts', 'restore', v.f.scopePath, path], {cwd: root, encoding: 'utf8',
      input: JSON.stringify(copy), env: {...process.env, CORTEX_WITHDRAWAL_WATERMARK: rest.watermark}}));
    const got = new Map(get(path, ...every(v)).map(row => [row.record_id, row]));
    const when = new Map(rest.records.map((row: Json) => [row.id, row.withdrawn_at]));
    // The ledger still says which were replaced and by what; nobody says why.
    assert.deepEqual(got.get(v.chain[0]), {record_id: v.chain[0], status: 'replaced', reason_code: null, via: 'unknown',
      at: when.get(v.chain[0]), replaced_by: v.chain[1], current: v.chain[2]});
    for (const id of [v.old, v.gone]) {
      assert.deepEqual(got.get(id), {record_id: id, status: 'withdrawn', reason_code: null, via: 'unknown', at: when.get(id),
        replaced_by: null, current: null});
    }
    assert.equal(got.get(v.live)!.text, 'amapola viva');
  }
});

test('C4: a copy whose history does not fit its notes is refused whole', t => {
  const v = varied(t);
  const bundle = exported(v.f.database, {history: true});
  const [first, second, third] = v.chain;
  const depart = (id: string, how: string, change: Json) => ({departures: bundle.departures.map((row: Json) =>
    row.record_id === id && row.how === how ? {...row, ...change} : row)});
  const bad: Json[] = [
    {history: [...bundle.history, {record_id: v.gone, text: 'amapola retirada'}]},
    {history: [...bundle.history, {record_id: v.live, text: 'x'}]},
    {history: [...bundle.history, {record_id: v.old, text: 'amapola vieja'}]},
    {history: [bundle.history[0], bundle.history[0]]},
    {history: [{...bundle.history[0], text: ''}, bundle.history[1]]},
    {history: undefined}, {departures: undefined}, {departures: []}, {history_left_out: 1}, {history_left_out: -1},
    depart(first, 'replaced', {replaced_by: 'no-such-note'}), depart(first, 'replaced', {replaced_by: first}),
    depart(second, 'replaced', {replaced_by: first}), depart(first, 'replaced', {reason_code: 'because'}),
    depart(first, 'replaced', {via: 'person'}), depart(first, 'replaced', {at: 'ayer'}), depart(first, 'replaced', {how: 'moved'}),
    depart(first, 'replaced', {record_id: v.live}), depart(v.gone, 'withdrawn', {replaced_by: third}),
    {departures: [...bundle.departures, bundle.departures[0]]},
  ];
  bad.forEach((change, i) => {
    const {run, path} = restore(v.f, `bad${i}`, seal({...bundle, ...change}));
    assert.match(run.stderr, /INVALID_BUNDLE/, String(i));
    assert.equal(run.stdout, '');
    assert.equal(existsSync(path) && readFileSync(path).includes(Buffer.from('se riega')), false);
  });
  // Changed after it was sealed.
  assert.match(restore(v.f, 'unsealed', {...bundle, history: []}).run.stderr, /INVALID_BUNDLE/);
});

// ── C5: what was withdrawn does not come back ──────────────────────────────

test('C5: a copy with history, the note withdrawn, the copy restored, an old database put back and the request again bring no text back', t => {
  const f = proposalsFixture(t);
  const words = ['martes', 'jueves', 'viernes', 'domingos'];
  const ids = several(f);
  const input = batchOf([note('m', FRIDAY, {replaces: ids.map(record_id => ({record_id, expected_version: 1}))})]);
  const earlier = join(f.dir, 'before');
  copyFileSync(f.database, earlier);
  const merged = f.main(store => runBatch(store, scope, parseBatch(input))).observe[0].record_id as string;
  const all = [...ids, merged];
  const old = join(f.dir, 'kept');
  copyFileSync(f.database, old);
  const copies = [exported(f.database, {history: true}), exported(f.database)];
  const {watermark} = f.main(store => store.execute(scope, 'revoke', revoke(merged, 1, {reason_code: 'private'}))) as Json;
  const nothing = (path: string, label: string) => {
    reading(path, store => {
      for (const id of all) assert.deepEqual(store.history(scope.namespace, id).filter(version => version.text !== null), [], label);
      const read = store.reader(scope);
      const said = JSON.stringify([store.execute(scope, 'export', {history: true}), store.execute(scope, 'export', {}),
        read.batch({schema_version: 1, steps: [{op: 'get', record_ids: all}, {op: 'list', limit: 50, text: true},
          {op: 'search', query: 'riega', limit: 50, text: true}]}), store.supersessions(scope.namespace)]);
      for (const word of words) assert.equal(said.includes(word), false, `${label}: ${word}`);
      // A database from before the replacement does not have the note that made it.
      const rows = get(path, ...all).filter(row => row.status !== 'not_found');
      assert.ok(rows.length >= ids.length, label);
      assert.deepEqual([...new Set(rows.map(row => row.status))], ['withdrawn'], label);
    });
  };
  nothing(f.database, 'withdrawn');
  copies.forEach((bundle, i) => {
    const {path, run} = restore(f, `copy${i}`, {...bundle});
    reply(run);
    nothing(path, `copy ${i}`);
    absent(f, words, `copy${i}`);
    // The same order again, on what it left and on a new place, naming the notes to keep.
    assert.match(spawnSync(process.execPath, [...NODE_FLAGS, 'src/cli.ts', 'restore', f.scopePath, path], {cwd: root, encoding: 'utf8',
      input: JSON.stringify(bundle), env: {...process.env, CORTEX_WITHDRAWAL_WATERMARK: watermark}}).stderr, /TARGET_NOT_EMPTY/);
    const kept = restore(f, `keep${i}`, bundle, f.database, all.flatMap(id => ['--keep', id]));
    reply(kept.run);
    nothing(kept.path, `kept ${i}`);
    // Neither the request that made them nor the texts one by one.
    f2(path, store => {
      // Refused by the notes it names, which have left, before its own text is looked at.
      assert.throws(() => runBatch(store, scope, parseBatch(input)), {code: 'STALE_VERSION'});
      for (const text of [TUESDAY, THURSDAY, FRIDAY]) assert.throws(() => store.execute(scope, 'observe', note(text, text)), {code: 'WITHDRAWN_BEFORE'});
    });
    nothing(path, `copy ${i} asked again`);
  });
  for (const [name, path] of [['after the replacement', old], ['before it', earlier]]) {
    copyFileSync(path, f.database);
    if (path === old) nothing(f.database, name);
    f.main(store => {
      // The copy kept after the replacement still has its receipt: it answers it and brings nothing back.
      if (path === old) assert.deepEqual(runBatch(store, scope, parseBatch(input)).observe.map(row => [row.record_id, row.replayed]), [[merged, true]]);
      else assert.throws(() => runBatch(store, scope, parseBatch(input)), {code: 'WITHDRAWN_BEFORE'});
    });
    nothing(f.database, `${name}, asked again`);
    // Copied from there, it does not leave either.
    nothing(restored(f, `from-${path === old ? 'old' : 'earlier'}`, exported(f.database, {history: true})), `${name}, copied`);
  }
});

test('C5: an old text equal to one withdrawn under another number stops the restore, as a current one does', t => {
  const f = proposalsFixture(t);
  const first = f.seed('a', TUESDAY);
  const second = correct(f, first, FRIDAY, 'c');
  const bundle = exported(f.database, {history: true});
  const again = f.seed('again', TUESDAY);
  f.main(store => store.execute(scope, 'revoke', revoke(again)));
  const stopped = restore(f, 'stopped', bundle).run;
  assert.match(stopped.stderr, /WITHDRAWN_BEFORE/);
  assert.ok(stopped.stderr.includes(first) && !stopped.stderr.includes(second));
  const {path, run} = restore(f, 'kept', bundle, f.database, ['--keep', first]);
  reply(run);
  assert.deepEqual(texts(path, second), [TUESDAY, FRIDAY]);
});

test('C5: a no names nothing and the queue forgets the texts of a replacement of several', t => {
  const f = proposalsFixture(t);
  const ids = several(f);
  const p = propose(f, 'correct', correction(ids, 'amapola que no se guardará', 'm'));
  assert.match(f.cli('reject', [p.proposal_id]).stdout, /No se ha cambiado ningún recuerdo/);
  absent(f, ['amapola que no']);
  assert.deepEqual(get(f.database, ...ids).map(row => row.status), ids.map(() => 'current'));
  assert.equal(propose(f, 'observe', observeInput('later', 'otra')).payload_hash.length, 64);
});

// ── The schema ─────────────────────────────────────────────────────────────

test('a database of the version before is read as it is, and says that the reasons are not stated', t => {
  const v = varied(t);
  const db = new DatabaseSync(v.f.database);
  for (const {name} of db.prepare("SELECT name FROM sqlite_schema WHERE type='trigger' AND tbl_name='departures'").all()) db.exec(`DROP TRIGGER ${name}`);
  db.exec('DROP TABLE departures; PRAGMA user_version = 2');
  db.close();
  const before = get(v.f.database, ...every(v));
  const status = new Map(before.map(row => [row.record_id, [row.status, row.reason_code, row.replaced_by]]));
  assert.deepEqual([v.chain[0], v.old, v.gone, v.live].map(id => status.get(id)), [['replaced', null, v.chain[1]],
    ['withdrawn', null, v.now], ['withdrawn', null, null], ['current', undefined, undefined]]);
  assert.deepEqual(texts(v.f.database, v.chain[2]), [TUESDAY, THURSDAY, FRIDAY]);
  v.f.main(() => {});
  assert.deepEqual(get(v.f.database, ...every(v)), before);
  assert.deepEqual(new DatabaseSync(v.f.database).prepare('PRAGMA user_version').get()!.user_version, SCHEMA_VERSION);
});

test('the tables refuse a reason without its departure, and one that changes', t => {
  const v = varied(t);
  const db = new DatabaseSync(v.f.database);
  t.after(() => db.close());
  const add = (id: string, how: string, reason = "'wrong'", via = 'direct') =>
    `INSERT INTO departures VALUES('alpha','${id}','${how}',${reason},'${via}',NULL)`;
  for (const [name, sql] of [
    ['a current note withdrawn', add(v.live, 'withdrawn')], ['a current note replaced', add(v.live, 'replaced')],
    ['a note that is not there', add('nobody', 'withdrawn')], ['history that is withdrawn', add(v.chain[0], 'withdrawn')],
    ['another reason', `UPDATE departures SET reason_code='other' WHERE id='${v.gone}'`],
    ['a reason taken out', `DELETE FROM departures WHERE id='${v.gone}'`],
  ]) assert.throws(() => db.exec(sql), /impossible|constraint/i, name);
});

test('the annex of the record fields does not deny the history that a copy can carry', () => {
  const annex = readFileSync(new URL('../docs/specs/SC-006-A4-record-fields.md', import.meta.url), 'utf8');
  assert.doesNotMatch(annex, /still does not carry the history/);
  assert.match(annex, /\{"history": true\}.*\(SC-008-A5-replacement-history\.md\)/);
});
