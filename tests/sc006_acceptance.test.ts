import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { homedir, tmpdir, userInfo } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { CLI_TIMEOUT_MS } from '../scripts/sc006_limits.ts';

// Runs the whole SC-006 operator walk-through once, as another host would,
// and checks the evidence receipt step by step.

// The scenario bounds every CLI command it runs (CLI_TIMEOUT_MS in
// scripts/sc006_scenario.ts), so a hung command becomes a FAIL step with evidence.
// The outer guard only has to outlast those bounded commands, which run one after
// another; a fixed figure below their sum fires on a loaded host with nothing hung.
const MAX_CLI_COMMANDS = 32;
test('SC-006 scenario walks the CLI end to end and emits a reproducible receipt', t => {
  const dir = mkdtempSync(join(tmpdir(), 'cortex-sc006-'));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  const run = spawnSync(process.execPath, [
    '--disable-warning=ExperimentalWarning', '--experimental-strip-types',
    'scripts/sc006_scenario.ts', dir,
  ], {encoding: 'utf8', timeout: CLI_TIMEOUT_MS * MAX_CLI_COMMANDS});
  assert.ifError(run.error);
  assert.equal(run.stderr, '');
  const receipt = JSON.parse(run.stdout);
  const failed = receipt.steps.filter((step: {status: string}) => step.status === 'FAIL');
  assert.deepEqual(failed, [], 'failing steps');
  assert.equal(run.status, 0);
  assert.equal(receipt.result, 'PASS');
  // Keeps the outer guard honest if the scenario grows.
  const commands = receipt.steps.flatMap((step: {commands: unknown[]}) => step.commands);
  assert.ok(commands.length <= MAX_CLI_COMMANDS, `${commands.length} CLI commands exceed the outer guard`);

  // AC6: the evidence names where and how it ran, without anything local.
  assert.equal(receipt.scenario, 'SC-006');
  assert.match(receipt.commit, /^([0-9a-f]{40}|unknown)$/);
  assert.equal(receipt.os, process.platform);
  assert.equal(receipt.arch, process.arch);
  assert.equal(receipt.node, process.version);
  assert.ok(receipt.install_steps.length > 0);
  assert.ok(receipt.fixtures.observation.text);
  const text = run.stdout;
  // HOME is the temporary one of the suite; the account's own home is the one that must not leak.
  for (const local of new Set([dir, realpathSync(dir), homedir(), userInfo().homedir])) {
    assert.equal(text.includes(local), false, 'receipt leaks a local path');
  }

  const steps = new Map<string, any>(receipt.steps.map((step: any) => [step.id, step]));
  const ids = ['observe_two_namespaces', 'search_each_scope', 'duplicate_ingest',
    'revoke_from_foreign_scope', 'revoke_stale_version', 'revoke_valid',
    'competing_stale_revocation', 'restart', 'index_rebuild', 'export',
    'restore_into_empty', 'restore_damaged_bundle'];
  assert.deepEqual(receipt.steps.map((step: any) => step.id), ids);
  for (const step of receipt.steps) {
    assert.ok(step.commands.length > 0 || step.status === 'NOT_RUN', step.id);
    for (const command of step.commands) assert.match(command.argv, /^node .* src\/cli\.ts \w+ \$WORK\//);
    assert.ok(step.ac.length > 0, step.id);
  }

  // AC2: identical text in two namespaces, each scope sees only its own record and count.
  const observed = steps.get('observe_two_namespaces').observed;
  assert.notEqual(observed.alpha.record_id, observed.beta.record_id);
  const search = steps.get('search_each_scope').observed;
  for (const scope of ['alpha', 'beta']) {
    assert.deepEqual(search[scope].hits.map((hit: any) => hit.record_id), [observed[scope].record_id]);
    assert.equal(search[scope].truncated, false);
  }
  // AC3: duplicate ingestion is one durable record with the original receipt.
  const duplicate = steps.get('duplicate_ingest').observed;
  assert.deepEqual(duplicate.replay, observed.alpha);
  assert.equal(duplicate.alpha_records, 1);
  // AC2: unauthorized revoke changes zero records.
  const foreign = steps.get('revoke_from_foreign_scope').observed;
  assert.deepEqual(foreign.revoke, {exit: 1, error: 'NOT_FOUND'});
  assert.equal(foreign.alpha_unchanged, true);
  assert.equal(foreign.beta_unchanged, true);
  // AC3: stale and competing revocations create no extra version.
  assert.deepEqual(steps.get('revoke_stale_version').observed.revoke, {exit: 1, error: 'STALE_VERSION'});
  assert.equal(steps.get('revoke_stale_version').observed.alpha_version, 1);
  const valid = steps.get('revoke_valid').observed;
  assert.equal(valid.revoke.version, 2);
  assert.equal(valid.revoke.record_id, observed.alpha.record_id);
  assert.equal(valid.alpha_hits, 0);
  assert.equal(valid.beta_hits, 1);
  const competing = steps.get('competing_stale_revocation').observed;
  assert.deepEqual(competing.revoke, {exit: 1, error: 'STALE_VERSION'});
  assert.equal(competing.alpha_version, 2);
  // AC4: after a fresh process the revoked record stays out of ordinary results.
  const restart = steps.get('restart').observed;
  assert.equal(restart.alpha_hits, 0);
  assert.equal(restart.record.version, 2);
  assert.equal(restart.record.text, null);
  // AC4: the index is deleted and rebuilt from the store; the step really ran and checked the effect.
  const rebuild = steps.get('index_rebuild');
  assert.equal(rebuild.status, 'PASS');
  assert.equal(rebuild.reason, undefined);
  assert.ok(rebuild.commands.length >= 4, 'rebuild step must search before and after');
  assert.deepEqual(rebuild.observed.indexes_before, {alpha: 0, beta: 1});
  assert.deepEqual(rebuild.observed.indexes_after_delete, {alpha: null, beta: null});
  assert.deepEqual(rebuild.observed.indexes_after_rebuild, {alpha: 0, beta: 1});
  assert.equal(rebuild.observed.same_results, true);
  assert.equal(rebuild.observed.alpha_hits, 0);
  assert.deepEqual(rebuild.observed.beta_hit_ids, [observed.beta.record_id]);
  assert.equal(receipt.steps.some((step: {status: string}) => step.status === 'NOT_RUN'), false);
  // AC5: export and restore preserve source refs, versions and revocation.
  const exported = steps.get('export').observed;
  assert.equal(exported.records, 1);
  assert.equal(exported.record_hashes, 1);
  assert.equal(exported.record.source_ref, receipt.fixtures.observation.source_ref);
  assert.equal(exported.record.version, 2);
  const restored = steps.get('restore_into_empty').observed;
  assert.deepEqual(restored.restore, {restored: 1});
  assert.equal(restored.export_matches_source, true);
  assert.equal(restored.alpha_hits, 0);
  // AC5: a damaged bundle leaves the target empty.
  const damaged = steps.get('restore_damaged_bundle').observed;
  for (const variant of ['altered_source_ref', 'resurrected_text']) {
    assert.deepEqual(damaged[variant].restore, {exit: 1, error: 'INVALID_BUNDLE'});
    assert.equal(damaged[variant].target_records, 0);
  }
});
