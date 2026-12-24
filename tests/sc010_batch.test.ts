// SC-010 acceptance criteria B2, B3, B6, B8 to B11 and B13 to B16, through the real CLI. B14 is
// held by `fails`, which compares the whole of stderr in every failure below.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { Store } from '../src/store.ts';
import { batchOf, filler, observation, retirement, workspace } from './support/batch.ts';

const scope = {principal: 'fixture', namespace: 'one'};
const MARKER = 'SYNTHETIC-MARKER-5c1a';

function seeded(t: TestContext) {
  const ws = workspace(t);
  const first = ws.ok('batch', batchOf([observation('a', `${MARKER} alpha`), observation('b', `${MARKER} beta`),
    observation('c', `${MARKER} gamma`)])).observe;
  return {...ws, a: first[0].record_id, b: first[1].record_id, c: first[2].record_id};
}

test('the reply lists one entry per item in input order, with a watermark only when retiring', t => {
  const ws = workspace(t);
  const added = ws.ok('batch', batchOf([observation('one'), observation('two')]));
  assert.deepEqual(Object.keys(added), ['observe', 'retire']);
  assert.deepEqual(added.retire, []);
  for (const item of added.observe) {
    assert.deepEqual(Object.keys(item), ['record_id', 'version', 'receipt', 'replayed', 'state']);
    assert.deepEqual([item.version, item.replayed, item.state], [1, false, 'active']);
  }
  const retired = ws.ok('batch', batchOf(undefined, [retirement(added.observe[1].record_id),
    retirement(added.observe[0].record_id)]));
  assert.deepEqual(Object.keys(retired), ['observe', 'retire', 'watermark']);
  assert.deepEqual(retired.retire.map(item => [item.record_id, item.version, item.state]),
    [[added.observe[1].record_id, 2, 'withdrawn'], [added.observe[0].record_id, 2, 'withdrawn']]);
  assert.match(retired.watermark!, /^2:[0-9a-f]{64}$/);
});

test('B2: the first failing item is named and nothing changes', t => {
  const ws = seeded(t);
  ws.ok('revoke', retirement(ws.c, 'gone'));
  const before = {state: ws.state(), ledger: ws.ledger(), hits: ws.hits(MARKER)};
  const fill = (count: number) => Array.from({length: count}, (_, i) => observation(`fill-${i}`, `${MARKER} ${i}`));
  const unchanged = () => assert.deepEqual({state: ws.state(), ledger: ws.ledger(), hits: ws.hits(MARKER)}, before);
  const last = (items: unknown[]) => ws.cli('batch', batchOf(fill(500 - items.length), items));

  // A batch of 500 whose last item is stale, missing or in conflict.
  ws.fails(last([retirement(ws.c, 'again')]), {error: 'STALE_VERSION', item: {list: 'retire', index: 0}});
  ws.fails(last([retirement(ws.a), retirement('no-such-record')]),
    {error: 'NOT_FOUND', item: {list: 'retire', index: 1}});
  ws.fails(ws.cli('batch', batchOf([...fill(499), observation('a', `${MARKER} other`)])),
    {error: 'CONFLICT', item: {list: 'observe', index: 499}});
  ws.fails(ws.cli('batch', batchOf(undefined, [retirement(ws.c, 'withdrawn-already', 2)])),
    {error: 'ALREADY_REVOKED', item: {list: 'retire', index: 0}});
  unchanged();

  // State failures in both lists: the `observe` one, whatever the order in the object.
  ws.fails(ws.cli('batch', {schema_version: 1, retire: [retirement('no-such-record')],
    observe: [observation('new'), observation('b', 'different')]}),
  {error: 'CONFLICT', item: {list: 'observe', index: 1}});
  unchanged();

  // An invalid shape in `retire` is reported before a conflict in `observe`, without opening the database.
  const absent = join(ws.dir, 'absent.sqlite');
  ws.fails(ws.cli('batch', batchOf([observation('a', 'different')], [{...retirement(ws.b), expected_version: 0}]),
    {}, absent), {error: 'INVALID_INPUT', item: {list: 'retire', index: 0}});
  assert.equal(existsSync(absent), false);
  unchanged();
});

