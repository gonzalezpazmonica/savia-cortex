import { HANG_MS } from './support/hang.ts';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

// Review of PR 81 (P2 blocking): the scripts that revoke records must not write the withdrawal
// mirror under the caller's HOME/XDG state when run on their own (CORTEX_STATE_DIR not set).
function cleanEnv(home: string): NodeJS.ProcessEnv {
  const env = {...process.env, HOME: home, XDG_STATE_HOME: join(home, 'xdg')};
  delete env.CORTEX_STATE_DIR;
  return env;
}
function leftovers(home: string) { return readdirSync(home, {recursive: true}).map(String); }
const FLAGS = ['--disable-warning=ExperimentalWarning', '--experimental-strip-types'];

for (const [name, args] of [
  ['scripts/probe_fts5_transactions.ts', [] as string[]],
  ['scripts/sc006_scenario.ts', ['WORK']],
] as const) {
  test(`${name} keeps the withdrawal mirror out of HOME/XDG`, t => {
    const home = mkdtempSync(join(tmpdir(), 'cortex-home-'));
    const work = mkdtempSync(join(tmpdir(), 'cortex-work-'));
    t.after(() => { rmSync(home, {recursive: true, force: true}); rmSync(work, {recursive: true, force: true}); });
    const run = spawnSync(process.execPath, [...FLAGS, name, ...args.map(a => a === 'WORK' ? work : a)],
      {encoding: 'utf8', env: cleanEnv(home), timeout: HANG_MS});
    assert.ifError(run.error);
    // P2-3: an empty HOME proves nothing if the script died before revoking anything.
    assert.equal(run.status, 0, run.stderr);
    if (name.endsWith('sc006_scenario.ts')) assert.equal(JSON.parse(run.stdout).result, 'PASS');
    assert.deepEqual(leftovers(home), []);
  });
}
