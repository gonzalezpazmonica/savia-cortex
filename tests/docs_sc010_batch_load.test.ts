import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { Store } from '../src/store.ts';

// Review r1 of the SC-010 draft, made before there was an implementation: these tests hold the text
// of the spec to what the review measured and to what the code it builds on does.
const spec = readFileSync(new URL('../docs/specs/SC-010-batch-load.md', import.meta.url), 'utf8');
const section = (title: string) => (spec.split(new RegExp(`^##+ ${title}$`, 'm'))[1] ?? '').split(/^##+ /m)[0];
const row = (id: string) => spec.split('\n').find(line => line.startsWith(`| ${id} |`)) ?? '';

test('r1-P1: the contract says how readers keep reading while the batch is applied', () => {
  const atomicity = section('Atomicity');
  assert.match(atomicity, /`PRAGMA cache_spill=OFF`/);
  assert.match(atomicity, /memory/);
  assert.match(atomicity, /`COMMIT`[^.]*3 s/);
});

test('r1-P1: the limits state the worst permitted batch, not a 2 KB one', () => {
  const limits = section('Limits');
  assert.doesNotMatch(limits, /under a second/);
  assert.match(limits, /8 MiB[^.\n]*\d+(\.\d+)? s/);
  assert.match(limits, /64 KiB/);
  assert.match(limits, /items does not bound/);
  // Other writers wait 10 s (BUSY_TIMEOUT_MS), which the worst batch can pass.
  assert.match(limits, /10 s/);
  assert.match(row('D3'), /cache_spill/);
});

test('r1-P1: B7 pauses a batch of 500 and B12 loads batches near 8 MiB', () => {
  assert.match(row('B7'), /500 items[^|]*before `COMMIT`/);
  assert.match(row('B12'), /8 MiB/);
  assert.match(row('B12'), /500 records of 64 KiB/);
});

test('r1-P2-1: B14 excepts the fixed ledger detail that B13 and the contract require', () => {
  assert.match(row('B14'), /except[^|]*`detail`/);
  assert.match(row('B14'), /no user data/);
});

test('r1-P2-2: the two crash points around the ledger append are fixed, with what each leaves', () => {
  assert.match(row('B4'), /before the ledger append/);
  assert.match(row('B4'), /after the ledger append and before `COMMIT`/);
  const resume = section('Resuming after a crash');
  assert.doesNotMatch(resume, /leaves either all of it or none\./);
  assert.match(resume, /up to 500/);
  assert.match(resume, /`restore`[^.]*withdraw/);
});

function store(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'cortex-sc010-'));
  const open = new Store(join(dir, 'store.sqlite'));
  t.after(() => { open.close(); rmSync(dir, {recursive: true, force: true}); });
  return open;
}

test('r1-P2-3: retiring a record a cascade already withdrew is documented, with the error it gets', t => {
  // The premise, on today's `revoke`: B derives from A, so retiring A leaves B at version 2.
  const open = store(t);
  const scope = {principal: 'p', namespace: 'n'};
  const observe = (key: string) => (open.execute(scope, 'observe', {source_ref: 'fixture:doc',
    observed_at: '2026-12-23T00:00:00Z', text: `text ${key}`, idempotency_key: key}) as {record_id: string}).record_id;
  const [a, b] = [observe('a'), observe('b')];
  open.execute(scope, 'claim_add', {statement: 'a conclusion', idempotency_key: 'claim',
    support: [{record_id: a}, {record_id: b, derived_from: a}]});
  const revoke = (record_id: string, key: string) =>
    () => open.execute(scope, 'revoke', {record_id, expected_version: 1, reason: 'replaced', idempotency_key: key});
  revoke(a, 'retire-a')();
  assert.throws(revoke(b, 'retire-b'), {code: 'STALE_VERSION'});

  const changes = section('A document that changes');
  assert.match(changes, /derive[^\n]*later batch[^\n]*`STALE_VERSION`/);
  assert.match(changes, /already withdrawn: the client drops that item and resubmits/);
  // The CLI has no `get` command, so the rule cannot send the client to one.
  assert.doesNotMatch(spec, /`cortex get`/);
  assert.match(row('B15'), /`STALE_VERSION`/);
});

test('r1-P2-4: the order that decides the first failing item is defined', () => {
  const atomicity = section('Atomicity');
  assert.match(atomicity, /`observe` items in input order, then `retire` items in input order/);
  assert.match(row('B2'), /both lists/);
});

test('r1-P2-5: the spec names its gate and that no cycle contract covers it', () => {
  const cycle = section('Cycle and gate');
  assert.match(cycle, /No cycle contract/);
  assert.match(cycle, /G3/);
  assert.match(cycle, /SC-006/);
});

test('r1-P2-6: the measures name the commit, Node version, machine and script that produced them', () => {
  const problem = section('Problem');
  assert.match(problem, /commit `[0-9a-f]{7,40}`/);
  assert.match(problem, /Node v\d+\.\d+\.\d+/);
  assert.match(problem, /12 logical CPUs/);
  assert.match(problem, /`scripts\/probe_batch_load\.ts`/);
  assert.ok(existsSync(new URL('../scripts/probe_batch_load.ts', import.meta.url)));
});

// Review r2: the records a batch withdraws, derived ones included, have a limit.
const limit = () => Number(/^\| Records withdrawn[^|]*\| (\d+) \|/m.exec(spec)?.[1] ?? NaN);

