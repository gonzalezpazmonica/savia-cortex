import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { Store } from '../src/store.ts';

// SC-007 annex A5: the manifest (rules 1 to 4 and 7), the watermark replies (rule 9) and the cases of
// rules 10 to 12 that the gate contract (sc007_a5_restore_gate.test.ts) does not cover.

const dirs: string[] = [];
after(() => { for (const dir of dirs) rmSync(dir, {recursive: true, force: true}); });
const sha = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const zeroMark = '0:' + createHash('sha256').update('').digest('hex');
const markOf = (ids: string[]) => `${ids.length}:${createHash('sha256').update(ids.map((id) => id + '\n').join('')).digest('hex')}`;

function instance() {
  const dir = mkdtempSync(join(tmpdir(), 'cortex-a5m-'));
  dirs.push(dir);
  const scope = join(dir, 'scope.json');
  writeFileSync(scope, JSON.stringify({principal: 'p', namespace: 'ns'}));
  const db = join(dir, 'a.db');
  const state = join(dir, 'state');
  const run = (op: string, input: unknown, watermark?: string) => {
    const env: NodeJS.ProcessEnv = {...process.env, CORTEX_STATE_DIR: state, CORTEX_PROPOSALS_DB: ''};
    delete env.CORTEX_WITHDRAWAL_WATERMARK;
    if (watermark !== undefined) env.CORTEX_WITHDRAWAL_WATERMARK = watermark;
    return spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', '--experimental-strip-types',
      join(import.meta.dirname, '..', 'src', 'cli.ts'), op, scope, db], {input: JSON.stringify(input), env, encoding: 'utf8'});
  };
  const ok = (op: string, input: unknown, watermark?: string) => {
    const done = run(op, input, watermark);
    assert.equal(done.status, 0, done.stderr);
    return JSON.parse(done.stdout);
  };
  const observe = (key: string, text: string) => ok('observe',
    {idempotency_key: key, source_ref: 'fixture:' + key, observed_at: '2026-01-01T00:00:00Z', text}).record_id as string;
  const revoke = (key: string, id: string) => ok('revoke', {idempotency_key: key, record_id: id, expected_version: 1, reason: 'x'});
  return {dir, db, state, ledger: db + '.withdrawn', run, ok, observe, revoke};
}

// Since SC-014 (rules 2 and 6) the operator carries the withdrawal key with the ledger: without it a ledger
// with marks cannot be checked and `restore` fails closed (tests/sc014_s4_restore_key.test.ts).
function carryKey(fromDir: string, toDir: string) {
  mkdirSync(join(toDir, 'state'), {recursive: true, mode: 0o700});
  copyFileSync(join(fromDir, 'state', 'withdrawal.key'), join(toDir, 'state', 'withdrawal.key'));
}

// Recomputes every hash of a hand-built bundle with a manifest, so that only the intended defect is left.
function reseal(bundle: any) {
  const {schema_version, namespace, records, withdrawals, departures, history, history_left_out, watermark} = bundle;
  const body = {schema_version, namespace, records, record_hashes: records.map(sha),
    withdrawals, withdrawal_hashes: withdrawals.map(sha), departures, history, history_left_out, watermark};
  return {...body, sha256: sha(body)};
}

// The shape every bundle had before that annex, and SC-006 A4: version 1, whose notes do not say their fields.
function firstVersion(bundle: any) {
  const records = bundle.records.map(({kind, project, entered_via, principal, ...record}: any) => record);
  return {schema_version: 1, namespace: bundle.namespace, records, record_hashes: records.map(sha)};
}

// One withdrawn and one kept source, and the bundle exported after the withdrawal.
function withdrawnScene() {
  const from = instance();
  const gone = from.observe('a', 'secretgone text');
  const kept = from.observe('b', 'plain kept text');
  from.revoke('r', gone);
  const bundle = from.ok('export', {});
  return {from, gone, kept, bundle, mark: markOf([gone])};
}

function refused(to: ReturnType<typeof instance>, bundle: unknown, mark: string, code: string) {
  const done = to.run('restore', bundle, mark);
  assert.equal(done.status, 1, `restore went through: ${done.stdout}`);
  assert.equal(JSON.parse(done.stderr).error, code);
  assert.deepEqual(to.ok('export', {}).records, [], 'a refused restore leaves the target empty');
}

