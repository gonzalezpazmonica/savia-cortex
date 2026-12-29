// SC-006 G1: indexes are derived data, rebuilt from the canonical records table.
// AC4 (withdrawal survives restart and rebuild), AC5 (restore), and rollback of the index
// together with records. Synthetic data only, in temporary directories.
import { HANG_MS } from './support/hang.ts';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, readlinkSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test, type TestContext } from 'node:test';
import { indexTable } from '../src/fts.ts';
import { CortexError, Store } from '../src/store.ts';
import { startTarget } from './support/restore_gate.ts';

type Scope = { principal: string; namespace: string };
type Result = { hits: { record_id: string }[]; truncated: boolean };

const ONE: Scope = {principal: 'fixture', namespace: 'one'};
const TWO: Scope = {principal: 'fixture', namespace: 'two'};

function directory(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'cortex-rebuild-'));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  return dir;
}

function open<T>(database: string, use: (store: Store) => T, readOnly = false): T {
  const store = new Store(database, readOnly);
  try {
    return use(store);
  } finally {
    store.close();
  }
}

function direct<T>(database: string, use: (db: DatabaseSync) => T): T {
  const db = new DatabaseSync(database);
  try {
    return use(db);
  } finally {
    db.close();
  }
}

let key = 0;
function observe(store: Store, scope: Scope, text: string, idempotency_key = `k${key++}`) {
  return (store.execute(scope, 'observe', {
    source_ref: `fixture:${scope.namespace}`, observed_at: '2026-11-30T09:00:00Z', text, idempotency_key,
  }) as {record_id: string}).record_id;
}

function revoke(store: Store, scope: Scope, record_id: string, idempotency_key = `r${key++}`) {
  return store.execute(scope, 'revoke', {record_id, expected_version: 1, reason: 'fixture', idempotency_key});
}

function search(store: Store, scope: Scope, query: string) {
  const result = store.execute(scope, 'search', {query, limit: 50}) as Result;
  return {hits: result.hits.map(hit => ({...hit})), truncated: result.truncated};
}

function ids(store: Store, scope: Scope, query: string) {
  return search(store, scope, query).hits.map(hit => hit.record_id).sort();
}

function rejects(run: () => unknown, code: string) {
  assert.throws(run, error => error instanceof CortexError && error.code === code);
}

function indexed(db: DatabaseSync, namespace: string) {
  const table = indexTable(db, namespace);
  if (!table) return null;
  return (db.prepare(`SELECT count(*) AS c FROM ${table}`).get() as {c: number}).c;
}

function active(db: DatabaseSync, namespace: string) {
  return (db.prepare('SELECT count(*) AS c FROM records WHERE namespace=? AND withdrawn_at IS NULL')
    .get(namespace) as {c: number}).c;
}

function count(db: DatabaseSync, table: 'namespaces' | 'records') {
  return Number((db.prepare(`SELECT count(*) AS c FROM ${table}`).get() as {c: number}).c);
}

function ftsTables(db: DatabaseSync) {
  // Index tables only, not their FTS5 shadow tables (fts_ns_<id>_data, ...).
  return db.prepare("SELECT name FROM sqlite_schema WHERE type='table' ORDER BY name")
    .all().map(row => String(row.name)).filter(name => /^fts_ns_\d+$/.test(name));
}

function cli(dir: string, scope: Scope, database: string, input: unknown) {
  const config = join(dir, scope.namespace + '.json');
  writeFileSync(config, JSON.stringify(scope));
  const run = spawnSync(process.execPath, [
    '--disable-warning=ExperimentalWarning', '--experimental-strip-types', 'src/cli.ts', 'search', config, database,
  ], {encoding: 'utf8', input: JSON.stringify(input), timeout: HANG_MS, killSignal: 'SIGKILL'});
  assert.ifError(run.error);
  assert.equal(run.status, 0, run.stderr);
  return JSON.parse(run.stdout) as Result;
}

