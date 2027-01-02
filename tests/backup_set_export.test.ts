import { HANG_MS, measured } from './support/hang.ts';
// SC-013 annex A1: a copy without a limit of notes, as a directory of parts with one manifest. Invented data only; the
// format is docs/contracts/backup-set-v5.md.
import assert from 'node:assert/strict';
import {record} from '../src/review.ts';
import * as validity from '../src/validity.ts';
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, cpSync, existsSync, linkSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test, type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import { checkSet, EXCLUDED, SECTIONS, uncovered } from '../src/bundle_set.ts';
import { save } from '../src/control.ts';
import { MAX_BUNDLE_BYTES, observeFields, Store, type StoreOptions } from '../src/store.ts';
import { named } from './support/named.ts';
import { onSteps } from './support/steps.ts';
import { cli, ok, observation, refused, revocation, saved, scope, type Workspace, workspace } from './support/sc014.ts';

const MAX_ITEMS = 4096;
const STORE = new URL('../src/store.ts', import.meta.url).href;
const STEPS = new URL('./support/steps.ts', import.meta.url).href;
const NODE = ['--disable-warning=ExperimentalWarning', '--experimental-strip-types'];
const sha = (bytes: string | Buffer) => createHash('sha256').update(bytes).digest('hex');
const partFile = (index: number) => `part-${String(index).padStart(5, '0')}.json`;

type Part = {index: number; section: string; items: number; bytes: number; sha256: string};
type Manifest = {schema_version: number; kind: string; set_id: string; namespace: string; exported_at: string;
  sections: Record<string, number>; history_left_out: number; parts: Part[]; watermark: string; sha256: string};
const manifestOf = (dir: string): Manifest => JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'));
const itemsOf = (dir: string, section: string): any[] => manifestOf(dir).parts.filter(part => part.section === section)
  .flatMap(part => JSON.parse(readFileSync(join(dir, partFile(part.index)), 'utf8')).items);
const bytesOf = (dir: string) => Buffer.concat(readdirSync(dir).map(name => readFileSync(join(dir, name))));

function fill(store: Store, count: number, text = (i: number) => `nota inventada ${i}`, from = 0) {
  store.inBatch(scope, steps => {
    for (let i = from; i < from + count; i++) steps.observe(observeFields(observation(`k${i}`, text(i))));
  });
}
const exported = (store: Store, directory: string, extra: object = {}) =>
  store.execute(scope, 'export-set', {directory, ...extra}) as {set_id: string; parts: number; records: number; history_left_out: number; watermark: string};
// What an export may leave beside the database or beside its destination.
const remains = (dir: string) => readdirSync(dir).filter(name => name.includes('.snapshot-') || name.endsWith('.partial'));

// Every part holds to the limits of a bundle, and the manifest says of each what it is.
function wellFormed(dir: string) {
  const manifest = manifestOf(dir);
  assert.deepEqual([manifest.schema_version, manifest.kind, manifest.namespace], [5, 'set', scope.namespace]);
  assert.deepEqual(readdirSync(dir).sort(), ['manifest.json', ...manifest.parts.map(part => partFile(part.index))].sort());
  manifest.parts.forEach((part, at) => {
    const bytes = readFileSync(join(dir, partFile(part.index)));
    const body = JSON.parse(bytes.toString('utf8'));
    assert.equal(part.index, at + 1);
    assert.deepEqual([bytes.length, sha(bytes), body.items.length], [part.bytes, part.sha256, part.items]);
    assert.ok(part.items >= 1 && part.items <= MAX_ITEMS && part.bytes < MAX_BUNDLE_BYTES, JSON.stringify(part));
    assert.deepEqual([body.schema_version, body.kind, body.set_id, body.index, body.section, body.namespace],
      [5, 'part', manifest.set_id, part.index, part.section, scope.namespace]);
  });
  return manifest;
}

// A workspace whose database holds 5000 notes, saved once for all the tests that need so many.
let full: {database: Buffer; ledger: Buffer} | undefined;
function crowded(t: TestContext): Workspace {
  const w = workspace(t);
  if (full === undefined) {
    const store = w.open();
    fill(store, 5000);
    store.close();
    full = {database: readFileSync(w.db), ledger: readFileSync(w.db + '.withdrawn')};
  } else {
    writeFileSync(w.db, full.database, {mode: 0o600});
    writeFileSync(w.db + '.withdrawn', full.ledger, {mode: 0o600});
  }
  return w;
}

// C1

test('C1: a namespace of 5000 notes, which export refuses, is copied whole by export-set', t => {
  const w = crowded(t);
  assert.equal(JSON.parse(cli(w, ['export', w.scope, w.db], {}).stderr).error, 'LIMIT_EXCEEDED');
  const set = join(w.dir, 'set');
  const reply = ok(w, 'export-set', {directory: set});
  const manifest = wellFormed(set);
  assert.deepEqual([reply.set_id, reply.parts, reply.records, reply.watermark],
    [manifest.set_id, manifest.parts.length, 5000, manifest.watermark]);
  // The notes, and the order in which they were saved.
  assert.deepEqual(manifest.parts.map(part => [part.section, part.items]), [['notes', 4096], ['notes', 904], ['saved_order', 4096], ['saved_order', 904]]);
  const db = new DatabaseSync(w.db, {readOnly: true});
  t.after(() => db.close());
  assert.deepEqual(itemsOf(set, 'notes'), db.prepare(`SELECT id,version,source_ref,observed_at,recorded_at,text,withdrawn_at,
    kind,project,entered_via,principal FROM records ORDER BY id`).all().map(row => ({...row})));
  const checked = cli(w, ['check-set', w.scope], {directory: set});
  assert.equal(checked.status, 0, checked.stderr);
  assert.deepEqual([JSON.parse(checked.stdout).complete, JSON.parse(checked.stdout).records], [true, 5000]);
  assert.equal(statSync(set).mode & 0o777, 0o700);
  for (const name of readdirSync(set)) assert.equal(statSync(join(set, name)).mode & 0o777, 0o600, name);
  assert.deepEqual(remains(w.dir), []);
});

