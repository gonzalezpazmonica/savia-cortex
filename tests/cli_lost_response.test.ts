import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test, { type TestContext } from 'node:test';

// Lost response: the caller stops reading stdout before the receipt arrives.
// The write may already be committed; retrying with the same idempotency key
// must return one stable receipt without a second effect.
const cli = new URL('../src/cli.ts', import.meta.url).pathname;
const DEADLINE_MS = 10_000;
const TEXT = 'synthetic lost response marker 7f3a';

type Run = { status: number | null; signal: NodeJS.Signals | null; stdout: string; stderr: string };
type Receipt = { record_id: string; version: number; receipt: string };

function setup(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'cortex-lost-response-'));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  const scope = join(dir, 'scope.json');
  writeFileSync(scope, JSON.stringify({principal: 'agent:lost', namespace: 'lost-ns'}));
  return {scope, db: join(dir, 'cortex.sqlite')};
}

// closeStdout: the parent closes its read end of the child's stdout before the
// child gets any input, so the receipt line is written into a pipe with no reader.
async function run(scope: string, db: string, operation: string, input: unknown, closeStdout: boolean): Promise<Run> {
  const started = Date.now();
  const child = spawn(process.execPath, [
    '--disable-warning=ExperimentalWarning', '--experimental-strip-types', cli, operation, scope, db
  ], {stdio: ['pipe', 'pipe', 'pipe']});
  const closed = new Promise<Run>(resolve => {
    let stdout = '';
    let stderr = '';
    if (!closeStdout) child.stdout!.setEncoding('utf8').on('data', chunk => { stdout += chunk; });
    child.stderr!.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
    child.once('close', (status, signal) => resolve({status, signal, stdout, stderr}));
  });
  if (closeStdout) {
    const gone = new Promise(resolve => child.stdout!.once('close', resolve));
    child.stdout!.destroy();
    await gone;
  }
  child.stdin!.on('error', () => {});
  child.stdin!.end(JSON.stringify(input));
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<'late'>(resolve => { timer = setTimeout(() => resolve('late'), DEADLINE_MS); });
  const outcome = await Promise.race([closed, late]);
  clearTimeout(timer);
  if (outcome === 'late') {
    child.kill('SIGKILL');
    await closed;
    assert.fail(`${operation} with closed stdout=${closeStdout} did not exit within ${DEADLINE_MS} ms`);
  }
  assert.ok(Date.now() - started < DEADLINE_MS);
  return outcome;
}

function rows(db: string) {
  const handle = new DatabaseSync(db, {readOnly: true});
  try {
    return {
      records: handle.prepare("SELECT id, version, text, withdrawn_at FROM records WHERE namespace='lost-ns'").all(),
      receipts: handle.prepare("SELECT operation, request_key, response FROM receipts WHERE namespace='lost-ns' ORDER BY operation").all(),
    };
  } finally {
    handle.close();
  }
}

const observation = {
  idempotency_key: 'lost-observe-1', source_ref: 'fixture:lost', observed_at: '2026-11-30T10:00:00Z', text: TEXT,
};

function assertQuietFailure(result: Run, input: Record<string, unknown>) {
  assert.equal(result.signal, null);
  for (const value of Object.values(input)) {
    if (typeof value === 'string' && value.length > 8) assert.ok(!result.stderr.includes(value), `stderr leaked ${value}`);
  }
}

test('observe into a closed stdout exits in bounded time without echoing the input', async t => {
  const {scope, db} = setup(t);
  const lost = await run(scope, db, 'observe', observation, true);
  assertQuietFailure(lost, observation);
  // Exit code and the absence of a stack trace are not pinned here: see the
  // HALLAZGO/DECISION notes of this branch (unhandled EPIPE on process.stdout).
});

test('observe retried after a lost response returns one stable receipt and one row', async t => {
  const {scope, db} = setup(t);
  const lost = await run(scope, db, 'observe', observation, true);
  assertQuietFailure(lost, observation);
  const second = await run(scope, db, 'observe', observation, false);
  const third = await run(scope, db, 'observe', observation, false);
  for (const retry of [second, third]) {
    assert.equal(retry.status, 0, retry.stderr);
    assert.equal(retry.stderr, '');
  }
  const a = JSON.parse(second.stdout) as Receipt;
  const b = JSON.parse(third.stdout) as Receipt;
  assert.deepEqual(b, a);
  assert.equal(a.version, 1);
  const state = rows(db);
  assert.equal(state.records.length, 1);
  assert.equal(state.records[0].id, a.record_id);
  assert.equal(state.records[0].text, TEXT);
  assert.equal(state.receipts.length, 1);
  assert.deepEqual(JSON.parse(String(state.receipts[0].response)), a);
});

test('revoke retried after a lost response applies once; a new key is refused', async t => {
  const {scope, db} = setup(t);
  const observed = await run(scope, db, 'observe', observation, false);
  assert.equal(observed.status, 0, observed.stderr);
  const {record_id} = JSON.parse(observed.stdout) as Receipt;
  const revoke = {record_id, expected_version: 1, reason: 'synthetic withdrawal reason', idempotency_key: 'lost-revoke-1'};

  const lost = await run(scope, db, 'revoke', revoke, true);
  assertQuietFailure(lost, revoke);
  const afterLost = rows(db).records;

  const second = await run(scope, db, 'revoke', revoke, false);
  const third = await run(scope, db, 'revoke', revoke, false);
  for (const retry of [second, third]) {
    assert.equal(retry.status, 0, retry.stderr);
    assert.equal(retry.stderr, '');
  }
  const a = JSON.parse(second.stdout) as Receipt;
  assert.deepEqual(JSON.parse(third.stdout), a);
  assert.equal(a.record_id, record_id);
  assert.equal(a.version, 2);

  const state = rows(db);
  assert.equal(state.records.length, 1);
  assert.equal(state.records[0].version, 2);
  assert.equal(state.records[0].text, null);
  assert.equal(typeof state.records[0].withdrawn_at, 'string');
  assert.deepEqual(state.records, afterLost, 'retries must not re-apply the revocation');
  const revokes = state.receipts.filter(row => row.operation === 'revoke');
  assert.equal(revokes.length, 1);
  // The stored receipt has no watermark: each reply reports the one in force (SC-007 A5 rule 9).
  const {watermark, ...stored} = a as Receipt & {watermark: string};
  assert.match(watermark, /^1:[0-9a-f]{64}$/);
  assert.deepEqual(JSON.parse(String(revokes[0].response)), stored);

  for (const [expected_version, code] of [[1, 'STALE_VERSION'], [2, 'ALREADY_REVOKED']] as const) {
    const fresh = await run(scope, db, 'revoke',
      {...revoke, expected_version, idempotency_key: `lost-revoke-new-${expected_version}`}, false);
    assert.equal(fresh.status, 1);
    assert.equal(fresh.stdout, '');
    assert.equal(fresh.stderr, JSON.stringify({error: code}) + '\n');
  }
  const final = rows(db);
  assert.deepEqual(final.records, afterLost);
  assert.equal(final.receipts.filter(row => row.operation === 'revoke').length, 1);
});
