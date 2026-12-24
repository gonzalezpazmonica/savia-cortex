import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, test } from 'node:test';
import { Store } from '../src/store.ts';

// Contract of SC-007 annex A5, rules 9 to 12 (amendment of 2026-12-22): restore without a current
// withdrawal ledger and watermark stops and says why.

const dirs: string[] = [];
after(() => { for (const dir of dirs) rmSync(dir, {recursive: true, force: true}); });

// One instance: its own directory, database and state directory, as on another machine.
function instance() {
  const dir = mkdtempSync(join(tmpdir(), 'cortex-a5-'));
  dirs.push(dir);
  const scope = join(dir, 'scope.json');
  writeFileSync(scope, JSON.stringify({principal: 'p', namespace: 'ns'}));
  const db = join(dir, 'a.db');
  const run = (op: string, input: unknown, watermark?: string) => {
    const env: NodeJS.ProcessEnv = {...process.env, CORTEX_STATE_DIR: join(dir, 'state'), CORTEX_PROPOSALS_DB: ''};
    delete env.CORTEX_WITHDRAWAL_WATERMARK;
    if (watermark !== undefined) env.CORTEX_WITHDRAWAL_WATERMARK = watermark;
    return spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', '--experimental-strip-types',
      join(import.meta.dirname, '..', 'src', 'cli.ts'), op, scope, db], {input: JSON.stringify(input), env, encoding: 'utf8'});
  };
  const ok = (op: string, input: unknown) => {
    const done = run(op, input);
    assert.equal(done.status, 0, done.stderr);
    return JSON.parse(done.stdout);
  };
  return {dir, db, ledger: db + '.withdrawn', run, ok};
}

// Since SC-014 (rules 2 and 6) the operator carries the withdrawal key with the ledger: without it a ledger
// with marks cannot be checked and `restore` fails closed (tests/sc014_s4_restore_key.test.ts).
function carryKey(fromDir: string, toDir: string) {
  mkdirSync(join(toDir, 'state'), {recursive: true, mode: 0o700});
  copyFileSync(join(fromDir, 'state', 'withdrawal.key'), join(toDir, 'state', 'withdrawal.key'));
}

// Rule 9: `<n>:<sha256>` over the first n distinct record ids of the namespace, in ledger order.
function watermark(ledger: string): string {
  const ids = [...new Set(readFileSync(ledger, 'utf8').split('\n').filter(Boolean)
    .map((line) => JSON.parse(line) as {namespace: string; id: string})
    .filter((entry) => entry.namespace === 'ns').map((entry) => entry.id))];
  return `${ids.length}:${createHash('sha256').update(ids.map((id) => id + '\n').join('')).digest('hex')}`;
}

// A bundle exported before two revocations, with the ledger as it was after the first one only.
function source() {
  const from = instance();
  const observe = (key: string, text: string) => from.ok('observe',
    {idempotency_key: key, source_ref: 'fixture:' + key, observed_at: '2026-01-01T00:00:00Z', text}).record_id as string;
  const first = observe('a', 'firstgone text');
  const second = observe('b', 'secondgone text');
  const kept = observe('c', 'plain kept text');
  const bundle = from.ok('export', {});
  const revoke = (key: string, id: string) => from.ok('revoke',
    {idempotency_key: key, record_id: id, expected_version: 1, reason: 'x'});
  revoke('r1', first);
  const older = join(from.dir, 'older.withdrawn');
  copyFileSync(from.ledger, older);
  const olderMark = watermark(older);
  revoke('r2', second);
  return {dir: from.dir, bundle, first, second, kept, older, olderMark, ledger: from.ledger, current: watermark(from.ledger)};
}

function refuses(to: ReturnType<typeof instance>, bundle: unknown, mark: string | undefined, reason: string) {
  const done = to.run('restore', bundle, mark);
  assert.equal(done.status, 1, `restore went through: ${done.stdout}`);
  const error = JSON.parse(done.stderr);
  assert.equal(error.error, 'UNAVAILABLE');
  assert.match(String(error.detail), new RegExp('^' + reason + ': .+'));
  // Read from the database itself: with a damaged ledger, export fails (rule 12) instead of listing nothing.
  const db = new DatabaseSync(to.db, {readOnly: true});
  try {
    assert.equal(db.prepare('SELECT count(*) AS n FROM records').get()!.n, 0, 'a refused restore leaves the target empty');
  } finally {
    db.close();
  }
}

test('A5-10: pre-withdrawal bundle, new instance, current ledger and watermark: the text does not come back', () => {
  const from = source();
  // A watermark older than the ledger is satisfied too: the ledger reaches it and goes further.
  for (const mark of [from.current, from.olderMark]) {
    const to = instance();
    copyFileSync(from.ledger, to.ledger);
    carryKey(from.dir, to.dir);
    const done = to.run('restore', from.bundle, mark);
    assert.equal(done.status, 0, done.stderr);
    const text = new Map(to.ok('export', {}).records.map((r: {id: string; text: string | null}) => [r.id, r.text]));
    for (const id of [from.first, from.second]) assert.equal(text.get(id), null);
    assert.equal(text.get(from.kept), 'plain kept text');
    assert.deepEqual(to.ok('search', {query: 'gone', limit: 5}).hits, []);
  }
});

test('A5-11: new instance without the ledger: restore stops and says why', () => {
  const from = source();
  const to = instance();
  assert.equal(existsSync(to.ledger), false);
  refuses(to, from.bundle, from.current, 'WITHDRAWAL_LEDGER_MISSING');
});

