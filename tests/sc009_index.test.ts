import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test, type TestContext } from 'node:test';
import { Store, type StoreOptions } from '../src/store.ts';
import { ledgeredTarget } from './support/restore_gate.ts';

// SC-009 step 1: the relevance index and its guarantees (R-1 to R-4). Synthetic data only.
const A = {principal: 'fixture', namespace: 'alpha'};
const B = {principal: 'fixture', namespace: 'beta'};
type Scope = typeof A;
type Json = Record<string, any>;

function temp(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'cortex-sc009-'));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  return join(dir, 'store.sqlite');
}

function writer(t: TestContext, path: string, options: StoreOptions = {}) {
  const store = new Store(path, false, undefined, undefined, options);
  let open = true;
  const close = () => { if (open) { open = false; store.close(); } };
  t.after(close);
  let key = 0;
  const observe = (scope: Scope, ref: string, text: string) =>
    (store.execute(scope, 'observe', {source_ref: ref, observed_at: '2026-12-01T10:00:00Z', text,
      idempotency_key: `k${++key}-${ref}`}) as {record_id: string}).record_id;
  const revoke = (scope: Scope, id: string) =>
    store.execute(scope, 'revoke', {record_id: id, expected_version: 1, reason: 'fixture', idempotency_key: `rv-${id}`});
  return {store, observe, revoke, close};
}

const find = (store: Store, scope: Scope, query: string, limit = 50) =>
  store.execute(scope, 'find', {query, limit}) as Json;
const refs = (result: Json) => result.hits.map((hit: Json) => hit.source_ref);

function sql<T>(path: string, run: (db: DatabaseSync) => T): T {
  const db = new DatabaseSync(path);
  try { return run(db); } finally { db.close(); }
}

const tableOf = (db: DatabaseSync, namespace: string) =>
  'rel_ns_' + db.prepare('SELECT id FROM namespaces WHERE name=?').get(namespace)!.id;

/** source_ref and bm25 score of every indexed record that matches, straight from the index. */
const scores = (path: string, namespace: string, match: string) => sql(path, db => {
  const table = tableOf(db, namespace);
  return db.prepare(`SELECT r.source_ref AS ref, bm25(${table}, 4.0, 1.0) AS score FROM ${table}
    JOIN records r ON r.rowid=${table}.rowid WHERE ${table} MATCH ? ORDER BY r.source_ref`).all(match)
    .map(row => [String(row.ref), Number(row.score)]);
});

const indexed = (path: string, namespace: string) => sql(path, db =>
  db.prepare(`SELECT r.source_ref AS ref FROM ${tableOf(db, namespace)} i JOIN records r ON r.rowid=i.rowid
    ORDER BY r.source_ref`).all().map(row => String(row.ref)));

// A row no record has, put in the index from outside: a rebuild drops it, a row by row delete keeps it.
for (const [visible, rebuilds] of [[16, true], [17, false]] as const) {
  test(`taking one record out of ${visible} ${rebuilds ? 'builds the index again' : 'deletes its row only'}`, t => {
    const path = temp(t);
    const {observe, revoke} = writer(t, path);
    const ids = Array.from({length: visible}, (_, i) => observe(A, `doc:${i}`, `lantern ${i}`));
    const extra = 999_999;
    sql(path, db => db.prepare(`INSERT INTO ${tableOf(db, A.namespace)}(rowid, title, body, record_id) VALUES(?,?,?,?)`)
      .run(extra, 'sentinel', '', 'none'));
    revoke(A, ids[0]);
    const kept = sql(path, db => db.prepare(`SELECT 1 FROM ${tableOf(db, A.namespace)} WHERE rowid=?`).get(extra));
    assert.equal(kept === undefined, rebuilds);
  });
}

