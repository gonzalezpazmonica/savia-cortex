import { HANG_MS } from './support/hang.ts';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import { test, type TestContext } from 'node:test';

// No test may write in the state directory of the person who runs it (withdrawal key and mirrors).
// HOME is always a fake one of ours, under the temporary directory: these tests never go near the real one.
const root = resolve(import.meta.dirname, '..');
const TYPES = ['--disable-warning=ExperimentalWarning', '--experimental-strip-types'];
const MESSAGE = /CORTEX_STATE_DIR is not set to a temporary directory/;
const usual = (home: string) => join(home, '.local', 'state', 'savia-cortex');

function setup(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'cortex-guard-'));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  // The fake home is outside what the runs below take for the temporary directory, as a real one is.
  const home = join(dir, 'home');
  const temporary = join(dir, 'tmp');
  mkdirSync(home);
  mkdirSync(temporary);
  const clean: NodeJS.ProcessEnv = {...process.env, HOME: home, TMPDIR: temporary};
  // Without NODE_TEST_CONTEXT the nested runner is one of its own, as when a person starts it.
  for (const name of ['NODE_TEST_CONTEXT', 'XDG_STATE_HOME', 'CORTEX_STATE_DIR']) delete clean[name];
  const run = (args: string[], env: NodeJS.ProcessEnv = {}) => {
    const result = spawnSync(process.execPath, [...TYPES, ...args],
      {cwd: root, env: {...clean, ...env}, encoding: 'utf8', timeout: HANG_MS});
    assert.ifError(result.error);
    return {status: result.status, output: result.stdout + result.stderr};
  };
  // A test that withdraws a note, which creates the key and the mirror, and reports the environment it saw.
  const file = join(dir, 'withdraws.test.ts');
  const report = join(dir, 'report.json');
  writeFileSync(file, `import { existsSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { Store } from ${JSON.stringify(join(root, 'src', 'store.ts'))};
test('withdraws', () => {
  const scope = {principal: 'p', namespace: 'ns'};
  const store = new Store(join(${JSON.stringify(dir)}, process.pid + '.db'));
  const {record_id} = store.execute(scope, 'observe', {idempotency_key: 'a', source_ref: 'fixture:a',
    observed_at: '2026-01-01T00:00:00Z', text: 'invented text'}) as {record_id: string};
  store.execute(scope, 'revoke', {idempotency_key: 'r', record_id, expected_version: 1, reason: 'x'});
  store.close();
  const state = process.env.CORTEX_STATE_DIR ?? '';
  writeFileSync(${JSON.stringify(report)}, JSON.stringify({state, home: homedir(),
    key: state !== '' && existsSync(join(state, 'withdrawal.key'))}));
});
`);
  return {home, temporary, file, run,
    report: () => JSON.parse(readFileSync(report, 'utf8')) as {state: string; home: string; key: boolean},
    started: () => existsSync(report),
    files: () => readdirSync(home, {recursive: true}).map(String)};
}

const VARIABLES: [string, (home: string) => NodeJS.ProcessEnv][] = [
  ['unset', () => ({})],
  ['empty', () => ({CORTEX_STATE_DIR: ''})],
  ['the default directory itself', home => ({CORTEX_STATE_DIR: usual(home) + '/'})],
];

for (const [name, env] of VARIABLES) {
  test(`node --test FILE with CORTEX_STATE_DIR ${name} fails at the start, says so and writes nothing`, t => {
    const s = setup(t);
    const {status, output} = s.run(['--test', s.file], env(s.home));
    assert.notEqual(status, 0, output);
    assert.match(output, MESSAGE);
    assert.match(output, /npm test/, 'it says what to run instead');
    assert.equal(s.started(), false, 'the test body never ran');
    assert.deepEqual(s.files(), []);
  });
}

test('real test files started by hand write nothing in the default directory, in process or through the CLI', t => {
  const s = setup(t);
  for (const file of ['tests/restore_bundle.test.ts', 'tests/cli_lost_response.test.ts']) {
    const {status, output} = s.run(['--test', file]);
    assert.notEqual(status, 0, output);
    assert.match(output, MESSAGE, file);
    assert.deepEqual(s.files(), [], file);
  }
});

// The example of the guide, whose store is in memory: it has no ledger, so reading the key is its only use of
// the state directory, and a failure to read a key is something the store lives with.
test('the example file of the contribution guide fails without --import, although its store is in memory', t => {
  const s = setup(t);
  const guide = readFileSync(join(root, 'CONTRIBUTING.md'), 'utf8');
  const file = /--import=\.\/tests\/support\/state_dir\.ts --test (tests\/\S+\.test\.ts)/.exec(guide)?.[1];
  assert.ok(file, 'the guide has an example');
  const {status, output} = s.run(['--test', file]);
  assert.notEqual(status, 0, output);
  assert.match(output, MESSAGE);
  assert.deepEqual(s.files(), []);
});

