// No public way runs code of the caller while Cortex holds a lock, lifts a refusal or answers for the person. What a
// test needs to see or change, it changes in its own process (tests/support). Each test gives the old option as a
// program that is not typed could, and asks that it has no effect. Invented data only.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test, type TestContext } from 'node:test';
import { exportSet } from '../src/bundle_set.ts';
import { EpisodeStore } from '../src/episode_store.ts';
import { importCommand } from '../src/import.ts';
import { startPairedPhone } from '../src/phone.ts';
import { PhoneState } from '../src/phone_state.ts';
import { clearIfStale } from '../src/restore_lock.ts';
import { Store } from '../src/store.ts';
import { usesCommand } from '../src/uses_cli.ts';
import { phoneDir } from './support/phone_tls.ts';
import { saved, scope, workspace, type Workspace } from './support/sc014.ts';

// What a program that is not typed could pass.
const options = (value: object) => value as never;

function opened(t: TestContext, path: string, given: object) {
  const store = new Store(path, false, undefined, undefined, options(given));
  t.after(() => store.close());
  return store;
}
function scene(t: TestContext) {
  const w = workspace(t);
  saved(w.open(), 'a', 'una nota inventada');
  return w;
}
const counted = () => {
  const calls: unknown[] = [];
  return {calls, hook: (step?: unknown) => { calls.push(step ?? 'called'); }};
};

test('no option of a store runs code while a copy is being made', t => {
  const w = scene(t);
  const {calls, hook} = counted();
  w.open(w.db, options({onSetStep: hook})).execute(scope, 'export-set', {directory: join(w.dir, 'set')});
  assert.deepEqual(calls, []);
});

test('no option of a store, or of a copy, runs code while a copy is being put back', t => {
  const w = scene(t);
  const set = join(w.dir, 'set');
  w.open().execute(scope, 'export-set', {directory: set});
  const {calls, hook} = counted();
  // The target has the ledger of the source and no database yet, so it is opened as a restore is.
  const target = join(w.dir, 'other.sqlite');
  writeFileSync(target + '.withdrawn', readFileSync(w.db + '.withdrawn'), {mode: 0o600});
  const before = process.env.CORTEX_WITHDRAWAL_WATERMARK;
  process.env.CORTEX_WITHDRAWAL_WATERMARK = (JSON.parse(readFileSync(join(set, 'manifest.json'), 'utf8')) as {watermark: string}).watermark;
  t.after(() => { if (before === undefined) delete process.env.CORTEX_WITHDRAWAL_WATERMARK; else process.env.CORTEX_WITHDRAWAL_WATERMARK = before; });
  w.open(target, options({onSetStep: hook, pauseWhileLocked: hook, exclusive: true})).execute(scope, 'restore-set', {directory: set});
  assert.deepEqual(calls, []);
});

test('the copy takes no code to run from who calls it', t => {
  const w = scene(t);
  const {calls, hook} = counted();
  const store = opened(t, w.db, {});
  const own = store as unknown as {db: DatabaseSync; ledger: never; hidden: (namespace: string) => never};
  exportSet(options({db: own.db, ledger: own.ledger, path: w.db, namespace: scope.namespace, hidden: own.hidden(scope.namespace),
    transaction: <T>(apply: () => T) => { own.db.exec('BEGIN IMMEDIATE'); try { return apply(); } finally { own.db.exec('COMMIT'); } },
    onStep: hook}), {directory: join(w.dir, 'set')});
  assert.deepEqual(calls, []);
});

test('no option of a store runs code while it reads its ledger or looks at its file', t => {
  const w = scene(t);
  const {calls, hook} = counted();
  const store = opened(t, w.db, {onLedgerParse: hook, beforeFileCheck: hook, exclusive: true});
  saved(store, 'b', 'otra nota inventada');
  assert.deepEqual(calls, []);
});

test('the store of episodes runs no code of the caller inside its transaction', t => {
  const w = scene(t);
  const main = new Store(w.db, true);
  t.after(() => main.close());
  const {calls, hook} = counted();
  const episodes = new EpisodeStore(join(w.dir, 'episodes.sqlite'),
    options({mainPath: w.db, main, create: true, beforeCommit: hook}));
  t.after(() => episodes.close());
  episodes.record(scope, {idempotency_key: 'e', intent: 'un intento inventado'});
  assert.deepEqual(calls, []);
});

