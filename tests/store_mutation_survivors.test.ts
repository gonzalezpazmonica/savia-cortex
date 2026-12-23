import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test, type TestContext } from 'node:test';
import { CortexError, MAX_BUNDLE_BYTES, Store } from '../src/store.ts';
import { carryLedger, ledgeredTarget } from './support/restore_gate.ts';

// Each test kills a mutant of src/store.ts that survived the union of the main
// suite and the test-only PRs #14-#21. Mutant ids refer to
// docs/research/store-mutation-audit.md.

type Bundle = {
  schema_version: number; namespace?: string; sha256: string; record_hashes: string[];
  records: {id: string; text: string | null; observed_at: string; recorded_at: string}[];
};

const scope = {principal: 'fixture', namespace: 'one'};

function sha(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

function reseal(bundle: Bundle): Bundle {
  const record_hashes = bundle.records.map(sha);
  const {schema_version, namespace, records, record_hashes: _old, sha256: _seal, ...rest} = bundle;
  return {...bundle, record_hashes, sha256: sha({schema_version, namespace, records, record_hashes, ...rest})};
}

function observe(store: Store, text: string, key: string, observed_at = '2026-11-28T12:00:00Z') {
  return store.execute(scope, 'observe', {source_ref: 'fixture:s', observed_at, text, idempotency_key: key}) as
    {record_id: string};
}

// A store with its ledger, so that it can be the target of a restore (SC-007 A5 rule 10).
function memory(t: TestContext) {
  const store = new Store(ledgeredTarget());
  t.after(() => store.close());
  return store;
}

function fileStore(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'cortex-survivors-'));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  return join(dir, 'store.sqlite');
}

function exec(path: string, sql: string) {
  const db = new DatabaseSync(path);
  try { db.exec(sql); } finally { db.close(); }
}

function rejects(run: () => unknown, code: string) {
  assert.throws(run, error => error instanceof CortexError && error.code === code);
}

// M16: restore validates text with the same 64 KiB bound as observe (SC-006).
test('restore bounds record text at 65536 bytes like observe', t => {
  const source = memory(t);
  observe(source, 'x'.repeat(65536), 'a');
  const bundle = source.execute(scope, 'export', {}) as Bundle;
  const oversized = structuredClone(bundle);
  oversized.records[0].text = 'x'.repeat(65537);
  const target = memory(t);
  rejects(() => target.execute(scope, 'restore', reseal(oversized)), 'INVALID_BUNDLE');
  assert.deepEqual((target.execute(scope, 'export', {}) as Bundle).records, []);
  assert.deepEqual(target.execute(scope, 'restore', bundle), {restored: 1});
});

// M18: a failure after the record insert rolls the observe back, so no record
// exists without its idempotency receipt.
test('observe is atomic: a failed receipt write leaves no record', t => {
  const path = fileStore(t);
  new Store(path).close();
  exec(path, "CREATE TRIGGER fail_receipt BEFORE INSERT ON receipts BEGIN SELECT RAISE(ABORT, 'injected'); END");
  let store = new Store(path);
  assert.throws(() => observe(store, 'release readiness', 'a'), /injected/);
  store.close();
  exec(path, 'DROP TRIGGER fail_receipt');
  store = new Store(path);
  t.after(() => store.close());
  assert.deepEqual((store.execute(scope, 'export', {}) as Bundle).records, []);
  const first = observe(store, 'release readiness', 'a');
  assert.deepEqual(observe(store, 'release readiness', 'a'), first);
});

// M18, M65: a failure while inserting restored records leaves the target empty
// and still restorable (SC-006: a damaged bundle leaves the target empty).
test('restore is atomic: a failed second insert leaves the target empty', t => {
  const source = memory(t);
  observe(source, 'first note', 'a');
  observe(source, 'second note', 'b');
  const bundle = source.execute(scope, 'export', {}) as Bundle;
  const path = carryLedger(fileStore(t));
  new Store(path).close();
  exec(path, `CREATE TRIGGER fail_second BEFORE INSERT ON records
    WHEN (SELECT count(*) FROM records) >= 1 BEGIN SELECT RAISE(ABORT, 'injected'); END`);
  let store = new Store(path);
  assert.throws(() => store.execute(scope, 'restore', bundle), /injected/);
  store.close();
  exec(path, 'DROP TRIGGER fail_second');
  store = new Store(path);
  t.after(() => store.close());
  assert.deepEqual((store.execute(scope, 'export', {}) as Bundle).records, []);
  assert.deepEqual(store.execute(scope, 'restore', bundle), {restored: 2});
});

