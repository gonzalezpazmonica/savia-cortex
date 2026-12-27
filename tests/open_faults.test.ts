// SC-006 annex A3: what an open says when the database is gone, busy, damaged or newer than this program.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, truncateSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test, type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import { CortexError } from '../src/errors.ts';
import { Store, type StoreOptions } from '../src/store.ts';
import './support/restore_gate.ts';

const NODE = ['--disable-warning=ExperimentalWarning', '--experimental-strip-types'];
const program = (name: string) => fileURLToPath(new URL(`../src/${name}.ts`, import.meta.url));
const scope = {principal: 'synthetic', namespace: 'one'};
const TEXT = 'SYNTHETIC-NOTE';
const observation = {source_ref: 'synthetic:a', observed_at: '2026-12-27T00:00:00Z', text: TEXT, idempotency_key: 'a'};
const MODES = [['writer', false], ['reader', true]] as const;

// A database with one live note and one withdrawn, in a directory and with a state directory of its own.
function workspace(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'cortex-open-faults-'));
  const saved = process.env.CORTEX_STATE_DIR;
  process.env.CORTEX_STATE_DIR = join(dir, 'state');
  t.after(() => {
    if (saved === undefined) delete process.env.CORTEX_STATE_DIR; else process.env.CORTEX_STATE_DIR = saved;
    rmSync(dir, {recursive: true, force: true});
  });
  const home = join(dir, 'base');
  mkdirSync(home);
  const path = join(home, 'store.db');
  const scopePath = join(dir, 'scope.json');
  writeFileSync(scopePath, JSON.stringify(scope));
  const store = new Store(path);
  store.execute(scope, 'observe', observation);
  const gone = store.execute(scope, 'observe', {...observation, text: TEXT + '-GONE', idempotency_key: 'b'}) as {record_id: string};
  store.execute(scope, 'revoke', {record_id: gone.record_id, expected_version: 1, reason: 'synthetic', idempotency_key: 'r'});
  const bundle = store.execute(scope, 'export', {}) as Record<string, unknown>;
  store.close();
  return {dir, home, path, scopePath, bundle};
}

// Every file under a directory, with its bytes.
function held(dir: string): Record<string, string> {
  return Object.fromEntries((readdirSync(dir, {recursive: true, withFileTypes: true}))
    .filter(entry => entry.isFile()).map(entry => join(entry.parentPath, entry.name)).sort()
    .map(file => [file, readFileSync(file).toString('base64')]));
}

// COND C4: a detail starts with its code and holds no path and no text of a note, and advises no deletion.
function refused(run: () => unknown, code: string, ...absent: string[]): string {
  let detail = '';
  assert.throws(run, (error: unknown) => {
    assert.ok(error instanceof CortexError, String(error));
    assert.equal(error.code, 'UNAVAILABLE');
    detail = error.detail ?? '';
    return true;
  });
  assertDetail(detail, code, ...absent);
  return detail;
}

function assertDetail(detail: string, code: string, ...absent: string[]) {
  assert.ok(detail.startsWith(code + ': '), `${code}: got ${JSON.stringify(detail)}`);
  for (const text of [TEXT, tmpdir(), 'store.db', ...absent]) assert.ok(!detail.includes(text), detail);
  assert.doesNotMatch(detail, /delet|remov|discard|eras|\brm\b/i);
}

function open(path: string, readOnly: boolean, options: StoreOptions = {}, busyMs = 100) {
  const store = new Store(path, readOnly, undefined, busyMs, options);
  store.close();
}

const cli = (operation: string, w: {scopePath: string; path: string}, input: unknown) => spawnSync(process.execPath,
  [...NODE, program('cli'), operation, w.scopePath, w.path],
  {input: JSON.stringify(input), encoding: 'utf8', timeout: 30_000, killSignal: 'SIGKILL'});

