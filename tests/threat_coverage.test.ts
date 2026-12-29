import { HANG_MS } from './support/hang.ts';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { CortexError, Store } from '../src/store.ts';

// Threat-model controls of docs/contracts/threat-model-v0.md that the merged
// code implements and no other test pins. The matrix that selects them is
// docs/research/threat-coverage-v0.md. Synthetic fixtures only.

const TEXT = 'SYNTHETIC-SOURCE-TEXT-4b1d';
const REASON = 'SYNTHETIC-REVOKE-REASON-9e2a';
const alice = {principal: 'alice', namespace: 'one'};
const bob = {principal: 'bob', namespace: 'one'};

function workspace(t: {after: (fn: () => void) => void}) {
  const dir = mkdtempSync(join(tmpdir(), 'cortex-threat-'));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  const scope = join(dir, 'scope.json');
  writeFileSync(scope, JSON.stringify(alice));
  return {dir, scope, database: join(dir, 'store.sqlite')};
}

function cli(scope: string, database: string, command: string, input: unknown, timeout = HANG_MS) {
  const started = Date.now();
  const run = spawnSync(process.execPath, [
    '--disable-warning=ExperimentalWarning', '--experimental-strip-types', 'src/cli.ts',
    command, scope, database,
  ], {encoding: 'utf8', input: JSON.stringify(input), timeout, killSignal: 'SIGKILL'});
  return {...run, elapsed: Date.now() - started};
}

function observation(key: string, extra: Record<string, unknown> = {}) {
  return {source_ref: 'fixture:threat', observed_at: '2026-11-29T10:00:00Z', text: TEXT,
    idempotency_key: key, ...extra};
}

// Threat: logs or receipts expose source text. Control: minimized logs.
test('write receipts, on stdout and in the receipts table, carry no source text or reason', t => {
  const {scope, database} = workspace(t);
  const observed = cli(scope, database, 'observe', observation('receipt-1'));
  assert.equal(observed.status, 0, observed.stderr);
  const receipt = JSON.parse(observed.stdout);
  assert.deepEqual(Object.keys(receipt).sort(), ['receipt', 'record_id', 'version']);
  assert.ok(!observed.stdout.includes(TEXT));

  const revoked = cli(scope, database, 'revoke', {record_id: receipt.record_id, expected_version: 1,
    reason: REASON, idempotency_key: 'revoke-1'});
  assert.equal(revoked.status, 0, revoked.stderr);
  assert.equal(JSON.parse(revoked.stdout).version, 2);
  for (const secret of [TEXT, REASON]) assert.ok(!revoked.stdout.includes(secret), secret);

  const raw = new DatabaseSync(database, {readOnly: true});
  try {
    const responses = raw.prepare('SELECT response FROM receipts').all().map(row => String(row.response));
    assert.equal(responses.length, 2);
    for (const response of responses) {
      for (const secret of [TEXT, REASON]) assert.ok(!response.includes(secret), secret);
    }
  } finally {
    raw.close();
  }
});

// Threat: revoked content reappears through derived artifacts or stale data.
// Control: export re-validates every stored row before it leaves the store.
test('export fails closed on a withdrawn row whose text survived in storage', t => {
  const store = new Store(':memory:');
  t.after(() => store.close());
  const {record_id} = store.execute(alice, 'observe', observation('stale-1')) as {record_id: string};
  store.execute(alice, 'revoke', {record_id, expected_version: 1, reason: REASON,
    idempotency_key: 'stale-revoke'});
  // Test-only direct write: a state the public API cannot produce, and that the database refuses (SC-006 A4).
  const {db} = store as unknown as {db: DatabaseSync};
  const survive = () => db.prepare('UPDATE records SET text=? WHERE id=?').run(TEXT, record_id);
  assert.throws(survive, /impossible state/);
  db.exec('DROP TRIGGER guard_records_update');
  survive();

  let exported: unknown;
  assert.throws(() => { exported = store.execute(alice, 'export', {}); }, error =>
    error instanceof CortexError && !error.message.includes(TEXT));
  assert.equal(exported, undefined);
  assert.deepEqual(store.execute(alice, 'search', {query: TEXT, limit: 50}), {hits: [], truncated: false});
});

// Threat: a client forges identity or provenance. Control: identity comes from
// the configured scope and record metadata is assigned by the store. Whether
// such extra fields are rejected or ignored is not fixed by any spec, so both
// outcomes are accepted; the forged value must never take effect.
test('principal and record metadata in the input never act as identity or provenance', t => {
  const store = new Store(':memory:');
  t.after(() => store.close());
  const original = store.execute(alice, 'observe', observation('shared')) as {record_id: string};

  let forged: unknown;
  try {
    forged = store.execute(bob, 'observe', observation('shared', {principal: alice.principal}));
  } catch (error) {
    assert.ok(error instanceof CortexError, String(error));
  }
  if (forged !== undefined) assert.notDeepEqual(forged, original);

  const metadata = {id: 'forged-id', record_id: 'forged-id', version: 2,
    recorded_at: '2000-01-01T00:00:00.000Z', withdrawn_at: '2000-01-01T00:00:00.000Z'};
  let receipt: {record_id: string} | undefined;
  try {
    receipt = store.execute(alice, 'observe', observation('metadata', metadata)) as {record_id: string};
  } catch (error) {
    assert.ok(error instanceof CortexError, String(error));
  }
  const records = (store.execute(alice, 'export', {}) as {records: Record<string, unknown>[]}).records;
  for (const record of records) {
    assert.notEqual(record.id, metadata.id);
    assert.equal(record.version, 1);
    assert.equal(record.withdrawn_at, null);
    assert.notEqual(record.recorded_at, metadata.recorded_at);
  }
  if (receipt) assert.ok(records.some(record => record.id === receipt.record_id));
});

// Threat: resource exhaustion. Control: bounded time and minimized logs. A
// write blocked by another writer ends in bounded time with a typed error that
// names neither the source text nor the database path, and leaves no partial write.
test('a CLI write blocked by a held lock fails in bounded time with a redacted typed error', t => {
  const {dir, scope, database} = workspace(t);
  new Store(database).close();
  const holder = new DatabaseSync(database);
  t.after(() => { if (holder.isOpen) holder.close(); });
  holder.exec('BEGIN IMMEDIATE');
  const blocked = cli(scope, database, 'observe', observation('locked-1'));
  holder.exec('ROLLBACK');
  holder.close();

  assert.equal(blocked.signal, null, `CLI still waiting after ${blocked.elapsed} ms`);
  assert.equal(blocked.status, 1, blocked.stderr);
  assert.equal(blocked.stdout, '');
  assert.match(blocked.stderr, /^\{"error":"UNAVAILABLE","detail":"DATABASE_BUSY: [^"\\]+"\}\n$/);
  for (const secret of [TEXT, dir]) assert.ok(!blocked.stderr.includes(secret), secret);

  const exported = cli(scope, database, 'export', {});
  assert.equal(exported.status, 0, exported.stderr);
  assert.deepEqual(JSON.parse(exported.stdout).records, []);
  assert.equal(cli(scope, database, 'observe', observation('locked-1')).status, 0);
});
