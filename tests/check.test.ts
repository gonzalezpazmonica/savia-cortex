// SC-006 annex A5: `cortex check` says whether the memory is sound and which note gives trouble. Invented data only.
import { HANG_MS } from './support/hang.ts';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, rmSync, statSync, truncateSync, writeFileSync,
  writeSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test, type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import { runAgenda } from '../src/agenda.ts';
import * as checks from '../src/check.ts';
import { ruleFrom } from '../src/criteria.ts';
import { depends } from '../src/dependencies_cli.ts';
import { runResearch } from '../src/research.ts';
import { runSources } from '../src/sources.ts';
import { Store } from '../src/store.ts';

const NODE = ['--disable-warning=ExperimentalWarning', '--experimental-strip-types'];
const CLI = fileURLToPath(new URL('../src/cli.ts', import.meta.url));
const scope = {principal: 'synthetic', namespace: 'one'};
const MARKER = 'SYNTHETIC-TEXT';

type Problem = {code: string; record_id: string | null; action: string};
type Report = {healthy: boolean; notes: number | null; problem_count: number; problems: Problem[];
  repair?: {done: boolean; notes_receipts_and_ledger_unchanged?: boolean; reason?: string}};

// Three current notes and one retired, in a directory and with a state directory of their own.
function workspace(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'cortex-check-'));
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
  const save = (key: string) => (store.execute(scope, 'observe', {source_ref: `synthetic:${key}`,
    observed_at: '2026-12-27T00:00:00Z', text: `${MARKER} ${key} greenhouse`, idempotency_key: key}) as {record_id: string}).record_id;
  const [a, b, c, gone] = ['alpha', 'bravo', 'charlie', 'delta'].map(save);
  store.execute(scope, 'revoke', {record_id: gone, expected_version: 1, reason: 'synthetic', idempotency_key: 'r'});
  store.close();
  return {dir, home, path, scopePath, a, b, c, gone};
}
type Workspace = ReturnType<typeof workspace>;

const cortex = (w: Workspace, operation: string, flags: string[] = [], input?: unknown) => spawnSync(process.execPath,
  [...NODE, CLI, operation, w.scopePath, w.path, ...flags],
  {input: input === undefined ? '' : JSON.stringify(input), encoding: 'utf8', timeout: HANG_MS, killSignal: 'SIGKILL'});

function check(w: Workspace, ...flags: string[]): Report {
  const run = cortex(w, 'check', flags);
  assert.ok(run.stdout, run.stderr);
  const report = JSON.parse(run.stdout) as Report;
  assert.equal(run.status, report.healthy ? 0 : 1, run.stderr);
  assert.equal(report.healthy, report.problems.length === 0);
  // COND C1: a code, the identifier and what to do; no text of a note and no path.
  for (const problem of report.problems) assert.deepEqual(Object.keys(problem).sort(), ['action', 'code', 'record_id']);
  for (const absent of [MARKER, tmpdir(), 'store.db', 'greenhouse']) assert.ok(!run.stdout.includes(absent), run.stdout);
  return report;
}

// What an outside hand does to the file. The mark of the relevance index is put back, so that a case shows
// its own fault and not only that something else wrote.
function damage(w: Workspace, sql: string, ...params: Array<string | number | null>) {
  const db = new DatabaseSync(w.path);
  // The guards of SC-006 annex A4 refuse these states. A file that already held them, or a hand that drops
  // the guards, is what `check` is for.
  for (const guard of ['insert', 'update', 'delete']) db.exec(`DROP TRIGGER IF EXISTS guard_records_${guard}`);
  db.prepare(sql).run(...params);
  db.prepare('INSERT OR IGNORE INTO relevance_synced VALUES(?)').run(scope.namespace);
  db.close();
}
const rowid = (w: Workspace, id: string) => {
  const db = new DatabaseSync(w.path);
  const found = Number(db.prepare('SELECT rowid AS key FROM records WHERE id=?').get(id)!.key);
  db.close();
  return found;
};
const has = (report: Report, code: string, id: string | null) =>
  assert.ok(report.problems.some(problem => problem.code === code && problem.record_id === id),
    `${code} of ${id}: got ${JSON.stringify(report.problems.map(problem => [problem.code, problem.record_id]))}`);

// Every file under a directory, with its bytes.
const held = (dir: string) => readdirSync(dir, {recursive: true, withFileTypes: true}).filter(entry => entry.isFile())
  .map(entry => join(entry.parentPath, entry.name)).sort().map(file => [file, readFileSync(file).toString('base64')]);

