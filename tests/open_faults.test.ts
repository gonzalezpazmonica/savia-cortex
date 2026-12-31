// SC-006 annex A3: what an open says when the database is gone, busy, damaged or newer than this program.
import { HANG_MS } from './support/hang.ts';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, truncateSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test, type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import { CortexError, databaseError } from '../src/errors.ts';
import { ledgerPaths } from '../src/ledger.ts';
import { Store, type StoreOptions } from '../src/store.ts';
import './support/restore_gate.ts';
import { beforeFileCheck } from './support/before_file_check.ts';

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
  {input: JSON.stringify(input), encoding: 'utf8', timeout: HANG_MS, killSignal: 'SIGKILL'});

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

// Review r1, P2-1: the ledger and the mirror are those of the file the link leads to.
function linked(w: ReturnType<typeof workspace>) {
  const first = join(w.dir, 'first.db'), second = join(w.dir, 'second.db');
  symlinkSync(w.path, second);
  symlinkSync('second.db', first);
  return first;
}

for (const [trace, lose] of [
  ['its withdrawal ledger', (w: ReturnType<typeof workspace>) => rmSync(join(w.dir, 'state'), {recursive: true})],
  ['the mirror of its ledger', (w: ReturnType<typeof workspace>) => unlinkSync(w.path + '.withdrawn')],
] as const) {
  test(`C1: a database that is gone but left ${trace} is refused through links to it too`, t => {
    const w = workspace(t);
    const link = linked(w);
    unlinkSync(w.path);
    lose(w);
    const before = held(w.dir);
    for (const [, readOnly] of MODES) refused(() => open(link, readOnly), 'DATABASE_MISSING', w.dir);
    const run = cli('search', {...w, path: link}, {query: 'x', limit: 1});
    assert.equal(run.status, 1);
    assertDetail(JSON.parse(run.stderr).detail, 'DATABASE_MISSING', w.dir);
    assert.deepEqual(held(w.dir), before);
    assert.ok(!existsSync(w.path));
  });
}

// Review r2, P2-1: «..» goes up from the folder that a link leads to, not from the name of that link.
const CROOKED: Array<[string, (w: ReturnType<typeof workspace>) => string]> = [
  ['a link with «..» inside a linked folder', w => {
    mkdirSync(join(w.dir, 'deep', 'inner'), {recursive: true});
    symlinkSync('../../base/store.db', join(w.dir, 'deep', 'inner', 'link.db'));
    symlinkSync(join('deep', 'inner'), join(w.dir, 'folder'));
    return join(w.dir, 'folder', 'link.db');
  }],
  ['a link that goes through a linked folder and «..»', w => {
    mkdirSync(join(w.home, 'sub'));
    symlinkSync(join('base', 'sub'), join(w.dir, 'folder'));
    symlinkSync('folder/../store.db', join(w.dir, 'link.db'));
    return join(w.dir, 'link.db');
  }],
  ['a path that goes through a linked folder and «..»', w => {
    mkdirSync(join(w.home, 'sub'));
    symlinkSync(join('base', 'sub'), join(w.dir, 'folder'));
    return w.dir + '/folder/../store.db';
  }],
];
for (const [shape, reach] of CROOKED) {
  for (const [trace, lose] of [
    ['its withdrawal ledger', (w: ReturnType<typeof workspace>) => rmSync(join(w.dir, 'state'), {recursive: true})],
    ['the mirror of its ledger', (w: ReturnType<typeof workspace>) => unlinkSync(w.path + '.withdrawn')],
  ] as const) {
    test(`C1: a database that is gone but left ${trace} is refused through ${shape}`, t => {
      const w = workspace(t);
      const path = reach(w);
      open(path, true);
      unlinkSync(w.path);
      lose(w);
      const before = held(w.dir);
      for (const [, readOnly] of MODES) refused(() => open(path, readOnly), 'DATABASE_MISSING', w.dir);
      const run = cli('search', {...w, path}, {query: 'x', limit: 1});
      assert.equal(run.status, 1);
      assert.equal(run.stdout, '');
      assertDetail(JSON.parse(run.stderr).detail, 'DATABASE_MISSING', w.dir);
      assert.deepEqual(held(w.dir), before);
    });
  }
}

test('C1: an emptied database is refused through links to it too', t => {
  const w = workspace(t);
  const link = linked(w);
  truncateSync(w.path, 0);
  const before = held(w.dir);
  for (const [, readOnly] of MODES) refused(() => open(link, readOnly), 'DATABASE_EMPTIED', w.dir);
  assert.deepEqual(held(w.dir), before);
});