test('A5-1: an export after a withdrawal is v4 (SC-008 A5), names the source and its revision, and carries no text', () => {
  const {gone, bundle, mark} = withdrawnScene();
  assert.equal(bundle.schema_version, 4);
  assert.deepEqual(bundle.withdrawals, [{record_id: gone, version: 2}]);
  assert.deepEqual(bundle.withdrawal_hashes, bundle.withdrawals.map(sha));
  assert.equal(bundle.watermark, mark);
  assert.doesNotMatch(JSON.stringify(bundle), /secretgone/);
  const none = instance();
  assert.deepEqual(none.ok('export', {}).withdrawals, [], 'an empty manifest is written as an empty list');
  assert.equal(none.ok('export', {}).watermark, zeroMark);
});

test('A5-2: a tampered or dropped manifest makes the bundle invalid', () => {
  const {from, kept, bundle, mark} = withdrawnScene();
  const {withdrawals, withdrawal_hashes, ...without} = bundle;
  const cases = [
    {...bundle, withdrawals: [{record_id: kept, version: 2}]},
    {...bundle, withdrawals: []},
    {...bundle, watermark: zeroMark},
    without,
    {...without, schema_version: 1},
    {...bundle, schema_version: 1},
    {...bundle, schema_version: 2},
    {...bundle, schema_version: 3},
    {...bundle, schema_version: 5},
  ];
  for (const damaged of cases) {
    const to = instance();
    copyFileSync(from.ledger, to.ledger);
    refused(to, damaged, mark, 'INVALID_BUNDLE');
  }
});

test('A5-3: a manifest entry for an absent record, or above the revision of the record, makes the bundle invalid', () => {
  const {from, gone, kept, bundle, mark} = withdrawnScene();
  for (const withdrawals of [
    [...bundle.withdrawals, {record_id: 'absent', version: 2}],
    [...bundle.withdrawals, {record_id: kept, version: 2}],
    [{record_id: gone, version: 2}, {record_id: gone, version: 2}],
    [{record_id: gone, version: 3}],
  ]) {
    const to = instance();
    copyFileSync(from.ledger, to.ledger);
    refused(to, reseal({...bundle, withdrawals}), mark, 'INVALID_BUNDLE');
  }
});

test('A5-4: a v1 bundle restores with a current ledger and watermark, with what the ledger names withdrawn', () => {
  const from = instance();
  const gone = from.observe('a', 'oldgone text');
  const kept = from.observe('b', 'plain kept text');
  const v1 = firstVersion(from.ok('export', {}));
  from.revoke('r', gone);
  const to = instance();
  copyFileSync(from.ledger, to.ledger);
  carryKey(from.dir, to.dir);
  assert.deepEqual(to.ok('restore', {...v1, sha256: sha(v1)}, markOf([gone])), {restored: 2});
  const text = new Map(to.ok('export', {}).records.map((r: any) => [r.id, r.text]));
  assert.equal(text.get(gone), null);
  assert.equal(text.get(kept), 'plain kept text');
});

test('A5-5 and A5-7: a source the manifest names is restored withdrawn and stays so after reopening', () => {
  const from = instance();
  const gone = from.observe('a', 'manifestgone text');
  const bundle = from.ok('export', {});
  const hand = reseal({...bundle, withdrawals: [{record_id: gone, version: 1}]});
  const to = instance();
  copyFileSync(from.ledger, to.ledger);
  to.ok('restore', hand, zeroMark);
  // Every command reopens the database, which rebuilds any missing index.
  for (let i = 0; i < 2; i++) {
    assert.deepEqual(to.ok('search', {query: 'manifestgone', limit: 5}).hits, []);
    const [record] = to.ok('export', {}).records;
    assert.equal(record.text, null);
    assert.equal(record.version, 2);
  }
  assert.ok(readFileSync(to.ledger, 'utf8').includes(gone), 'what the manifest named is now in the ledger');
});

test('A5-6: restore into the instance that exported it is TARGET_NOT_EMPTY and its withdrawals stay', () => {
  const {from, bundle, mark} = withdrawnScene();
  const done = from.run('restore', bundle, mark);
  assert.equal(done.status, 1);
  assert.equal(JSON.parse(done.stderr).error, 'TARGET_NOT_EMPTY');
  assert.deepEqual(from.ok('search', {query: 'secretgone', limit: 5}).hits, []);
});

