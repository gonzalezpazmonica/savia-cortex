// SC-006 acceptance scenario: walks the operator workflow through the CLI,
// one process per command, and prints a single JSON evidence receipt (AC6).
//
// Usage: node --disable-warning=ExperimentalWarning --experimental-strip-types \
//          scripts/sc006_scenario.ts <empty-directory>
// Exit status: 0 when every executed step passes, 1 otherwise, 2 on bad usage.
// The receipt names files as $WORK/<name>; it never contains the directory,
// home path or user name of the host, and runtime identifiers (UUIDs,
// clock times, hashes) are replaced by stable labels so two hosts at the same
// commit produce the same steps.
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir, userInfo } from 'node:os';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { indexTable } from '../src/fts.ts';
import { CLI_TIMEOUT_MS } from './sc006_limits.ts';

type Dict = Record<string, any>;
type Command = { argv: string; stdin: unknown; exit: number | null; stdout: unknown; stderr: unknown };
type Step = {
  id: string; ac: string[]; description: string; commands: Command[];
  expected: string; observed: Dict; status: 'PASS' | 'FAIL' | 'NOT_RUN';
  failures?: string[]; reason?: string;
};

const NODE_FLAGS = ['--disable-warning=ExperimentalWarning', '--experimental-strip-types'];
const root = dirname(dirname(fileURLToPath(import.meta.url)));
const work = process.argv[2];
if (process.argv.length !== 3 || !work || !existsSync(work) || readdirSync(work).length !== 0) {
  process.stderr.write('Usage: sc006_scenario.ts <existing empty directory>\n');
  process.exit(2);
}

// The withdrawal mirror goes to a private temporary state directory, never to the caller's HOME/XDG.
const stateDir = mkdtempSync(join(tmpdir(), 'cortex-script-state-'));
process.env.CORTEX_STATE_DIR = stateDir;
process.on('exit', () => rmSync(stateDir, {recursive: true, force: true}));

const fixtures = {
  scopes: {
    alpha: {principal: 'operator', namespace: 'alpha'},
    beta: {principal: 'operator', namespace: 'beta'},
  },
  observation: {
    source_ref: 'fixture:sc006/observation-1', observed_at: '2026-11-28T12:00:00Z',
    text: 'Synthetic release readiness note for the SC-006 scenario.',
    idempotency_key: 'sc006-observe-1',
  },
  query: {query: 'RELEASE READINESS', limit: 1},
  revoke_reason: 'synthetic withdrawal',
};
for (const [name, scope] of Object.entries(fixtures.scopes)) {
  writeFileSync(join(work, `scope-${name}.json`), JSON.stringify(scope));
}

function cli(operation: string, scope: 'alpha' | 'beta', database: string, input: unknown, log: Command[]) {
  const args = [operation, `scope-${scope}.json`, database];
  const run = spawnSync(process.execPath, [...NODE_FLAGS, join(root, 'src', 'cli.ts'),
    ...args.slice(0, 1), ...args.slice(1).map(file => join(work, file))],
  {cwd: root, encoding: 'utf8', input: JSON.stringify(input), timeout: CLI_TIMEOUT_MS});
  const parse = (text: string | null) => {
    if (!text) return null;
    try { return JSON.parse(text); } catch { return {unparsed: text.slice(0, 200)}; }
  };
  const result = {
    argv: ['node', ...NODE_FLAGS, 'src/cli.ts', operation, ...args.slice(1).map(file => `$WORK/${file}`)].join(' '),
    stdin: input, exit: run.status, stdout: parse(run.stdout), stderr: parse(run.stderr),
  };
  log.push(result);
  return result;
}

const steps: Step[] = [];
function step(id: string, ac: string[], description: string, expected: string,
  body: (log: Command[], check: (ok: boolean, message: string) => void) => Dict) {
  const commands: Command[] = [];
  const failures: string[] = [];
  let observed: Dict = {};
  try {
    observed = body(commands, (ok, message) => { if (!ok) failures.push(message); });
  } catch (error) {
    failures.push(`step aborted: ${error instanceof Error ? error.message : String(error)}`);
  }
  steps.push({id, ac, description, commands, expected, observed,
    status: failures.length ? 'FAIL' : 'PASS', ...(failures.length ? {failures} : {})});
}
const ok = (run: Command) => run.exit === 0 ? run.stdout as Dict : null;
const failure = (run: Command) => ({exit: run.exit, error: (run.stderr as Dict | null)?.error ?? null});
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const exportOf = (scope: 'alpha' | 'beta', database: string, log: Command[]) =>
  ok(cli('export', scope, database, {}, log));

