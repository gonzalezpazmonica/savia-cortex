import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { runBatch, parseBatch, BatchError } from '../src/batch.ts';
import { CortexError } from '../src/store.ts';
import { cli, lines, observation, refused, saved, scope, withdrawn, workspace, type Workspace } from './support/sc014.ts';

// SC-014 S2: `observe` and `batch` stop at a withdrawn text and apply only with an express answer.

const counts = (w: Workspace) => {
  const db = new DatabaseSync(w.db, {readOnly: true});
  try {
    const n = (table: string) => Number(db.prepare(`SELECT count(*) AS n FROM ${table}`).get()!.n);
    return {records: n('records'), receipts: n('receipts'), overrides: n('withdrawal_overrides')};
  } finally { db.close(); }
};
const overrides = (w: Workspace) => {
  const db = new DatabaseSync(w.db, {readOnly: true});
  try {
    return db.prepare('SELECT record_id, withdrawn_id, operation, answer FROM withdrawal_overrides ORDER BY rowid')
      .all().map(row => ({...row}));
  } finally { db.close(); }
};
const recordIds = (error: CortexError) => (error as CortexError & {recordIds: string[]}).recordIds;

test('criterion 1: a withdrawn text is refused, whatever its spacing and capitals, and applies when named', t => {
  const w = workspace(t);
  const store = w.open();
  const id = saved(store, 'a', 'The quiet harbour closes at nine');
  withdrawn(store, 'r', id);
  const before = counts(w);
  for (const [key, text] of [['b', 'The quiet harbour closes at nine'], ['c', '  the  QUIET\nharbour closes at NINE ']]) {
    const error = refused(() => saved(store, key, text), 'WITHDRAWN_BEFORE');
    assert.deepEqual(recordIds(error), [id]);
    assert.doesNotMatch(String(error.detail), /harbour|nine/i);
  }
  assert.deepEqual(counts(w), before);
  refused(() => saved(store, 'b', 'The quiet harbour closes at nine', {despite_withdrawal: ['another']}), 'WITHDRAWN_BEFORE');
  const again = saved(store, 'b', 'The quiet harbour closes at nine', {despite_withdrawal: [id]});
  assert.deepEqual(counts(w), {records: before.records + 1, receipts: before.receipts + 1, overrides: 1});
  assert.deepEqual(overrides(w), [{record_id: again, withdrawn_id: id, operation: 'observe', answer: 'despite_withdrawal'}]);
});

test('every withdrawn record that held the text has to be named', t => {
  const w = workspace(t);
  const store = w.open();
  const ids = [saved(store, 'a', 'twice'), saved(store, 'b', 'twice')];
  ids.forEach((id, i) => withdrawn(store, 'r' + i, id));
  const error = refused(() => saved(store, 'c', 'twice', {despite_withdrawal: [ids[0]]}), 'WITHDRAWN_BEFORE');
  assert.deepEqual([...recordIds(error)].sort(), [...ids].sort());
  saved(store, 'c', 'twice', {despite_withdrawal: ids});
  assert.equal(overrides(w).length, 2);
});

test('criterion 2: a paraphrase is stored without a warning, and so is the same text in another namespace', t => {
  const w = workspace(t);
  const store = w.open();
  withdrawn(store, 'r', saved(store, 'a', 'The quiet harbour closes at nine'));
  saved(store, 'b', 'At nine the quiet harbour shuts');
  store.execute({principal: 'p', namespace: 'other'}, 'observe', observation('c', 'The quiet harbour closes at nine'));
  assert.deepEqual(store.warnings, []);
});

test('a replay of the original write still answers its receipt and writes nothing', t => {
  const w = workspace(t);
  const store = w.open();
  const id = saved(store, 'a', 'replayed text');
  withdrawn(store, 'r', id);
  assert.equal(saved(store, 'a', 'replayed text'), id);
  assert.equal(counts(w).records, 1);
});

test('a ledger without marks, as written before SC-014, stops nothing and needs no key', t => {
  const w = workspace(t);
  const store = w.open();
  store.execute(scope, 'observe', observation('seed', 'seed'));
  assert.ok(lines(w.db + '.withdrawn').every(line => line.mark === undefined));
  saved(store, 'a', 'seed');
});

const item = (i: number, text = 'batch note ' + i) => ({...observation('k' + i, text)});
const batchOf = (observe: object[], retire: object[] = []) => parseBatch({schema_version: 1, observe, retire});

test('criterion 5: a batch with one matching item among 100 writes nothing and names that item', t => {
  const w = workspace(t);
  const store = w.open();
  const id = saved(store, 'a', 'batch secret');
  withdrawn(store, 'r', id);
  const before = counts(w);
  const items = Array.from({length: 100}, (_, i) => item(i, i === 41 ? 'BATCH   secret' : undefined));
  const error = refused(() => runBatch(store, scope, batchOf(items)), 'WITHDRAWN_BEFORE') as BatchError;
  assert.deepEqual(error.context, {items: [{list: 'observe', index: 41, record_ids: [id]}]});
  assert.deepEqual(counts(w), before);
  items[41] = {...items[41], despite_withdrawal: [id]} as typeof items[number];
  assert.equal(runBatch(store, scope, batchOf(items)).observe.length, 100);
  assert.equal(overrides(w).length, 1);
});

