import assert from 'node:assert/strict';
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test, type TestContext } from 'node:test';
import { runBatch, parseBatch } from '../src/batch.ts';
import { ProposalStore } from '../src/proposal_store.ts';
import { CortexError, Store } from '../src/store.ts';

// An older copy of a file put back in place, and a clock set back: the cases of
// docs/research/threat-results-v0.md beyond the ones of threat_inventory.test.ts.

const scope = {principal: 'p', namespace: 'ns'};
const HOUR = 3_600_000;
const EPOCH = Date.parse('2026-01-01T00:00:00Z');

function workspace(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'cortex-oldcopy-'));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  return {dir, db: join(dir, 'store.sqlite'), proposals: join(dir, 'proposals.sqlite'), old: join(dir, 'old')};
}

type Result = Record<string, any>;
const run = (store: Store, operation: Parameters<Store['execute']>[1], input: unknown) =>
  store.execute(scope, operation, input) as Result;
const observation = (key: string, text: string) =>
  ({source_ref: 'fixture:' + key, observed_at: '2026-01-01T00:00:00Z', text, idempotency_key: key});
const revocation = (key: string, record_id: string) =>
  ({record_id, expected_version: 1, reason: 'synthetic', idempotency_key: key});
const proposal = (key: string, text: string) => ({text, idempotency_key: key, expected_version: 0,
  provenance: {source_ref: 'fixture:' + key, observed_at: '2026-01-01T00:00:00Z'}});

// A database with one withdrawn record, then the copy taken before the withdrawal put back over it.
function oldDatabase(t: TestContext) {
  const w = workspace(t);
  let store = new Store(w.db);
  const gone = run(store, 'observe', observation('gone', 'SYNTHETIC-GONE')).record_id as string;
  const kept = run(store, 'observe', observation('kept', 'SYNTHETIC-KEPT')).record_id as string;
  const why = run(store, 'observe', observation('why', 'reason')).record_id as string;
  const claim = run(store, 'claim_add', {statement: 'SYNTHETIC-GONE', support: [{record_id: gone, group: 'g'}],
    idempotency_key: 'c'}).claim_id as string;
  store.close();
  copyFileSync(w.db, w.old);
  store = new Store(w.db);
  run(store, 'revoke', revocation('r', gone));
  store.close();
  copyFileSync(w.old, w.db);
  return {...w, gone, kept, why, claim};
}

for (const readOnly of [true, false]) {
  test(`old database: no ${readOnly ? 'read-only' : 'writable'} reader is served the withdrawn text`, t => {
    const w = oldDatabase(t);
    const store = new Store(w.db, readOnly);
    t.after(() => store.close());
    assert.deepEqual(run(store, 'search', {query: 'SYNTHETIC-GONE', limit: 5}).hits, []);
    const got = run(store, 'get', {record_id: w.gone});
    assert.equal(got.text, null);
    assert.equal(got.version, 2);
    assert.equal(run(store, 'get', {record_id: w.kept}).text, 'SYNTHETIC-KEPT');
    for (const view of ['status', 'context']) {
      assert.doesNotMatch(JSON.stringify(run(store, 'claim_view', {claim_id: w.claim, view})), /SYNTHETIC-GONE/, view);
    }
    if (!readOnly) {
      const bundle = run(store, 'export', {});
      assert.doesNotMatch(JSON.stringify(bundle), /SYNTHETIC-GONE/);
      assert.deepEqual(bundle.withdrawals, [{record_id: w.gone, version: 2}]);
    }
  });
}

test('old database: a reader already open obeys the ledger as soon as the file is put back', t => {
  const w = workspace(t);
  const writer = new Store(w.db);
  const id = run(writer, 'observe', observation('a', 'SYNTHETIC-GONE')).record_id;
  writer.close();
  copyFileSync(w.db, w.old);
  const reader = new Store(w.db, true);
  t.after(() => reader.close());
  const again = new Store(w.db);
  run(again, 'revoke', revocation('r', id));
  again.close();
  copyFileSync(w.old, w.db);
  assert.equal(run(reader, 'get', {record_id: id}).text, null);
});