test('C1: a link to a database that never was creates it, also when it is first opened elsewhere meanwhile', t => {
  const w = workspace(t);
  const [target, link] = [join(w.home, 'new.db'), join(w.dir, 'link.db')];
  symlinkSync(target, link);
  open(link, false);
  assert.ok(existsSync(target));
  const [other, otherLink] = [join(w.home, 'other.db'), join(w.dir, 'other-link.db')];
  symlinkSync(other, otherLink);
  beforeFileCheck(() => open(other, false), () => open(otherLink, false));
});

test('C1: an empty file without a ledger is started as a database, also through a link', t => {
  const w = workspace(t);
  for (const name of ['new.db', 'other.db']) writeFileSync(join(w.home, name), '', {mode: 0o600});
  const link = join(w.dir, 'link.db');
  symlinkSync(join(w.home, 'other.db'), link);
  for (const path of [join(w.home, 'new.db'), link]) {
    open(path, false);
    assert.ok(readFileSync(path).length > 0);
  }
});

test('C1: an in-memory database looks for no trace', t => {
  const w = workspace(t);
  const cwd = process.cwd();
  process.chdir(w.home);
  t.after(() => process.chdir(cwd));
  writeFileSync(ledgerPaths('./:memory:')[0], '');
  open(':memory:', false);
});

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
    {input: '', encoding: 'utf8', timeout: HANG_MS, killSignal: 'SIGKILL'});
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
  const restoreBegins = () => {
    const child = spawn(process.execPath, ['-e', `
      const fs = require('node:fs');
      const [from, to] = process.argv.slice(1);
      setTimeout(() => { fs.copyFileSync(from, to); fs.unlinkSync(to + '.restore-lock'); }, 200);
    `, bytes, w.path], {stdio: 'ignore'});
    t.after(() => { child.kill('SIGKILL'); });
    writeFileSync(w.path + '.restore-lock', `${child.pid}\n`, {mode: 0o600, flag: 'wx'});
  };
  beforeFileCheck(restoreBegins, () => open(w.path, false, {restoreWaitMs: HANG_MS}));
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

// Everything a caller can ask of an open store that reads the database. A new method belongs here too.
// `withdrawnBefore` is not here: it reads the ledger and, in this workspace, nothing of the database.
const READS: Array<[string, (store: Store, id: string) => unknown]> = [
  ['search', store => store.execute(scope, 'search', {query: TEXT, limit: 5})],
  ['find', store => store.execute(scope, 'find', {query: TEXT, limit: 5})],
  ['get', (store, id) => store.execute(scope, 'get', {record_id: id})],
  ['status', store => store.execute(scope, 'status', {})],
  ['export', store => store.execute(scope, 'export', {})],
  ['claim_view', store => store.execute(scope, 'claim_view', {claim_id: 'c', view: 'status'})],
  ['reader.search', store => store.reader(scope).search({query: TEXT, limit: 5})],
  ['reader.find', store => store.reader(scope).find({query: TEXT, limit: 5})],
  ['restoreMark', store => store.restoreMark()],
  ['acceptances', store => store.acceptances([{...scope, id: 'p'}])],
  ['outcomes', store => store.outcomes([{...scope, id: 'p'}])],
  ['answers', store => store.answers('one')],
  ['sameText', store => store.sameText('one', TEXT)],
  ['supersessions', store => store.supersessions('one')],
  ['dependents', (store, id) => store.dependents('one', id)],
  ['checkLedger', store => store.checkLedger('one')],
  ['backupStatus', store => store.backupStatus(scope)],
];
const WRITES: typeof READS = [
  ['observe', store => store.execute(scope, 'observe', {...observation, idempotency_key: 'late'})],
  ['revoke', (store, id) => store.execute(scope, 'revoke',
    {record_id: id, expected_version: 1, reason: 'synthetic', idempotency_key: 'late-r'})],
  ['recompute', store => store.execute(scope, 'recompute', {})],
  ['batch', store => store.inBatch(scope, () => undefined)],
  ['accept', store => store.acceptProposal(scope, 'p', {operation: 'observe', text: TEXT + '-NEW',
    provenance: {source_ref: 'synthetic:p', observed_at: '2026-12-27T00:00:00Z'}}, () => {})],
  ['recordOutcome', store => store.recordOutcome(scope, 'p', 'REJECTED', null)],
  ['watermark', store => store.watermark('one')],
  ['rebuildIndex', store => store.rebuildIndex('one')],
];