const CORPUS: Array<[string, string]> = [
  ['doc:harbor', 'Harbor lantern\nThe harbor lantern guides boats at night.'],
  ['doc:pier', 'Pier notes\nA lantern hangs on the pier. Harbor rules apply.'],
  ['doc:tide', 'Tide table\nHigh tide reaches the harbor twice a day.'],
  ['doc:net', 'Net repair\nMend the net before the lantern festival.'],
];

test('R-1: growing, shrinking and deleting another namespace leaves find byte-identical', t => {
  const path = temp(t);
  const {store, observe, revoke} = writer(t, path);
  for (const [ref, text] of CORPUS) observe(A, ref, text);
  const before = JSON.stringify(find(store, A, 'harbor lantern'));
  const scoresBefore = scores(path, 'alpha', 'harbor OR lantern');
  assert.equal(refs(find(store, A, 'harbor lantern')).length, 4);
  const others = Array.from({length: 30}, (_, i) => observe(B, `b:${i}`, `harbor lantern lantern ${i}`));
  assert.equal(JSON.stringify(find(store, A, 'harbor lantern')), before);
  for (const id of others.slice(0, 20)) revoke(B, id);
  assert.equal(JSON.stringify(find(store, A, 'harbor lantern')), before);
  sql(path, db => {
    db.exec(`DROP TABLE ${tableOf(db, 'beta')}`);
    // The database keeps the row of every withdrawal (SC-006 A4); this test deletes the whole namespace.
    db.exec("DROP TRIGGER guard_records_delete; DELETE FROM records WHERE namespace='beta'");
  });
  assert.equal(JSON.stringify(find(store, A, 'harbor lantern')), before);
  assert.deepEqual(scores(path, 'alpha', 'harbor OR lantern'), scoresBefore);
});

/** A base that never held the hidden records, to compare order and scores with. */
function reference(t: TestContext, keep: Array<[string, string]>) {
  const path = temp(t);
  const {store, observe} = writer(t, path);
  for (const [ref, text] of keep) observe(A, ref, text);
  return {order: refs(find(store, A, 'harbor lantern')), scores: scores(path, 'alpha', 'harbor OR lantern')};
}

const HIDDEN: Array<[string, string]> = [
  ['hid:revoked', 'Harbor lantern revoked\nharbor lantern harbor lantern zanzibar'],
  ['hid:source', 'Harbor lantern source\nharbor lantern quetzal'],
  ['hid:derived', 'Harbor lantern derived\nharbor lantern derived copy'],
];

for (const settled of [true, false]) {
  test(`R-2: withdrawn and derived records never count (${settled ? 'settled' : 'unsettled'}), also after restart, rebuild and restore`, t => {
    const path = temp(t);
    const interrupt = settled ? {} : {traversalBound: 0, afterWithdrawalRecorded: () => { throw new Error('interrupted'); }};
    const first = writer(t, path, interrupt);
    for (const [ref, text] of CORPUS) first.observe(A, ref, text);
    const ids = HIDDEN.map(([ref, text]) => first.observe(A, ref, text));
    const reason = first.observe(A, 'doc:reason', 'Unrelated reason');
    const [revoked, source, derived] = ids;
    first.store.execute(A, 'claim_add', {statement: 'fixture claim', idempotency_key: 'c1',
      support: [{record_id: source, group: 'g'}, {record_id: derived, derived_from: source}]});
    first.revoke(A, revoked);
    const withdraw = () => first.store.execute(A, 'withdraw',
      {record_ids: [source], reason_record_id: reason, idempotency_key: 'w1'});
    if (settled) withdraw(); else assert.throws(withdraw, /interrupted/);
    const expected = reference(t, [...CORPUS, ['doc:reason', 'Unrelated reason']]);
    const check = (store: Store, base: string) => {
      assert.deepEqual(refs(find(store, A, 'harbor lantern')), expected.order);
      assert.deepEqual(scores(base, 'alpha', 'harbor OR lantern'), expected.scores);
      assert.deepEqual(indexed(base, 'alpha'), ['doc:harbor', 'doc:net', 'doc:pier', 'doc:reason', 'doc:tide']);
    };
    check(first.store, path);
    first.close();
    const again = writer(t, path);
    check(again.store, path);
    again.store.rebuildIndex('alpha');
    check(again.store, path);
    const bundle = again.store.execute(A, 'export', {});
    const target = ledgeredTarget(path); // SC-007 A5: restore needs the source's withdrawal ledger
    const restored = writer(t, target);
    restored.store.execute(A, 'restore', bundle);
    check(restored.store, target);
  });
}