test('A5-18: a watermark in a bundle that the ledger does not reach stops restore', () => {
  const {from, gone, bundle, mark} = withdrawnScene();
  const to = instance();
  copyFileSync(from.ledger, to.ledger);
  const done = to.run('restore', reseal({...bundle, watermark: markOf([gone, 'later'])}), mark);
  assert.equal(done.status, 1);
  assert.match(JSON.parse(done.stderr).detail, /^WITHDRAWAL_LEDGER_STALE: /);
});

test('rule 9: revoke and export report the current watermark, also on a replayed request', () => {
  const from = instance();
  const first = from.observe('a', 'one');
  const second = from.observe('b', 'two');
  assert.equal(from.revoke('r1', first).watermark, markOf([first]));
  assert.equal(from.revoke('r2', second).watermark, markOf([first, second]));
  assert.equal(from.revoke('r1', first).watermark, markOf([first, second]));
  assert.equal(from.ok('export', {}).watermark, markOf([first, second]));
});

// Review of PR #84: `withdraw` is a Store command only, so its reply is checked in process.
test('rule 9: withdraw reports the current watermark, also on a replayed request', () => {
  const {db, state} = instance();
  const saved = process.env.CORTEX_STATE_DIR;
  process.env.CORTEX_STATE_DIR = state;
  const store = new Store(db);
  try {
    const run = (op: Parameters<Store['execute']>[1], input: unknown) =>
      store.execute({principal: 'p', namespace: 'ns'}, op, input) as any;
    const observe = (key: string, text: string) => run('observe',
      {idempotency_key: key, source_ref: 'fixture:' + key, observed_at: '2026-01-01T00:00:00Z', text}).record_id as string;
    const first = observe('a', 'one');
    const second = observe('b', 'two');
    const reason = observe('why', 'reason text');
    const withdraw = (key: string, id: string) => run('withdraw',
      {idempotency_key: key, record_ids: [id], reason_record_id: reason});
    const receipt = withdraw('w1', first);
    assert.equal(receipt.watermark, markOf([first]));
    assert.deepEqual(withdraw('w1', first), receipt);
    assert.equal(withdraw('w2', second).watermark, markOf([first, second]));
    // The replay of the first request keeps its receipt and reports the watermark due now.
    assert.deepEqual(withdraw('w1', first), {...receipt, watermark: markOf([first, second])});
  } finally {
    store.close();
    if (saved === undefined) delete process.env.CORTEX_STATE_DIR;
    else process.env.CORTEX_STATE_DIR = saved;
  }
});

test('rule 10: a refused restore creates neither the ledger nor the mirror, so retrying changes nothing', () => {
  const {bundle, mark} = withdrawnScene();
  const to = instance();
  for (const required of [zeroMark, mark, zeroMark]) {
    const done = to.run('restore', bundle, required);
    assert.equal(done.status, 1);
    assert.match(JSON.parse(done.stderr).detail, /^WITHDRAWAL_LEDGER_MISSING: /);
    assert.equal(existsSync(to.ledger), false);
    assert.equal(existsSync(join(to.state, 'withdrawn')), false);
  }
});

test('rule 12: a ledger that cannot take the new entry stops the withdrawal and every watermark', () => {
  const from = instance();
  const id = from.observe('a', 'stillhere text');
  // A truncated last line: whatever is appended is glued to it and is not an entry of the ledger.
  appendFileSync(from.ledger, '{"namespace":');
  const done = from.run('revoke', {idempotency_key: 'r', record_id: id, expected_version: 1, reason: 'x'});
  assert.equal(done.status, 1, done.stdout);
  assert.equal(JSON.parse(done.stderr).error, 'UNAVAILABLE');
  assert.match(JSON.parse(done.stderr).detail, /^WITHDRAWAL_LEDGER_UNREADABLE: /);
  // The revoke rolled back: nothing reports a withdrawal the ledger does not hold.
  assert.equal(from.ok('search', {query: 'stillhere', limit: 5}).hits.length, 1);
});