// What C3 says must not move: everything but the indexes, and the ledger files.
function untouchable(w: Workspace) {
  const db = new DatabaseSync(w.path, {readOnly: true});
  const tables = ['records', 'receipts', 'proposal_outcomes', 'supersessions', 'cortex_meta', 'withdrawal_overrides']
    .map(table => db.prepare(`SELECT rowid, * FROM ${table} ORDER BY rowid`).all());
  db.close();
  return JSON.stringify([tables, held(w.dir).filter(([file]) => file.includes('.withdrawn'))]);
}

test('C2: a sound database has no problem, retired notes included, and check only reads', t => {
  const w = workspace(t);
  const before = held(w.dir);
  assert.deepEqual(check(w), {healthy: true, notes: 4, problem_count: 0, problems: []});
  assert.deepEqual(held(w.dir), before);
});

test('C2: a sound database stays without problems after claims, a withdrawal with what derives from it and a restore', t => {
  const w = workspace(t);
  let store = new Store(w.path);
  const claim = store.execute(scope, 'claim_add', {statement: 'synthetic claim', idempotency_key: 'claim',
    support: [{record_id: w.a, group: 'g'}, {record_id: w.b, derived_from: w.a}]}) as {claim_id: string};
  assert.ok(claim.claim_id);
  store.execute(scope, 'withdraw', {record_ids: [w.a], reason_record_id: w.c, idempotency_key: 'withdraw'});
  store.execute({...scope, namespace: 'two'}, 'observe', {source_ref: 'synthetic:other',
    observed_at: '2026-12-27T00:00:00Z', text: `${MARKER} other`, idempotency_key: 'other'});
  const bundle = store.execute(scope, 'export', {});
  store.close();
  assert.deepEqual(check(w), {healthy: true, notes: 4, problem_count: 0, problems: []});
  // The same notes restored over the ledger of the database that is kept apart.
  rmSync(w.path);
  store = new Store(w.path, false, undefined, undefined, {exclusive: true});
  process.env.CORTEX_WITHDRAWAL_WATERMARK = (bundle as {watermark: string}).watermark;
  t.after(() => { delete process.env.CORTEX_WITHDRAWAL_WATERMARK; });
  store.execute(scope, 'restore', bundle);
  store.close();
  assert.deepEqual(check(w), {healthy: true, notes: 4, problem_count: 0, problems: []});
});

test('C3: an index whose bytes are broken is said and built again', t => {
  const w = workspace(t);
  const db = new DatabaseSync(w.path);
  db.enableDefensive?.(false);
  db.exec('UPDATE fts_ns_1_data SET block=zeroblob(length(block)) WHERE id>10');
  db.close();
  const found = check(w);
  has(found, 'INDEX_DAMAGED', null);
  assert.doesNotMatch(found.problems.find(problem => problem.code === 'INDEX_DAMAGED')!.action, /another namespace/);
  const before = untouchable(w);
  assert.equal(check(w, '--repair-index').healthy, true);
  assert.equal(untouchable(w), before);
});

// SQLite words the same damage differently from one version to another, and from one fault to another.
for (const [name, sql] of [
  ['its size table is empty', 'DELETE FROM rel_ns_1_docsize'],
  ['its structure is zeros', 'UPDATE rel_ns_1_data SET block=zeroblob(length(block)) WHERE id=10'],
  ['its blocks are zeros', 'UPDATE rel_ns_1_data SET block=zeroblob(length(block)) WHERE id>10'],
] as const) {
  test(`C3: the relevance index is said to be broken, and built again, when ${name}`, t => {
    const w = workspace(t);
    const db = new DatabaseSync(w.path);
    db.enableDefensive?.(false);
    db.exec(sql);
    db.close();
    has(check(w), 'INDEX_DAMAGED', null);
    const before = untouchable(w);
    assert.equal(check(w, '--repair-index').healthy, true);
    assert.equal(untouchable(w), before);
  });
}

// What SQLite 3.49.1 (Node 22.16.0) and 3.51.3 (Node 22.23.2) said of a broken index.
test('C3: what each version of SQLite says of a broken index of Cortex is known, and nothing else is taken for one', () => {
  const {damagedIndex} = checks as {damagedIndex?: (line: string) => number | undefined};
  assert.ok(damagedIndex, 'src/check.ts says which index a line is about');
  for (const [line, number] of [
    ['malformed inverted index for FTS5 table main.fts_ns_1', 1],
    ['malformed inverted index for FTS5 table main.rel_ns_27', 27],
    ['fts5: corruption found reading blob 137438953473 from table "fts_ns_1"', 1],
    ['fts5: corruption found reading blob 10 from table "rel_ns_27"', 27],
    ['fts5: checksum mismatch for table "rel_ns_3"', 3],
  ] as const) assert.equal(damagedIndex(line), number, line);
  for (const line of [
    'malformed inverted index for FTS5 table main.records',
    'malformed inverted index for FTS5 table temp.fts_ns_1',
    'malformed inverted index for FTS5 table main.fts_ns_1x',
    'malformed inverted index for FTS5 table main.fts_ns_1\nTree 4 page 4: btreeInitPage() returns error code 11',
    'fts5: corruption found reading blob 10 from table "words"',
    'fts5: something not seen before about table "fts_ns_1"',
    'Tree 4 page 4: btreeInitPage() returns error code 11',
    'row 1 missing from index fts_ns_1',
    'NULL value in records.id',
    '',
  ]) assert.equal(damagedIndex(line), undefined, line);
});

