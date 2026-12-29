import { HANG_MS } from './support/hang.ts';
import assert from 'node:assert/strict';
import { type ChildProcess, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

type Run = { status: number | null; signal: NodeJS.Signals | null; stdout: string; stderr: string };

const WRITERS = 8;

function sha(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

test('concurrent CLI writers on one SQLite file serialize without loss', {timeout: HANG_MS}, async t => {
  const dir = mkdtempSync(join(tmpdir(), 'cortex-concurrent-'));
  const children: ChildProcess[] = [];
  t.after(() => {
    for (const child of children) {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    }
    rmSync(dir, {recursive: true, force: true});
  });
  const scope = join(dir, 'scope.json');
  const database = join(dir, 'store');
  writeFileSync(scope, JSON.stringify({principal: 'fixture', namespace: 'one'}));

  function start(command: string, input: unknown) {
    const child = spawn(process.execPath, [
      '--disable-warning=ExperimentalWarning', '--experimental-strip-types', '--import', './tests/support/stdin_ready.mjs', 'src/cli.ts',
      command, scope, database
    ], {stdio: ['pipe', 'pipe', 'pipe', 'pipe'], timeout: HANG_MS, killSignal: 'SIGKILL'});
    children.push(child);
    let stdout = '';
    let stderr = '';
    child.stdout!.setEncoding('utf8').on('data', chunk => { stdout += chunk; });
    child.stderr!.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
    const done = new Promise<Run>((resolve, reject) => {
      child.once('error', reject);
      child.once('close', (status, signal) => resolve({status, signal, stdout, stderr}));
    });
    // Ready when it reads its input; a child that ends before is judged by its result.
    const ready = new Promise<unknown>(resolve => { child.stdio[3]!.once('data', resolve); child.once('close', resolve); });
    return {release: () => child.stdin!.end(JSON.stringify(input)), ready, done};
  }

  async function together(command: string, inputs: unknown[]): Promise<Run[]> {
    const runs = inputs.map(input => start(command, input));
    await Promise.all(runs.map(run => run.ready));
    for (const run of runs) run.release();
    return Promise.all(runs.map(run => run.done));
  }

  async function once(command: string, input: unknown) {
    const [run] = await together(command, [input]);
    assert.equal(run.status, 0, run.stderr);
    return JSON.parse(run.stdout);
  }

  function ok(run: Run) {
    assert.equal(run.signal, null, 'writer was killed by the per-child timeout');
    assert.equal(run.status, 0, run.stderr);
    assert.equal(run.stderr, '');
    return JSON.parse(run.stdout);
  }

  const observation = {source_ref: 'fixture:shared', observed_at: '2026-11-28T12:00:00Z',
    text: 'concurrent shared episode', idempotency_key: 'shared-key'};

  // Same key and payload, on a store file none of the writers has created yet.
  const shared = (await together('observe', Array(WRITERS).fill(observation))).map(ok);
  for (const response of shared) assert.deepEqual(response, shared[0]);
  assert.equal(shared[0].version, 1);

  // Distinct keys: every writer gets its own record, none lost, none UNAVAILABLE.
  const distinct = (await together('observe', Array.from({length: WRITERS}, (_, i) => ({
    source_ref: `fixture:writer-${i}`, observed_at: '2026-11-28T12:00:00Z',
    text: `concurrent episode ${i}`, idempotency_key: `writer-${i}`,
  })))).map(ok);
  const ids = new Set(distinct.map(response => response.record_id));
  assert.equal(ids.size, WRITERS);
  assert.ok(!ids.has(shared[0].record_id));

  // Two revokes of one record with different keys: exactly one wins.
  const target = distinct[0].record_id;
  const revokes = await together('revoke', ['revoke-a', 'revoke-b'].map(idempotency_key => ({
    record_id: target, expected_version: 1, reason: 'withdrawn fixture', idempotency_key,
  })));
  const winners = revokes.filter(run => run.status === 0);
  const losers = revokes.filter(run => run.status !== 0);
  assert.equal(winners.length, 1, JSON.stringify(revokes));
  const won = ok(winners[0]);
  assert.match(won.watermark, /^\d+:[0-9a-f]{64}$/);
  assert.match(won.rested_on_it.detail, /^NONE_DECLARED: /);
  assert.deepEqual({...won, receipt: null, watermark: null}, {record_id: target, version: 2, receipt: null, watermark: null,
    rested_on_it: {declared: 0, no_longer_current: 0, record_ids: [], claim_ids: [], detail: won.rested_on_it.detail}});
  assert.equal(losers.length, 1);
  assert.equal(losers[0].status, 1);
  assert.equal(losers[0].stdout, '');
  assert.deepEqual(JSON.parse(losers[0].stderr), {error: 'STALE_VERSION'});

  // Search hides the withdrawn record and returns all the others.
  const search = await once('search', {query: 'concurrent', limit: 50});
  assert.equal(search.truncated, false);
  const hits = new Set(search.hits.map(hit => hit.record_id));
  assert.ok(!hits.has(target));
  assert.deepEqual(hits, new Set([shared[0].record_id, ...[...ids].filter(id => id !== target)]));

  // Then the file exports a self-consistent bundle with every record.
  const bundle = await once('export', {});
  assert.equal(bundle.records.length, WRITERS + 1);
  assert.deepEqual(bundle.record_hashes, bundle.records.map(sha));
  const {sha256, ...body} = bundle;
  assert.equal(sha256, sha(body));
  assert.deepEqual(new Set(bundle.records.map(row => row.id)),
    new Set([shared[0].record_id, ...ids]));
  const withdrawn = bundle.records.filter(row => row.version === 2);
  assert.deepEqual(withdrawn.map(row => [row.id, row.text]), [[target, null]]);

  // No child process survives the test.
  for (const child of children) {
    assert.ok(child.exitCode !== null || child.signalCode !== null, `child ${child.pid} still running`);
    assert.throws(() => process.kill(child.pid!, 0), {code: 'ESRCH'});
  }
});
