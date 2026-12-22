import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { accessSync, constants, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { test, type TestContext } from 'node:test';

// scripts/test_g2_acceptance.sh is the S8 run: the tests of S1 to S4, then the
// real-client scenario, all inside a new network namespace with only loopback.
// Hosts may forbid namespaces, so unshare, readlink and node are bash fakes here:
// these tests prove the script's guards and its order, not a real namespace.

const script = 'scripts/test_g2_acceptance.sh';
const unavailable = 'Offline verification requires Linux and util-linux unshare.\n';
const noNamespace = 'Offline verification failed to enter a new network namespace.\n';
const extraInterface = 'Offline verification found an unexpected network interface.\n';

function locate(name: string): string {
  for (const dir of (process.env.PATH ?? '').split(delimiter)) {
    if (!dir) continue;
    const candidate = join(dir, name);
    try {
      accessSync(candidate, constants.X_OK);
      return candidate;
    } catch {}
  }
  assert.fail(`acceptance script tests need ${name} on PATH`);
}
const bash = locate('bash');

// The guard in the script reads the real /proc/self/net/dev of the namespace, with no override.
// Runs that must get past the guard therefore need a real namespace: unshare is a wrapper that
// enters one (without --map-current-user, which many hosts deny) and the test skips if the host
// forbids it. The interface check itself is tested on fixture files, as a function.
const guard = 'scripts/g2_net_guard.sh';
const realUnshare = locate('unshare');
const realReadlink = locate('readlink');
const hostAllowsNamespace = spawnSync(realUnshare, ['--user', '--net', '--', 'true']).status === 0;
const enterReal = 'args=(); for a in "$@"; do [[ $a == --map-current-user ]] || args+=("$a"); done\nexec ' + JSON.stringify(realUnshare) + ' "${args[@]}"\n';
const needsNamespace = hostAllowsNamespace ? {} : {skip: 'host forbids user and network namespaces'};
const realTools = {unshare: enterReal, readlink: `exec ${JSON.stringify(realReadlink)} "$@"\n`};

const header = 'Inter-|   Receive\n face |bytes    packets\n';
const loopback = '    lo:       0       0\n';
const passthrough = 'while (($#)) && [[ $1 != -- ]]; do shift; done\nshift\nexec "$@"\n';
// readlink answers "host" once and "isolated" afterwards: unshare "moved" the process.
const movingReadlink = 'n=$(cat "$FAKE_DIR/readlinks" 2>/dev/null || echo 0)\necho $((n+1)) > "$FAKE_DIR/readlinks"\necho "net:[$((n+1))]"\n';

function sandbox(t: TestContext, fakes: Record<string, string>) {
  const dir = mkdtempSync(join(tmpdir(), 'cortex-g2-accept-'));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  const bin = join(dir, 'bin');
  mkdirSync(bin);
  const calls = join(dir, 'node-calls');
  const tools: Record<string, string> = {
    bash: `exec ${JSON.stringify(bash)} "$@"\n`,
    uname: 'echo Linux\n',
    true: 'exit 0\n',
    cat: `exec ${JSON.stringify(locate('cat'))} "$@"\n`,
    readlink: movingReadlink,
    unshare: passthrough,
    node: `printf '%s\\n' "$*" >> "$FAKE_DIR/node-calls"\n`,
    ...fakes,
  };
  for (const [name, body] of Object.entries(tools)) writeFileSync(join(bin, name), `#!${bash}\n${body}`, {mode: 0o755});
  const run = spawnSync(bash, [script], {
    encoding: 'utf8', env: {PATH: bin, HOME: dir, TMPDIR: dir, FAKE_DIR: dir},
  });
  assert.ifError(run.error);
  const nodeCalls = existsSync(calls) ? readFileSync(calls, 'utf8').trim().split('\n').filter(call => call !== '--version') : [];
  return {...run, nodeCalls};
}

test('without unshare the run stops with status 2 and starts no test', t => {
  const run = sandbox(t, {uname: 'echo Darwin\n', unshare: 'exit 97\n'});
  assert.equal(run.status, 2, run.stderr);
  assert.equal(run.stderr, unavailable);
  assert.deepEqual(run.nodeCalls, []);
});

test('when unshare keeps the host network namespace, nothing runs', t => {
  const run = sandbox(t, {readlink: 'echo "net:[1]"\n'});
  assert.equal(run.status, 1, run.stderr);
  assert.equal(run.stderr, noNamespace);
  assert.deepEqual(run.nodeCalls, []);
});

function check(t: TestContext, devFile: string | null) {
  const dir = mkdtempSync(join(tmpdir(), 'cortex-g2-guard-'));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  const file = join(dir, 'net-dev');
  if (devFile !== null) writeFileSync(file, devFile);
  const run = spawnSync(bash, ['-c', 'source "$1" && cortex_check_interfaces "$2"', 'check', guard, file], {encoding: 'utf8'});
  assert.ifError(run.error);
  return run;
}

test('the interface check accepts a list with loopback only', t => {
  const run = check(t, header + loopback);
  assert.equal(run.status, 0, run.stderr);
  assert.equal(run.stderr, '');
});

test('the interface check rejects any interface besides loopback', t => {
  for (const extra of ['  eth0:       0       0\n', 'wlan0: 1 2\n', ' lo1:       0       0\n']) {
    const run = check(t, header + loopback + extra);
    assert.equal(run.status, 1, `${extra}: ${run.stderr}`);
    assert.equal(run.stderr, extraInterface, extra);
  }
});

test('the interface check fails closed on a list with no loopback or one that cannot be read', t => {
  const none = check(t, header);
  assert.equal(none.status, 1);
  assert.equal(none.stderr, 'Offline verification found no loopback interface.\n');
  assert.notEqual(check(t, null).status, 0);
});

test('the script has no override of the interface list and always reads the real one', () => {
  const text = readFileSync(script, 'utf8');
  assert.doesNotMatch(text, /CORTEX_NET_DEV/);
  assert.match(text, /cortex_check_interfaces \/proc\/self\/net\/dev/);
  const withEnv = spawnSync(bash, ['-c', 'grep -c CORTEX_NET_DEV "$1" "$2" || true', 'x', script, guard], {encoding: 'utf8'});
  assert.doesNotMatch(withEnv.stdout, /:[1-9]/);
});

test('slice tests of S1 to S4 run in order, then the real-client scenario, all with the experimental strip flag', needsNamespace, t => {
  const run = sandbox(t, realTools);
  assert.equal(run.status, 0, run.stderr);
  const files = run.nodeCalls.map(call => call.split(' ').filter(arg => arg.startsWith('tests/')));
  assert.equal(files.length, 5, run.nodeCalls.join('\n'));
  for (const call of run.nodeCalls) assert.match(call, /^--experimental-strip-types --import \.\/tests\/support\/state_dir\.ts --test /);
  assert.deepEqual(files[0], ['tests/mcp_independent_client.test.ts', 'tests/mcp_capability_surface.test.ts', 'tests/mcp_stdout_hygiene.test.ts']);
  assert.deepEqual(files[1], ['tests/mcp_limits.test.ts', 'tests/mcp_cancellation.test.ts', 'tests/mcp_disconnect.test.ts']);
  assert.deepEqual(files[2], ['tests/mcp_envelope.test.ts', 'tests/mcp_error_table.test.ts']);
  assert.deepEqual(files[3], ['tests/mcp_get.test.ts']);
  assert.deepEqual(files[4], ['tests/mcp_real_client.test.ts']);
  for (const name of ['S1', 'S2', 'S3', 'S4']) assert.match(run.stdout, new RegExp(`slice ${name}\\b`));
  assert.match(run.stdout, /real-client scenario/);
  assert.match(run.stdout, /interfaces: lo only/);
});

test('a failing slice stops the run: later slices and the real client do not start, and the status is not zero', needsNamespace, t => {
  const failSecond = 'printf \'%s\\n\' "$*" >> "$FAKE_DIR/node-calls"\n[[ "$*" == *mcp_limits* ]] && exit 1\nexit 0\n';
  const run = sandbox(t, {...realTools, node: failSecond});
  assert.notEqual(run.status, 0);
  assert.equal(run.nodeCalls.length, 2);
  assert.doesNotMatch(run.nodeCalls.join('\n'), /mcp_real_client|mcp_get/);
});

test('the namespace uses --map-current-user, and falls back to the unmapped one only when the host denies it, saying so', needsNamespace, t => {
  const log = 'echo "$*" >> "$FAKE_DIR/unshare-calls"\n' + enterReal;
  const mapped = sandbox(t, {...realTools, unshare: log});
  assert.equal(mapped.status, 0, mapped.stderr);
  assert.match(mapped.stdout, /--map-current-user/);
  const denyMap = 'echo "$*" >> "$FAKE_DIR/unshare-calls"\n[[ "$*" == *--map-current-user* ]] && exit 1\n' + enterReal;
  const fallback = sandbox(t, {...realTools, unshare: denyMap});
  assert.equal(fallback.status, 0, fallback.stderr);
  assert.match(fallback.stdout, /uid map denied by this host; fallback: unshare --user --net/);
  const neither = sandbox(t, {unshare: 'exit 1\n'});
  assert.equal(neither.status, 2);
  assert.equal(neither.stderr, unavailable);
  assert.deepEqual(neither.nodeCalls, []);
});

test('the script names no network client and no package manager', () => {
  const text = readFileSync(script, 'utf8');
  assert.doesNotMatch(text, /\b(curl|wget|npm|npx|pip|apt|git clone)\b/);
});