for (const [trace, lose] of [
  ['its withdrawal ledger', (w: ReturnType<typeof workspace>) => rmSync(join(w.dir, 'state'), {recursive: true})],
  ['the mirror of its ledger', (w: ReturnType<typeof workspace>) => unlinkSync(w.path + '.withdrawn')],
] as const) {
  test(`C1: a database that is gone but left ${trace} is refused, and no file is created`, t => {
    const w = workspace(t);
    unlinkSync(w.path);
    lose(w);
    const before = held(w.dir);
    for (const [, readOnly] of MODES) {
      const detail = refused(() => open(w.path, readOnly), 'DATABASE_MISSING', w.dir);
      assert.match(detail, /copy/);
      assert.match(detail, /restore/);
      assert.deepEqual(held(w.dir), before);
    }
  });
}

test('C1: the commands and the MCP server say that the database is gone instead of answering nothing', t => {
  const w = workspace(t);
  unlinkSync(w.path);
  const before = held(w.dir);
  for (const [operation, input] of [['search', {query: 'x', limit: 1}], ['observe', observation], ['status', {}]] as const) {
    const run = cli(operation, w, input);
    assert.equal(run.status, 1, operation);
    assert.equal(run.stdout, '', operation);
    const {error, detail} = JSON.parse(run.stderr);
    assert.equal(error, 'UNAVAILABLE');
    assertDetail(detail, 'DATABASE_MISSING', w.dir);
  }
  const server = spawnSync(process.execPath, [...NODE, program('mcp'), w.scopePath, w.path],
    {input: '', encoding: 'utf8', timeout: 30_000, killSignal: 'SIGKILL'});
  assert.equal(server.status, 1, server.stderr);
  assertDetail(JSON.parse(server.stderr).detail, 'DATABASE_MISSING', w.dir);
  assert.deepEqual(held(w.dir), before);
});

test('C1: a database that never was is created, also when the state directory cannot be looked into', t => {
  const w = workspace(t);
  open(join(w.home, 'new.db'), false);
  assert.ok(existsSync(join(w.home, 'new.db')));
  const closed = join(w.dir, 'state');
  chmodSync(closed, 0o000);
  try { open(join(w.home, 'other.db'), false); } finally { chmodSync(closed, 0o700); }
  assert.ok(existsSync(join(w.home, 'other.db')));
});

test('C1: restore still recovers a database that is gone, through its own gate', t => {
  const w = workspace(t);
  unlinkSync(w.path);
  const run = cli('restore', w, w.bundle);
  assert.equal(run.status, 0, run.stderr);
  const store = new Store(w.path, true);
  t.after(() => store.close());
  assert.equal((store.execute(scope, 'search', {query: TEXT, limit: 5}) as {hits: unknown[]}).hits.length, 1);
});

test('C1: an open that meets a restore of the missing database waits for it', t => {
  const w = workspace(t);
  const bytes = join(w.dir, 'kept');
  writeFileSync(bytes, readFileSync(w.path));
  unlinkSync(w.path);
  const beforeFileCheck = () => {
    const child = spawn(process.execPath, ['-e', `
      const fs = require('node:fs');
      const [from, to] = process.argv.slice(1);
      setTimeout(() => { fs.copyFileSync(from, to); fs.unlinkSync(to + '.restore-lock'); }, 200);
    `, bytes, w.path], {stdio: 'ignore'});
    t.after(() => { child.kill('SIGKILL'); });
    writeFileSync(w.path + '.restore-lock', `${child.pid}\n`, {mode: 0o600, flag: 'wx'});
  };
  open(w.path, false, {beforeFileCheck});
});

for (const [mode, readOnly] of MODES) {
  test(`C2: a locked database is DATABASE_BUSY for a ${mode}`, t => {
    const w = workspace(t);
    const other = new DatabaseSync(w.path);
    t.after(() => other.close());
    other.exec('BEGIN EXCLUSIVE');
    const detail = refused(() => open(w.path, readOnly), 'DATABASE_BUSY', w.dir);
    assert.match(detail, /again/);
    other.exec('ROLLBACK');
    open(w.path, readOnly);
  });

  test(`C2: a database cut in half, or that is not SQLite, is DATABASE_DAMAGED for a ${mode} and is left as it is`, t => {
    const w = workspace(t);
    const whole = readFileSync(w.path);
    const half = () => truncateSync(w.path, Math.floor(whole.length / 2));
    const other = () => writeFileSync(w.path, `${TEXT} `.repeat(500));
    for (const spoil of [half, other]) {
      spoil();
      const before = held(w.dir);
      const detail = refused(() => open(w.path, readOnly), 'DATABASE_DAMAGED', w.dir);
      assert.match(detail, /copy/);
      assert.deepEqual(held(w.dir), before);
    }
  });
}