test('the cleaning of a lock left behind takes no code to run', t => {
  const w = workspace(t);
  const lock = join(w.dir, 'lock');
  writeFileSync(lock, '999999999\n');
  const {calls, hook} = counted();
  (clearIfStale as (...args: unknown[]) => boolean)(lock, hook, hook);
  assert.deepEqual([calls, existsSync(lock)], [[], false]);
});

test('a paired phone takes no option that accepts loopback or replaces the interfaces of the computer', async t => {
  const refusal = async (settings: object, given: object, detail: RegExp) => {
    const {dir} = phoneDir(t, settings);
    const state = new PhoneState(dir);
    state.createCode();
    state.close();
    await assert.rejects((startPairedPhone as (dir: string, given: object) => ReturnType<typeof startPairedPhone>)(dir, given)
      .then(server => server.close()), {code: 'INVALID_INPUT', detail});
  };
  await refusal({}, {loopbackForTests: true}, /loopback/);
  const invented = {vpn0: [{address: '10.9.8.7', internal: false}]};
  await refusal({address: '10.9.8.7', interface: 'vpn0'}, {interfaces: () => invented}, /does not have/);
});

// Who answers is who is at the terminal: what the caller passes does not answer for them.
function noTerminal(t: TestContext) {
  const was = process.stdin.isTTY;
  process.stdin.isTTY = false;
  t.after(() => { process.stdin.isTTY = was; process.exitCode = 0; });
}
const answering = (answer: string) => {
  const asked: string[] = [];
  return {asked, io: {out: () => {}, err: () => {}, ask: async (question: string) => { asked.push(question); return answer; }}};
};
const command = (run: unknown) => run as (args: string[], io: object) => Promise<void>;

function folderOf(w: Workspace) {
  const folder = join(w.dir, 'notes');
  mkdirSync(folder);
  writeFileSync(join(folder, 'a.md'), 'La llave está en el tiesto azul.\n');
  return folder;
}

test('the import takes no answer for the person from who calls it', async t => {
  const w = workspace(t);
  const database = join(w.dir, 'imported.sqlite');
  noTerminal(t);
  const {asked, io} = answering('sí');
  await command(importCommand)([folderOf(w), w.scope, database], io);
  assert.deepEqual([asked, existsSync(database)], [[], false]);
});

test('setting the counts to zero takes no answer for the person from who calls it', async t => {
  const w = scene(t);
  noTerminal(t);
  const {asked, io} = answering('borrar');
  await command(usesCommand)(['forget', w.scope, w.db], io);
  assert.deepEqual(asked, []);
  assert.equal(process.exitCode, 1);
});

// The class, watched as text: a parameter or an option that is a function named as a moment of the work, or said to be
// for the tests. The two left run with no lock of Cortex held, and lift nothing.
const LEFT: Record<string, string[]> = {
  'store.ts': ['afterWithdrawalRecorded'],
  'proposal_store.ts': ['beforeOpen'],
};

test('no source declares another hook for the tests', () => {
  const root = new URL('../src/', import.meta.url);
  const found: Record<string, string[]> = {};
  for (const name of readdirSync(root).filter(name => name.endsWith('.ts'))) {
    const source = readFileSync(new URL(name, root), 'utf8');
    const hooks = [...source.matchAll(/\b((?:on|before|after|pause)[A-Z]\w*)\??:\s*(?:\(|[A-Z]\w*\['on)|\b(\w*(?:ForTests|forTests))\b|\b(hooks|io)\??:\s*(?:PairedOptions|Io)\b/g)]
      .map(match => match[1] ?? match[2] ?? match[3]);
    if (hooks.length > 0) found[name] = [...new Set(hooks)].sort();
  }
  assert.deepEqual(found, LEFT);
});

test('what runs after a withdrawal is recorded runs with the database free', t => {
  const w = scene(t);
  const other = new DatabaseSync(w.db);
  t.after(() => other.close());
  const free: boolean[] = [];
  const store = opened(t, w.db, {afterWithdrawalRecorded: () => {
    other.exec('BEGIN IMMEDIATE');
    other.exec('ROLLBACK');
    free.push(true);
  }});
  const [gone, reason] = [saved(store, 'b', 'texto inventado que se retira'), saved(store, 'c', 'un motivo inventado')];
  store.execute(scope, 'withdraw', {record_ids: [gone], reason_record_id: reason, idempotency_key: 'w'});
  assert.deepEqual(free, [true]);
});