test('C1: a namespace of more than 8 MiB is copied in parts under 8 MiB', t => {
  const w = workspace(t);
  const store = w.open();
  fill(store, 150, i => `${i} ` + 'x'.repeat(60_000));
  // The worst note there can be: every byte takes six once escaped.
  saved(store, 'worst', '\u0001'.repeat(65_536));
  refused(() => store.execute(scope, 'export', {}), 'LIMIT_EXCEEDED');
  const set = join(w.dir, 'set');
  exported(store, set);
  assert.ok(wellFormed(set).parts.length >= 2);
  assert.equal(itemsOf(set, 'notes').length, 151);
  assert.equal(checkSet(scope, {directory: set}).complete, true);
});

test('C1: the manifest is written last and the destination appears at once, whole', t => {
  const w = workspace(t);
  const set = join(w.dir, 'set');
  const seen: string[] = [];
  const store = w.open();
  t.after(onSteps(step => {
    assert.equal(existsSync(set), false, step);
    const [partial] = readdirSync(w.dir).filter(name => name.endsWith('.partial'));
    const names = partial === undefined ? [] : readdirSync(join(w.dir, partial));
    assert.equal(names.includes('manifest.json'), step === 'publish', step);
    seen.push(step);
  }));
  saved(store, 'a', 'una nota inventada');
  exported(store, set);
  assert.deepEqual(seen, ['taking', 'snapshot', 'part', 'publish']);
  wellFormed(set);
});

test('C1: a destination that is there is refused and left as it was', t => {
  const w = workspace(t);
  const store = w.open();
  saved(store, 'a', 'una nota inventada');
  const paths = ['empty', 'full', 'file', 'link'].map(name => join(w.dir, name));
  mkdirSync(paths[0]);
  mkdirSync(paths[1]);
  writeFileSync(join(paths[1], 'kept'), 'kept');
  writeFileSync(paths[2], 'kept');
  symlinkSync(join(w.dir, 'nowhere'), paths[3]);
  for (const path of paths) refused(() => exported(store, path), 'INVALID_INPUT', /^DESTINATION_EXISTS: /);
  assert.deepEqual([readdirSync(paths[0]), readFileSync(join(paths[1], 'kept'), 'utf8'), readFileSync(paths[2], 'utf8')], [[], 'kept', 'kept']);
  assert.ok(lstatSync(paths[3]).isSymbolicLink());
  refused(() => exported(store, join(w.dir, 'no', 'parent')), 'INVALID_INPUT', /^DESTINATION_FOLDER_MISSING: /);
  // One that appears while the copy is being made.
  const late = join(w.dir, 'late');
  const racing = w.open();
  t.after(onSteps(step => {
    if (step === 'publish') { mkdirSync(late); writeFileSync(join(late, 'kept'), 'kept'); }
  }));
  refused(() => exported(racing, late), 'INVALID_INPUT', /^DESTINATION_EXISTS: /);
  assert.deepEqual(readdirSync(late), ['kept']);
  assert.deepEqual(remains(w.dir), []);
});

test('C1: a namespace without notes gives a manifest without parts', t => {
  const w = workspace(t);
  const set = join(w.dir, 'set');
  exported(w.open(), set);
  assert.deepEqual(wellFormed(set).parts, []);
  assert.deepEqual([checkSet(scope, {directory: set}).records, checkSet(scope, {directory: set}).complete], [0, true]);
});

// C2

type Ids = Record<string, string>;
// A little of everything a namespace may hold: notes that left in each way, claims and a withdrawal with its reason.
function scene(store: Store): Ids {
  const ids: Ids = {};
  for (const key of ['kept', 'derived', 'reason', 'gone', 'old', 'wrong']) ids[key] = saved(store, key, `texto inventado ${key}`);
  const replace = (key: string, old: string, reason_code: 'outdated' | 'wrong') => {
    ids[key] = store.inBatch(scope, steps => steps.observe({...observeFields(observation(key, `texto inventado ${key}`)),
      replacing: {targets: [{record_id: ids[old], expected_version: 1}], reason_code}})).receipt.record_id;
  };
  replace('middle', 'old', 'outdated');
  replace('new', 'middle', 'wrong');
  replace('right', 'wrong', 'wrong');
  store.execute(scope, 'revoke', revocation('r-right', ids.right));
  ids.claim = (store.execute(scope, 'claim_add', {statement: 'una afirmación inventada', threshold: 2, idempotency_key: 'claim',
    support: [{record_id: ids.kept, group: 'g1'}, {record_id: ids.derived, derived_from: ids.kept}, {record_id: ids.gone, group: 'g2'}],
    contradiction: [{record_id: ids.new}], statement_from: [ids.kept]}) as {claim_id: string}).claim_id;
  ids.withdrawal = (store.execute(scope, 'withdraw', {record_ids: [ids.gone], reason_record_id: ids.reason, reason_code: 'private',
    idempotency_key: 'withdraw'}) as {withdrawal_id: string}).withdrawal_id;
  named(store, ids.kept);
  return ids;
}

