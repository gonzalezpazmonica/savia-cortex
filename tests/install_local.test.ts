import { HANG_MS } from './support/hang.ts';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, isAbsolute, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const nodeDir = dirname(process.execPath);
const files = ['scope.json', 'cortex.sqlite', 'mcp.json'];

function run(cwd: string, args: string[], env: Record<string, string> = {}, input = '') {
  const result = spawnSync('bash', args, {
    cwd, input, encoding: 'utf8', timeout: HANG_MS,
    env: {...process.env, ...env, PATH: `${env.PATH ?? nodeDir}${delimiter}${process.env.PATH ?? ''}`},
  });
  return {status: result.status, stdout: result.stdout, stderr: result.stderr};
}

function install(cwd: string, home: string, env: Record<string, string> = {}, principal = 'fixture') {
  return run(cwd, ['scripts/install_local.sh', '--home', home, '--principal', principal,
    '--namespace', 'synthetic'], env);
}

function cli(operation: string, home: string, input: unknown) {
  const result = spawnSync(process.execPath, [
    '--disable-warning=ExperimentalWarning', '--experimental-strip-types', join(root, 'src/cli.ts'),
    operation, join(home, 'scope.json'), join(home, 'cortex.sqlite'),
  ], {input: JSON.stringify(input), encoding: 'utf8', timeout: HANG_MS});
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout);
}

function snapshot(home: string) {
  return [home, ...files.map(name => join(home, name))].map(path => {
    const info = statSync(path);
    const digest = info.isFile() ? createHash('sha256').update(readFileSync(path)).digest('hex') : 'dir';
    return {path, mode: info.mode & 0o777, mtime: info.mtimeMs, digest};
  });
}

function workdir(t: {after: (fn: () => void) => void}) {
  const dir = mkdtempSync(join(tmpdir(), 'cortex-install-'));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  return dir;
}

test('install_local creates a private home, an initialized store and an MCP entry, and is idempotent',
  {timeout: HANG_MS}, t => {
    const home = join(workdir(t), 'home');
    const first = install(root, home);
    assert.equal(first.status, 0, first.stderr);

    assert.equal(statSync(home).mode & 0o777, 0o700);
    for (const name of files) assert.equal(statSync(join(home, name)).mode & 0o777, 0o600, name);
    assert.deepEqual(JSON.parse(readFileSync(join(home, 'scope.json'), 'utf8')),
      {principal: 'fixture', namespace: 'synthetic'});

    const server = JSON.parse(readFileSync(join(home, 'mcp.json'), 'utf8')).mcpServers['savia-cortex'];
    assert.equal(server.command, process.execPath);
    const paths = server.args.filter((arg: string) => !arg.startsWith('--'));
    assert.deepEqual(paths.map((path: string) => path.split('/').slice(-2).join('/')),
      ['src/mcp.ts', 'home/scope.json', 'home/cortex.sqlite']);
    for (const path of paths) assert.ok(isAbsolute(path) && existsSync(path), path);

    const command = first.stdout.trim();
    assert.ok(command.startsWith(`claude mcp add savia-cortex -- ${process.execPath} `), command);
    for (const path of paths) assert.ok(command.includes(path), path);

    assert.deepEqual(cli('search', home, {query: 'readiness', limit: 5}), {hits: [], truncated: false});
    const receipt = cli('observe', home, {
      source_ref: 'fixture:install', observed_at: '2026-11-30T12:00:00Z',
      text: 'release readiness', idempotency_key: 'install-1',
    });
    const found = cli('search', home, {query: 'readiness', limit: 5});
    assert.deepEqual(found.hits.map((hit: {record_id: string}) => hit.record_id), [receipt.record_id]);

    const before = snapshot(home);
    const again = install(root, home);
    assert.equal(again.status, 0, again.stderr);
    assert.match(again.stderr, /kept/i);
    assert.equal(again.stdout, first.stdout);
    assert.deepEqual(snapshot(home), before);

    const conflict = install(root, home, {}, 'someone-else');
    assert.notEqual(conflict.status, 0);
    assert.match(conflict.stderr, /scope\.json/);
    assert.deepEqual(snapshot(home), before);
  });

