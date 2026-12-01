import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { CortexError, Store } from '../src/store.ts';

const scope = {principal: 'fixture', namespace: 'one'};
const observation = {source_ref: 'fixture:one', observed_at: '2026-11-28T12:00:00Z',
  text: 'release readiness', idempotency_key: 'episode-1'};

function counts(path: string) {
  const db = new DatabaseSync(path, {readOnly: true});
  try {
    const records = db.prepare('SELECT count(*) AS n FROM records').get()?.n;
    const receipts = db.prepare('SELECT count(*) AS n FROM receipts').get()?.n;
    return {records, receipts};
  } finally {
    db.close();
  }
}

test('execute fails closed on an operation outside the contract, without writing', t => {
  const dir = mkdtempSync(join(tmpdir(), 'cortex-execute-default-'));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  const path = join(dir, 'store');
  const store = new Store(path);
  t.after(() => store.close());
  store.execute(scope, 'observe', observation);
  const before = store.execute(scope, 'export', {});
  assert.deepEqual(counts(path), {records: 1, receipts: 1});

  const inputs = [
    {...observation, idempotency_key: 'episode-2', text: 'unknown operation'},
    {record_id: 'x', expected_version: 1, reason: 'r', idempotency_key: 'episode-3'},
    {},
  ];
  for (const operation of ['delete', '', 'OBSERVE', 'observe ', 'constructor', 42, null, undefined, {}]) {
    for (const input of inputs) {
      assert.throws(
        () => store.execute(scope, operation as never, input),
        (error: unknown) => error instanceof CortexError && error.code === 'INVALID_INPUT',
        `operation ${JSON.stringify(operation)} must be rejected`,
      );
    }
  }

  assert.deepEqual(counts(path), {records: 1, receipts: 1});
  assert.deepEqual(store.execute(scope, 'export', {}), before);
  assert.deepEqual(store.execute(scope, 'search', {query: 'unknown operation', limit: 5}),
    {hits: [], truncated: false});
});
