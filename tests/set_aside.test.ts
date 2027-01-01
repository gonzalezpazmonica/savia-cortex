import { HANG_MS } from './support/hang.ts';
// SC-017: a note that no longer holds and has no replacement is set aside. It stops being used, stays stored and can be
// recovered as it was. Invented data only.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test, type TestContext } from 'node:test';
import { pathToFileURL } from 'node:url';
import { parseBatch, runBatch } from '../src/batch.ts';
import { Store } from '../src/store.ts';
import { NODE_FLAGS, OBSERVED, proposalsFixture, root, scope, type Json } from './support/proposals.ts';

type Fixture = ReturnType<typeof proposalsFixture>;

const SIGNING = 'Hasta el 30 de junio, los pedidos los firma Luis. Después no está decidido.';
const WATERING = 'Las macetas se riegan los martes. En agosto, también los viernes.';
const PHONE = 'El vivero abre a las nueve. El teléfono del vivero es 555 0101.';
const FENCE = 'La valla se pinta de verde. El bote está en el cobertizo.';

const note = (key: string, text: string, more: Json = {}): Json =>
  ({source_ref: `fixture:${key}`, observed_at: OBSERVED, text, idempotency_key: key, ...more});
const revoke = (id: string, version = 1) => ({record_id: id, expected_version: version, reason: 'sintético', idempotency_key: `r-${id}-${version}`});
const targets = (ids: string[]) => ids.map(record_id => ({record_id, expected_version: 1}));
const batchOf = (observe: Json[], retire: Json[] = []) => parseBatch({schema_version: 1, observe, retire});

function cortex(f: Fixture, args: string[], input?: Json, env: Json = {}) {
  return spawnSync(process.execPath, [...NODE_FLAGS, 'src/cli.ts', ...args],
    {cwd: root, encoding: 'utf8', input: input === undefined ? '' : JSON.stringify(input), env: {...process.env, ...env}, timeout: HANG_MS});
}
function ok(run: {status: number | null; stdout: string; stderr: string}) {
  assert.equal(run.status, 0, run.stderr);
  return JSON.parse(run.stdout) as Json;
}
function refused(run: {status: number | null; stderr: string}) {
  assert.equal(run.status, 1, run.stderr);
  return JSON.parse(run.stderr.split('\n')[0]) as {error: string; detail?: string};
}
const order = (f: Fixture, verb: 'set-aside' | 'recover', id: string, more: string[] = ['--yes'], version = 1) =>
  cortex(f, [verb, f.scopePath, f.database, id, '--version', String(version), ...more]);
const aside = (f: Fixture, id: string) => ok(order(f, 'set-aside', id));
const recover = (f: Fixture, id: string) => ok(order(f, 'recover', id));
const listed = (f: Fixture) => ok(cortex(f, ['set-aside', f.scopePath, f.database, '--list']));

function reading<T>(path: string, use: (store: Store) => T): T {
  const store = new Store(path, true);
  try { return use(store); } finally { store.close(); }
}
const steps = (path: string, ...asked: Json[]) => reading(path, store =>
  (store.reader(scope).batch({schema_version: 1, steps: asked}) as {steps: Json[]}).steps);
const get = (path: string, ...ids: string[]) => steps(path, {op: 'get', record_ids: ids})[0].records as Json[];
const status = (path: string, ...ids: string[]) => get(path, ...ids).map(row => row.status);
const plainGet = (path: string, id: string) => reading(path, store => store.execute(scope, 'get', {record_id: id})) as Json;
const history = (path: string, id: string) => reading(path, store => store.history(scope.namespace, id));
const exported = (path: string, input: Json = {}) => reading(path, store => store.execute(scope, 'export', input)) as Json;

// Everything that reads for use, as one text.
function used(path: string, ids: string[], words: string[] = ['pedidos', 'macetas', 'vivero', 'valla', 'firma']): string {
  return reading(path, store => {
    const read = store.reader(scope);
    return JSON.stringify([
      ids.map(id => { try { return store.execute(scope, 'get', {record_id: id}); } catch { return null; } }),
      words.map(query => [store.execute(scope, 'search', {query, limit: 50}), store.execute(scope, 'find', {query, limit: 50})]),
      read.batch({schema_version: 1, steps: [{op: 'get', record_ids: ids}, {op: 'list', limit: 50, text: true},
        ...words.map(query => ({op: 'search', query, limit: 50, text: true})),
        ...words.map(query => ({op: 'find', query, limit: 50, text: true}))]}),
    ]);
  });
}
const found = (path: string, query: string) => reading(path, store =>
  ((store.execute(scope, 'find', {query, limit: 9}) as {hits: Json[]}).hits).map(hit => hit.record_id));

// The bytes of the database and what is beside it.
const bytes = (f: Fixture) => readdirSync(f.dir).filter(name => name.startsWith('cortex.sqlite'))
  .map(name => readFileSync(join(f.dir, name)).toString('utf8')).join('');

// ── C1: the two orders ─────────────────────────────────────────────────────

test('C1: an order says what will happen, sets a note aside and another recovers it just as it was', t => {
  const f = proposalsFixture(t);
  const old = f.seed('a', 'Los pedidos los firma Ana.');
  const id = f.main(store => runBatch(store, scope, batchOf([note('s', SIGNING, {kind: 'norma', project: 'taller',
    replaces: targets([old])})]))).observe[0].record_id;
  const before = [get(f.database, id), history(f.database, id), plainGet(f.database, id), exported(f.database, {history: true})];

  const preview = ok(order(f, 'set-aside', id, []));
  assert.deepEqual([preview.applied, preview.record_id, preview.already, preview.record.text, preview.also_affected],
    [false, id, false, SIGNING, []]);
  assert.match(preview.detail, /--yes/);
  assert.deepEqual(status(f.database, id), ['current']);

  assert.deepEqual([aside(f, id).applied, aside(f, id).already], [true, true]);
  assert.deepEqual(status(f.database, id), ['set_aside']);

  const back = ok(order(f, 'recover', id, []));
  assert.deepEqual([back.applied, back.already, back.record.text], [false, false, SIGNING]);
  assert.deepEqual(status(f.database, id), ['set_aside']);
  assert.deepEqual([recover(f, id).already, recover(f, id).already], [false, true]);

  assert.deepEqual([get(f.database, id), history(f.database, id), plainGet(f.database, id), exported(f.database, {history: true})], before);
  assert.deepEqual(found(f.database, 'firma pedidos'), [id]);
});

