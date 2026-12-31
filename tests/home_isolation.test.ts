// Whoever runs the suite has a home with a real memory in it: no test, and no script the suite or
// the measurements start, may look there (docs/specs/test-deadlines.md, "The home of the caller").
import { HANG_MS } from './support/hang.ts';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import { fakeRunner } from '../scripts/memory_value_runners.ts';
import { buildArms } from '../scripts/memory_value_arms.ts';
import { namedSet } from '../scripts/memory_value_tasks.ts';

const root = fileURLToPath(new URL('..', import.meta.url));
const FLAGS = ['--disable-warning=ExperimentalWarning', '--experimental-strip-types'];
const PRELOAD = ['--import', './tests/support/state_dir.ts'];

function temporary(t: TestContext, prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  return dir;
}

// Somebody who just runs the suite: a home of their own (a fake one) and no state directory chosen.
function caller(t: TestContext, extra: Record<string, string> = {}) {
  const home = temporary(t, 'cortex-caller-');
  const env: NodeJS.ProcessEnv = {...process.env, HOME: home};
  delete env.CORTEX_STATE_DIR;
  delete env.XDG_STATE_HOME;
  delete env.CORTEX_MCP_DEADLINE_MS;
  delete env.NODE_TEST_CONTEXT;
  return {home, env: {...env, ...extra}};
}

function node(args: string[], env: NodeJS.ProcessEnv) {
  const run = spawnSync(process.execPath, [...FLAGS, ...args], {cwd: root, env, encoding: 'utf8', timeout: HANG_MS});
  assert.ifError(run.error);
  assert.equal(run.status, 0, run.stdout + run.stderr);
}

type Child = {state: string; deadline: string | null; xdg: string | null; options: string | null};
function probe(t: TestContext, env: NodeJS.ProcessEnv) {
  const out = join(temporary(t, 'cortex-probe-'), 'probe.json');
  node([...PRELOAD, 'tests/support/isolation_probe.ts', out], env);
  return JSON.parse(readFileSync(out, 'utf8')) as {own: string; children: Record<string, Child>};
}

test('every child a test starts keeps its state where the test does, never in the home of the caller', t => {
  const {home, env} = caller(t);
  const {own, children} = probe(t, env);
  assert.ok(!own.startsWith(home), own);
  for (const [how, child] of Object.entries(children)) assert.equal(child.state, own, how);
  assert.deepEqual(readdirSync(home), []);
});

// A test that drops CORTEX_STATE_DIR from a child leaves it XDG_STATE_HOME: not the caller's either.
test('the state home of the caller does not reach the tests', t => {
  const {home, env} = caller(t);
  const {children} = probe(t, {...env, XDG_STATE_HOME: join(home, 'xdg')});
  for (const how of ['sdkBare', 'sdkOwnEnv', 'inherited']) {
    const {xdg} = children[how];
    assert.ok(xdg !== null && !xdg.startsWith(home), `${how}: ${xdg}`);
  }
});

test('a state directory chosen by the caller reaches the servers the SDK starts too', t => {
  const chosen = temporary(t, 'cortex-chosen-');
  const {home, env} = caller(t, {CORTEX_STATE_DIR: chosen});
  const {children} = probe(t, env);
  for (const how of ['sdkBare', 'sdkOwnEnv', 'inherited']) assert.equal(children[how].state, chosen, how);
  assert.ok(!children.homeAndPath.state.startsWith(home), children.homeAndPath.state);
});

test('a server a test starts has the call deadline at its maximum: no test loses to the clock', t => {
  const {children} = probe(t, caller(t).env);
  for (const how of ['sdkBare', 'sdkOwnEnv', 'inherited']) assert.equal(children[how].deadline, '60000', how);
});

// Node takes the types out of the sources with a WebAssembly module. Optimizing it costs each process more than
// running it, and the suite starts thousands.
test('every process a test starts is told not to optimize WebAssembly, after what the caller asks of Node', t => {
  const {children} = probe(t, caller(t, {NODE_OPTIONS: '--no-deprecation'}).env);
  for (const how of ['sdkBare', 'sdkOwnEnv', 'inherited']) {
    assert.match(String(children[how].options), /^--no-deprecation --import=file:\S+\/tests\/support\/cheap_start\.mjs$/, how);
  }
});