test('C2: a lock met while the tables are brought up to date is DATABASE_BUSY', t => {
  const w = workspace(t);
  const other = new DatabaseSync(w.path);
  t.after(() => other.close());
  // The write lock alone: reading is still possible, so only a write meets it.
  other.exec('PRAGMA user_version = 0; BEGIN IMMEDIATE');
  refused(() => open(w.path, false), 'DATABASE_BUSY', w.dir);
  open(w.path, true);
});

test('C2: an UNAVAILABLE that carries the error of SQLite says which case it is; any other cause adds nothing', () => {
  const caused = (errcode: number) => new CortexError('UNAVAILABLE', undefined, Object.assign(new Error('raw'), {errcode}));
  // The extended codes keep the primary one in their low byte.
  for (const errcode of [5, 6, 5 | 1 << 8]) assert.match(caused(errcode).detail ?? '', /^DATABASE_BUSY: /);
  for (const errcode of [11, 26, 11 | 1 << 8]) assert.match(caused(errcode).detail ?? '', /^DATABASE_DAMAGED: /);
  assert.equal(caused(1).detail, undefined);
  assert.equal(new CortexError('UNAVAILABLE', undefined, new Error('raw')).detail, undefined);
  assert.equal(new CortexError('UNAVAILABLE', 'OWN: detail', Object.assign(new Error('raw'), {errcode: 5})).detail, 'OWN: detail');
  assert.equal(new CortexError('NOT_FOUND', undefined, Object.assign(new Error('raw'), {errcode: 5})).detail, undefined);
});

function numbered(path: string, set?: number): number {
  const db = new DatabaseSync(path);
  try {
    if (set !== undefined) db.exec(`PRAGMA user_version = ${set}`);
    return Number(db.prepare('PRAGMA user_version').get()!.user_version);
  } finally { db.close(); }
}

test('C3: a new database is numbered, and one without a number gets it when it is opened for writing', t => {
  const w = workspace(t);
  const current = numbered(w.path);
  assert.ok(current > 0);
  numbered(w.path, 0);
  open(w.path, true);
  assert.equal(numbered(w.path), 0, 'a reader writes nothing');
  open(w.path, false);
  assert.equal(numbered(w.path), current);
  const before = held(w.dir);
  open(w.path, false);
  assert.deepEqual(held(w.dir), before, 'an open that finds the number writes nothing');
});

test('C3: a database without a number that cannot be written is still read by a command', t => {
  const w = workspace(t);
  numbered(w.path, 0);
  chmodSync(w.path, 0o400);
  const store = new Store(w.path);
  t.after(() => store.close());
  assert.equal((store.execute(scope, 'search', {query: TEXT, limit: 5}) as {hits: unknown[]}).hits.length, 1);
});

test('C3: a database with a greater number is refused without touching it: reading, writing and restoring', t => {
  const w = workspace(t);
  numbered(w.path, numbered(w.path) + 1);
  // What an open for writing would create or complete.
  unlinkSync(w.path + '.withdrawn');
  const before = held(w.dir);
  for (const [readOnly, options] of [[true, {}], [false, {}], [false, {exclusive: true}]] as const) {
    const detail = refused(() => open(w.path, readOnly, options), 'DATABASE_NEWER', w.dir);
    assert.match(detail, /[Uu]pdate/);
    assert.deepEqual(held(w.dir), before);
  }
});

test('C4: the detail of an emptied database advises no deletion either', t => {
  const w = workspace(t);
  truncateSync(w.path, 0);
  for (const [, readOnly] of MODES) refused(() => open(w.path, readOnly), 'DATABASE_EMPTIED', w.dir);
});