test('a revoked record stays out after restart and index rebuild (SC-006 AC4)', t => {
  const dir = directory(t);
  const database = join(dir, 'store.sqlite');
  const {kept, gone, twin} = open(database, store => {
    const kept = observe(store, ONE, 'release readiness kept');
    const gone = observe(store, ONE, 'release readiness withdrawn');
    const twin = observe(store, TWO, 'release readiness withdrawn');
    revoke(store, ONE, gone);
    return {kept, gone, twin};
  });
  // New process, new connection: only the active record of the caller's namespace.
  const before = cli(dir, ONE, database, {query: 'readiness', limit: 50});
  assert.deepEqual(before.hits.map(hit => hit.record_id), [kept]);

  assert.equal(open(database, store => store.rebuildIndex('one')), 1);
  const after = cli(dir, ONE, database, {query: 'readiness', limit: 50});
  assert.deepEqual(after, before);
  assert.deepEqual(cli(dir, ONE, database, {query: 'withdrawn', limit: 50}), {hits: [], truncated: false});
  assert.deepEqual(cli(dir, TWO, database, {query: 'withdrawn', limit: 50}).hits.map(hit => hit.record_id), [twin]);
  assert.notEqual(gone, twin);
  direct(database, db => assert.deepEqual([indexed(db, 'one'), indexed(db, 'two')], [1, 1]));
  rejects(() => open(database, store => store.rebuildIndex('one'), true), 'UNAVAILABLE');
});

test('a hand-dropped index is scanned read-only and rebuilt on the next write open', t => {
  const dir = directory(t);
  const database = join(dir, 'store.sqlite');
  const expected = open(database, store => {
    observe(store, ONE, 'harbour inspection logged');
    revoke(store, ONE, observe(store, ONE, 'harbour withdrawn entry'));
    observe(store, ONE, 'harbour second pass');
    observe(store, TWO, 'harbour inspection logged');
    return {one: search(store, ONE, 'harbour'), two: search(store, TWO, 'harbour'), short: search(store, ONE, 'ha')};
  });
  assert.equal(expected.one.hits.length, 2);
  const dropped = direct(database, db => {
    const table = indexTable(db, 'one');
    assert.ok(table);
    db.exec(`DROP TABLE ${table}`);
    return table;
  });

  // Read-only (MCP): a complete answer from records (review P1-1), never a write to the file.
  const bytes = readFileSync(database);
  assert.deepEqual(open(database, store => search(store, ONE, 'harbour'), true), expected.one);
  assert.deepEqual(open(database, store => search(store, ONE, 'ha'), true), expected.short);
  assert.deepEqual(open(database, store => search(store, TWO, 'harbour'), true), expected.two);
  assert.deepEqual(open(database, store => search(store, {...ONE, namespace: 'empty'}, 'harbour'), true),
    {hits: [], truncated: false});
  assert.ok(readFileSync(database).equals(bytes), 'read-only open changed the database');

  open(database, () => undefined);
  direct(database, db => {
    assert.equal(indexTable(db, 'one'), dropped);
    assert.equal(indexed(db, 'one'), active(db, 'one'));
  });
  const reopened = open(database, store => ({
    one: search(store, ONE, 'harbour'), two: search(store, TWO, 'harbour'), short: search(store, ONE, 'ha'),
  }), true);
  assert.deepEqual(reopened, expected);
});

test('a base written without indexes (preview schema) is indexed on the first write open', t => {
  const dir = directory(t);
  const database = join(dir, 'preview.sqlite');
  direct(database, db => {
    db.exec(`CREATE TABLE records (
      namespace TEXT NOT NULL, id TEXT NOT NULL, version INTEGER NOT NULL,
      source_ref TEXT NOT NULL, observed_at TEXT NOT NULL, recorded_at TEXT NOT NULL,
      text TEXT, withdrawn_at TEXT, PRIMARY KEY(namespace, id)) STRICT`);
    const insert = db.prepare('INSERT INTO records VALUES(?,?,?,?,?,?,?,?)');
    const at = '2026-11-28T12:00:00.000Z';
    insert.run('one', 'live', 1, 'fixture:live', at, at, 'quiet ledger entry', null);
    insert.run('one', 'gone', 2, 'fixture:gone', at, at, null, at);
    insert.run('two', 'other', 1, 'fixture:other', at, '2026-11-28T12:00:01.000Z', 'quiet ledger entry', null);
  });
  // Review P1-1: no index and read-only is a complete scan with main's rule, not UNAVAILABLE.
  assert.deepEqual(open(database, store => ids(store, ONE, 'ledger'), true), ['live']);
  open(database, () => undefined);
  direct(database, db => {
    assert.deepEqual([indexed(db, 'one'), indexed(db, 'two')], [1, 1]);
    assert.equal(ftsTables(db).length, 2);
  });
  open(database, store => {
    assert.deepEqual(ids(store, ONE, 'ledger'), ['live']);
    assert.deepEqual(ids(store, TWO, 'ledger'), ['other']);
  }, true);
});

