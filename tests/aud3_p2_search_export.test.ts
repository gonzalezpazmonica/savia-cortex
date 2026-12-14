import assert from 'node:assert/strict';
import { test } from 'node:test';
import { scope, SOURCES, stop, world, type Dict, type World } from './fixtures/aud3_world.ts';

// External audit of 2026-12-14: P2-3 (hidden candidates must not be distinguishable by the work cap),
// P2-6 (two exports without writes must be identical) and P2-7 (regressions that exercised nothing).

const TOKEN = 'zzhiddenterm';

// S1 is withdrawn and its derived copies D are still stored: the traversal bound of 1 is exceeded, so
// nothing derived is physically withdrawn and only the visibility rule hides them.
function interrupted(t: any, copies: number) {
  const w = world(t, undefined, {traversalBound: 1});
  w.observe('S1', 'S3', 'S4');
  const derived = Array.from({length: copies}, (_, i) => w.text(`${TOKEN} copy number ${i}`, 'fixture:copy' + i));
  w.run('claim_add', {idempotency_key: 'c', statement: 'plain',
    support: [w.ref('S1'), ...derived.map(record_id => ({record_id, derived_from: w.ids.S1})), w.ref('S4')]});
  w.reopen({traversalBound: 1, afterWithdrawalRecorded: stop});
  assert.throws(() => w.withdraw(w.ids.S3, {record_ids: [w.ids.S1]}), /stop/);
  return {w, derived};
}
const search = (w: World, query: string, workCap: number) =>
  w.store.execute(scope, 'search', {query, limit: 10}, {workCap, deadlineMs: 60_000}) as Dict;
function outcome(fn: () => Dict): string {
  try { return JSON.stringify(fn()); } catch (error) { return (error as {code?: string}).code ?? String(error); }
}

test('P2-3: hidden derived candidates sharing a term do not trip the work cap: same answer as an absent term', t => {
  const {w, derived} = interrupted(t, 3);
  // Positive control: the copies are really still stored and still match the term in the index.
  assert.equal(derived.length, 3);
  assert.equal(w.run('get', {record_id: derived[0]}).text, null);
  const present = outcome(() => search(w, TOKEN, 1));
  const absent = outcome(() => search(w, 'zzabsentterm', 1));
  assert.equal(present, absent);
  assert.equal(present, JSON.stringify({hits: [], truncated: false}));
});

test('P2-3: with many hidden candidates (over the default cap shape) the answer is still the empty one', t => {
  const {w} = interrupted(t, 40);
  assert.equal(outcome(() => search(w, TOKEN, 5)), JSON.stringify({hits: [], truncated: false}));
});

test('P2-3: control: visible candidates past the cap still fail with WORK_CAP_EXCEEDED', t => {
  const w = world(t);
  w.text(`${TOKEN} one`);
  w.text(`${TOKEN} two`);
  assert.equal(outcome(() => search(w, TOKEN, 1)), 'WORK_CAP_EXCEEDED');
  assert.equal(JSON.parse(outcome(() => search(w, TOKEN, 2))).hits.length, 2);
});

test('P2-6: two exports with no write in between are identical during an interrupted withdrawal', async t => {
  const {w} = interrupted(t, 2);
  const first = JSON.stringify(w.run('export'));
  await new Promise(resolve => setTimeout(resolve, 15));
  const second = JSON.stringify(w.run('export'));
  assert.equal(first, second);
  // Control: the hidden records are in the export as withdrawn markers, not skipped.
  assert.equal(w.run('export').records.filter((r: Dict) => r.version === 2).length >= 3, true);
});

test('P2-6: the date shown for a hidden derived record is the one persisted for the withdrawal that caused it', t => {
  const {w, derived} = interrupted(t, 2);
  const origin = w.run('export').records.find((r: Dict) => r.id === w.ids.S1)!;
  const copy = w.run('get', {record_id: derived[0]});
  assert.equal(copy.withdrawn_at, origin.withdrawn_at);
  assert.equal(w.run('export').records.find((r: Dict) => r.id === derived[0])!.withdrawn_at, origin.withdrawn_at);
});

// ---- P2-7: the two regressions of tests/sc007_a1_withdrawal.test.ts that exercised nothing ----

test('P2-7: past the traversal bound the derived source is NOT withdrawn, is hidden by the rule, and its statement is the operator text', t => {
  // Two derived sources against a bound of one: the traversal overflows, so S2 stays stored as version 1.
  const w = world(t, undefined, {traversalBound: 1});
  w.observe('S1', 'S2', 'S3', 'S4', 'S6');
  w.run('claim_add', {idempotency_key: 'c', statement: 'plain',
    support: [w.ref('S1'), {record_id: w.ids.S2, derived_from: w.ids.S1}, {record_id: w.ids.S6, derived_from: w.ids.S1}, w.ref('S4')]});
  w.reopen({traversalBound: 1, afterWithdrawalRecorded: stop});
  assert.throws(() => w.withdraw(w.ids.S3, {record_ids: [w.ids.S1]}), /stop/);
  // Positive control: the overflow really happened (the copy is stored, version 1) and is hidden anyway.
  const stored = w.run('export').records.find((r: Dict) => r.id === w.ids.S2)!;
  assert.equal(stored.text, null);
  assert.equal(stored.version, 2);
  const live = w.run('claim_add', {idempotency_key: 'later', statement: SOURCES.S2.text, support: [w.ref('S4')]}).claim_id;
  w.run('recompute');
  assert.equal(w.view(live).conclusion, SOURCES.S2.text);
});

test('P2-7: search in the interrupted window returns no hit and no id of a hidden source, with a positive control', t => {
  const {w, derived} = interrupted(t, 2);
  const hidden = search(w, TOKEN, 1000);
  assert.deepEqual(hidden.hits, []);
  for (const id of [...derived, w.ids.S1]) assert.equal(JSON.stringify(hidden).includes(id), false, id);
  // Positive control: a visible source with the same search path is found, by id.
  const found = search(w, SOURCES.S4.token, 1000);
  assert.deepEqual(found.hits.map((h: Dict) => h.record_id), [w.ids.S4]);
});
