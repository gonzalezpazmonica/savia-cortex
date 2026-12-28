import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { runBatch, parseBatch } from '../src/batch.ts';
import { ProposalStore } from '../src/proposal_store.ts';
import { observation, proposal, refused, saved, scope, withdrawn, workspace, type Workspace } from './support/sc014.ts';

// SC-014 S3 (rule 7): a withdrawal replaces the unkeyed hash that confirms a guessed text by its keyed form.

const sha = (value: unknown) => createHash('sha256').update(typeof value === 'string' ? value : JSON.stringify(value)).digest('hex');
const TEXT = 'PIN-1234';
const AT = '2026-01-01T00:00:00.000Z';
const former = (key: string) => sha(['fixture:' + key, AT, TEXT]);

const hashes = (w: Workspace) => {
  const db = new DatabaseSync(w.db, {readOnly: true});
  try {
    return db.prepare('SELECT operation, request_key, payload_hash FROM receipts ORDER BY rowid').all()
      .map(row => [String(row.operation), String(row.request_key), String(row.payload_hash)]);
  } finally { db.close(); }
};

function everyFile(w: Workspace, bundle: string): string {
  const mirrors = readdirSync(join(w.state, 'withdrawn')).map(name => join(w.state, 'withdrawn', name));
  return [w.db, w.db + '.withdrawn', ...mirrors].map(file => readFileSync(file, 'latin1')).join('') + bundle;
}

test('criterion 3: after a withdrawal no file holds the unkeyed hash of the text nor the former receipt hash', t => {
  const w = workspace(t);
  const store = w.open();
  const id = saved(store, 'a', TEXT);
  saved(store, 'other', 'stays');
  assert.equal(hashes(w)[0][2], former('a'), 'what S3 starts from');
  const kept = hashes(w)[1][2];
  withdrawn(store, 'r', id);
  const bundle = JSON.stringify(store.execute(scope, 'export', {}));
  store.close();
  assert.match(hashes(w)[0][2], /^h:[0-9a-f]{16}:[0-9a-f]{64}$/);
  assert.equal(hashes(w)[1][2], kept, 'the receipt of a live record is not touched');
  const content = everyFile(w, bundle);
  for (const [what, value] of [['former receipt hash', former('a')], ['hash of the text', sha(TEXT)],
    ['hash of the JSON text', sha(JSON.stringify(TEXT))]]) assert.ok(!content.includes(value), what);
});

test('a replay under the same key still answers the original receipt, and other content still conflicts', t => {
  const w = workspace(t);
  const store = w.open();
  const first = store.execute(scope, 'observe', observation('a', TEXT)) as {record_id: string};
  withdrawn(store, 'r', first.record_id);
  assert.deepEqual(store.execute(scope, 'observe', observation('a', TEXT)), first);
  refused(() => saved(store, 'a', 'something else'), 'CONFLICT');
});

test('a replay that cannot be checked for want of the key fails closed', t => {
  const w = workspace(t);
  const store = w.open();
  const id = saved(store, 'a', TEXT);
  withdrawn(store, 'r', id);
  renameSync(w.key, w.key + '.away');
  refused(() => saved(store, 'a', TEXT), 'UNAVAILABLE', /^WITHDRAWAL_KEY_MISSING: /);
});

test('the receipts of a batch, of derived records and of an accepted proposal are keyed too', t => {
  const w = workspace(t);
  const store = w.open();
  const reply = runBatch(store, scope, parseBatch({schema_version: 1, observe: [observation('a', TEXT), observation('b', TEXT)]}));
  const [source, derived] = reply.observe.map(item => item.record_id);
  const reason = saved(store, 'c', 'why');
  const queue = new ProposalStore(w.proposals, {mainPath: w.db});
  t.after(() => queue.close());
  // Another text: one that is already kept would create no note of its own (SC-008 annex A2).
  const made = queue.create(scope, 'observe', proposal('p', TEXT + ' again'));
  const accepted = queue.accept(made.proposal_id, made.payload_hash, scope, {main: store, identityExpired: () => false});
  store.execute(scope, 'claim_add', {statement: 'invented', idempotency_key: 'claim',
    support: [{record_id: source, group: 'g'}, {record_id: derived, derived_from: source}]});
  store.execute(scope, 'withdraw', {record_ids: [source], reason_record_id: reason, idempotency_key: 'w'});
  withdrawn(store, 'r', accepted.applied!.record_id);
  const byKey = new Map(hashes(w).map(([operation, key, hash]) => [operation + ':' + key, hash]));
  for (const receipt of ['observe:a', 'observe:b', 'accept:' + made.proposal_id]) assert.match(byKey.get(receipt)!, /^h:/, receipt);
  assert.doesNotMatch(byKey.get('observe:c')!, /^h:/);
  // The proposal store keeps the hash SC-008 asks for; the main database does not.
  assert.ok(!readFileSync(w.db, 'latin1').includes(made.payload_hash));
});

test('the receipts of a record are found through an index, not by reading every receipt', t => {
  const w = workspace(t);
  w.open().close();
  const db = new DatabaseSync(w.db, {readOnly: true});
  t.after(() => db.close());
  const plan = db.prepare(`EXPLAIN QUERY PLAN SELECT rowid FROM receipts WHERE operation IN ('observe','accept')
    AND namespace=? AND json_extract(response,'$.record_id') IN (SELECT value FROM json_each(?))`).all('ns', '[]')
    .map(row => String(row.detail)).join('\n');
  assert.match(plan, /SEARCH receipts USING INDEX receipts_record/);
});