const obs = fixtures.observation;
const ids: Dict = {};
step('observe_two_namespaces', ['AC2'], 'Observe identical text in namespaces alpha and beta.',
  'both succeed at version 1 with distinct record ids', (log, check) => {
    for (const scope of ['alpha', 'beta'] as const) {
      ids[scope] = ok(cli('observe', scope, 'cortex.db', obs, log));
      check(ids[scope]?.version === 1, `${scope} observe did not return version 1`);
    }
    check(!!ids.alpha && ids.alpha.record_id !== ids.beta?.record_id, 'record ids are not distinct');
    return {alpha: ids.alpha, beta: ids.beta};
  });

step('search_each_scope', ['AC2'], 'Search the same query from each scope with limit 1.',
  'each scope sees exactly its own record and no truncation', (log, check) => {
    const observed: Dict = {};
    for (const scope of ['alpha', 'beta'] as const) {
      const result = observed[scope] = ok(cli('search', scope, 'cortex.db', fixtures.query, log));
      check(same(result?.hits.map((hit: Dict) => hit.record_id), [ids[scope]?.record_id]),
        `${scope} hits are not exactly its own record`);
      check(result?.truncated === false, `${scope} search reports hidden matches`);
    }
    return observed;
  });

step('duplicate_ingest', ['AC3'], 'Replay the alpha observation with the same idempotency key.',
  'the original receipt is returned and alpha holds one record', (log, check) => {
    const replay = ok(cli('observe', 'alpha', 'cortex.db', obs, log));
    check(same(replay, ids.alpha), 'replay did not return the original receipt');
    const alpha_records = exportOf('alpha', 'cortex.db', log)?.records.length;
    check(alpha_records === 1, 'duplicate ingestion did not leave one durable record');
    return {replay, alpha_records};
  });

const revoke = (expected_version: number, key: string) => ({
  record_id: ids.alpha?.record_id, expected_version, reason: fixtures.revoke_reason, idempotency_key: key,
});
step('revoke_from_foreign_scope', ['AC2'], 'Revoke the alpha record from the beta scope.',
  'NOT_FOUND and both namespaces export unchanged', (log, check) => {
    const before = {alpha: exportOf('alpha', 'cortex.db', log), beta: exportOf('beta', 'cortex.db', log)};
    const run = failure(cli('revoke', 'beta', 'cortex.db', revoke(1, 'sc006-revoke-foreign'), log));
    check(same(run, {exit: 1, error: 'NOT_FOUND'}), 'foreign revoke was not NOT_FOUND');
    const alpha_unchanged = !!before.alpha && same(exportOf('alpha', 'cortex.db', log), before.alpha);
    const beta_unchanged = !!before.beta && same(exportOf('beta', 'cortex.db', log), before.beta);
    check(alpha_unchanged && beta_unchanged, 'foreign revoke changed records');
    return {revoke: run, alpha_unchanged, beta_unchanged};
  });

const alphaVersion = (log: Command[]) => exportOf('alpha', 'cortex.db', log)?.records[0]?.version;
step('revoke_stale_version', ['AC3'], 'Revoke alpha with an expected version that is not current.',
  'STALE_VERSION and the record stays at version 1', (log, check) => {
    const run = failure(cli('revoke', 'alpha', 'cortex.db', revoke(2, 'sc006-revoke-stale'), log));
    check(same(run, {exit: 1, error: 'STALE_VERSION'}), 'stale revoke was not STALE_VERSION');
    const alpha_version = alphaVersion(log);
    check(alpha_version === 1, 'stale revoke changed the version');
    return {revoke: run, alpha_version};
  });

step('revoke_valid', ['AC4'], 'Revoke alpha at its current version.',
  'version 2; alpha search empty; beta still finds its record', (log, check) => {
    const run = ok(cli('revoke', 'alpha', 'cortex.db', revoke(1, 'sc006-revoke-valid'), log));
    check(run?.version === 2 && run?.record_id === ids.alpha?.record_id, 'revoke did not produce version 2');
    const alpha_hits = ok(cli('search', 'alpha', 'cortex.db', fixtures.query, log))?.hits.length;
    const beta_hits = ok(cli('search', 'beta', 'cortex.db', fixtures.query, log))?.hits.length;
    check(alpha_hits === 0, 'revoked record still visible');
    check(beta_hits === 1, 'revoking alpha affected beta');
    return {revoke: run, alpha_hits, beta_hits};
  });

