import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import v8 from 'node:v8';
import { runInNewContext } from 'node:vm';
import { test } from 'node:test';
import { CortexError, Store } from '../src/store.ts';
import { carryLedger } from './support/restore_gate.ts';

test('local CLI preserves scope, withdrawal and integrity through restart and restore', t => {
  const dir = mkdtempSync(join(tmpdir(), 'cortex-reference-'));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  for (const namespace of ['one', 'two']) {
    writeFileSync(join(dir, namespace + '.json'), JSON.stringify({principal: 'fixture', namespace}));
  }
  function invoke(command: string, scope: string, input: unknown, database = 'store', error?: string) {
    const run = spawnSync(process.execPath, [
      '--disable-warning=ExperimentalWarning', '--experimental-strip-types', 'src/cli.ts',
      command, join(dir, scope + '.json'), join(dir, database)
    ], {encoding: 'utf8', input: JSON.stringify(input)});
    assert.ifError(run.error);
    if (error) {
      assert.equal(run.status, 1);
      assert.equal(run.stdout, '');
      assert.deepEqual(JSON.parse(run.stderr), {error});
      return;
    }
    assert.equal(run.status, 0, run.stderr);
    return JSON.parse(run.stdout);
  }

  const observation = {source_ref: 'fixture:one', observed_at: '2026-11-28T12:00:00Z',
    text: 'release readiness', idempotency_key: 'episode-1'};
  const one = invoke('observe', 'one', observation);
  assert.deepEqual(invoke('observe', 'one', observation), one);
  invoke('observe', 'one', {...observation, text: 'different'}, 'store', 'CONFLICT');
  invoke('observe', 'one', {...observation, observed_at: '2026-02-30T12:00:00Z'}, 'store', 'INVALID_INPUT');
  invoke('observe', 'one', {...observation, idempotency_key: '\ud800'}, 'store', 'INVALID_INPUT');
  const two = invoke('observe', 'two', {...observation, source_ref: 'fixture:two'});
  const query = {query: 'READINESS', limit: 1};
  for (const [scope, record] of [['one', one], ['two', two]]) {
    const result = invoke('search', scope, query);
    assert.deepEqual(result.hits.map(hit => hit.record_id), [record.record_id]);
    assert.equal(result.truncated, false);
  }
  invoke('search', 'one', {...query, namespace: 'two'}, 'store', 'UNAUTHORIZED');
  const revoke = {record_id: one.record_id, expected_version: 1,
    reason: 'withdrawn fixture', idempotency_key: 'withdraw-1'};
  invoke('revoke', 'two', revoke, 'store', 'NOT_FOUND');
  const withdrawn = invoke('revoke', 'one', revoke);
  assert.equal(withdrawn.version, 2);
  assert.deepEqual(invoke('revoke', 'one', revoke), withdrawn);
  invoke('revoke', 'one', {...revoke, idempotency_key: 'withdraw-2'}, 'store', 'STALE_VERSION');
  assert.equal(invoke('search', 'one', query).hits.length, 0);

  const bundle = invoke('export', 'one', {});
  assert.equal(bundle.records[0].text, null);
  assert.equal(bundle.records[0].version, 2);
  assert.equal(bundle.record_hashes.length, 1);
  const altered = structuredClone(bundle);
  altered.records[0].source_ref = 'fixture:altered';
  carryLedger(join(dir, 'restored'), join(dir, 'store'));
  process.env.CORTEX_WITHDRAWAL_WATERMARK = bundle.watermark;
  invoke('restore', 'one', altered, 'restored', 'INVALID_BUNDLE');
  const invalidUnicode = structuredClone(bundle);
  invalidUnicode.records[0].source_ref = '\ud800';
  invoke('restore', 'one', invalidUnicode, 'restored', 'INVALID_BUNDLE');
  assert.equal(invoke('export', 'one', {}, 'restored').records.length, 0);
  assert.deepEqual(invoke('restore', 'one', bundle, 'restored'), {restored: 1});
  assert.equal(invoke('search', 'one', query, 'restored').hits.length, 0);
  assert.deepEqual(invoke('export', 'one', {}, 'restored'), bundle);
  invoke('restore', 'one', bundle, 'restored', 'TARGET_NOT_EMPTY');
});

test('large snapshots stop at the serialization budget and leave the store usable', t => {
  const store = new Store(':memory:');
  t.after(() => store.close());
  const scope = {principal: 'fixture', namespace: 'one'};
  for (let i = 0; i < 64; i++) {
    store.execute(scope, 'observe', {
      source_ref: 'fixture:large',
      observed_at: '2026-11-28T12:00:00Z',
      text: '"'.repeat(65536),
      idempotency_key: String(i),
    });
  }
  assert.throws(() => store.execute(scope, 'export', {}),
    error => error instanceof CortexError && error.code === 'LIMIT_EXCEEDED');
  assert.deepEqual(store.execute({principal: 'fixture', namespace: 'two'}, 'search',
    {query: '"', limit: 1}), {hits: [], truncated: false});
});

test('export survives a garbage collection between rows', () => {
  // node:sqlite 22.13-22.15 lets the GC finalize a statement whose only
  // reference is its iterator. Force a collection at every row of export.
  v8.setFlagsFromString('--expose-gc');
  const gc = runInNewContext('gc') as () => void;
  const store = new Store(':memory:');
  const scope = {principal: 'fixture', namespace: 'one'};
  for (let i = 0; i < 3; i++) {
    store.execute(scope, 'observe', {
      source_ref: 'fixture:gc', observed_at: '2026-11-28T12:00:00Z',
      text: 'row ' + i, idempotency_key: String(i),
    });
  }
  const byteLength = Buffer.byteLength;
  let collections = 0;
  Buffer.byteLength = ((...args: Parameters<typeof byteLength>) => {
    gc();
    collections++;
    return byteLength(...args);
  }) as typeof byteLength;
  let bundle: {records: unknown[]};
  try {
    bundle = store.execute(scope, 'export', {}) as {records: unknown[]};
  } finally {
    Buffer.byteLength = byteLength;
    store.close();
  }
  assert.ok(collections >= 3, 'the GC hook must run once per exported row');
  assert.equal(bundle.records.length, 3);
});
