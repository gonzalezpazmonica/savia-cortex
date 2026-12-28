import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { Store } from '../src/store.ts';
import './support/restore_gate.ts';

// Review fix (aud2-cortex-main2, P1): a bundle exported BEFORE a withdrawal must not bring the
// withdrawn text back when it is restored into a fresh base at the same location.
process.env.CORTEX_STATE_DIR = mkdtempSync(join(tmpdir(), 'cortex-state-'));
const dirs: string[] = [process.env.CORTEX_STATE_DIR];
after(() => { for (const dir of dirs) rmSync(dir, {recursive: true, force: true}); });
const scope = {principal: 'p', namespace: 'ns'};
const AT = '2026-01-01T00:00:00Z';

function fresh(): string {
  const dir = mkdtempSync(join(tmpdir(), 'cortex-ledger-'));
  dirs.push(dir);
  return join(dir, 'a.db');
}
function wipe(path: string) {
  for (const suffix of ['', '-wal', '-shm', '-journal']) rmSync(path + suffix, {force: true});
}
// The open that the `restore` command makes: a lost database is recovered through it and through no other (SC-006 A3).
const reopenToRestore = (path: string) => new Store(path, false, undefined, undefined, {exclusive: true});
const observe = (s: Store, k: string, text: string) => (s.execute(scope, 'observe', {
  idempotency_key: k, source_ref: 'fixture:' + k, observed_at: AT, text}) as {record_id: string}).record_id;

test('restore of a bundle exported before a revoke does not resurrect the text', () => {
  const path = fresh();
  let store = new Store(path);
  const gone = observe(store, 'a', 'quillfane secret text');
  const kept = observe(store, 'b', 'plain kept text');
  const bundle = store.execute(scope, 'export', {}) as Record<string, unknown>;
  store.execute(scope, 'revoke', {idempotency_key: 'r', record_id: gone, expected_version: 1, reason: 'x'});
  store.close();
  wipe(path);
  store = reopenToRestore(path);
  try {
    assert.deepEqual(store.execute(scope, 'restore', bundle), {restored: 2});
    const row = store.execute(scope, 'get', {record_id: gone}) as Record<string, unknown>;
    assert.equal(row.text, null);
    assert.equal(row.version, 2);
    assert.deepEqual((store.execute(scope, 'search', {query: 'quillfane', limit: 5}) as {hits: unknown[]}).hits, []);
    assert.equal((store.execute(scope, 'get', {record_id: kept}) as Record<string, unknown>).text, 'plain kept text');
  } finally { store.close(); }
});

test('restore fails closed when the ledger file is gone', () => {
  const path = fresh();
  const store = new Store(path);
  try {
    const bundle = store.execute(scope, 'export', {}) as Record<string, unknown>;
    rmSync(path + '.withdrawn');
    assert.throws(() => store.execute(scope, 'restore', bundle), {code: 'UNAVAILABLE'});
    assert.equal((store.execute(scope, 'search', {query: 'x', limit: 5}) as {hits: unknown[]}).hits.length, 0);
  } finally { store.close(); }
});

test('a withdrawal whose COMMIT-time ledger write fails rolls back and keeps the text', () => {
  const path = fresh();
  const store = new Store(path);
  try {
    const id = observe(store, 'a', 'rollbackword text');
    // Make the ledger unwritable: a directory in its place makes appendFileSync throw.
    rmSync(path + '.withdrawn');
    mkdirSync(path + '.withdrawn');
    assert.throws(() => store.execute(scope, 'revoke', {
      idempotency_key: 'r', record_id: id, expected_version: 1, reason: 'x'}));
    // A read cannot tell what an unreadable ledger hides, so it fails closed (SC-014 rule 8).
    assert.throws(() => store.execute(scope, 'get', {record_id: id}), {code: 'UNAVAILABLE'});
    rmSync(path + '.withdrawn', {recursive: true});
    const row = store.execute(scope, 'get', {record_id: id}) as Record<string, unknown>;
    assert.equal(row.text, 'rollbackword text');
    assert.equal(row.version, 1);
  } finally { store.close(); }
});

test('a base with withdrawals that loses its ledger rebuilds it from the records on open', () => {
  const path = fresh();
  let store = new Store(path);
  const first = observe(store, 'a', 'firstgone text');
  const second = observe(store, 'b', 'secondgone text');
  const bundle = store.execute(scope, 'export', {}) as Record<string, unknown>;
  store.execute(scope, 'revoke', {idempotency_key: 'r1', record_id: first, expected_version: 1, reason: 'x'});
  store.close();
  rmSync(path + '.withdrawn');
  store = new Store(path);
  store.execute(scope, 'revoke', {idempotency_key: 'r2', record_id: second, expected_version: 1, reason: 'x'});
  store.close();
  wipe(path);
  store = reopenToRestore(path);
  try {
    store.execute(scope, 'restore', bundle);
    for (const id of [first, second]) {
      assert.equal((store.execute(scope, 'get', {record_id: id}) as Record<string, unknown>).text, null);
    }
  } finally { store.close(); }
});

