import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { chmodSync, linkSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync, existsSync, readdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import {
  DEFAULT_TTL_MS, MAX_PENDING_PER_PRINCIPAL, MAX_STORE_BYTES, ProposalStore, proposalTtlFromEnv,
} from '../src/proposal_store.ts';
import { CortexError, Store } from '../src/store.ts';
import { proposalStore } from './support/clock.ts';
import { carryLedger } from './support/restore_gate.ts';

const alice = {principal: 'alice', namespace: 'one'};
const T0 = Date.parse('2026-12-09T10:00:00.000Z');
const DAY = 86_400_000;

function sha(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

function sandbox() {
  const dir = mkdtempSync(join(tmpdir(), 'cortex-proposals-'));
  return {dir, main: join(dir, 'main.db'), proposals: join(dir, 'proposals.db'), done: () => rmSync(dir, {recursive: true, force: true})};
}

function clock(start = T0) {
  const state = {now: start};
  return Object.assign(() => state.now, {state});
}

function open(box: ReturnType<typeof sandbox>, extra: Record<string, unknown> = {}) {
  const now = clock();
  // SC-008 A1 (G6): a store is only created for a database that exists and has a restore mark.
  if (!existsSync(box.main)) new Store(box.main).close();
  const store = proposalStore(box.proposals, {mainPath: box.main, now, ...extra});
  return {store, now};
}

const observe = (key = 'k1', text = 'synthetic observation') => ({
  text, provenance: {source_ref: 'fixture:doc', observed_at: '2026-12-09T09:00:00Z'},
  idempotency_key: key, expected_version: 0,
});
const revoke = (key = 'r1', id = 'rec-1') => ({
  record_id: id, expected_version: 1, reason: 'fixture', provenance: {source_ref: 'fixture:doc', observed_at: '2026-12-09T09:00:00Z'},
  idempotency_key: key,
});

function code(fn: () => unknown): string {
  try { fn(); } catch (error) { assert.ok(error instanceof CortexError, String(error)); return error.code; }
  assert.fail('expected a CortexError');
}

test('create stores a PENDING proposal and returns the SC-008 receipt', () => {
  const box = sandbox();
  try {
    const {store} = open(box);
    const receipt = store.create(alice, 'observe', observe()) as Record<string, unknown>;
    assert.deepEqual(Object.keys(receipt), ['schema_version', 'proposal_id', 'operation', 'state', 'payload_hash', 'proposed_at', 'expires_at', 'receipt']);
    assert.equal(receipt.schema_version, 1);
    assert.equal(receipt.operation, 'observe');
    assert.equal(receipt.state, 'PENDING');
    assert.equal(receipt.proposed_at, '2026-12-09T10:00:00.000Z');
    assert.equal(receipt.expires_at, new Date(T0 + DEFAULT_TTL_MS).toISOString());
    assert.equal(DEFAULT_TTL_MS, 7 * DAY);
    assert.equal(receipt.payload_hash, sha({operation: 'observe', text: 'synthetic observation',
      provenance: {source_ref: 'fixture:doc', observed_at: '2026-12-09T09:00:00.000Z'}, expected_version: 0}));
    const shown = store.show(String(receipt.proposal_id));
    assert.equal(shown.principal, 'alice');
    assert.equal(shown.namespace, 'one');
    assert.equal(shown.state, 'PENDING');
    assert.equal((shown.payload as {text: string}).text, 'synthetic observation');
    store.close();
  } finally { box.done(); }
});

test('revoke payload is hashed over every field except the key, and the key does not change it', () => {
  const box = sandbox();
  try {
    const {store} = open(box);
    const a = store.create(alice, 'revoke', revoke('a')) as {payload_hash: string};
    const b = store.create(alice, 'revoke', revoke('b')) as {payload_hash: string};
    assert.equal(a.payload_hash, b.payload_hash);
    const c = store.create(alice, 'revoke', {...revoke('c'), reason: 'other'}) as {payload_hash: string};
    assert.notEqual(a.payload_hash, c.payload_hash);
    store.close();
  } finally { box.done(); }
});

test('an identical replay returns the original receipt byte for byte, in any state, without resetting expiry', () => {
  const box = sandbox();
  try {
    const {store, now} = open(box);
    const first = store.create(alice, 'observe', observe('k'));
    now.state.now += DAY;
    assert.equal(JSON.stringify(store.create(alice, 'observe', observe('k'))), JSON.stringify(first));
    assert.equal(store.list().length, 1);
    store.reject((first as {proposal_id: string}).proposal_id);
    now.state.now += 30 * DAY;
    assert.equal(JSON.stringify(store.create(alice, 'observe', observe('k'))), JSON.stringify(first));
    assert.equal(store.list().length, 1);
    store.close();
  } finally { box.done(); }
});

test('the same key with any changed field is CONFLICT and changes nothing', () => {
  const box = sandbox();
  try {
    const {store} = open(box);
    store.create(alice, 'observe', observe('k'));
    const before = store.list();
    for (const changed of [observe('k', 'different'),
      {...observe('k'), provenance: {source_ref: 'fixture:other', observed_at: '2026-12-09T09:00:00Z'}},
      {...observe('k'), provenance: {source_ref: 'fixture:doc', observed_at: '2026-12-09T09:00:01Z'}}]) {
      assert.equal(code(() => store.create(alice, 'observe', changed)), 'CONFLICT');
    }
    assert.deepEqual(store.list(), before);
    store.close();
  } finally { box.done(); }
});

test('a conflict is still reported after the text was erased by a rejection', () => {
  const box = sandbox();
  try {
    const {store} = open(box);
    const r = store.create(alice, 'observe', observe('k')) as {proposal_id: string};
    store.reject(r.proposal_id);
    assert.equal(code(() => store.create(alice, 'observe', observe('k', 'different'))), 'CONFLICT');
    store.close();
  } finally { box.done(); }
});

test('the same key under another principal, namespace or tool is independent', () => {
  const box = sandbox();
  try {
    const {store} = open(box);
    const base = store.create(alice, 'observe', observe('k')) as {proposal_id: string};
    const other = [
      store.create({principal: 'bob', namespace: 'one'}, 'observe', observe('k')),
      store.create({principal: 'alice', namespace: 'two'}, 'observe', observe('k')),
      store.create(alice, 'revoke', revoke('k')),
    ] as {proposal_id: string}[];
    assert.equal(new Set([base, ...other].map(r => r.proposal_id)).size, 4);
    assert.equal(store.list().length, 4);
    store.close();
  } finally { box.done(); }
});

test('invalid input is INVALID_INPUT and stores nothing', () => {
  const box = sandbox();
  try {
    const {store} = open(box);
    const cases: [string, unknown][] = [
      ['observe', {...observe(), namespace: 'two'}],
      ['observe', {...observe(), principal: 'bob'}],
      ['observe', {...observe(), state: 'ACCEPTED'}],
      ['observe', {...observe(), approved: true}],
      ['observe', {...observe(), ttl_ms: 1}],
      ['observe', {...observe(), expires_at: '2099-01-01T00:00:00Z'}],
      ['observe', {...observe(), expected_version: 1}],
      ['observe', {...observe(), text: '  '}],
      ['observe', {...observe(), text: 'a\0b'}],
      ['observe', {...observe(), text: 'x'.repeat(65537)}],
      ['observe', {...observe(), provenance: {source_ref: 'a', observed_at: 'yesterday'}}],
      ['observe', {...observe(), provenance: {source_ref: 'a', observed_at: '2026-12-09T09:00:00Z', extra: 1}}],
      ['observe', {...observe(), idempotency_key: 'k'.repeat(257)}],
      ['observe', {...observe(), idempotency_key: ''}],
      ['revoke', {...revoke(), expected_version: 0}],
      ['revoke', {...revoke(), record_id: 'r'.repeat(129)}],
      ['revoke', {...revoke(), reason: ''}],
      ['revoke', {...revoke(), text: 'x'}],
      ['accept', observe()],
      ['observe', null], ['observe', []], ['observe', 'x'],
    ];
    for (const [tool, input] of cases) {
      assert.equal(code(() => store.create(alice, tool as 'observe', input)), 'INVALID_INPUT', JSON.stringify([tool, input]).slice(0, 80));
    }
    assert.equal(store.list().length, 0);
    store.close();
  } finally { box.done(); }
});

test('the pending quota is 256 per principal and namespace; a replay and another identity still work', () => {
  assert.equal(MAX_PENDING_PER_PRINCIPAL, 256);
  const box = sandbox();
  try {
    const {store} = open(box);
    for (let i = 0; i < 256; i++) store.create(alice, 'observe', observe('k' + i, 't' + i));
    assert.equal(code(() => store.create(alice, 'observe', observe('over', 'over'))), 'LIMIT_EXCEEDED');
    assert.equal(store.list().length, 256);
    assert.equal((store.create(alice, 'observe', observe('k0', 't0')) as {state: string}).state, 'PENDING');
    assert.equal(store.list().length, 256);
    store.create({principal: 'bob', namespace: 'one'}, 'observe', observe('over', 'over'));
    store.create({principal: 'alice', namespace: 'two'}, 'observe', observe('over', 'over'));
    store.close();
  } finally { box.done(); }
});

test('a decided proposal frees its quota slot', () => {
  const box = sandbox();
  try {
    const {store} = open(box, {maxPending: 2});
    const a = store.create(alice, 'observe', observe('a', 'a')) as {proposal_id: string};
    store.create(alice, 'observe', observe('b', 'b'));
    assert.equal(code(() => store.create(alice, 'observe', observe('c', 'c'))), 'LIMIT_EXCEEDED');
    store.reject(a.proposal_id);
    store.create(alice, 'observe', observe('c', 'c'));
    store.close();
  } finally { box.done(); }
});

test('the ceilings cannot be raised by configuration', () => {
  const box = sandbox();
  try {
    assert.equal(MAX_STORE_BYTES, 64 * 1024 * 1024);
    for (const extra of [{maxPending: 257}, {maxPending: 0}, {maxBytes: MAX_STORE_BYTES + 1}, {maxBytes: 1.5}, {ttlMs: 0}, {ttlMs: -1}]) {
      assert.equal(code(() => new ProposalStore(box.proposals, {mainPath: box.main, ...extra})), 'INVALID_INPUT', JSON.stringify(extra));
    }
    assert.equal(existsSync(box.proposals), false);
  } finally { box.done(); }
});

test('the store size ceiling stops new proposals with LIMIT_EXCEEDED and the file stays under it', () => {
  const box = sandbox();
  try {
    const cap = 1024 * 1024;
    const {store} = open(box, {maxBytes: cap});
    let refused = false;
    for (let i = 0; i < 60 && !refused; i++) {
      try { store.create({principal: 'p' + i, namespace: 'one'}, 'observe', observe('k', 'x'.repeat(60_000) + i)); }
      catch (error) { assert.equal((error as CortexError).code, 'LIMIT_EXCEEDED'); refused = true; }
    }
    assert.ok(refused, 'the ceiling was never reached');
    assert.ok(statSync(box.proposals).size <= cap);
    const kept = store.list().length;
    assert.ok(kept > 5);
    store.close();
  } finally { box.done(); }
});

test('stored proposals are immutable: a raw connection cannot edit them or move them out of a final state', () => {
  const box = sandbox();
  try {
    const {store} = open(box);
    const a = store.create(alice, 'observe', observe('a', 'a')) as {proposal_id: string};
    const b = store.create(alice, 'observe', observe('b', 'b')) as {proposal_id: string};
    store.reject(b.proposal_id);
    const raw = new DatabaseSync(box.proposals);
    for (const sql of [
      `UPDATE proposals SET payload='{}' WHERE id='${a.proposal_id}'`,
      `UPDATE proposals SET payload=NULL WHERE id='${a.proposal_id}'`,
      `UPDATE proposals SET payload_hash='x' WHERE id='${a.proposal_id}'`,
      `UPDATE proposals SET principal='bob' WHERE id='${a.proposal_id}'`,
      `UPDATE proposals SET namespace='two' WHERE id='${a.proposal_id}'`,
      `UPDATE proposals SET expires_at='2099-01-01T00:00:00.000Z' WHERE id='${a.proposal_id}'`,
      `UPDATE proposals SET receipt='{}' WHERE id='${a.proposal_id}'`,
      `UPDATE proposals SET state='ACCEPTED' WHERE id='${b.proposal_id}'`,
      `UPDATE proposals SET state='PENDING' WHERE id='${b.proposal_id}'`,
      `UPDATE proposals SET state='NOPE' WHERE id='${a.proposal_id}'`,
    ]) assert.throws(() => raw.exec(sql), sql);
    raw.close();
    assert.equal(store.show(a.proposal_id).state, 'PENDING');
    assert.equal((store.show(a.proposal_id).payload as {text: string}).text, 'a');
    store.close();
  } finally { box.done(); }
});

test('the same path as the main database is refused, and nothing is created', () => {
  const box = sandbox();
  try {
    assert.equal(code(() => new ProposalStore(box.main, {mainPath: box.main})), 'INVALID_INPUT');
    assert.equal(code(() => new ProposalStore(join(box.dir, '.', 'main.db'), {mainPath: box.main})), 'INVALID_INPUT');
    assert.equal(code(() => new ProposalStore(join(box.dir, 'x', '..', 'main.db'), {mainPath: box.main})), 'INVALID_INPUT');
    assert.equal(existsSync(box.main), false);
    assert.deepEqual(readdirSync(box.dir), []);
  } finally { box.done(); }
});

test('the same path is refused when the main database exists and has data', () => {
  const box = sandbox();
  try {
    const main = new Store(box.main);
    main.execute({principal: 'a', namespace: 'n'}, 'observe', {source_ref: 's', observed_at: '2026-12-09T09:00:00Z', text: 't', idempotency_key: 'k'});
    main.close();
    const before = readFileSync(box.main);
    assert.equal(code(() => new ProposalStore(box.main, {mainPath: box.main})), 'INVALID_INPUT');
    assert.ok(readFileSync(box.main).equals(before));
  } finally { box.done(); }
});

test('a symbolic link to the main database is refused, to a file, to a missing file and through a directory', () => {
  const box = sandbox();
  try {
    writeFileSync(box.main, '');
    const link = join(box.dir, 'link.db');
    symlinkSync(box.main, link);
    assert.equal(code(() => new ProposalStore(link, {mainPath: box.main})), 'INVALID_INPUT');
    const dirLink = join(box.dir, 'dirlink');
    symlinkSync(box.dir, dirLink);
    assert.equal(code(() => new ProposalStore(join(dirLink, 'main.db'), {mainPath: box.main})), 'INVALID_INPUT');
    // The main file does not exist yet: a dangling link to it must not be followed into creating it.
    rmSync(box.main);
    const dangling = join(box.dir, 'dangling.db');
    symlinkSync(box.main, dangling);
    assert.equal(code(() => new ProposalStore(dangling, {mainPath: box.main})), 'INVALID_INPUT');
    assert.equal(existsSync(box.main), false);
  } finally { box.done(); }
});

test('a hard link to the main database is refused, and a link to another file is refused too', () => {
  const box = sandbox();
  try {
    writeFileSync(box.main, '');
    const hard = join(box.dir, 'hard.db');
    linkSync(box.main, hard);
    assert.equal(code(() => new ProposalStore(hard, {mainPath: box.main})), 'INVALID_INPUT');
    const other = join(box.dir, 'other.db');
    writeFileSync(other, '', {mode: 0o600});
    const link = join(box.dir, 'otherlink.db');
    symlinkSync(other, link);
    assert.equal(code(() => new ProposalStore(link, {mainPath: box.main})), 'INVALID_INPUT');
  } finally { box.done(); }
});

test('the sidecar files of the main database are refused as a proposal path', () => {
  const box = sandbox();
  try {
    for (const suffix of ['-wal', '-shm', '-journal', '.restore-lock']) {
      assert.equal(code(() => new ProposalStore(box.main + suffix, {mainPath: box.main})), 'INVALID_INPUT', suffix);
    }
    assert.deepEqual(readdirSync(box.dir), []);
  } finally { box.done(); }
});

test('the withdrawal ledger of the main database is refused as a proposal path', () => {
  const box = sandbox();
  try {
    assert.equal(code(() => new ProposalStore(box.main + '.withdrawn', {mainPath: box.main})), 'INVALID_INPUT');
    assert.deepEqual(readdirSync(box.dir), []);
  } finally { box.done(); }
});

test('the proposal file is created for the owner only, whatever the umask, and sidecars follow', () => {
  const box = sandbox();
  // Created first: the mode of the main database and its ledger is not what this test is about.
  new Store(box.main).close();
  const previous = process.umask(0o000);
  try {
    const {store} = open(box);
    store.create(alice, 'observe', observe());
    assert.equal(statSync(box.proposals).mode & 0o777, 0o600);
    for (const name of readdirSync(box.dir).filter(file => file.startsWith('proposals'))) {
      assert.equal(statSync(join(box.dir, name)).mode & 0o077, 0, name);
    }
    store.close();
  } finally { process.umask(previous); box.done(); }
});

test('an existing proposal file open to group or others is refused, and one for the owner is reused', () => {
  const box = sandbox();
  try {
    const {store} = open(box);
    store.create(alice, 'observe', observe());
    store.close();
    const reopened = open(box).store;
    assert.equal(reopened.list().length, 1);
    reopened.close();
    for (const mode of [0o640, 0o604, 0o660, 0o644]) {
      chmodSync(box.proposals, mode);
      assert.equal(code(() => open(box)), 'UNAVAILABLE', mode.toString(8));
      assert.equal(statSync(box.proposals).mode & 0o777, mode, 'the refusal does not change the file');
    }
  } finally { box.done(); }
});

test('the proposal store never writes or creates the main database, and needs it to be there (SC-008 A1)', () => {
  const box = sandbox();
  try {
    assert.equal(code(() => new ProposalStore(box.proposals, {mainPath: box.main})), 'UNAVAILABLE');
    assert.deepEqual(readdirSync(box.dir), [], 'neither file was created');
    new Store(box.main).close();
    const before = readFileSync(box.main);
    const {store} = open(box);
    store.create(alice, 'observe', observe());
    store.list();
    store.close();
    assert.ok(readFileSync(box.main).equals(before));
  } finally { box.done(); }
});

test('the TTL is applied lazily with an injected clock: list and show report EXPIRED from expires_at on', () => {
  const box = sandbox();
  try {
    const {store, now} = open(box);
    const r = store.create(alice, 'observe', observe('k', 'secret text')) as {proposal_id: string; expires_at: string};
    now.state.now = Date.parse(r.expires_at) - 1;
    assert.equal(store.show(r.proposal_id).state, 'PENDING');
    assert.equal(store.list()[0].state, 'PENDING');
    now.state.now = Date.parse(r.expires_at);
    assert.equal(store.list()[0].state, 'EXPIRED');
    const shown = store.show(r.proposal_id);
    assert.equal(shown.state, 'EXPIRED');
    assert.equal(shown.payload, null);
    assert.match(String(shown.payload_hash), /^[0-9a-f]{64}$/);
    store.close();
    assert.ok(!readFileSync(box.proposals).includes('secret text'), 'expired text must not stay in the file');
  } finally { box.done(); }
});

test('an expired proposal cannot be rejected as pending, and a replay still returns the receipt', () => {
  const box = sandbox();
  try {
    const {store, now} = open(box);
    const r = store.create(alice, 'observe', observe('k'));
    now.state.now += 8 * DAY;
    assert.equal(code(() => store.reject((r as {proposal_id: string}).proposal_id)), 'NOT_PENDING');
    assert.equal(store.show((r as {proposal_id: string}).proposal_id).state, 'EXPIRED');
    assert.equal(JSON.stringify(store.create(alice, 'observe', observe('k'))), JSON.stringify(r));
    store.close();
  } finally { box.done(); }
});

test('expiry frees quota, and the TTL is the operator configuration, never the client input', () => {
  const box = sandbox();
  try {
    const {store, now} = open(box, {maxPending: 1, ttlMs: 1000});
    const r = store.create(alice, 'observe', observe('a', 'a')) as {expires_at: string};
    assert.equal(r.expires_at, new Date(T0 + 1000).toISOString());
    assert.equal(code(() => store.create(alice, 'observe', observe('b', 'b'))), 'LIMIT_EXCEEDED');
    now.state.now += 1000;
    store.create(alice, 'observe', observe('b', 'b'));
    store.close();
  } finally { box.done(); }
});

test('reject erases the text and keeps the hash and the metadata; a second reject is NOT_PENDING', () => {
  const box = sandbox();
  try {
    const {store, now} = open(box);
    const r = store.create(alice, 'revoke', revoke('k')) as {proposal_id: string; payload_hash: string};
    now.state.now += 1000;
    store.reject(r.proposal_id);
    const shown = store.show(r.proposal_id);
    assert.equal(shown.state, 'REJECTED');
    assert.equal(shown.payload, null);
    assert.equal(shown.payload_hash, r.payload_hash);
    assert.equal(shown.decided_at, new Date(T0 + 1000).toISOString());
    assert.equal(code(() => store.reject(r.proposal_id)), 'NOT_PENDING');
    assert.equal(code(() => store.reject('missing')), 'NOT_FOUND');
    store.close();
    assert.ok(!readFileSync(box.proposals).includes('fixture:doc'), 'rejected provenance must not stay in the file');
  } finally { box.done(); }
});

test('the list carries hashes and metadata but never payload text, and can be filtered', () => {
  const box = sandbox();
  try {
    const {store} = open(box);
    store.create(alice, 'observe', observe('a', 'visible only in show'));
    store.create({principal: 'bob', namespace: 'two'}, 'observe', observe('b', 'b'));
    const all = store.list();
    assert.equal(all.length, 2);
    assert.ok(!JSON.stringify(all).includes('visible only in show'));
    assert.deepEqual(store.list({namespace: 'two'}).map(p => p.principal), ['bob']);
    assert.equal(store.list({state: 'REJECTED'}).length, 0);
    store.close();
  } finally { box.done(); }
});

test('client name and version are kept apart from the payload and bounded', () => {
  const box = sandbox();
  try {
    const {store} = open(box);
    const r = store.create(alice, 'observe', observe(), {clientName: 'inspector', clientVersion: '1.0.8'}) as {proposal_id: string; payload_hash: string};
    const shown = store.show(r.proposal_id);
    assert.deepEqual(shown.client, {name: 'inspector', version: '1.0.8'});
    const plain = store.create(alice, 'observe', observe('k2')) as {payload_hash: string};
    assert.equal(plain.payload_hash, r.payload_hash);
    assert.equal(code(() => store.create(alice, 'observe', observe('k3'), {clientName: 'n'.repeat(257)})), 'INVALID_INPUT');
    store.close();
  } finally { box.done(); }
});

test('invalidating a namespace ends its pending proposals as FAILED/NAMESPACE_RESTORED and touches nothing else', () => {
  const box = sandbox();
  try {
    const {store} = open(box);
    const a = store.create(alice, 'observe', observe('a', 'a')) as {proposal_id: string};
    const done = store.create(alice, 'observe', observe('d', 'd')) as {proposal_id: string};
    store.reject(done.proposal_id);
    const other = store.create({principal: 'alice', namespace: 'two'}, 'observe', observe('o', 'o')) as {proposal_id: string};
    assert.equal(store.invalidateNamespace('one'), 1);
    const failed = store.show(a.proposal_id);
    assert.equal(failed.state, 'FAILED');
    assert.equal(failed.failure_code, 'NAMESPACE_RESTORED');
    assert.equal(store.show(done.proposal_id).state, 'REJECTED');
    assert.equal(store.show(other.proposal_id).state, 'PENDING');
    assert.equal(store.invalidateNamespace('one'), 0);
    // A replay still returns the creation receipt; the new proposal under a new key is allowed.
    assert.equal((store.create(alice, 'observe', observe('a', 'a')) as {state: string}).state, 'PENDING');
    store.close();
  } finally { box.done(); }
});

test('restore through the CLI invalidates the pending proposals of that namespace only', () => {
  const box = sandbox();
  try {
    const scope = join(box.dir, 'scope.json');
    writeFileSync(scope, JSON.stringify(alice));
    const source = join(box.dir, 'source.db');
    const env = {...process.env, CORTEX_PROPOSALS_DB: box.proposals};
    const run = (op: string, db: string, input: unknown, extra: Record<string, string> = {}) => spawnSync(process.execPath,
      ['--disable-warning=ExperimentalWarning', '--experimental-strip-types', join(import.meta.dirname, '..', 'src', 'cli.ts'), op, scope, db],
      {input: JSON.stringify(input), env: {...env, ...extra}, encoding: 'utf8'});
    const seed = run('observe', source, {source_ref: 's', observed_at: '2026-12-09T09:00:00Z', text: 'seed', idempotency_key: 'k'}, {CORTEX_PROPOSALS_DB: ''});
    assert.equal(seed.status, 0, seed.stderr);
    const bundle = JSON.parse(run('export', source, {}, {CORTEX_PROPOSALS_DB: ''}).stdout);
    // The store runs on a fixed clock (T0) and the CLI child on the real one: a long TTL keeps the proposals from lapsing in between.
    const {store} = open(box, {ttlMs: 366 * 86_400_000});
    const mine = store.create(alice, 'observe', observe('a', 'a')) as {proposal_id: string};
    const elsewhere = store.create({principal: 'alice', namespace: 'two'}, 'observe', observe('b', 'b')) as {proposal_id: string};
    store.close();
    carryLedger(box.main, source);
    const restored = run('restore', box.main, bundle);
    assert.equal(restored.status, 0, restored.stderr);
    const after = open(box).store;
    assert.equal(after.show(mine.proposal_id).state, 'FAILED');
    assert.equal(after.show(mine.proposal_id).failure_code, 'NAMESPACE_RESTORED');
    // SC-008 A1 (G6): restoring the bound database ends the queue of every namespace, wider than SC-008.
    assert.equal(after.show(elsewhere.proposal_id).state, 'FAILED');
    after.close();
  } finally { box.done(); }
});

test('a restore pointed at the main database as the proposal store fails before it touches anything', () => {
  const box = sandbox();
  try {
    const scope = join(box.dir, 'scope.json');
    writeFileSync(scope, JSON.stringify(alice));
    const bundle = {schema_version: 1, namespace: 'one', records: [], record_hashes: [], sha256: ''};
    const result = spawnSync(process.execPath,
      ['--disable-warning=ExperimentalWarning', '--experimental-strip-types', join(import.meta.dirname, '..', 'src', 'cli.ts'), 'restore', scope, box.main],
      {input: JSON.stringify(bundle), env: {...process.env, CORTEX_PROPOSALS_DB: box.main}, encoding: 'utf8'});
    assert.equal(result.status, 1);
    assert.match(result.stderr, /INVALID_INPUT/);
    assert.equal(existsSync(box.main), false);
  } finally { box.done(); }
});

test('proposalTtlFromEnv: default 7 days, the operator value in milliseconds, and a bad value is INVALID_INPUT', () => {
  assert.equal(proposalTtlFromEnv({}), 7 * DAY);
  assert.equal(proposalTtlFromEnv({CORTEX_PROPOSAL_TTL_MS: '3600000'}), 3_600_000);
  for (const bad of ['', '0', '-1', '1.5', 'abc', '59999', String(366 * DAY + 1), '1e3', ' 5000000']) {
    assert.equal(code(() => proposalTtlFromEnv({CORTEX_PROPOSAL_TTL_MS: bad})), 'INVALID_INPUT', bad);
  }
});

test('creating through an unavailable path fails closed as UNAVAILABLE', () => {
  const box = sandbox();
  try {
    assert.equal(code(() => new ProposalStore(join(box.dir, 'missing-dir', 'p.db'), {mainPath: box.main})), 'UNAVAILABLE');
    mkdirSync(join(box.dir, 'isdir'));
    assert.equal(code(() => new ProposalStore(join(box.dir, 'isdir'), {mainPath: box.main})), 'UNAVAILABLE');
  } finally { box.done(); }
});

// Review of PR #77 (Codex), three findings.
test('the path swapped for a link to the main database between the check and the open is refused', () => {
  const box = sandbox();
  try {
    const seed = new Store(box.main);
    seed.close();
    const before = readFileSync(box.main);
    for (const prior of [false, true]) {
      if (prior) writeFileSync(box.proposals, '', {mode: 0o600});
      const swap = () => { rmSync(box.proposals, {force: true}); symlinkSync(box.main, box.proposals); };
      assert.equal(code(() => new ProposalStore(box.proposals, {mainPath: box.main, beforeOpen: swap})), 'INVALID_INPUT', String(prior));
      assert.deepEqual(readFileSync(box.main), before);
      rmSync(box.proposals, {force: true});
    }
    // A hard link to the main database put in place in that window is refused as well.
    const hard = () => { rmSync(box.proposals, {force: true}); linkSync(box.main, box.proposals); };
    assert.equal(code(() => new ProposalStore(box.proposals, {mainPath: box.main, beforeOpen: hard})), 'INVALID_INPUT');
    assert.deepEqual(readFileSync(box.main), before);
  } finally { box.done(); }
});

test('a restore with an invalid bundle leaves the pending proposals untouched', () => {
  const box = sandbox();
  try {
    const scope = join(box.dir, 'scope.json');
    writeFileSync(scope, JSON.stringify(alice));
    const {store} = open(box);
    const mine = store.create(alice, 'observe', observe('a', 'a')) as {proposal_id: string};
    store.close();
    const bad = {schema_version: 1, namespace: 'one', records: [], record_hashes: [], sha256: 'not-the-hash'};
    const result = spawnSync(process.execPath,
      ['--disable-warning=ExperimentalWarning', '--experimental-strip-types', join(import.meta.dirname, '..', 'src', 'cli.ts'), 'restore', scope, box.main],
      {input: JSON.stringify(bad), env: {...process.env, CORTEX_PROPOSALS_DB: box.proposals}, encoding: 'utf8'});
    assert.equal(result.status, 1);
    assert.match(result.stderr, /INVALID_BUNDLE/);
    const after = open(box).store;
    assert.equal(after.show(mine.proposal_id).state, 'PENDING');
    assert.equal(after.show(mine.proposal_id).failure_code, null);
    after.close();
  } finally { box.done(); }
});

test('CORTEX_PROPOSAL_TTL_MS sets the deadline of a new store: default, valid value, invalid value', () => {
  const box = sandbox();
  try {
    const lifetime = (env: Record<string, string | undefined>, extra: Record<string, unknown> = {}) => {
      rmSync(box.proposals, {force: true});
      const {store} = open(box, {env, ...extra});
      const receipt = store.create(alice, 'observe', observe('t', 't'));
      store.close();
      return Date.parse(receipt.expires_at) - Date.parse(receipt.proposed_at);
    };
    assert.equal(lifetime({}), 7 * DAY);
    assert.equal(lifetime({CORTEX_PROPOSAL_TTL_MS: '3600000'}), 3_600_000);
    // An explicit option of the caller wins over the environment.
    assert.equal(lifetime({CORTEX_PROPOSAL_TTL_MS: '3600000'}, {ttlMs: 120_000}), 120_000);
    rmSync(box.proposals, {force: true});
    assert.equal(code(() => open(box, {env: {CORTEX_PROPOSAL_TTL_MS: 'soon'}})), 'INVALID_INPUT');
    assert.equal(existsSync(box.proposals), false);
  } finally { box.done(); }
});