// Review r1 of the implementation (P2-2): a watermark is never reported for a ledger restore would refuse.
function truncatedLedgerScene() {
  const from = instance();
  const id = from.observe('a', 'stillhere text');
  appendFileSync(from.ledger, '{"namespace":');
  const revoke = () => from.run('revoke', {idempotency_key: 'r', record_id: id, expected_version: 1, reason: 'x'});
  const mirrored = () => {
    const dir = join(from.state, 'withdrawn');
    return existsSync(dir) ? readdirSync(dir).map((file) => readFileSync(join(dir, file), 'utf8')).join('') : '';
  };
  return {from, id, revoke, mirrored};
}

const unreadable = (done: {status: number | null; stdout: string; stderr: string}) => {
  assert.equal(done.status, 1, `went through: ${done.stdout}`);
  assert.equal(JSON.parse(done.stderr).error, 'UNAVAILABLE');
  assert.match(JSON.parse(done.stderr).detail, /^WITHDRAWAL_LEDGER_UNREADABLE: /);
};

test('r1-P2-2: after reopening, a ledger with a malformed line still stops revoke and export', () => {
  const {from, revoke} = truncatedLedgerScene();
  for (let i = 0; i < 2; i++) unreadable(revoke());
  unreadable(from.run('export', {}));
});

test('r1-P2-2: a revoke refused for a malformed ledger leaves no entry in the mirror', () => {
  const {id, revoke, mirrored} = truncatedLedgerScene();
  unreadable(revoke());
  assert.ok(!mirrored().includes(id), 'the refused revoke is in the mirror');
});

test('r1-P2-2: the error says how to remove the line, and doing so lets revoke and restore work', () => {
  const {from, id, revoke} = truncatedLedgerScene();
  const bundle = (() => {
    // A v1 bundle taken while the ledger was still good.
    const good = readFileSync(from.ledger, 'utf8').replace('{"namespace":', '');
    const bad = readFileSync(from.ledger, 'utf8');
    writeFileSync(from.ledger, good);
    const exported = from.ok('export', {});
    writeFileSync(from.ledger, bad);
    return firstVersion(exported);
  })();
  const done = revoke();
  unreadable(done);
  assert.match(JSON.parse(done.stderr).detail, /delete the malformed line/);
  const lines = readFileSync(from.ledger, 'utf8').split('\n').filter((line) => {
    if (!line) return false;
    try { JSON.parse(line); return true; } catch { return false; }
  });
  writeFileSync(from.ledger, lines.map((line) => line + '\n').join(''));
  const ok = revoke();
  assert.equal(ok.status, 0, ok.stderr);
  const {watermark} = JSON.parse(ok.stdout);
  assert.equal(watermark, markOf([id]));
  const to = instance();
  copyFileSync(from.ledger, to.ledger);
  assert.deepEqual(to.ok('restore', {...bundle, sha256: sha(bundle)}, watermark), {restored: 1});
});

// A last line that is whole but has lost its line feed is still an entry: appending must not glue to it.
for (const which of ['ledger', 'mirror'] as const) {
  test(`rule 12: a revoke completes a ${which} whose last line has no line feed, without damaging it`, () => {
    const from = instance();
    const first = from.observe('a', 'one');
    const second = from.observe('b', 'two');
    from.revoke('r1', first);
    const dir = join(from.state, 'withdrawn');
    const file = which === 'ledger' ? from.ledger : join(dir, readdirSync(dir)[0]);
    writeFileSync(file, readFileSync(file, 'utf8').replace(/\n$/, ''));
    assert.equal(from.revoke('r2', second).watermark, markOf([first, second]));
    const lines = readFileSync(file, 'utf8').split('\n').filter(Boolean);
    assert.deepEqual(lines.map((line) => JSON.parse(line).id), [first, second]);
  });
}

test('rule 12: a namespace without records reports no watermark for a ledger with a malformed line', () => {
  const entry = (id: string) => JSON.stringify({namespace: 'ns', id}) + '\n';
  for (const content of [entry('x') + '{"namespace":\n' + entry('y'), entry('x') + '{"namespace":"ns","id":']) {
    const empty = instance();
    empty.ok('export', {}); // the database exists and holds nothing
    writeFileSync(empty.ledger, content);
    unreadable(empty.run('export', {}));
  }
});
