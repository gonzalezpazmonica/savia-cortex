import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

// Each test kills a surviving mutant of src/cli.ts named in
// docs/research/cli-mutation-audit.md.

const USAGE = 'Usage: cortex <observe|search|find|revoke|export|restore|batch|status|export-set|restore-set> <scope.json> <database>\n';
const EIGHT_MIB = 8 * 1024 * 1024;

function workspace(t: {after: (fn: () => void) => void}, namespace = 'one') {
  const dir = mkdtempSync(join(tmpdir(), 'cortex-cli-survivors-'));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  const scope = join(dir, 'scope.json');
  writeFileSync(scope, JSON.stringify({principal: 'fixture', namespace}), 'utf8');
  return {dir, scope, database: join(dir, 'store')};
}

function cli(args: string[], input: string | Buffer = '') {
  const run = spawnSync(process.execPath, [
    '--disable-warning=ExperimentalWarning', '--experimental-strip-types', 'src/cli.ts', ...args
  ], {input, maxBuffer: 4 * EIGHT_MIB});
  assert.ifError(run.error);
  return {status: run.status, stdout: run.stdout.toString('utf8'), stderr: run.stderr.toString('utf8')};
}

const observation = (key: string) => JSON.stringify({source_ref: 'fixture:one',
  observed_at: '2026-11-28T12:00:00Z', text: 'synthetic survivor check', idempotency_key: key});

test('C14 C15: an empty scope or database argument prints usage and exits 2', t => {
  const {scope, database} = workspace(t);
  for (const args of [['export', '', database], ['export', scope, '']]) {
    const run = cli(args, '{}');
    assert.equal(run.status, 2, JSON.stringify(args));
    assert.equal(run.stdout, '');
    assert.equal(run.stderr, USAGE);
  }
  assert.equal(existsSync(database), false);
});

test('C19: the scope file is decoded as UTF-8', t => {
  const namespace = 'café-ñ-東京';
  const {scope, database} = workspace(t, namespace);
  assert.equal(cli(['observe', scope, database], observation('utf8-1')).status, 0);
  const run = cli(['export', scope, database], '{}');
  assert.equal(run.status, 0, run.stderr);
  const bundle = JSON.parse(run.stdout);
  assert.equal(bundle.namespace, namespace);
  assert.equal(bundle.records.length, 1);
});

test('C24 C25: each success prints exactly one compact JSON line on stdout', t => {
  const {scope, database} = workspace(t);
  for (const [operation, input] of [['observe', observation('line-1')], ['export', '{}'],
    ['search', JSON.stringify({query: 'survivor', limit: 5})]]) {
    const run = cli([operation, scope, database], input);
    assert.equal(run.status, 0, run.stderr);
    assert.equal(run.stderr, '');
    assert.equal(run.stdout, JSON.stringify(JSON.parse(run.stdout)) + '\n', operation);
  }
});

test('C22: rejected stdin never creates the database file', t => {
  const {scope, database} = workspace(t);
  for (const input of ['{"pad": ', Buffer.from([0x7b, 0x22, 0xff, 0x22, 0x7d]),
    '{}' + ' '.repeat(EIGHT_MIB)]) {
    const run = cli(['observe', scope, database], input);
    assert.equal(run.status, 1);
    assert.match(run.stderr, /^\{"error":"(INVALID_INPUT|LIMIT_EXCEEDED)"\}\n$/);
    assert.equal(existsSync(database), false);
  }
});

test('C30: a database path SQLite cannot open is UNAVAILABLE', t => {
  const {dir, scope} = workspace(t);
  const directory = join(dir, 'a-directory');
  mkdirSync(directory);
  const run = cli(['export', scope, directory], '{}');
  assert.equal(run.status, 1);
  assert.equal(run.stdout, '');
  assert.equal(run.stderr, JSON.stringify({error: 'UNAVAILABLE'}) + '\n');
});