test('a base created before the ledger existed gets its withdrawals written into it on open', () => {
  const path = fresh();
  let store = new Store(path);
  const id = observe(store, 'a', 'legacygone text');
  const bundle = store.execute(scope, 'export', {}) as Record<string, unknown>;
  store.execute(scope, 'revoke', {idempotency_key: 'r', record_id: id, expected_version: 1, reason: 'x'});
  store.close();
  rmSync(path + '.withdrawn');
  store = new Store(path);
  store.close();
  assert.match(readFileSync(path + '.withdrawn', 'utf8'), new RegExp(id));
  wipe(path);
  store = reopenToRestore(path);
  try {
    store.execute(scope, 'restore', bundle);
    assert.equal((store.execute(scope, 'get', {record_id: id}) as Record<string, unknown>).text, null);
  } finally { store.close(); }
});

test('the ledger is created owner-only', () => {
  const path = fresh();
  new Store(path).close();
  assert.equal(statSync(path + '.withdrawn').mode & 0o777, 0o600);
});

test('a corrupt ledger line makes restore fail closed', () => {
  const path = fresh();
  const store = new Store(path);
  try {
    const bundle = store.execute(scope, 'export', {}) as Record<string, unknown>;
    writeFileSync(path + '.withdrawn', 'not json\n');
    assert.throws(() => store.execute(scope, 'restore', bundle), {code: 'UNAVAILABLE'});
  } finally { store.close(); }
});

test('P1: a base lost together with its sibling ledger still redacts a pre-withdrawal bundle', () => {
  const path = fresh();
  let store = new Store(path);
  const id = observe(store, 'a', 'bothlost secret');
  const bundle = store.execute(scope, 'export', {}) as Record<string, unknown>;
  store.execute(scope, 'revoke', {idempotency_key: 'r', record_id: id, expected_version: 1, reason: 'x'});
  store.close();
  wipe(path);
  rmSync(path + '.withdrawn');
  store = reopenToRestore(path);
  try {
    store.execute(scope, 'restore', bundle);
    const row = store.execute(scope, 'get', {record_id: id}) as Record<string, unknown>;
    assert.equal(row.text, null);
    assert.deepEqual((store.execute(scope, 'search', {query: 'bothlost', limit: 5}) as {hits: unknown[]}).hits, []);
  } finally { store.close(); }
});

test('P2: a revoked source is in the ledger', () => {
  const path = fresh();
  const store = new Store(path);
  try {
    const id = observe(store, 'a', 'srcword text');
    store.execute(scope, 'revoke', {idempotency_key: 'r', record_id: id, expected_version: 1, reason: 'x'});
    assert.match(readFileSync(path + '.withdrawn', 'utf8'), new RegExp(id));
  } finally { store.close(); }
});

test('P2: the mirror is keyed by the real path, so a symlinked path finds the same mirror', () => {
  const real = fresh();
  const link = mkdtempSync(join(tmpdir(), 'cortex-link-'));
  dirs.push(link);
  rmSync(link, {recursive: true});
  symlinkSync(join(real, '..'), link);
  let store = new Store(real);
  const id = observe(store, 'a', 'linkgone secret');
  const bundle = store.execute(scope, 'export', {}) as Record<string, unknown>;
  store.execute(scope, 'revoke', {idempotency_key: 'r', record_id: id, expected_version: 1, reason: 'x'});
  store.close();
  wipe(real);
  rmSync(real + '.withdrawn');
  store = reopenToRestore(join(link, 'a.db'));
  try {
    store.execute(scope, 'restore', bundle);
    assert.equal((store.execute(scope, 'get', {record_id: id}) as Record<string, unknown>).text, null);
  } finally { store.close(); }
});

