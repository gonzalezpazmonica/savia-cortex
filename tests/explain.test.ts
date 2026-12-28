import assert from 'node:assert/strict';
import { copyFileSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test, type TestContext } from 'node:test';
import * as claims from '../src/claims.ts';
import { Store } from '../src/store.ts';

// SC-007 annex A6: the two reads of claims that reader(scope) publishes, `claims` (a page of them) and `explain`.
const scope = {principal: 'synthetic', namespace: 'one'};
// As the store keeps a date.
const OBSERVED_AT = '2026-12-20T10:00:00.000Z';
const SENTENCE = 'The invented pipeline gets faster with the shared cache';

type Dict = Record<string, any>;
let counter = 0;
const key = () => `k-${++counter}`;

function world(t: TestContext, options?: Dict) {
  const dir = mkdtempSync(join(tmpdir(), 'cortex-explain-'));
  const path = join(dir, 'store.db');
  const store = new Store(path, false, undefined, undefined, options as never);
  const opened = [store];
  t.after(() => {
    for (const one of opened) try { one.close(); } catch { /* closed */ }
    rmSync(dir, {recursive: true, force: true});
  });
  const run = (op: string, input: Dict = {}, at = scope) => store.execute(at, op as never, input) as Dict;
  const note = (text: string, at = scope) => run('observe', {
    idempotency_key: key(), source_ref: `synthetic:${counter}`, observed_at: OBSERVED_AT, text,
  }, at).record_id as string;
  const claim = (spec: Dict = {}, at = scope) =>
    run('claim_add', {idempotency_key: key(), statement: SENTENCE, ...spec}, at).claim_id as string;
  // What a reader that cannot write answers.
  const read = (at = scope) => {
    const reader = new Store(path, true);
    opened.push(reader);
    return reader.reader(at) as unknown as {claims: (input: Dict) => Dict; explain: (input: Dict) => Dict};
  };
  return {dir, path, store, run, note, claim, read};
}

// Two reports of one origin, one independent, one against.
function scene(t: TestContext, spec: Dict = {}, options?: Dict) {
  const w = world(t, options);
  const first = w.note('First report of invented team A: builds take 30 percent less');
  const copy = w.note('Forwarded copy of the report of invented team A');
  const other = w.note('Invented team B measured a similar drop on its own');
  const against = w.note('Invented team D saw no clear drop');
  const id = w.claim({
    threshold: 2,
    support: [{record_id: first, group: 'team-a'}, {record_id: copy, derived_from: first}, {record_id: other, group: 'team-b'}],
    contradiction: [{record_id: against, group: 'team-d'}],
    ...spec,
  });
  return {...w, first, copy, other, against, id};
}

const ref = (record_id: string, group: string, source_ref: string) =>
  ({record_id, version: 1, source_ref, observed_at: OBSERVED_AT, group});

test('explain gives a closed reply: support and contradiction apart, and a copy counts once', t => {
  const w = scene(t);
  const sources = Object.fromEntries([w.first, w.copy, w.other, w.against]
    .map(id => [id, w.run('get', {record_id: id}).source_ref]));
  assert.deepEqual(w.read().explain({claim_id: w.id}), {
    claim_id: w.id, state: 'current', statement: SENTENCE, threshold: 2, support_groups: 2, missing_groups: 0,
    support: [
      ref(w.first, 'team-a', sources[w.first]), ref(w.copy, 'team-a', sources[w.copy]), ref(w.other, 'team-b', sources[w.other]),
    ],
    contradiction: [ref(w.against, 'team-d', sources[w.against])],
    withdrawal_reasons: [],
  });
});

test('a source that says nothing of what it depends on is unknown and adds no support', t => {
  const w = world(t);
  const id = w.claim({support: [{record_id: w.note('A loose invented remark')}]});
  const answer = w.read().explain({claim_id: id});
  assert.equal(answer.state, 'abstain');
  assert.equal(answer.support_groups, 0);
  assert.equal(answer.missing_groups, 1);
  assert.equal(answer.support[0].group, 'unknown');
  // Below the threshold and with nothing withdrawn, the sentence is still shown, next to its state.
  assert.equal(answer.statement, SENTENCE);
});