step('competing_stale_revocation', ['AC3'], 'A competing revoke still expecting version 1 under a new key.',
  'STALE_VERSION and no extra version', (log, check) => {
    const run = failure(cli('revoke', 'alpha', 'cortex.db', revoke(1, 'sc006-revoke-competing'), log));
    check(same(run, {exit: 1, error: 'STALE_VERSION'}), 'competing revoke was not STALE_VERSION');
    const alpha_version = alphaVersion(log);
    check(alpha_version === 2, 'competing revoke created another version');
    return {revoke: run, alpha_version};
  });

step('restart', ['AC4'], 'Fresh processes reopen the database file after revocation.',
  'no ordinary hits; the record persists at version 2 without text', (log, check) => {
    const alpha_hits = ok(cli('search', 'alpha', 'cortex.db', {...fixtures.query, limit: 50}, log))?.hits.length;
    const record = exportOf('alpha', 'cortex.db', log)?.records[0];
    check(alpha_hits === 0, 'revoked record visible after restart');
    check(record?.version === 2 && record?.text === null && record?.withdrawn_at !== null,
      'revocation not durable after restart');
    return {alpha_hits, record};
  });

step('index_rebuild', ['AC4'], 'Delete the search indexes, then rebuild them from the store.',
  'same results after the rebuild; revoked record absent; namespaces still filtered', (log, check) => {
    const scopes = ['alpha', 'beta'] as const;
    const searchAll = () => Object.fromEntries(scopes.map(scope =>
      [scope, ok(cli('search', scope, 'cortex.db', {...fixtures.query, limit: 50}, log))]));
    const indexRows = (db: DatabaseSync) => Object.fromEntries(scopes.map(scope => {
      const table = indexTable(db, scope);
      return [scope, table ? Number((db.prepare(`SELECT count(*) AS c FROM ${table}`).get() as Dict).c) : null];
    }));
    const onDatabase = <T>(use: (db: DatabaseSync) => T): T => {
      const db = new DatabaseSync(join(work, 'cortex.db'));
      try { return use(db); } finally { db.close(); }
    };
    const before = searchAll();
    const indexes_before = onDatabase(indexRows);
    const indexes_after_delete = onDatabase(db => {
      for (const scope of scopes) {
        const table = indexTable(db, scope);
        if (table) db.exec(`DROP TABLE ${table}`);
      }
      return indexRows(db);
    });
    // The next write open of the store rebuilds every missing index from records.
    const after = searchAll();
    const indexes_after_rebuild = onDatabase(indexRows);
    const same_results = same(before, after);
    const alpha_hits = after.alpha?.hits.length;
    const beta_hit_ids = after.beta?.hits.map((hit: Dict) => hit.record_id);
    check(same(indexes_before, {alpha: 0, beta: 1}), 'indexes before the delete are not alpha 0 and beta 1');
    check(same(indexes_after_delete, {alpha: null, beta: null}), 'the indexes were not deleted');
    check(same(indexes_after_rebuild, {alpha: 0, beta: 1}), 'the indexes were not rebuilt from the store');
    check(same_results, 'searches differ after the rebuild');
    check(alpha_hits === 0, 'revoked record visible after the rebuild');
    check(same(beta_hit_ids, [ids.beta?.record_id]), 'beta does not see exactly its own record after the rebuild');
    return {indexes_before, indexes_after_delete, indexes_after_rebuild, same_results, alpha_hits, beta_hit_ids};
  });

let bundle: Dict | null = null;
step('export', ['AC5'], 'Export the alpha namespace.',
  'one versioned record with its hash, source reference and revocation', (log, check) => {
    bundle = exportOf('alpha', 'cortex.db', log);
    const record = bundle?.records[0];
    check(bundle?.schema_version === 3 && bundle?.namespace === 'alpha', 'unexpected bundle header');
    check(bundle?.records.length === 1 && bundle?.record_hashes.length === 1, 'unexpected bundle size');
    check(record?.source_ref === obs.source_ref, 'source reference lost');
    check(record?.version === 2 && record?.withdrawn_at !== null, 'revocation state lost');
    return {records: bundle?.records.length, record_hashes: bundle?.record_hashes.length, record};
  });