test('C2: every section carries what the database holds of it', t => {
  const w = workspace(t);
  const store = w.open();
  const ids = scene(store);
  // SC-035.
  store.inControls(db => save(db, scope.namespace, {id: 'control-1', question: 'una pregunta de control inventada', read: 'find',
    expected: [ids.kept], absent: [], principal: scope.principal, recorded_at: new Date().toISOString()}));
  // SC-034: its section, like the two above, is named only when it has something.
  const dated = new DatabaseSync(w.db);
  record(dated, scope.namespace, ids.kept, {review_on: '2041-06-30'}, 'terminal');
  // SC-036.
  validity.write(dated, scope.namespace, ids.kept, {scope: {origin: 'A'}, use: 'person'});
  dated.close();
  saved(store, 'elsewhere', 'texto inventado de más');
  store.execute({...scope, namespace: 'other'}, 'observe', observation('foreign', 'texto inventado ajeno'));
  const set = join(w.dir, 'set');
  assert.equal(exported(store, set).history_left_out, 2);
  const manifest = wellFormed(set);
  assert.deepEqual(Object.keys(manifest.sections), SECTIONS.map(section => section.name));
  const at = (id: string) => store.supersessions(scope.namespace).find(row => row.old_id === id)!.recorded_at;
  assert.deepEqual(itemsOf(set, 'replacements'), [['old', 'middle'], ['middle', 'new'], ['wrong', 'right']]
    .map(([old, by]) => ({record_id: ids[old], replaced_by: ids[by], at: at(ids[old])})));
  const ways = itemsOf(set, 'departures').map(({record_id, how, reason_code, via}) => [record_id, how, reason_code, via].join());
  assert.deepEqual(ways.sort(), [[ids.old, 'replaced', 'outdated', 'direct'], [ids.middle, 'replaced', 'wrong', 'direct'],
    [ids.wrong, 'replaced', 'wrong', 'direct'], [ids.wrong, 'withdrawn', 'other', 'direct'], [ids.right, 'withdrawn', 'other', 'direct'],
    [ids.gone, 'withdrawn', 'private', 'direct']].map(way => way.join()).sort());
  assert.deepEqual(itemsOf(set, 'claims'), [{claim_id: ids.claim, statement: 'una afirmación inventada', threshold: 2}]);
  assert.deepEqual(itemsOf(set, 'claim_refs'), [
    {claim_id: ids.claim, record_id: ids.kept, kind: 'support', group_id: 'g1', derived_from: null},
    {claim_id: ids.claim, record_id: ids.derived, kind: 'support', group_id: null, derived_from: ids.kept},
    {claim_id: ids.claim, record_id: ids.gone, kind: 'support', group_id: 'g2', derived_from: null},
    {claim_id: ids.claim, record_id: ids.new, kind: 'contradiction', group_id: null, derived_from: null}]);
  assert.deepEqual(itemsOf(set, 'statement_sources'), [{claim_id: ids.claim, record_id: ids.kept}]);
  assert.deepEqual(itemsOf(set, 'withdrawals').map(({withdrawal_id, reason_record_id}) => [withdrawal_id, reason_record_id]), [[ids.withdrawal, ids.reason]]);
  assert.deepEqual(itemsOf(set, 'withdrawal_sources'), [{withdrawal_id: ids.withdrawal, record_id: ids.gone}]);
  assert.deepEqual(itemsOf(set, 'history'), []);
  assert.deepEqual(itemsOf(set, 'validity'), [{record_id: ids.kept, scope: '{"origin":"A"}', allowed_use: 'person'}]);
  assert.ok(!bytesOf(set).includes('texto inventado old') && !bytesOf(set).includes('ajeno'));
  const whole = join(w.dir, 'whole');
  assert.equal(exported(store, whole, {history: true}).history_left_out, 0);
  assert.deepEqual(itemsOf(whole, 'history'), [{record_id: ids.old, text: 'texto inventado old'}, {record_id: ids.middle, text: 'texto inventado middle'}]
    .sort((a, b) => a.record_id < b.record_id ? -1 : 1));
  // What the bundle of today says of the same notes, the set says too.
  // The single file holds no scope and stops at one (SC-036): it is compared once the note says none.
  assert.throws(() => store.execute(scope, 'export', {}), /UNAVAILABLE/);
  const unscoped = new DatabaseSync(w.db);
  validity.write(unscoped, scope.namespace, ids.kept, {});
  unscoped.close();
  const bundle = store.execute(scope, 'export', {}) as unknown as {records: object[]; watermark: string};
  assert.deepEqual(itemsOf(set, 'notes'), bundle.records);
  assert.equal(manifest.watermark, bundle.watermark);
  for (const directory of [set, whole]) assert.equal(checkSet(scope, {directory}).complete, true);
});

test('C2: every table is in a section or left out with its reason, and a new one is noticed', t => {
  const w = workspace(t);
  const store = w.open();
  scene(store);
  store.execute(scope, 'find', {query: 'inventado', limit: 1});
  store.close();
  const db = new DatabaseSync(w.db);
  t.after(() => db.close());
  assert.deepEqual(uncovered(db), []);
  for (const {why} of EXCLUDED) assert.ok(why.length > 20);
  const names = db.prepare("SELECT name FROM sqlite_schema WHERE type='table'").all().map(row => String(row.name));
  for (const {name, tables} of EXCLUDED) assert.ok(names.some(table => tables.test(table)), `${name} is no table any more`);
  db.exec('CREATE TABLE synthetic_table (id TEXT PRIMARY KEY) STRICT; ALTER TABLE claims ADD COLUMN synthetic_column TEXT');
  assert.deepEqual(uncovered(db), ['claims.synthetic_column', 'synthetic_table']);
});