test('claims lists by pages, with no identifier known in advance, and by the note that is used', t => {
  const w = scene(t);
  const lone = w.note('A lone invented note');
  const second = w.claim({statement: 'Another invented sentence', support: [{record_id: lone, group: 'x'}]});
  const third = w.claim({statement: 'A third invented sentence', threshold: 3, support: [{record_id: w.first, group: 'team-a'}]});
  const reads = w.read();
  const page = reads.claims({limit: 2});
  assert.deepEqual(page.claims, [
    {claim_id: w.id, state: 'current', statement: SENTENCE, threshold: 2, support_groups: 2, has_contradiction: true},
    {claim_id: second, state: 'current', statement: 'Another invented sentence', threshold: 1, support_groups: 1, has_contradiction: false},
  ]);
  assert.equal(page.total, 3);
  const rest = reads.claims({limit: 2, cursor: page.next_cursor});
  assert.deepEqual(rest.claims.map((c: Dict) => [c.claim_id, c.state]), [[third, 'stale']]);
  assert.equal(rest.next_cursor, null);
  const using = reads.claims({record_id: w.first});
  assert.equal(using.total, 2);
  assert.deepEqual(using.claims.map((c: Dict) => c.claim_id), [w.id, third]);
  // A cursor of one listing is not one of another.
  assert.throws(() => reads.claims({record_id: w.first, cursor: page.next_cursor}), {code: 'INVALID_INPUT'});
  for (const input of [{limit: 0}, {limit: 51}, {cursor: 'x'}, {extra: 1}]) {
    assert.throws(() => reads.claims(input), {code: 'INVALID_INPUT'});
  }
  assert.throws(() => reads.explain({claim_id: w.id, extra: 1}), {code: 'INVALID_INPUT'});
});

test('a cursor of claims of another copy of the database is refused, not followed', t => {
  const w = scene(t);
  w.claim({statement: 'Another invented sentence'});
  w.claim({statement: 'A third invented sentence'});
  const {next_cursor} = w.read().claims({limit: 2});
  const db = new DatabaseSync(w.path);
  // The claim the cursor left off at is at another place, as in a copy entered in another order.
  db.exec('UPDATE claims SET rowid = rowid + 10');
  db.close();
  assert.throws(() => w.read().claims({limit: 2, cursor: next_cursor}), {code: 'STALE_CURSOR'});
});

// The query that src/claims.ts had before it fixed the order of its joins, as the reference.
const UNORDERED = `WITH RECURSIVE hidden(id) AS (
  SELECT c.record_id FROM claim_refs c JOIN records o ON o.namespace=c.namespace AND o.id=c.derived_from
  WHERE c.namespace=? AND o.version<>1
  UNION SELECT c.record_id FROM claim_refs c JOIN hidden h ON c.derived_from=h.id WHERE c.namespace=?
) SELECT id FROM hidden`;

test('the notes derived from withdrawn ones are the same as before the order of the joins was fixed', () => {
  const db = new DatabaseSync(':memory:');
  db.exec(claims.SCHEMA + 'CREATE TABLE records (namespace TEXT, id TEXT, version INTEGER, PRIMARY KEY(namespace, id))');
  let seed = 7;
  const next = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
  let found = 0;
  for (let graph = 0; graph < 200; graph++) {
    db.exec('DELETE FROM records; DELETE FROM claim_refs');
    for (const namespace of ['one', 'two']) {
      for (let i = 0; i < 12; i++) {
        db.prepare('INSERT INTO records VALUES(?,?,?)').run(namespace, `n${i}`, next(6) === 0 ? 2 : 1);
      }
      for (let i = 0; i < 20; i++) {
        db.prepare('INSERT OR IGNORE INTO claim_refs VALUES(?,?,?,?,NULL,?)')
          .run(namespace, `c${next(5)}`, `n${next(12)}`, 'support', next(3) === 0 ? null : `n${next(12)}`);
      }
    }
    const expected = db.prepare(UNORDERED).all('one', 'one').map(row => String(row.id)).sort();
    found += expected.length;
    assert.deepEqual([...claims.derivedFromWithdrawn(db, 'one')].sort(), expected);
  }
  assert.ok(found > 100, `${found}`);
  db.close();
});

