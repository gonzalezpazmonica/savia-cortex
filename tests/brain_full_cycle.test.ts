// SC-013 annex A2: the pieces of the memory together, and a copy that takes all of them. Invented data only; the format is
// docs/contracts/backup-set-v5.md.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { SECTIONS } from '../src/bundle_set.ts';
import { depends } from '../src/dependencies_cli.ts';
import { observeFields, type Store, type StoreOptions } from '../src/store.ts';
import { observation, refused, revocation, saved, scope, type Workspace, workspace } from './support/sc014.ts';

const sha = (bytes: string | Buffer) => createHash('sha256').update(bytes).digest('hex');
const partFile = (index: number) => `part-${String(index).padStart(5, '0')}.json`;
const manifestOf = (dir: string): Record<string, any> => JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'));

const exported = (store: Store, directory: string) => store.execute(scope, 'export-set', {directory, history: true}) as {watermark: string};
let targets = 0;
// Another computer: the ledger that was kept, and no database. `watermark` is what the person kept.
function restored(w: Workspace, set: string, watermark: string = manifestOf(set).watermark, options: StoreOptions = {}): string {
  const path = join(w.dir, `target-${targets++}.sqlite`);
  copyFileSync(w.db + '.withdrawn', path + '.withdrawn');
  const before = process.env.CORTEX_WITHDRAWAL_WATERMARK;
  process.env.CORTEX_WITHDRAWAL_WATERMARK = watermark;
  let store: Store | undefined;
  try {
    store = w.open(path, {exclusive: true, ...options});
    store.execute(scope, 'restore-set', {directory: set});
  } finally {
    store?.close();
    if (before === undefined) delete process.env.CORTEX_WITHDRAWAL_WATERMARK;
    else process.env.CORTEX_WITHDRAWAL_WATERMARK = before;
  }
  return path;
}
function corrected(store: Store, key: string, old: string, text: string): string {
  return store.inBatch(scope, steps => {
    const {receipt} = steps.observe({...observeFields(observation(key, text)), replacing: {targets: [{record_id: old, expected_version: 1}], reason_code: 'outdated'}});
    steps.settle();
    return receipt.record_id;
  });
}
// The rows of a table that a copy carries, as they were written.
function rows(path: string, table: string): object[] {
  const db = new DatabaseSync(path, {readOnly: true});
  try { return db.prepare(`SELECT * FROM ${table} WHERE namespace=? ORDER BY rowid`).all(scope.namespace).map(row => ({...row})); } finally { db.close(); }
}
const damage = (path: string, sql: string) => {
  const db = new DatabaseSync(path);
  try { db.exec(sql); } finally { db.close(); }
};

// C2

test('C2: conditions come back as they were, also those that a correction inherited and the person took away', t => {
  const w = workspace(t);
  const store = w.open();
  const [before, base, other] = ['before', 'base', 'other'].map(key => saved(store, key, `texto inventado ${key}`));
  const claim = (store.execute(scope, 'claim_add', {statement: 'una afirmación inventada', idempotency_key: 'c',
    support: [{record_id: other, group: 'g'}]}) as {claim_id: string}).claim_id;
  const link = (dependent_id: string, condition_id: string, group?: string) => depends(w.db, scope, 'add', {dependent_id, condition_id, group});
  link(before, base, 'one');
  link(before, other, 'two');
  const after = corrected(store, 'after', before, 'texto inventado after');
  // Writing the correction again would bring this one back.
  depends(w.db, scope, 'remove', {dependent_id: after, condition_id: base});
  link(base, claim);
  link(claim, after);
  store.execute(scope, 'revoke', revocation('r', other));
  const kept = rows(w.db, 'dependencies');
  assert.equal(kept.length, 5);
  const said = (path: string) => [before, base, other, after, claim].map(id => depends(path, scope, 'list', {id}).depends);
  const seen = said(w.db);
  const set = join(w.dir, 'set');
  exported(store, set);
  const path = restored(w, set);
  assert.deepEqual(rows(path, 'dependencies'), kept);
  assert.deepEqual(said(path), seen);
});

test('C2: a link to something that the copy does not have is named, and nothing is restored', t => {
  const w = workspace(t);
  const store = w.open();
  const [note, base] = ['note', 'base'].map(key => saved(store, key, `texto inventado ${key}`));
  depends(w.db, scope, 'add', {dependent_id: note, condition_id: base});
  store.close();
  const lost = '00000000-0000-4000-8000-000000000001';
  damage(w.db, `UPDATE dependencies SET condition_id='${lost}'`);
  const set = join(w.dir, 'set');
  exported(w.open(), set);
  const error = refused(() => restored(w, set), 'INVALID_BUNDLE', /^SET_LINKS_MISSING: /);
  assert.match(error.detail!, new RegExp(`dependencies: ${lost}`));
  assert.ok(!error.detail!.includes('inventado'));
  assert.deepEqual(rows(join(w.dir, `target-${targets - 1}.sqlite`), 'records'), []);
});

test('C2: notes and claims come back in the order in which they were saved', t => {
  const w = workspace(t);
  const store = w.open();
  const notes = Array.from({length: 12}, (_, i) => saved(store, `n${i}`, `texto inventado ${i}`));
  const claims = Array.from({length: 8}, (_, i) => (store.execute(scope, 'claim_add', {statement: `afirmación inventada ${i}`,
    idempotency_key: `c${i}`}) as {claim_id: string}).claim_id);
  const seen = (from: Store) => {
    const reader = from.reader(scope);
    const [{records}] = reader.batch({schema_version: 1, steps: [{op: 'list', limit: 50}]}).steps as unknown as Array<{records: Array<{record_id: string}>}>;
    return [records.map(note => note.record_id), reader.claims({}).claims.map(claim => claim.claim_id)];
  };
  assert.deepEqual(seen(store), [notes, claims]);
  const set = join(w.dir, 'set');
  exported(store, set);
  assert.deepEqual(seen(w.open(restored(w, set))), [notes, claims]);
});
