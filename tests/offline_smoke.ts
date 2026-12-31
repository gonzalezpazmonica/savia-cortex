// First: scripts/ starts this file with `node` alone, where nothing else keeps it off the real state directory.
import './support/state_dir.ts';
import assert from 'node:assert/strict';
import { copyFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store, type StoreOptions } from '../src/store.ts';

const scope = {principal: 'offline-fixture', namespace: 'synthetic'};
const query = {query: 'readiness', limit: 5};
const work = mkdtempSync(join(tmpdir(), 'cortex-offline-'));
// scripts/test_offline.sh runs this file on its own: the state stays in the directory it removes.
process.env.CORTEX_STATE_DIR = join(work, 'state');

function useStore<T>(path: string, run: (store: Store) => T, options: StoreOptions = {}): T {
  const store = new Store(join(work, path), false, undefined, undefined, options);
  try {
    return run(store);
  } finally {
    store.close();
  }
}

try {
  const stored = useStore('source.sqlite', store => {
    const receipt = store.execute(scope, 'observe', {
      source_ref: 'fixture:readiness',
      observed_at: '2026-11-28T12:00:00Z',
      text: 'release readiness',
      idempotency_key: 'observe-offline',
    });
    assert.ok('record_id' in receipt);
    const found = store.execute(scope, 'search', query);
    assert.deepEqual(JSON.parse(JSON.stringify(found)), {
      hits: [{record_id: receipt.record_id, version: 1, source_ref: 'fixture:readiness',
        observed_at: '2026-11-28T12:00:00.000Z'}],
      truncated: false,
    });
    return receipt.record_id;
  });
  useStore('source.sqlite', store => {
    store.execute(scope, 'revoke', {
      record_id: stored, expected_version: 1, reason: 'fixture withdrawn',
      idempotency_key: 'withdraw-offline',
    });
  });
  const bundle = useStore('source.sqlite', store => {
    assert.deepEqual(store.execute(scope, 'search', query), {hits: [], truncated: false});
    return store.execute(scope, 'export', {});
  });
  // SC-007 A5: the ledger travels with the bundle, and the operator states the watermark retained.
  copyFileSync(join(work, 'source.sqlite.withdrawn'), join(work, 'target.sqlite.withdrawn'));
  process.env.CORTEX_WITHDRAWAL_WATERMARK = (bundle as {watermark: string}).watermark;
  useStore('target.sqlite', store => {
    assert.deepEqual(store.execute(scope, 'restore', bundle), {restored: 1});
    assert.deepEqual(store.execute(scope, 'search', query), {hits: [], truncated: false});
  }, {exclusive: true}); // as `restore` opens it: a ledger without its database is refused otherwise (SC-006 A3)
  process.stdout.write('Offline store scenario passed\n');
} finally {
  rmSync(work, {recursive: true, force: true});
}
