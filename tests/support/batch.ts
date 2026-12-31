// Shared fixtures of the SC-010 suites: the real CLI on a temporary store, synthetic items only.
import { HANG_MS } from './hang.ts';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { TestContext } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

const CLI = fileURLToPath(new URL('../../src/cli.ts', import.meta.url));
const HOOK = pathToFileURL(fileURLToPath(new URL('./batch_hook.ts', import.meta.url))).href;
const FLAGS = ['--disable-warning=ExperimentalWarning', '--experimental-strip-types'];

export const observation = (key: string, text = `synthetic text ${key}`) =>
  ({source_ref: `fixture:${key}`, observed_at: '2026-12-23T00:00:00Z', text, idempotency_key: key});
export const retirement = (record_id: string, key = `retire-${record_id}`, expected_version = 1) =>
  ({record_id, expected_version, reason: 'replaced', idempotency_key: key});
export const batchOf = (observe?: unknown[], retire?: unknown[]) =>
  ({schema_version: 1, ...(observe && {observe}), ...(retire && {retire})});

// `size` characters of invented text that starts with `label`.
export function filler(label: string, size: number): string {
  let out = label;
  for (let i = 1; out.length < size; i = (i * 31 + 7) % 100003) out += ` word${i}`;
  return out.slice(0, size);
}

export type Reply = {status: number | null; signal: NodeJS.Signals | null; stdout: string; stderr: string};
export type Item = {record_id: string; version: number; receipt: string; replayed?: boolean; state?: string};
export type BatchReply = {observe: Item[]; retire: Item[]; watermark?: string};

export function workspace(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'cortex-sc010-batch-'));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  const scope = join(dir, 'scope.json');
  writeFileSync(scope, JSON.stringify({principal: 'fixture', namespace: 'one'}));
  const database = join(dir, 'store.sqlite');

  // `hook` preloads tests/support/batch_hook.ts in the CLI process.
  function options(env: Record<string, string>) {
    return [...FLAGS, ...(env.CORTEX_BATCH_HOOK ? ['--import', HOOK] : []), CLI];
  }
  function cli(command: string, input: unknown, env: Record<string, string> = {}, target = database): Reply {
    const run = spawnSync(process.execPath, [...options(env), command, scope, target], {
      encoding: 'utf8', env: {...process.env, ...env}, maxBuffer: 1 << 26, timeout: HANG_MS, killSignal: 'SIGKILL',
      input: typeof input === 'string' || Buffer.isBuffer(input) ? input : JSON.stringify(input)});
    assert.ifError(run.error);
    return {status: run.status, signal: run.signal, stdout: run.stdout, stderr: run.stderr};
  }
  // The same, without blocking the event loop.
  function cliAsync(command: string, input: unknown): Promise<Reply> {
    const child = spawn(process.execPath, [...FLAGS, CLI, command, scope, database],
      {stdio: ['pipe', 'pipe', 'pipe'], timeout: HANG_MS, killSignal: 'SIGKILL'});
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk; });
    child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
    child.stdin.end(JSON.stringify(input));
    return new Promise((resolve, reject) => {
      child.once('error', reject);
      child.once('close', (status, signal) => resolve({status, signal, stdout, stderr}));
    });
  }
  function ok<T = BatchReply>(command: string, input: unknown, env: Record<string, string> = {}, target = database): T {
    const run = cli(command, input, env, target);
    assert.equal(run.status, 0, run.stderr);
    return JSON.parse(run.stdout) as T;
  }
  // The run failed with exactly this object on stderr: nothing else, so no text and no key (B14).
  function fails(run: Reply, expected: Record<string, unknown>) {
    assert.equal(run.status, 1, run.stderr);
    assert.equal(run.stdout, '');
    assert.equal(run.stderr, JSON.stringify(expected) + '\n');
  }
  const hits = (query: string) =>
    ok<{hits: {record_id: string}[]}>('search', {query, limit: 50}).hits.map(hit => hit.record_id).sort();

  // Canonical state: everything a batch may change.
  function state(target = database) {
    const db = new DatabaseSync(target, {readOnly: true});
    try {
      return {
        records: db.prepare('SELECT * FROM records ORDER BY namespace, id').all().map(row => ({...row})),
        receipts: db.prepare('SELECT * FROM receipts ORDER BY operation, request_key').all().map(row => ({...row})),
      };
    } finally {
      db.close();
    }
  }
  const ledger = () => existsSync(database + '.withdrawn') ? readFileSync(database + '.withdrawn', 'utf8') : '';

  return {dir, scope, database, cli, cliAsync, ok, fails, hits, state, ledger};
}
