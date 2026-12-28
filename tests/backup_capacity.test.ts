import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { CortexError, MAX_BUNDLE_BYTES, observeFields, Store } from '../src/store.ts';
import { observeInput, proposalsFixture, revokeInput, scope as proposalScope } from './support/proposals.ts';
import { ledgeredTarget } from './support/restore_gate.ts';

// The export limit (4,096 records, 8 MiB) does not stop saving, so the operator has to be told
// before reaching it. Synthetic fixtures only.
const scope = {principal: 'fixture', namespace: 'one'};
const AT = '2026-11-01T00:00:00.000Z';

const sha = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');

function row(index: number, text: string) {
  const id = 'r' + String(index).padStart(5, '0');
  return {id, version: 1, source_ref: 'fixture:' + id, observed_at: AT, recorded_at: AT, text, withdrawn_at: null};
}

const rows = (count: number, text = 't') => Array.from({length: count}, (_, i) => row(i, text));

// Seeds through restore: one transaction instead of thousands of committed observes.
function seeded(t: {after: (fn: () => void) => void}, records: ReturnType<typeof row>[]) {
  const path = ledgeredTarget();
  const store = new Store(path);
  t.after(() => store.close());
  const body = {schema_version: 1, namespace: scope.namespace, records, record_hashes: records.map(sha)};
  store.execute(scope, 'restore', {...body, sha256: sha(body)});
  return {store, path};
}

function observe(store: Store, key: string, text = 't') {
  return store.execute(scope, 'observe', {
    source_ref: 'fixture:extra', observed_at: AT, text, idempotency_key: key,
  }) as {record_id: string};
}

const exportedBytes = (store: Store) => Buffer.byteLength(JSON.stringify(store.execute(scope, 'export', {})), 'utf8');

function limitDetail(store: Store): string {
  try {
    store.execute(scope, 'export', {});
  } catch (error) {
    assert.ok(error instanceof CortexError);
    assert.equal(error.code, 'LIMIT_EXCEEDED');
    return error.detail ?? '';
  }
  return assert.fail('export succeeded');
}

// Ten notes-worth of 60,000 bytes each are ~600 kB; `filled` builds a namespace of a chosen bundle size.
const BIG = 'x'.repeat(60_000);

test('an empty namespace has every slot left, and asking changes nothing', t => {
  const {store} = seeded(t, []);
  const status = store.backupStatus(scope);
  assert.equal(status.state, 'ok');
  assert.equal(status.records, 0);
  assert.equal(status.max_records, 4096);
  assert.equal(status.max_bytes, MAX_BUNDLE_BYTES);
  assert.equal(status.notes_left, 4096);
  assert.equal(status.bytes, exportedBytes(store));
});

test('the reported size is the size of the export, withdrawn and non-ASCII notes included', t => {
  const {store} = seeded(t, [row(0, 'plain'), row(1, 'ñandú "quoted"\n\u0001'), row(2, 'to be withdrawn')]);
  store.execute(scope, 'revoke', {record_id: 'r00002', expected_version: 1, reason: 'fixture', idempotency_key: 'w'});
  const status = store.backupStatus(scope);
  assert.equal(status.records, 3, 'a withdrawn note still occupies a slot');
  assert.equal(status.bytes, exportedBytes(store));
});

test('the warning starts at 80% of the record limit and counts the notes left down to zero', t => {
  const {store} = seeded(t, rows(3275));
  assert.equal(store.backupStatus(scope).state, 'ok');
  observe(store, 'a');
  assert.equal(store.backupStatus(scope).state, 'ok', '3276 is under 80% of 4096');
  observe(store, 'b');
  const near = store.backupStatus(scope);
  assert.deepEqual([near.state, near.records, near.notes_left], ['near_limit', 3277, 819]);
});

