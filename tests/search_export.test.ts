import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { CortexError, Store } from '../src/store.ts';
import { ledgeredTarget } from './support/restore_gate.ts';

// Synthetic fixtures only. recorded_at is controlled by seeding the store
// through restore with a bundle whose hashes are computed like the store does.
const scope = {principal: 'fixture', namespace: 'one'};
const other = {principal: 'fixture', namespace: 'two'};
const HIT_KEYS = ['observed_at', 'record_id', 'source_ref', 'version'];

type Row = {
  id: string; version: number; source_ref: string; observed_at: string;
  recorded_at: string; text: string | null; withdrawn_at: string | null;
};

function sha(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

// Key order matches the store's canonical record so the hashes agree.
function row(id: string, recorded_at: string, text: string | null, withdrawn_at: string | null = null): Row {
  return {
    id, version: text === null ? 2 : 1, source_ref: 'fixture:' + id,
    observed_at: '2026-11-01T00:00:00.000Z', recorded_at, text, withdrawn_at,
  };
}

function bundle(namespace: string, records: Row[]) {
  const record_hashes = records.map(sha);
  const body = {schema_version: 1, namespace, records, record_hashes};
  return {...body, sha256: sha(body)};
}

// What export writes for these records when nothing is withdrawn (SC-007 A5: empty manifest; SC-006 A4: the fields that a v1 bundle does not say; SC-008 A5: v4, with nothing replaced).
function exported(namespace: string, records: Row[]) {
  const {sha256, schema_version, ...rest} = bundle(namespace, records.map(record =>
    ({...record, kind: null, project: null, entered_via: 'unknown', principal: null})));
  const body = {schema_version: 4, ...rest, withdrawals: [], withdrawal_hashes: [], departures: [], history: [], history_left_out: 0,
    watermark: process.env.CORTEX_WITHDRAWAL_WATERMARK};
  return {...body, sha256: sha(body)};
}

function seeded(t: {after: (fn: () => void) => void}, records: Row[]) {
  const store = new Store(ledgeredTarget());
  t.after(() => store.close());
  assert.deepEqual(store.execute(scope, 'restore', bundle(scope.namespace, records)),
    {restored: records.length});
  return store;
}

// Test-only access to the private SQLite handle, used to build states the
// public API cannot reach. Never used to assert on storage layout.
function raw(store: Store): DatabaseSync {
  return (store as unknown as {db: DatabaseSync}).db;
}

function ids(store: Store, query: string, limit = 50, where = scope) {
  const result = store.execute(where, 'search', {query, limit}) as {
    hits: {record_id: string}[]; truncated: boolean;
  };
  return result.hits.map(hit => hit.record_id);
}

const T1 = '2026-11-02T00:00:00.000Z';
const T2 = '2026-11-03T00:00:00.000Z';
const T3 = '2026-11-04T00:00:00.000Z';

test('search orders by recorded_at DESC and breaks ties by id ASC', t => {
  // Inserted in an order that is neither id order nor time order.
  const store = seeded(t, [
    row('c', T2, 'match'), row('old', T1, 'match'), row('a', T2, 'match'),
    row('new', T3, 'match'), row('b', T2, 'match'),
  ]);
  assert.deepEqual(ids(store, 'match'), ['new', 'a', 'b', 'c', 'old']);
  // The primary-key scan already yields id order, which would hide a missing
  // tie-breaker. A test-only index on recorded_at makes SQLite read ties in
  // insertion order instead; the contract must not depend on the query plan.
  raw(store).exec('CREATE INDEX probe_recorded ON records(namespace, recorded_at)');
  assert.deepEqual(ids(store, 'match'), ['new', 'a', 'b', 'c', 'old']);
  assert.deepEqual(ids(store, 'match', 2), ['new', 'a']);
});

test('search truncated is exact at N = limit and N = limit + 1', t => {
  const three = seeded(t, [row('a', T1, 'hit'), row('b', T2, 'hit'), row('c', T3, 'hit')]);
  assert.deepEqual(three.execute(scope, 'search', {query: 'hit', limit: 3}).truncated, false);
  assert.deepEqual(ids(three, 'hit', 3), ['c', 'b', 'a']);
  const two = three.execute(scope, 'search', {query: 'hit', limit: 2}) as {
    hits: {record_id: string}[]; truncated: boolean;
  };
  assert.equal(two.truncated, true);
  assert.deepEqual(two.hits.map(hit => hit.record_id), ['c', 'b']);
});

test('search matches substrings with ASCII case folding', t => {
  const store = seeded(t, [row('r', T1, 'Release Readiness'), row('x', T2, 'unrelated')]);
  assert.deepEqual(ids(store, 'adin'), ['r']);
  assert.deepEqual(ids(store, 'RELEASE READ'), ['r']);
  assert.deepEqual(ids(store, 'release readiness'), ['r']);
  assert.deepEqual(ids(store, 'readiness!'), []);
});

test('search treats %, _ and quotes as literal characters', t => {
  const store = seeded(t, [
    row('pct', T1, '100% done'), row('und', T2, 'snake_case'),
    row('sq', T3, "it's"), row('dq', '2026-11-05T00:00:00.000Z', 'say "hi"'),
    row('plain', '2026-11-06T00:00:00.000Z', 'plain words'),
  ]);
  assert.deepEqual(ids(store, '%'), ['pct']);
  assert.deepEqual(ids(store, '_'), ['und']);
  assert.deepEqual(ids(store, 'e_c'), ['und']);
  assert.deepEqual(ids(store, '0%'), ['pct']);
  assert.deepEqual(ids(store, "'"), ['sq']);
  assert.deepEqual(ids(store, '"'), ['dq']);
  assert.deepEqual(ids(store, "' OR 1=1 --"), []);
});

test('search folds only ASCII letters (SQLite lower(), see reference-preview.md)', t => {
  const store = seeded(t, [row('eg', T1, 'Église'), row('ny', T2, 'año')]);
  // É is not folded: lowercase é does not reach É ...
  assert.deepEqual(ids(store, 'église'), []);
  // ... but the ASCII tail of the query still folds.
  assert.deepEqual(ids(store, 'ÉGLISE'), ['eg']);
  assert.deepEqual(ids(store, 'Église'), ['eg']);
  assert.deepEqual(ids(store, 'AÑO'), []);
  assert.deepEqual(ids(store, 'Añ'), ['ny']);
});

test('search excludes withdrawn records', t => {
  const store = seeded(t, [
    row('live', T1, 'shared term'), row('gone', T2, null, T3),
  ]);
  const observed = store.execute(scope, 'observe', {
    source_ref: 'fixture:observed', observed_at: '2026-11-01T00:00:00Z',
    text: 'shared term', idempotency_key: 'k1',
  }) as {record_id: string};
  store.execute(scope, 'revoke', {
    record_id: observed.record_id, expected_version: 1, reason: 'fixture', idempotency_key: 'r1',
  });
  assert.deepEqual(ids(store, 'shared'), ['live']);
  // The public API always redacts on withdrawal, so a NULL text alone would
  // hide the row. Keep the withdrawn_at filter honest against a row whose
  // text survived withdrawal (defence in depth; test-only direct write).
  // The database refuses it itself since SC-006 A4, so its guard is taken away first.
  const survive = () => raw(store).prepare("UPDATE records SET text='shared term' WHERE id=?").run('gone');
  assert.throws(survive, /impossible state/);
  raw(store).exec('DROP TRIGGER guard_records_update');
  survive();
  assert.deepEqual(ids(store, 'shared'), ['live']);
});

test('search never returns another namespace and hits carry no text', t => {
  const store = seeded(t, [row('mine', T1, 'needle in one')]);
  store.execute(other, 'observe', {
    source_ref: 'fixture:two', observed_at: '2026-11-01T00:00:00Z',
    text: 'needle in two', idempotency_key: 'k2',
  });
  const result = store.execute(scope, 'search', {query: 'needle', limit: 50}) as {
    hits: Record<string, unknown>[]; truncated: boolean;
  };
  assert.deepEqual({...result, hits: result.hits.map(hit => ({...hit}))}, {hits: [{
    record_id: 'mine', version: 1, source_ref: 'fixture:mine', observed_at: '2026-11-01T00:00:00.000Z',
  }], truncated: false});
  const two = store.execute(other, 'search', {query: 'needle', limit: 50}) as {
    hits: Record<string, unknown>[];
  };
  assert.equal(two.hits.length, 1);
  assert.notEqual(two.hits[0].record_id, 'mine');
  for (const hit of [...result.hits, ...two.hits]) assert.deepEqual(Object.keys(hit).sort(), HIT_KEYS);
});

test('export orders by id, redacts withdrawn records and is stable', t => {
  const store = seeded(t, [
    row('m', T3, 'middle'), row('z', T1, 'last'), row('a', T2, null, T3),
  ]);
  const observed = store.execute(scope, 'observe', {
    source_ref: 'fixture:observed', observed_at: '2026-11-01T00:00:00Z',
    text: 'secret to withdraw', idempotency_key: 'k1',
  }) as {record_id: string};
  store.execute(scope, 'revoke', {
    record_id: observed.record_id, expected_version: 1, reason: 'fixture', idempotency_key: 'r1',
  });
  const first = store.execute(scope, 'export', {}) as ReturnType<typeof bundle>;
  const order = first.records.map(record => record.id);
  assert.deepEqual(order, [...order].sort());
  assert.deepEqual(order.filter(id => id !== observed.record_id), ['a', 'm', 'z']);
  for (const id of ['a', observed.record_id]) {
    const record = first.records.find(r => r.id === id)!;
    assert.equal(record.text, null);
    assert.equal(record.version, 2);
    assert.notEqual(record.withdrawn_at, null);
  }
  assert.ok(!JSON.stringify(first).includes('secret to withdraw'));
  assert.deepEqual(first.record_hashes, first.records.map(sha));
  const second = store.execute(scope, 'export', {}) as ReturnType<typeof bundle>;
  assert.equal(second.sha256, first.sha256);
  assert.deepEqual(second.record_hashes, first.record_hashes);
  assert.deepEqual(second, first);
});

test('export of an empty namespace yields no records', t => {
  const store = seeded(t, [row('a', T1, 'only in one')]);
  assert.deepEqual(store.execute(other, 'export', {}), exported('two', []));
});

test('export accepts 4096 records and rejects 4097 with LIMIT_EXCEEDED', t => {
  const records = Array.from({length: 4096}, (_, i) => row('r' + String(i).padStart(4, '0'), T1, 't'));
  const store = seeded(t, records);
  const full = store.execute(scope, 'export', {}) as ReturnType<typeof bundle>;
  assert.equal(full.records.length, 4096);
  // Compare digests, not the whole bundle: a failing deep diff of 4096
  // records takes minutes to render.
  assert.equal(full.sha256, exported('one', records).sha256);
  store.execute(scope, 'observe', {
    source_ref: 'fixture:extra', observed_at: '2026-11-01T00:00:00Z', text: 't', idempotency_key: 'k',
  });
  assert.throws(() => store.execute(scope, 'export', {}),
    error => error instanceof CortexError && error.code === 'LIMIT_EXCEEDED');
});
