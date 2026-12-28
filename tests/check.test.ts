// SC-006 annex A5: `cortex check` says whether the memory is sound and which note gives trouble. Invented data only.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, truncateSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test, type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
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
  {input: input === undefined ? '' : JSON.stringify(input), encoding: 'utf8', timeout: 60_000, killSignal: 'SIGKILL'});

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

// COND C4: the times the guide gives are those of a run that can be repeated. No time is asserted on.
type Timing = {median_ms: number; min_ms: number; max_ms: number; cpu_median_ms: number};
type Measure = {notes: number; bytes: number; repeat: number; check: Timing; repair: Timing;
  cpus: number; load_before: number};

test('C4: scripts/measure_check.ts times check and the repair on as many invented notes as asked', t => {
  const dir = mkdtempSync(join(tmpdir(), 'cortex-measure-'));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  const script = fileURLToPath(new URL('../scripts/measure_check.ts', import.meta.url));
  const run = spawnSync(process.execPath, [...NODE, script, dir, '--notes', '20', '--repeat', '2'],
    {encoding: 'utf8', timeout: 60_000, killSignal: 'SIGKILL'});
  assert.equal(run.status, 0, run.stderr);
  const measured = JSON.parse(run.stdout) as Measure;
  assert.deepEqual([measured.notes, measured.bytes, measured.repeat], [20, 2048, 2]);
  for (const timing of [measured.check, measured.repair]) {
    assert.ok(timing.min_ms > 0 && timing.min_ms <= timing.median_ms && timing.median_ms <= timing.max_ms, run.stdout);
    assert.ok(timing.cpu_median_ms > 0, run.stdout);
  }
  assert.deepEqual(readdirSync(dir), [], 'it leaves nothing behind');
  // What it cannot measure is refused, not measured as something else.
  assert.equal(spawnSync(process.execPath, [...NODE, script, dir, '--notes', '0']).status, 2);
});

test('C4: the times of the guide are those of the recorded run with 4000 notes', () => {
  const guide = readFileSync(new URL('../docs/guides/check-memory.md', import.meta.url), 'utf8');
  assert.match(guide, /scripts\/measure_check\.ts <workdir> --notes 4000 --repeat 5/);
  const recorded = JSON.parse(/^\{"notes":4000,.*\}$/m.exec(guide)?.[0] ?? 'null') as Measure | null;
  assert.ok(recorded, 'the line that the run printed');
  assert.equal(recorded.repeat, 5);
  // Times of a loaded machine are not read as those of an idle one.
  assert.ok(guide.includes(`${recorded.cpus} processors`) &&
    guide.includes(`load of ${Math.round(recorded.load_before)}`), 'the guide says how busy the machine was');
  const seconds = (ms: number) => (ms / 1000).toFixed(1);
  for (const [what, timing] of [['a check', recorded.check], ['a repair', recorded.repair]] as const) {
    const said = `${what} took ${seconds(timing.median_ms)} seconds (${seconds(timing.min_ms)} to ${seconds(timing.max_ms)})`;
    assert.ok(guide.includes(said), `the guide says: ${said}`);
    const cpu = `${what.slice(2)} ${seconds(timing.cpu_median_ms)} seconds`;
    assert.ok(guide.includes(cpu), `the guide says the processor time: ${cpu}`);
  }
});