test('install_local runs npm ci only when node_modules is missing', {timeout: HANG_MS}, t => {
  const work = workdir(t);
  const repo = join(work, 'repo');
  mkdirSync(join(repo, 'scripts'), {recursive: true});
  for (const name of ['package.json', 'package-lock.json', 'src', 'scripts/install_local.sh']) {
    cpSync(join(root, name), join(repo, name), {recursive: true});
  }
  const bin = join(work, 'bin');
  mkdirSync(bin);
  writeFileSync(join(bin, 'npm'), '#!/bin/sh\necho "$*" >> "$NPM_LOG"\nmkdir node_modules\n');
  chmodSync(join(bin, 'npm'), 0o755);
  const env = {PATH: `${bin}${delimiter}${nodeDir}`, NPM_LOG: join(work, 'npm.log')};

  const first = install(repo, join(work, 'home'), env);
  assert.equal(first.status, 0, first.stderr);
  assert.match(readFileSync(env.NPM_LOG, 'utf8'), /^ci --ignore-scripts\b/);
  const second = install(repo, join(work, 'home2'), env);
  assert.equal(second.status, 0, second.stderr);
  assert.equal(readFileSync(env.NPM_LOG, 'utf8').trim().split('\n').length, 1);
});

test('install_local installs without development dependencies (the test-only MCP client stays out)',
  {timeout: HANG_MS}, t => {
    const work = workdir(t);
    const repo = join(work, 'repo');
    mkdirSync(join(repo, 'scripts'), {recursive: true});
    for (const name of ['package.json', 'package-lock.json', 'src', 'scripts/install_local.sh']) {
      cpSync(join(root, name), join(repo, name), {recursive: true});
    }
    const bin = join(work, 'bin');
    mkdirSync(bin);
    writeFileSync(join(bin, 'npm'), '#!/bin/sh\necho "$*" >> "$NPM_LOG"\nmkdir node_modules\n');
    chmodSync(join(bin, 'npm'), 0o755);
    const env = {PATH: `${bin}${delimiter}${nodeDir}`, NPM_LOG: join(work, 'npm.log')};
    const result = install(repo, join(work, 'home'), env);
    assert.equal(result.status, 0, result.stderr);
    assert.match(readFileSync(env.NPM_LOG, 'utf8'), /^ci .*--omit=dev\b/);
  });

test('install_local refuses a Node below engines or without FTS5 before creating anything',
  {timeout: HANG_MS}, t => {
    const work = workdir(t);
    const cases = [
      {env: {CORTEX_INSTALL_FAKE_NODE_VERSION: '22.0.0'}, message: /22\.0\.0.*engines/},
      {env: {CORTEX_INSTALL_FAKE_NO_FTS5: '1'}, message: /FTS5/},
    ];
    for (const [index, {env, message}] of cases.entries()) {
      const home = join(work, `home-${index}`);
      const result = install(root, home, env);
      assert.notEqual(result.status, 0);
      assert.equal(result.stdout, '');
      assert.match(result.stderr, message);
      assert.equal(existsSync(home), false);
    }
    const usage = run(root, ['scripts/install_local.sh', '--home', join(work, 'x')]);
    assert.equal(usage.status, 2);
    assert.match(usage.stderr, /Usage/);
  });

function fakeNode(work: string, body: string) {
  const bin = join(work, 'bin');
  mkdirSync(bin, {recursive: true});
  writeFileSync(join(bin, 'node'), `#!/bin/sh\nREAL_NODE='${process.execPath}'\n${body}\n`);
  chmodSync(join(bin, 'node'), 0o755);
  return bin;
}

test('install_local refuses a Node without TypeScript support before creating anything', {timeout: HANG_MS}, t => {
  const work = workdir(t);
  // Imitates a distribution build of Node 22 (ERR_NO_TYPESCRIPT): the version passes engines, FTS5 works, .ts files do not load.
  const bin = fakeNode(work, [
    'case "$*" in "-p process.execPath") echo "$0"; exit 0 ;; esac',
    'n=$#; while [ "$n" -gt 0 ]; do a=$1; shift; [ "$a" = --experimental-strip-types ] && a=--no-experimental-strip-types; set -- "$@" "$a"; n=$((n-1)); done',
    'exec "$REAL_NODE" "$@"',
  ].join('\n'));
  const home = join(work, 'home');
  const result = install(root, home, {PATH: `${bin}:${process.env.PATH}`});
  assert.equal(result.status, 1, result.stderr);
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /install_local: [^\n]*TypeScript[^\n]*official Node build/);
  assert.doesNotMatch(result.stderr, /\n\s+at /);
  assert.equal(existsSync(home), false);
});

