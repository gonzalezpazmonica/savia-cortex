// SC-009 after the failed exam: the floor counts the words of the whole document, the deadline is
// checked between the steps of a call, and an index that does not match the notes never answers.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync, StatementSync } from 'node:sqlite';
import { test, type TestContext } from 'node:test';
import { Store } from '../src/store.ts';

const A = {principal: 'fixture', namespace: 'alpha'};
const B = {principal: 'fixture', namespace: 'beta'};
type Json = Record<string, any>;

function base(t: TestContext, records: Array<[string, string]>) {
  const dir = mkdtempSync(join(tmpdir(), 'cortex-sc009-after-'));
  const path = join(dir, 'store.sqlite');
  const store = new Store(path);
  t.after(() => { store.close(); rmSync(dir, {recursive: true, force: true}); });
  let key = 0;
  const observe = (ref: string, text: string, scope = A) => (store.execute(scope, 'observe',
    {source_ref: ref, observed_at: '2026-12-01T10:00:00Z', text, idempotency_key: `k${++key}`}) as Json).record_id;
  const ids = records.map(([ref, text]) => observe(ref, text));
  const find = (query: string, on: Store = store) => on.execute(A, 'find', {query, limit: 50}) as Json;
  return {path, store, observe, ids, find};
}
const refs = (result: Json) => result.hits.map((hit: Json) => hit.source_ref);

// Seven terms need three. 'Riego' holds two of them; its sibling section holds a third.
const QUERY = 'tomates amanecer invernadero quasar nebula walrus obsidiana';
const SPLIT: Array<[string, string]> = [
  ['doc:huerto', 'Riego\nLos tomates se riegan al amanecer.'],
  ['doc:huerto', 'Lugar\nDentro del invernadero.'],
  ['doc:other', 'Suelto\nTomates al amanecer.'],
];

test('a section passes the floor with two terms of its own when its document holds enough', t => {
  const {find} = base(t, SPLIT);
  const result = find(QUERY);
  assert.equal(result.required_matches, 3);
  assert.deepEqual(refs(result), ['doc:huerto']);
  assert.deepEqual(result.hits[0].matched_terms.map((m: Json) => m.term), ['tomates', 'amanecer']);
});

test('one term of its own is not enough, however much the rest of the document holds', t => {
  const {find} = base(t, [
    ['doc:huerto', 'Riego\nLos tomates.'],
    ['doc:huerto', 'Lugar\nAl amanecer, dentro del invernadero.'],
  ]);
  assert.deepEqual(refs(find(QUERY)), ['doc:huerto']);
  assert.deepEqual(find(QUERY).hits[0].matched_terms.map((m: Json) => m.term), ['amanecer', 'invernadero']);
});

test('a revoked section, and the same source_ref in another namespace, do not count', t => {
  const {store, observe, ids, find} = base(t, SPLIT);
  observe('doc:other', 'Lugar\nDentro del invernadero.', B);
  assert.deepEqual(refs(find(QUERY)), ['doc:huerto']);
  store.execute(A, 'revoke', {record_id: ids[1], expected_version: 1, reason: 'fixture', idempotency_key: 'rv'});
  assert.equal(find(QUERY).outcome, 'nothing_relevant');
});

function outside(path: string, statement: (table: string) => string) {
  const db = new DatabaseSync(path);
  try {
    db.exec(statement('rel_ns_' + db.prepare("SELECT id FROM namespaces WHERE name='alpha'").get()!.id));
  } finally {
    db.close();
  }
}
const CORPUS: Array<[string, string]> = [
  ['doc:harbor', 'Harbor lantern\nThe harbor lantern guides boats at night.'],
  ['doc:pier', 'Pier notes\nA lantern hangs on the pier. Harbor rules apply.'],
  ['doc:tide', 'Tide table\nHigh tide reaches the harbor twice a day.'],
];
const EDITS: Array<[string, (table: string) => string]> = [
  ['a row is deleted', table => `DELETE FROM ${table} WHERE rowid=2`],
  ['the words of a row change', table => `UPDATE ${table} SET body='zeppelin' WHERE rowid=2`],
  ['a row is added', table => `INSERT INTO ${table}(rowid,title,body,record_id) VALUES(99,'harbor','lantern','ghost')`],
  ['a row points at another record', table => `UPDATE ${table} SET record_id='other' WHERE rowid=2`],
  ['the content table is edited', table => `UPDATE ${table}_content SET c1='zeppelin' WHERE id=2`],
  // Every rowid SQLite allows, not only those a record gets: before the first and past what a
  // JavaScript number holds.
  ...['0', '-7', '-9223372036854775808', '9223372036854775807'].flatMap(at =>
    [['harbor', 'lantern'], ['zeppelin', 'mast']].map(([title, body]): [string, (table: string) => string] => [
      `a row with "${title} ${body}" is added at rowid ${at}`,
      table => `INSERT INTO ${table}(rowid,title,body,record_id) VALUES(${at},'${title}','${body}','ghost')`,
    ])),
];

