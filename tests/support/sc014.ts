// Shared fixtures of the SC-014 tests. Invented data only; every workspace has its own state directory, so
// no key or mirror is shared between tests.
import { timed } from './clock.ts';
import { HANG_MS } from './hang.ts';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHmac } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import { CortexError, Store, type StoreOptions } from '../../src/store.ts';

export const scope = {principal: 'p', namespace: 'ns'};
const root = join(import.meta.dirname, '..', '..');
const NODE = ['--disable-warning=ExperimentalWarning', '--experimental-strip-types'];

function standingStill<T>(run: () => T): T {
  const {bigint} = process.hrtime;
  process.hrtime.bigint = () => 0n;
  try { return run(); } finally { process.hrtime.bigint = bigint; }
}

export function workspace(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'cortex-sc014-'));
  const saved = process.env.CORTEX_STATE_DIR;
  process.env.CORTEX_STATE_DIR = join(dir, 'state');
  const stores: Store[] = [];
  t.after(() => {
    for (const store of stores) try { store.close(); } catch { /* already closed */ }
    process.env.CORTEX_STATE_DIR = saved;
    rmSync(dir, {recursive: true, force: true});
  });
  const scopePath = join(dir, 'scope.json');
  writeFileSync(scopePath, JSON.stringify(scope), {mode: 0o600});
  const db = join(dir, 'store.sqlite');
  const open = (path = db, {clock, ...options}: StoreOptions & {clock?: () => number} = {}, readOnly = false) => {
    const store = timed(clock, () => new Store(path, readOnly, undefined, undefined, options));
    // A copy is taken with the clock of its limit standing still, so that no test depends on how fast the machine is;
    // a test of the limit opens its store itself.
    const execute = store.execute.bind(store);
    store.execute = ((...args: Parameters<Store['execute']>) =>
      args[1] === 'export-set' ? standingStill(() => execute(...args)) : execute(...args)) as Store['execute'];
    stores.push(store);
    return store;
  };
  return {dir, db, scope: scopePath, state: join(dir, 'state'), key: join(dir, 'state', 'withdrawal.key'),
    proposals: join(dir, 'proposals.sqlite'), open};
}
export type Workspace = ReturnType<typeof workspace>;

export const observation = (key: string, text: string) =>
  ({source_ref: 'fixture:' + key, observed_at: '2026-01-01T00:00:00Z', text, idempotency_key: key});
export const revocation = (key: string, record_id: string) =>
  ({record_id, expected_version: 1, reason: 'synthetic', idempotency_key: key});
export const proposal = (key: string, text: string) => ({text, idempotency_key: key, expected_version: 0,
  provenance: {source_ref: 'fixture:' + key, observed_at: '2026-01-01T00:00:00Z'}});

export function saved(store: Store, key: string, text: string, extra: object = {}): string {
  return (store.execute(scope, 'observe', {...observation(key, text), ...extra}) as {record_id: string}).record_id;
}
export function withdrawn(store: Store, key: string, id: string) {
  return store.execute(scope, 'revoke', revocation(key, id)) as {watermark: string};
}

export type LedgerLine = {namespace: string; id: string; mark?: string};
export const lines = (file: string): LedgerLine[] =>
  readFileSync(file, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line));

export const hmac = (key: string, value: string) => createHmac('sha256', Buffer.from(key, 'hex')).update(value).digest('hex');
export const keys = (w: Workspace) => readFileSync(w.key, 'utf8').split('\n').filter(Boolean);

export function cli(w: Workspace, args: string[], input: unknown, env: Record<string, string> = {}) {
  return spawnSync(process.execPath, [...NODE, join(root, 'src', 'cli.ts'), ...args],
    {input: JSON.stringify(input), encoding: 'utf8', timeout: HANG_MS, killSignal: 'SIGKILL',
      env: {...process.env, CORTEX_STATE_DIR: w.state, ...env}});
}

export function ok(w: Workspace, operation: string, input: unknown, db = w.db, flags: string[] = [],
                   env: Record<string, string> = {}) {
  const run = cli(w, [operation, w.scope, db, ...flags], input, env);
  assert.equal(run.status, 0, run.stderr);
  return JSON.parse(run.stdout);
}

export function refused(action: () => unknown, code: string, detail?: RegExp): CortexError {
  let caught: unknown;
  try { action(); } catch (error) { caught = error; }
  assert.ok(caught instanceof CortexError, `expected ${code}, got ${String(caught)}`);
  assert.equal(caught.code, code, caught.detail);
  if (detail) assert.match(String(caught.detail), detail);
  return caught;
}
