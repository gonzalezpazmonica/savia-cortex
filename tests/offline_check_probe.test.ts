import { HANG_MS } from './support/hang.ts';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';

// scripts/offline_check.sh must fail closed when the namespace probe
// (`unshare --user --net --map-current-user`) is unavailable, and must say so when
// it is asked to take the weaker strace path. A stub `unshare` that always fails
// stands in for a host that denies the mapped variant.

function stubbed(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'cortex-probe-'));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  writeFileSync(join(dir, 'unshare'), '#!/bin/sh\necho "unshare: stub denial" >&2\nexit 1\n');
  chmodSync(join(dir, 'unshare'), 0o755);
  return dir;
}

function check(dir: string, mode?: string) {
  const env: Record<string, string> = {...process.env as Record<string, string>, PATH: `${dir}:${process.env.PATH}`};
  delete env.CORTEX_OFFLINE_MODE;
  if (mode) env.CORTEX_OFFLINE_MODE = mode;
  return spawnSync('bash', ['scripts/offline_check.sh'], {encoding: 'utf8', env, timeout: HANG_MS});
}

test('auto mode fails closed when the namespace probe is denied, naming the probe and the opt-in', t => {
  const run = check(stubbed(t));
  assert.ifError(run.error);
  assert.equal(run.status, 2);
  assert.doesNotMatch(run.stdout + run.stderr, /PASS/);
  assert.doesNotMatch(run.stdout + run.stderr, /mode 2 \(strace\)/);
  assert.match(run.stderr, /unshare --user --net --map-current-user/);
  assert.match(run.stderr, /Nothing was run/);
  assert.match(run.stderr, /CORTEX_OFFLINE_MODE=strace/);
});

test('an explicit strace run says in its own output that the path is weaker than a namespace', t => {
  const strace = spawnSync('strace', ['-V'], {encoding: 'utf8'});
  if (strace.error || strace.status !== 0) { t.skip('strace is not installed'); return; }
  const run = check(stubbed(t), 'strace');
  assert.ifError(run.error);
  const output = run.stdout + run.stderr;
  if (run.status === 2) { t.skip('strace connect injection is not usable here'); return; }
  assert.equal(run.status, 0, output);
  assert.match(output, /WEAKER/);
  assert.match(output, /detected, not denied/);
  assert.match(output, /PASS \(weaker path\)/);
});