test('a batch names every matching item, not only the first', t => {
  const w = workspace(t);
  const store = w.open();
  const id = saved(store, 'a', 'twice over');
  withdrawn(store, 'r', id);
  const error = refused(() => runBatch(store, scope, batchOf([item(0, 'twice over'), item(1), item(2, 'Twice over')])),
    'WITHDRAWN_BEFORE') as BatchError;
  assert.deepEqual((error.context as {items: {index: number}[]}).items.map(entry => entry.index), [0, 2]);
});

// The check is against what was withdrawn when the batch began: a batch that saves a text and retires a
// record that holds it is the operator replacing one by the other, in one command.
test('a batch that replaces a record by one with the same text is not stopped', t => {
  const w = workspace(t);
  const store = w.open();
  const id = saved(store, 'a', 'unchanged section');
  const reply = runBatch(store, scope, batchOf([item(0, 'unchanged section')],
    [{record_id: id, expected_version: 1, reason: 'replaced', idempotency_key: 'x'}]));
  assert.equal(reply.observe[0].state, 'active');
  refused(() => saved(store, 'later', 'unchanged section'), 'WITHDRAWN_BEFORE');
});

test('criterion 10: a command reads each ledger once, whatever the number of items', t => {
  const w = workspace(t);
  const first = w.open();
  withdrawn(first, 'r', saved(first, 'a', 'gone'));
  first.close();
  const reads = new Map<string, number>();
  // A ledger is read whole only to be parsed.
  const read = fs.readFileSync;
  t.mock.method(fs, 'readFileSync', (file: fs.PathOrFileDescriptor, ...rest: []) => {
    if (/\.(withdrawn|jsonl)$/.test(String(file))) reads.set(String(file), (reads.get(String(file)) ?? 0) + 1);
    return read(file, ...rest);
  });
  syncBuiltinESMExports();
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
  const store = w.open();
  runBatch(store, scope, batchOf(Array.from({length: 100}, (_, i) => item(i))));
  assert.equal(reads.size, 2);
  assert.deepEqual([...reads.values()], [1, 1]);
});

test('the command line refuses with a code and the record ids, never the text, and applies with the answer', t => {
  const w = workspace(t);
  const store = w.open();
  const id = saved(store, 'a', 'synthetic-marker');
  withdrawn(store, 'r', id);
  store.close();
  const run = cli(w, ['observe', w.scope, w.db], observation('b', 'synthetic-marker'));
  assert.equal(run.status, 1);
  assert.equal(run.stdout, '');
  const error = JSON.parse(run.stderr);
  assert.deepEqual([error.error, error.record_ids], ['WITHDRAWN_BEFORE', [id]]);
  assert.match(error.detail, /despite_withdrawal/);
  assert.doesNotMatch(run.stderr, /synthetic-marker/);
  const answered = cli(w, ['observe', w.scope, w.db], {...observation('b', 'synthetic-marker'), despite_withdrawal: [id]});
  assert.equal(answered.status, 0, answered.stderr);
  const batch = cli(w, ['batch', w.scope, w.db], {schema_version: 1, observe: [observation('c', 'synthetic-marker')]});
  assert.deepEqual(JSON.parse(batch.stderr).items, [{list: 'observe', index: 0, record_ids: [id]}]);
});

test('the named option skips the check for one command, says so and records it', t => {
  const w = workspace(t);
  const store = w.open();
  const id = saved(store, 'a', 'skipped text');
  withdrawn(store, 'r', id);
  store.close();
  const run = cli(w, ['observe', w.scope, w.db, '--skip-withdrawal-check'], observation('b', 'skipped text'));
  assert.equal(run.status, 0, run.stderr);
  assert.equal(JSON.parse(run.stderr).warning, 'WITHDRAWAL_CHECK_SKIPPED');
  assert.deepEqual(overrides(w), [{record_id: JSON.parse(run.stdout).record_id, withdrawn_id: '',
    operation: 'observe', answer: 'check_skipped'}]);
  assert.equal(cli(w, ['search', w.scope, w.db, '--skip-withdrawal-check'], {query: 'x', limit: 1}).status, 2);
});

test('an answer that is not a list of identifiers is invalid input', t => {
  const w = workspace(t);
  const store = w.open();
  for (const despite of ['id', [], [1], [''], Array(1025).fill('x')]) {
    refused(() => saved(store, 'a', 'text', {despite_withdrawal: despite}), 'INVALID_INPUT');
  }
});
