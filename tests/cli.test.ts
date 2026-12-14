import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { ProposalStore } from '../src/proposal_store.ts';
import { tempDir } from './fixtures/aud3_world.ts';

// CLI regressions of the external audit of 2026-12-14.
const alice = {principal: 'alice', namespace: 'one'};
const CLI = join(import.meta.dirname, '..', 'src', 'cli.ts');

function sandbox() {
  const dir = tempDir();
  const scope = join(dir, 'scope.json');
  writeFileSync(scope, JSON.stringify(alice));
  return {dir, scope, main: join(dir, 'main.db'), proposals: join(dir, 'proposals.db')};
}
function cli(op: string, scope: string, db: string, input: unknown, env: Record<string, string> = {}) {
  return spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', '--experimental-strip-types', CLI, op, scope, db],
    {input: JSON.stringify(input), env: {...process.env, CORTEX_PROPOSALS_DB: '', ...env}, encoding: 'utf8'});
}
const BODY = {schema_version: 1, namespace: 'one', records: [], record_hashes: []};
const EMPTY_BUNDLE = {...BODY, sha256: createHash('sha256').update(JSON.stringify(BODY)).digest('hex')};
function tablesOf(path: string): string[] {
  const db = new DatabaseSync(path, {readOnly: true});
  try { return db.prepare("SELECT name FROM sqlite_schema WHERE type='table'").all().map(r => String(r.name)); } finally { db.close(); }
}

test('P1-4: an SQLite URI as the main database and the plain path as the proposal store is refused, nothing is created', () => {
  const box = sandbox();
  const result = cli('restore', box.scope, 'file:' + box.main, EMPTY_BUNDLE, {CORTEX_PROPOSALS_DB: box.main});
  assert.equal(result.status, 1, result.stdout);
  assert.match(result.stderr, /INVALID_INPUT/);
  assert.equal(existsSync(box.main), false, 'a database was created');
});

test('P1-4: an SQLite URI as the proposal store is refused, nothing is created', () => {
  const box = sandbox();
  const result = cli('restore', box.scope, box.main, EMPTY_BUNDLE, {CORTEX_PROPOSALS_DB: 'file:' + box.proposals});
  assert.equal(result.status, 1, result.stdout);
  assert.match(result.stderr, /INVALID_INPUT/);
  assert.equal(existsSync(box.main), false);
  assert.equal(existsSync(box.proposals), false);
});

test('P1-4: the main and proposal databases never end up sharing tables through a URI', () => {
  const box = sandbox();
  cli('restore', box.scope, 'file:' + box.main, EMPTY_BUNDLE, {CORTEX_PROPOSALS_DB: box.main});
  if (existsSync(box.main)) {
    const names = tablesOf(box.main);
    assert.equal(names.includes('records') && names.includes('proposals'), false, names.join());
  }
});

test('P1-4: the proposal store itself refuses a URI path', () => {
  const box = sandbox();
  assert.throws(() => new ProposalStore('file:' + box.proposals, {mainPath: box.main}), {code: 'INVALID_INPUT'});
  assert.throws(() => new ProposalStore(box.proposals, {mainPath: 'file:' + box.main}), {code: 'INVALID_INPUT'});
  assert.equal(existsSync(box.proposals), false);
});

test('P1-4: control: plain paths still restore and end the proposals', () => {
  const box = sandbox();
  const result = cli('restore', box.scope, box.main, EMPTY_BUNDLE, {CORTEX_PROPOSALS_DB: box.proposals});
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, '{"restored":0}\n');
});

// ---- P2-5: a restore never prints success before the proposals were really ended ------------

function bundleOf(box: ReturnType<typeof sandbox>): unknown {
  const source = join(box.dir, 'source.db');
  const seed = cli('observe', box.scope, source, {source_ref: 's', observed_at: '2026-12-09T09:00:00Z', text: 'seed', idempotency_key: 'k'});
  assert.equal(seed.status, 0, seed.stderr);
  return JSON.parse(cli('export', box.scope, source, {}).stdout);
}
const proposal = {
  text: 'synthetic observation', provenance: {source_ref: 'fixture:doc', observed_at: '2026-12-09T09:00:00Z'},
  idempotency_key: 'p1', expected_version: 0,
};

test('P2-5: when the proposal store is busy the restore stands, no success line is printed and the error says what is left', () => {
  const box = sandbox();
  const bundle = bundleOf(box);
  const store = new ProposalStore(box.proposals, {mainPath: box.main});
  const made = store.create(alice, 'observe', proposal) as {proposal_id: string};
  store.close();
  const holder = new DatabaseSync(box.proposals);
  holder.exec('BEGIN IMMEDIATE');
  let result;
  try {
    result = cli('restore', box.scope, box.main, bundle, {CORTEX_PROPOSALS_DB: box.proposals});
  } finally {
    holder.exec('ROLLBACK');
    holder.close();
  }
  assert.equal(result.status, 1);
  assert.equal(result.stdout, '', 'a success line was printed although the proposals were not ended');
  const error = JSON.parse(result.stderr.trim().split('\n')[0]);
  assert.equal(error.error, 'UNAVAILABLE');
  assert.match(String(error.detail), /restore was applied/);
  assert.match(String(error.detail), /proposals/);
  // The restore stands and the proposal is still pending: the operator was told, not misled.
  const main = new DatabaseSync(box.main, {readOnly: true});
  assert.equal(Number(main.prepare('SELECT COUNT(*) AS n FROM records').get()!.n), 1);
  main.close();
  const after = new ProposalStore(box.proposals, {mainPath: box.main});
  assert.equal(after.show(made.proposal_id).state, 'PENDING');
  after.close();
});

test('P2-5: control: with the proposal store free the restore prints its result once the proposals ended', () => {
  const box = sandbox();
  const bundle = bundleOf(box);
  const store = new ProposalStore(box.proposals, {mainPath: box.main});
  const made = store.create(alice, 'observe', proposal) as {proposal_id: string};
  store.close();
  const result = cli('restore', box.scope, box.main, bundle, {CORTEX_PROPOSALS_DB: box.proposals});
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, '{"restored":1}\n');
  const after = new ProposalStore(box.proposals, {mainPath: box.main});
  assert.equal(after.show(made.proposal_id).state, 'FAILED');
  after.close();
});
