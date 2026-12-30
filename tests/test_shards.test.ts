import { HANG_MS } from './support/hang.ts';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test, type TestContext } from 'node:test';
import { partition, testFiles, verify, type Report } from '../scripts/test_shards.ts';

// The suite runs in CI as several jobs (scripts/test_shards.ts). Nothing of it may be lost on the way:
// every test file in exactly one job, and the jobs together run what the whole suite runs.
const root = resolve(import.meta.dirname, '..');
const SHARDS = 4;

const names = (count: number) => Array.from({length: count}, (_, i) => `tests/f${String(i).padStart(3, '0')}.test.ts`);

test('every test file of the repository is in exactly one job', () => {
  const onDisk = readdirSync(join(root, 'tests'), {recursive: true, encoding: 'utf8'})
    .filter(name => /\.test\.[cm]?[jt]s$/.test(name)).map(name => `tests/${name}`).sort();
  assert.ok(onDisk.length > 200);
  assert.deepEqual(testFiles(root), onDisk);
  assert.deepEqual(partition(onDisk, SHARDS).flat().sort(), onDisk);
});

test('the parts depend only on the files there are, and a new one enters some job by itself', () => {
  const files = names(30);
  assert.deepEqual(partition(files.toReversed(), SHARDS), partition(files, SHARDS));
  const more = [...files, 'tests/new_thing.test.ts'];
  assert.equal(partition(more, SHARDS).filter(part => part.includes('tests/new_thing.test.ts')).length, 1);
  assert.deepEqual(partition(more, SHARDS).flat().sort(), more.toSorted());
  assert.ok(partition(files, SHARDS).every(part => part.length > 0));
});

// What the jobs of one runtime report when all went well.
function reports(files: string[], runtime = 'v22.23.3'): Report[] {
  return partition(files, SHARDS).map((part, i) => ({runtime, shard: i + 1, shards: SHARDS, exit: 0,
    total: part.length * 3, failed: 0, files: Object.fromEntries(part.map(file => [file, 3]))}));
}

test('the reports of a run in which every file ran once are accepted', () => {
  const files = names(30);
  assert.deepEqual(verify(files, [...reports(files), ...reports(files, 'v22.16.0')], 2), []);
});

test('what a job drops, repeats or does not count is said', () => {
  const files = names(30);
  const broken = (change: (all: Report[]) => void, runtimes = 1) => {
    const all = reports(files);
    change(all);
    return verify(files, all, runtimes).join('\n');
  };
  const first = () => Object.keys(reports(files)[0].files)[0];
  assert.match(broken(all => all.splice(1, 1)), /job 2 of 4 .*no report/);
  assert.match(broken(all => { delete all[0].files[first()]; all[0].total -= 3; }), new RegExp(`${first()}.*no job`));
  assert.match(broken(all => { all[1].files[first()] = 3; all[1].total += 3; }), new RegExp(`${first()}.*2 jobs`));
  assert.match(broken(all => { all[0].total += 1; }), /job 1 .*counts/);
  assert.match(broken(all => { all[0].failed = 1; }), /job 1 .*failed/);
  assert.match(broken(all => { all[0].exit = 1; }), /job 1 .*failed/);
  assert.match(broken(all => { all[0].files['tests/gone.test.ts'] = 1; all[0].total += 1; }), /gone\.test\.ts.*not a test file/);
  assert.match(broken(() => {}, 2), /1 runtime.*2/);
  const fewer = [...reports(files), ...reports(files, 'v22.16.0')];
  fewer[SHARDS].files[Object.keys(fewer[SHARDS].files)[0]] = 2;
  fewer[SHARDS].total -= 1;
  assert.match(verify(files, fewer, 2).join('\n'), /2 tests with v22\.16\.0 and 3 with v22\.23\.3/);
});

// The whole tool on a repository of its own: the jobs run what `npm test` runs and their counts add up to it.
function miniature(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'cortex-shards-'));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  mkdirSync(join(dir, 'tests', 'support'), {recursive: true});
  writeFileSync(join(dir, 'tests', 'support', 'state_dir.ts'), '');
  writeFileSync(join(dir, 'package.json'), JSON.stringify({type: 'module', scripts:
    {test: 'node --experimental-strip-types --import ./tests/support/state_dir.ts --test tests/*.test.ts'}}));
  for (const [i, extra] of [1, 2, 3].entries()) {
    writeFileSync(join(dir, 'tests', `f${i}.test.ts`), `import { test } from 'node:test';
test('outer', async t => { for (let i = 0; i < ${extra}; i++) await t.test('inner ' + i, () => {}); });
test('left out', {skip: true}, () => {});\n`);
  }
  const env: NodeJS.ProcessEnv = {...process.env};
  delete env.NODE_TEST_CONTEXT;
  const node = (args: string[]) => spawnSync(process.execPath,
    ['--disable-warning=ExperimentalWarning', '--experimental-strip-types', ...args], {cwd: dir, env, encoding: 'utf8', timeout: HANG_MS});
  const tool = (...args: string[]) => node([join(root, 'scripts', 'test_shards.ts'), ...args]);
  return {dir, node, tool};
}

test('the jobs of a repository run as many tests as its whole suite, and the check says so', t => {
  const {dir, node, tool} = miniature(t);
  const whole = node(['--test', '--test-reporter=tap', 'tests/f0.test.ts', 'tests/f1.test.ts', 'tests/f2.test.ts']);
  const total = Number(/^# tests (\d+)$/m.exec(whole.stdout)?.[1]);
  assert.equal(total, 12);
  for (const shard of [1, 2]) {
    const run = tool('run', `${shard}/2`, '--report', join(dir, 'reports', `${shard}.json`));
    assert.equal(run.status, 0, run.stdout + run.stderr);
    assert.match(run.stdout, /^# tests \d+$/m, 'the usual output is still there');
  }
  const check = tool('check', join(dir, 'reports'), '--runtimes', '1');
  assert.equal(check.status, 0, check.stdout + check.stderr);
  assert.match(check.stdout, new RegExp(`\\b${total} tests\\b`));
  rmSync(join(dir, 'reports', '2.json'));
  const lost = tool('check', join(dir, 'reports'), '--runtimes', '1');
  assert.equal(lost.status, 1, lost.stdout + lost.stderr);
  assert.match(lost.stderr, /no report/);
});

test('a job with a failing test fails and reports it', t => {
  const {dir, tool} = miniature(t);
  writeFileSync(join(dir, 'tests', 'f0.test.ts'), "import { test } from 'node:test';\ntest('no', () => { throw new Error('no'); });\n");
  const run = tool('run', '1/1', '--report', join(dir, 'one.json'));
  assert.equal(run.status, 1, run.stdout + run.stderr);
  assert.equal((JSON.parse(readFileSync(join(dir, 'one.json'), 'utf8')) as Report).failed, 1);
});

test('check without reports looks at the partition alone', t => {
  const {tool, dir} = miniature(t);
  assert.equal(tool('check').status, 0);
  mkdirSync(join(dir, 'tests', 'deeper'));
  writeFileSync(join(dir, 'tests', 'deeper', 'hidden.test.ts'), '');
  const check = tool('check');
  assert.equal(check.status, 1, check.stdout);
  assert.match(check.stderr, /deeper\/hidden\.test\.ts.*npm test/);
});