function liveId(path: string): string {
  const db = new DatabaseSync(path, {readOnly: true});
  try { return String(db.prepare('SELECT id FROM records WHERE version=1').get()!.id); } finally { db.close(); }
}

// Review r1, P1-1.
test('C2: a write that meets the lock after the open is DATABASE_BUSY, and works once the lock is gone', t => {
  const w = workspace(t);
  const id = liveId(w.path);
  const store = new Store(w.path, false, undefined, 50);
  const other = new DatabaseSync(w.path);
  t.after(() => { other.close(); store.close(); });
  other.exec('BEGIN IMMEDIATE');
  for (const [name, write] of WRITES) assert.match(refused(() => write(store, id), 'DATABASE_BUSY', w.dir), /again/, name);
  for (const [, read] of READS.filter(([name]) => name !== 'claim_view')) read(store, id);
  other.exec('ROLLBACK');
  assert.equal((WRITES[0][1](store, id) as {version: number}).version, 1);
});

for (const [mode, readOnly] of MODES) {
  test(`C2: a read of a ${mode} that meets the lock after the open is DATABASE_BUSY`, t => {
    const w = workspace(t);
    const id = liveId(w.path);
    const store = new Store(w.path, readOnly, undefined, 50);
    const other = new DatabaseSync(w.path);
    t.after(() => { other.close(); store.close(); });
    other.exec('BEGIN EXCLUSIVE');
    for (const [, read] of READS) refused(() => read(store, id), 'DATABASE_BUSY', w.dir);
  });
}

test('C2: the command says DATABASE_BUSY when another process is writing', t => {
  const w = workspace(t);
  const other = new DatabaseSync(w.path);
  t.after(() => other.close());
  other.exec('BEGIN IMMEDIATE');
  const run = cli('observe', w, {...observation, idempotency_key: 'late'});
  assert.equal(run.status, 1);
  const {error, detail} = JSON.parse(run.stderr);
  assert.equal(error, 'UNAVAILABLE');
  assertDetail(detail, 'DATABASE_BUSY', w.dir);
});

test('C2: damage that the open does not see is DATABASE_DAMAGED when a read or a write meets it', t => {
  const w = workspace(t);
  const id = liveId(w.path);
  const whole = readFileSync(w.path);
  const size = whole.readUInt16BE(16);
  const before = held(w.dir);
  const reads = READS.filter(([name]) => name !== 'claim_view');
  let met = 0;
  // One page at a time, all but the first, which every open reads. The reads share an open; each write has its own.
  for (let page = 1; page < whole.length / size; page++) {
    for (const uses of [reads, ...WRITES.map(write => [write])]) {
      // The ledger too: what an earlier write withdrew would be refused here.
      for (const [file, bytes] of Object.entries(before)) writeFileSync(file, Buffer.from(bytes, 'base64'));
      const spoiled = Buffer.from(whole);
      spoiled.fill(0xff, page * size, (page + 1) * size);
      writeFileSync(w.path, spoiled);
      let store: Store | undefined;
      try {
        store = new Store(w.path, false, undefined, 50);
      } catch (error) {
        refused(() => { throw error; }, 'DATABASE_DAMAGED', w.dir);
        break;
      }
      for (const [, use] of uses) {
        try {
          use(store, id);
        } catch (error) {
          met++;
          refused(() => { throw error; }, 'DATABASE_DAMAGED', w.dir);
        }
      }
      store.close();
    }
  }
  assert.ok(met > 0, 'some page is only read after the open');
});

// Review r2, P2-2: SQLite fills what is missing of the last page with zeros, and the text index says so in its own way.
test('C2: a database cut inside its last page is DATABASE_DAMAGED when a command meets it', t => {
  const w = workspace(t);
  const id = liveId(w.path);
  const before = held(w.dir);
  const whole = readFileSync(w.path);
  const size = whole.readUInt16BE(16);
  for (const cut of [1, 100, size / 2, size - 1]) {
    const met = new Set<string>();
    for (const [name, use] of [...READS.filter(([read]) => read !== 'claim_view'), ...WRITES]) {
      for (const [file, bytes] of Object.entries(before)) writeFileSync(file, Buffer.from(bytes, 'base64'));
      truncateSync(w.path, whole.length - cut);
      let store: Store | undefined;
      try {
        store = new Store(w.path, false, undefined, 50);
        use(store, id);
      } catch (error) {
        met.add(name);
        refused(() => { throw error; }, 'DATABASE_DAMAGED', w.dir);
      } finally { store?.close(); }
    }
    for (const name of ['search', 'observe']) assert.ok(met.has(name), `${name}, ${cut} bytes less`);
  }
  for (const [operation, input] of [['search', {query: TEXT, limit: 5}], ['observe', {...observation, idempotency_key: 'late'}]] as const) {
    writeFileSync(w.path, whole.subarray(0, whole.length - size / 2));
    const run = cli(operation, w, input);
    assert.equal(run.status, 1, operation);
    const {error, detail} = JSON.parse(run.stderr);
    assert.equal(error, 'UNAVAILABLE');
    assertDetail(detail, 'DATABASE_DAMAGED', w.dir);
  }
});