test('old database: the withdrawn source takes no new claim and a batch reports it withdrawn', t => {
  const w = oldDatabase(t);
  const store = new Store(w.db);
  t.after(() => store.close());
  assert.throws(() => run(store, 'claim_add', {statement: 'x', support: [{record_id: w.gone}], idempotency_key: 'd'}),
    (error: CortexError) => error.code === 'ALREADY_REVOKED');
  const reply = runBatch(store, scope, parseBatch({schema_version: 1,
    observe: [observation('gone', 'SYNTHETIC-GONE')]})) as Result;
  assert.equal(reply.observe[0].state, 'withdrawn');
});

test('old database: the mirror covers a ledger put back together with the database', t => {
  const w = workspace(t);
  let store = new Store(w.db);
  const id = run(store, 'observe', observation('a', 'SYNTHETIC-GONE')).record_id;
  store.close();
  copyFileSync(w.db, w.old);
  store = new Store(w.db);
  run(store, 'revoke', revocation('r', id));
  store.close();
  copyFileSync(w.old, w.db);
  writeFileSync(w.db + '.withdrawn', '');
  writeFileSync(w.db + '.withdrawn-committed', '');
  store = new Store(w.db, true);
  t.after(() => store.close());
  assert.equal(run(store, 'get', {record_id: id}).text, null);
});

// What only a mark says is hidden, never erased: a later withdrawal settles from the database alone.
test('old database: what only a mark names is hidden and not erased by a later withdrawal', t => {
  const w = workspace(t);
  let store = new Store(w.db);
  t.after(() => store.close());
  const named = run(store, 'observe', observation('a', 'SYNTHETIC-NAMED')).record_id;
  const other = run(store, 'observe', observation('b', 'other')).record_id;
  store.close();
  writeFileSync(w.db + '.withdrawn-committed', JSON.stringify({namespace: 'ns', id: named}) + '\n');
  store = new Store(w.db);
  assert.equal(run(store, 'get', {record_id: named}).text, null);
  run(store, 'revoke', revocation('r', other));
  // The ledger holds whatever reads hide (SC-007 A5 rule 12).
  assert.ok(readFileSync(w.db + '.withdrawn', 'utf8').includes(named));
  const file = new DatabaseSync(w.db, {readOnly: true});
  t.after(() => file.close());
  assert.equal(file.prepare('SELECT text FROM records WHERE id=?').get(named)?.text, 'SYNTHETIC-NAMED');
});

// The ledger is written before COMMIT: its line alone is not yet a withdrawal.
test('old database: a ledger line of a withdrawal that did not commit hides nothing', t => {
  const w = workspace(t);
  const store = new Store(w.db);
  t.after(() => store.close());
  const id = run(store, 'observe', observation('a', 'still here')).record_id;
  writeFileSync(w.db + '.withdrawn', JSON.stringify({namespace: 'ns', id}) + '\n');
  assert.equal(run(store, 'get', {record_id: id}).text, 'still here');
});

test('old database: a withdrawal made before the marks existed is marked on the next writable open', t => {
  const w = workspace(t);
  let store = new Store(w.db);
  const id = run(store, 'observe', observation('a', 'SYNTHETIC-GONE')).record_id;
  store.close();
  copyFileSync(w.db, w.old);
  store = new Store(w.db);
  run(store, 'revoke', revocation('r', id));
  store.close();
  rmSync(w.db + '.withdrawn-committed');
  new Store(w.db).close();
  copyFileSync(w.old, w.db);
  store = new Store(w.db, true);
  t.after(() => store.close());
  assert.equal(run(store, 'get', {record_id: id}).text, null);
});

