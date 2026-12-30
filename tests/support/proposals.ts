// Shared fixture of the S7 tests: synthetic data in a temporary directory.
import { proposalStore } from './clock.ts';
import { HANG_MS } from './hang.ts';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import { ProposalStore } from '../../src/proposal_store.ts';
import { Store } from '../../src/store.ts';

export const root = fileURLToPath(new URL('../..', import.meta.url));
export const NODE_FLAGS = ['--disable-warning=ExperimentalWarning', '--experimental-strip-types'];
export const scope = {principal: 'fixture', namespace: 'alpha'};
export const OBSERVED = '2026-12-20T09:00:00Z';
export const TEXT = 'El invernadero de prueba no baja de 12 grados';
export type Json = Record<string, any>;

export const observeInput = (key = 'k1', text = TEXT): Json => ({
  text, provenance: {source_ref: 'fixture:client', observed_at: OBSERVED}, idempotency_key: key, expected_version: 0,
});
export const revokeInput = (id: string, key = 'r1', version = 1): Json => ({
  record_id: id, expected_version: version, reason: 'dato sintético equivocado',
  provenance: {source_ref: 'fixture:client', observed_at: OBSERVED}, idempotency_key: key,
});

export function proposalsFixture(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'cortex-s7-'));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  const database = join(dir, 'cortex.sqlite');
  const proposals = join(dir, 'proposals.sqlite');
  const scopeFile = (name: string, value: Json) => {
    const path = join(dir, name);
    writeFileSync(path, JSON.stringify(value), {mode: 0o600});
    return path;
  };
  const scopePath = scopeFile('scope.json', scope);

  // Runs `use` on a store handle that is closed afterwards.
  const main = <T>(use: (store: Store) => T): T => {
    const store = new Store(database);
    try { return use(store); } finally { store.close(); }
  };
  const queue = <T>(use: (store: ProposalStore) => T, options: Json = {}): T => {
    const store = proposalStore(proposals, {mainPath: database, ...options});
    try { return use(store); } finally { store.close(); }
  };
  main(() => {});
  queue(() => {});

  const seed = (key = 'own', text = `nota ${key}`) => main(store => (store.execute(scope, 'observe',
    {source_ref: `fixture:${key}`, observed_at: OBSERVED, text, idempotency_key: key}) as {record_id: string}).record_id);
  const propose = (operation: 'observe' | 'revoke', input: Json, options: Json = {}, owner = scope) =>
    queue(store => store.create(owner, operation, input), options);
  const shown = (id: string) => queue(store => store.show(id));

  const argv = (verb: string, extra: string[], options: {scopePath?: string; database?: string} = {}) =>
    ['proposals', verb, options.scopePath ?? scopePath, options.database ?? database, proposals, ...extra];
  const cli = (verb: string, extra: string[] = [], options: {scopePath?: string; database?: string; env?: Json; hook?: boolean} = {}) =>
    spawnSync(process.execPath, [...NODE_FLAGS, ...(options.hook ? ['--import', './tests/support/accept_hook.ts'] : []),
      'src/cli.ts', ...argv(verb, extra, options)], {cwd: root, encoding: 'utf8', env: {...process.env, ...options.env}, timeout: HANG_MS});
  // The same, without waiting: for two commands at once.
  type Ended = {status: number | null; signal: NodeJS.Signals | null; stdout: string; stderr: string};
  const launch = (verb: string, extra: string[] = [], options: {env?: Json; hook?: boolean} = {}) => new Promise<Ended>(resolve => {
    const child = spawn(process.execPath, [...NODE_FLAGS, ...(options.hook ? ['--import', './tests/support/accept_hook.ts'] : []),
      'src/cli.ts', ...argv(verb, extra)], {cwd: root, env: {...process.env, ...options.env}, timeout: HANG_MS});
    let stdout = '', stderr = '';
    child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk; });
    child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
    child.on('close', (status, signal) => resolve({status, signal, stdout, stderr}));
  });

  const records = () => main(store => (store.execute(scope, 'export', {}) as {records: Json[]}).records);
  return {dir, database, proposals, scopePath, scopeFile, main, queue, seed, propose, shown, cli, launch, records};
}