test('install_local gives the engines message with a real old Node that rejects newer flags',
  {timeout: HANG_MS}, t => {
    const work = workdir(t);
    // Imitates Node 18.19 (Ubuntu 24.04 apt): it rejects options it does not know before running.
    const bin = fakeNode(work, [
      'for arg in "$@"; do case "$arg" in --disable-warning=*|--experimental-strip-types)',
      '  echo "node: bad option: $arg" >&2; exit 9 ;; esac; done',
      'case "$*" in "--version") echo v18.19.0; exit 0 ;;',
      '  "-p process.versions.node") echo 18.19.0; exit 0 ;;',
      '  "-p process.execPath") echo "$0"; exit 0 ;; esac',
      'exec "$REAL_NODE" "$@"',
    ].join('\n'));
    const home = join(work, 'home');
    const result = install(root, home, {PATH: bin});
    assert.notEqual(result.status, 0);
    assert.equal(result.stdout, '');
    const engines = (JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as
      {engines: {node: string}}).engines.node;
    assert.ok(result.stderr.includes(
      `Node 18.19.0 is below the engines requirement "${engines}"`), result.stderr);
    assert.equal(existsSync(home), false);
  });

test('install_local fails when the store step exits 0 without writing the files', {timeout: HANG_MS}, t => {
  const work = workdir(t);
  const bin = fakeNode(work, [
    'case "$*" in "-p process.execPath") echo "$0"; exit 0 ;; esac',
    'case "$*" in *--experimental-strip-types*--input-type=module*) exit 0 ;; esac',
    'exec "$REAL_NODE" "$@"',
  ].join('\n'));
  const home = join(work, 'home');
  const result = install(root, home, {PATH: bin});
  assert.notEqual(result.status, 0);
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /scope\.json/);
});

test('install_local validates the scope before creating the home directory', {timeout: HANG_MS}, t => {
  const home = join(workdir(t), 'home');
  const result = install(root, home, {}, 'p'.repeat(129));
  assert.equal(result.status, 2);
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /128 UTF-8 bytes/);
  assert.equal(existsSync(home), false);
});

test('install_local refuses an existing home readable by others instead of changing its mode',
  {timeout: HANG_MS}, t => {
    const home = join(workdir(t), 'shared');
    mkdirSync(home);
    chmodSync(home, 0o755);
    writeFileSync(join(home, 'other.txt'), 'unrelated\n');
    const result = install(root, home);
    assert.notEqual(result.status, 0);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /chmod 700/);
    assert.equal(statSync(home).mode & 0o777, 0o755);
    for (const name of files) assert.equal(existsSync(join(home, name)), false, name);
  });

test('install_local refuses a foreign mcp.json instead of overwriting it', {timeout: HANG_MS}, t => {
  const home = join(workdir(t), 'home');
  assert.equal(install(root, home).status, 0);
  const foreign = '{"mcpServers": {"mine": {"command": "x"}}}\n';
  writeFileSync(join(home, 'mcp.json'), foreign);
  const result = install(root, home);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /mcp\.json/);
  assert.equal(readFileSync(join(home, 'mcp.json'), 'utf8'), foreign);
});

test('install_local tightens files that already existed with a looser mode', {timeout: HANG_MS}, t => {
  const home = join(workdir(t), 'home');
  assert.equal(install(root, home).status, 0);
  for (const name of files) chmodSync(join(home, name), 0o644);
  const result = install(root, home);
  assert.equal(result.status, 0, result.stderr);
  for (const name of files) assert.equal(statSync(join(home, name)).mode & 0o777, 0o600, name);

  // A pre-existing empty store (not created by us) must also end up private.
  const home2 = join(workdir(t), 'home2');
  mkdirSync(home2, {mode: 0o700});
  writeFileSync(join(home2, 'cortex.sqlite'), '');
  chmodSync(join(home2, 'cortex.sqlite'), 0o644);
  assert.equal(install(root, home2).status, 0);
  assert.equal(statSync(join(home2, 'cortex.sqlite')).mode & 0o777, 0o600);
});

test('--proposals names the proposal store in mcp.json and in the printed command; off without it (SC-008, S7)', t => {
  const dir = mkdtempSync(join(tmpdir(), 'cortex-install-'));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  const home = join(dir, 'home');
  const result = run(root, ['scripts/install_local.sh', '--home', home, '--principal', 'fixture',
    '--namespace', 'synthetic', '--proposals']);
  assert.equal(result.status, 0, result.stderr);
  const {args} = JSON.parse(readFileSync(join(home, 'mcp.json'), 'utf8')).mcpServers['savia-cortex'];
  assert.deepEqual(args.slice(-2), ['--proposals', join(home, 'proposals.sqlite')]);
  assert.match(result.stdout, /--proposals \S*proposals\.sqlite\n$/);
  assert.match(result.stderr, /proposals list/);
  const plain = install(root, join(dir, 'plain'));
  assert.doesNotMatch(plain.stdout, /--proposals/);
});