// C3

test('C3: all parts are of one instant, and another process writes while they are cut', t => {
  const w = workspace(t);
  const set = join(w.dir, 'set');
  let id = '';
  const store = w.open();
  t.after(onSteps(step => {
    if (step !== 'snapshot') return;
    ok(w, 'observe', observation('late', 'texto inventado tardío'));
    ok(w, 'revoke', revocation('late', id));
  }));
  id = saved(store, 'early', 'texto inventado temprano');
  const {watermark} = exported(store, set);
  assert.deepEqual(itemsOf(set, 'notes').map(note => [note.id, note.version, note.text]), [[id, 1, 'texto inventado temprano']]);
  assert.match(watermark, /^0:/);
  assert.equal((store.execute(scope, 'get', {record_id: id}) as {version: number}).version, 2);
});

// A store whose copies are measured by the clock of the process as it is.
function opened(t: TestContext, w: Workspace, options: StoreOptions = {}) {
  const store = new Store(w.db, false, undefined, undefined, options);
  t.after(() => store.close());
  return store;
}

test('C3: nothing can be written between one section and the next, and nothing has to wait once all are taken', t => {
  const w = workspace(t);
  saved(w.open(), 'a', 'una nota inventada');
  // It asks for the write lock at each step and does not wait.
  const db = new DatabaseSync(w.db);
  t.after(() => db.close());
  const seen: string[] = [];
  const store = w.open();
  t.after(onSteps(step => {
    try { db.exec('BEGIN IMMEDIATE'); db.exec('ROLLBACK'); seen.push(`${step}: free`); } catch (error) {
      assert.equal((error as {errcode: number}).errcode, 5);
      seen.push(`${step}: closed`);
    }
  }));
  exported(store, join(w.dir, 'set'));
  assert.deepEqual(seen, ['taking: closed', 'snapshot: free', 'part: free', 'publish: free']);
});

test('C3: a snapshot that takes too long gives way to who wants to save, and is tried again', t => {
  const w = workspace(t);
  saved(w.open(), 'a', 'una nota inventada');
  let slow = 1, now = 0n;
  const seen: string[] = [];
  // The clock of the limit is of the test: the machine has no say in which attempt is too slow.
  t.mock.method(process.hrtime, 'bigint', () => now);
  const store = opened(t, w);
  t.after(onSteps(step => {
    seen.push(step);
    // Longer than any save waits, so longer than the limit of a copy.
    if (step === 'taking' && slow-- > 0) now += 3_600_000_000_000n;
  }));
  exported(store, join(w.dir, 'set'));
  assert.deepEqual(seen, ['taking', 'taking', 'snapshot', 'part', 'publish']);
  assert.equal(checkSet(scope, {directory: join(w.dir, 'set')}).complete, true);
  // One that is always too slow is left, and says so.
  slow = Infinity;
  refused(() => exported(store, join(w.dir, 'other')), 'UNAVAILABLE', /^SET_TOO_SLOW: /);
  assert.deepEqual([remains(w.dir), existsSync(join(w.dir, 'other'))], [[], false]);
  saved(store, 'b', 'otra nota inventada');
});

test('C3: unless a test gives a clock, the limit is by one that runs', t => {
  const w = workspace(t);
  saved(w.open(), 'a', 'una nota inventada');
  // The clock of the process, run a thousand million times faster: any instant that passes is past the limit.
  const bigint = process.hrtime.bigint.bind(process.hrtime);
  t.mock.method(process.hrtime, 'bigint', () => bigint() * 1_000_000_000n);
  const store = opened(t, w);
  refused(() => exported(store, join(w.dir, 'set')), 'UNAVAILABLE', /^SET_TOO_SLOW: /);
});

test('C3: a process that saves pairs without rest never fails, and no copy holds half of a pair', async t => {
  const w = workspace(t);
  const store = w.open();
  fill(store, 1000);
  const stop = join(w.dir, 'stop');
  const child = spawn(process.execPath, [...NODE, '--input-type=module', '-e', `
    import { existsSync } from 'node:fs';
    import { Store, observeFields } from ${JSON.stringify(STORE)};
    const store = new Store(${JSON.stringify(w.db)});
    const scope = ${JSON.stringify(scope)};
    let saved = 0;
    for (; !existsSync(${JSON.stringify(stop)}); saved++) {
      store.inBatch(scope, steps => { for (const half of ['a', 'b']) steps.observe(observeFields(
        {source_ref: 'pair:' + saved, observed_at: '2026-01-01T00:00:00Z', text: half + saved, idempotency_key: half + saved})); });
      if (saved === 0) console.log('ready');
    }
    console.log(saved);
  `], {stdio: ['ignore', 'pipe', 'pipe']});
  let out = '', err = '';
  child.stderr.on('data', chunk => { err += chunk; });
  const ended = new Promise<number | null>(done => child.once('exit', done));
  await new Promise<void>(done => { child.stdout.on('data', chunk => { out += chunk; if (out.includes('ready')) done(); }); child.once('exit', () => done()); });
  const counts: number[] = [];
  try {
    for (let i = 0; i < 4; i++) {
      const set = join(w.dir, `set${i}`);
      exported(store, set);
      assert.equal(checkSet(scope, {directory: set}).complete, true);
      const pairs = new Map<string, number>();
      for (const {source_ref} of itemsOf(set, 'notes')) if (source_ref.startsWith('pair:')) pairs.set(source_ref, (pairs.get(source_ref) ?? 0) + 1);
      assert.ok([...pairs.values()].every(halves => halves === 2));
      counts.push(pairs.size);
    }
  } finally { writeFileSync(stop, ''); }
  assert.equal(await ended, 0, err);
  assert.ok(Number(out.trim().split('\n').at(-1)) > 0 && counts[0] > 0, out);
});