test('restore leaves the index built; a damaged bundle leaves the target empty, index included', t => {
  const dir = directory(t);
  const source = join(dir, 'source.sqlite');
  const {bundle, expected} = open(source, store => {
    for (let i = 0; i < 12; i++) {
      const id = observe(store, ONE, `restore fixture ${i} beacon`);
      if (i % 3 === 0) revoke(store, ONE, id);
    }
    observe(store, TWO, 'restore fixture beacon elsewhere');
    return {bundle: store.execute(ONE, 'export', {}) as {records: {text: string | null}[]},
      expected: search(store, ONE, 'beacon')};
  });
  assert.equal(expected.hits.length, 8);

  const damaged = join(dir, 'damaged.sqlite');
  const broken = structuredClone(bundle);
  broken.records[1].text = 'tampered beacon';
  rejects(() => open(damaged, store => store.execute(ONE, 'restore', broken)), 'INVALID_BUNDLE');
  direct(damaged, db => {
    assert.deepEqual(ftsTables(db), []);
    assert.equal(count(db, 'namespaces'), 0);
    assert.equal(count(db, 'records'), 0);
  });

  // A failure in the middle of the restore transaction also leaves no index behind.
  const failing = startTarget(join(dir, 'failing.sqlite'), source);
  new Store(failing).close();
  direct(failing, db => db.exec(`CREATE TRIGGER fail_second BEFORE INSERT ON records
    WHEN (SELECT count(*) FROM records) >= 1 BEGIN SELECT RAISE(ABORT, 'injected'); END`));
  assert.throws(() => open(failing, store => store.execute(ONE, 'restore', bundle)), /injected/);
  direct(failing, db => {
    assert.deepEqual(ftsTables(db), []);
    assert.equal(count(db, 'namespaces'), 0);
  });

  const target = startTarget(join(dir, 'target.sqlite'), source);
  assert.deepEqual(open(target, store => store.execute(ONE, 'restore', bundle)), {restored: 12});
  direct(target, db => {
    assert.equal(indexed(db, 'one'), 8);
    assert.equal(active(db, 'one'), 8);
    assert.deepEqual(ftsTables(db).length, 1);
  });
  assert.deepEqual(open(target, store => search(store, ONE, 'beacon'), true), expected);
  assert.deepEqual(open(target, store => search(store, TWO, 'beacon'), true), {hits: [], truncated: false});
});

