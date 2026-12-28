// Restart recovery after a process crash in the middle of a Store write
// (docs/plans/delivery.md row 4; threat-model-v0: retried requests must not
// duplicate a write, no storage corruption, idempotent writes, backup restore).
//
// A real child process imports src/store.ts, patches DatabaseSync.prototype.exec
// so that the literal 'COMMIT' reports what the doomed transaction holds and then
// SIGKILLs its own process before the commit runs. The parent reopens the file.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { Store } from '../src/store.ts';
import { startTarget } from './support/restore_gate.ts';

type Row = Record<string, unknown>;
type Scope = { principal: string; namespace: string };
type Pending = { records: Row[]; receipts: Row[] };

const STORE_URL = pathToFileURL(join(import.meta.dirname, '..', 'src', 'store.ts')).href;
const CLI = join(import.meta.dirname, '..', 'src', 'cli.ts');
const CHILD_TIMEOUT_MS = 15_000;
const main: Scope = {principal: 'fixture', namespace: 'main'};
const other: Scope = {principal: 'fixture', namespace: 'other'};

const CHILD = `
import { writeSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
const spec = JSON.parse(process.env.CORTEX_CRASH_SPEC);
const { Store } = await import(spec.store);
const exec = DatabaseSync.prototype.exec;
// Opened before the trap: opening may commit on its own (index rebuild); the kill belongs to the write.
const store = new Store(spec.database);
DatabaseSync.prototype.exec = function (sql) {
  if (sql.trim() === 'COMMIT') {
    const pending = {
      records: this.prepare('SELECT namespace,id,version,text,withdrawn_at FROM records ORDER BY namespace,id').all(),
      receipts: this.prepare('SELECT namespace,operation,request_key,response FROM receipts ORDER BY namespace,operation,request_key').all(),
    };
    writeSync(1, JSON.stringify({pending}) + '\\n');
    process.kill(process.pid, 'SIGKILL');
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5000);
    writeSync(1, JSON.stringify({survived: true}) + '\\n');
    process.exit(3);
  }
  return exec.call(this, sql);
};
const result = store.execute(spec.scope, spec.operation, spec.input);
writeSync(1, JSON.stringify({completed: result}) + '\\n');
`;

function crashAtCommit(database: string, scope: Scope, operation: string, input: unknown): Pending {
  const run = spawnSync(process.execPath, [
    '--disable-warning=ExperimentalWarning', '--experimental-strip-types', '--input-type=module', '-e', CHILD,
  ], {
    encoding: 'utf8', timeout: CHILD_TIMEOUT_MS, killSignal: 'SIGKILL',
    env: {...process.env, CORTEX_CRASH_SPEC: JSON.stringify({store: STORE_URL, database, scope, operation, input})},
  });
  assert.ifError(run.error);
  const lines = run.stdout.trim().split('\n').filter(Boolean).map(line => JSON.parse(line));
  assert.equal(run.signal, 'SIGKILL', `child did not die at COMMIT: ${run.stdout}${run.stderr}`);
  assert.equal(lines.length, 1, run.stdout);
  return lines[0].pending as Pending;
}

function setup(t: { after: (fn: () => void) => void }) {
  const dir = mkdtempSync(join(tmpdir(), 'cortex-crash-'));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  return dir;
}

function raw<T>(database: string, read: (db: DatabaseSync) => T): T {
  const db = new DatabaseSync(database, {readOnly: true});
  try {
    return read(db);
  } finally {
    db.close();
  }
}

function integrity(database: string) {
  return raw(database, db => db.prepare('PRAGMA integrity_check').all().map(row => ({...row})));
}

function namespaceRows(database: string, namespace: string) {
  return raw(database, db => ({
    records: db.prepare('SELECT * FROM records WHERE namespace=? ORDER BY id').all(namespace).map(row => ({...row})),
    receipts: db.prepare('SELECT * FROM receipts WHERE namespace=? ORDER BY operation,request_key')
      .all(namespace).map(row => ({...row})),
  }));
}