test('C1: another version, an unknown note, a wrong shape and a missing database change nothing', t => {
  const f = proposalsFixture(t);
  const id = f.seed('s', SIGNING);
  assert.equal(refused(order(f, 'set-aside', id, ['--yes'], 2)).error, 'STALE_VERSION');
  assert.equal(refused(order(f, 'set-aside', 'none')).error, 'NOT_FOUND');
  for (const args of [['set-aside', f.scopePath, f.database, id], ['recover', f.scopePath, f.database],
    ['set-aside', f.scopePath, f.database, id, '--version', '1', '--other']]) assert.equal(cortex(f, args).status, 2, args.join(' '));
  const nowhere = join(f.dir, 'nowhere.sqlite');
  assert.equal(refused(cortex(f, ['set-aside', f.scopePath, nowhere, id, '--version', '1', '--yes'])).error, 'UNAVAILABLE');
  assert.equal(existsSync(nowhere), false);
  assert.deepEqual(status(f.database, id), ['current']);
});

// ── C2: not used while set aside ───────────────────────────────────────────

test('C2: a note set aside is in no read of use and is in the list that is asked for, with its text and date', t => {
  const f = proposalsFixture(t);
  const [id, other] = [f.seed('s', SIGNING), f.seed('w', WATERING)];
  aside(f, id);
  assert.ok(!used(f.database, [id, other]).includes('firma Luis'));
  assert.deepEqual(found(f.database, 'firma pedidos'), []);
  assert.equal(steps(f.database, {op: 'list', limit: 9})[0].total, 1);
  // The MCP reply has no way to name the state: no text, and not retired either.
  assert.deepEqual([plainGet(f.database, id).version, plainGet(f.database, id).text, plainGet(f.database, id).withdrawn_at], [1, null, null]);
  const list = listed(f);
  assert.deepEqual([list.total, list.next, list.notes.map((row: Json) => [row.record_id, row.text, row.via])],
    [1, null, [[id, SIGNING, 'terminal']]]);
  assert.match(list.notes[0].set_aside_at, /^\d{4}-\d\d-\d\dT/);
  // Every write that opens the database keeps the search index without it.
  f.seed('x', FENCE);
  assert.deepEqual(found(f.database, 'firma pedidos'), []);
  assert.ok(!used(f.database, [id]).includes('firma Luis'));
  recover(f, id);
  assert.deepEqual(found(f.database, 'firma pedidos'), [id]);
  assert.equal(listed(f).total, 0);
});

test('C2: what derives from a note set aside is not served until it is recovered, and the preview says so', t => {
  const f = proposalsFixture(t);
  const [source, derived, deeper] = [f.seed('s', SIGNING), f.seed('d', 'Luis firma también los albaranes de macetas.'),
    f.seed('e', 'Los albaranes de la valla van a Luis.')];
  const claim = f.main(store => (store.execute(scope, 'claim_add', {statement: SIGNING, idempotency_key: 'c',
    support: [{record_id: source, group: 'g'}, {record_id: derived, derived_from: source}, {record_id: deeper, derived_from: derived}]}) as Json).claim_id);
  const view = (which: string) => f.main(store => store.execute(scope, 'claim_view', {claim_id: claim, view: which})) as Json;
  const held = view('context');

  const preview = ok(order(f, 'set-aside', source, []));
  assert.deepEqual(preview.also_affected.toSorted(), [derived, deeper].toSorted());
  assert.match(preview.detail, /derive/);
  aside(f, source);
  const seen = used(f.database, [source, derived, deeper]) + JSON.stringify([view('context'), view('status'), view('citations'), view('explanation')]);
  for (const text of ['firma Luis', 'albaranes']) assert.ok(!seen.includes(text), text);
  assert.ok(!/withdrawn source/.test(seen), seen);
  assert.equal(view('status').state, 'abstain');
  assert.deepEqual(status(f.database, source, derived, deeper), ['set_aside', 'set_aside', 'set_aside']);
  // The list names what the person set aside.
  assert.deepEqual(listed(f).notes.map((row: Json) => row.record_id), [source]);
  // What derives is recovered with its source, not on its own.
  assert.equal(refused(order(f, 'recover', derived)).error, 'SET_ASIDE');
  assert.deepEqual(ok(order(f, 'recover', source, [])).also_affected.toSorted(), [derived, deeper].toSorted());
  recover(f, source);
  assert.deepEqual(view('context'), held);
  assert.deepEqual(status(f.database, source, derived, deeper), ['current', 'current', 'current']);
});

test('C2: nothing new rests on a note set aside, and nothing replaces it', t => {
  const f = proposalsFixture(t);
  const [id, other] = [f.seed('s', SIGNING), f.seed('w', WATERING)];
  aside(f, id);
  f.main(store => {
    assert.throws(() => runBatch(store, scope, batchOf([note('n', FENCE, {replaces: targets([id])})])), {code: 'SET_ASIDE'});
    assert.throws(() => store.execute(scope, 'claim_add', {statement: 'x', idempotency_key: 'c', support: [{record_id: id, group: 'g'}]}),
      {code: 'SET_ASIDE'});
    assert.throws(() => store.execute(scope, 'withdraw', {record_ids: [other], reason_record_id: id, idempotency_key: 'w'}), {code: 'SET_ASIDE'});
  });
  const p = f.propose('correct' as 'observe', {record_id: id, expected_version: 1, text: FENCE, reason: 'sintético',
    provenance: {source_ref: 'fixture:client', observed_at: OBSERVED}, idempotency_key: 'p'});
  const run = f.cli('accept', [p.proposal_id, '--hash', p.payload_hash, '--json']);
  assert.equal(refused(run).error, 'SET_ASIDE');
  assert.equal(f.shown(p.proposal_id).state, 'PENDING');
  assert.deepEqual(status(f.database, id, other), ['set_aside', 'current']);
});

