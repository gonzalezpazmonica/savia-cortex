// SC-010 acceptance criteria B4, B5, B7 and B17: a killed, paused or blocked `cortex batch` process.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test, type TestContext } from 'node:test';
import { batchOf, filler, observation, retirement, workspace } from './support/batch.ts';

function replacement(t: TestContext) {
  const ws = workspace(t);
  const old = ws.ok('batch', batchOf([observation('old-1', 'section one old'), observation('old-2', 'section two old')]))
    .observe.map(item => item.record_id);
  const input = batchOf([observation('new-1', 'section one new'), observation('new-2', 'section two new')],
    old.map(id => retirement(id)));
  const active = () => ws.hits('section');
  return {...ws, old: [...old].sort(), input, active};
}

function killed(ws: ReturnType<typeof replacement>, hook: string) {
  const run = ws.cli('batch', ws.input, {CORTEX_BATCH_HOOK: hook});
  assert.equal(run.signal, 'SIGKILL', run.stderr);
  assert.equal(run.stdout, '');
}

function appliedOnce(ws: ReturnType<typeof replacement>, replayed: boolean) {
  const reply = ws.ok('batch', ws.input);
  assert.deepEqual([...reply.observe, ...reply.retire].map(item => item.replayed), [replayed, replayed, replayed, replayed]);
  assert.deepEqual(ws.active(), reply.observe.map(item => item.record_id).sort());
  assert.equal(ws.state().records.length, 4);
}

const listed = (ws: ReturnType<typeof replacement>, id: string) => ws.ledger().includes(id);

test('B4: killed before the ledger append, nothing is applied and nothing is listed', t => {
  const ws = replacement(t);
  const before = ws.state();
  killed(ws, 'kill-before-ledger');
  assert.deepEqual(ws.active(), ws.old);
  assert.deepEqual(ws.state(), before);
  assert.equal(ws.ledger(), '');
  appliedOnce(ws, false);
});

test('B4: killed after the ledger append and before COMMIT, the retirements are listed and not applied', t => {
  const ws = replacement(t);
  const before = ws.state();
  killed(ws, 'kill-before-commit');
  // Read the base directly: opening it through the CLI is what a later command does, and changes nothing.
  assert.deepEqual(ws.state(), before);
  for (const id of ws.old) assert.ok(listed(ws, id));
  // Listed: readers hide them until the batch is sent again (SC-014 rule 8).
  assert.deepEqual(ws.active(), []);
  appliedOnce(ws, false);
});

test('B4: killed after COMMIT and before the reply, resubmitting replays the same receipts', t => {
  const ws = replacement(t);
  killed(ws, 'kill-after-commit');
  const committed = ws.state();
  appliedOnce(ws, true);
  assert.deepEqual(ws.state(), committed);
  const receipts = committed.receipts.map(row => JSON.parse(String(row.response)).receipt).sort();
  const reply = ws.ok('batch', ws.input);
  assert.deepEqual([...reply.observe, ...reply.retire].map(item => item.receipt).concat(
    ws.state().receipts.filter(row => String(row.request_key).startsWith('old-'))
      .map(row => JSON.parse(String(row.response)).receipt)).sort(), receipts);
});

test('B5: a 6-batch load killed in the fourth and resubmitted whole leaves one record per item', t => {
  const ws = workspace(t);
  const batches = Array.from({length: 6}, (_, b) =>
    batchOf(Array.from({length: 5}, (_, i) => observation(`load-${b}-${i}`))));
  for (const input of batches.slice(0, 3)) ws.ok('batch', input);
  assert.equal(ws.cli('batch', batches[3], {CORTEX_BATCH_HOOK: 'kill-before-commit'}).signal, 'SIGKILL');
  assert.equal(ws.state().records.length, 15);
  const replies = batches.map(input => ws.ok('batch', input));
  assert.deepEqual(replies.map(reply => reply.observe[0].replayed), [true, true, true, false, false, false]);
  const rows = ws.state().records;
  assert.equal(rows.length, 30);
  assert.equal(new Set(rows.map(row => row.source_ref)).size, 30);
});

function paused(ws: ReturnType<typeof workspace>, input: unknown, query: string) {
  const out = join(ws.dir, `seen-${query.replaceAll(' ', '-')}.json`);
  const run = ws.cli('batch', input, {CORTEX_BATCH_HOOK: 'read-before-commit', CORTEX_BATCH_QUERY: query,
    CORTEX_BATCH_HOOK_OUT: out});
  assert.equal(run.status, 0, run.stderr);
  return {seen: JSON.parse(readFileSync(out, 'utf8')), reply: JSON.parse(run.stdout)};
}

test('B7: a reader sees only the old set before COMMIT and only the new set after', t => {
  const ws = replacement(t);
  const {seen, reply} = paused(ws, ws.input, 'section');
  assert.deepEqual(seen, {ids: ws.old, truncated: false});
  assert.deepEqual(ws.active(), reply.observe.map((item: {record_id: string}) => item.record_id).sort());
});

// 500 texts of 16,000 bytes outgrow the page cache: without PRAGMA cache_spill=OFF the writer takes
// the exclusive lock long before COMMIT and the reader fails.
test('B7: a reader keeps answering while a batch of 500 items is paused before COMMIT', t => {
  const ws = workspace(t);
  const old = ws.ok('batch', batchOf(Array.from({length: 10}, (_, i) => observation(`old-${i}`, `shared old ${i}`))))
    .observe.map(item => item.record_id);
  const input = batchOf(Array.from({length: 490}, (_, i) => observation(`big-${i}`, filler(`shared new ${i}`, 16_000))),
    old.map(id => retirement(id)));
  const {seen, reply} = paused(ws, input, 'shared');
  assert.deepEqual(seen, {ids: [...old].sort(), truncated: false});
  assert.equal(reply.observe.length, 490);
  assert.deepEqual(ws.hits('shared old'), []);
  assert.equal(ws.hits('shared new').length, 50);
});

test('B17: a COMMIT that fails without a crash applies nothing and resubmitting applies it once', t => {
  const ws = replacement(t);
  const before = ws.state();
  const reader = new DatabaseSync(ws.database, {readOnly: true});
  t.after(() => reader.close());
  reader.exec('BEGIN');
  reader.prepare('SELECT count(*) FROM records').get();
  ws.fails(ws.cli('batch', ws.input), {error: 'UNAVAILABLE', detail: 'DATABASE_BUSY: another process is using the ' +
    'database file. Nothing is wrong with it. Wait a moment and run the command again'});
  reader.exec('COMMIT');
  assert.deepEqual(ws.state(), before);
  for (const id of ws.old) assert.ok(listed(ws, id));
  appliedOnce(ws, false);
});