test('C3: the copy waits for its turn longer than a save does', async t => {
  const w = workspace(t);
  saved(w.open(), 'a', 'una nota inventada');
  // A store that gives up at once, and another process that holds the write lock for a second.
  const {Store: Opened} = await import('../src/store.ts');
  const store = new Opened(w.db, false, undefined, 20);
  t.after(() => store.close());
  const child = spawn(process.execPath, [...NODE, '--input-type=module', '-e', `
    import { DatabaseSync } from 'node:sqlite';
    const db = new DatabaseSync(${JSON.stringify(w.db)});
    db.exec('BEGIN IMMEDIATE');
    console.log('held');
    setTimeout(() => db.exec('COMMIT'), 1000);
  `], {stdio: ['ignore', 'pipe', 'inherit']});
  const ended = new Promise(done => child.once('exit', done));
  await new Promise(done => child.stdout.once('data', done));
  refused(() => saved(store, 'b', 'otra nota inventada'), 'UNAVAILABLE', /^DATABASE_BUSY: /);
  exported(store, join(w.dir, 'set'));
  assert.equal(checkSet(scope, {directory: join(w.dir, 'set')}).complete, true);
  await ended;
  // It leaves the connection as it was.
  const db = new DatabaseSync(w.db);
  t.after(() => db.close());
  db.exec('BEGIN IMMEDIATE');
  const {db: own} = store as unknown as {db: InstanceType<typeof DatabaseSync>};
  assert.equal(own.prepare('PRAGMA busy_timeout').get()!.timeout, 20);
  const from = performance.now();
  refused(() => saved(store, 'c', 'otra nota inventada más'), 'UNAVAILABLE', /^DATABASE_BUSY: /);
  measured(t, performance.now() - from, 5000, 'a save after the copy, with the database held');
});

test('C3: the snapshot is of its owner only, holds nothing withdrawn, and is gone at the end and on failure', t => {
  const w = workspace(t);
  const seen: string[] = [];
  const store = w.open();
  t.after(onSteps(step => {
    if (step !== 'snapshot') { if (step === 'part' && seen.length > 1) throw new Error('synthetic'); return; }
    const [name] = remains(w.dir);
    seen.push(name);
    assert.equal(statSync(join(w.dir, name)).mode & 0o777, 0o600);
    assert.ok(!readFileSync(join(w.dir, name)).includes('SECRETO'));
  }));
  const id = saved(store, 'a', 'SECRETO');
  saved(store, 'b', 'una nota inventada');
  store.execute(scope, 'revoke', revocation('a', id));
  exported(store, join(w.dir, 'set'));
  assert.equal(seen.length, 1);
  assert.deepEqual(remains(w.dir), []);
  assert.throws(() => exported(store, join(w.dir, 'other')), /synthetic/);
  assert.equal(seen.length, 2);
  assert.deepEqual([remains(w.dir), existsSync(join(w.dir, 'other'))], [[], false]);
});

test('C3: what a killed export leaves is removed by the next one, wherever it was going, and not what a live one uses', t => {
  const w = workspace(t);
  const away = join(w.dir, 'away');
  mkdirSync(away);
  const first = w.open();
  saved(first, 'a', 'una nota inventada');
  first.close();
  for (const step of ['snapshot', 'part', 'publish']) {
    const killed = spawnSync(process.execPath, [...NODE, '--input-type=module', '-e', `
      import { Store } from ${JSON.stringify(STORE)};
      import { onSteps } from ${JSON.stringify(STEPS)};
      const store = new Store(${JSON.stringify(w.db)});
      onSteps(step => { if (step === ${JSON.stringify(step)}) process.kill(process.pid, 'SIGKILL'); });
      store.execute(${JSON.stringify(scope)}, 'export-set', {directory: ${JSON.stringify(join(away, 'set'))}});
    `]);
    assert.equal(killed.signal, 'SIGKILL', String(killed.stderr));
    assert.equal(remains(w.dir).length, 1, step);
    assert.equal(existsSync(join(away, 'set')), false);
    const store = w.open();
    const stop = onSteps(at => {
      // A second export, while this one runs, removes only what is left over.
      if (at === 'snapshot') { ok(w, 'export-set', {directory: join(w.dir, `inner-${step}`)}); assert.equal(remains(w.dir).length, 1); }
    });
    try { exported(store, join(w.dir, `after-${step}`)); } finally { stop(); }
    assert.deepEqual([remains(w.dir), readdirSync(away)], [[], []], step);
    assert.equal(checkSet(scope, {directory: join(w.dir, `after-${step}`)}).complete, true);
  }
});

// C4

// A small set of several parts, and another of the same notes.
function twoSets(t: TestContext) {
  const w = workspace(t);
  const store = w.open();
  scene(store);
  const [set, other] = ['set', 'other'].map(name => join(w.dir, name));
  exported(store, set, {history: true});
  exported(store, other, {history: true});
  store.close();
  return {w, set, other, parts: manifestOf(set).parts.length};
}

