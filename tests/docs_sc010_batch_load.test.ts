import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { Store } from '../src/store.ts';

// Review r1 of the SC-010 draft. The spec is PROPOSED and has no implementation: these tests hold
// its text to what the review measured and to what the code it builds on does today.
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