// ── C3: three states ───────────────────────────────────────────────────────

test('C3: set aside, withdrawn and replaced are told apart, and a note set aside is never said to be withdrawn', t => {
  const f = proposalsFixture(t);
  const [a, w, r] = [f.seed('a', SIGNING), f.seed('w', PHONE), f.seed('r', WATERING)];
  const by = f.main(store => runBatch(store, scope, batchOf([note('n', `${WATERING} Y los domingos.`, {replaces: targets([r])})])))
    .observe[0].record_id;
  f.main(store => store.execute(scope, 'revoke', revoke(w)));
  aside(f, a);
  const [one, two, three] = get(f.database, a, w, r);
  assert.deepEqual([one.status, two.status, three.status], ['set_aside', 'withdrawn', 'replaced']);
  assert.match(one.at, /^\d{4}-\d\d-\d\dT/);
  assert.match(two.at, /^\d{4}-\d\d-\d\dT/);
  assert.equal(three.replaced_by, by);
  assert.ok(!/withdrawn|text/.test(JSON.stringify(one)), JSON.stringify(one));
  assert.deepEqual(history(f.database, a).map(v => [v.state, v.text]), [['set_aside', null]]);
  const shown = f.cli('history', [a, '--with-text']);
  assert.equal(shown.status, 0, shown.stderr);
  assert.match(shown.stdout, /apartado/);
  assert.doesNotMatch(shown.stdout, /retir|borr|undefined|firma Luis/);
  // A withdrawn and a replaced note are not set aside nor recovered, and the reply says which of the two they are.
  for (const verb of ['set-aside', 'recover'] as const) {
    const gone = refused(order(f, verb, w, ['--yes'], 2));
    assert.deepEqual([gone.error, /withdrawn on \d{4}-/.test(gone.detail!)], ['ALREADY_REVOKED', true], gone.detail);
    const old = refused(order(f, verb, r, ['--yes'], 2));
    assert.deepEqual([old.error, old.detail!.includes(by), /withdrawn/.test(old.detail!)], ['ALREADY_REVOKED', true, false], old.detail);
  }
});

// ── C4: withdrawing what is set aside ──────────────────────────────────────

test('C4: a note set aside that is withdrawn loses its text and its history, and is not recovered', t => {
  const f = proposalsFixture(t);
  const old = f.seed('a', PHONE);
  const id = f.main(store => runBatch(store, scope, batchOf([note('s', SIGNING, {replaces: targets([old])})]))).observe[0].record_id;
  aside(f, id);
  f.main(store => store.execute(scope, 'revoke', revoke(id)));
  assert.deepEqual(status(f.database, id, old), ['withdrawn', 'withdrawn']);
  assert.equal(listed(f).total, 0);
  assert.equal(refused(order(f, 'recover', id, ['--yes'], 2)).error, 'ALREADY_REVOKED');
  const all = used(f.database, [id, old]) + JSON.stringify([exported(f.database, {history: true}), history(f.database, id)]) + bytes(f);
  for (const text of ['firma Luis', 'no está decidido', '555 0101', 'abre a las nueve']) assert.ok(!all.includes(text), text);
});

test('C4: a union set aside does not bring its originals back, withdrawn or not', t => {
  const f = proposalsFixture(t);
  const [a, b] = [f.seed('a', PHONE), f.seed('b', WATERING)];
  const united = f.main(store => runBatch(store, scope, batchOf([note('u', `${PHONE} ${WATERING}`, {replaces: targets([a, b])})])))
    .observe[0].record_id;
  aside(f, united);
  assert.deepEqual(status(f.database, a, b, united), ['replaced', 'replaced', 'set_aside']);
  assert.ok(!/555 0101|se riegan/.test(used(f.database, [a, b, united])));
  f.main(store => store.execute(scope, 'revoke', revoke(united)));
  assert.deepEqual(status(f.database, a, b, united), ['withdrawn', 'withdrawn', 'withdrawn']);
  for (const text of ['555 0101', 'en agosto, también']) assert.ok(!bytes(f).toLowerCase().includes(text), text);
});

test('C4: withdrawing an original of a union set aside undoes it, and the others come back set aside', t => {
  const f = proposalsFixture(t);
  const [a, b, c] = [f.seed('a', PHONE), f.seed('b', WATERING), f.seed('c', FENCE)];
  const united = f.main(store => runBatch(store, scope, batchOf([note('u', `${PHONE} ${WATERING} ${FENCE}`,
    {replaces: targets([a, b, c])})]))).observe[0].record_id;
  aside(f, united);
  f.main(store => {
    store.execute(scope, 'revoke', revoke(a, 2));
    assert.match(JSON.stringify(store.warnings), /UNION_UNDONE.*set aside/);
  });
  assert.deepEqual(status(f.database, a, b, c, united), ['withdrawn', 'set_aside', 'set_aside', 'withdrawn']);
  const seen = used(f.database, [a, b, c, united]);
  for (const text of ['555 0101', 'se riegan', 'cobertizo']) assert.ok(!seen.includes(text), text);
  assert.deepEqual(listed(f).notes.map((row: Json) => [row.record_id, row.text]).toSorted(), [[b, WATERING], [c, FENCE]].toSorted());
  assert.ok(!bytes(f).includes('555 0101'));
  recover(f, b);
  assert.deepEqual([status(f.database, b, c), get(f.database, b)[0].text], [['current', 'set_aside'], WATERING]);
});

// ── C5: the same text again ────────────────────────────────────────────────