test('B3: invalid input and an expired identity fail before the database file exists', t => {
  const ws = workspace(t);
  const invalid = {error: 'INVALID_INPUT'};
  const at = (list: string, index: number) => ({...invalid, item: {list, index}});
  const items = (count: number) => Array.from({length: count}, (_, i) => observation(`k${i}`));
  const cases: Array<[unknown, Record<string, unknown>]> = [
    [batchOf(items(501)), {error: 'LIMIT_EXCEEDED'}],
    [batchOf(items(300), Array.from({length: 201}, (_, i) => retirement(`r${i}`))), {error: 'LIMIT_EXCEEDED'}],
    [JSON.stringify(batchOf(items(1))) + ' '.repeat(8 * 1024 * 1024), {error: 'LIMIT_EXCEEDED'}],
    [{...batchOf(items(1)), namespace: 'other'}, invalid],
    [{observe: items(1)}, invalid],
    [{...batchOf(items(1)), schema_version: 2}, invalid],
    [batchOf(), invalid],
    [batchOf([], []), invalid],
    [{schema_version: 1, observe: {}}, invalid],
    [[batchOf(items(1))], invalid],
    [batchOf([observation('k'), {...observation('l'), namespace: 'one'}]), at('observe', 1)],
    [batchOf([observation('k'), null]), at('observe', 1)],
    [batchOf(undefined, [{...retirement('r'), note: MARKER}]), at('retire', 0)],
    [batchOf([observation('k', 'x'.repeat(65537))]), at('observe', 0)],
    [batchOf([{...observation('k'), observed_at: MARKER}]), at('observe', 0)],
    [batchOf([observation('k'), observation('l'), observation('k')]), at('observe', 2)],
    [batchOf(undefined, [retirement('r', 'x'), retirement('s', 'x')]), at('retire', 1)],
    [batchOf(undefined, [retirement('r', 'x'), retirement('r', 'y')]), at('retire', 1)],
  ];
  for (const [input, expected] of cases) ws.fails(ws.cli('batch', input), expected);
  writeFileSync(ws.scope, JSON.stringify({...scope, expires_at: '2020-01-01T00:00:00Z'}));
  ws.fails(ws.cli('batch', batchOf(items(1))), {error: 'IDENTITY_EXPIRED'});
  assert.equal(existsSync(ws.database), false);
});

test('the same key may be used in both lists, and a batch of exactly 500 items fits', t => {
  const ws = workspace(t);
  const first = ws.ok('batch', batchOf([observation('same')])).observe[0].record_id;
  const reply = ws.ok('batch', batchOf(Array.from({length: 499}, (_, i) => observation(`n${i}`)),
    [retirement(first, 'same')]));
  assert.equal(reply.observe.length + reply.retire.length, 500);
});

test('B6: replacing 3 sections of a 10-section document is one commit', t => {
  const ws = workspace(t);
  const sections = (revision: number, numbers: number[]) =>
    numbers.map(n => observation(`doc:s${n}:r${revision}`, `section ${n} revision ${revision}`));
  const first = ws.ok('batch', batchOf(sections(1, [0, 1, 2, 3, 4, 5, 6, 7, 8, 9]))).observe;
  const untouched = ws.state().records.filter(row => first.slice(3).some(item => item.record_id === row.id));
  const reply = ws.ok('batch', batchOf(sections(2, [0, 1, 2]), first.slice(0, 3).map(item => retirement(item.record_id))));
  assert.deepEqual(ws.hits('revision 2'), reply.observe.map(item => item.record_id).sort());
  assert.deepEqual(ws.hits('revision 1'), first.slice(3).map(item => item.record_id).sort());
  const rows = ws.state().records;
  for (const item of first.slice(0, 3)) assert.equal(rows.find(row => row.id === item.record_id)!.text, null);
  assert.deepEqual(rows.filter(row => first.slice(3).some(item => item.record_id === row.id)), untouched);
});

test('B8: the single commands and a batch share keys and receipts', t => {
  const ws = workspace(t);
  const single = ws.ok<{record_id: string; receipt: string}>('observe', observation('first'));
  const replayed = ws.ok('batch', batchOf([observation('first')])).observe[0];
  assert.deepEqual(replayed, {...single, replayed: true, state: 'active'});

  const batched = ws.ok('batch', batchOf([observation('second')])).observe[0];
  assert.deepEqual(ws.ok('observe', observation('second')),
    {record_id: batched.record_id, version: 1, receipt: batched.receipt});
  assert.equal(ws.state().records.length, 2);

  // Retirements too: the lookup of the key comes before the version check.
  const revoked = ws.ok<{receipt: string; watermark: string}>('revoke', retirement(single.record_id, 'gone'));
  const again = ws.ok('batch', batchOf(undefined, [retirement(single.record_id, 'gone')]));
  assert.deepEqual([again.retire[0].receipt, again.retire[0].replayed, again.watermark],
    [revoked.receipt, true, revoked.watermark]);
  const retired = ws.ok('batch', batchOf(undefined, [retirement(batched.record_id, 'gone-2')]));
  const viaRevoke = ws.ok<{receipt: string; watermark: string}>('revoke', retirement(batched.record_id, 'gone-2'));
  assert.deepEqual([viaRevoke.receipt, viaRevoke.watermark], [retired.retire[0].receipt, retired.watermark]);
});

