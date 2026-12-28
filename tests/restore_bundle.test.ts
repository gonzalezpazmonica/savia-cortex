import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { CortexError, Store } from '../src/store.ts';
import { ledgeredTarget, startTarget } from './support/restore_gate.ts';

type Bundle = {
  schema_version: unknown; namespace: unknown; records: any;
  record_hashes?: unknown; sha256: unknown;
};

const one = {principal: 'fixture', namespace: 'one'};
const two = {principal: 'fixture', namespace: 'two'};

function sha(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

// Recompute the manifest the way export does, so that the check under test is
// the one reached instead of an earlier hash mismatch.
function reseal(bundle: Bundle): Bundle {
  const record_hashes = bundle.records.map(sha);
  // Everything the bundle carries besides these is sealed too (manifest and watermark, since v2).
  const {schema_version, namespace, records, record_hashes: _old, sha256: _seal, ...rest} = bundle;
  return {...bundle, record_hashes, sha256: sha({schema_version, namespace, records, record_hashes, ...rest})};
}

// `from` receives the source database, whose ledger a target needs (SC-007 A5).
function source(scope = one, from = ledgeredTarget()): Bundle {
  const store = new Store(from);
  try {
    const observe = (text: string, key: string) => store.execute(scope, 'observe', {
      source_ref: 'fixture:' + key, observed_at: '2026-11-28T12:00:00Z', text, idempotency_key: key,
    }) as {record_id: string};
    const kept = observe('release readiness', 'a');
    const gone = observe('withdrawn note', 'b');
    store.execute(scope, 'observe', {source_ref: 'fixture:c', observed_at: '2026-11-28T12:00:01.5Z',
      text: 'third note', idempotency_key: 'c'});
    store.execute(scope, 'revoke', {record_id: gone.record_id, expected_version: 1,
      reason: 'fixture', idempotency_key: 'r'});
    assert.ok(kept.record_id);
    const bundle = store.execute(scope, 'export', {}) as Bundle;
    assert.equal(bundle.records.length, 3);
    assert.deepEqual(new Set(bundle.records.map((r: {version: number}) => r.version)), new Set([1, 2]));
    return bundle;
  } finally {
    store.close();
  }
}

// The export orders by an identifier made at random: here the withdrawn note always comes first.
function withdrawnFirst(bundle: Bundle): Bundle {
  bundle.records.sort((a: {version: number}, b: {version: number}) => b.version - a.version);
  assert.deepEqual(bundle.records.map((r: {version: number}) => r.version), [2, 1, 1]);
  return bundle;
}

// A bundle of `count` copies of one live record, and nothing withdrawn in it.
function clones(bundle: Bundle, count: number): Bundle {
  const live = bundle.records.find((r: {version: number}) => r.version === 1);
  const records = Array.from({length: count}, (_, i) => ({...live, id: 'r' + String(i).padStart(5, '0')}));
  return reseal({...bundle, records, withdrawals: [], withdrawal_hashes: [], departures: []} as Bundle);
}

function rejects(store: Store, input: unknown, code: string, scope = one) {
  assert.throws(() => store.execute(scope, 'restore', input),
    error => error instanceof CortexError && error.code === code);
}

function empty(store: Store) {
  assert.deepEqual((store.execute(one, 'export', {}) as Bundle).records, []);
}

test('resealing an unmodified bundle reproduces the export manifest', () => {
  const from = ledgeredTarget();
  const bundle = source(one, from);
  assert.deepEqual(reseal(structuredClone(bundle)), bundle);
});

test('malformed manifests are INVALID_BUNDLE and leave the target empty and usable', t => {
  const from = ledgeredTarget();
  const bundle = source(one, from);
  const target = new Store(ledgeredTarget(from));
  t.after(() => target.close());
  const clone = () => structuredClone(bundle);
  const cases: Array<[string, unknown]> = [];

  // A v4 bundle relabelled as an earlier one: its seal covers the fields that version does not have.
  cases.push(['schema_version 1 on a v4 bundle', {...clone(), schema_version: 1}]);
  cases.push(['schema_version 2 on a v4 bundle', {...clone(), schema_version: 2}]);
  cases.push(['schema_version 3 on a v4 bundle', {...clone(), schema_version: 3}]);
  cases.push(['schema_version 5', {...clone(), schema_version: 5}]);
  cases.push(['schema_version 0', {...clone(), schema_version: 0}]);
  cases.push(['schema_version "1"', {...clone(), schema_version: '1'}]);
  cases.push(['schema_version absent', (() => { const b: any = clone(); delete b.schema_version; return b; })()]);
  cases.push(['records object', {...clone(), records: {0: bundle.records[0]}}]);
  cases.push(['records null', {...clone(), records: null}]);
  // Right in everything but its size.
  cases.push(['4097 records', clones(clone(), 4097)]);

  cases.push(['record_hashes absent', (() => { const b = clone(); delete b.record_hashes; return b; })()]);
  cases.push(['record_hashes not array', {...clone(), record_hashes: 'x'}]);
  const hashes = bundle.record_hashes as string[];
  cases.push(['record_hashes shorter', {...clone(), record_hashes: hashes.slice(0, -1)}]);
  cases.push(['record_hashes longer', {...clone(), record_hashes: [...hashes, hashes[0]]}]);
  // sha256 covers the recomputed hashes, not the supplied ones, so the seal
  // still matches: only the per-record comparison rejects these.
  cases.push(['record_hashes reordered', {...clone(), record_hashes: [hashes[1], hashes[0], ...hashes.slice(2)]}]);
  cases.push(['record_hashes one altered', {...clone(), record_hashes: [sha('other'), ...hashes.slice(1)]}]);
  const seal = bundle.sha256 as string;
  cases.push(['sha256 altered', {...clone(), sha256: (seal[0] === '0' ? '1' : '0') + seal.slice(1)}]);
  cases.push(['sha256 absent', (() => { const b: any = clone(); delete b.sha256; return b; })()]);

  const duplicate = clone();
  duplicate.records[1].id = duplicate.records[0].id;
  cases.push(['duplicate ids', reseal(duplicate)]);
  const sameRecord = clone();
  sameRecord.records = [sameRecord.records[0], structuredClone(sameRecord.records[0])];
  cases.push(['same record twice', reseal(sameRecord)]);

  const v1 = bundle.records.findIndex((r: {version: number}) => r.version === 1);
  const v2 = bundle.records.findIndex((r: {version: number}) => r.version === 2);
  const mutate = (index: number, change: Record<string, unknown>) => {
    const b = clone();
    Object.assign(b.records[index], change);
    return reseal(b);
  };
  cases.push(['version 2 with text', mutate(v2, {text: 'resurrected'})]);
  cases.push(['version 2 without withdrawn_at', mutate(v2, {withdrawn_at: null})]);
  cases.push(['version 1 with withdrawn_at', mutate(v1, {withdrawn_at: '2026-11-28T13:00:00.000Z'})]);
  cases.push(['version 1 without text', mutate(v1, {text: null})]);
  // A version-3 record that is otherwise shaped like version 1 passes the
  // coherence rule, so only the version bound rejects it.
  cases.push(['version 3 shaped like version 1', mutate(v1, {version: 3})]);
  cases.push(['version 3 shaped like version 2', mutate(v2, {version: 3})]);
  cases.push(['version 0', mutate(v1, {version: 0})]);
  cases.push(['non-canonical timestamp', mutate(v1, {observed_at: '2026-02-30T12:00:00.000Z'})]);

  for (const [name, input] of cases) {
    assert.throws(() => target.execute(one, 'restore', input),
      error => error instanceof CortexError && error.code === 'INVALID_BUNDLE', name);
    empty(target);
  }

  assert.deepEqual(target.execute(one, 'restore', bundle), {restored: 3});
  assert.deepEqual(target.execute(one, 'export', {}), bundle);
  assert.deepEqual((target.execute(one, 'search', {query: 'note', limit: 10}) as {hits: unknown[]}).hits.length, 1);
});

test('exactly 4096 records is accepted at the boundary', t => {
  const from = ledgeredTarget();
  const bundle = clones(withdrawnFirst(source(one, from)), 4096);
  const target = new Store(ledgeredTarget(from));
  t.after(() => target.close());
  assert.ok(bundle.records.every((r: {version: number}) => r.version === 1), 'the copies are of the withdrawn note');
  assert.deepEqual(target.execute(one, 'restore', bundle), {restored: 4096});
});

test('a bundle from another namespace is UNAUTHORIZED before restore runs', t => {
  const from = ledgeredTarget();
  // Current behavior: execute rejects input.namespace !== scope.namespace with
  // UNAUTHORIZED, so restore's own namespace check (INVALID_BUNDLE) is not reached.
  const foreign = source(two, from);
  const target = new Store(ledgeredTarget(from));
  t.after(() => target.close());
  rejects(target, foreign, 'UNAUTHORIZED');
  empty(target);
  assert.deepEqual(target.execute(two, 'restore', foreign), {restored: 3});
  assert.deepEqual(target.execute(two, 'export', {}), foreign);
});

test('a target holding only receipts is TARGET_NOT_EMPTY and keeps its state', t => {
  const from = ledgeredTarget();
  const dir = mkdtempSync(join(tmpdir(), 'cortex-restore-'));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  const path = join(dir, 'target.db');
  new Store(startTarget(path)).close();
  const raw = new DatabaseSync(path);
  raw.prepare('INSERT INTO receipts VALUES(?, ?, ?, ?, ?, ?)').run(
    'fixture', 'one', 'observe', 'orphan', sha('x'), JSON.stringify({record_id: 'x', version: 1, receipt: 'y'}));
  raw.close();

  const bundle = source(one, from);
  const target = new Store(path);
  t.after(() => target.close());
  empty(target);
  rejects(target, bundle, 'TARGET_NOT_EMPTY');
  empty(target);
  const check = new DatabaseSync(path, {readOnly: true});
  assert.equal((check.prepare('SELECT count(*) AS n FROM receipts').get() as {n: number}).n, 1);
  check.close();
});

test('records in another namespace also make the target non-empty', t => {
  const from = ledgeredTarget();
  const target = new Store(ledgeredTarget(from));
  t.after(() => target.close());
  target.execute(two, 'observe', {source_ref: 'fixture:two', observed_at: '2026-11-28T12:00:00Z',
    text: 'other', idempotency_key: 'k'});
  rejects(target, source(one, from), 'TARGET_NOT_EMPTY');
  empty(target);
});

test('a rejected duplicate-id restore leaves the target usable for a valid one', t => {
  const from = ledgeredTarget();
  const bundle = source(one, from);
  const duplicate = structuredClone(bundle);
  duplicate.records[2].id = duplicate.records[0].id;
  const target = new Store(ledgeredTarget(from));
  t.after(() => target.close());
  rejects(target, reseal(duplicate), 'INVALID_BUNDLE');
  empty(target);
  assert.deepEqual(target.execute(one, 'restore', bundle), {restored: 3});
  assert.deepEqual(target.execute(one, 'export', {}), bundle);
  rejects(target, bundle, 'TARGET_NOT_EMPTY');
});