test('P2: a mirror that cannot be read does not stop the Store from opening', () => {
  const path = fresh();
  let store = new Store(path);
  observe(store, 'a', 'unreadmirror text');
  store.close();
  const mirrors = join(process.env.CORTEX_STATE_DIR as string, 'withdrawn');
  const before = new Set(readdirSync(mirrors));
  const other = fresh();
  store = new Store(other);
  const gone = observe(store, 'm', 'mirrorowner secret');
  store.execute(scope, 'revoke', {idempotency_key: 'rm', record_id: gone, expected_version: 1, reason: 'x'});
  store.close();
  const mine = readdirSync(mirrors).find(name => !before.has(name)) as string;
  assert.ok(mine, 'the second base made its own mirror');
  rmSync(join(mirrors, mine));
  mkdirSync(join(mirrors, mine));
  store = new Store(other);
  try {
    // r1 P2-5: the old assertion searched a word this base never held, so it was 0 whatever happened.
    // The Store must work: write a record and find it again.
    observe(store, 'w', 'unreadmirrorword text');
    assert.equal((store.execute(scope, 'search', {query: 'unreadmirrorword', limit: 5}) as {hits: unknown[]}).hits.length, 1);
  } finally { store.close(); }
});

test('P2-5: a mirror with mode 000 does not stop the Store from opening', { skip: process.getuid?.() === 0 }, () => {
  const saved = process.env.CORTEX_STATE_DIR;
  const state = mkdtempSync(join(tmpdir(), 'cortex-mode0-'));
  dirs.push(state);
  process.env.CORTEX_STATE_DIR = state;
  const mirrors = join(state, 'withdrawn');
  try {
    const path = fresh();
    let store = new Store(path);
    const id = observe(store, 'a', 'modezero secret');
    store.execute(scope, 'revoke', {idempotency_key: 'r', record_id: id, expected_version: 1, reason: 'x'});
    store.close();
    const files = readdirSync(mirrors).map(name => join(mirrors, name));
    assert.equal(files.length, 1);
    chmodSync(files[0], 0o000);
    try {
      store = new Store(path);
      try { assert.equal((store.execute(scope, 'get', {record_id: id}) as Record<string, unknown>).text, null); } finally { store.close(); }
    } finally { chmodSync(files[0], 0o600); }
  } finally { process.env.CORTEX_STATE_DIR = saved; }
});

test('r1 P2-2 (round 3): restore with an unreadable mirror fails closed as UNAVAILABLE at Store level', () => {
  const saved = process.env.CORTEX_STATE_DIR;
  const state = mkdtempSync(join(tmpdir(), 'cortex-unreadable-'));
  dirs.push(state);
  process.env.CORTEX_STATE_DIR = state;
  try {
  const path = fresh();
  let store = new Store(path);
  const id = observe(store, 'a', 'unreadablerestore secret');
  const bundle = store.execute(scope, 'export', {}) as Record<string, unknown>;
  store.execute(scope, 'revoke', {idempotency_key: 'r', record_id: id, expected_version: 1, reason: 'x'});
  store.close();
  const mirrors = join(state, 'withdrawn');
  const mine = readdirSync(mirrors).find(name => readFileSync(join(mirrors, name), 'utf8').includes(id)) as string;
  assert.ok(mine, 'the base has its mirror');
  wipe(path);
  // a directory in place of the mirror is unreadable (EISDIR) whatever the user, root included
  rmSync(join(mirrors, mine));
  mkdirSync(join(mirrors, mine));
  store = reopenToRestore(path);
  try {
    assert.throws(() => store.execute(scope, 'restore', bundle), {code: 'UNAVAILABLE'});
  } finally { store.close(); }
  } finally { process.env.CORTEX_STATE_DIR = saved; }
});

test('r1 P2-2: opening a base with no withdrawals leaves no mirror behind', () => {
  const saved = process.env.CORTEX_STATE_DIR;
  const state = mkdtempSync(join(tmpdir(), 'cortex-nomirror-'));
  dirs.push(state);
  process.env.CORTEX_STATE_DIR = state;
  try {
    const path = fresh();
    new Store(path).close();
    const store = new Store(path);
    observe(store, 'a', 'nothing withdrawn');
    store.close();
    assert.deepEqual(existsSync(join(state, 'withdrawn')) ? readdirSync(join(state, 'withdrawn')) : [], []);
    // the sibling ledger still exists, because withdrawnIds requires it
    assert.ok(existsSync(path + '.withdrawn'));
  } finally { process.env.CORTEX_STATE_DIR = saved; }
});