// A page that is not of an index of Cortex and is broken too is still damage of the file. SQLite says the two at once.
test('C3: a broken index beside another broken page is a damaged file, and nothing is written', t => {
  const w = workspace(t);
  const db = new DatabaseSync(w.path);
  db.enableDefensive?.(false);
  db.exec('UPDATE rel_ns_1_data SET block=zeroblob(length(block)) WHERE id>10');
  const {rootpage} = db.prepare("SELECT rootpage FROM sqlite_schema WHERE type='index' AND tbl_name='receipts'").get() as {rootpage: number};
  const size = Number(db.prepare('PRAGMA page_size').get()!.page_size);
  db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
  db.close();
  const file = openSync(w.path, 'r+');
  writeSync(file, Buffer.alloc(size, 0xff), 0, size, (rootpage - 1) * size);
  closeSync(file);
  const reader = new DatabaseSync(w.path, {readOnly: true});
  const said = reader.prepare('PRAGMA quick_check').all().map(row => String(row.quick_check));
  reader.close();
  assert.match(said[0], /btreeInitPage/);
  assert.match(said.at(-1)!, /rel_ns_1/);
  const before = held(w.dir);
  assert.deepEqual(check(w).problems.map(problem => problem.code), ['DATABASE_DAMAGED']);
  const repaired = check(w, '--repair-index');
  assert.deepEqual(repaired.problems.map(problem => problem.code), ['DATABASE_DAMAGED']);
  assert.equal(repaired.repair?.done, false);
  assert.deepEqual(held(w.dir), before);
});

test('C3: a broken index of another namespace says to repair with the scope of that one', t => {
  const w = workspace(t);
  const other = {...scope, namespace: 'two'};
  const store = new Store(w.path);
  store.execute(other, 'observe', {source_ref: 'synthetic:other', observed_at: '2026-12-27T00:00:00Z',
    text: `${MARKER} other`, idempotency_key: 'other'});
  store.close();
  const db = new DatabaseSync(w.path);
  db.enableDefensive?.(false);
  db.exec('UPDATE fts_ns_2_data SET block=zeroblob(length(block)) WHERE id>10');
  db.close();
  // The repair of this scope cannot reach it.
  const report = check(w, '--repair-index');
  has(report, 'INDEX_DAMAGED', null);
  assert.match(report.problems[0].action, /another namespace.*--repair-index.*scope of each/);
  const otherScope = join(w.dir, 'other.json');
  writeFileSync(otherScope, JSON.stringify(other));
  assert.equal(check({...w, scopePath: otherScope}, '--repair-index').healthy, true);
  assert.equal(check(w).healthy, true);
});

for (const [name, sql, code] of [
  ['a current note without its text', 'UPDATE records SET text=NULL WHERE id=?', 'LIVE_NOTE_WITHOUT_TEXT'],
  ['a version that cannot be', 'UPDATE records SET version=7 WHERE id=?', 'NOTE_VERSION_IMPOSSIBLE'],
  ['an absurd date', "UPDATE records SET observed_at='9999-99-99T00:00:00.000Z' WHERE id=?", 'NOTE_DATE_INVALID'],
  ['another broken field', "UPDATE records SET source_ref='' WHERE id=?", 'NOTE_INVALID'],
] as const) {
  test(`C2: ${name} is named`, t => {
    const w = workspace(t);
    damage(w, sql, w.b);
    assert.equal(cortex(w, 'export', [], {}).status, 1, 'the copy refuses the whole namespace');
    const before = held(w.dir);
    const report = check(w);
    has(report, code, w.b);
    assert.deepEqual(report.problems.filter(problem => problem.record_id !== w.b), []);
    assert.deepEqual(held(w.dir), before);
  });
}

test('C2: a retired note that holds text is named', t => {
  const w = workspace(t);
  damage(w, 'UPDATE records SET text=? WHERE id=?', `${MARKER} back`, w.gone);
  has(check(w), 'RETIRED_NOTE_WITH_TEXT', w.gone);
});

