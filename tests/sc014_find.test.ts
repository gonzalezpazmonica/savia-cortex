import assert from 'node:assert/strict';
import { copyFileSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { cli, refused, saved, scope, withdrawn, workspace, type Workspace } from './support/sc014.ts';

// `find` (SC-009) and the withdrawal ledger (SC-014) were built apart. What the ledger asks of every
// read, it asks of this one.

const TEXT = 'synthetic-marker';

// A database put back from before the withdrawal of `id`, beside the current ledger and mirror.
function old(t: TestContext, records: Array<[key: string, text: string]>, withdraw = 0) {
  const w = workspace(t);
  const store = w.open();
  const ids = records.map(([key, text]) => saved(store, key, text, {source_ref: 'fixture:document'}));
  store.close();
  copyFileSync(w.db, join(w.dir, 'old'));
  const second = w.open();
  withdrawn(second, 'r', ids[withdraw]);
  second.close();
  copyFileSync(join(w.dir, 'old'), w.db);
  return {w, ids};
}

type Found = {outcome: string; hits: Array<{record_id: string}>};
const find = (w: Workspace, query: string) => cli(w, ['find', w.scope, w.db], {query, limit: 5});
const damage = (w: Workspace) => writeFileSync(w.db + '.withdrawn',
  readFileSync(w.db + '.withdrawn', 'utf8') + 'not a line\n');

test('find refuses over a damaged ledger, like the other reads', t => {
  const {w} = old(t, [['a', TEXT]]);
  damage(w);
  const run = find(w, TEXT);
  assert.equal(run.status, 1, run.stdout);
  assert.equal(run.stdout, '');
  assert.match(run.stderr, /WITHDRAWAL_LEDGER_UNREADABLE/);
  for (const readOnly of [false, true]) {
    refused(() => w.open(w.db, {}, readOnly).execute(scope, 'find', {query: TEXT, limit: 5}), 'UNAVAILABLE',
      /WITHDRAWAL_LEDGER_UNREADABLE/);
  }
});

test('find does not show what only the ledger hides, and says the database is older', t => {
  const {w, ids} = old(t, [['a', TEXT], ['b', 'synthetic kept note']]);
  const run = find(w, TEXT);
  assert.equal(run.status, 0, run.stderr);
  assert.deepEqual((JSON.parse(run.stdout) as Found).hits.map(hit => hit.record_id), [ids[1]]);
  assert.match(run.stderr, /WITHDRAWN_BY_LEDGER/);
  // The server reads the same database without writing it.
  const reader = w.open(w.db, {}, true).execute(scope, 'find', {query: TEXT, limit: 5}) as Found;
  assert.deepEqual(reader.hits.map(hit => hit.record_id), [ids[1]]);
});

test('text that only the ledger hides does not lift another record of its document over the floor', t => {
  // Seven searched terms ask for three in the document; the kept record holds two, the withdrawn one the third.
  const {w} = old(t, [['a', 'violin'], ['b', 'zorro tejado']]);
  const run = find(w, 'violin zorro tejado cuchara ventana puerto camino');
  assert.equal(run.status, 0, run.stderr);
  const reply = JSON.parse(run.stdout) as Found;
  assert.equal(reply.outcome, 'nothing_relevant', run.stdout);
  assert.deepEqual(reply.hits, []);
});
