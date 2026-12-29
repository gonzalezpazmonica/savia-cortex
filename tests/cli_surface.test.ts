import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

const USAGE = 'Usage: cortex <observe|search|find|revoke|export|restore|batch|status|export-set|restore-set> <scope.json> <database>\n';
const MARKER = 'SYNTHETIC-MARKER-7f3c';
const EIGHT_MIB = 8 * 1024 * 1024;

function workspace(t: {after: (fn: () => void) => void}) {
  const dir = mkdtempSync(join(tmpdir(), 'cortex-cli-surface-'));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  const scope = join(dir, 'scope.json');
  writeFileSync(scope, JSON.stringify({principal: 'fixture', namespace: 'one'}));
  return {dir, scope, database: join(dir, 'store')};
}

function cli(args: string[], input: string | Buffer = '') {
  const run = spawnSync(process.execPath, [
    '--disable-warning=ExperimentalWarning', '--experimental-strip-types', 'src/cli.ts', ...args
  ], {input, maxBuffer: 4 * EIGHT_MIB});
  assert.ifError(run.error);
  return {status: run.status, stdout: run.stdout.toString('utf8'), stderr: run.stderr.toString('utf8')};
}

function assertTypedError(run: ReturnType<typeof cli>, error: string) {
  assert.equal(run.status, 1, run.stderr);
  assert.equal(run.stdout, '');
  assert.equal(run.stderr, JSON.stringify({error}) + '\n');
  assert.ok(!run.stderr.includes(MARKER));
}

test('wrong argument shapes print usage on stderr and exit 2 without touching the database', t => {
  const {scope, database} = workspace(t);
  for (const args of [
    [],
    ['unknown', scope, database],
    ['observe', scope],
    ['observe', scope, database, 'extra'],
  ]) {
    const run = cli(args, '{}');
    assert.equal(run.status, 2, JSON.stringify(args));
    assert.equal(run.stdout, '');
    assert.equal(run.stderr, USAGE);
  }
  assert.equal(existsSync(database), false);
});

test('malformed stdin maps to typed errors and never echoes input', t => {
  const {scope, database} = workspace(t);
  assertTypedError(cli(['export', scope, database], `{"pad": ${MARKER}`), 'INVALID_INPUT');
  assertTypedError(cli(['export', scope, database], ''), 'INVALID_INPUT');
  const looseBytes = Buffer.concat([Buffer.from(`{"pad":"${MARKER}`), Buffer.from([0xff, 0xc3]),
    Buffer.from('"}')]);
  assertTypedError(cli(['export', scope, database], looseBytes), 'INVALID_INPUT');
  const observation = {source_ref: 'fixture:one', observed_at: '2026-11-28T12:00:00Z',
    text: MARKER, idempotency_key: MARKER};
  assertTypedError(cli(['observe', scope, database],
    JSON.stringify({...observation, observed_at: MARKER})), 'INVALID_INPUT');
});

test('stdin above 8 MiB is rejected with LIMIT_EXCEEDED', t => {
  const {scope, database} = workspace(t);
  const exact = '{}' + ' '.repeat(EIGHT_MIB - 2);
  assert.equal(cli(['export', scope, database], exact).status, 0);
  assertTypedError(cli(['export', scope, database], exact + ' ' + MARKER), 'LIMIT_EXCEEDED');
});

test('unusable scope files fail with a typed error and no stack trace', t => {
  const {dir, database} = workspace(t);
  const invalid = join(dir, 'invalid.json');
  writeFileSync(invalid, `{"principal": "${MARKER}"`);
  assertTypedError(cli(['export', invalid, database], '{}'), 'INVALID_INPUT');
  const noPrincipal = join(dir, 'no-principal.json');
  writeFileSync(noPrincipal, JSON.stringify({namespace: MARKER}));
  assertTypedError(cli(['export', noPrincipal, database], '{}'), 'INVALID_INPUT');

  // No spec fixes the code for a missing scope file; today it is UNAVAILABLE.
  const missing = cli(['export', join(dir, MARKER + '.json'), database], '{}');
  assert.equal(missing.status, 1);
  assert.equal(missing.stdout, '');
  assert.match(missing.stderr, /^\{"error":"[A-Z_]+"\}\n$/);
  assert.ok(!missing.stderr.includes(MARKER));
  assert.equal(existsSync(database), false);
});

test('the CLI creates the database unreadable by group and others', t => {
  const {scope, database} = workspace(t);
  const previous = process.umask(0o022);
  let run;
  try {
    run = cli(['observe', scope, database], JSON.stringify({source_ref: 'fixture:one',
      observed_at: '2026-11-28T12:00:00Z', text: 'mode check', idempotency_key: 'mode-1'}));
  } finally {
    process.umask(previous);
  }
  assert.equal(run.status, 0, run.stderr);
  assert.equal(statSync(database).mode & 0o077, 0);
});