// The rows of the store say retired with `withdrawn_at` or with the version: either one hides the note, so a
// text left under it is served by nothing and is still in the file.
test('C2: a note marked retired that keeps its version and its text is named, also after a repair', t => {
  const w = workspace(t);
  damage(w, "UPDATE records SET withdrawn_at='2026-12-27T00:00:00.000Z' WHERE id=?", w.b);
  has(check(w), 'RETIRED_NOTE_WITH_TEXT', w.b);
  const before = untouchable(w);
  const report = check(w, '--repair-index');
  assert.equal(report.healthy, false);
  assert.deepEqual(report.problems.map(problem => [problem.code, problem.record_id]), [['RETIRED_NOTE_WITH_TEXT', w.b]]);
  assert.equal(untouchable(w), before);
  // The copy does not carry that text and is not refused, so the answer does not say that it is.
  assert.equal(cortex(w, 'export', [], {}).status, 0);
  assert.doesNotMatch(report.problems[0].action, /is refused/);
});

test('C2: a note hidden only because what it derives from was withdrawn is not said to be retired with text', t => {
  const w = workspace(t);
  const store = new Store(w.path);
  store.execute(scope, 'claim_add', {statement: 'synthetic claim', idempotency_key: 'claim',
    support: [{record_id: w.a, group: 'g'}, {record_id: w.b, derived_from: w.a}]});
  store.close();
  damage(w, "UPDATE records SET version=2, text=NULL, withdrawn_at='2026-12-27T00:00:00.000Z' WHERE id=?", w.a);
  assert.deepEqual(check(w).problems.filter(problem => problem.record_id === w.b &&
    !problem.code.startsWith('RELEVANCE_INDEX_')), []);
});

// The copy writes a date without milliseconds in its full form, so it is not a broken note.
for (const column of ['observed_at', 'recorded_at', 'withdrawn_at']) {
  test(`C2: ${column} without milliseconds, which the copy takes, is not a problem`, t => {
    const w = workspace(t);
    damage(w, `UPDATE records SET ${column}='2026-12-27T00:00:00Z' WHERE id=?`, column === 'withdrawn_at' ? w.gone : w.b);
    assert.equal(cortex(w, 'export', [], {}).status, 0);
    assert.deepEqual(check(w), {healthy: true, notes: 4, problem_count: 0, problems: []});
  });
}

// A rowid past what a number of JavaScript holds, which the copy takes.
const HUGE = 'UPDATE records SET rowid=9223372036854775807 WHERE id=?';

test('C2: a note with an enormous rowid is checked and its index entries are built again', t => {
  const w = workspace(t);
  damage(w, HUGE, w.b);
  assert.equal(cortex(w, 'export', [], {}).status, 0);
  has(check(w), 'LITERAL_INDEX_ENTRY_MISSING', w.b);
  assert.deepEqual(check(w, '--repair-index'), {healthy: true, notes: 4, problem_count: 0, problems: [],
    repair: {done: true, notes_receipts_and_ledger_unchanged: true}});
});

test('C2: a broken note with an enormous rowid is named', t => {
  const w = workspace(t);
  damage(w, HUGE, w.b);
  damage(w, 'UPDATE records SET version=7 WHERE id=?', w.b);
  has(check(w), 'NOTE_VERSION_IMPOSSIBLE', w.b);
});

// A version past what a number of JavaScript holds must not leave the check without an answer.
for (const version of ['9007199254740992', '-9007199254740992', '9223372036854775807']) {
  test(`C2: a note with the version ${version} is named, also by the repair`, t => {
    const w = workspace(t);
    damage(w, `UPDATE records SET version=${version} WHERE id=?`, w.b);
    has(check(w), 'NOTE_VERSION_IMPOSSIBLE', w.b);
    const report = check(w, '--repair-index');
    has(report, 'NOTE_VERSION_IMPOSSIBLE', w.b);
    assert.equal(report.repair?.done, true);
  });
}

// The number of a namespace names its two index tables: one that Cortex does not take must be said, not stop the check.
for (const number of ['0', '-1', '9007199254740992', '9223372036854775807']) {
  test(`C2: a namespace with the number ${number} is said, and the repair writes nothing`, t => {
    const w = workspace(t);
    damage(w, `UPDATE namespaces SET id=${number} WHERE name=?`, scope.namespace);
    damage(w, 'UPDATE records SET version=7 WHERE id=?', w.b);
    const before = held(w.dir);
    const report = check(w);
    has(report, 'NAMESPACE_NUMBER_IMPOSSIBLE', null);
    // The notes are still looked at: what is wrong with one of them is said too.
    has(report, 'NOTE_VERSION_IMPOSSIBLE', w.b);
    const repaired = check(w, '--repair-index');
    has(repaired, 'NAMESPACE_NUMBER_IMPOSSIBLE', null);
    assert.equal(repaired.repair?.done, false);
    assert.deepEqual(held(w.dir), before);
  });
}