for (const [what, edit] of EDITS) {
  test(`when ${what} from outside, a reader is UNAVAILABLE and a writable find rebuilds`, t => {
    const {path, store, find} = base(t, CORPUS);
    const before = JSON.stringify(find('harbor lantern'));
    const reader = new Store(path, true);
    t.after(() => reader.close());
    assert.equal(JSON.stringify(find('harbor lantern', reader)), before);
    outside(path, edit);
    // The same long-lived reader: it checked once, and the commit of another connection voids that.
    assert.throws(() => find('harbor lantern', reader), {code: 'UNAVAILABLE'});
    assert.throws(() => find('harbor lantern', reader), {code: 'UNAVAILABLE'});
    assert.equal(JSON.stringify(find('harbor lantern', store)), before);
    assert.equal(JSON.stringify(find('harbor lantern', reader)), before);
  });
}

// A clock that stands still until the call reaches `when`, and is past any deadline afterwards.
function clock(t: TestContext) {
  const state = {late: false};
  t.mock.method(performance, 'now', () => state.late ? 1_000_000 : 0);
  return state;
}
const budget = {deadlineMs: 5, workCap: 100_000};

test('past the deadline no further per-term query is run', t => {
  const {store} = base(t, CORPUS);
  const state = clock(t);
  const all = StatementSync.prototype.all;
  let perTerm = 0;
  t.mock.method(StatementSync.prototype, 'all', function (this: StatementSync, ...args: any[]) {
    if (/^(title|body) : /.test(String(args[0]))) { perTerm++; state.late = true; }
    return all.apply(this, args);
  });
  assert.throws(() => store.execute(A, 'find', {query: 'harbor lantern tide pier', limit: 5}, budget),
    {code: 'DEADLINE_EXCEEDED'});
  assert.equal(perTerm, 1);
});

test('past the deadline the walk over the ranking stops at the row it is on', t => {
  const {store} = base(t, Array.from({length: 40}, (_, i) => [`doc:${i}`, `Harbor ${i}\nharbor`] as [string, string]));
  const state = clock(t);
  const iterate = StatementSync.prototype.iterate;
  let pulled = 0;
  t.mock.method(StatementSync.prototype, 'iterate', function (this: StatementSync, ...args: any[]) {
    const rows = iterate.apply(this, args);
    if (!/bm25/.test(this.sourceSQL)) return rows;
    return (function* () { for (const row of rows) { pulled++; state.late = true; yield row; } })();
  });
  assert.throws(() => store.execute(A, 'find', {query: 'harbor', limit: 50}, budget), {code: 'DEADLINE_EXCEEDED'});
  assert.equal(pulled, 1);
});

test('a comparison cut by the deadline goes on where it stopped, so a large base still answers', t => {
  const {path} = base(t, Array.from({length: 30}, (_, i) => [`doc:${i}`, `Harbor ${i}\nharbor`] as [string, string]));
  const reader = new Store(path, true);
  t.after(() => reader.close());
  const state = clock(t);
  const iterate = StatementSync.prototype.iterate;
  let compared = 0;
  t.mock.method(StatementSync.prototype, 'iterate', function (this: StatementSync, ...args: any[]) {
    const rows = iterate.apply(this, args);
    if (!/SELECT rowid AS key, id, source_ref, text/.test(this.sourceSQL)) return rows;
    return (function* () { for (const row of rows) { if (++compared === 10) state.late = true; yield row; } })();
  });
  const call = () => reader.execute(A, 'find', {query: 'harbor', limit: 5}, budget) as Json;
  assert.throws(call, {code: 'DEADLINE_EXCEEDED'});
  state.late = false;
  assert.equal(call().hits.length, 5);
  // 30 rows in all, plus at most the one that was being read when the time ran out.
  assert.ok(compared <= 31, `compared ${compared}`);
});

test('the comparison reads the records in order as they are, without sorting them first', t => {
  const {path, find} = base(t, CORPUS);
  const reader = new Store(path, true);
  t.after(() => reader.close());
  const iterate = StatementSync.prototype.iterate;
  const seen: string[] = [];
  t.mock.method(StatementSync.prototype, 'iterate', function (this: StatementSync, ...args: any[]) {
    if (/SELECT rowid AS key, id, source_ref, text/.test(this.sourceSQL)) seen.push(this.sourceSQL);
    return iterate.apply(this, args);
  });
  find('harbor', reader);
  assert.equal(seen.length, 1);
  const db = new DatabaseSync(path, {readOnly: true});
  t.after(() => db.close());
  const blanks = Array.from({length: seen[0].split('?').length - 1}, () => 'alpha');
  const plan = db.prepare(`EXPLAIN QUERY PLAN ${seen[0]}`).all(...blanks).map(row => String(row.detail));
  assert.ok(!plan.some(step => step.includes('TEMP B-TREE FOR ORDER BY')), plan.join('; '));
});