test('4096 notes still export and leave zero; the 4097th is reported as over the limit', t => {
  const {store} = seeded(t, rows(4096));
  const full = store.backupStatus(scope);
  assert.deepEqual([full.state, full.records, full.notes_left], ['near_limit', 4096, 0]);
  store.execute(scope, 'export', {});
  observe(store, 'over');
  const over = store.backupStatus(scope);
  assert.deepEqual([over.state, over.records, over.notes_left, over.bytes], ['over_limit', 4097, 0, null]);
});

test('the byte limit warns at 80%, estimates the notes left and agrees with export at the boundary', t => {
  const {store} = seeded(t, rows(110, BIG));
  const below = store.backupStatus(scope);
  assert.equal(below.state, 'ok');
  observe(store, 'a', BIG);
  observe(store, 'b', BIG);
  const near = store.backupStatus(scope);
  assert.equal(near.state, 'near_limit');
  assert.equal(near.bytes, exportedBytes(store));
  assert.ok(near.notes_left > 0 && near.notes_left < 30, `estimate from the average note: ${near.notes_left}`);
  for (let i = 0; i < near.notes_left; i++) observe(store, 'fill' + i, BIG);
  assert.ok(store.backupStatus(scope).state === 'near_limit', 'the estimated notes still fit');
  store.execute(scope, 'export', {});
  observe(store, 'last', BIG);
  const over = store.backupStatus(scope);
  assert.deepEqual([over.state, over.notes_left, over.bytes], ['over_limit', 0, null]);
  assert.match(limitDetail(store), /8 MiB/);
});

test('one byte decides: the largest export is accepted and one byte more is over the limit', t => {
  const sized = (last: number) => seeded(t, [...rows(139, BIG), row(139, 'y'.repeat(last))]).store;
  const pad = MAX_BUNDLE_BYTES - 1 - sized(1).backupStatus(scope).bytes! + 1;
  assert.ok(pad > 1 && pad < 65_536, `fixture: ${pad}`);
  const fits = sized(pad);
  assert.equal(fits.backupStatus(scope).bytes, MAX_BUNDLE_BYTES - 1);
  assert.equal(exportedBytes(fits), MAX_BUNDLE_BYTES - 1);
  const over = sized(pad + 1);
  assert.equal(over.backupStatus(scope).state, 'over_limit');
  limitDetail(over);
});

test('the caveat of the error holds: a file copy made before a withdrawal still has the text', t => {
  const {store, path} = seeded(t, rows(1, 'withdrawn later'));
  const copy = path + '.copy';
  copyFileSync(path, copy);
  copyFileSync(path + '.withdrawn', copy + '.withdrawn');
  store.execute(scope, 'revoke', {record_id: 'r00000', expected_version: 1, reason: 'fixture', idempotency_key: 'w'});
  const restored = new Store(copy);
  t.after(() => restored.close());
  assert.equal((restored.execute(scope, 'get', {record_id: 'r00000'}) as {text: string}).text, 'withdrawn later');
});

test('retiring a long note gives back bytes of the export, never a slot', t => {
  const {store} = seeded(t, rows(140, BIG));
  const before = store.backupStatus(scope);
  assert.equal(before.state, 'over_limit');
  for (const id of ['r00000', 'r00001']) {
    store.execute(scope, 'revoke', {record_id: id, expected_version: 1, reason: 'fixture', idempotency_key: id});
  }
  const after = store.backupStatus(scope);
  assert.deepEqual([after.state, after.records], ['near_limit', before.records]);
  store.execute(scope, 'export', {});
});

test('no single note can jump from below the warning to over the limit', t => {
  const {store} = seeded(t, rows(111, BIG));
  assert.equal(store.backupStatus(scope).state, 'ok');
  // The largest note the store accepts, in the worst JSON escaping (6 bytes per byte).
  observe(store, 'worst', '\u0001'.repeat(65_536));
  assert.equal(store.backupStatus(scope).state, 'near_limit');
  store.execute(scope, 'export', {});
});

