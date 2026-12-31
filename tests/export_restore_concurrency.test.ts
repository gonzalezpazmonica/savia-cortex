import assert from 'node:assert/strict';
import { type ChildProcess, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { Store } from '../src/store.ts';
import {
  CHILD_TIMEOUT_MS, EXPORT_RACE_TIMEOUT_MS, RACE_ROUNDS, RACE_TIMEOUT_MS, roundBudget,
} from './race_budget.ts';
import { carryLedger, ledgeredTarget, startTarget } from './support/restore_gate.ts';

// Races between real CLI processes on one SQLite file for restore and export.
// Concurrent observe/revoke writers alone are covered by concurrent_writes.test.ts.

type Run = { status: number | null; signal: NodeJS.Signals | null; stdout: string; stderr: string };
type Job = { database: string; command: string; input: unknown; after?: number };
type Row = Record<string, unknown>;

const one = {principal: 'fixture', namespace: 'one'};
function sha(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

function harness(t: {after: (fn: () => void) => void}) {
  const dir = mkdtempSync(join(tmpdir(), 'cortex-export-restore-'));
  const children: ChildProcess[] = [];
  let databases = 0;
  t.after(() => {
    for (const child of children) {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    }
    rmSync(dir, {recursive: true, force: true});
  });
  const scope = join(dir, 'scope.json');
  writeFileSync(scope, JSON.stringify(one));

  function spawnJob(job: Job) {
    const child = spawn(process.execPath, [
      '--disable-warning=ExperimentalWarning', '--experimental-strip-types', '--import', './tests/support/stdin_ready.mjs', 'src/cli.ts',
      job.command, scope, job.database,
    ], {stdio: ['pipe', 'pipe', 'pipe', 'pipe'], timeout: CHILD_TIMEOUT_MS, killSignal: 'SIGKILL',
      // An unexpected UNAVAILABLE then names its cause in the failing assertion.
      env: {...process.env, CORTEX_DIAGNOSE: '1'}});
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
    return {release: () => child.stdin!.end(JSON.stringify(job.input)), ready, done};
  }

  // Spawns every job, waits until each one reads its input and then feeds their
  // stdin at once (or `after` ms later), so they reach the store together.
  async function race(jobs: Job[]): Promise<Run[]> {
    const started = jobs.map(spawnJob);
    await Promise.all(started.map(run => run.ready));
    const start = Date.now();
    for (const [index, job] of jobs.entries()) {
      const wait = (job.after ?? 0) - (Date.now() - start);
      if (wait > 0) await delay(wait);
      started[index].release();
    }
    return Promise.all(started.map(run => run.done));
  }

  return {
    race,
    database: () => join(dir, `store-${databases++}`),
    noOrphans() {
      for (const child of children) {
        assert.ok(child.exitCode !== null || child.signalCode !== null, `child ${child.pid} still running`);
        assert.throws(() => process.kill(child.pid!, 0), {code: 'ESRCH'});
      }
    },
  };
}

function ok(run: Run) {
  assert.equal(run.signal, null, 'child was killed by the per-child timeout');
  assert.equal(run.status, 0, run.stderr);
  assert.equal(run.stderr, '');
  return JSON.parse(run.stdout);
}

function failed(run: Run, code: string) {
  assert.equal(run.signal, null, 'child was killed by the per-child timeout');
  assert.equal(run.status, 1, run.stdout);
  assert.equal(run.stdout, '');
  assert.deepEqual(JSON.parse(run.stderr), {error: code});
}

function rows(database: string): Row[] {
  const db = new DatabaseSync(database, {readOnly: true});
  try {
    return db.prepare(`SELECT namespace,id,version,source_ref,observed_at,recorded_at,text,withdrawn_at,
      kind,project,entered_via,principal FROM records ORDER BY namespace, id`).all().map(row => ({...row}));
  } finally {
    db.close();
  }
}

function strip(row: Row): Row {
  const {namespace, ...record} = row;
  assert.equal(namespace, 'one', 'a record was written outside the scope namespace');
  return record;
}

// A valid bundle of `size` records in namespace `one`, every fifth one revoked.
function bundle(size: number) {
  const source = ledgeredTarget();
  const store = new Store(source);
  try {
    for (let i = 0; i < size; i++) {
      const {record_id} = store.execute(one, 'observe', {
        source_ref: `fixture:${i}`, observed_at: '2026-11-28T12:00:00Z',
        text: `synthetic bundle note ${i}`, idempotency_key: `seed-${i}`,
      }) as {record_id: string};
      if (i % 5 === 0) {
        store.execute(one, 'revoke', {record_id, expected_version: 1, reason: 'fixture',
          idempotency_key: `seed-revoke-${i}`});
      }
    }
    // Round-trip through JSON, as the bundle travels between CLI processes.
    return {source, bundle: JSON.parse(JSON.stringify(store.execute(one, 'export', {}))) as {records: Row[]}};
  } finally {
    store.close();
  }
}

function coherent(record: Row) {
  if (record.version === 1) {
    assert.equal(typeof record.text, 'string', JSON.stringify(record));
    assert.equal(record.withdrawn_at, null, JSON.stringify(record));
  } else {
    assert.equal(record.version, 2, JSON.stringify(record));
    assert.equal(record.text, null, JSON.stringify(record));
    assert.equal(typeof record.withdrawn_at, 'string', JSON.stringify(record));
  }
}

test('the timeouts of the races cover the worst busy wait, so a slow disk cannot end as a test timeout', () => {
  assert.ok(CHILD_TIMEOUT_MS >= roundBudget, `child timeout ${CHILD_TIMEOUT_MS} < one round ${roundBudget}`);
  assert.ok(RACE_TIMEOUT_MS >= RACE_ROUNDS * roundBudget, `race timeout ${RACE_TIMEOUT_MS} < ${RACE_ROUNDS} rounds ${RACE_ROUNDS * roundBudget}`);
});

test('concurrent restores of one bundle: exactly one wins, the rest are TARGET_NOT_EMPTY', {timeout: RACE_TIMEOUT_MS}, async t => {
  const h = harness(t);
  const {source: origin, bundle: source} = bundle(120);
  const ROUNDS = RACE_ROUNDS, TARGETS = 4, RESTORERS = 4;
  for (let round = 0; round < ROUNDS; round++) {
    const targets = Array.from({length: TARGETS}, () => carryLedger(h.database(), origin));
    const runs = await h.race(targets.flatMap(database =>
      Array.from({length: RESTORERS}, () => ({database, command: 'restore', input: source}))));
    for (const [index, database] of targets.entries()) {
      const mine = runs.slice(index * RESTORERS, (index + 1) * RESTORERS);
      const winners = mine.filter(run => run.status === 0);
      assert.equal(winners.length, 1, JSON.stringify(mine));
      assert.deepEqual(ok(winners[0]), {restored: source.records.length});
      for (const run of mine.filter(run => run !== winners[0])) failed(run, 'TARGET_NOT_EMPTY');
      // Never a mix or a partial copy: exactly the bundle, only in namespace one.
      assert.deepEqual(rows(database).map(strip), source.records);
    }
  }
  h.noOrphans();
});

test('restore racing observe on an empty store: either order, never a partial bundle', {timeout: RACE_TIMEOUT_MS}, async t => {
  const h = harness(t);
  const {source: origin, bundle: source} = bundle(120);
  const ROUNDS = RACE_ROUNDS, TARGETS = 6;
  const observation = {source_ref: 'fixture:racer', observed_at: '2026-11-28T13:00:00Z',
    text: 'observation racing a restore', idempotency_key: 'racer'};
  for (let round = 0; round < ROUNDS; round++) {
    const targets = Array.from({length: TARGETS}, () => startTarget(h.database(), origin));
    // Restore spends a few ms verifying the bundle before it opens its write
    // transaction, so the observes are fed with growing lags to land on both
    // sides of it; the store alone decides the real order.
    const runs = await h.race([
      ...targets.map(database => ({database, command: 'restore', input: source})),
      ...targets.map((database, index) => ({database, command: 'observe', input: observation, after: index * 3})),
    ]);
    for (const [index, database] of targets.entries()) {
      const [restore, observe] = [runs[index], runs[TARGETS + index]];
      const receipt = ok(observe);
      assert.equal(receipt.version, 1);
      const stored = rows(database).map(strip);
      const racer = stored.filter(row => row.id === receipt.record_id);
      assert.equal(racer.length, 1, JSON.stringify(stored));
      assert.deepEqual({...racer[0], recorded_at: null}, {
        id: receipt.record_id, version: 1, source_ref: observation.source_ref,
        observed_at: '2026-11-28T13:00:00.000Z', recorded_at: null,
        text: observation.text, withdrawn_at: null,
        kind: null, project: null, entered_via: 'direct', principal: one.principal,
      });
      const rest = stored.filter(row => row.id !== receipt.record_id);
      if (restore.status === 0) {
        assert.deepEqual(ok(restore), {restored: source.records.length});
        assert.deepEqual(rest, source.records);
      } else {
        failed(restore, 'TARGET_NOT_EMPTY');
        assert.deepEqual(rest, []);
      }
    }
  }
  h.noOrphans();
});

test('export racing revokes yields self-consistent bundles and touches no other namespace', {timeout: EXPORT_RACE_TIMEOUT_MS}, async t => {
  const h = harness(t);
  const SIZE = 40, REVOKERS = 16, EXPORTERS = 8, ROUNDS = 2;
  for (let round = 0; round < ROUNDS; round++) {
    const database = h.database();
    const store = new Store(database);
    const ids: string[] = [];
    try {
      for (let i = 0; i < SIZE; i++) {
        ids.push((store.execute(one, 'observe', {
          source_ref: `fixture:${i}`, observed_at: '2026-11-28T12:00:00Z',
          text: `synthetic export note ${i}`, idempotency_key: `seed-${i}`,
        }) as {record_id: string}).record_id);
      }
    } finally {
      store.close();
    }
    // Namespace two holds rows with the same ids, so a write or read that
    // loses its namespace filter shows up here.
    const raw = new DatabaseSync(database);
    raw.prepare(`INSERT INTO records(namespace,id,version,source_ref,observed_at,recorded_at,text,withdrawn_at) SELECT 'two', id, version, source_ref, observed_at, recorded_at,
      'other namespace text', withdrawn_at FROM records WHERE namespace='one'`).run();
    raw.close();
    const other = () => rows(database).filter(row => row.namespace !== 'one');
    const before = other();
    assert.equal(before.length, SIZE);

    const victims = ids.slice(0, REVOKERS);
    const runs = await h.race([
      ...victims.map(record_id => ({database, command: 'revoke', input: {
        record_id, expected_version: 1, reason: 'race', idempotency_key: `race-${record_id}`}})),
      // Exports are spread over the time the queued revokes take to commit.
      ...Array.from({length: EXPORTERS}, (_, i) => ({database, command: 'export', input: {}, after: i * 25})),
    ]);
    for (const [index, run] of runs.slice(0, REVOKERS).entries()) {
      const reply = ok(run);
      assert.match(reply.watermark, /^\d+:[0-9a-f]{64}$/);
      assert.deepEqual({...reply, receipt: null, watermark: null},
        {record_id: victims[index], version: 2, receipt: null, watermark: null,
          rested_on_it: {declared: 0, no_longer_current: 0, record_ids: [], claim_ids: [], detail: reply.rested_on_it.detail}});
    }
    const bundles = runs.slice(REVOKERS).map(ok);
    for (const exported of bundles) {
      assert.equal(exported.namespace, 'one');
      assert.deepEqual(exported.records.map((row: Row) => row.id), [...ids].sort());
      for (const record of exported.records) coherent(record);
      assert.deepEqual(exported.record_hashes, exported.records.map(sha));
      const {sha256, ...body} = exported;
      assert.equal(sha256, sha(body));
    }
    assert.deepEqual(other(), before);

    // Every exported bundle restores into a fresh store with the current ledger: it reproduces itself,
    // except that what was revoked after it was exported does not come back (SC-007 A5).
    const fresh = bundles.map(() => carryLedger(h.database(), database));
    const restores = await h.race(bundles.map((input, index) =>
      ({database: fresh[index], command: 'restore', input})));
    for (const [index, run] of restores.entries()) {
      assert.deepEqual(ok(run), {restored: SIZE});
      const restored = rows(fresh[index]).map(strip);
      assert.deepEqual(restored.map(row => row.id), bundles[index].records.map((row: Row) => row.id));
      for (const [i, row] of restored.entries()) {
        const exported: Row = bundles[index].records[i];
        if (!victims.includes(row.id) || exported.version === 2) {
          assert.deepEqual(row, exported);
        } else {
          coherent(row);
          assert.equal(typeof row.withdrawn_at, 'string', 'a revoked text came back');
          assert.deepEqual({...row, version: 1, text: exported.text, withdrawn_at: null}, exported);
        }
      }
    }
  }
  h.noOrphans();
});