// Test files may share a state directory, when the caller chooses it: taking its key away breaks the others.
test('the tests that take the withdrawal key away do it in a state directory of their own', t => {
  for (const [file, name] of [
    ['tests/sc014_s6_proposals.test.ts', 'without the key, show says it could not check and accept fails closed'],
    ['tests/mcp_form.test.ts', 'C4: a check of withdrawals that cannot be made is not named, and reads as a text withdrawn before'],
  ]) {
    const chosen = temporary(t, 'cortex-chosen-');
    const run = spawnSync(process.execPath, [...FLAGS, ...PRELOAD, '--test', '--test-reporter=tap', `--test-name-pattern=^${name}$`, file],
      {cwd: root, env: caller(t, {CORTEX_STATE_DIR: chosen}).env, encoding: 'utf8', timeout: HANG_MS});
    assert.equal(run.status, 0, run.stdout + run.stderr);
    assert.match(run.stdout, /^# pass 1$/m, `${file}: the test ran`);
    assert.deepEqual(readdirSync(chosen), [], `${file}: the shared directory is not used`);
  }
});

// The same fact seen from the kernel: not one system call of the run names the state of the caller.
const traceable = spawnSync('strace', ['-f', '-e', 'trace=%file', '-o', '/dev/null', 'true']).status === 0;
test('a battery of tests with servers never even looks into the state of the caller',
  {skip: traceable ? false : 'strace cannot trace here'}, t => {
    const {home, env} = caller(t);
    const trace = join(temporary(t, 'cortex-trace-'), 'trace');
    const run = spawnSync('strace', ['-f', '-e', 'trace=%file', '-o', trace, process.execPath, ...FLAGS, ...PRELOAD,
      '--test', 'tests/mcp.test.ts'], {cwd: root, env, encoding: 'utf8', timeout: HANG_MS, maxBuffer: 1 << 26});
    assert.equal(run.status, 0, run.stdout + run.stderr);
    const looked = readFileSync(trace, 'utf8').split('\n').filter(line => line.includes(join(home, '.local')));
    assert.deepEqual(looked.slice(0, 5), []);
  });

test('the measurement run does not hand the home of the caller to its tests', t => {
  const bin = temporary(t, 'cortex-bin-');
  const seen = join(bin, 'seen');
  writeFileSync(join(bin, 'node'), '#!/bin/sh\nprintf "%s" "$HOME" > "$SEEN"\n', {mode: 0o755});
  const {home, env} = caller(t);
  const run = spawnSync('bash', ['scripts/measure_timings.sh'],
    {cwd: root, encoding: 'utf8', timeout: HANG_MS, env: {...env, SEEN: seen, PATH: `${bin}:${process.env.PATH}`}});
  assert.equal(run.status, 0, run.stderr);
  assert.ok(existsSync(seen), 'the script did not start node');
  const given = readFileSync(seen, 'utf8');
  assert.ok(given !== '' && !given.startsWith(home), given);
});

test('the offline smoke run on its own leaves the home of the caller empty', t => {
  const {home, env} = caller(t);
  node(['tests/offline_smoke.ts'], env);
  assert.deepEqual(readdirSync(home), []);
});

test('the Cortex arm of the memory measurement serves with the state of the experiment', async t => {
  const dir = temporary(t, 'cortex-arms-');
  const arms = buildArms(namedSet('calibracion'), join(dir, 'arms'));
  assert.deepEqual(arms.cortex!.env, {CORTEX_STATE_DIR: join(dir, 'arms', 'state')});
  // The runner hands it to the server it starts: a stand-in that only writes down what it received.
  const seen = join(dir, 'seen');
  const stand = {command: process.execPath, tools: [], env: {CORTEX_STATE_DIR: join(dir, 'chosen')},
    args: ['-e', `require('node:fs').writeFileSync(${JSON.stringify(seen)}, String(process.env.CORTEX_STATE_DIR))`]};
  await assert.rejects(fakeRunner()({project: 'p', attribute: 'a'} as never, stand));
  assert.equal(readFileSync(seen, 'utf8'), join(dir, 'chosen'));
});