test('the export error says what happened, that nothing was lost and what to do', t => {
  const marker = 'SYNTHETIC-MARKER-5d1a';
  const {store, path} = seeded(t, rows(4096, marker));
  const last = observe(store, 'over', marker);
  const detail = limitDetail(store);
  assert.match(detail, /4097/);
  assert.match(detail, /4096/);
  assert.match(detail, /nothing was lost/i);
  assert.match(detail, /do not delete/i);
  assert.match(detail, /<database>\.withdrawn/);
  assert.match(detail, /brings back/i, 'the raw file copy caveat: withdrawn text returns from an old copy');
  assert.match(detail, /withdrawn notes (still )?count/i);
  assert.ok(!detail.includes(marker) && !detail.includes(dirname(path)), 'no note text or paths');
  assert.equal(store.backupStatus(scope).records, 4097);
  store.execute(scope, 'get', {record_id: last.record_id});
});

const CLI = ['--disable-warning=ExperimentalWarning', '--experimental-strip-types', 'src/cli.ts'];

function cli(path: string, operation: string, input: unknown) {
  const config = join(dirname(path), 'scope.json');
  writeFileSync(config, JSON.stringify(scope));
  const run = spawnSync(process.execPath, [...CLI, operation, config, path],
    {input: JSON.stringify(input), maxBuffer: 4 * MAX_BUNDLE_BYTES});
  assert.ifError(run.error);
  return {status: run.status, stdout: run.stdout.toString('utf8'), stderr: run.stderr.toString('utf8')};
}

const note = (key: string) => ({source_ref: 'fixture:cli', observed_at: AT, text: 't', idempotency_key: key});

test('CLI: saving warns on stderr before the limit and leaves the reply unchanged', t => {
  const {path} = seeded(t, rows(3275));
  const quiet = cli(path, 'observe', note('quiet'));
  assert.equal(quiet.status, 0, quiet.stderr);
  assert.equal(quiet.stderr, '');
  const warned = cli(path, 'observe', note('near'));
  assert.equal(warned.status, 0, warned.stderr);
  assert.deepEqual(Object.keys(JSON.parse(warned.stdout)), ['record_id', 'version', 'receipt']);
  const warning = JSON.parse(warned.stderr);
  assert.equal(warning.warning, 'BACKUP_NEAR_LIMIT');
  assert.equal(warning.notes_left, 819);
  assert.match(warning.detail, /819/);
});

test('CLI: over the limit, saving still works and says there is no export; export explains itself', t => {
  const {path} = seeded(t, rows(4096));
  const saved = cli(path, 'observe', note('over'));
  assert.equal(saved.status, 0, saved.stderr);
  const warning = JSON.parse(saved.stderr);
  assert.equal(warning.warning, 'BACKUP_OVER_LIMIT');
  assert.equal(warning.notes_left, 0);
  assert.match(warning.detail, /saved/i);
  const failed = cli(path, 'export', {});
  assert.equal(failed.status, 1);
  assert.equal(failed.stdout, '');
  const error = JSON.parse(failed.stderr);
  assert.equal(error.error, 'LIMIT_EXCEEDED');
  assert.match(error.detail, /nothing was lost/i);
});

test('CLI: status reports the backup capacity and never creates a database', t => {
  const {path} = seeded(t, rows(2));
  const run = cli(path, 'status', {});
  assert.equal(run.status, 0, run.stderr);
  const {backup} = JSON.parse(run.stdout);
  assert.deepEqual([backup.state, backup.records, backup.notes_left], ['ok', 2, 4094]);
  const absent = path + '.absent';
  const missing = cli(absent, 'status', {});
  assert.equal(missing.status, 1);
  assert.equal(existsSync(absent), false);
  const foreign = cli(path, 'status', {namespace: 'two'});
  assert.equal(JSON.parse(foreign.stderr).error, 'UNAUTHORIZED');
});

const load = (count: number) => ({schema_version: 1, observe: Array.from({length: count}, (_, i) => note('batch' + i))});