// M29: recorded_at is the store's clock at ingestion, not the caller's observed_at.
test('observe stamps recorded_at with the ingestion time, independent of observed_at', t => {
  const store = memory(t);
  const before = new Date().toISOString();
  observe(store, 'old observation', 'a', '2001-02-03T04:05:06Z');
  const after = new Date().toISOString();
  const [record] = (store.execute(scope, 'export', {}) as Bundle).records;
  assert.equal(record.observed_at, '2001-02-03T04:05:06.000Z');
  assert.ok(record.recorded_at >= before && record.recorded_at <= after, record.recorded_at);
});

// M51, M52: the serialized export must stay strictly below MAX_BUNDLE_BYTES,
// because the CLI prints it with a trailing newline and restore reads at most
// MAX_BUNDLE_BYTES from stdin (src/cli.ts). Record ids, timestamps and hashes
// have fixed lengths, so the export size is a deterministic function of the
// text lengths.
test('export accepts MAX_BUNDLE_BYTES - 1 serialized bytes and rejects exactly MAX_BUNDLE_BYTES', t => {
  function filled(lastText: number) {
    const store = memory(t);
    for (let i = 0; i < 127; i++) observe(store, 'x'.repeat(65536), 'k' + String(i).padStart(3, '0'));
    observe(store, 'x'.repeat(lastText), 'k127');
    return store;
  }
  const probe = JSON.stringify(filled(1).execute(scope, 'export', {}));
  const size = Buffer.byteLength(probe, 'utf8');
  // The last text grows from 1 byte to `fitting` (MAX - 1 bytes in total) and
  // then to `fitting + 1` (exactly MAX bytes); both stay within the 64 KiB bound.
  const fitting = 1 + MAX_BUNDLE_BYTES - 1 - size;
  assert.ok(fitting > 1 && fitting + 1 <= 65536, String(size));
  const exported = JSON.stringify(filled(fitting).execute(scope, 'export', {}));
  assert.equal(Buffer.byteLength(exported + '\n', 'utf8'), MAX_BUNDLE_BYTES);
  rejects(() => filled(fitting + 1).execute(scope, 'export', {}), 'LIMIT_EXCEEDED');
});

// M55: a bundle without its namespace field is malformed, even when its hash
// matches the caller's namespace.
test('restore rejects a bundle whose namespace field is missing', t => {
  const source = memory(t);
  observe(source, 'release readiness', 'a');
  const bundle = source.execute(scope, 'export', {}) as Bundle;
  const anonymous = structuredClone(bundle);
  delete anonymous.namespace;
  const target = memory(t);
  rejects(() => target.execute(scope, 'restore', anonymous), 'INVALID_BUNDLE');
  assert.deepEqual((target.execute(scope, 'export', {}) as Bundle).records, []);
  assert.deepEqual(target.execute(scope, 'restore', bundle), {restored: 1});
});

// M67: opening read-only (the MCP path) fails at construction when the file
// lacks the Cortex schema, instead of at the first query.
test('read-only open rejects a SQLite file without the records schema', t => {
  const foreign = fileStore(t);
  exec(foreign, 'CREATE TABLE unrelated(x)');
  assert.throws(() => new Store(foreign, true), /no such table: records/);
  const initialized = fileStore(t) + '.cortex';
  new Store(initialized).close();
  const reader = new Store(initialized, true);
  t.after(() => reader.close());
  assert.deepEqual(reader.execute(scope, 'search', {query: 'x', limit: 1}), {hits: [], truncated: false});
});