test('a claim that does not exist and one of another namespace are the same answer', t => {
  const w = scene(t);
  const elsewhere = {principal: 'synthetic', namespace: 'two'};
  const reads = w.read(elsewhere);
  const answers = [w.id, 'no-such-claim'].map(claim_id => {
    try { reads.explain({claim_id}); return 'served'; } catch (error) {
      const {code, detail, message} = error as Dict;
      return JSON.stringify({code, detail, message});
    }
  });
  assert.equal(answers[0], answers[1]);
  assert.match(answers[0], /NOT_FOUND/);
  assert.deepEqual(reads.claims({}), {total: 0, next_cursor: null, claims: []});
  assert.deepEqual(reads.claims({record_id: w.first}), {total: 0, next_cursor: null, claims: []});
});

// Nothing of these notes, in any reply of the two reads.
function absent(reads: ReturnType<ReturnType<typeof world>['read']>, claim: string, ids: string[], texts: string[]) {
  const replies = [reads.claims({}), reads.explain({claim_id: claim}), ...ids.map(record_id => reads.claims({record_id}))];
  const said = JSON.stringify(replies);
  for (const part of [...ids, ...texts]) assert.ok(!said.includes(part), `served: ${part}`);
  for (const record_id of ids) assert.deepEqual(reads.claims({record_id}), {total: 0, next_cursor: null, claims: []});
}

test('a withdrawn source and what derives from it do not come out; the reason of the withdrawal does', t => {
  const w = scene(t);
  const reason = w.note('Invented correction: the cache was cold');
  const sources = [w.first, w.copy].map(id => w.run('get', {record_id: id}));
  w.run('withdraw', {idempotency_key: key(), reason_record_id: reason, record_ids: [w.first]});
  const reads = w.read();
  absent(reads, w.id, [w.first, w.copy], sources.flatMap(s => [s.source_ref, s.text]));
  const answer = reads.explain({claim_id: w.id});
  assert.equal(answer.state, 'stale');
  assert.equal(answer.support_groups, 1);
  assert.equal(answer.missing_groups, 1);
  assert.deepEqual(answer.withdrawal_reasons.map((r: Dict) => r.reason_record_id), [reason]);
  // It lost a source and no longer stands: the sentence is withheld.
  assert.equal(answer.statement, null);
  assert.equal(reads.claims({}).claims[0].statement, null);
});

test('a claim that still stands after a withdrawal keeps its sentence, unless the sentence came from what left', t => {
  const w = scene(t, {threshold: 1});
  const taken = w.claim({support: [{record_id: w.other, group: 'team-b'}], statement_from: [w.first]});
  const quoted = 'Invented team E: the runners were upgraded that week';
  const source = w.note(quoted);
  const equal = w.claim({statement: quoted, support: [{record_id: w.other, group: 'team-b'}]});
  w.run('revoke', {record_id: w.first, expected_version: 1, reason: 'invented', idempotency_key: key()});
  w.run('revoke', {record_id: source, expected_version: 1, reason: 'invented', idempotency_key: key()});
  const reads = w.read();
  assert.equal(reads.explain({claim_id: w.id}).statement, SENTENCE);
  for (const claim_id of [taken, equal]) {
    const answer = reads.explain({claim_id});
    assert.equal(answer.state, 'current');
    assert.equal(answer.statement, null);
  }
  assert.ok(!JSON.stringify([reads.claims({}), reads.explain({claim_id: equal})]).includes('runners'));
});

test('while a withdrawal has not been recomputed the claim is denied, with nothing else', t => {
  const w = scene(t, {}, {afterWithdrawalRecorded: () => { throw new Error('interrupted'); }});
  const reason = w.note('Invented reason');
  assert.throws(() => w.run('withdraw', {idempotency_key: key(), reason_record_id: reason, record_ids: [w.first]}), /interrupted/);
  const reads = w.read();
  assert.deepEqual(reads.explain({claim_id: w.id}), {claim_id: w.id, state: 'denied'});
  assert.deepEqual(reads.claims({}), {total: 1, next_cursor: null, claims: [{claim_id: w.id, state: 'denied'}]});
  assert.deepEqual(reads.claims({record_id: w.other}).claims, [{claim_id: w.id, state: 'denied'}]);
  absent(reads, w.id, [w.first, w.copy], ['First report', 'Forwarded copy']);
});

