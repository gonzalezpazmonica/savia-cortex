import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { Store } from '../src/store.ts';
import { scope, SOURCES, stop, world, type Dict, World } from './fixtures/aud3_world.ts';

// External audit of 2026-12-14, P1-2: a base whose SC-007 schema is incomplete must not be served
// as if it had no claims (rule 5 would stop applying) nor have its tables recreated empty.

const CLAIM_TABLES = ['claims', 'claim_refs', 'statement_sources', 'withdrawals', 'withdrawal_sources'];

function raw(path: string, sql: string) {
  const db = new DatabaseSync(path);
  try { db.exec(sql); } finally { db.close(); }
}
function tables(path: string): string[] {
  const db = new DatabaseSync(path, {readOnly: true});
  try {
    return db.prepare("SELECT name FROM sqlite_schema WHERE type='table'").all().map(r => String(r.name));
  } finally { db.close(); }
}
function code(fn: () => unknown): string {
  try { fn(); } catch (error) { return (error as {code?: string}).code ?? String(error); }
  return 'NO_ERROR';
}

// A base with an interrupted withdrawal: S2 derives from the withdrawn S1 and is still stored.
function interrupted(t: any): {w: World; path: string} {
  const w = world(t, undefined, {traversalBound: 0});
  w.observe('S1', 'S2', 'S3', 'S4');
  w.run('claim_add', {idempotency_key: 'p', statement: 's', support: [w.ref('S1'), {record_id: w.ids.S2, derived_from: w.ids.S1}, w.ref('S4')]});
  w.reopen({traversalBound: 0, afterWithdrawalRecorded: stop});
  assert.throws(() => w.withdraw(w.ids.S3, {record_ids: [w.ids.S1]}), /stop/);
  w.store.close();
  return {w, path: w.path};
}

test('P1-2: control: the interrupted base hides the derived text on reopen', t => {
  const {w} = interrupted(t);
  w.reopen(undefined, true);
  assert.equal(w.run('get', {record_id: w.ids.S2}).text, null);
  assert.deepEqual(w.run('search', {query: SOURCES.S2.token, limit: 5}).hits, []);
});

test('P1-2: a read-only open of a base missing one claim table is UNAVAILABLE', t => {
  const {path} = interrupted(t);
  raw(path, 'DROP TABLE statement_sources');
  assert.equal(code(() => new Store(path, true)), 'UNAVAILABLE');
});

test('P1-2: a write open of a base missing one claim table is UNAVAILABLE and recreates nothing', t => {
  for (const table of CLAIM_TABLES) {
    const {path} = interrupted(t);
    raw(path, `DROP TABLE ${table}`);
    assert.equal(code(() => new Store(path)), 'UNAVAILABLE', table);
    assert.equal(tables(path).includes(table), false, `${table} was recreated empty`);
  }
});

test('P1-2: a base that had its claim schema and lost every claim table is UNAVAILABLE, not "no claims"', t => {
  const {path} = interrupted(t);
  raw(path, CLAIM_TABLES.map(table => `DROP TABLE ${table}`).join(';'));
  assert.equal(code(() => new Store(path, true)), 'UNAVAILABLE');
  assert.equal(code(() => new Store(path)), 'UNAVAILABLE');
});

test('P1-2: a base written before SC-007 (no claim tables, never upgraded) still opens', t => {
  const {w, path} = interrupted(t);
  raw(path, CLAIM_TABLES.map(table => `DROP TABLE ${table}`).join(';') + ';PRAGMA user_version = 0');
  w.store = new Store(path, true);
  const got = w.store.execute(scope, 'get', {record_id: w.ids.S4}) as Dict;
  assert.equal(got.text, SOURCES.S4.text);
});