test('r2-P1: the records one batch withdraws, derived ones included, have a limit', () => {
  const n = limit();
  assert.ok(n >= 500, 'a batch of 500 retirements without derived records must still fit');
  const limits = section('Limits');
  assert.match(limits, /named and derived/);
  assert.match(limits, /\{"error":"LIMIT_EXCEEDED","limit":"withdrawn_records"\}/);
  assert.match(limits, /before the ledger append/);
  assert.match(limits, /nothing is applied/);
  // The value comes with the measures of a cascade of that size.
  assert.match(limits, new RegExp(`^\\| Cascade: ${n} records of 64 KiB[^\\n]*\\d+(\\.\\d+)? s`, 'm'));
});

test('r2-P1: B12 loads a cascade exactly at the limit and B16 one record over it', () => {
  const n = limit();
  assert.match(row('B12'), new RegExp(`withdraws exactly ${n} records[^|]*derived`));
  assert.match(row('B16'), new RegExp(`${n + 1} records`));
  assert.match(row('B16'), /`LIMIT_EXCEEDED`/);
  assert.match(row('B16'), /ledger[^|]*unchanged/);
  assert.match(row('D3'), new RegExp(`${n} records withdrawn`));
});

test('r2-P1: the contract says what to do with one record over the limit, and what revoke does today', () => {
  const over = section('A record with more derived records than the limit');
  assert.match(over, /cannot be split/);
  assert.match(over, /`cortex revoke`/);
  assert.match(over, /`revoke` has no such limit today/);
  assert.match(over, /`UNAVAILABLE`/);
});

test('r2-P2-1: a COMMIT that fails without a crash leaves the ledger ahead, and the spec says so', t => {
  // The premise, on today's `revoke`: a reader that keeps its transaction open makes COMMIT fail.
  const dir = mkdtempSync(join(tmpdir(), 'cortex-sc010-'));
  const database = join(dir, 'store.sqlite');
  const open = new Store(database, false, undefined, 200);
  const reader = new DatabaseSync(database, {readOnly: true});
  t.after(() => { reader.close(); open.close(); rmSync(dir, {recursive: true, force: true}); });
  const scope = {principal: 'p', namespace: 'n'};
  const {record_id} = open.execute(scope, 'observe', {source_ref: 'fixture:doc',
    observed_at: '2026-12-23T00:00:00Z', text: 'a text', idempotency_key: 'a'}) as {record_id: string};
  const revoke = () => open.execute(scope, 'revoke',
    {record_id, expected_version: 1, reason: 'replaced', idempotency_key: 'retire'}) as {version: number};
  reader.exec('BEGIN');
  reader.prepare('SELECT count(*) FROM records').get();
  assert.throws(revoke, (error: {code?: string; detail?: string; cause?: Error}) => {
    assert.equal(error.code, 'UNAVAILABLE');
    assert.match(error.detail ?? '', /^DATABASE_BUSY: /);
    assert.match(error.cause?.message ?? '', /database is locked/);
    return true;
  });
  reader.exec('COMMIT');
  // Not committed: the row is as it was. The ledger names it, so readers hide it (SC-014 rule 8).
  assert.equal(reader.prepare('SELECT version FROM records WHERE id=?').get(record_id)!.version, 1);
  assert.equal((open.execute(scope, 'get', {record_id}) as {version: number}).version, 2);
  assert.match(readFileSync(database + '.withdrawn', 'utf8'), new RegExp(record_id));
  assert.equal(revoke().version, 2);

  assert.match(section('Atomicity'), /`COMMIT` that fails without a crash/);
  assert.match(section('Resuming after a crash'), /`COMMIT` that fails without a crash[^\n]*`UNAVAILABLE`/);
  assert.match(row('B17'), /`COMMIT` fails[^|]*without a crash/);
});

test('r2-P2-2: shapes are checked for the whole batch before any state', () => {
  assert.match(section('Atomicity'), /within each phase/);
  assert.match(row('B2'), /invalid shape in `retire`[^|]*conflict in `observe`/);
});

function probe(t: TestContext, kind: string, items: number, env: Record<string, string> = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'cortex-sc010-probe-'));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  const script = fileURLToPath(new URL('../scripts/probe_batch_load.ts', import.meta.url));
  const run = spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', '--experimental-strip-types',
    script, '--case', dir, String(items), '200', 'off', kind], {encoding: 'utf8', env: {...process.env, ...env}});
  assert.equal(run.status, 0, run.stderr);
  return JSON.parse(run.stdout) as Record<string, any>;
}

test('r2-P1: the probe measures a cascade, one named record and the rest derived', t => {
  const result = probe(t, 'cascade', 70);
  assert.equal(result.case, 'cascade');
  assert.equal(result.named, 1);
  assert.equal(result.withdrawn, 70);
  // What the cascade leaves behind: searches have to walk the whole derived set.
  assert.equal(result.search_after.result, 'OK');
  assert.equal(typeof result.search_after.ms, 'number');
});

test('r2-P2-3: commit_ms does not include the start of the paused reader', t => {
  const result = probe(t, 'observe', 3, {PROBE_ONCE_DELAY_MS: '8000'});
  assert.ok(result.commit_ms < 8000, `commit_ms ${result.commit_ms} includes the reader process`);
});
