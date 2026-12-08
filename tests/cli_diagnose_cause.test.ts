import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test, { type TestContext } from 'node:test';

// CI once failed with a bare {"error":"UNAVAILABLE"} from a racing observe and the
// cause was lost: the CLI maps every non-CortexError to UNAVAILABLE. With
// CORTEX_DIAGNOSE=1 the CLI adds one second stderr line naming the original error,
// so the next occurrence is diagnosable. Without it the stderr contract is unchanged.
const cli = new URL('../src/cli.ts', import.meta.url).pathname;

function setup(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'cortex-diagnose-'));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  const scope = join(dir, 'scope.json');
  writeFileSync(scope, JSON.stringify({principal: 'fixture', namespace: 'one'}));
  return {dir, scope};
}

function observe(scope: string, database: string, diagnose: boolean) {
  const env = {...process.env};
  delete env.CORTEX_DIAGNOSE;
  if (diagnose) env.CORTEX_DIAGNOSE = '1';
  return spawnSync(process.execPath, [
    '--disable-warning=ExperimentalWarning', '--experimental-strip-types', cli, 'observe', scope, database,
  ], {input: JSON.stringify({source_ref: 'fixture:1', observed_at: '2026-11-28T12:00:00Z',
    text: 'synthetic note', idempotency_key: 'k1'}), encoding: 'utf8', env, timeout: 15_000});
}

// Two ways the store fails with a raw error: at open (a directory is not a database)
// and inside the constructor's schema step (a view squats on a table name).
function failures(dir: string) {
  const squatted = join(dir, 'squatted.sqlite');
  const db = new DatabaseSync(squatted);
  db.exec(`CREATE TABLE records (namespace TEXT NOT NULL, id TEXT NOT NULL, version INTEGER NOT NULL,
    source_ref TEXT NOT NULL, observed_at TEXT NOT NULL, recorded_at TEXT NOT NULL,
    text TEXT, withdrawn_at TEXT, PRIMARY KEY(namespace, id)) STRICT;
    CREATE TABLE receipts (principal TEXT NOT NULL, namespace TEXT NOT NULL, operation TEXT NOT NULL,
    request_key TEXT NOT NULL, payload_hash TEXT NOT NULL, response TEXT NOT NULL,
    PRIMARY KEY(principal, namespace, operation, request_key)) STRICT;
    CREATE VIEW namespaces AS SELECT 1 AS id`);
  db.close();
  const directory = join(dir, 'is-a-directory');
  mkdirSync(directory);
  return {'open': directory, 'schema step': squatted};
}

test('without CORTEX_DIAGNOSE the stderr of an unexpected failure stays exactly {"error":"UNAVAILABLE"}', t => {
  const {dir, scope} = setup(t);
  for (const [where, database] of Object.entries(failures(dir))) {
    const run = observe(scope, database, false);
    assert.equal(run.status, 1, where);
    assert.equal(run.stderr, '{"error":"UNAVAILABLE"}\n', where);
  }
});

test('with CORTEX_DIAGNOSE=1 an unexpected failure also names its original cause on a second stderr line', t => {
  const {dir, scope} = setup(t);
  for (const [where, database] of Object.entries(failures(dir))) {
    const run = observe(scope, database, true);
    assert.equal(run.status, 1, where);
    const [first, second, ...rest] = run.stderr.split('\n');
    assert.equal(first, '{"error":"UNAVAILABLE"}', where);
    assert.deepEqual(rest, [''], where);
    const {cause} = JSON.parse(second ?? '') as {cause: {name: string; message: string}};
    assert.equal(typeof cause.name, 'string', where);
    assert.ok(cause.message.length > 0, where);
  }
});

test('with CORTEX_DIAGNOSE=1 an expected CortexError adds nothing', t => {
  const {scope} = setup(t);
  const run = spawnSync(process.execPath, [
    '--disable-warning=ExperimentalWarning', '--experimental-strip-types', cli, 'observe', scope, join(tmpdir(), 'unused.sqlite'),
  ], {input: '{"not":"an observation"}', encoding: 'utf8', env: {...process.env, CORTEX_DIAGNOSE: '1'}, timeout: 15_000});
  assert.equal(run.status, 1);
  assert.equal(run.stderr.split('\n').length, 2, run.stderr);
});
