import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { accessSync, constants, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { test, type TestContext } from 'node:test';

// Kills the survivors of the mutation audit of scripts/test_offline.sh
// (docs/research/offline-guard-mutation-audit.md). This host forbids user and
// network namespaces, so unshare, readlink and node are replaced on PATH by
// small bash fakes. No test opens or closes a real network.

const script = 'scripts/test_offline.sh';
const readlinkError = 'readlink: synthetic failure\n';
const failReadlink = "echo 'readlink: synthetic failure' >&2; exit 1";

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

// Runs the guard with a PATH holding only real bash and uname plus the given
// fakes. Markers record calls to unshare (its argv, NUL-separated) and node.
function guard(t: TestContext, fakes: (dir: string) => Record<string, string>) {
  const dir = mkdtempSync(join(tmpdir(), 'cortex-offline-survivor-'));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  const bin = join(dir, 'bin');
  mkdirSync(bin);
  const unshareArgs = join(dir, 'unshare-args');
  const nodeMarker = join(dir, 'node-called');
  const tools: Record<string, string> = {
    bash: `exec ${JSON.stringify(bash)} "$@"\n`,
    uname: `exec ${JSON.stringify(locate('uname'))} "$@"\n`,
    node: `printf '%s\\n' "$*" >> ${JSON.stringify(nodeMarker)}\nexit 0\n`,
    ...fakes(dir),
  };
  tools.unshare = `printf '%s\\0' "$@" > ${JSON.stringify(unshareArgs)}\n${tools.unshare ?? 'exit 97\n'}`;
  for (const [name, body] of Object.entries(tools)) {
    writeFileSync(join(bin, name), `#!${bash}\n${body}`, {mode: 0o755});
  }
  const run = spawnSync(bash, [script], {encoding: 'utf8', env: {PATH: bin, HOME: dir, TMPDIR: dir}});
  assert.ifError(run.error);
  const argv = existsSync(unshareArgs) ? readFileSync(unshareArgs, 'utf8').split('\0').slice(0, -1) : undefined;
  return {...run, unshareArgv: argv, nodeCalled: existsSync(nodeMarker)};
}

// The options given to unshare before its `--` separator.
function unshareOptions(argv: string[] | undefined): string[] {
  assert.ok(argv, 'unshare must be called');
  const end = argv.indexOf('--');
  assert.notEqual(end, -1, `unshare argv has no -- separator: ${JSON.stringify(argv)}`);
  return argv.slice(0, end);
}

const realReadlink = () => ({readlink: `exec ${JSON.stringify(locate('readlink'))} "$@"\n`});

test('M01/M04: the guard stops when it cannot read the host network namespace', t => {
  const run = guard(t, () => ({readlink: `${failReadlink}\n`}));
  assert.notEqual(run.status, 0, run.stderr);
  assert.equal(run.stderr, readlinkError);
  assert.equal(run.stdout, '');
  assert.equal(run.unshareArgv, undefined, 'unshare must not run without the host namespace');
  assert.equal(run.nodeCalled, false);
});

test('M19: the guard stops when it cannot read the isolated network namespace', t => {
  // The first readlink (host side) succeeds, every later one (isolated side)
  // fails. unshare drops its options and runs the inner command directly.
  const run = guard(t, dir => {
    const calls = JSON.stringify(join(dir, 'readlink-calls'));
    return {
      readlink: `if [[ -e ${calls} ]]; then ${failReadlink}; fi\n` +
        `: > ${calls}\necho 'net:[4026531840]'\n`,
      unshare: 'while (($#)) && [[ $1 != -- ]]; do shift; done\nshift\nexec "$@"\n',
    };
  });
  assert.notEqual(run.status, 0, run.stderr);
  assert.equal(run.stderr, readlinkError);
  assert.equal(run.stdout, '');
  assert.equal(run.nodeCalled, false);
});

test('M13: the guard asks unshare for a new network namespace', t => {
  const options = unshareOptions(guard(t, realReadlink).unshareArgv);
  assert.ok(options.some(option => option === '--net' || option === '-n'),
    `unshare options lack --net: ${JSON.stringify(options)}`);
});

test('M15: the guard asks unshare for an unprivileged user namespace', t => {
  // --map-current-user and --map-root-user imply --user in util-linux unshare.
  const userOptions = ['--user', '-U', '--map-current-user', '-c', '--map-root-user', '-r'];
  const options = unshareOptions(guard(t, realReadlink).unshareArgv);
  assert.ok(options.some(option => userOptions.includes(option)),
    `unshare options lack a user namespace: ${JSON.stringify(options)}`);
});
