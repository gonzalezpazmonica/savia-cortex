import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, writeFileSync, chmodSync, symlinkSync, linkSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { Worker } from 'node:worker_threads';
import { test } from 'node:test';
import { ProposalStore } from '../src/proposal_store.ts';
import { Store } from '../src/store.ts';
import { proposalStore } from './support/clock.ts';

const scope = { principal: 'codex-test', namespace: 'test-space' };
const input = (key = 'key-1') => ({
  text: 'synthetic proposal text',
  provenance: { source_ref: 'synthetic', observed_at: '2026-12-10T12:00:00Z' },
  idempotency_key: key,
  expected_version: 0,
});

function fixture() {
  const dir = mkdtempSync(join(tmpdir(), 'proposal-store-codex-'));
  const mainPath = join(dir, 'main.sqlite');
  const proposalPath = join(dir, 'proposals.sqlite');
  // SC-008 A1 (G6): the store needs a real main database with its restore mark.
  new Store(mainPath).close();
  return { dir, mainPath, proposalPath, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

function codeIs(code: string) {
  return (error: unknown) => error !== null && typeof error === 'object' && 'code' in error && error.code === code;
}

function open(path: string, mainPath: string, options: Record<string, unknown> = {}) {
  return proposalStore(path, { mainPath, ...options });
}

test('refuses the proposal path when it is the main database path', () => {
  const f = fixture();
  try {
    assert.throws(() => open(f.mainPath, f.mainPath), codeIs('INVALID_INPUT'));
  } finally { f.cleanup(); }
});

test('refuses a symbolic link to the main database', () => {
  const f = fixture();
  const linkPath = join(f.dir, 'proposal-link.sqlite');
  try {
    symlinkSync(f.mainPath, linkPath);
    assert.throws(() => open(linkPath, f.mainPath), codeIs('INVALID_INPUT'));
  } finally { f.cleanup(); }
});

test('refuses a hard link to the main database', () => {
  const f = fixture();
  const hardPath = join(f.dir, 'proposal-hardlink.sqlite');
  try {
    linkSync(f.mainPath, hardPath);
    assert.throws(() => open(hardPath, f.mainPath), codeIs('INVALID_INPUT'));
  } finally { f.cleanup(); }
});

test('refuses a relative proposal path that resolves to the main database', () => {
  const f = fixture();
  try {
    const relativeMainPath = relative(process.cwd(), f.mainPath);
    assert.ok(relativeMainPath.length > 0);
    assert.throws(() => open(relativeMainPath, f.mainPath), codeIs('INVALID_INPUT'));
  } finally { f.cleanup(); }
});

test('refuses an existing proposal file that grants group or other access', () => {
  const f = fixture();
  try {
    writeFileSync(f.proposalPath, '');
    chmodSync(f.proposalPath, 0o644);
    assert.throws(() => open(f.proposalPath, f.mainPath), codeIs('UNAVAILABLE'));
  } finally { f.cleanup(); }
});

test('expires a pending proposal at the exact injected-clock boundary and erases its text', () => {
  const f = fixture();
  let now = Date.parse('2026-12-10T12:00:00.000Z');
  const store = open(f.proposalPath, f.mainPath, { now: () => now, ttlMs: 1000 });
  try {
    const receipt = store.create(scope, 'observe', input());
    now = Date.parse(receipt.expires_at);
    const expired = store.show(receipt.proposal_id);
    assert.equal(expired.state, 'EXPIRED');
    assert.equal(expired.payload, null);
    assert.equal(expired.decided_at, receipt.expires_at);
  } finally { store.close(); f.cleanup(); }
});

test('restore invalidates pending proposals in the affected namespace', () => {
  const f = fixture();
  const store = open(f.proposalPath, f.mainPath);
  try {
    const receipt = store.create(scope, 'observe', input());
    assert.equal(store.invalidateNamespace(scope.namespace), 1);
    const failed = store.show(receipt.proposal_id);
    assert.equal(failed.state, 'FAILED');
    assert.equal(failed.failure_code, 'NAMESPACE_RESTORED');
    assert.equal(store.invalidateNamespace(scope.namespace), 0);
  } finally { store.close(); f.cleanup(); }
});

test('rejection erases the stored proposal text', () => {
  const f = fixture();
  const store = open(f.proposalPath, f.mainPath);
  try {
    const receipt = store.create(scope, 'observe', input());
    store.reject(receipt.proposal_id);
    const rejected = store.show(receipt.proposal_id);
    assert.equal(rejected.state, 'REJECTED');
    assert.equal(rejected.payload, null);
  } finally { store.close(); f.cleanup(); }
});

test('expiry erases the stored proposal text', () => {
  const f = fixture();
  let now = Date.parse('2026-12-10T12:00:00.000Z');
  const store = open(f.proposalPath, f.mainPath, { now: () => now, ttlMs: 1000 });
  try {
    const receipt = store.create(scope, 'observe', input());
    now += 1000;
    const expired = store.show(receipt.proposal_id);
    assert.equal(expired.state, 'EXPIRED');
    assert.equal(expired.payload, null);
  } finally { store.close(); f.cleanup(); }
});

test('two processes opening the store concurrently create one idempotent proposal', async () => {
  const f = fixture();
  const moduleUrl = new URL('../src/proposal_store.ts', import.meta.url).href;
  const workerSource = `
    import { parentPort, workerData } from 'node:worker_threads';
    const { ProposalStore } = await import(workerData.moduleUrl);
    const store = new ProposalStore(workerData.path, { mainPath: workerData.mainPath });
    parentPort.postMessage({ ready: true });
    await new Promise(resolve => parentPort.once('message', resolve));
    try {
      parentPort.postMessage({ receipt: store.create(workerData.scope, 'observe', workerData.input) });
    } catch (error) { parentPort.postMessage({ error: error.code ?? String(error) }); }
    finally { store.close(); }
  `;
  const workerData = { moduleUrl, path: f.proposalPath, mainPath: f.mainPath, scope, input: input('shared-key') };
  const workers = [0, 1].map(() => new Worker(workerSource, { eval: true, workerData }));
  try {
    const ready = workers.map(worker => once(worker, 'message'));
    await Promise.all(ready);
    for (const worker of workers) worker.postMessage('go');
    const outcomes = await Promise.all(workers.map(worker => once(worker, 'message')));
    const receipts = outcomes.map(([message]) => (message as { receipt?: unknown; error?: unknown }).receipt);
    assert.deepStrictEqual(receipts[0], receipts[1]);
    assert.ok(receipts[0]);
    const check = open(f.proposalPath, f.mainPath);
    try { assert.equal(check.list().length, 1); } finally { check.close(); }
  } finally {
    await Promise.all(workers.map(worker => worker.terminate()));
    f.cleanup();
  }
});