test('C5: the text of a note set aside is not stored again without saying so, and both are kept when asked', t => {
  const f = proposalsFixture(t);
  const id = f.seed('s', SIGNING);
  aside(f, id);
  const again = note('again', SIGNING.toUpperCase());
  const count = () => exported(f.database).records.length;
  const stopped = refused(cortex(f, ['observe', f.scopePath, f.database], again));
  assert.equal(stopped.error, 'SET_ASIDE');
  for (const part of [id, 'cortex recover', 'despite_set_aside']) assert.ok(stopped.detail!.includes(part), part);
  assert.ok(!stopped.detail!.includes('Luis'));
  assert.equal(refused(cortex(f, ['batch', f.scopePath, f.database], {schema_version: 1, observe: [again]})).error, 'SET_ASIDE');
  assert.equal(count(), 1);
  // Another identifier answers nothing.
  assert.equal(refused(cortex(f, ['observe', f.scopePath, f.database], {...again, despite_set_aside: ['none']})).error, 'SET_ASIDE');
  const both = ok(cortex(f, ['observe', f.scopePath, f.database], {...again, despite_set_aside: [id]}));
  assert.deepEqual(status(f.database, id, both.record_id), ['set_aside', 'current']);
  // A replay of that write answers as before.
  assert.equal(ok(cortex(f, ['observe', f.scopePath, f.database], again)).record_id, both.record_id);
});

test('C5: a proposal with the text of a note set aside waits for the person to say that both are kept', t => {
  const f = proposalsFixture(t);
  const id = f.seed('s', SIGNING);
  aside(f, id);
  const p = f.propose('observe', {text: SIGNING, provenance: {source_ref: 'fixture:client', observed_at: OBSERVED},
    idempotency_key: 'p', expected_version: 0});
  const run = f.cli('accept', [p.proposal_id, '--hash', p.payload_hash, '--json']);
  const stopped = refused(run);
  assert.deepEqual([stopped.error, stopped.detail!.includes(id), stopped.detail!.includes('--keep-both')], ['SET_ASIDE', true, true]);
  assert.equal(f.shown(p.proposal_id).state, 'PENDING');
  const done = f.cli('accept', [p.proposal_id, '--hash', p.payload_hash, '--json', '--keep-both']);
  assert.equal(ok(done).outcome, 'accepted');
  assert.deepEqual([exported(f.database).records.length, status(f.database, id)[0]], [2, 'set_aside']);
});

test('C5: a note that brings something new is saved and drags neither what is set aside nor what was withdrawn', t => {
  const f = proposalsFixture(t);
  const [a, w] = [f.seed('a', SIGNING), f.seed('w', PHONE)];
  aside(f, a);
  f.main(store => store.execute(scope, 'revoke', revoke(w)));
  const fresh = f.seed('n', `${SIGNING} Desde julio los firma Marta.`);
  assert.deepEqual(status(f.database, a, w, fresh), ['set_aside', 'withdrawn', 'current']);
  recover(f, a);
  assert.deepEqual(status(f.database, a, fresh), ['current', 'current']);
  // What was withdrawn is still refused as such.
  assert.throws(() => f.seed('z', PHONE), {code: 'WITHDRAWN_BEFORE'});
});

// ── C6: copies, earlier versions and cuts ──────────────────────────────────

function restored(f: Fixture, bundle: Json, name = 'copy.sqlite') {
  const path = join(f.dir, name);
  copyFileSync(f.database + '.withdrawn', path + '.withdrawn');
  const run = cortex(f, ['restore', f.scopePath, path], bundle, {CORTEX_WITHDRAWAL_WATERMARK: bundle.watermark});
  assert.equal(run.status, 0, run.stderr);
  return path;
}

test('C6: a copy carries what is set aside, with what derives from it, and restoring it keeps it so', t => {
  const f = proposalsFixture(t);
  const [source, derived, live] = [f.seed('s', SIGNING), f.seed('d', 'Luis firma los albaranes.'), f.seed('w', WATERING)];
  f.main(store => store.execute(scope, 'claim_add', {statement: 'x', idempotency_key: 'c',
    support: [{record_id: source, group: 'g'}, {record_id: derived, derived_from: source}]}));
  const plain = exported(f.database);
  assert.deepEqual([plain.schema_version, 'set_aside' in plain], [4, false]);
  aside(f, source);
  const bundle = exported(f.database);
  assert.equal(bundle.schema_version, 5);
  // The size the backup warning counts is the one of the copy.
  f.main(store => assert.equal(store.backupStatus(scope).bytes, Buffer.byteLength(JSON.stringify(store.execute(scope, 'export', {})))));
  const path = restored(f, bundle);
  assert.deepEqual(status(path, source, derived, live), ['set_aside', 'set_aside', 'current']);
  assert.ok(!/firma Luis|albaranes/.test(used(path, [source, derived, live])));
  assert.deepEqual(exported(path).set_aside, bundle.set_aside);
  const again = {...f, database: path};
  recover(again, source);
  assert.deepEqual(status(path, source, derived), ['current', 'current']);
  // Withdrawn instead, what derives from it goes too.
  const other = restored(f, bundle, 'other.sqlite');
  const store = new Store(other);
  try { store.execute(scope, 'revoke', revoke(source)); } finally { store.close(); }
  assert.deepEqual(status(other, source, derived), ['withdrawn', 'withdrawn']);
});

test('C6: a union set aside and undone after the copy comes back set aside from that copy', t => {
  const f = proposalsFixture(t);
  const [a, b] = [f.seed('a', PHONE), f.seed('b', WATERING)];
  const united = f.main(store => runBatch(store, scope, batchOf([note('u', `${PHONE} ${WATERING}`, {replaces: targets([a, b])})])))
    .observe[0].record_id;
  aside(f, united);
  const bundle = exported(f.database, {history: true});
  f.main(store => store.execute(scope, 'revoke', revoke(a, 2)));
  const path = join(f.dir, 'copy.sqlite');
  copyFileSync(f.database + '.withdrawn', path + '.withdrawn');
  const current = reading(f.database, store => (store.execute(scope, 'export', {}) as Json).watermark as string);
  assert.equal(cortex(f, ['restore', f.scopePath, path], bundle, {CORTEX_WITHDRAWAL_WATERMARK: current}).status, 0);
  assert.deepEqual(status(path, a, b, united), ['withdrawn', 'set_aside', 'withdrawn']);
});