test('a test that only sees the CLI fail still shows which variable is missing', t => {
  const s = setup(t);
  const {status, output} = s.run(['--test', 'tests/sc009_cli.test.ts']);
  assert.notEqual(status, 0, output);
  assert.match(output, MESSAGE);
  assert.deepEqual(s.files(), []);
});

// Without --test Node does not say that it is a test, so the guard cannot act: the file isolates itself.
test('the test files that scripts/ starts with node alone pass and write nothing in the default directory', t => {
  const dir = join(root, 'scripts');
  const commands = new Map<string, string[]>();
  for (const name of readdirSync(dir).filter(file => file.endsWith('.sh'))) {
    for (const [, args] of readFileSync(join(dir, name), 'utf8').matchAll(/\bnode ((?:--\S+ (?:\.\S+ )?)*tests\/\S+\.ts)/g)) {
      // The ones with --test are in hermetic_state.test.ts.
      if (!/--test\b/.test(args)) commands.set(name, args.split(' '));
    }
  }
  assert.deepEqual([...commands.keys()].toSorted(), ['offline_check.sh', 'test_offline.sh']);
  for (const [name, args] of commands) {
    const s = setup(t);
    const {status, output} = s.run(args);
    assert.equal(status, 0, output);
    assert.deepEqual(s.files(), [], name);
    assert.deepEqual(readdirSync(s.temporary), [], `${name}: nothing is left behind`);
  }
});

test('node --test FILE runs when CORTEX_STATE_DIR names a temporary directory', t => {
  const s = setup(t);
  const state = join(s.temporary, 'mine');
  const {status, output} = s.run(['--test', s.file], {CORTEX_STATE_DIR: state});
  assert.equal(status, 0, output);
  assert.deepEqual(s.report(), {state, home: s.home, key: true});
});

// The command line is the one in package.json, with one file in place of the whole suite.
const script = (JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as {scripts: {test: string}}).scripts.test;
const npmTest = (file: string) => {
  const [node, ...args] = script.split(' ');
  assert.equal(node, 'node');
  assert.equal(args.pop(), 'tests/*.test.ts');
  return [...args, file];
};

const OUTSIDE = '/nonexistent/cortex-state';
for (const [name, env] of [['unset', {}], ['empty', {CORTEX_STATE_DIR: ''}],
  ['outside the temporary directory', {CORTEX_STATE_DIR: OUTSIDE}]] as [string, NodeJS.ProcessEnv][]) {
  test(`npm test with CORTEX_STATE_DIR ${name} uses its own temporary state and home, and removes them`, t => {
    const s = setup(t);
    const seen = new Set<string>();
    for (let i = 0; i < 2; i++) {
      const {status, output} = s.run(npmTest(s.file), env);
      assert.equal(status, 0, output);
      const {state, home, key} = s.report();
      assert.ok(key, 'the withdrawal key was made there');
      for (const dir of [state, home]) {
        assert.ok(!relative(s.temporary, dir).startsWith('..'), `${dir} is under the temporary directory`);
        assert.equal(existsSync(dir), false, `${dir} is removed at the end`);
      }
      seen.add(state);
    }
    assert.equal(seen.size, 2, 'each run has its own');
    assert.deepEqual(s.files(), []);
  });
}

test('npm test keeps a temporary CORTEX_STATE_DIR of the caller, but not the home', t => {
  const s = setup(t);
  const state = join(s.temporary, 'mine');
  const {status, output} = s.run(npmTest(s.file), {CORTEX_STATE_DIR: state});
  assert.equal(status, 0, output);
  const seen = s.report();
  assert.equal(seen.state, state);
  assert.ok(existsSync(join(state, 'withdrawal.key')), 'what the caller chose is not removed');
  assert.ok(!relative(s.temporary, seen.home).startsWith('..'), 'a child that only inherits HOME is isolated too');
  assert.deepEqual(s.files(), []);
});

test('outside a test run the default directory is still the one of the person', t => {
  const s = setup(t);
  const {status, output} = s.run(['--input-type=module', '-e',
    `import {stateDir} from ${JSON.stringify(join(root, 'src', 'marks.ts'))}; console.log(stateDir())`]);
  assert.equal(status, 0, output);
  assert.equal(output.trim(), usual(s.home));
});

test('the README says which CORTEX_STATE_DIR of the caller npm test keeps', () => {
  assert.match(readFileSync(join(root, 'README.md'), 'utf8'),
    /unless the caller already set a non-empty `CORTEX_STATE_DIR` under the temporary directory/);
});

test('the contribution guide says how to run tests without touching real data', () => {
  const guide = readFileSync(join(root, 'CONTRIBUTING.md'), 'utf8');
  const section = /^## Running tests\n([\s\S]*?)(?=^## )/m.exec(guide)?.[1] ?? '';
  assert.match(section, /`npm test`/);
  assert.match(section, /--import=\.\/tests\/support\/state_dir\.ts --test/);
  assert.match(section, /CORTEX_STATE_DIR/);
});