// Review r3, P2-2 and SC-006 A3: what SQLite reports as a wrong statement (code 1) when what is wrong is the file.
// The message of the cause says that the case is the one meant.
function damaged(run: () => unknown, cause: RegExp, ...absent: string[]) {
  refused(() => {
    try { run(); } catch (error) {
      // Said or not, the error is SQLite's: the cause of the one thrown, or the error as it came.
      assert.match(String(((error as CortexError).cause as Error | undefined ?? error as Error).message), cause);
      throw error;
    }
  }, 'DATABASE_DAMAGED', ...absent);
}

// Makes every stored receipt something that is not JSON, without touching the structure of the file.
function spoilReceipts(path: string) {
  const bytes = readFileSync(path);
  let found = 0;
  for (let at = bytes.indexOf('{"record_id"'); at >= 0; at = bytes.indexOf('{"record_id"', at + 1)) {
    bytes[at] = 'x'.charCodeAt(0);
    found++;
  }
  assert.ok(found > 0, 'the database holds receipts');
  writeFileSync(path, bytes);
}

test('C2: a receipt that is no longer JSON is DATABASE_DAMAGED for a revocation, a batch and the command', t => {
  const w = workspace(t);
  const id = liveId(w.path);
  spoilReceipts(w.path);
  const before = readFileSync(w.path);
  const retire = {record_id: id, expected_version: 1, reason: 'synthetic', idempotency_key: 'late-r'};
  const store = new Store(w.path);
  t.after(() => store.close());
  damaged(() => store.execute(scope, 'revoke', retire), /^malformed JSON$/, w.dir);
  damaged(() => store.inBatch(scope, steps => {
    steps.retire({...retire, idempotency_key: 'late-b'});
    steps.watermark();
  }), /^malformed JSON$/, w.dir);
  const run = cli('revoke', w, retire);
  assert.equal(run.status, 1);
  // The ledger is written before the statement that fails, so the command warns about it in a line of its own.
  const {error, detail} = JSON.parse(run.stderr.trim().split('\n').at(-1)!);
  assert.equal(error, 'UNAVAILABLE');
  assertDetail(detail, 'DATABASE_DAMAGED', w.dir);
  assert.deepEqual(readFileSync(w.path), before);
});

test('C2: a receipt that is no longer JSON is DATABASE_DAMAGED when the open builds their index', t => {
  const w = workspace(t);
  const db = new DatabaseSync(w.path);
  db.exec('DROP INDEX receipts_record');
  db.close();
  spoilReceipts(w.path);
  damaged(() => open(w.path, false), /^malformed JSON$/, w.dir);
});

// The declaration of a text index is stored in the file: a few bytes of it changed, and SQLite reads another one.
for (const [from, to, operation, cause] of [
  ["'trigram", "'trigrzm", 'search', /^no such tokenizer: /],
  ['sensitive 0', 'sensitive 9', 'search', /^error in tokenizer constructor$/],
  ['contentless_delete', 'contentlees_delete', 'search', /^unrecognized option: /],
  ['_delete=1', '_delete=x', 'search', /^malformed contentless_delete=\.\.\. directive$/],
  ['_delete=1', '_delete=0', 'revoke', /^cannot DELETE from contentless fts5 table: fts_ns_1$/],
  ['UNINDEXED', 'UNINDEXEx', 'find', /^unrecognized column option: /],
  ['fts5(title', 'ftsx(title', 'find', /^no such module: /],
  ["='ascii'", "=a 'cii'", 'find', /^parse error in /],
] as const) {
  test(`C2: «${from}» read as «${to}» in the declaration of a text index is DATABASE_DAMAGED`, t => {
    const w = workspace(t);
    const id = liveId(w.path);
    const bytes = readFileSync(w.path);
    const at = bytes.indexOf(from);
    assert.ok(at >= 0, from);
    bytes.write(to, at);
    writeFileSync(w.path, bytes);
    const uses = [...READS, ...WRITES].find(([name]) => name === operation)!;
    damaged(() => {
      const store = new Store(w.path, false, undefined, 50);
      try { uses[1](store, id); } finally { store.close(); }
    }, cause, w.dir);
  });
}