function invalid(directory: string, detail: RegExp) {
  const error = refused(() => checkSet(scope, {directory}), 'INVALID_BUNDLE', detail);
  assert.ok(!/inventad|texto/.test(error.detail!), error.detail);
}

test('C4: whichever part is missing, cut, changed or of another set, the set is not valid and the part is named', t => {
  const {w, set, other, parts} = twoSets(t);
  assert.ok(parts >= 9);
  const damaged = (name: string, damage: (dir: string) => void, detail: RegExp) => {
    const dir = join(w.dir, 'damaged');
    cpSync(set, dir, {recursive: true});
    damage(dir);
    try { invalid(dir, detail); } catch (error) { throw new Error(name, {cause: error}); }
    rmSync(dir, {recursive: true});
  };
  for (let index = 1; index <= parts; index++) {
    const file = (dir: string, at = index) => join(dir, partFile(at));
    const named = (code: string) => new RegExp(`^${code}: part ${index} `);
    const bytes = readFileSync(file(set));
    damaged('missing', dir => rmSync(file(dir)), named('SET_PART_MISSING'));
    damaged('cut', dir => writeFileSync(file(dir), bytes.subarray(0, bytes.length - 7)), named('SET_PART_ALTERED'));
    damaged('empty', dir => writeFileSync(file(dir), ''), named('SET_PART_ALTERED'));
    for (const at of [0, bytes.length >> 1, bytes.length - 1]) {
      damaged(`byte ${at}`, dir => { const copy = Buffer.from(bytes); copy[at] ^= 1; writeFileSync(file(dir), copy); },
        // A changed byte of its own number, or of that of the copy, makes it look like another part.
        named('SET_PART_(ALTERED|REPEATED|OF_ANOTHER_SET)'));
    }
    damaged('of another set', dir => copyFileSync(file(other), file(dir)), named('SET_PART_OF_ANOTHER_SET'));
    damaged('repeated', dir => copyFileSync(file(set, index % parts + 1), file(dir)), named('SET_PART_REPEATED'));
    damaged('a link', dir => { rmSync(file(dir)); symlinkSync(file(set), file(dir)); }, named('SET_PART_NOT_A_FILE'));
    damaged('a folder', dir => { rmSync(file(dir)); mkdirSync(file(dir)); }, named('SET_PART_NOT_A_FILE'));
  }
  damaged('one more', dir => copyFileSync(join(dir, partFile(1)), join(dir, partFile(parts + 1))), new RegExp(`^SET_PART_NOT_LISTED: part ${parts + 1} `));
  damaged('a second copy', dir => copyFileSync(join(dir, partFile(2)), join(dir, 'part-00002 (texto).json')), /^SET_PART_NOT_LISTED: part 2 /);
  // The part itself through a hard link is the same bytes: a tool that saves space does that.
  const linked = join(w.dir, 'linked');
  mkdirSync(linked);
  for (const name of readdirSync(set)) linkSync(join(set, name), join(linked, name));
  assert.equal(checkSet(scope, {directory: linked}).complete, true);
});

test('C4: without its manifest, or with another, the set is not valid', t => {
  const {w, set, other} = twoSets(t);
  const manifest = join(set, 'manifest.json');
  const good = readFileSync(manifest);
  rmSync(manifest);
  invalid(set, /^SET_MANIFEST_MISSING: /);
  symlinkSync(join(other, 'manifest.json'), manifest);
  invalid(set, /^SET_MANIFEST_NOT_A_FILE: /);
  rmSync(manifest);
  for (const at of [0, 1, good.length >> 1, good.length - 2, good.length - 1]) {
    const copy = Buffer.from(good);
    copy[at] ^= 1;
    writeFileSync(manifest, copy);
    invalid(set, /^SET_MANIFEST_ALTERED: /);
  }
  for (const bytes of [good.subarray(0, good.length - 1), Buffer.concat([good, Buffer.from(' ')]), Buffer.alloc(0), Buffer.from('null\n')]) {
    writeFileSync(manifest, bytes);
    invalid(set, /^SET_MANIFEST_ALTERED: /);
  }
  copyFileSync(join(other, 'manifest.json'), manifest);
  invalid(set, /^SET_PART_OF_ANOTHER_SET: part 1 /);
  // Sealed again, but it does not add up.
  const seal = (change: (body: any) => void) => {
    const {sha256: _, ...body} = JSON.parse(good.toString('utf8'));
    change(body);
    writeFileSync(manifest, JSON.stringify({...body, sha256: sha(JSON.stringify(body))}) + '\n');
  };
  seal(() => {});
  assert.equal(checkSet(scope, {directory: set}).complete, true);
  for (const change of [(body: any) => { body.sections.notes++; }, (body: any) => { body.parts.pop(); }, (body: any) => { body.parts.reverse(); },
    (body: any) => { body.parts[0].index = '../x'; }, (body: any) => { body.extra = 1; }, (body: any) => { body.sections.synthetic = 0; },
    (body: any) => { body.watermark = 'x'; }, (body: any) => { body.schema_version = 6; }]) {
    seal(change);
    invalid(set, /^SET_/);
  }
  invalid(join(w.dir, 'nowhere'), /^SET_MISSING: /);
  invalid(w.db, /^SET_MISSING: /);
});

