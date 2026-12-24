import {test} from 'node:test';
import assert from 'node:assert/strict';
import {copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {spawnSync} from 'node:child_process';
import {DatabaseSync} from 'node:sqlite';
import {Store} from '../src/store.ts';

const node = process.execPath;
const cli = join(process.cwd(), 'src/cli.ts');

test('SC-010: batches are atomic, replayable, scoped, bounded, and do not leak input', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'cortex-tdd-batch-'));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  const scopePath = join(dir, 'scope.json');
  writeFileSync(scopePath, JSON.stringify({principal: 'fixture', namespace: 'tdd-batch'}));
  const db = join(dir, 'cortex.db');
  const call = (operation: string, input: unknown, database = db) => spawnSync(node,
    ['--disable-warning=ExperimentalWarning', '--experimental-strip-types', cli, operation, scopePath, database],
    {input: JSON.stringify(input), encoding: 'utf8'});
  const batch = (observe: unknown[] = [], retire: unknown[] = []) => ({schema_version: 1, observe, retire});
  const obs = (key: string, text = `invented ${key}`) => ({source_ref: 'synthetic://source', observed_at: '2026-01-01T00:00:00Z', text, idempotency_key: key});
  const search = (query: string) => call('search', {query, limit: 50});
  const result = (p: ReturnType<typeof call>) => p.stdout.trim() ? JSON.parse(p.stdout) : null;
  const error = (p: ReturnType<typeof call>) => JSON.parse(p.stderr.trim());

  await t.test('applies a complete observation batch and replay creates no duplicates', () => {
    const first = call('batch', batch([obs('replay-key', 'batch-replay-unique') ]));
    assert.equal(first.status, 0, first.stderr);
    const replay = call('batch', batch([obs('replay-key', 'batch-replay-unique')]));
    assert.equal(replay.status, 0, replay.stderr);
    assert.equal(result(replay).observe[0].replayed, true);
    assert.equal(JSON.parse(search('batch-replay-unique').stdout).hits.length, 1);
  });

  await t.test('rejects reused idempotency key with changed content', () => {
    const p = call('batch', batch([obs('replay-key', 'different-secret-payload')]));
    assert.notEqual(p.status, 0);
    assert.equal(error(p).error, 'CONFLICT');
    assert.doesNotMatch(p.stderr, /different-secret-payload|replay-key/);
    assert.equal(JSON.parse(search('different-secret-payload').stdout).hits.length, 0);
  });

  await t.test('invalid later item leaves earlier valid item unapplied', () => {
    const payload = 'atomic-secret-text';
    const invalid = {...obs('bad-item', payload), unexpected: 'secret-key'};
    const p = call('batch', batch([obs('good-before-invalid', payload), invalid]));
    assert.notEqual(p.status, 0);
    assert.equal(error(p).error, 'INVALID_INPUT');
    assert.deepEqual(error(p).item, {list: 'observe', index: 1});
    assert.doesNotMatch(p.stderr, /atomic-secret-text|secret-key|bad-item/);
    assert.equal(JSON.parse(search(payload).stdout).hits.length, 0);
  });

  await t.test('replayed prefix plus new suffix after interruption yields one copy each', () => {
    const prefix = call('batch', batch([obs('cut-prefix', 'cut-prefix-text')]));
    assert.equal(prefix.status, 0, prefix.stderr);
    const resumed = call('batch', batch([obs('cut-prefix', 'cut-prefix-text'), obs('cut-suffix', 'cut-suffix-text')]));
    assert.equal(resumed.status, 0, resumed.stderr);
    assert.equal(JSON.parse(search('cut-prefix-text').stdout).hits.length, 1);
    assert.equal(JSON.parse(search('cut-suffix-text').stdout).hits.length, 1);
  });

  await t.test('item count accepts 500 and rejects 501', () => {
    const exact = call('batch', batch(Array.from({length: 500}, (_, i) => obs(`limit-${i}`))));
    assert.equal(exact.status, 0, exact.stderr);
    const over = call('batch', batch(Array.from({length: 501}, (_, i) => obs(`over-${i}`))));
    assert.notEqual(over.status, 0);
    assert.equal(error(over).error, 'LIMIT_EXCEEDED');
  });

  await t.test('retirement suppresses results after restart and restore', () => {
    const initial = call('observe', obs('retire-seed', 'retired-unique-text'));
    assert.equal(initial.status, 0, initial.stderr);
    const record = JSON.parse(initial.stdout).record_id;
    const retired = call('batch', batch([], [{record_id: record, expected_version: 1, reason: 'synthetic', idempotency_key: 'retire-key'}]));
    assert.equal(retired.status, 0, retired.stderr);
    assert.equal(JSON.parse(search('retired-unique-text').stdout).hits.length, 0);
    const exported = call('export', {});
    assert.equal(exported.status, 0, exported.stderr);
    const restoredDb = join(dir, 'restored.db');
    copyFileSync(`${db}.withdrawn`, `${restoredDb}.withdrawn`);
    const restored = spawnSync(node, ['--disable-warning=ExperimentalWarning', '--experimental-strip-types', cli, 'restore', scopePath, restoredDb], {input: exported.stdout, encoding: 'utf8',
      env: {...process.env, CORTEX_WITHDRAWAL_WATERMARK: JSON.parse(retired.stdout).watermark}});
    assert.equal(restored.status, 0, restored.stderr);
    const reopened = call('search', {query: 'retired-unique-text', limit: 50}, restoredDb);
    assert.equal(reopened.status, 0, reopened.stderr);
    assert.equal(JSON.parse(reopened.stdout).hits.length, 0);
  });

  await t.test('other namespace data is invisible and cannot be retired', () => {
    const otherScope = join(dir, 'other-scope.json');
    writeFileSync(otherScope, JSON.stringify({principal: 'fixture', namespace: 'other-space'}));
    const otherCall = (op: string, input: unknown) => spawnSync(node, ['--disable-warning=ExperimentalWarning', '--experimental-strip-types', cli, op, otherScope, db], {input: JSON.stringify(input), encoding: 'utf8'});
    const created = otherCall('observe', obs('other-key', 'other-space-only-text'));
    assert.equal(created.status, 0, created.stderr);
    assert.equal(JSON.parse(search('other-space-only-text').stdout).hits.length, 0);
    const id = JSON.parse(created.stdout).record_id;
    const denied = call('batch', batch([], [{record_id: id, expected_version: 1, reason: 'x', idempotency_key: 'wrong-scope'}]));
    assert.notEqual(denied.status, 0);
    assert.equal(JSON.parse(otherCall('search', {query: 'other-space-only-text', limit: 50}).stdout).hits.length, 1);
  });
});