test('C6: a copy that says wrongly what is set aside restores nothing', t => {
  const f = proposalsFixture(t);
  const [a, w] = [f.seed('a', SIGNING), f.seed('w', PHONE)];
  f.main(store => store.execute(scope, 'revoke', revoke(w)));
  aside(f, a);
  const bundle = exported(f.database);
  const sha = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
  const seal = (change: Json) => {
    const {sha256, ...body} = {...bundle, ...change};
    return {...body, sha256: sha(body)};
  };
  const [entry] = bundle.set_aside;
  for (const change of [{set_aside: []}, {set_aside: undefined}, {schema_version: 4}, {set_aside: [{...entry, record_id: w, with: w}]},
    {set_aside: [{...entry, record_id: 'none', with: 'none'}]}, {set_aside: [{...entry, with: w}]}, {set_aside: [entry, entry]},
    {set_aside: [{...entry, via: 'x'}]}]) {
    const path = join(f.dir, 'bad.sqlite');
    copyFileSync(f.database + '.withdrawn', path + '.withdrawn');
    const run = cortex(f, ['restore', f.scopePath, path], seal(change), {CORTEX_WITHDRAWAL_WATERMARK: bundle.watermark});
    assert.equal(refused(run).error, 'INVALID_BUNDLE', JSON.stringify(change));
    rmSync(path, {force: true});
  }
});

// A simulation: the code of now with the number of the database before. No earlier release is run here.
test('C6: a version that does not know of notes set aside does not open the database (simulated by its number)', async t => {
  const f = proposalsFixture(t);
  aside(f, f.seed('s', SIGNING));
  const dir = mkdtempSync(join(tmpdir(), 'cortex-earlier-'));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  cpSync(join(root, 'src'), join(dir, 'src'), {recursive: true});
  const path = join(dir, 'src', 'schema.ts');
  writeFileSync(path, readFileSync(path, 'utf8').replace('export const SCHEMA_VERSION = 11;', 'export const SCHEMA_VERSION = 4;'));
  const earlier = await import(pathToFileURL(join(dir, 'src', 'store.ts')).href);
  for (const readOnly of [true, false]) assert.throws(() => new earlier.Store(f.database, readOnly), /UNAVAILABLE/);
});

// Every step of one order, killed just before it.
async function cuts(t: TestContext, make: () => {f: Fixture; args: string[]; check: (label: string) => void}) {
  const run = (f: Fixture, args: string[], env: Json) => new Promise<{signal: NodeJS.Signals | null; stderr: string}>(resolve => {
    const child = spawn(process.execPath, [...NODE_FLAGS, '--import', './tests/support/accept_hook.ts', 'src/cli.ts', ...args],
      {cwd: root, env: {...process.env, ...env}, timeout: HANG_MS});
    let stderr = '';
    child.stdout.resume();
    child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
    child.on('close', (_, signal) => resolve({signal, stderr}));
  });
  const whole = make();
  const file = join(whole.f.dir, 'steps');
  await run(whole.f, whole.args, {CORTEX_STEPS: file});
  const all = readFileSync(file, 'utf8').trim().split('\n');
  assert.ok(all.some(step => step === 'exec COMMIT'), all.join(' | '));
  let next = 0;
  await Promise.all(Array.from({length: 4}, async () => {
    while (next < all.length) {
      const n = ++next;
      const one = make();
      const ended = await run(one.f, one.args, {CORTEX_KILL_AT: String(n)});
      assert.equal(ended.signal, 'SIGKILL', `step ${n} was not reached: ${ended.stderr}`);
      one.check(`step ${n} ${all[n - 1]}`);
      // The same order, sent again, ends it.
      ok(cortex(one.f, one.args));
      one.check(`after step ${n}, sent again`);
    }
  }));
}

for (const verb of ['set-aside', 'recover'] as const) {
  test(`C6: ${verb} cut at any step leaves the note as before or done, never lost`, {timeout: HANG_MS}, async t => {
    await cuts(t, () => {
      const f = proposalsFixture(t);
      const id = f.seed('s', SIGNING);
      if (verb === 'recover') aside(f, id);
      return {f, args: [verb, f.scopePath, f.database, id, '--version', '1', '--yes'], check: label => {
        const [row] = get(f.database, id);
        assert.ok(row.status === 'current' || row.status === 'set_aside', `${label}: ${row.status}`);
        const text = row.status === 'current' ? row.text : (listed(f).notes as Json[])[0].text;
        assert.equal(text, SIGNING, label);
        assert.equal(found(f.database, 'firma pedidos').length, row.status === 'current' ? 1 : 0, label);
      }};
    });
  });
}

test('C6: withdrawing an original of a union set aside, cut at any step, never serves the others', {timeout: HANG_MS}, async t => {
  await cuts(t, () => {
    const f = proposalsFixture(t);
    const [a, b] = [f.seed('a', PHONE), f.seed('b', WATERING)];
    const united = f.main(store => runBatch(store, scope, batchOf([note('u', `${PHONE} ${WATERING}`, {replaces: targets([a, b])})])))
      .observe[0].record_id;
    aside(f, united);
    const p = f.propose('revoke', {record_id: a, expected_version: 2, reason: 'sintético',
      provenance: {source_ref: 'fixture:client', observed_at: OBSERVED}, idempotency_key: 'r'});
    return {f, args: ['proposals', 'accept', f.scopePath, f.database, f.proposals, p.proposal_id, '--hash', p.payload_hash, '--json'],
      check: label => {
        assert.ok(!/555 0101|se riegan/.test(used(f.database, [a, b, united])), label);
        const db = new DatabaseSync(f.database, {readOnly: true});
        try {
          const kept = db.prepare('SELECT count(*) AS n FROM records WHERE id=? AND text IS NOT NULL').get(b)!.n as number +
            (db.prepare('SELECT count(*) AS n FROM superseded_texts WHERE id=?').get(b)!.n as number);
          assert.ok(kept > 0, `${label}: the other original is lost`);
        } finally { db.close(); }
      }};
  });
});

// ── Two unions undone at once, and what a proposal shows ───────────────────

const GREENHOUSE = 'El invernadero se ventila a mediodía. La llave la guarda Marta.';
const gesture = (record_id: string, key: string, version = 2): Json => ({record_id, expected_version: version,
  reason: 'sintético', provenance: {source_ref: 'fixture:client', observed_at: OBSERVED}, idempotency_key: key});