test('CLI: a batch warns on stderr when it reaches the warning, and leaves the reply unchanged', t => {
  const {path} = seeded(t, rows(3275));
  const quiet = cli(path, 'batch', load(1));
  assert.equal(quiet.status, 0, quiet.stderr);
  assert.equal(quiet.stderr, '');
  const warned = cli(path, 'batch', load(2));
  assert.equal(warned.status, 0, warned.stderr);
  assert.deepEqual(Object.keys(JSON.parse(warned.stdout)), ['observe', 'retire']);
  const warning = JSON.parse(warned.stderr);
  assert.deepEqual([warning.warning, warning.records, warning.notes_left], ['BACKUP_NEAR_LIMIT', 3277, 819]);
  assert.match(warning.detail, /batch was saved/);
});

test('CLI: a batch over the limit says so; one that only retires, or fails, does not warn', t => {
  const {path} = seeded(t, rows(4096));
  const over = cli(path, 'batch', load(1));
  assert.equal(over.status, 0, over.stderr);
  assert.equal(JSON.parse(over.stderr).warning, 'BACKUP_OVER_LIMIT');
  const retired = cli(path, 'batch', {schema_version: 1,
    retire: [{record_id: 'r00000', expected_version: 1, reason: 'fixture', idempotency_key: 'r'}]});
  assert.equal(retired.status, 0, retired.stderr);
  assert.equal(retired.stderr, '');
  const failed = cli(path, 'batch', {schema_version: 1, observe: [note('new')],
    retire: [{record_id: 'r00001', expected_version: 9, reason: 'fixture', idempotency_key: 'bad'}]});
  assert.equal(failed.status, 1);
  assert.doesNotMatch(failed.stderr, /BACKUP_/);
});

// One transaction: thousands of separate observes would commit thousands of times.
function fill(store: Store, count: number) {
  store.inBatch(proposalScope, steps => {
    for (let i = 0; i < count; i++) {
      steps.observe(observeFields({source_ref: 'fixture:fill', observed_at: AT, text: 't', idempotency_key: 'fill' + i}));
    }
  });
}

test('CLI: proposals accept warns on stderr when the saved note reaches the warning', t => {
  const f = proposalsFixture(t);
  f.main(store => fill(store, 3275));
  const decide = (key: string, extra: string[] = []) => {
    // A text of its own each time: the same one twice creates no second note (SC-008 annex A2).
    const receipt = f.propose('observe', observeInput(key, `nota ${key}`));
    const result = f.cli('accept', [receipt.proposal_id, '--hash', receipt.payload_hash, ...extra]);
    assert.equal(result.status, 0, result.stderr);
    return result;
  };
  assert.equal(decide('quiet').stderr, '');
  const warned = decide('near', ['--json']);
  assert.equal(JSON.parse(warned.stdout).outcome, 'accepted');
  assert.equal(JSON.parse(warned.stdout).warning, undefined, 'the published reply does not change');
  const warning = JSON.parse(warned.stderr);
  assert.deepEqual([warning.warning, warning.records, warning.notes_left], ['BACKUP_NEAR_LIMIT', 3277, 819]);
  const human = decide('human');
  assert.match(human.stdout, /^Aceptada/);
  assert.equal(JSON.parse(human.stderr).warning, 'BACKUP_NEAR_LIMIT');
});

test('CLI: proposals accept does not warn for a withdrawal, a rejection or a refusal', t => {
  const f = proposalsFixture(t);
  f.main(store => fill(store, 3277));
  const target = f.seed();
  const rejected = f.propose('observe', observeInput('no'));
  assert.equal(f.cli('reject', [rejected.proposal_id]).stderr, '');
  const refused = f.cli('accept', [rejected.proposal_id, '--hash', rejected.payload_hash, '--json']);
  assert.equal(refused.status, 1);
  assert.equal(refused.stderr, '');
  const revoke = f.propose('revoke', revokeInput(target));
  const applied = f.cli('accept', [revoke.proposal_id, '--hash', revoke.payload_hash]);
  assert.equal(applied.status, 0, applied.stderr);
  assert.equal(applied.stderr, '');
});