test('C4: check-set takes no database, creates nothing and refuses the set of another namespace', t => {
  const {w, set} = twoSets(t);
  const alone = join(w.dir, 'alone');
  mkdirSync(alone);
  renameSync(set, join(alone, 'set'));
  const before = readdirSync(w.dir, {recursive: true}).sort();
  const env = {CORTEX_STATE_DIR: join(w.dir, 'no-state')};
  const run = cli(w, ['check-set', w.scope], {directory: join(alone, 'set')}, env);
  assert.equal(run.status, 0, run.stderr);
  assert.deepEqual(Object.keys(JSON.parse(run.stdout)), ['complete', 'set_id', 'exported_at', 'parts', 'records', 'sections', 'history_left_out', 'watermark']);
  assert.deepEqual(readdirSync(w.dir, {recursive: true}).sort(), before);
  rmSync(join(alone, 'set', partFile(3)));
  const failed = cli(w, ['check-set', w.scope], {directory: join(alone, 'set')}, env);
  assert.deepEqual([failed.status, failed.stdout, JSON.parse(failed.stderr).error], [1, '', 'INVALID_BUNDLE']);
  assert.match(JSON.parse(failed.stderr).detail, /^SET_PART_MISSING: part 3 /);
  refused(() => checkSet({...scope, namespace: 'two'}, {directory: join(w.dir, 'other')}), 'UNAUTHORIZED');
  assert.equal(cli(w, ['check-set', w.scope, w.db], {}).status, 2);
  for (const input of [{}, {directory: ''}, {directory: 1}, {directory: set, extra: 1}]) refused(() => checkSet(scope, input), 'INVALID_INPUT');
});

// C5

const PHRASE = 'frase inventada única 7f3c91';

// The phrase in a note, in one derived from it, in an old version of it and in two claims that came out of it.
function told(store: Store) {
  const old = saved(store, 'old', `${PHRASE} versión vieja`);
  const source = store.inBatch(scope, steps => steps.observe({...observeFields(observation('source', PHRASE)),
    replacing: {targets: [{record_id: old, expected_version: 1}], reason_code: 'outdated'}})).receipt.record_id;
  const derived = saved(store, 'derived', `resumen: ${PHRASE}`);
  const reason = saved(store, 'reason', 'un motivo inventado');
  const kept = saved(store, 'kept', 'otra nota inventada');
  const refs = {support: [{record_id: source, group: 'g'}, {record_id: derived, derived_from: source}, {record_id: kept, group: 'h'}]};
  const claim = (key: string, statement: string, extra: object) => (store.execute(scope, 'claim_add',
    {statement, idempotency_key: key, ...extra}) as {claim_id: string}).claim_id;
  return {old, source, derived, reason, kept, claims: [claim('same', PHRASE.toUpperCase(), refs),
    claim('named', `se concluye que ${PHRASE}`, {statement_from: [derived]})], free: claim('free', 'una conclusión libre', refs)};
}
const withdraw = (store: Store, ids: ReturnType<typeof told>) => store.execute(scope, 'withdraw',
  {record_ids: [ids.source], reason_record_id: ids.reason, idempotency_key: 'w'});

function silent(store: Store, w: Workspace, ids: ReturnType<typeof told>, gone = [ids.old, ids.source, ids.derived]) {
  for (const history of [false, true]) {
    const set = join(w.dir, `silent-${history}`);
    exported(store, set, {history});
    const bytes = bytesOf(set).toString('utf8').toLowerCase();
    assert.ok(!bytes.includes('frase inventada') && !bytes.includes('7f3c91'));
    const notes = new Map(itemsOf(set, 'notes').map(note => [note.id, note]));
    for (const id of gone) assert.deepEqual([notes.get(id).version, notes.get(id).text], [2, null]);
    const withdrawnIds = itemsOf(set, 'departures').filter(way => way.how === 'withdrawn').map(way => way.record_id);
    assert.deepEqual(withdrawnIds.sort(), [...gone].sort());
    assert.equal(notes.get(ids.kept).text, 'otra nota inventada');
    const statements = new Map(itemsOf(set, 'claims').map(claim => [claim.claim_id, claim.statement]));
    assert.deepEqual([...ids.claims.map(id => statements.get(id)), statements.get(ids.free)], [null, null, 'una conclusión libre']);
    assert.deepEqual(itemsOf(set, 'history'), []);
    assert.equal(checkSet(scope, {directory: set}).complete, true);
  }
}
// The phrase is looked for in the snapshot too: a cut would leave it on the disk.
const watched = (t: TestContext, w: Workspace) => t.after(onSteps(step => {
  if (step !== 'snapshot') return;
  for (const name of remains(w.dir)) assert.ok(!/frase inventada/i.test(readFileSync(join(w.dir, name), 'utf8')));
}));

test('C5: while nothing is withdrawn the phrase is in the copy: the search below can find it', t => {
  const w = workspace(t);
  const store = w.open();
  told(store);
  exported(store, join(w.dir, 'set'), {history: true});
  const text = bytesOf(join(w.dir, 'set')).toString('utf8');
  for (const said of [`${PHRASE} versión vieja`, `resumen: ${PHRASE}`, PHRASE.toUpperCase(), `se concluye que ${PHRASE}`]) assert.ok(text.includes(said), said);
});

test('C5: a withdrawn phrase is in no byte of the copy: the note, what derives from it, its old version and its claims', t => {
  const w = workspace(t);
  const store = w.open();
  watched(t, w);
  const ids = told(store);
  withdraw(store, ids);
  silent(store, w, ids);
});