// Case 4: after every crash the file is sound and no other namespace moved.
function assertSoundAfterCrash(database: string, otherBefore: unknown) {
  assert.deepEqual(integrity(database), [{integrity_check: 'ok'}]);
  assert.deepEqual(namespaceRows(database, 'other'), otherBefore);
}

function receiptsFor(database: string, scope: Scope, operation: string, key: string) {
  return raw(database, db => db.prepare(
    'SELECT response FROM receipts WHERE principal=? AND namespace=? AND operation=? AND request_key=?'
  ).all(scope.principal, scope.namespace, operation, key).map(row => JSON.parse(String(row.response))));
}

function withStore<T>(database: string, use: (store: Store) => T): T {
  const store = new Store(database);
  try {
    return use(store);
  } finally {
    store.close();
  }
}

function observation(text: string, key: string) {
  return {source_ref: 'fixture:crash', observed_at: '2026-11-30T09:00:00Z', text, idempotency_key: key};
}

function hits(store: Store, scope: Scope, query: string) {
  const result = store.execute(scope, 'search', {query, limit: 50}) as { hits: { record_id: string }[] };
  return result.hits.map(hit => hit.record_id).sort();
}

// Synthetic base: two namespaces, one of them with a record that shares its id
// with a record of the namespace under test, so an unscoped write would show.
function seed(database: string) {
  return withStore(database, store => {
    const target = store.execute(main, 'observe', observation('crash fixture alpha', 'seed-main')) as { record_id: string };
    for (let i = 0; i < 3; i++) store.execute(other, 'observe', observation(`crash fixture other ${i}`, `seed-other-${i}`));
    const {record_id} = store.execute(other, 'observe', observation('crash fixture withdrawn', 'seed-other-w')) as { record_id: string };
    store.execute(other, 'revoke', {record_id, expected_version: 1, reason: 'fixture', idempotency_key: 'seed-rev'});
    const db = new DatabaseSync(database);
    try {
      db.prepare(`INSERT INTO records(namespace,id,version,source_ref,observed_at,recorded_at,text,withdrawn_at) SELECT 'other',id,version,'fixture:twin',observed_at,recorded_at,
        'crash fixture twin',withdrawn_at FROM records WHERE namespace='main' AND id=?`).run(target.record_id);
    } finally {
      db.close();
    }
    return {target: target.record_id, otherBefore: namespaceRows(database, 'other')};
  });
}

test('observe killed at COMMIT leaves nothing and its retry writes exactly once', {timeout: 20_000}, t => {
  const database = join(setup(t), 'store.db');
  const {otherBefore} = seed(database);
  const input = observation('crash fixture beta', 'observe-crash');

  const pending = crashAtCommit(database, main, 'observe', input);
  const doomed = pending.receipts.filter(row => row.request_key === 'observe-crash')
    .map(row => JSON.parse(String(row.response)) as { record_id: string; receipt: string });
  assert.ok(doomed.length === 1 && pending.records.some(row => row.id === doomed[0].record_id),
    'the kill must land after the record and receipt writes');
  const [lost] = doomed;

  assertSoundAfterCrash(database, otherBefore);
  assert.deepEqual({
    receipts: receiptsFor(database, main, 'observe', 'observe-crash'),
    records: namespaceRows(database, 'main').records.filter(row => row.text === input.text),
  }, {receipts: [], records: []});

  const retried = withStore(database, store => store.execute(main, 'observe', input)) as { record_id: string; receipt: string };
  assert.notEqual(retried.receipt, lost.receipt);
  assert.notEqual(retried.record_id, lost.record_id);
  withStore(database, store => {
    assert.deepEqual(hits(store, main, 'beta'), [retried.record_id]);
    assert.deepEqual(store.execute(main, 'observe', input), retried);
    assert.deepEqual(hits(store, main, 'beta'), [retried.record_id]);
  });
});

