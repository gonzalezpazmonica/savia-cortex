import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test, type TestContext } from 'node:test';
import { CortexError, Store } from '../src/store.ts';
import { carryLedger } from './support/restore_gate.ts';
import * as fts from '../src/fts.ts';

// Idempotency receipts of src/store.ts (table `receipts`), in a single process.
// Every scenario runs against Store(':memory:') and against a temporary file
// that is closed and reopened between steps, so receipts must be durable.

type Scope = { principal: string; namespace: string };
type Backend = {
  name: string;
  setup(t: TestContext): {
    store(): Store; reopen(): void; receipts(): number; seed(source: ReturnType<typeof bundle>): void;
  };
};

const backends: Backend[] = [
  {
    name: 'memory',
    setup(t) {
      const store = new Store(':memory:');
      t.after(() => store.close());
      return {
        store: () => store,
        // A memory base has no ledger to restore with (SC-007 A5 rule 10): the record is written as
        // restore writes it.
        seed: source => {
          const inner = store as unknown as {db: DatabaseSync; insert(namespace: string, row: object): number | bigint};
          for (const row of source.records) {
            const table = fts.ensureIndex(inner.db, 'one');
            fts.indexRecord(inner.db, table, inner.insert('one', row), String(row.text));
          }
        },
        reopen: () => {},
        receipts: () => -1,
      };
    },
  },
  {
    name: 'reopened file',
    setup(t) {
      const dir = mkdtempSync(join(tmpdir(), 'cortex-receipts-'));
      const path = carryLedger(join(dir, 'store.sqlite'));
      let store = new Store(path);
      t.after(() => {
        store.close();
        rmSync(dir, {recursive: true, force: true});
      });
      return {
        store: () => store,
        seed: source => assert.deepEqual(store.execute(alice, 'restore', source), {restored: source.records.length}),
        reopen: () => {
          store.close();
          store = new Store(path);
        },
        receipts: () => {
          const db = new DatabaseSync(path, {readOnly: true});
          try {
            return Number(db.prepare('SELECT count(*) AS n FROM receipts').get()!.n);
          } finally {
            db.close();
          }
        },
      };
    },
  },
];

const alice: Scope = {principal: 'alice', namespace: 'one'};
const bob: Scope = {principal: 'bob', namespace: 'one'};
const aliceTwo: Scope = {principal: 'alice', namespace: 'two'};

function observation(key: string, text = 'synthetic receipt fixture') {
  return {source_ref: 'fixture:receipts', observed_at: '2026-11-29T10:00:00Z', text, idempotency_key: key};
}

function fails(run: () => unknown, code: string) {
  assert.throws(run, (error: unknown) => error instanceof CortexError && error.code === code);
}

function hits(store: Store, scope: Scope, query = 'receipt fixture') {
  const result = store.execute(scope, 'search', {query, limit: 50}) as { hits: { record_id: string }[] };
  return result.hits.map(hit => hit.record_id).sort();
}

function sha(value: unknown) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

// A restore bundle lets the test choose a record id, which observe never does.
function bundle(namespace: string, id: string) {
  const records = [{
    id, version: 1, source_ref: 'fixture:restored', observed_at: '2026-11-29T09:00:00.000Z',
    recorded_at: '2026-11-29T09:00:00.000Z', text: 'restored receipt fixture', withdrawn_at: null,
  }];
  const manifest = {schema_version: 1, namespace, records, record_hashes: records.map(sha)};
  return {...manifest, sha256: sha(manifest)};
}