test('C2: a header with a file format that SQLite does not know is DATABASE_DAMAGED, and the file is left', t => {
  const w = workspace(t);
  const bytes = readFileSync(w.path);
  bytes[47] = 9;
  writeFileSync(w.path, bytes);
  const before = held(w.dir);
  for (const [, readOnly] of MODES) damaged(() => open(w.path, readOnly), /^unsupported file format$/, w.dir);
  assert.deepEqual(held(w.dir), before);
});

// COND C7: a wrong statement is a fault of the program. SQLite gives it the same code 1, and it gets no detail.
test('C2: a statement that is wrong says nothing about the database', t => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec("CREATE TABLE t (a TEXT) STRICT; CREATE VIRTUAL TABLE i USING fts5(a)");
  for (const sql of [
    'SELEC a FROM t', "SELECT 'a", 'SELECT b FROM t', 'SELECT a FROM u', 'INSERT INTO t(b) VALUES(1)',
    'SELECT nothing(a) FROM t', "SELECT json_extract('{}', 'a')", "SELECT a FROM i WHERE i MATCH 'a\"'",
    "SELECT a FROM i WHERE i MATCH 'b : a'", "SELECT a FROM i WHERE i MATCH '('", 'BEGIN; BEGIN',
  ]) {
    let met: unknown;
    try { db.exec(sql); } catch (error) { met = error; }
    assert.equal((met as {errcode?: number} | undefined)?.errcode, 1, sql);
    assert.equal(new CortexError('UNAVAILABLE', undefined, met).detail, undefined, sql);
    assert.equal(databaseError(met), met, sql);
  }
});

// Review r1, P2-3.
test('C2: an open for restore that fails at the tables closes its connection and gives the restore lock back', t => {
  const w = workspace(t);
  const other = new DatabaseSync(w.path);
  t.after(() => other.close());
  other.exec('PRAGMA user_version = 0; BEGIN IMMEDIATE');
  let closed = 0;
  const {close} = DatabaseSync.prototype;
  const closing = t.mock.method(DatabaseSync.prototype, 'close', function (this: DatabaseSync) {
    if (this.location() !== null) closed++;
    close.call(this);
  });
  refused(() => open(w.path, false, {exclusive: true}), 'DATABASE_BUSY', w.dir);
  closing.mock.restore();
  assert.equal(closed, 1);
  assert.ok(!existsSync(w.path + '.restore-lock'));
});

test('C2: an UNAVAILABLE that carries the error of SQLite says which case it is; any other cause adds nothing', () => {
  const caused = (errcode: number) => new CortexError('UNAVAILABLE', undefined, Object.assign(new Error('raw'), {errcode}));
  // The extended codes keep the primary one in their low byte.
  for (const errcode of [5, 6, 5 | 1 << 8]) assert.match(caused(errcode).detail ?? '', /^DATABASE_BUSY: /);
  for (const errcode of [11, 26, 11 | 1 << 8]) assert.match(caused(errcode).detail ?? '', /^DATABASE_DAMAGED: /);
  assert.equal(caused(1).detail, undefined);
  // The text index gives the code of any wrong statement; only its message tells the damage.
  const index = (message: string, errcode = 1) => new CortexError('UNAVAILABLE', undefined, Object.assign(new Error(message), {errcode}));
  assert.match(index("invalid fts5 file format (found 0, expected 4 or 5) - run 'rebuild'").detail ?? '', /^DATABASE_DAMAGED: /);
  assert.equal(index('fts5: syntax error near "x"').detail, undefined);
  assert.equal(index('invalid fts5 file format', 13).detail, undefined);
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

// Review r1, P2-5: the README says not to put an older copy back, since it does not know what was withdrawn later.
test('C4: the advice puts restore first and a copy of the file only when nothing changed after it', t => {
  const w = workspace(t);
  const details = [];
  writeFileSync(w.path, `${TEXT} `.repeat(500));
  details.push(refused(() => open(w.path, false), 'DATABASE_DAMAGED'));
  truncateSync(w.path, 0);
  details.push(refused(() => open(w.path, false), 'DATABASE_EMPTIED'));
  unlinkSync(w.path);
  details.push(refused(() => open(w.path, false), 'DATABASE_MISSING'));
  for (const detail of details) {
    assert.match(detail, /[Rr]un restore with the latest export\. .*copy.* only if nothing was saved or withdrawn after it was made/);
  }
});