// Limits and a real crash: the batch CLI on its own temporary store, invented data only.
const PRINCIPAL = 'fixture';
const NAMESPACE = 'tdd-limits';

function ground(t: {after: (fn: () => void) => void}) {
  const dir = mkdtempSync(join(tmpdir(), 'cortex-tdd-limits-'));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  const scopePath = join(dir, 'scope.json');
  writeFileSync(scopePath, JSON.stringify({principal: PRINCIPAL, namespace: NAMESPACE}));
  const db = join(dir, 'cortex.db');
  const run = (operation: string, input: unknown, env: Record<string, string> = {}, preload: string[] = []) =>
    spawnSync(node, ['--disable-warning=ExperimentalWarning', '--experimental-strip-types', ...preload, cli, operation, scopePath, db],
      {input: typeof input === 'string' ? input : JSON.stringify(input), encoding: 'utf8', env: {...process.env, ...env}, maxBuffer: 1 << 26});
  const ok = (operation: string, input: unknown) => {
    const p = run(operation, input);
    assert.equal(p.status, 0, p.stderr);
    return JSON.parse(p.stdout);
  };
  const state = () => {
    const connection = new DatabaseSync(db);
    try {
      return {
        records: connection.prepare('SELECT id, version, text FROM records ORDER BY id').all().map(row => ({...row})),
        receipts: Number(connection.prepare('SELECT count(*) AS n FROM receipts').get()!.n),
      };
    } finally {
      connection.close();
    }
  };
  const ledger = () => existsSync(`${db}.withdrawn`) ? readFileSync(`${db}.withdrawn`, 'utf8') : '';
  return {dir, db, run, ok, state, ledger};
}

const item = (key: string, text = `invented ${key}`) =>
  ({source_ref: 'synthetic://source', observed_at: '2026-01-01T00:00:00Z', text, idempotency_key: key});
const retiring = (record_id: string) =>
  ({record_id, expected_version: 1, reason: 'synthetic', idempotency_key: `retire-${record_id}`});

test('SC-010: stdin is accepted at 8 MiB exactly and refused one byte over', t => {
  const g = ground(t);
  const limit = 8 * 1024 * 1024;
  g.ok('batch', {schema_version: 1, observe: [item('seed')]});
  const before = g.state();
  const body = JSON.stringify({schema_version: 1,
    observe: Array.from({length: 130}, (_, i) => item(`bytes-${i}`, `n${i} `.padEnd(64_000, 'x')))});
  const sized = (bytes: number) => body + ' '.repeat(bytes - Buffer.byteLength(body, 'utf8'));
  const over = g.run('batch', sized(limit + 1));
  assert.equal(over.status, 1, over.stderr);
  assert.deepEqual(JSON.parse(over.stderr), {error: 'LIMIT_EXCEEDED'});
  assert.deepEqual(g.state(), before);
  const exact = g.run('batch', sized(limit));
  assert.equal(exact.status, 0, exact.stderr);
  assert.equal(g.state().records.length, 131);
});