test('C5: nor when the withdrawal was cut before it was recomputed', t => {
  const w = workspace(t);
  watched(t, w);
  const store = w.open(w.db, {traversalBound: 0, afterWithdrawalRecorded: () => { throw new Error('cut'); }});
  const ids = told(store);
  assert.throws(() => withdraw(store, ids), /cut/);
  const db = new DatabaseSync(w.db, {readOnly: true});
  assert.deepEqual([db.prepare('SELECT version FROM records WHERE id=?').get(ids.derived)!.version,
    db.prepare('SELECT count(*) AS n FROM claims WHERE pending=1').get()!.n], [1, 3]);
  db.close();
  silent(store, w, ids);
});

for (const [name, whole] of [['every withdrawn note', true], ['only the note that was withdrawn', false]] as const) {
  test(`C5: nor from a database older than its ledger, which names ${name}`, t => {
    const w = workspace(t);
    const first = w.open();
    const ids = told(first);
    first.close();
    copyFileSync(w.db, w.db + '.before');
    const second = w.open();
    withdraw(second, ids);
    second.close();
    renameSync(w.db + '.before', w.db);
    if (!whole) {
      // As a ledger brought from an instance that did not know what was derived here.
      const line = readFileSync(w.db + '.withdrawn', 'utf8').split('\n').find(text => text.includes(ids.source) && text.includes('mark'))!;
      writeFileSync(w.db + '.withdrawn', line + '\n');
      rmSync(join(w.state, 'withdrawn'), {recursive: true});
    }
    const store = w.open();
  watched(t, w);
    silent(store, w, ids);
    assert.ok(store.warnings.some(warning => warning.warning === 'WITHDRAWN_BY_LEDGER'));
  });
}

test('C5: a withdrawn note whose text survived in the database stops the copy', t => {
  const w = workspace(t);
  const store = w.open();
  const id = saved(store, 'a', PHRASE);
  store.execute(scope, 'revoke', revocation('a', id));
  const db = new DatabaseSync(w.db);
  db.exec('DROP TRIGGER guard_records_update');
  db.prepare('UPDATE records SET text=? WHERE id=?').run(PHRASE, id);
  db.close();
  const error = refused(() => exported(store, join(w.dir, 'set')), 'INVALID_BUNDLE');
  assert.ok(!String(error.detail).includes(PHRASE));
  assert.deepEqual([remains(w.dir), existsSync(join(w.dir, 'set'))], [[], false]);
});

// C6

test('C6: restore refuses a part and a manifest, and writes nothing', t => {
  const {w, set} = twoSets(t);
  const target = join(w.dir, 'target.sqlite');
  writeFileSync(target + '.withdrawn', '');
  const env = {CORTEX_WITHDRAWAL_WATERMARK: `0:${sha('')}`};
  const given = (name: string) => JSON.parse(readFileSync(join(set, name), 'utf8'));
  for (const name of ['manifest.json', partFile(1)]) {
    const run = cli(w, ['restore', w.scope, target], given(name), env);
    assert.deepEqual([run.status, JSON.parse(run.stderr).error], [1, 'INVALID_BUNDLE'], name);
  }
  const store = w.open(target);
  for (const name of readdirSync(set)) refused(() => store.execute(scope, 'restore', given(name)), 'INVALID_BUNDLE');
  const db = new DatabaseSync(target, {readOnly: true});
  t.after(() => db.close());
  assert.equal(db.prepare('SELECT count(*) AS n FROM records').get()!.n, 0);
});

test('C6: the notice that the copy no longer fits, and the refusal of export, name export-set', t => {
  const w = crowded(t);
  const saving = cli(w, ['observe', w.scope, w.db], observation('one-more', 'una nota inventada'));
  const warning = JSON.parse(saving.stderr);
  assert.equal(warning.warning, 'BACKUP_OVER_LIMIT');
  assert.match(warning.detail, /export-set/);
  assert.match(JSON.parse(cli(w, ['export', w.scope, w.db], {}).stderr).detail, /export-set/);
});

test('export-set does not make an empty copy of a database that is not there', t => {
  const w = workspace(t);
  const run = cli(w, ['export-set', w.scope, w.db], {directory: join(w.dir, 'set')});
  assert.deepEqual([run.status, JSON.parse(run.stderr).error], [1, 'UNAVAILABLE']);
  assert.match(JSON.parse(run.stderr).detail, /^DATABASE_MISSING: /);
  assert.deepEqual(readdirSync(w.dir), [basename(w.scope)]);
  const store = w.open();
  for (const input of [{}, {directory: ''}, {directory: join(w.dir, 'x'), history: 1}, {directory: join(w.dir, 'x'), extra: 1}]) {
    refused(() => store.execute(scope, 'export-set', input), 'INVALID_INPUT');
  }
  refused(() => store.execute(scope, 'export-set', {directory: join(w.dir, 'x'), namespace: 'two'}), 'UNAUTHORIZED');
});

test('the contract names every section, every table left out and every code of check-set', () => {
  const page = readFileSync(fileURLToPath(new URL('../docs/contracts/backup-set-v5.md', import.meta.url)), 'utf8');
  for (const {name} of [...SECTIONS, ...EXCLUDED]) assert.ok(page.includes('`' + name + '`'), name);
  const source = readFileSync(fileURLToPath(new URL('../src/bundle_set.ts', import.meta.url)), 'utf8');
  for (const code of new Set(source.match(/\bSET_[A-Z_]+\b/g))) assert.ok(page.includes('`' + code + '`'), code);
});