test('C2: a namespace with an impossible number and a broken index is still answered', t => {
  const w = workspace(t);
  const db = new DatabaseSync(w.path);
  db.enableDefensive?.(false);
  db.exec('UPDATE fts_ns_1_data SET block=zeroblob(length(block)) WHERE id>10');
  db.close();
  damage(w, 'UPDATE namespaces SET id=9223372036854775807 WHERE name=?', scope.namespace);
  const report = check(w);
  has(report, 'NAMESPACE_NUMBER_IMPOSSIBLE', null);
  has(report, 'INDEX_DAMAGED', null);
});

// With a rowid of 2^53 a clean check does not mean that saving works, and the guide must not let one think so.
test('C5: the guide says that saving can fail with an enormous rowid', t => {
  const w = workspace(t);
  damage(w, 'UPDATE records SET rowid=9007199254740992 WHERE id=?', w.b);
  assert.equal(check(w, '--repair-index').healthy, true);
  const saved = cortex(w, 'observe', [], {source_ref: 'synthetic:late', observed_at: '2026-12-27T00:00:00Z',
    text: `${MARKER} late`, idempotency_key: 'late'});
  assert.equal(saved.status, 1, saved.stdout);
  assert.equal(JSON.parse(saved.stderr.trim().split('\n').at(-1)!).error, 'UNAVAILABLE');
  assert.deepEqual(check(w), {healthy: true, notes: 4, problem_count: 0, problems: []});
  const guide = readFileSync(new URL('../docs/guides/check-memory.md', import.meta.url), 'utf8');
  assert.match(guide, /saving a note can fail too/);
});

test('C1: an identifier that is not one is not repeated', t => {
  const w = workspace(t);
  damage(w, 'UPDATE records SET id=?, version=7 WHERE id=?', `${MARKER} ${'x'.repeat(200)}`, w.b);
  has(check(w), 'NOTE_VERSION_IMPOSSIBLE', null);
});

for (const [index, table] of [['LITERAL', 'fts_ns_1'], ['RELEVANCE', 'rel_ns_1']] as const) {
  test(`C2: an entry missing from the ${index.toLowerCase()} index is named`, t => {
    const w = workspace(t);
    damage(w, `DELETE FROM ${table} WHERE rowid=?`, rowid(w, w.a));
    assert.deepEqual(check(w).problems.map(problem => [problem.code, problem.record_id]),
      [[`${index}_INDEX_ENTRY_MISSING`, w.a]]);
  });

  test(`C2: an entry too many in the ${index.toLowerCase()} index is named`, t => {
    const w = workspace(t);
    const key = rowid(w, w.gone);
    if (index === 'LITERAL') damage(w, `INSERT INTO ${table}(rowid, text) VALUES(?,?)`, key, 'extra words');
    else damage(w, `INSERT INTO ${table}(rowid, title, body, record_id) VALUES(?,?,?,?)`, key, 'extra', 'words', w.gone);
    assert.deepEqual(check(w).problems.map(problem => [problem.code, problem.record_id]),
      [[`${index}_INDEX_ENTRY_EXTRA`, w.gone]]);
  });
}

test('C2: a relevance entry with other words, and a lost mark, are said', t => {
  const w = workspace(t);
  damage(w, 'UPDATE rel_ns_1 SET body=? WHERE rowid=?', 'other', rowid(w, w.a));
  has(check(w), 'RELEVANCE_INDEX_ENTRY_DIFFERENT', w.a);
  const db = new DatabaseSync(w.path);
  db.exec('DELETE FROM relevance_synced');
  db.close();
  has(check(w), 'RELEVANCE_INDEX_OUT_OF_DATE', null);
});

for (const [name, cut] of [['a few bytes', (size: number) => size - 100], ['half', (size: number) => Math.floor(size / 2)]] as const) {
  test(`C2: a database cut by ${name} is said to be damaged, and the repair leaves it as it is`, t => {
    const w = workspace(t);
    truncateSync(w.path, cut(statSync(w.path).size));
    const before = held(w.dir);
    has(check(w), 'DATABASE_DAMAGED', null);
    const report = check(w, '--repair-index');
    has(report, 'DATABASE_DAMAGED', null);
    assert.equal(report.repair?.done, false);
    assert.deepEqual(held(w.dir), before);
  });
}

