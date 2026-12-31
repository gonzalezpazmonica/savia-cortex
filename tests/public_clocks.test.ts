// No public way gives Cortex a clock, a longer limit or a skipped check. Each test moves the clock of the process past
// a limit, or goes past a cap, and then asks every public way to say otherwise. Invented data only.
import { HANG_MS } from './support/hang.ts';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test, type TestContext } from 'node:test';
import { runAgenda } from '../src/agenda.ts';
import { deliver, prepareNotice } from '../src/egress.ts';
import { proposalHandler } from '../src/mcp_propose.ts';
import { startPairedPhone } from '../src/phone.ts';
import { PhoneState } from '../src/phone_state.ts';
import { ProposalStore } from '../src/proposal_store.ts';
import { Store } from '../src/store.ts';
import { phoneDir } from './support/phone_tls.ts';
import { observeInput, proposalsFixture, root, NODE_FLAGS, scope as proposer } from './support/proposals.ts';
import { saved, scope, workspace, type Workspace } from './support/sc014.ts';
import { loopbackAsPrivate } from './support/loopback.ts';

// The pages of these tests listen on this computer only.
loopbackAsPrivate();
const DAY = 86_400_000;
const realNow = Date.now.bind(Date);
// What a program that is not typed could pass.
const options = (value: object) => value as never;
const later = (t: TestContext, ahead: number) => t.mock.method(Date, 'now', () => realNow() + ahead);

// A store opened as any program opens it, without the still clock of the fixtures.
function opened(t: TestContext, w: Workspace, given: object) {
  const store = new Store(w.db, false, undefined, undefined, options(given));
  t.after(() => store.close());
  return store;
}

// The clocks a copy can be measured with jump at every look.
function slow(t: TestContext) {
  let looks = 0;
  t.mock.method(performance, 'now', () => ++looks * 10_000_000);
  t.mock.method(process.hrtime, 'bigint', () => BigInt(++looks) * 10_000_000_000_000n);
}

for (const [name, given] of Object.entries({
  'a still clock': {setClock: () => 0}, 'a limit without end': {setLockMs: Number.POSITIVE_INFINITY},
  'both': {setClock: () => 0, setLockMs: Number.POSITIVE_INFINITY}})) {
  test(`the options of a store do not lengthen how long a copy keeps others from saving: ${name}`, t => {
    const w = workspace(t);
    saved(w.open(), 'a', 'una nota inventada');
    const store = opened(t, w, given);
    slow(t);
    assert.throws(() => store.execute(scope, 'export-set', {directory: join(w.dir, 'set')}),
      {code: 'UNAVAILABLE', detail: /^SET_TOO_SLOW: /});
    assert.equal(existsSync(join(w.dir, 'set')), false);
  });
}

test('the input of a copy takes no clock and no limit', t => {
  const w = workspace(t);
  const store = opened(t, w, {});
  saved(store, 'a', 'una nota inventada');
  for (const extra of [{clock: 0}, {setClock: 0}, {lockMs: 1e12}, {setLockMs: 1e12}]) {
    assert.throws(() => store.execute(scope, 'export-set', {directory: join(w.dir, 'set'), ...extra}), {code: 'INVALID_INPUT'});
  }
});

test('neither the command line nor the environment gives a copy a clock or a limit', t => {
  const w = workspace(t);
  saved(w.open(), 'a', 'una nota inventada');
  const run = (args: string[], env: Record<string, string> = {}) => spawnSync(process.execPath,
    [...NODE_FLAGS, '--import', './tests/support/late_clock.ts', 'src/cli.ts', 'export-set', w.scope, w.db, ...args],
    {cwd: root, encoding: 'utf8', input: JSON.stringify({directory: join(w.dir, 'set')}), env: {...process.env, ...env}, timeout: HANG_MS});
  const env = Object.fromEntries(['CLOCK', 'NOW', 'SET_CLOCK', 'LOCK_MS', 'SET_LOCK_MS'].map(name => [`CORTEX_${name}`, '999999999999']));
  const told = run([], env);
  assert.match(told.stderr, /SET_TOO_SLOW/);
  assert.equal(told.status, 1, told.stderr);
  for (const flag of ['--clock=0', '--now=0', '--set-lock-ms=999999999999']) assert.equal(run([flag]).status, 2, flag);
  assert.equal(existsSync(join(w.dir, 'set')), false);
});

test('the MCP server takes no clock: not as an argument of the command, nor of a call', t => {
  const w = workspace(t);
  saved(w.open(), 'a', 'una nota inventada');
  for (const flag of ['--clock=0', '--now=0', '--set-lock-ms=999999999999']) {
    const run = spawnSync(process.execPath, [...NODE_FLAGS, 'src/mcp.ts', w.scope, w.db, flag],
      {cwd: root, encoding: 'utf8', input: '', timeout: HANG_MS});
    assert.notEqual(run.status, 0, flag);
  }
  const never = new Proxy({}, {get: () => () => assert.fail('the call reached a store')}) as never;
  const handle = proposalHandler({identity: {scope: proposer}, clientInfo: () => undefined, diagnostic: () => {},
    records: never, proposals: never});
  for (const extra of [{now: 0}, {clock: 0}]) {
    assert.throws(() => handle({name: 'cortex_propose_observe', arguments: {...observeInput(), ...extra}}),
      (error: any) => error.data?.code === 'INVALID_INPUT');
  }
});