test('B9: text A, B, then A again with a key per revision gives three records, the last one active', t => {
  const ws = workspace(t);
  const a1 = ws.ok('batch', batchOf([observation('doc:s1:r1', 'text A')])).observe[0];
  const b = ws.ok('batch', batchOf([observation('doc:s1:r2', 'text B')], [retirement(a1.record_id)])).observe[0];
  // Since SC-014, bringing back a retired text takes the express answer that names the record that held it.
  const revert = [observation('doc:s1:r3', 'text A')];
  const stopped = ws.cli('batch', batchOf(revert, [retirement(b.record_id)]));
  assert.equal(stopped.status, 1, stopped.stdout);
  const error = JSON.parse(stopped.stderr);
  assert.deepEqual([error.error, error.items], ['WITHDRAWN_BEFORE', [{list: 'observe', index: 0, record_ids: [a1.record_id]}]]);
  const a2 = ws.ok('batch', batchOf([{...revert[0], despite_withdrawal: [a1.record_id]}], [retirement(b.record_id)])).observe[0];
  assert.equal(new Set([a1, b, a2].map(item => item.record_id)).size, 3);
  assert.deepEqual(ws.hits('text '), [a2.record_id]);
  const again = ws.ok('batch', batchOf([observation('doc:s1:r1', 'text A')])).observe[0];
  assert.deepEqual([again.record_id, again.version, again.replayed, again.state], [a1.record_id, 1, true, 'withdrawn']);
});

// A claim supported by `a` alone, with `b` derived from `a`.
function claimOn(database: string, a: string, b: string): string {
  const store = new Store(database);
  try {
    return (store.execute(scope, 'claim_add', {statement: 'a synthetic conclusion', idempotency_key: 'claim',
      support: [{record_id: a, group: 'g'}, {record_id: b, derived_from: a}]}) as {claim_id: string}).claim_id;
  } finally {
    store.close();
  }
}

test('B10: retiring the only support of a claim erases what derives from it', t => {
  const ws = seeded(t);
  const claim = claimOn(ws.database, ws.a, ws.b);
  ws.ok('batch', batchOf(undefined, [retirement(ws.a)]));
  const derived = ws.state().records.find(row => row.id === ws.b)!;
  assert.deepEqual([derived.version, derived.text], [2, null]);
  const store = new Store(ws.database);
  t.after(() => store.close());
  const view = store.execute(scope, 'claim_view', {claim_id: claim, view: 'status'}) as {state: string};
  assert.notEqual(view.state, 'current');
  assert.ok(!('conclusion' in view));
});

test('B11: a bundle exported before a batch retirement does not bring the text back', t => {
  const ws = seeded(t);
  const bundle = ws.ok<object>('export', {});
  const {watermark} = ws.ok('batch', batchOf(undefined, [retirement(ws.a)]));
  const target = join(ws.dir, 'restored.sqlite');
  copyFileSync(ws.database + '.withdrawn', target + '.withdrawn');
  ws.ok('restore', bundle, {CORTEX_WITHDRAWAL_WATERMARK: watermark!}, target);
  const row = ws.state(target).records.find(record => record.id === ws.a)!;
  assert.deepEqual([row.version, row.text], [2, null]);
});

test('B13: retirements over a ledger with a malformed line apply nothing', t => {
  const ws = seeded(t);
  writeFileSync(ws.database + '.withdrawn', ws.ledger() + 'not json\n');
  const before = {state: ws.state(), ledger: ws.ledger()};
  const revoke = ws.cli('revoke', retirement(ws.a));
  const batch = ws.cli('batch', batchOf([observation('new')], [retirement(ws.a)]));
  assert.match(revoke.stderr, /WITHDRAWAL_LEDGER_UNREADABLE/);
  ws.fails(batch, JSON.parse(revoke.stderr));
  assert.deepEqual({state: ws.state(), ledger: ws.ledger()}, before);
});

