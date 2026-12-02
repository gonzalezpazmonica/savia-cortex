import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { test } from 'node:test';

// Exercises scripts/probe_vaults.py against a synthetic Vaults CLI written by
// the test itself. No real Vaults build, network or model is involved.

const SENTINEL_NAME = 'CORTEX_PROBE_VAULTS_SENTINEL';
const SENTINEL_VALUE = 'synthetic-caller-secret-7f3a';
const ALLOWED_ENV = ['HOME', 'PATH', 'SAVIA_SEARCH_CACHE', 'XDG_CACHE_HOME'];

type Mode = 'correct' | 'mixed' | 'stale' | 'fail' | 'format';
type Call = {args: string[], env: Record<string, string>};

const FAKE = String.raw`
const fs = require('node:fs');
const path = require('node:path');
const config = JSON.parse(process.argv[2]);
const args = process.argv.slice(3);
fs.appendFileSync(config.log, JSON.stringify({args, env: process.env}) + '\n');
const directory = args[args.indexOf('--path') + 1];
const list = d => fs.readdirSync(d).filter(n => n.endsWith('.md')).map(n => ({path: n, score: 1}));
let hits = list(directory);
const parent = path.dirname(directory);
if (config.mode === 'mixed' && fs.existsSync(path.join(parent, 'first', 'first.md'))) {
  hits = fs.readdirSync(parent, {withFileTypes: true})
    .filter(e => e.isDirectory()).flatMap(e => list(path.join(parent, e.name)));
}
if (config.mode === 'stale' && path.basename(directory) === 'first' &&
    !hits.some(h => h.path === 'first.md')) hits.push({path: 'first.md', score: 1});
if (config.mode === 'format') { process.stdout.write(config.payload); process.exit(0); }
process.stdout.write(JSON.stringify(hits));
process.exit(config.mode === 'fail' ? 3 : 0);
`;

function requirePython() {
  const run = spawnSync('python3', ['--version'], {encoding: 'utf8'});
  if (run.error || run.status !== 0) {
    throw new Error('python3 must be on PATH to test scripts/probe_vaults.py: ' +
      (run.error ? run.error.message : 'exit ' + run.status));
  }
}

function probe(t: {after(fn: () => void): void}, mode: Mode, payload = '') {
  requirePython();
  const base = mkdtempSync(join(tmpdir(), 'cortex-probe-vaults-test-'));
  t.after(() => rmSync(base, {recursive: true, force: true}));
  const fake = join(base, 'fake-vaults.cjs');
  const log = join(base, 'calls.jsonl');
  writeFileSync(fake, FAKE);
  writeFileSync(log, '');
  const config = JSON.stringify({mode, payload, log});
  const run = spawnSync('python3', ['scripts/probe_vaults.py', process.execPath, fake, config], {
    encoding: 'utf8',
    env: {...process.env, TMPDIR: base, [SENTINEL_NAME]: SENTINEL_VALUE},
  });
  assert.ifError(run.error);
  const calls: Call[] = readFileSync(log, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l));
  const leftovers = readdirSync(base).filter(n => n.startsWith('cortex-vaults-probe-'));
  return {run, calls, base, leftovers};
}

test('a correct synthetic Vaults CLI passes with separate scopes and refreshed results', t => {
  const {run, calls, leftovers} = probe(t, 'correct');
  assert.equal(run.status, 0, run.stderr);
  assert.deepEqual(JSON.parse(run.stdout),
    {before: [['first.md'], ['second.md']], after: [[], ['second.md']]});
  assert.equal(calls.length, 4);
  assert.deepEqual(leftovers, [], 'probe temporary directory must be removed');
});

test('the CLI runs with only the isolated environment and never sees caller variables', t => {
  const {run, calls, base} = probe(t, 'correct');
  assert.equal(run.status, 0, run.stderr);
  assert.equal(calls.length, 4);
  const homes = new Set<string>();
  calls.forEach((call, index) => {
    const {env, args} = call;
    assert.equal(env[SENTINEL_NAME], undefined, 'caller sentinel leaked to the CLI');
    assert.ok(!JSON.stringify(env).includes(SENTINEL_VALUE), 'caller sentinel value leaked');
    assert.deepEqual(Object.keys(env).sort(), ALLOWED_ENV);
    assert.ok(env.HOME.startsWith(base + sep + 'cortex-vaults-probe-'), env.HOME);
    assert.equal(env.XDG_CACHE_HOME, join(env.HOME, 'cache'));
    assert.equal(env.SAVIA_SEARCH_CACHE, join(env.HOME, 'search-cache'));
    assert.deepEqual(args,
      ['search', 'readiness', '--path', join(env.HOME, index % 2 ? 'second' : 'first'), '--json']);
    homes.add(env.HOME);
  });
  assert.equal(homes.size, 1, 'all queries share the same isolated cache');
});

test('a CLI that mixes scopes fails the probe even when results after withdrawal look right', t => {
  const {run} = probe(t, 'mixed');
  assert.equal(run.status, 1, run.stderr);
  assert.deepEqual(JSON.parse(run.stdout), {
    before: [['first.md', 'second.md'], ['first.md', 'second.md']],
    after: [[], ['second.md']],
  });
});

test('a CLI with a stale cache after withdrawal fails the probe', t => {
  const {run} = probe(t, 'stale');
  assert.equal(run.status, 1, run.stderr);
  assert.deepEqual(JSON.parse(run.stdout),
    {before: [['first.md'], ['second.md']], after: [['first.md'], ['second.md']]});
});

test('a CLI that exits non-zero fails even when its output looks correct', t => {
  const {run, calls} = probe(t, 'fail');
  assert.equal(run.status, 1);
  assert.equal(run.stdout, '');
  assert.match(run.stderr, /CalledProcessError/);
  assert.match(run.stderr, /non-zero exit status 3/);
  assert.equal(calls.length, 1, 'probe stops at the first failing query');
});

for (const [name, payload] of [
  ['an object instead of a list', '{"path": "first.md"}'],
  ['a hit that is not an object', '["first.md"]'],
  ['a hit without path', '[{"title": "first.md"}]'],
  ['a hit whose path is not a string', '[{"path": 1}]'],
  ['a hit whose path is null', '[{"path": null}]'],
]) {
  test('unexpected JSON search format is rejected: ' + name, t => {
    const {run, calls, leftovers} = probe(t, 'format', payload);
    assert.equal(run.status, 1);
    assert.equal(run.stdout, '', 'no partial result is printed');
    assert.match(run.stderr, /ValueError: Unexpected Vaults JSON search format\n$/);
    assert.ok(!run.stderr.includes(payload), 'raw CLI output is not echoed');
    assert.ok(!run.stderr.includes(SENTINEL_VALUE));
    assert.equal(calls.length, 1);
    assert.deepEqual(leftovers, []);
  });
}