test('an identity that has expired is not served under a clock given to the handler of proposals', () => {
  const never = new Proxy({}, {get: () => () => assert.fail('the call reached a store')}) as never;
  const handle = proposalHandler(options({identity: {scope: proposer, expiresAt: realNow() - DAY}, now: () => 0,
    clientInfo: () => undefined, diagnostic: () => {}, records: never, proposals: never}));
  assert.deepEqual((handle({name: 'cortex_propose_observe', arguments: observeInput()}) as any).structuredContent,
    {error: 'IDENTITY_EXPIRED'});
});

test('a store takes no clock: an intention that has expired is refused', t => {
  const w = workspace(t);
  const store = opened(t, w, {clock: () => 0});
  const note = saved(store, 'a', 'una nota inventada');
  const past = new Date(realNow() - DAY).toISOString();
  assert.throws(() => runAgenda(store, scope, 'add', {type: 'intention', source_ref: 'fixture:agenda',
    observed_at: '2026-01-01T00:00:00Z', text: 'revisar el horno de cerámica', conditions: [{on: 'note_changed', record_id: note}],
    expires_at: past, idempotency_key: 'i'}), {code: 'INVALID_INPUT'});
});

test('a proposal store takes no clock: an expired proposal stays expired', t => {
  const f = proposalsFixture(t);
  const {proposal_id} = f.propose('observe', observeInput());
  const then = realNow();
  later(t, 30 * DAY);
  const store = new ProposalStore(f.proposals, options({mainPath: f.database, now: () => then}));
  t.after(() => store.close());
  assert.equal(store.status(proposal_id, proposer).state, 'EXPIRED');
});

test('a store takes no bound of traversal above its own', t => {
  const w = workspace(t);
  const store = opened(t, w, {traversalBound: Number.MAX_SAFE_INTEGER});
  const id = saved(store, 'a', 'una nota inventada');
  const db = new DatabaseSync(w.db);
  // One derived note after another, one more than a withdrawal walks.
  const add = db.prepare("INSERT INTO claim_refs VALUES ('ns', 'c', ?, 'source', NULL, ?)");
  db.exec('BEGIN');
  for (let i = 0, from = id; i <= 1024; i++) add.run(`n${i}`, from), from = `n${i}`;
  db.exec('COMMIT');
  db.close();
  assert.equal(store.dependents('ns', id), undefined);
});

test('a store takes no check of the runtime that replaces its own', async t => {
  const w = workspace(t);
  const exec = DatabaseSync.prototype.exec;
  t.mock.method(DatabaseSync.prototype, 'exec', function (this: DatabaseSync, sql: string) {
    if (sql.includes('cortex_runtime_probe')) throw new Error('no FTS5 here');
    return exec.call(this, sql);
  });
  // Loaded anew, so that whenever a store asks the runtime, it is asked here.
  const anew = '../src/store.ts?no-fts5';
  const {Store: Fresh} = await import(anew) as {Store: typeof Store};
  assert.throws(() => new Fresh(w.db, false, () => undefined), {code: 'UNAVAILABLE', detail: /cannot run FTS5/});
});

test('what leaves for a model is dated, and capped, by the clock of the computer', async t => {
  const w = workspace(t);
  const configPath = join(w.dir, 'model.json');
  writeFileSync(configPath, JSON.stringify({provider: 'orden', model: 'modelo-inventado', command: '/opt/inventado/modelo',
    args: ['{model}'], allowed_projects: ['Taller'], max_calls_per_pass: 10, max_calls_per_month: 100,
    max_tokens_per_pass: 100_000, max_tokens_per_month: 1_000_000}), {mode: 0o600});
  saved(w.open(), 'a', 'una nota inventada', {project: 'Taller'});
  const where = {configPath, scopePath: w.scope, database: w.db};
  const from = realNow();
  await deliver(options({...where, without: [], yes: prepareNotice({...where, without: []}).fingerprint,
    now: () => new Date(0)}), async () => ({outcome: 'sent'}));
  const receipts = readFileSync(configPath + '.receipts.jsonl', 'utf8').trim().split('\n').map(line => JSON.parse(line));
  assert.equal(receipts.length, 2);
  for (const receipt of receipts) assert.ok(Date.parse(receipt.at) >= from, receipt.at);
});

test('a paired phone takes no clock: a pairing code that has expired is refused', async t => {
  const {dir} = phoneDir(t);
  const then = realNow();
  const state = new PhoneState(dir, options({now: () => then}));
  t.after(() => state.close());
  state.createCode();
  later(t, 6 * 60_000);
  assert.equal(state.usable(), false);
  await assert.rejects(startPairedPhone(dir, options({now: () => then}))
    .then(server => server.close()), {code: 'INVALID_INPUT', detail: /pair/});
});