test('A5-11: a watermark of zero withdrawals does not make a missing ledger acceptable', () => {
  const from = source();
  const zero = '0:' + createHash('sha256').update('').digest('hex');
  refuses(instance(), from.bundle, zero, 'WITHDRAWAL_LEDGER_MISSING');
});

test('A5-12: ledger older than the watermark: restore stops and says why', () => {
  const from = source();
  const to = instance();
  copyFileSync(from.older, to.ledger);
  refuses(to, from.bundle, from.current, 'WITHDRAWAL_LEDGER_STALE');
});

test('A5-12: a ledger with as many entries but other ids does not reach the watermark', () => {
  const from = source();
  const to = instance();
  writeFileSync(to.ledger, ['x', 'y'].map((id) => JSON.stringify({namespace: 'ns', id}) + '\n').join(''));
  refuses(to, from.bundle, from.current, 'WITHDRAWAL_LEDGER_STALE');
});

test('A5-13: ledger present but no watermark: restore stops and says why', () => {
  const from = source();
  const to = instance();
  copyFileSync(from.ledger, to.ledger);
  refuses(to, from.bundle, undefined, 'WITHDRAWAL_WATERMARK_MISSING');
});

// Review r1 of the amendment, P2-1: a withdrawal past the traversal bound, interrupted before recomputation.
test('A5-14: the ledger names the derived sources of an interrupted withdrawal, so their text does not come back', () => {
  const from = instance();
  const scope = {principal: 'p', namespace: 'ns'};
  const state = process.env.CORTEX_STATE_DIR;
  process.env.CORTEX_STATE_DIR = join(from.dir, 'state');
  try {
    let store = new Store(from.db);
    const run = (op: Parameters<Store['execute']>[1], input: unknown) => store.execute(scope, op, input) as any;
    const observe = (key: string, text: string) => run('observe',
      {idempotency_key: key, source_ref: 'fixture:' + key, observed_at: '2026-01-01T00:00:00Z', text}).record_id as string;
    const root = observe('root', 'rootgone text');
    const child = observe('child', 'derivedgone one');
    const grandchild = observe('grand', 'derivedgone two');
    const reason = observe('why', 'reason text');
    run('claim_add', {idempotency_key: 'c', statement: 's', support: [{record_id: root, group: 'g'},
      {record_id: child, derived_from: root}, {record_id: grandchild, derived_from: child}]});
    const bundle = run('export', {});
    store.close();
    store = new Store(from.db, false, undefined, undefined,
      {traversalBound: 1, afterWithdrawalRecorded: () => { throw new Error('interrupted'); }});
    assert.throws(() => run('withdraw', {idempotency_key: 'w', reason_record_id: reason, record_ids: [root]}), /interrupted/);
    store.close();
    // Rule 12, read before anything reopens the database: the ledger itself names the source and all that
    // derives from it, and nothing else. An empty search alone would not show that it is complete.
    const named = readFileSync(from.ledger, 'utf8').split('\n').filter(Boolean)
      .map((line) => JSON.parse(line) as {namespace: string; id: string})
      .filter((entry) => entry.namespace === 'ns').map((entry) => entry.id);
    assert.deepEqual([...new Set(named)].sort(), [root, child, grandchild].sort(), 'the ledger misses derived sources');
    const to = instance();
    copyFileSync(from.ledger, to.ledger);
    carryKey(from.dir, to.dir);
    const done = to.run('restore', bundle, watermark(from.ledger));
    assert.equal(done.status, 0, done.stderr);
    assert.deepEqual(to.ok('search', {query: 'derivedgone', limit: 5}).hits, [], 'derived text came back');
  } finally {
    if (state === undefined) delete process.env.CORTEX_STATE_DIR;
    else process.env.CORTEX_STATE_DIR = state;
  }
});

const zeroMark = '0:' + createHash('sha256').update('').digest('hex');

test('A5-15: a namespace with no withdrawals restores on a new instance with its empty ledger and the zero watermark', () => {
  const from = instance();
  from.ok('observe', {idempotency_key: 'a', source_ref: 'fixture:a', observed_at: '2026-01-01T00:00:00Z', text: 'plain kept text'});
  const bundle = from.ok('export', {});
  assert.equal(readFileSync(from.ledger, 'utf8'), '');
  const to = instance();
  copyFileSync(from.ledger, to.ledger);
  const done = to.run('restore', bundle, zeroMark);
  assert.equal(done.status, 0, done.stderr);
  assert.equal(to.ok('search', {query: 'kept', limit: 5}).hits.length, 1);
});

test('A5-12: an empty ledger does not reach a watermark above zero', () => {
  const from = source();
  const to = instance();
  writeFileSync(to.ledger, '');
  refuses(to, from.bundle, from.current, 'WITHDRAWAL_LEDGER_STALE');
});

test('A5-16: a ledger with a malformed line stops restore and says why', () => {
  const from = source();
  const to = instance();
  writeFileSync(to.ledger, readFileSync(from.ledger, 'utf8') + 'not json\n');
  refuses(to, from.bundle, from.current, 'WITHDRAWAL_LEDGER_UNREADABLE');
});

test('A5-17: a watermark with an invalid format stops restore and says why', () => {
  const from = source();
  for (const mark of ['2', 'x:' + 'a'.repeat(64), '2:abc']) {
    const to = instance();
    copyFileSync(from.ledger, to.ledger);
    refuses(to, from.bundle, mark, 'WITHDRAWAL_WATERMARK_INVALID');
  }
});