test('B15: a later batch that retires a derived record with expected_version 1 is stale', t => {
  const ws = seeded(t);
  claimOn(ws.database, ws.a, ws.b);
  ws.ok('batch', batchOf(undefined, [retirement(ws.a)]));
  const before = ws.state();
  ws.fails(ws.cli('batch', batchOf([observation('new')], [retirement(ws.b, 'later')])),
    {error: 'STALE_VERSION', item: {list: 'retire', index: 0}});
  assert.deepEqual(ws.state(), before);
  assert.equal(before.records.find(row => row.id === ws.b)!.version, 2);
});

test('within one batch a record and what derives from it can both be retired', t => {
  const ws = seeded(t);
  claimOn(ws.database, ws.a, ws.b);
  const reply = ws.ok('batch', batchOf(undefined, [retirement(ws.a), retirement(ws.b)]));
  assert.equal(reply.retire.length, 2);
  assert.match(reply.watermark!, /^2:/);
});

// One root and `count - 1` records derived from it.
function cascade(t: TestContext, count: number) {
  const ws = workspace(t);
  const ids: string[] = [];
  for (let from = 0; from < count; from += 500) {
    ids.push(...ws.ok('batch', batchOf(Array.from({length: Math.min(500, count - from)},
      (_, i) => observation(`d${from + i}`, filler(`derived ${from + i}`, 64))))).observe.map(item => item.record_id));
  }
  const store = new Store(ws.database);
  try {
    for (let from = 1; from < ids.length; from += 63) {
      store.execute(scope, 'claim_add', {statement: 'a synthetic conclusion', idempotency_key: `c${from}`,
        support: [{record_id: ids[0]}, ...ids.slice(from, from + 63).map(id => ({record_id: id, derived_from: ids[0]}))]});
    }
  } finally {
    store.close();
  }
  return {...ws, root: ids[0]};
}

// What the mirror of the ledger, under the state directory of this run, holds for this database.
const mirrored = (ws: ReturnType<typeof workspace>) => {
  const state = process.env.CORTEX_STATE_DIR!;
  const real = createHash('sha256').update(realpathSync(ws.database)).digest('hex');
  const file = join(state, 'withdrawn', `${real}.jsonl`);
  return existsSync(file) ? readFileSync(file, 'utf8') : '';
};
test('B16: 1001 withdrawn records is over the limit and leaves everything as it was', t => {
  const ws = cascade(t, 1001);
  const all = () => ({sibling: ws.ledger(), mirror: mirrored(ws), state: ws.state(), hits: ws.hits('derived')});
  const before = all();
  ws.fails(ws.cli('batch', batchOf([observation('new')], [retirement(ws.root)])),
    {error: 'LIMIT_EXCEEDED', limit: 'withdrawn_records'});
  assert.deepEqual(all(), before);
  assert.deepEqual([before.sibling, before.mirror], ['', '']);

  // An item error is reported before the limit.
  ws.fails(ws.cli('batch', batchOf(undefined, [retirement(ws.root), retirement('no-such-record')])),
    {error: 'NOT_FOUND', item: {list: 'retire', index: 1}});
});

test('records left unsettled by an earlier command count against the limit', t => {
  const ws = cascade(t, 1000);
  const other = ws.ok('batch', batchOf([observation('other')])).observe[0].record_id;
  const reason = ws.ok('batch', batchOf([observation('reason')])).observe[0].record_id;
  // A withdrawal interrupted before its recomputation, past the traversal bound: the derived stay unsettled.
  const store = new Store(ws.database, false, undefined, undefined,
    {traversalBound: 1, afterWithdrawalRecorded: () => { throw new Error('interrupted'); }});
  try {
    assert.throws(() => store.execute(scope, 'withdraw',
      {record_ids: [ws.root], reason_record_id: reason, idempotency_key: 'w'}), /interrupted/);
  } finally {
    store.close();
  }
  // 999 unsettled and one named are 1000: at the limit. Two named are over it.
  const extra = ws.ok('batch', batchOf([observation('extra')])).observe[0].record_id;
  ws.fails(ws.cli('batch', batchOf(undefined, [retirement(other), retirement(extra)])),
    {error: 'LIMIT_EXCEEDED', limit: 'withdrawn_records'});
  const reply = ws.ok('batch', batchOf(undefined, [retirement(other)]));
  assert.equal(reply.retire.length, 1);
  assert.ok(mirrored(ws).includes(other), 'the path read above is the mirror');
  assert.equal(ws.state().records.filter(row => row.version === 2).length, 1001);
});