test('a database older than its ledger serves nothing that the ledger names, the reason included', t => {
  const w = scene(t);
  const reason = w.note('Invented correction: the cache was cold');
  w.run('withdraw', {idempotency_key: key(), reason_record_id: reason, record_ids: [w.other]});
  w.store.close();
  const older = join(w.dir, 'older.db');
  copyFileSync(w.path, older);
  const writer = new Store(w.path);
  for (const record_id of [w.first, reason]) {
    writer.execute(scope, 'revoke', {record_id, expected_version: 1, reason: 'invented', idempotency_key: key()});
  }
  writer.close();
  copyFileSync(older, w.path);
  const reads = w.read();
  absent(reads, w.id, [w.first, w.copy, reason], ['First report', 'Forwarded copy', 'the cache was cold']);
  const answer = reads.explain({claim_id: w.id});
  assert.equal(answer.state, 'abstain');
  assert.equal(answer.statement, null);
  assert.deepEqual(answer.withdrawal_reasons, []);
});

test('the two reads do not change a byte, and a base without claim tables has none', t => {
  const w = scene(t);
  w.store.close();
  const before = readFileSync(w.path);
  const reads = w.read();
  reads.claims({});
  reads.explain({claim_id: w.id});
  assert.deepEqual(readFileSync(w.path), before);
  const db = new DatabaseSync(w.path);
  db.exec('DROP TABLE claims; DROP TABLE claim_refs; DROP TABLE statement_sources');
  db.close();
  const old = w.read();
  assert.deepEqual(old.claims({}), {total: 0, next_cursor: null, claims: []});
  assert.throws(() => old.explain({claim_id: w.id}), {code: 'NOT_FOUND'});
});

test('with 4096 claims a page and an explain take less than a second each', t => {
  const w = world(t);
  const notes = Array.from({length: 300}, (_, i) => w.note(`Invented measurement number ${i}`));
  w.claim({support: [{record_id: notes[0], group: 'seed'}]});
  w.store.close();
  const db = new DatabaseSync(w.path);
  db.exec('BEGIN');
  const claim = db.prepare("INSERT INTO claims VALUES('one', ?, ?, 2, 'current', 0)");
  const link = db.prepare("INSERT INTO claim_refs VALUES('one', ?, ?, ?, ?, ?)");
  for (let i = 1; i < 4096; i++) {
    claim.run(`claim-${i}`, `Invented sentence ${i}`);
    // One origin with a hundred notes derived from it, and two hundred that are not.
    const own = (n: number) => notes[101 + ((i + n) % 199)];
    link.run(`claim-${i}`, notes[0], 'support', 'g-a', null);
    link.run(`claim-${i}`, notes[1 + (i % 100)], 'support', null, notes[0]);
    link.run(`claim-${i}`, own(0), 'support', 'g-b', null);
    link.run(`claim-${i}`, own(1), 'contradiction', 'g-c', null);
  }
  db.exec('COMMIT');
  db.close();
  const writer = new Store(w.path);
  writer.execute(scope, 'revoke', {record_id: notes[0], expected_version: 1, reason: 'invented', idempotency_key: key()});
  writer.close();
  const reads = w.read();
  const timed = (name: string, apply: () => Dict) => {
    const started = performance.now();
    const answer = apply();
    const ms = performance.now() - started;
    t.diagnostic(`${name}: ${ms.toFixed(0)} ms`);
    assert.ok(ms < 1000, `${name} took ${ms} ms`);
    return answer;
  };
  assert.equal(timed('claims', () => reads.claims({limit: 50})).total, 4096);
  assert.equal(timed('claims of one note', () => reads.claims({record_id: notes[150], limit: 30})).claims.length, 30);
  assert.equal(timed('explain', () => reads.explain({claim_id: 'claim-4000'})).claim_id, 'claim-4000');
});