test('r1 P3: an empty CORTEX_STATE_DIR is treated as unset, not as the working directory', () => {
  const saved = process.env.CORTEX_STATE_DIR;
  const home = mkdtempSync(join(tmpdir(), 'cortex-emptystate-'));
  dirs.push(home);
  const cwd = process.cwd();
  process.env.CORTEX_STATE_DIR = '';
  const savedXdg = process.env.XDG_STATE_HOME;
  process.env.XDG_STATE_HOME = home;
  process.chdir(home);
  try {
    const path = fresh();
    let store = new Store(path);
    const id = observe(store, 'a', 'emptydirword secret');
    store.execute(scope, 'revoke', {idempotency_key: 'r', record_id: id, expected_version: 1, reason: 'x'});
    store.close();
    assert.equal(existsSync(join(home, 'withdrawn')), false, 'nothing is written relative to the cwd');
    assert.equal(readdirSync(join(home, 'savia-cortex', 'withdrawn')).length, 1);
  } finally {
    process.chdir(cwd);
    process.env.CORTEX_STATE_DIR = saved;
    if (savedXdg === undefined) delete process.env.XDG_STATE_HOME; else process.env.XDG_STATE_HOME = savedXdg;
  }
});

test('default mirror location (operator decision 2026-12-17): $XDG_STATE_HOME/savia-cortex, else ~/.local/state/savia-cortex', () => {
  const env = ['CORTEX_STATE_DIR', 'XDG_STATE_HOME', 'HOME'] as const;
  const saved = Object.fromEntries(env.map((k) => [k, process.env[k]]));
  const fakeHome = mkdtempSync(join(tmpdir(), 'cortex-defhome-'));
  const xdg = mkdtempSync(join(tmpdir(), 'cortex-defxdg-'));
  dirs.push(fakeHome, xdg);
  const withdraw = () => {
    const store = new Store(fresh());
    const id = observe(store, 'a', 'defaultpathword secret');
    store.execute(scope, 'revoke', {idempotency_key: 'r', record_id: id, expected_version: 1, reason: 'x'});
    store.close();
  };
  try {
    delete process.env.CORTEX_STATE_DIR;
    process.env.HOME = fakeHome;
    process.env.XDG_STATE_HOME = xdg;
    withdraw();
    assert.equal(readdirSync(join(xdg, 'savia-cortex', 'withdrawn')).length, 1);
    assert.equal(existsSync(join(fakeHome, '.local')), false, 'XDG_STATE_HOME wins over the home');
    delete process.env.XDG_STATE_HOME;
    withdraw();
    assert.equal(readdirSync(join(fakeHome, '.local', 'state', 'savia-cortex', 'withdrawn')).length, 1);
  } finally {
    for (const k of env) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
  }
});

test('a relative XDG_STATE_HOME is ignored (XDG spec): the mirror falls back to ~/.local/state', () => {
  const env = ['CORTEX_STATE_DIR', 'XDG_STATE_HOME', 'HOME'] as const;
  const saved = Object.fromEntries(env.map((k) => [k, process.env[k]]));
  const fakeHome = mkdtempSync(join(tmpdir(), 'cortex-relxdg-'));
  dirs.push(fakeHome);
  const cwd = process.cwd();
  try {
    delete process.env.CORTEX_STATE_DIR;
    process.env.HOME = fakeHome;
    process.env.XDG_STATE_HOME = 'relative-state';
    process.chdir(fakeHome);
    const store = new Store(fresh());
    const id = observe(store, 'a', 'relxdgword secret');
    store.execute(scope, 'revoke', {idempotency_key: 'r', record_id: id, expected_version: 1, reason: 'x'});
    store.close();
    assert.equal(existsSync(join(fakeHome, 'relative-state')), false, 'nothing is written relative to the cwd');
    assert.equal(readdirSync(join(fakeHome, '.local', 'state', 'savia-cortex', 'withdrawn')).length, 1);
  } finally {
    process.chdir(cwd);
    for (const k of env) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
  }
});

test('P2: the mirror is keyed by the real file, so a symlink to the database finds the same mirror', () => {
  const dir = mkdtempSync(join(tmpdir(), 'cortex-filelink-'));
  dirs.push(dir);
  const target = join(dir, 'b.db');
  const link = join(dir, 'a.db');
  writeFileSync(target, '');
  symlinkSync(target, link);
  let store = new Store(link);
  const id = observe(store, 'a', 'filelinkword secret');
  const bundle = store.execute(scope, 'export', {}) as Record<string, unknown>;
  store.execute(scope, 'revoke', {idempotency_key: 'r', record_id: id, expected_version: 1, reason: 'x'});
  store.close();
  wipe(target);
  rmSync(link + '.withdrawn', {force: true});
  rmSync(target + '.withdrawn', {force: true});
  store = reopenToRestore(target);
  try {
    store.execute(scope, 'restore', bundle);
    assert.equal((store.execute(scope, 'get', {record_id: id}) as Record<string, unknown>).text, null);
  } finally { store.close(); }
});