// Two unions of two notes each: a and c, d and e.
function twoUnions(f: Fixture) {
  const [a, c, d, e] = [f.seed('a', PHONE), f.seed('c', WATERING), f.seed('d', FENCE), f.seed('e', GREENHOUSE)];
  const [one, two] = f.main(store => runBatch(store, scope, batchOf([note('u1', `${PHONE} ${WATERING}`, {replaces: targets([a, c])}),
    note('u2', `${FENCE} ${GREENHOUSE}`, {replaces: targets([d, e])})]))).observe.map(row => row.record_id);
  return {a, c, d, e, one, two};
}

for (const which of ['first', 'second'] as const) {
  test(`C4: a batch that undoes two unions, the ${which} one set aside, sets aside only what came from that one`, t => {
    const f = proposalsFixture(t);
    const {a, c, d, e, one, two} = twoUnions(f);
    aside(f, which === 'first' ? one : two);
    const copy = exported(f.database, {history: true});
    const [held, free] = which === 'first' ? [c, e] : [e, c];
    const warnings = f.main(store => {
      runBatch(store, scope, batchOf([], [revoke(a, 2), revoke(d, 2)]));
      return store.warnings.filter(warning => warning.warning === 'UNION_UNDONE');
    });
    assert.deepEqual(status(f.database, held, free), ['set_aside', 'current']);
    assert.deepEqual(listed(f).notes.map((row: Json) => row.record_id), [held]);
    assert.deepEqual(found(f.database, free === e ? 'invernadero ventila' : 'macetas riegan'), [free]);
    // The warning names the one that is set aside, and does not say it of the other.
    assert.equal(warnings.length, 1);
    assert.deepEqual(warnings[0].record_ids!.toSorted(), [c, e].toSorted());
    assert.match(warnings[0].detail!, /set aside/);
    assert.ok(warnings[0].detail!.includes(held) && !warnings[0].detail!.includes(free), warnings[0].detail);
    // The copy made before says the same once restored beside the ledger of now.
    const path = join(f.dir, 'copy.sqlite');
    copyFileSync(f.database + '.withdrawn', path + '.withdrawn');
    const current = reading(f.database, store => (store.execute(scope, 'export', {}) as Json).watermark as string);
    assert.equal(cortex(f, ['restore', f.scopePath, path], copy, {CORTEX_WITHDRAWAL_WATERMARK: current}).status, 0);
    assert.deepEqual(status(path, held, free), ['set_aside', 'current']);
  });
}

test('C4: before and after the yes, the notes of a union set aside are said to come back set aside', t => {
  const f = proposalsFixture(t);
  const {a, c, one} = twoUnions(f);
  aside(f, one);
  const p = f.propose('revoke', gesture(a, 'r'));
  const data = ok(f.cli('show', [p.proposal_id, '--json'])).proposal;
  assert.deepEqual([data.union.returns, data.union.set_aside], [[c], [c]]);
  assert.match(data.effects.if_accepted, /apartado/);
  assert.doesNotMatch(data.effects.if_accepted, /vigente/);
  const view = f.cli('show', [p.proposal_id]).stdout;
  assert.match(view, /Volverían apartados:/);
  assert.doesNotMatch(view, /Volverían a estar vigentes/);
  // The union that goes is shown with its text.
  assert.ok(view.includes('se riegan') && !view.includes('su texto no está en esta base'), view);
  const done = f.cli('accept', [p.proposal_id, '--hash', p.payload_hash]);
  assert.equal(done.status, 0, done.stderr);
  assert.match(done.stdout, /1 recuerdo vuelve apartado/);
  assert.doesNotMatch(done.stdout, /vigente/);
});

test('C2: a proposal to withdraw a note set aside shows the text that would be erased and says it is set aside', t => {
  const f = proposalsFixture(t);
  const id = f.seed('s', SIGNING);
  aside(f, id);
  const p = f.propose('revoke', gesture(id, 'r', 1));
  const data = ok(f.cli('show', [p.proposal_id, '--json'])).proposal;
  assert.deepEqual([data.effect.code, data.text.exact], ['erases', SIGNING]);
  const view = f.cli('show', [p.proposal_id]).stdout;
  assert.ok(view.includes('firma Luis') && !view.includes('ya no está disponible'), view);
  assert.match(view, /apartado/);
});

test('C2: a proposal to correct or join a note set aside shows its text and promises no change', t => {
  const f = proposalsFixture(t);
  const [id, other] = [f.seed('s', SIGNING), f.seed('w', WATERING)];
  aside(f, id);
  const change = {text: FENCE, reason: 'sintético', provenance: {source_ref: 'fixture:client', observed_at: OBSERVED}};
  const proposed = [{record_id: id, expected_version: 1, ...change, idempotency_key: 'p'},
    {replaces: targets([id, other]), ...change, idempotency_key: 'q'}]
    .map(input => f.propose('correct' as 'observe', input));
  for (const p of proposed) {
    const data = ok(f.cli('show', [p.proposal_id, '--json'])).proposal;
    assert.equal(data.effect.code, 'target_set_aside');
    assert.match(data.effects.if_accepted, /No se cambiará nada.*apartado.*cortex recover/);
    const view = f.cli('show', [p.proposal_id]).stdout;
    assert.ok(view.includes('firma Luis') && !view.includes('ya no está disponible'), view);
    const run = f.cli('accept', [p.proposal_id, '--hash', p.payload_hash]);
    assert.equal(refused(run).error, 'SET_ASIDE');
    assert.doesNotMatch(run.stderr, /No se ha podido completar la orden/);
    assert.match(run.stderr, /apartado/);
  }
});