for (const backend of backends) {
  test(`${backend.name}: the operation is part of the idempotency key`, t => {
    const s = backend.setup(t);
    const observed = s.store().execute(alice, 'observe', observation('shared-key')) as { record_id: string };
    s.reopen();
    const revoked = s.store().execute(alice, 'revoke', {
      record_id: observed.record_id, expected_version: 1, reason: 'fixture', idempotency_key: 'shared-key',
    }) as { record_id: string; version: number };
    assert.equal(revoked.record_id, observed.record_id);
    assert.equal(revoked.version, 2);
    s.reopen();
    assert.deepEqual(s.store().execute(alice, 'observe', observation('shared-key')), observed);
  });

  // Current behaviour: the receipt identity is (principal, namespace, operation,
  // key), so the same key under another namespace or another principal is a new
  // request with its own effect, not a replay.
  test(`${backend.name}: same key in two namespaces gives two distinct effects`, t => {
    const s = backend.setup(t);
    const one = s.store().execute(alice, 'observe', observation('k')) as { record_id: string; receipt: string };
    s.reopen();
    const two = s.store().execute(aliceTwo, 'observe', observation('k')) as { record_id: string; receipt: string };
    assert.notEqual(two.record_id, one.record_id);
    assert.notEqual(two.receipt, one.receipt);
    assert.deepEqual(hits(s.store(), alice), [one.record_id]);
    assert.deepEqual(hits(s.store(), aliceTwo), [two.record_id]);
  });

  test(`${backend.name}: same key with two principals of one namespace gives two effects`, t => {
    const s = backend.setup(t);
    const first = s.store().execute(alice, 'observe', observation('k')) as { record_id: string; receipt: string };
    s.reopen();
    const second = s.store().execute(bob, 'observe', observation('k')) as { record_id: string; receipt: string };
    assert.notEqual(second.record_id, first.record_id);
    assert.notEqual(second.receipt, first.receipt);
    assert.deepEqual(hits(s.store(), alice), [first.record_id, second.record_id].sort());
    assert.deepEqual(s.store().execute(alice, 'observe', observation('k')), first);
    assert.deepEqual(s.store().execute(bob, 'observe', observation('k')), second);
  });

  test(`${backend.name}: revoke replay, conflict, stale and already revoked`, t => {
    const s = backend.setup(t);
    const observed = s.store().execute(alice, 'observe', observation('obs')) as { record_id: string };
    const revoke = {record_id: observed.record_id, expected_version: 1, reason: 'withdrawn', idempotency_key: 'rev'};
    const receipt = s.store().execute(alice, 'revoke', revoke) as { version: number; receipt: string };
    assert.equal(receipt.version, 2);
    s.reopen();
    assert.deepEqual(s.store().execute(alice, 'revoke', revoke), receipt);
    fails(() => s.store().execute(alice, 'revoke', {...revoke, reason: 'other reason'}), 'CONFLICT');
    fails(() => s.store().execute(alice, 'revoke', {...revoke, idempotency_key: 'rev-2'}), 'STALE_VERSION');
    fails(() => s.store().execute(alice, 'revoke',
      {...revoke, expected_version: 2, idempotency_key: 'rev-3'}), 'ALREADY_REVOKED');
    s.reopen();
    assert.deepEqual(s.store().execute(alice, 'revoke', revoke), receipt);
  });

  test(`${backend.name}: a failed NOT_FOUND apply leaves no receipt`, t => {
    const s = backend.setup(t);
    const revoke = {record_id: 'fixture-id', expected_version: 1, reason: 'withdrawn', idempotency_key: 'retry'};
    fails(() => s.store().execute(alice, 'revoke', revoke), 'NOT_FOUND');
    if (s.receipts() !== -1) assert.equal(s.receipts(), 0);
    s.reopen();
    // restore only accepts a store with no records and no receipts.
    s.seed(bundle('one', 'fixture-id'));
    const receipt = s.store().execute(alice, 'revoke', revoke) as { record_id: string; version: number };
    assert.equal(receipt.record_id, 'fixture-id');
    assert.equal(receipt.version, 2);
    s.reopen();
    assert.deepEqual(s.store().execute(alice, 'revoke', revoke), receipt);
  });

  test(`${backend.name}: a failed STALE_VERSION apply leaves no receipt`, t => {
    const s = backend.setup(t);
    const observed = s.store().execute(alice, 'observe', observation('obs')) as { record_id: string };
    const stale = {record_id: observed.record_id, expected_version: 2, reason: 'withdrawn', idempotency_key: 'retry'};
    fails(() => s.store().execute(alice, 'revoke', stale), 'STALE_VERSION');
    if (s.receipts() !== -1) assert.equal(s.receipts(), 1);
    s.reopen();
    // Move the record to version 2; the retry is applied again, not replayed.
    s.store().execute(alice, 'revoke', {...stale, expected_version: 1, idempotency_key: 'fix'});
    fails(() => s.store().execute(alice, 'revoke', stale), 'ALREADY_REVOKED');
    // The same key with another payload is applied (STALE), not a CONFLICT.
    fails(() => s.store().execute(alice, 'revoke', {...stale, expected_version: 1}), 'STALE_VERSION');
    if (s.receipts() !== -1) assert.equal(s.receipts(), 2);
  });

  test(`${backend.name}: observe receipts survive close and reopen`, t => {
    const s = backend.setup(t);
    const first = s.store().execute(alice, 'observe', observation('durable'));
    s.reopen();
    assert.deepEqual(s.store().execute(alice, 'observe', observation('durable')), first);
    fails(() => s.store().execute(alice, 'observe', observation('durable', 'changed text')), 'CONFLICT');
    s.reopen();
    assert.deepEqual(s.store().execute(alice, 'observe', observation('durable')), first);
    assert.equal(hits(s.store(), alice).length, 1);
  });
}