test('R-2: claim_add that makes a record derived from a withdrawn source removes it from the index', t => {
  const path = temp(t);
  const {store, observe} = writer(t, path, {traversalBound: 0, afterWithdrawalRecorded: () => { throw new Error('interrupted'); }});
  const source = observe(A, 'doc:source', 'harbor source');
  const derived = observe(A, 'doc:derived', 'harbor derived');
  const later = observe(A, 'doc:later', 'harbor later');
  const reason = observe(A, 'doc:reason', 'reason');
  store.execute(A, 'claim_add', {statement: 'one', idempotency_key: 'c1',
    support: [{record_id: source, group: 'g'}, {record_id: derived, derived_from: source}]});
  assert.throws(() => store.execute(A, 'withdraw', {record_ids: [source], reason_record_id: reason, idempotency_key: 'w'}));
  assert.deepEqual(refs(find(store, A, 'harbor')), ['doc:later']);
  store.execute(A, 'claim_add', {statement: 'two', idempotency_key: 'c2',
    support: [{record_id: derived, group: 'g'}, {record_id: later, derived_from: derived}]});
  assert.deepEqual(refs(find(store, A, 'harbor')), []);
  assert.deepEqual(indexed(path, 'alpha'), ['doc:reason']);
});

test('erasure: the words of a withdrawn record are left neither in the index nor in the file', t => {
  const path = temp(t);
  const first = writer(t, path);
  for (let i = 0; i < 200; i++) first.observe(A, `doc:${i}`, `filler harbor ${i} word${i}`);
  const id = first.observe(A, 'doc:secret', 'Heading xylophonequartz\nbody vermilionbadger tail');
  first.revoke(A, id);
  first.close();
  const bytes = readFileSync(path);
  for (const word of ['xylophonequartz', 'vermilionbadger']) assert.equal(bytes.includes(word), false, word);
});

// The other way a withdrawn row leaves the index: past one in sixteen, the whole index is built again.
test('erasure: after a retirement that rebuilds the index, none of its words are left in the file', t => {
  const path = temp(t);
  const first = writer(t, path);
  for (let i = 0; i < 10; i++) first.observe(A, `doc:${i}`, `filler harbor ${i}`);
  const words = Array.from({length: 400}, (_, i) => `secretword${String(i).padStart(4, '0')}zq`);
  const id = first.observe(A, 'doc:secret', `Heading xylophonequartz\n${words.join(' ')}`);
  first.revoke(A, id);
  first.close();
  const bytes = readFileSync(path);
  for (const word of ['xylophonequartz', words[0], words[200], words[399]]) assert.equal(bytes.includes(word), false, word);
});

test('R-3: a failure inside a write rolls back records and index together', t => {
  const path = temp(t);
  const {store, observe, revoke} = writer(t, path);
  const ids = CORPUS.map(([ref, text]) => observe(A, ref, text));
  const state = () => JSON.stringify([find(store, A, 'harbor lantern'), indexed(path, 'alpha'),
    scores(path, 'alpha', 'harbor OR lantern'),
    sql(path, db => db.prepare('SELECT * FROM records ORDER BY id').all())]);
  const before = state();
  sql(path, db => db.exec("CREATE TRIGGER boom BEFORE INSERT ON receipts BEGIN SELECT RAISE(ABORT, 'boom'); END"));
  assert.throws(() => observe(A, 'doc:new', 'harbor lantern again'), /boom/);
  assert.throws(() => revoke(A, ids[0]), /boom/);
  assert.throws(() => store.execute(A, 'withdraw', {record_ids: [ids[1]], reason_record_id: ids[2], idempotency_key: 'w'}), /boom/);
  assert.equal(state(), before);
});