test('revoke killed at COMMIT keeps version 1 and its retry withdraws once', {timeout: 20_000}, t => {
  const database = join(setup(t), 'store.db');
  const {target, otherBefore} = seed(database);
  const revoke = {record_id: target, expected_version: 1, reason: 'crash fixture', idempotency_key: 'revoke-crash'};

  const pending = crashAtCommit(database, main, 'revoke', revoke);
  assert.deepEqual(pending.records.filter(row => row.namespace === 'main' && row.id === target)
    .map(row => row.version), [2], 'the kill must land after the withdrawal write');

  assertSoundAfterCrash(database, otherBefore);
  const [row] = namespaceRows(database, 'main').records.filter(r => r.id === target);
  assert.deepEqual({
    row: [row.version, row.text, row.withdrawn_at],
    receipts: receiptsFor(database, main, 'revoke', 'revoke-crash'),
    hits: withStore(database, store => hits(store, main, 'alpha')),
    // The ledger already names the record, so readers hide it although nothing was committed (SC-014 rule 8).
  }, {row: [1, 'crash fixture alpha', null], receipts: [], hits: []});

  withStore(database, store => {
    // A failed write on the reopened store must not wedge the retry behind it.
    assert.throws(() => store.execute(main, 'revoke', {...revoke, expected_version: 2, idempotency_key: 'stale'}),
      {code: 'STALE_VERSION'});
    const first = store.execute(main, 'revoke', revoke) as { version: number };
    assert.equal(first.version, 2);
    assert.deepEqual(store.execute(main, 'revoke', revoke), first);
    assert.deepEqual(hits(store, main, 'alpha'), []);
  });
  const [after] = namespaceRows(database, 'main').records.filter(r => r.id === target);
  assert.deepEqual([after.version, after.text, typeof after.withdrawn_at], [2, null, 'string']);
  assert.deepEqual(namespaceRows(database, 'other'), otherBefore);
});

test('restore killed at COMMIT leaves an empty target and its retry restores the bundle', {timeout: 20_000}, t => {
  const dir = setup(t);
  const source = join(dir, 'source.db');
  const bundle = withStore(source, store => {
    for (let i = 0; i < 40; i++) {
      const {record_id} = store.execute(main, 'observe',
        observation(`restore fixture ${i} ${'x'.repeat(2048)}`, `src-${i}`)) as { record_id: string };
      if (i % 5 === 0) store.execute(main, 'revoke', {record_id, expected_version: 1, reason: 'fixture', idempotency_key: `rev-${i}`});
    }
    return store.execute(main, 'export', {}) as { records: Row[] };
  });
  const N = bundle.records.length;
  // TARGET_NOT_EMPTY looks at the whole file (D1, open), so the target base holds no other namespace.
  const database = startTarget(join(dir, 'target.db'), source);

  const pending = crashAtCommit(database, main, 'restore', bundle);
  assert.equal(pending.records.length, N, 'the kill must land after every restored row');

  assertSoundAfterCrash(database, {records: [], receipts: []});
  assert.deepEqual(raw(database, db => ({...db.prepare(
    'SELECT (SELECT count(*) FROM records) AS records, (SELECT count(*) FROM receipts) AS receipts').get()})),
  {records: 0, receipts: 0});

  writeFileSync(join(dir, 'main.json'), JSON.stringify(main));
  const run = spawnSync(process.execPath, [
    '--disable-warning=ExperimentalWarning', '--experimental-strip-types', CLI,
    'restore', join(dir, 'main.json'), database,
  ], {encoding: 'utf8', input: JSON.stringify(bundle), timeout: CHILD_TIMEOUT_MS, killSignal: 'SIGKILL'});
  assert.ifError(run.error);
  assert.deepEqual({status: run.status, stderr: run.stderr, stdout: run.stdout},
    {status: 0, stderr: '', stdout: JSON.stringify({restored: N}) + '\n'});
  withStore(database, store => assert.deepEqual(store.execute(main, 'export', {}), bundle));
});