test('a receipt that can no longer be read is said', t => {
  const w = workspace(t);
  damage(w, 'DROP INDEX receipts_record');
  damage(w, "UPDATE receipts SET response='{cut' WHERE request_key='alpha'");
  has(check(w), 'RECEIPT_UNREADABLE', null);
});

test('C3: --repair-index rebuilds the indexes and nothing else', t => {
  const w = workspace(t);
  damage(w, 'DELETE FROM fts_ns_1 WHERE rowid=?', rowid(w, w.a));
  damage(w, 'DELETE FROM rel_ns_1');
  damage(w, 'INSERT INTO fts_ns_1(rowid, text) VALUES(?,?)', rowid(w, w.gone), 'extra words');
  const before = untouchable(w);
  const report = check(w, '--repair-index');
  assert.deepEqual(report, {healthy: true, notes: 4, problem_count: 0, problems: [],
    repair: {done: true, notes_receipts_and_ledger_unchanged: true}});
  assert.equal(untouchable(w), before);
  for (const operation of ['search', 'find']) {
    const run = cortex(w, operation, [], {query: 'greenhouse', limit: 10});
    assert.equal((JSON.parse(run.stdout) as {hits: unknown[]}).hits.length, 3, run.stderr);
  }
});

// A database without them is one that no command that writes has opened since claims exist.
test('C3: --repair-index works on a database that lacks the claim tables', t => {
  const w = workspace(t);
  const db = new DatabaseSync(w.path);
  db.exec('DROP TABLE claim_refs; DROP TABLE claims');
  db.close();
  const before = JSON.stringify(held(w.dir).filter(([file]) => file.includes('.withdrawn')));
  const report = check(w, '--repair-index');
  assert.deepEqual(report, {healthy: true, notes: 4, problem_count: 0, problems: [],
    repair: {done: true, notes_receipts_and_ledger_unchanged: true}});
  assert.equal(JSON.stringify(held(w.dir).filter(([file]) => file.includes('.withdrawn'))), before);
});

test('C3: what it cannot repair is said and stays', t => {
  const w = workspace(t);
  damage(w, 'UPDATE records SET version=7 WHERE id=?', w.b);
  const before = untouchable(w);
  const report = check(w, '--repair-index');
  has(report, 'NOTE_VERSION_IMPOSSIBLE', w.b);
  assert.equal(report.repair?.done, true);
  assert.equal(untouchable(w), before);
});

test('a current note without text can be retired, and the copy works again', t => {
  const w = workspace(t);
  damage(w, 'UPDATE records SET text=NULL WHERE id=?', w.b);
  assert.match(check(w).problems.find(problem => problem.code === 'LIVE_NOTE_WITHOUT_TEXT')!.action, /cortex revoke/);
  const run = cortex(w, 'revoke', [], {record_id: w.b, expected_version: 1, reason: 'synthetic', idempotency_key: 'fix'});
  assert.equal(run.status, 0, run.stderr);
  assert.equal(cortex(w, 'export', [], {}).status, 0);
  assert.equal(check(w).healthy, true);
});

test('after a write cut by a power failure, check says so and the repair undoes it', t => {
  const w = workspace(t);
  // A process that dies in the middle of a transaction that already reached the file.
  const writer = `const {DatabaseSync} = require('node:sqlite'); const db = new DatabaseSync(process.argv[1]);
    db.exec('PRAGMA cache_size=1; BEGIN IMMEDIATE; CREATE TABLE filler(x)');
    for (let i = 0; i < 200; i++) db.exec('INSERT INTO filler VALUES(randomblob(4000))');
    process.kill(process.pid, 'SIGKILL');`;
  spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', '-e', writer, w.path]);
  assert.ok(existsSync(w.path + '-journal'));
  has(check(w), 'INTERRUPTED_WRITE', null);
  assert.equal(check(w, '--repair-index').healthy, true);
});

test('a database that is not there is refused and not created', t => {
  const w = workspace(t);
  const other = {...w, path: join(w.home, 'none.db')};
  for (const flags of [[], ['--repair-index']]) {
    const run = cortex(other, 'check', flags);
    assert.equal(run.status, 1);
    assert.equal(JSON.parse(run.stderr).error, 'UNAVAILABLE');
    assert.ok(!existsSync(other.path));
  }
  assert.equal(cortex(w, 'check', ['--repair']).status, 2);
});

