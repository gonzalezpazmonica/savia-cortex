import assert from 'node:assert/strict';
import { chmodSync, existsSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { cli, keys, lines, observation, ok, proposal, refused, revocation, saved, scope, withdrawn, workspace,
  type Workspace } from './support/sc014.ts';
import { ProposalStore } from '../src/proposal_store.ts';

// SC-014 S4: `restore` passes the same check, and an absent, unreadable or changed key fails closed.

const TEXT = 'synthetic-marker';

// A bundle that holds two records with the same text and one with another; then the first is withdrawn.
// The second is not named by the ledger: only its mark tells.
function backed(w: Workspace) {
  const store = w.open();
  const gone = saved(store, 'a', TEXT);
  const twin = saved(store, 'b', TEXT);
  const other = saved(store, 'c', 'another note');
  const bundle = store.execute(scope, 'export', {}) as Record<string, unknown>;
  const {watermark} = withdrawn(store, 'r', gone);
  store.close();
  const target = join(w.dir, 'target.sqlite');
  writeFileSync(target + '.withdrawn', readFileSync(w.db + '.withdrawn'), {mode: 0o600});
  const restore = (flags: string[] = []) => cli(w, ['restore', w.scope, target, ...flags], bundle,
    {CORTEX_WITHDRAWAL_WATERMARK: watermark});
  const held = () => ok(w, 'search', {query: 'o', limit: 50}, target).hits.length +
    ok(w, 'search', {query: TEXT, limit: 50}, target).hits.length;
  return {gone, twin, other, bundle, target, restore, held, watermark};
}

const overrides = (path: string) => {
  const db = new DatabaseSync(path, {readOnly: true});
  try {
    return db.prepare('SELECT record_id, withdrawn_id, operation, answer FROM withdrawal_overrides').all().map(row => ({...row}));
  } finally { db.close(); }
};

test('restore stops at a record that holds a withdrawn text under another identifier, and keeps it when named', t => {
  const w = workspace(t);
  const b = backed(w);
  const stopped = b.restore();
  assert.equal(stopped.status, 1, stopped.stdout);
  const error = JSON.parse(stopped.stderr);
  assert.deepEqual([error.error, error.record_ids], ['WITHDRAWN_BEFORE', [b.twin]]);
  assert.match(error.detail, /--keep/);
  assert.doesNotMatch(stopped.stderr, new RegExp(TEXT));
  assert.deepEqual(ok(w, 'export', {}, b.target).records, [], 'the target stays empty');
  assert.equal(b.restore(['--keep', b.other]).status, 1, 'naming another record is no answer');
  const run = b.restore(['--keep', b.twin]);
  assert.equal(run.status, 0, run.stderr);
  const hits = ok(w, 'search', {query: TEXT, limit: 50}, b.target).hits;
  assert.deepEqual(hits.map((hit: {record_id: string}) => hit.record_id), [b.twin]);
  assert.deepEqual(overrides(b.target),
    [{record_id: b.twin, withdrawn_id: b.gone, operation: 'restore', answer: 'kept'}]);
});

test('a restore without any withdrawn text is as before, with or without marks', t => {
  const w = workspace(t);
  const store = w.open();
  saved(store, 'a', 'kept');
  const id = saved(store, 'b', 'gone');
  const bundle = store.execute(scope, 'export', {});
  const {watermark} = withdrawn(store, 'r', id);
  const target = join(w.dir, 'target.sqlite');
  writeFileSync(target + '.withdrawn', readFileSync(w.db + '.withdrawn'), {mode: 0o600});
  const run = cli(w, ['restore', w.scope, target], bundle, {CORTEX_WITHDRAWAL_WATERMARK: watermark});
  assert.equal(run.status, 0, run.stderr);
  assert.equal(run.stderr, '');
});

const BROKEN = {
  WITHDRAWAL_KEY_MISSING: (w: Workspace) => renameSync(w.key, w.key + '.away'),
  WITHDRAWAL_KEY_UNREADABLE: (w: Workspace) => chmodSync(w.key, 0o644),
  WITHDRAWAL_KEY_CHANGED: (w: Workspace) => writeFileSync(w.key, 'ab'.repeat(32) + '\n'),
} as const;

for (const [code, spoil] of Object.entries(BROKEN)) {
  test(`criterion 7, ${code}: observe, batch, accept and restore fail closed and say what to do`, t => {
    const w = workspace(t);
    const b = backed(w);
    const queue = new ProposalStore(w.proposals, {mainPath: w.db});
    t.after(() => queue.close());
    const made = queue.create(scope, 'observe', proposal('p', 'a new text'));
    spoil(w);
    const fails = (run: ReturnType<typeof cli>) => {
      assert.equal(run.status, 1, run.stdout);
      const error = JSON.parse(run.stderr.split('\n')[0]);
      assert.equal(error.error, 'UNAVAILABLE');
      assert.ok(error.detail.startsWith(code + ': '), error.detail);
      assert.match(error.detail, /nothing was lost/i);
      assert.match(error.detail, /run the command again/i);
      assert.ok(!error.detail.includes(w.dir), 'no path of this machine');
    };
    fails(cli(w, ['observe', w.scope, w.db], observation('n', 'a new text')));
    fails(cli(w, ['batch', w.scope, w.db], {schema_version: 1, observe: [observation('m', 'a new text')]}));
    const store = w.open();
    refused(() => queue.accept(made.proposal_id, made.payload_hash, scope, {main: store, identityExpired: () => false}),
      'UNAVAILABLE', new RegExp('^' + code));
    assert.equal(queue.show(made.proposal_id).state, 'PENDING');
    fails(b.restore(['--keep', b.twin]));
    assert.deepEqual(ok(w, 'export', {}, b.target).records, []);
    // Nothing was lost: what was there is still read, exported and withdrawn.
    assert.equal(ok(w, 'search', {query: TEXT, limit: 5}).hits.length, 1);
    assert.equal(ok(w, 'export', {}).records.length, 3);
    const run = cli(w, ['observe', w.scope, w.db, '--skip-withdrawal-check'], observation('n', 'a new text'));
    assert.equal(run.status, 0, run.stderr);
  });
}

test('a carried key works by appending its line, without losing the one already there', t => {
  const w = workspace(t);
  const b = backed(w);
  const [source] = keys(w);
  writeFileSync(w.key, 'ab'.repeat(32) + '\n');
  assert.equal(b.restore(['--keep', b.twin]).status, 1);
  writeFileSync(w.key, 'ab'.repeat(32) + '\n' + source + '\n');
  const run = b.restore(['--keep', b.twin]);
  assert.equal(run.status, 0, run.stderr);
});

test('with a key lost for good, removing the marks from both ledgers gives writes back and a new key', t => {
  const w = workspace(t);
  backed(w);
  rmSync(w.key);
  const strip = (file: string) => writeFileSync(file, lines(file).map(({namespace, id}) => JSON.stringify({namespace, id}) + '\n').join(''));
  strip(w.db + '.withdrawn');
  rmSync(join(w.state, 'withdrawn'), {recursive: true});
  const id = ok(w, 'observe', observation('n', 'a new text')).record_id;
  ok(w, 'revoke', revocation('r2', id));
  assert.ok(existsSync(w.key));
});