const unavailable = (path: string) => {
  const reader = new Store(path, true);
  try {
    assert.throws(() => find(reader, A, 'harbor lantern'), {code: 'UNAVAILABLE'});
  } finally {
    reader.close();
  }
};
const served = (path: string) => {
  const reader = new Store(path, true);
  try { return refs(find(reader, A, 'harbor lantern')); } finally { reader.close(); }
};

const DAMAGE: Array<[string, (db: DatabaseSync) => void, number]> = [
  ['the index is dropped', db => db.exec(`DROP TABLE ${tableOf(db, 'alpha')}`), 4],
  ['a record is inserted without maintaining it', db => db.prepare(`INSERT INTO records(namespace,id,version,source_ref,observed_at,recorded_at,text,withdrawn_at) VALUES
    ('alpha','old-1',1,'doc:old','2026-12-01T10:00:00Z','2026-12-01T10:00:00.000Z','harbor lantern old',NULL)`).run(), 5],
  ['a record is revoked without maintaining it', db => db.exec(`UPDATE records SET version=2, text=NULL,
    withdrawn_at='2026-12-02T00:00:00.000Z' WHERE source_ref='doc:pier'`), 3],
  ['the state table is dropped', db => db.exec('DROP TABLE relevance_synced'), 4],
  ['a trigger is dropped', db => db.exec('DROP TRIGGER relevance_records_insert'), 4],
  ['an index row points at another record', db => db.exec(
    `UPDATE ${tableOf(db, 'alpha')} SET record_id='someone-else' WHERE rowid=1`), 4],
];

for (const [what, damage, count] of DAMAGE) {
  const repair = what.startsWith('an index row') ? 'an explicit rebuild repairs it' : 'a writable open rebuilds';
  test(`R-4: when ${what}, a read-only store is UNAVAILABLE and ${repair}`, t => {
    const path = temp(t);
    const first = writer(t, path);
    for (const [ref, text] of CORPUS) first.observe(A, ref, text);
    first.close();
    assert.equal(served(path).length, 4);
    sql(path, damage);
    unavailable(path);
    // Direct edits of the index table itself leave no mark: an explicit rebuild repairs them.
    const again = writer(t, path);
    if (what.startsWith('an index row')) again.store.rebuildIndex('alpha');
    again.close();
    assert.equal(served(path).length, count);
  });
}

test('R-4: a long-lived writer rebuilds before writing over an outside change', t => {
  const path = temp(t);
  const {store, observe} = writer(t, path);
  for (const [ref, text] of CORPUS) observe(A, ref, text);
  sql(path, db => db.exec("UPDATE records SET version=2, text=NULL, withdrawn_at='2026-12-02T00:00:00.000Z' WHERE source_ref='doc:pier'"));
  observe(A, 'doc:new', 'harbor lantern new');
  assert.equal(indexed(path, 'alpha').includes('doc:pier'), false);
  assert.equal(refs(find(store, A, 'harbor lantern')).length, 4);
});

test('R-4: a namespace without records answers empty, and search is untouched by the relevance index', t => {
  const path = temp(t);
  const first = writer(t, path);
  first.observe(A, 'doc:one', 'harbor lantern');
  first.close();
  const reader = new Store(path, true);
  t.after(() => reader.close());
  assert.deepEqual(find(reader, B, 'harbor').hits, []);
  sql(path, db => db.exec(`DROP TABLE ${tableOf(db, 'alpha')}`));
  assert.equal((reader.execute(A, 'search', {query: 'harbor lantern', limit: 5}) as Json).hits.length, 1);
});