test('C4: no other command runs the check', () => {
  const src = fileURLToPath(new URL('../src/', import.meta.url));
  const users = readdirSync(src).filter(file => file.endsWith('.ts') && /['"]\.\/check\.ts['"]/.test(readFileSync(join(src, file), 'utf8')));
  assert.deepEqual(users, ['cli.ts']);
  assert.match(readFileSync(join(src, 'cli.ts'), 'utf8'), /if \(args\[0\] === 'check'\) return \(await import\('\.\/check\.ts'\)\)/);
});

// COND C4: the times the guide gives are those of a recorded series that can be repeated. No time is asserted on.
test('C4: scripts/measure_check.ts asks for a directory to work in', () => {
  const script = fileURLToPath(new URL('../scripts/measure_check.ts', import.meta.url));
  const run = spawnSync(process.execPath, [...NODE, script], {encoding: 'utf8', timeout: HANG_MS, killSignal: 'SIGKILL'});
  assert.equal(run.status, 2, run.stderr);
  assert.match(run.stderr, /^Usage: measure_check\.ts <workdir>/);
});

test('C4: scripts/measure_check.ts times check and the repair on as many invented notes as asked', t => {
  const dir = mkdtempSync(join(tmpdir(), 'cortex-measure-'));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  const script = fileURLToPath(new URL('../scripts/measure_check.ts', import.meta.url));
  const measure = (...flags: string[]) => spawnSync(process.execPath, [...NODE, script, dir, ...flags],
    {encoding: 'utf8', timeout: HANG_MS, killSignal: 'SIGKILL'});
  // What it cannot measure is refused, not measured as something else.
  for (const wrong of [['--notes', '0'], ['--repeat', '0'], ['--notes', 'many']]) assert.equal(measure(...wrong).status, 2, wrong.join(' '));
  assert.deepEqual(readdirSync(dir), [], 'a refusal creates nothing');
  const run = measure('--notes', '20', '--repeat', '2');
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /^20 notes, database [1-9]\d* bytes, /);
  for (const name of ['check', 'check --repair-index']) {
    const lines = run.stdout.split('\n').filter(line => line.startsWith(`${name} run `));
    assert.equal(lines.length, 2, run.stdout);
    for (const line of lines) assert.match(line, /, healthy true, notes 20$/);
    const [, median, min, max] = new RegExp(`^${name}: median ([\\d.]+) s, min ([\\d.]+) s, max ([\\d.]+) s$`, 'm').exec(run.stdout)!.map(Number);
    assert.ok(min > 0 && min <= median && median <= max, run.stdout);
  }
  assert.deepEqual(readdirSync(dir), [], 'it leaves nothing behind');
});

test('C4: the times of the guide are those of the recorded runs with 4000 notes', () => {
  const read = (path: string) => readFileSync(new URL(`../docs/${path}`, import.meta.url), 'utf8');
  const recorded = read('measurements/2026-12-28-tanda-m.md');
  // The runs of the two series: number, check, load, repair, load.
  const runs = [...recorded.matchAll(/^\| [1-5] \| ([\d.]+) s \| ([\d.]+) [\d. ]+\| ([\d.]+) s \| ([\d.]+) /gm)];
  assert.equal(runs.length, 10, 'the ten runs that were printed');
  const range = (columns: number[]) => {
    const all = runs.flatMap(run => columns.map(column => Number(run[column])));
    return [Math.min(...all), Math.max(...all)].map(Math.round);
  };
  const [[check, checkMax], [repair, repairMax], [load, loadMax]] = [range([1]), range([3]), range([2, 4])];
  const guide = read('guides/check-memory.md');
  assert.ok(guide.includes(`On 4000 invented notes a check took ${check} to ${checkMax} seconds and a repair ${repair} to ${repairMax} seconds`),
    `the guide says ${[check, checkMax, repair, repairMax]}`);
  // Times of a loaded machine are not read as those of an idle one.
  assert.ok(guide.includes(`load ${load} to ${loadMax} on 12 cores`), `the guide says how busy it was: ${[load, loadMax]}`);
  // And whoever reads them can take them again: the guide leads to the measures, and those name the script.
  assert.ok(guide.includes('](../measurements/2026-12-28-tanda-m.md)'));
  assert.match(recorded, /`scripts\/measure_check\.ts <workdir>`/);
});

// ── What the tables beside the notes speak of ──────────────────────────────

const LOST = '00000000-0000-4000-8000-000000000001';
test('what a table beside the notes says of something that is not there is named, and a sound one has no problem', t => {
  const inDays = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString();
  const scene = () => {
    const w = workspace(t);
    const store = new Store(w.path);
    const [first, second] = [`El molino inventado muele los martes. Tiene dos ruedas.`, `El molino inventado lo lleva una vecina. Los lunes descansa.`].map((text, i) =>
      (store.execute(scope, 'observe', {source_ref: 'synthetic:u', observed_at: '2026-12-27T00:00:00Z', text, idempotency_key: `u${i}`}) as {record_id: string}).record_id);
    const {record_id: union} = store.applyUnion(scope, 'card', {left: [first, second], batch_id: 'b', position: 0}, () => ({text: `El molino inventado muele los martes.\nLos lunes descansa.`,
      source_ref: 'synthetic:u', observed_at: '2026-12-27T00:00:00Z', sentences: [{record_id: first, sentence: 1, text: `El molino inventado muele los martes.`}, {record_id: second, sentence: 2, text: 'Los lunes descansa.'}]}), 'terminal');
    store.setAside(scope, 'set_aside', {record_id: w.c, expected_version: 1}, true);
    store.addCriterion(scope, 'criterion-1', ruleFrom({kind: 'repeated', action: 'keep_newest'}), 'terminal', null);
    const {agenda_id} = runAgenda(store, scope, 'add', {source_ref: 'synthetic:a', observed_at: '2026-12-27T00:00:00Z', text: `${MARKER} water the greenhouse`, type: 'intention',
      match: 'all', conditions: [{on: 'note_changed', record_id: w.a}], expires_at: inDays(20), idempotency_key: 'a'}) as {agenda_id: string};
    runResearch(store, scope, 'open', {question_record_id: w.b, idempotency_key: 'o'});
    const {source_id} = runSources(store, scope, 'register', {domain: 'd', resource: 'r', state: 'no_access', idempotency_key: 's'}) as {source_id: string};
    runSources(store, scope, 'link', {source_id, revision: 1, notes: [{record_id: w.a, expected_version: 1}], idempotency_key: 'l'});
    store.close();
    depends(w.path, scope, 'add', {dependent_id: w.a, condition_id: w.b});
    return {...w, union, agenda_id};
  };
  assert.deepEqual(check(scene()), {healthy: true, notes: 8, problem_count: 0, problems: []});
  const broken = (sql: string, code: string, id: string | ((w: ReturnType<typeof scene>) => string)) => {
    const w = scene();
    const db = new DatabaseSync(w.path);
    for (const {name} of db.prepare("SELECT name FROM sqlite_schema WHERE type='trigger' AND name LIKE 'guard_%'").all()) db.exec(`DROP TRIGGER ${name}`);
    db.exec(sql);
    db.close();
    has(check(w), code, typeof id === 'string' ? id : id(w));
  };
  for (const sql of [`UPDATE set_aside SET id='${LOST}', root='${LOST}'`, `UPDATE dependencies SET condition_id='${LOST}'`, `UPDATE source_notes SET record_id='${LOST}'`,
    `UPDATE agenda SET record_id='${LOST}'`, `UPDATE research SET question_id='${LOST}'`, `UPDATE union_sentences SET source_id='${LOST}' WHERE position=1`]) broken(sql, 'LINK_MISSING', LOST);
  broken('UPDATE union_sentences SET sentence=2 WHERE position=1', 'UNION_SENTENCES_WRONG', w => w.union);
  broken(`UPDATE criteria SET text='${MARKER}'`, 'CRITERION_INVALID', 'criterion-1');
});

test('a database made before those tables is checked without them', t => {
  const w = workspace(t);
  const db = new DatabaseSync(w.path);
  for (const {name} of db.prepare("SELECT name FROM sqlite_schema WHERE type='trigger' AND name LIKE 'guard_%'").all()) db.exec(`DROP TRIGGER ${name}`);
  for (const table of ['set_aside', 'union_sentences', 'criteria', 'dependencies', 'sources', 'source_revisions', 'source_notes', 'agenda', 'research']) db.exec(`DROP TABLE ${table}`);
  db.close();
  assert.equal(check(w).healthy, true);
});

// A problem without `action` tells the person that something is wrong and not what to do.
test('every code of the check says what to do and is in the guide', () => {
  const root = fileURLToPath(new URL('..', import.meta.url));
  const source = readFileSync(join(root, 'src/check.ts'), 'utf8');
  const table = /const ACTIONS = \{\n([^]*?)\n\};/.exec(source)![1]!;
  const known = [...table.matchAll(/^ {2}([A-Z][A-Z_0-9]+):/gm)].map(found => found[1]!);
  const given = [...source.matchAll(/problem\('([A-Z][A-Z_0-9]+)'/g)].map(found => found[1]!);
  assert.deepEqual(given.filter(code => !known.includes(code)), []);
  const guide = readFileSync(join(root, 'docs/guides/check-memory.md'), 'utf8').split('\n').filter(line => line.startsWith('|')).join('\n');
  // The row of the relevance index writes its first code whole and the others by their ending.
  const written = (code: string) => guide.includes(`\`${code}\``) ||
    code.startsWith('RELEVANCE_INDEX_ENTRY_') && guide.includes(`\`..._${code.split('_').at(-1)}\``);
  assert.deepEqual(known.filter(code => !written(code)), []);
});