test('C2: the preview names the conclusions that rest on the note or are taken from it', t => {
  const f = proposalsFixture(t);
  const [source, other] = [f.seed('s', SIGNING), f.seed('w', WATERING)];
  const claim = (key: string, record_id: string, more: Json = {}) => f.main(store => (store.execute(scope, 'claim_add',
    {statement: `conclusión ${key}`, idempotency_key: key, support: [{record_id, group: 'g'}], ...more}) as Json).claim_id as string);
  const rests = claim('rests', source);
  const taken = claim('taken', other, {statement_from: [source]});
  claim('apart', other);
  const preview = ok(order(f, 'set-aside', source, []));
  assert.deepEqual(preview.also_claims.toSorted(), [rests, taken].toSorted());
  assert.match(preview.detail, /2 conclusion/);
  aside(f, source);
  assert.deepEqual(ok(order(f, 'recover', source, [])).also_claims.toSorted(), [rests, taken].toSorted());
});

// ── Recovering a note whose text was withdrawn in another one ──────────────

const answers = (path: string) => reading(path, store => store.answers(scope.namespace))
  .map(row => [row.record_id, row.withdrawn_id, row.operation, row.answer]);

// Recovering stops until the person names what was withdrawn, and says it before and at the refusal.
function asksBeforeRecovering(f: Fixture, id: string, gone: string, text: string) {
  const preview = ok(order(f, 'recover', id, []));
  assert.deepEqual([preview.applied, (preview.withdrawn_before ?? []).map((entry: Json) => entry.record_id)], [false, [gone]]);
  assert.match(preview.withdrawn_before[0].withdrawn_at, /^\d{4}-\d\d-\d\dT/);
  assert.match(preview.detail, /withdrawn before/);
  assert.ok(preview.detail.includes(`--despite-withdrawal ${gone} --yes`), preview.detail);
  for (const more of [['--yes'], ['--despite-withdrawal', 'none', '--yes']]) {
    const stopped = refused(order(f, 'recover', id, more)) as {error: string; detail?: string; record_ids?: string[]};
    assert.deepEqual([stopped.error, stopped.record_ids], ['WITHDRAWN_BEFORE', [gone]]);
    assert.match(stopped.detail!, /set aside.*--despite-withdrawal/);
    assert.ok(!stopped.detail!.includes(text), stopped.detail);
  }
  assert.deepEqual(status(f.database, id), ['set_aside']);
  assert.ok(!used(f.database, [id]).includes(text));
  assert.equal(ok(order(f, 'recover', id, ['--despite-withdrawal', gone, '--yes'])).applied, true);
  assert.deepEqual(status(f.database, id), ['current']);
  assert.ok(answers(f.database).some(row => JSON.stringify(row) === JSON.stringify([id, gone, 'recover', 'despite_withdrawal'])));
  assert.equal(recover(f, id).already, true);
}

for (const how of ['before the note was set aside', 'saying that both are kept'] as const) {
  test(`C11: recovering does not bring back a text withdrawn in a twin saved ${how} without an express yes`, t => {
    const f = proposalsFixture(t);
    let a: string, b: string;
    if (how === 'saying that both are kept') {
      a = f.seed('a', SIGNING);
      aside(f, a);
      b = ok(cortex(f, ['observe', f.scopePath, f.database], note('b', SIGNING, {despite_set_aside: [a]}))).record_id;
    } else {
      [a, b] = f.main(store => runBatch(store, scope, batchOf([note('a', SIGNING), note('b', SIGNING)]))).observe.map(row => row.record_id);
      aside(f, a);
    }
    f.main(store => store.execute(scope, 'revoke', revoke(b)));
    assert.deepEqual(found(f.database, 'firma pedidos'), []);
    asksBeforeRecovering(f, a, b, 'firma Luis');
    assert.deepEqual(found(f.database, 'firma pedidos'), [a]);
  });
}

test('C11: recovering a source asks for a text withdrawn elsewhere that only a note derived from it says', t => {
  const f = proposalsFixture(t);
  const [source, derived, twin] = f.main(store => runBatch(store, scope, batchOf([note('s', SIGNING), note('d', FENCE), note('t', FENCE)])))
    .observe.map(row => row.record_id);
  f.main(store => store.execute(scope, 'claim_add', {statement: 'x', idempotency_key: 'c',
    support: [{record_id: source, group: 'g'}, {record_id: derived, derived_from: source}]}));
  aside(f, source);
  f.main(store => store.execute(scope, 'revoke', revoke(twin)));
  const stopped = refused(order(f, 'recover', source)) as {error: string; record_ids?: string[]};
  assert.deepEqual([stopped.error, stopped.record_ids], ['WITHDRAWN_BEFORE', [twin]]);
  assert.deepEqual(status(f.database, source, derived), ['set_aside', 'set_aside']);
  assert.ok(!used(f.database, [source, derived]).includes('cobertizo'));
  assert.equal(ok(order(f, 'recover', source, ['--despite-withdrawal', twin, '--yes'])).applied, true);
  assert.deepEqual(status(f.database, source, derived), ['current', 'current']);
  assert.ok(answers(f.database).some(row => row[0] === derived && row[1] === twin && row[2] === 'recover'));
});

test('C11: recovering a union asks for a text withdrawn since that is inside it', t => {
  const f = proposalsFixture(t);
  const [a, b] = [f.seed('a', PHONE), f.seed('b', WATERING)];
  const united = f.main(store => runBatch(store, scope, batchOf([note('u', `${PHONE} ${WATERING}`, {replaces: targets([a, b])})])))
    .observe[0].record_id;
  aside(f, united);
  const again = f.seed('again', PHONE);
  f.main(store => store.execute(scope, 'revoke', revoke(again)));
  asksBeforeRecovering(f, united, again, '555 0101');
});

test('C11: a yes already given for that note is not asked for again when recovering it', t => {
  const f = proposalsFixture(t);
  const gone = f.seed('g', SIGNING);
  f.main(store => store.execute(scope, 'revoke', revoke(gone)));
  const id = ok(cortex(f, ['observe', f.scopePath, f.database], note('n', SIGNING, {despite_withdrawal: [gone]}))).record_id;
  aside(f, id);
  assert.equal('withdrawn_before' in ok(order(f, 'recover', id, [])), false);
  assert.equal(recover(f, id).applied, true);
});