step('restore_into_empty', ['AC5'], 'Restore the bundle into a new, empty database.',
  'one record restored; re-export equals the bundle; no ordinary hits', (log, check) => {
    // SC-007 A5: restore needs the ledger of the source and the retained watermark.
    copyFileSync(join(work, 'cortex.db.withdrawn'), join(work, 'restored.db.withdrawn'));
    process.env.CORTEX_WITHDRAWAL_WATERMARK = String(bundle?.watermark);
    const restore = ok(cli('restore', 'alpha', 'restored.db', bundle, log));
    check(same(restore, {restored: 1}), 'restore did not report one record');
    const export_matches_source = !!bundle && same(exportOf('alpha', 'restored.db', log), bundle);
    check(export_matches_source, 'restored export differs from the bundle');
    const alpha_hits = ok(cli('search', 'alpha', 'restored.db', fixtures.query, log))?.hits.length;
    check(alpha_hits === 0, 'restore exposed the revoked record');
    return {restore, export_matches_source, alpha_hits,
      carried_ledger: 'cortex.db.withdrawn -> restored.db.withdrawn', required_watermark: bundle?.watermark};
  });

step('restore_damaged_bundle', ['AC5'], 'Restore damaged bundles into empty databases.',
  'INVALID_BUNDLE and the target stays empty', (log, check) => {
    const observed: Dict = {};
    const variants: [string, (b: Dict) => void][] = [
      ['altered_source_ref', b => { b.records[0].source_ref = 'fixture:sc006/altered'; }],
      ['resurrected_text', b => {
        Object.assign(b.records[0], {version: 1, text: obs.text, withdrawn_at: null});
      }],
    ];
    for (const [name, damage] of variants) {
      const damaged = structuredClone(bundle) as Dict;
      damage(damaged);
      const database = `damaged-${name}.db`;
      const restore = failure(cli('restore', 'alpha', database, damaged, log));
      const target_records = exportOf('alpha', database, log)?.records.length;
      check(same(restore, {exit: 1, error: 'INVALID_BUNDLE'}), `${name} was not rejected`);
      check(target_records === 0, `${name} left data in the target`);
      observed[name] = {restore, target_records};
    }
    return observed;
  });

function git(...args: string[]) {
  const run = spawnSync('git', ['-C', root, ...args], {encoding: 'utf8'});
  return run.status === 0 ? run.stdout.trim() : null;
}
const commit = git('rev-parse', 'HEAD');
const status = commit ? git('status', '--porcelain', '--untracked-files=no') : null;
const sqlite = new DatabaseSync(':memory:');
const sqlite_version = String(sqlite.prepare('SELECT sqlite_version() AS v').get()?.v);
sqlite.close();

// Replace per-run values with labels in first-seen order.
const labels = new Map<string, string>();
const label = (kind: string, value: string) => {
  if (!labels.has(value)) labels.set(value, `<${kind}-${[...labels.values()].filter(v => v.startsWith(`<${kind}-`)).length + 1}>`);
  return labels.get(value)!;
};
const fixed = new Set([obs.observed_at, '2026-11-28T12:00:00.000Z']);
const normalize = (value: unknown): unknown => {
  if (typeof value === 'string') {
    if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(value)) return label('uuid', value);
    if (/^[0-9a-f]{64}$/.test(value)) return label('sha256', value);
    if (/^\d+:[0-9a-f]{64}$/.test(value)) return label('watermark', value);
    if (/^\d{4}-\d\d-\d\dT[\d:.]+Z$/.test(value) && !fixed.has(value)) return label('time', value);
    return value;
  }
  if (Array.isArray(value)) return value.map(normalize);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, normalize(v)]));
  }
  return value;
};

const failed = steps.some(entry => entry.status === 'FAIL');
const receipt = {
  scenario: 'SC-006', receipt_version: 1,
  commit: commit ?? 'unknown', worktree_clean: status === null ? null : status === '',
  os: process.platform, arch: process.arch, node: process.version, sqlite: sqlite_version,
  install_steps: ['git clone https://github.com/gonzalezpazmonica/savia-cortex.git', 'cd savia-cortex',
    'git checkout <commit>', 'npm ci --ignore-scripts'],
  run: 'mkdir <empty-dir> && node --disable-warning=ExperimentalWarning --experimental-strip-types ' +
    'scripts/sc006_scenario.ts <empty-dir> > sc006-receipt.json',
  not_covered: [
    'AC1: this scenario does not deny the network itself; wrap it in an offline sandbox for that claim.',
    'AC6: an architecture counts as verified only by a receipt produced on it.',
  ],
  fixtures,
  steps: normalize(steps),
  result: failed ? 'FAIL' : 'PASS',
};

const text = JSON.stringify(receipt, null, 2);
const local = [work, realpathSync(work), root, homedir(), userInfo().homedir].filter(path => path.length > 1);
if (local.some(path => text.includes(path))) {
  process.stderr.write('Receipt would contain a local path; refusing to print it.\n');
  process.exit(1);
}
process.stdout.write(text + '\n');
process.exitCode = failed ? 1 : 0;