test('SC-010: a text is accepted at 65536 bytes and refused one byte over, counted in bytes', t => {
  const g = ground(t);
  g.ok('batch', {schema_version: 1, observe: [item('seed')]});
  const before = g.state();
  const exact = 'é'.repeat(32768);
  assert.equal(Buffer.byteLength(exact, 'utf8'), 65536);
  const over = g.run('batch', {schema_version: 1, observe: [item('first'), item('big', `${exact}a`)]});
  assert.equal(over.status, 1, over.stderr);
  assert.deepEqual(JSON.parse(over.stderr), {error: 'INVALID_INPUT', item: {list: 'observe', index: 1}});
  assert.deepEqual(g.state(), before);
  g.ok('batch', {schema_version: 1, observe: [item('big', exact)]});
  assert.ok(g.state().records.some(row => row.text === exact));
});

test('SC-010: one batch withdraws 1000 records, derived ones included, and refuses 1001', t => {
  const g = ground(t);
  const ids: string[] = [];
  for (let from = 0; from < 1001; from += 500) {
    const size = Math.min(500, 1001 - from);
    ids.push(...g.ok('batch', {schema_version: 1, observe: Array.from({length: size}, (_, i) => item(`r${from + i}`))})
      .observe.map((done: {record_id: string}) => done.record_id));
  }
  const [root, ...derived] = ids as [string, ...string[]];
  assert.equal(derived.length, 1000);
  const store = new Store(g.db);
  try {
    for (let from = 0; from < derived.length; from += 63) {
      store.execute({principal: PRINCIPAL, namespace: NAMESPACE}, 'claim_add', {statement: 'an invented conclusion',
        idempotency_key: `claim-${from}`,
        support: [{record_id: root}, ...derived.slice(from, from + 63).map(id => ({record_id: id, derived_from: root}))]});
    }
  } finally {
    store.close();
  }
  const active = () => g.state().records.filter(row => row.version === 1).length;

  const before = g.state();
  const over = g.run('batch', {schema_version: 1, retire: [retiring(root)]});
  assert.equal(over.status, 1, over.stderr);
  assert.deepEqual(JSON.parse(over.stderr), {error: 'LIMIT_EXCEEDED', limit: 'withdrawn_records'});
  assert.deepEqual(g.state(), before);
  assert.equal(g.ledger(), '');

  // One derived record leaves on its own: the same retirement now erases exactly 1000.
  g.ok('revoke', retiring(derived[0]!));
  assert.equal(active(), 1000);
  g.ok('batch', {schema_version: 1, retire: [retiring(root)]});
  assert.equal(active(), 0);
  assert.ok(g.state().records.every(row => row.text === null));
});

// Preloaded in the CLI process: SIGKILL right after the N-th run of the statement that contains TDD_KILL_SQL,
// that is, inside the transaction with part of the batch applied. It leaves a marker to prove it got there.
const KILLER = `
import {writeFileSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
const prepare = DatabaseSync.prototype.prepare;
let runs = 0;
DatabaseSync.prototype.prepare = function (sql) {
  const statement = prepare.call(this, sql);
  if (sql.includes(process.env.TDD_KILL_SQL)) {
    const run = statement.run.bind(statement);
    statement.run = (...args) => {
      const out = run(...args);
      if (++runs === Number(process.env.TDD_KILL_AFTER)) {
        writeFileSync(process.env.TDD_KILL_MARKER, String(runs));
        process.kill(process.pid, 'SIGKILL');
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5000);
      }
      return out;
    };
  }
  return statement;
};
`;

for (const [where, sql, after] of [
  ['with two of four observations inserted', 'INSERT INTO records(', 2],
  ['with one of two records retired', 'UPDATE records SET version=2', 1],
] as const) {
  test(`SC-010: a process killed ${where} leaves nothing, and the resubmission applies it once`, t => {
    const g = ground(t);
    const seeded = g.ok('batch', {schema_version: 1, observe: [item('old-1'), item('old-2')]})
      .observe.map((done: {record_id: string}) => done.record_id);
    const batch = {schema_version: 1, observe: [1, 2, 3, 4].map(n => item(`new-${n}`)), retire: seeded.map(retiring)};
    const hook = join(g.dir, 'killer.mjs');
    writeFileSync(hook, KILLER);
    const marker = join(g.dir, 'marker');
    const before = g.state();

    const killed = g.run('batch', batch, {TDD_KILL_SQL: sql, TDD_KILL_AFTER: String(after), TDD_KILL_MARKER: marker},
      ['--import', pathToFileURL(hook).href]);
    assert.equal(killed.signal, 'SIGKILL', killed.stderr);
    assert.equal(killed.stdout, '');
    assert.equal(readFileSync(marker, 'utf8'), String(after));
    assert.deepEqual(g.state(), before);
    assert.equal(g.ledger(), '');

    const reply = g.ok('batch', batch);
    assert.ok([...reply.observe, ...reply.retire].every((done: {replayed: boolean}) => !done.replayed));
    const done = g.state();
    assert.equal(done.records.length, 6);
    assert.equal(done.records.filter(row => row.version === 1).length, 4);
    assert.equal(done.receipts, before.receipts + 6);
  });
}
