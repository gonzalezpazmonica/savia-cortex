import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { test } from 'node:test';

// Kills the mutants of scripts/probe_vaults.py that survived the union of the
// main tests and the PR #23 probe test (docs/research/probe-vaults-mutation-audit.md).
// The Vaults CLI is a synthetic script written here. No real Vaults build,
// network or model is involved.

type Mode = 'lexical' | 'empty-object' | 'empty-stdout' | 'reverse-mixed' | 'duplicate';
type Call = {args: string[]};

// argv after the config: search <query> --path <dir> --json
const FAKE = String.raw`
const fs = require('node:fs');
const path = require('node:path');
const config = JSON.parse(process.argv[2]);
const args = process.argv.slice(3);
fs.appendFileSync(config.log, JSON.stringify({args}) + '\n');
if (config.mode === 'empty-object') { process.stdout.write('{}'); process.exit(0); }
if (config.mode === 'empty-stdout') process.exit(0);
const query = args[1].toLowerCase();
const directory = args[args.indexOf('--path') + 1];
const matches = d => fs.readdirSync(d).filter(n => n.endsWith('.md') &&
  fs.readFileSync(path.join(d, n), 'utf8').toLowerCase().includes(query));
let paths = matches(directory);
if (config.mode === 'reverse-mixed') {
  const parent = path.dirname(directory);
  paths = fs.readdirSync(parent, {withFileTypes: true}).filter(e => e.isDirectory())
    .flatMap(e => matches(path.join(parent, e.name))).sort().reverse();
}
if (config.mode === 'duplicate') paths = paths.flatMap(p => [p, p]);
process.stdout.write(JSON.stringify(paths.map(p => ({path: p, score: 1}))));
`;

function requirePython() {
  const run = spawnSync('python3', ['--version'], {encoding: 'utf8'});
  if (run.error || run.status !== 0) {
    throw new Error('python3 must be on PATH to test scripts/probe_vaults.py: ' +
      (run.error ? run.error.message : 'exit ' + run.status));
  }
}

// bareName: install the fake as an executable on the caller PATH and pass only
// its name, as in `python3 scripts/probe_vaults.py savia-vaults`.
function probe(t: {after(fn: () => void): void}, mode: Mode, bareName = false) {
  requirePython();
  const base = mkdtempSync(join(tmpdir(), 'cortex-probe-vaults-survivors-'));
  t.after(() => rmSync(base, {recursive: true, force: true}));
  const log = join(base, 'calls.jsonl');
  writeFileSync(log, '');
  const config = JSON.stringify({mode, log});
  let command: string[];
  let path = process.env.PATH ?? '';
  if (bareName) {
    const bin = join(base, 'bin');
    mkdirSync(bin);
    const executable = join(bin, 'cortex-fake-vaults');
    writeFileSync(executable, '#!' + process.execPath + '\n' + FAKE);
    chmodSync(executable, 0o755);
    command = ['cortex-fake-vaults'];
    path = bin + delimiter + path;
  } else {
    const fake = join(base, 'fake-vaults.cjs');
    writeFileSync(fake, FAKE);
    command = [process.execPath, fake];
  }
  const run = spawnSync('python3', ['scripts/probe_vaults.py', ...command, config], {
    encoding: 'utf8',
    env: {...process.env, PATH: path, TMPDIR: base},
  });
  assert.ifError(run.error);
  const calls: Call[] = readFileSync(log, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l));
  return {run, calls};
}

const PASS = {before: [['first.md'], ['second.md']], after: [[], ['second.md']]};

test('M12: a bare Vaults command name is resolved through the caller PATH', t => {
  const {run, calls} = probe(t, 'lexical', true);
  assert.equal(run.status, 0, run.stderr);
  assert.deepEqual(JSON.parse(run.stdout), PASS);
  assert.equal(calls.length, 4);
});

test('M16: a JSON object without keys is not accepted as an empty hit list', t => {
  const {run, calls} = probe(t, 'empty-object');
  assert.equal(run.status, 1);
  assert.equal(run.stdout, '', 'no result is printed');
  assert.match(run.stderr, /Unexpected Vaults JSON search format/);
  assert.equal(calls.length, 1, 'probe stops at the first query');
});

test('M22: empty CLI output is not accepted as an empty hit list', t => {
  const {run, calls} = probe(t, 'empty-stdout');
  assert.equal(run.status, 1);
  assert.equal(run.stdout, '', 'no result is printed');
  assert.equal(calls.length, 1, 'probe stops at the first query');
});

test('M23: observed hit paths are printed sorted, whatever order the CLI returns', t => {
  const {run} = probe(t, 'reverse-mixed');
  assert.equal(run.status, 1, run.stderr);
  assert.deepEqual(JSON.parse(run.stdout), {
    before: [['first.md', 'second.md'], ['first.md', 'second.md']],
    after: [['second.md'], ['second.md']],
  });
});

test('M24: duplicate hits are kept and fail the probe', t => {
  const {run} = probe(t, 'duplicate');
  assert.equal(run.status, 1, run.stderr);
  assert.deepEqual(JSON.parse(run.stdout), {
    before: [['first.md', 'first.md'], ['second.md', 'second.md']],
    after: [[], ['second.md', 'second.md']],
  });
});

test('M25: the probe refuses to run without a Vaults command', t => {
  requirePython();
  const run = spawnSync('python3', ['scripts/probe_vaults.py'], {encoding: 'utf8'});
  assert.ifError(run.error);
  assert.equal(run.status, 2, run.stderr);
  assert.equal(run.stdout, '');
  assert.match(run.stderr, /^usage: probe_vaults\.py/);
});

test('M26: both synthetic projections contain the query term of a lexical search', t => {
  const {run, calls} = probe(t, 'lexical');
  assert.equal(run.status, 0, run.stderr);
  assert.deepEqual(JSON.parse(run.stdout), PASS);
  assert.ok(calls.every(call => call.args[1] === 'readiness'), JSON.stringify(calls));
});
