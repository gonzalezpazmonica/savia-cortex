// scripts/measure_check.ts takes away everything it created, however it ends, and nothing that it did not create.
// It is run here beside a stand-in for the CLI, which fails, waits or answers when told; the measure with the real
// one is in tests/check.test.ts.
import { HANG_MS, until } from './support/hang.ts';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { constants, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';

const SCRIPT = fileURLToPath(new URL('../scripts/measure_check.ts', import.meta.url));

// Writes what the real one does, a database and a state directory. At the step it is told, it then fails, waits for
// ever, or leaves a file of somebody else in a directory.
const STAND_IN = `import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
const [command, , database, flag] = process.argv.slice(2);
const {at, what, seen, into} = JSON.parse(process.env.STAND_IN!);
mkdirSync(process.env.CORTEX_STATE_DIR!, {recursive: true});
writeFileSync(join(process.env.CORTEX_STATE_DIR!, 'mirror'), 'invented');
writeFileSync(database, 'invented');
writeFileSync(database + '-journal', 'invented');
if ((flag ?? command) === at) {
  if (what === 'drop') writeFileSync(join(into, 'of-somebody-else'), 'kept');
  writeFileSync(seen, String(process.pid));
  if (what === 'fail') { process.stderr.write('invented failure'); process.exit(1); }
  if (what === 'wait') setInterval(() => {}, 1000);
}
console.log(JSON.stringify({healthy: true, notes: 4000}));
`;

function setup(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'cortex-measure-check-'));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  const copy = join(dir, 'copy', 'scripts', 'measure_check.ts');
  mkdirSync(dirname(copy), {recursive: true});
  mkdirSync(join(dir, 'copy', 'src'));
  copyFileSync(SCRIPT, copy);
  writeFileSync(join(dir, 'copy', 'package.json'), '{"type": "module"}');
  writeFileSync(join(dir, 'copy', 'src', 'cli.ts'), STAND_IN);
  // A temporary directory and a state directory of whoever runs it, to see that nothing is left in or taken from them.
  const temporary = join(dir, 'tmp'), state = join(dir, 'state'), work = join(dir, 'work');
  for (const made of [temporary, state, work]) mkdirSync(made);
  writeFileSync(join(state, 'key'), 'of the person');
  const seen = join(dir, 'seen');

  const start = (workdir: string, step: {at?: string; what?: 'fail' | 'wait' | 'drop'} = {}) => {
    const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', '--experimental-strip-types', copy, workdir],
      {stdio: ['ignore', 'pipe', 'pipe'], timeout: HANG_MS, killSignal: 'SIGKILL', env: {...process.env, TMPDIR: temporary,
        CORTEX_STATE_DIR: state, STAND_IN: JSON.stringify({...step, seen, into: workdir})}});
    let stderr = '';
    child.stderr.on('data', chunk => { stderr += chunk; });
    child.stdout.resume();
    const ended = once(child, 'exit').then(([code]) => ({code: code as number | null, stderr}));
    return {child, ended};
  };
  const untouched = () => {
    assert.deepEqual(readdirSync(temporary), [], 'nothing in the temporary directory');
    assert.deepEqual(readdirSync(state), ['key'], 'the state directory of the caller is as it was');
    assert.equal(readFileSync(join(state, 'key'), 'utf8'), 'of the person');
  };
  return {dir, work, seen, start, untouched};
}

const alive = (pid: number) => {
  try { process.kill(pid, 0); return true; } catch { return false; }
};

test('a measure that ends well leaves nothing of its own', async t => {
  const {work, start, untouched} = setup(t);
  const {code, stderr} = await start(work).ended;
  assert.equal(code, 0, stderr);
  assert.deepEqual(readdirSync(work), []);
  untouched();
});

for (const at of ['batch', 'check', '--repair-index']) {
  test(`a measure that fails at ${at} says so and leaves nothing of its own`, async t => {
    const {work, seen, start, untouched} = setup(t);
    const {code, stderr} = await start(work, {at, what: 'fail'}).ended;
    assert.ok(existsSync(seen), 'it got to that step');
    assert.equal(code, 1);
    assert.match(stderr, /invented failure/);
    assert.deepEqual(readdirSync(work), []);
    untouched();
  });
}

for (const [signal, at] of [['SIGINT', 'batch'], ['SIGTERM', 'check'], ['SIGHUP', '--repair-index'], ['SIGQUIT', 'check']] as const) {
  test(`a measure interrupted with ${signal} at ${at} leaves nothing of its own, nor its command running`, async t => {
    const {work, seen, start, untouched} = setup(t);
    const {child, ended} = start(work, {at, what: 'wait'});
    await until(() => existsSync(seen) && readFileSync(seen, 'utf8') !== '', `the command to be at ${at}`);
    const command = Number(readFileSync(seen, 'utf8'));
    t.after(() => { if (alive(command)) process.kill(command, 'SIGKILL'); });
    child.kill(signal);
    const {code, stderr} = await ended;
    assert.deepEqual(readdirSync(work), []);
    assert.ok(!alive(command), 'the command it had started has ended');
    assert.equal(code, 128 + constants.signals[signal], stderr);
    untouched();
  });
}

// What `| head` does. The second goes away while a command runs that would never end by itself.
for (const [when, step] of [['between two commands', {}], ['during a command', {at: 'check', what: 'wait'}]] as const) {
  test(`a measure whose reader goes away ${when} leaves nothing of its own, nor its command running`, async t => {
    const {work, seen, start, untouched} = setup(t);
    const {child, ended} = start(work, step);
    child.stdout.destroy();
    const command = () => existsSync(seen) ? Number(readFileSync(seen, 'utf8')) : 0;
    t.after(() => { if (command() && alive(command())) process.kill(command(), 'SIGKILL'); });
    const {code, stderr} = await ended;
    assert.deepEqual(readdirSync(work), []);
    assert.ok(!command() || !alive(command()), 'the command it had started has ended');
    assert.equal(code, 128 + constants.signals.SIGPIPE, stderr);
    assert.equal(stderr, '', 'it is not an error to tell');
    untouched();
  });
}

test('what was in the directory stays as it was, also under the names that the measure uses', async t => {
  const {work, start, untouched} = setup(t);
  mkdirSync(join(work, 'state'));
  const mine = ['scope.json', 'store.sqlite', join('state', 'key')];
  for (const file of mine) writeFileSync(join(work, file), 'of the person');
  const {code, stderr} = await start(work).ended;
  assert.equal(code, 0, stderr);
  for (const file of mine) assert.equal(readFileSync(join(work, file), 'utf8'), 'of the person', file);
  assert.deepEqual(readdirSync(work).sort(), ['scope.json', 'state', 'store.sqlite']);
  assert.deepEqual(readdirSync(join(work, 'state')), ['key']);
  untouched();
});

test('a directory that the measure had to create goes too, up to the first that was there', async t => {
  const {work, start, untouched} = setup(t);
  const {code, stderr} = await start(join(work, 'new', 'deeper')).ended;
  assert.equal(code, 0, stderr);
  assert.deepEqual(readdirSync(work), []);
  untouched();
});

test('a directory that the measure created stays if somebody else has put something in it', async t => {
  const {work, start, untouched} = setup(t);
  const made = join(work, 'new');
  const {code, stderr} = await start(made, {at: 'check', what: 'drop'}).ended;
  assert.equal(code, 0, stderr);
  assert.deepEqual(readdirSync(made), ['of-somebody-else']);
  assert.equal(readFileSync(join(made, 'of-somebody-else'), 'utf8'), 'kept');
  untouched();
});
