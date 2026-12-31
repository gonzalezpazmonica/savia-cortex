import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../src/store.ts';
import { atEndOfRestore } from './support/restore_pause.ts';

// Independent coverage of withdrawal and restore, written by Codex (2026-12-23). Each restore
// supplies the watermark the source reported, as SC-007 A5 requires.

const scope = {principal: 'retirada-test', namespace: 'inventado'};
const stamp = '2026-10-23T12:00:00Z';

function restoreEnv(name: string, value: string | undefined) {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}

function fixture(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'cortex-retirada-'));
  const state = process.env.CORTEX_STATE_DIR;
  const mark = process.env.CORTEX_WITHDRAWAL_WATERMARK;
  process.env.CORTEX_STATE_DIR = join(dir, 'state');
  t.after(() => {
    restoreEnv('CORTEX_STATE_DIR', state);
    restoreEnv('CORTEX_WITHDRAWAL_WATERMARK', mark);
    rmSync(dir, {recursive: true, force: true});
  });
  return {dir, db: join(dir, 'records.sqlite')};
}

function observe(store: Store, idempotency_key: string, text: string) {
  return store.execute(scope, 'observe', {idempotency_key, source_ref: 'fuente-inventada', observed_at: stamp, text});
}

function revoke(store: Store, id: string, key = 'retirar-1') {
  return store.execute(scope, 'revoke', {idempotency_key: key, record_id: id, expected_version: 1, reason: 'retirada solicitada'});
}

test('a withdrawal hides the text in search, get, export and in the restore of an earlier bundle', t => {
  const {db} = fixture(t);
  const store = new Store(db);
  let closed = false;
  try {
    const text = 'texto inventado zafiro-retirado';
    const {record_id} = observe(store, 'observar-1', text) as {record_id: string};
    const oldBundle = store.execute(scope, 'export', {}) as Record<string, any>;
    const {watermark} = revoke(store, record_id) as {watermark: string};
    assert.deepEqual((store.execute(scope, 'search', {query: 'zafiro-retirado', limit: 10}) as any).hits, []);
    assert.equal((store.execute(scope, 'get', {record_id}) as any).text, null);
    assert.equal(JSON.stringify(store.execute(scope, 'export', {})).includes(text), false);

    store.close();
    closed = true;
    rmSync(db);
    process.env.CORTEX_WITHDRAWAL_WATERMARK = watermark;
    // The open of `restore`: a lost database is recovered through no other (SC-006 A3).
    const restored = new Store(db, false, undefined, undefined, {exclusive: true});
    try {
      assert.deepEqual(restored.execute(scope, 'restore', oldBundle), {restored: 1});
      assert.equal((restored.execute(scope, 'get', {record_id}) as any).text, null);
      assert.deepEqual((restored.execute(scope, 'search', {query: 'zafiro-retirado', limit: 10}) as any).hits, []);
      restored.rebuildIndex(scope.namespace);
      assert.deepEqual((restored.execute(scope, 'search', {query: 'zafiro-retirado', limit: 10}) as any).hits, []);
    } finally { restored.close(); }
    const restarted = new Store(db);
    try {
      assert.equal((restarted.execute(scope, 'get', {record_id}) as any).text, null);
      assert.deepEqual((restarted.execute(scope, 'search', {query: 'zafiro-retirado', limit: 10}) as any).hits, []);
    } finally { restarted.close(); }
  } finally { if (!closed) store.close(); }
});

test('an absent record is still NOT_FOUND and another namespace does not reveal a withdrawal', t => {
  const {db} = fixture(t);
  const store = new Store(db);
  try {
    const {record_id} = observe(store, 'observar-2', 'texto inventado aguamarina') as {record_id: string};
    revoke(store, record_id, 'retirar-2');
    assert.throws(() => store.execute(scope, 'get', {record_id: 'no-existe'}), /NOT_FOUND/);
    const otherScope = {...scope, namespace: 'otro-namespace'};
    assert.deepEqual((store.execute(otherScope, 'search', {query: 'aguamarina', limit: 10}) as any).hits, []);
    assert.equal(JSON.stringify(store.execute(otherScope, 'export', {})).includes('aguamarina'), false);
  } finally { store.close(); }
});

test('a restore interrupted halfway leaves no record and the export of the target unchanged', t => {
  const {dir, db} = fixture(t);
  const source = new Store(db);
  let bundle: Record<string, any>;
  try {
    observe(source, 'origen-a', 'texto inventado cobre');
    observe(source, 'origen-b', 'texto inventado cobalto');
    bundle = source.execute(scope, 'export', {}) as Record<string, any>;
  } finally { source.close(); }
  process.env.CORTEX_WITHDRAWAL_WATERMARK = bundle.watermark;

  const targetDb = join(dir, 'target.sqlite');
  const target = new Store(targetDb);
  try {
    const before = target.execute(scope, 'export', {});
    const broken = new Store(targetDb);
    const stop = atEndOfRestore(() => { throw new Error('corte-inventado'); });
    try {
      assert.throws(() => broken.execute(scope, 'restore', bundle), /corte-inventado/);
    } finally { stop(); broken.close(); }
    assert.deepEqual(target.execute(scope, 'export', {}), before);
    assert.deepEqual((target.execute(scope, 'search', {query: 'cobre', limit: 10}) as any).hits, []);
  } finally { target.close(); }
});
