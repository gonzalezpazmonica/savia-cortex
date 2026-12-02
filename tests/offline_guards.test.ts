import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { accessSync, constants, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { test, type TestContext } from 'node:test';

// These checks run on hosts that forbid user and network namespaces, so they
// prove only that scripts/test_offline.sh fails closed and that the scenario it
// runs keeps passing. Real offline evidence still needs a host with namespaces.

const script = 'scripts/test_offline.sh';
const unavailable = 'Offline verification requires Linux and util-linux unshare.\n';

function locate(name: string): string {
  for (const dir of (process.env.PATH ?? '').split(delimiter)) {
    if (!dir) continue;
    const candidate = join(dir, name);
    try {
      accessSync(candidate, constants.X_OK);
      return candidate;
    } catch {}
  }
  assert.fail(`offline guard tests need ${name} on PATH; install it instead of skipping these checks`);
}

const bash = locate('bash');

type Fakes = Record<string, string>;

// Builds a PATH holding only the named tools: real ones through thin wrappers,
// fake ones as bash scripts. A marker file records every call to node.
function sandbox(t: TestContext, real: string[], fakes: Fakes) {
  const dir = mkdtempSync(join(tmpdir(), 'cortex-offline-guard-'));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  const bin = join(dir, 'bin');
  mkdirSync(bin);
  const marker = join(dir, 'node-called');
  const tools: Fakes = {...fakes};
  for (const name of real) tools[name] ??= `exec ${JSON.stringify(locate(name))} "$@"\n`;
  tools.node ??= `printf '%s\\n' "$*" >> ${JSON.stringify(marker)}\nexec ${JSON.stringify(process.execPath)} "$@"\n`;
  for (const [name, body] of Object.entries(tools)) {
    writeFileSync(join(bin, name), `#!${bash}\n${body}`, {mode: 0o755});
  }
  const run = spawnSync(bash, [script], {encoding: 'utf8', env: {PATH: bin, HOME: dir, TMPDIR: dir}});
  assert.ifError(run.error);
  return {...run, nodeCalled: existsSync(marker)};
}

const coreTools = ['bash', 'readlink', 'uname'];

test('offline check refuses to run without unshare on PATH', t => {
  const run = sandbox(t, coreTools, {});
  assert.equal(run.status, 2, run.stderr);
  assert.equal(run.stderr, unavailable);
  assert.equal(run.stdout, '');
  assert.equal(run.nodeCalled, false);
});

test('offline check refuses to run outside Linux', t => {
  const run = sandbox(t, coreTools, {
    uname: 'echo Darwin\n',
    unshare: 'echo "unshare must not run" >&2\nexit 97\n',
  });
  assert.equal(run.status, 2, run.stderr);
  assert.equal(run.stderr, unavailable);
  assert.equal(run.stdout, '');
  assert.equal(run.nodeCalled, false);
});

test('offline check fails when unshare does not create a new network namespace', t => {
  // Drops every unshare option and runs the inner command in the host namespace,
  // as a permissive wrapper or a misconfigured host would.
  const run = sandbox(t, coreTools, {
    unshare: 'while (($#)) && [[ $1 != -- ]]; do shift; done\nshift\nexec "$@"\n',
  });
  assert.equal(run.status, 1, run.stderr);
  assert.equal(run.stderr, 'Offline verification failed to enter a new network namespace.\n');
  assert.doesNotMatch(run.stdout, /Runtime verification/);
  assert.equal(run.stdout, '');
  assert.equal(run.nodeCalled, false);
});

test('offline store scenario passes and removes its working directory', t => {
  const dir = mkdtempSync(join(tmpdir(), 'cortex-offline-scenario-'));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  const run = spawnSync(process.execPath, ['--experimental-strip-types', 'tests/offline_smoke.ts'], {
    encoding: 'utf8', env: {...process.env, TMPDIR: dir},
  });
  assert.ifError(run.error);
  assert.equal(run.status, 0, run.stderr);
  assert.equal(run.stdout, 'Offline store scenario passed\n');
  assert.deepEqual(readdirSync(dir).filter(name => name.startsWith('cortex-offline-')), []);
});