function decided(t: TestContext, end: (queue: ProposalStore, id: string, clock: {now: number}) => void) {
  const w = workspace(t);
  const clock = {now: EPOCH};
  const open = () => new ProposalStore(w.proposals, {mainPath: w.db, now: () => clock.now, ttlMs: HOUR});
  let queue = open();
  const id = queue.create(scope, 'observe', proposal('a', 'SYNTHETIC-DECIDED')).proposal_id;
  queue.close();
  copyFileSync(w.proposals, w.old);
  queue = open();
  end(queue, id, clock);
  queue.close();
  copyFileSync(w.old, w.proposals);
  clock.now = EPOCH;
  queue = open();
  t.after(() => queue.close());
  return {...w, queue, id};
}

test('old queue: a rejected proposal stays rejected, without its text, and cannot be rejected again', t => {
  const w = decided(t, (queue, id) => queue.reject(id));
  const view = w.queue.show(w.id);
  assert.equal(view.state, 'REJECTED');
  assert.equal(view.payload, null);
  assert.throws(() => w.queue.reject(w.id), (error: CortexError) => error.code === 'NOT_PENDING');
  assert.doesNotMatch(readFileSync(w.proposals + '.decided', 'utf8'), /SYNTHETIC|ns/);
});

test('old queue: an expired proposal stays expired', t => {
  const w = decided(t, (queue, id, clock) => { clock.now += 2 * HOUR; queue.show(id); });
  assert.equal(w.queue.show(w.id).state, 'EXPIRED');
});

test('old queue: a proposal ended by a restore stays failed with its code', t => {
  const w = decided(t, queue => queue.invalidateNamespace('ns'));
  const view = w.queue.show(w.id);
  assert.equal(view.state, 'FAILED');
  assert.equal(view.failure_code, 'NAMESPACE_RESTORED');
});

test('old queue: a decision record replaced by a link is not written through and the decision is refused', t => {
  const w = workspace(t);
  const queue = new ProposalStore(w.proposals, {mainPath: w.db});
  t.after(() => queue.close());
  const id = queue.create(scope, 'observe', proposal('a', 'text')).proposal_id;
  const victim = join(w.dir, 'victim');
  writeFileSync(victim, '', {mode: 0o600});
  symlinkSync(victim, w.proposals + '.decided');
  assert.throws(() => queue.reject(id), (error: CortexError) => error.code === 'UNAVAILABLE');
  assert.equal(readFileSync(victim, 'utf8'), '');
  rmSync(w.proposals + '.decided');
  assert.equal(queue.show(id).state, 'PENDING');
});

test('old queue: nothing is written beside the store until something is decided', t => {
  const w = workspace(t);
  const queue = new ProposalStore(w.proposals, {mainPath: w.db});
  t.after(() => queue.close());
  queue.create(scope, 'observe', proposal('a', 'text'));
  queue.list();
  assert.equal(existsSync(w.proposals + '.decided'), false);
});

test('clock: a proposal dated after the clock is held, keeps its text and is pending again with a good clock', t => {
  const w = workspace(t);
  let now = EPOCH;
  const queue = new ProposalStore(w.proposals, {mainPath: w.db, now: () => now, ttlMs: HOUR});
  t.after(() => queue.close());
  const id = queue.create(scope, 'observe', proposal('a', 'held text')).proposal_id;
  now = EPOCH - 30_000;
  assert.equal(queue.show(id).state, 'PENDING');
  now = EPOCH - 24 * HOUR;
  assert.equal(queue.show(id).state, 'CLOCK_BEHIND');
  assert.equal(queue.show(id).payload?.text, 'held text');
  assert.deepEqual(queue.list({state: 'PENDING'}), []);
  assert.equal(queue.list({state: 'CLOCK_BEHIND'}).length, 1);
  assert.equal(queue.list().length, 1);
  now = EPOCH + 60_000;
  assert.equal(queue.show(id).state, 'PENDING');
});