test('C11: --skip-withdrawal-check recovers without asking, says so and is recorded; set-aside takes neither option', t => {
  const f = proposalsFixture(t);
  const [a, b] = f.main(store => runBatch(store, scope, batchOf([note('a', SIGNING), note('b', SIGNING)]))).observe.map(row => row.record_id);
  for (const option of [['--despite-withdrawal', b], ['--skip-withdrawal-check']]) {
    assert.equal(order(f, 'set-aside', a, [...option, '--yes']).status, 2, option[0]);
  }
  aside(f, a);
  f.main(store => store.execute(scope, 'revoke', revoke(b)));
  const run = order(f, 'recover', a, ['--skip-withdrawal-check', '--yes']);
  assert.equal(ok(run).applied, true);
  assert.match(run.stderr, /WITHDRAWAL_CHECK_SKIPPED/);
  assert.ok(answers(f.database).some(row => JSON.stringify(row) === JSON.stringify([a, '', 'recover', 'check_skipped'])));
});

// ── What a derived note is decides what is said to be served ────────────────

// `derived` derives from `source`. All are written at once; `more` are further texts.
function derivedPair(f: Fixture, ...more: string[]) {
  const [source, derived, ...rest] = f.main(store => runBatch(store, scope, batchOf([SIGNING, WATERING, ...more]
    .map((text, at) => note(`p${at}`, text))))).observe.map(row => row.record_id);
  f.main(store => store.execute(scope, 'claim_add', {statement: 'x', idempotency_key: 'c',
    support: [{record_id: source, group: 'g'}, {record_id: derived, derived_from: source}]}));
  return {source, derived, rest};
}

test('C2: a derived note that was withdrawn is not said to be served again', t => {
  const f = proposalsFixture(t);
  const {source, derived} = derivedPair(f);
  f.main(store => store.execute(scope, 'revoke', revoke(derived)));
  aside(f, source);
  for (const more of [[], ['--yes']]) {
    const reply = ok(order(f, 'recover', source, more));
    assert.deepEqual([reply.also_affected, reply.also_claims.length], [[], 1]);
    assert.doesNotMatch(reply.detail, /served again/);
  }
  assert.deepEqual(status(f.database, source, derived), ['current', 'withdrawn']);
});

test('C11: a derived note replaced in a union is not asked for, and undoing the union does not serve a withdrawn text', t => {
  const f = proposalsFixture(t);
  const {source, derived, rest: [other, twin]} = derivedPair(f, FENCE, WATERING);
  const united = f.main(store => runBatch(store, scope, batchOf([note('u', `${WATERING} ${FENCE}`, {replaces: targets([derived, other])})])))
    .observe[0].record_id;
  assert.deepEqual(ok(order(f, 'set-aside', source, [])).also_affected, []);
  aside(f, source);
  f.main(store => store.execute(scope, 'revoke', revoke(twin)));
  const preview = ok(order(f, 'recover', source, []));
  assert.deepEqual([preview.also_affected, 'withdrawn_before' in preview], [[], false]);
  assert.equal(recover(f, source).applied, true);
  assert.deepEqual(answers(f.database).filter(row => row[0] === derived), []);
  f.main(store => store.execute(scope, 'revoke', revoke(other, 2)));
  assert.deepEqual(status(f.database, derived, united), ['withdrawn', 'withdrawn']);
  assert.deepEqual(found(f.database, 'macetas riegan'), []);
});

test('C2: recovering a derived note set aside on its own says that its source still keeps it aside', t => {
  const f = proposalsFixture(t);
  const {source, derived, rest: [twin]} = derivedPair(f, WATERING);
  aside(f, derived);
  aside(f, source);
  f.main(store => store.execute(scope, 'revoke', revoke(twin)));
  for (const more of [[], ['--skip-withdrawal-check', '--yes']]) {
    const reply = ok(order(f, 'recover', derived, more));
    assert.deepEqual([reply.held_by, reply.also_affected, reply.also_claims, 'withdrawn_before' in reply], [[source], [], [], false]);
    assert.doesNotMatch(reply.detail, /in use again|served again/);
    assert.match(reply.detail, /still not in use.*held_by/);
  }
  assert.deepEqual(status(f.database, derived), ['set_aside']);
  assert.deepEqual(answers(f.database), []);
  // The yes is asked for when it does come back.
  const stopped = refused(order(f, 'recover', source)) as {error: string; record_ids?: string[]};
  assert.deepEqual([stopped.error, stopped.record_ids], ['WITHDRAWN_BEFORE', [twin]]);
});

test('C2: setting aside a note that its source already keeps aside says that it was not in use', t => {
  const f = proposalsFixture(t);
  const {source, derived} = derivedPair(f);
  aside(f, source);
  for (const more of [[], ['--yes']]) {
    const reply = ok(order(f, 'set-aside', derived, more));
    assert.deepEqual([reply.held_by, reply.also_affected, reply.also_claims], [[source], [], []]);
    assert.doesNotMatch(reply.detail, /would stop being used/);
    assert.match(reply.detail, /already not in use.*held_by/);
  }
});

test('C4: a note that comes back from a union while its source is set aside is not said to be in force', t => {
  const f = proposalsFixture(t);
  const {source, derived, rest: [other]} = derivedPair(f, FENCE);
  f.main(store => runBatch(store, scope, batchOf([note('u', `${WATERING} ${FENCE}`, {replaces: targets([derived, other])})])));
  aside(f, source);
  const p = f.propose('revoke', gesture(other, 'r'));
  const data = ok(f.cli('show', [p.proposal_id, '--json'])).proposal;
  assert.deepEqual([data.union.returns, data.union.set_aside], [[derived], [derived]]);
  assert.doesNotMatch(data.effects.if_accepted, /vigente/);
  const warnings = f.main(store => {
    store.execute(scope, 'revoke', revoke(other, 2));
    return store.warnings.filter(warning => warning.warning === 'UNION_UNDONE');
  });
  assert.doesNotMatch(warnings[0].detail!, /in force/);
  assert.ok(warnings[0].detail!.includes(derived) && /set aside/.test(warnings[0].detail!), warnings[0].detail);
  assert.deepEqual(status(f.database, derived), ['set_aside']);
});