test('a failure in the middle of observe or revoke leaves records and index aligned', t => {
  const dir = directory(t);
  const database = join(dir, 'store.sqlite');
  const live = open(database, store => observe(store, ONE, 'aligned canary record'));
  // Fault injection: the receipt insert runs after the record and index writes.
  direct(database, db => db.exec(`CREATE TRIGGER inject_fault BEFORE INSERT ON receipts
    WHEN new.request_key LIKE 'boom%' BEGIN SELECT RAISE(ABORT, 'injected'); END`));
  const snapshot = (db: DatabaseSync) => ({
    records: db.prepare('SELECT namespace,id,version,text FROM records ORDER BY namespace,id').all().map(r => ({...r})),
    one: indexed(db, 'one'), fresh: indexed(db, 'fresh'), active: active(db, 'one'),
    namespaces: db.prepare('SELECT name FROM namespaces ORDER BY name').all().map(r => r.name),
    tables: ftsTables(db),
  });
  const before = direct(database, snapshot);
  assert.equal(before.one, 1);

  open(database, store => {
    assert.throws(() => observe(store, ONE, 'aborted canary record', 'boom-observe'), /injected/);
    // First observation of a namespace: its mapping row and index table roll back too.
    assert.throws(() => observe(store, {...ONE, namespace: 'fresh'}, 'aborted canary record', 'boom-fresh'),
      /injected/);
    assert.throws(() => revoke(store, ONE, live, 'boom-revoke'), /injected/);
    assert.deepEqual(ids(store, ONE, 'canary'), [live]);
    assert.deepEqual(ids(store, ONE, 'aborted'), []);
  });
  direct(database, db => {
    assert.deepEqual(snapshot(db), before);
    db.exec("INSERT INTO " + indexTable(db, 'one') + "(" + indexTable(db, 'one') + ", rank) VALUES ('integrity-check', 1)");
    db.exec('DROP TRIGGER inject_fault');
  });
  open(database, store => {
    observe(store, ONE, 'later canary record');
    revoke(store, ONE, live);
    assert.equal(ids(store, ONE, 'canary').length, 1);
    assert.notDeepEqual(ids(store, ONE, 'canary'), [live]);
  });
  direct(database, db => assert.equal(indexed(db, 'one'), active(db, 'one')));
});

test('read-only search on a base without indexes answers from records, writing nothing (review P1-1)', t => {
  const dir = directory(t);
  const database = join(dir, 'preview.sqlite');
  direct(database, db => {
    db.exec(`CREATE TABLE records (
      namespace TEXT NOT NULL, id TEXT NOT NULL, version INTEGER NOT NULL,
      source_ref TEXT NOT NULL, observed_at TEXT NOT NULL, recorded_at TEXT NOT NULL,
      text TEXT, withdrawn_at TEXT, PRIMARY KEY(namespace, id)) STRICT`);
    const add = db.prepare("INSERT INTO records VALUES(?,?,?,?,?,?,?,?)");
    const at = '2026-11-28T12:00:00.000Z';
    add.run('one', 'a', 1, 'fixture', at, at, 'Quiet ledger entry', null);
    add.run('one', 'b', 1, 'fixture', at, '2026-11-28T13:00:00.000Z', 'quiet second entry', null);
    add.run('one', 'c', 2, 'fixture', at, at, null, at);
    add.run('two', 'd', 1, 'fixture', at, at, 'quiet elsewhere', null);
  });
  const bytes = readFileSync(database);
  for (const query of ['quiet', 'qu']) {
    const hits = open(database, store => search(store, ONE, query), true);
    assert.deepEqual(hits.hits.map(hit => hit.record_id), ['b', 'a'], query);
    assert.deepEqual(open(database, store => search(store, {...ONE, namespace: 'empty'}, query), true),
      {hits: [], truncated: false});
  }
  assert.ok(readFileSync(database).equals(bytes), 'read-only open changed the database');
});

test('a failed rebuild on open is a typed CortexError and the base stays openable (review P2-3)', t => {
  const dir = directory(t);
  const database = join(dir, 'store.sqlite');
  open(database, store => observe(store, ONE, 'harbour inspection logged'));
  direct(database, db => {
    db.exec(`DROP TABLE ${indexTable(db, 'one')}`);
    db.exec(`CREATE TRIGGER inject_rebuild BEFORE INSERT ON namespaces
      BEGIN SELECT RAISE(ABORT, 'injected'); END`);
    db.exec('DELETE FROM namespaces');
  });
  const openHandles = () => readdirSync('/proc/self/fd')
    .map(fd => { try { return readlinkSync('/proc/self/fd/' + fd); } catch { return ''; } })
    .filter(target => target === database).length;
  const before = openHandles();
  rejects(() => new Store(database), 'UNAVAILABLE');
  assert.equal(openHandles(), before, 'the failed open leaked its database handle');
  direct(database, db => {
    db.exec('DROP TRIGGER inject_rebuild');
    assert.equal(indexTable(db, 'one'), undefined);
  });
  assert.deepEqual(open(database, store => ids(store, ONE, 'harbour').length), 1);
});
