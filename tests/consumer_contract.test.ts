// What programs that use Cortex rely on (docs/contracts/consumers.md). One test per promise of that page,
// under its number: a red test here means a consumer breaks on its next update.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test, type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import { ProposalStore } from '../src/proposal_store.ts';
import { Store } from '../src/store.ts';
import { consumer, FLAGS, type Run, type Step } from './support/consumer.ts';

const PAGE = fileURLToPath(new URL('../docs/contracts/consumers.md', import.meta.url));

const tested: string[] = [];
function promise(id: string, name: string, body: (t: TestContext) => void) {
  tested.push(id);
  test(`${id} ${name}`, body);
}

type Consumer = ReturnType<typeof consumer>;

const note = (key: string, text: string) =>
  ({source_ref: `fixture:${key}`, observed_at: '2026-12-25T12:00:00.000Z', text, idempotency_key: `fixture-${key}`});
const retirement = (record_id: string, key = record_id, expected_version = 1) =>
  ({record_id, expected_version, reason: 'invented reason', idempotency_key: `retire-${key}`});
const batchOf = (observe: unknown[] = [], retire: unknown[] = []) => ({schema_version: 1, observe, retire});

// The reply of a run that worked: exit 0 and one JSON value on one line.
function reply(done: Run) {
  assert.equal(done.status, 0, done.stderr);
  assert.match(done.stdout, /^[^\n]+\n$/);
  return JSON.parse(done.stdout);
}
// The line of the page for a promise: what a consumer reads, held to what the test shows.
const said = (id: string) => readFileSync(PAGE, 'utf8').split('\n').find(line => line.startsWith(`- **${id}**`)) ?? '';
const lines = (done: Run) => done.stderr.split('\n').filter(Boolean).map(line => JSON.parse(line));
// The code of a run that was refused: exit 1, nothing on stdout, one JSON line on stderr.
function refusal(done: Run): string {
  assert.equal(done.status, 1, done.stderr);
  assert.equal(done.stdout, '');
  assert.equal(lines(done).length, 1, done.stderr);
  return lines(done)[0].error;
}

const save = (c: Consumer, ...notes: unknown[]) =>
  reply(c.cli('batch', batchOf(notes))).observe.map((row: {record_id: string}) => row.record_id) as string[];
const retire = (c: Consumer, id: string) => reply(c.cli('batch', batchOf([], [retirement(id)])));
const hits = (answer: {hits: {record_id: string}[]}) => answer.hits.map(hit => hit.record_id);
const found = (c: Consumer, query: string, db?: string) => hits(reply(c.cli('search', {query, limit: 50}, {}, db)));
const read = (c: Consumer, steps: Step[]) => reply(c.modules('run', steps));
const get = (c: Consumer, id: string) => read(c, [['get', {record_id: id}]])[0];
const fields = (value: object) => Object.keys(value).sort();

const HIT = ['observed_at', 'record_id', 'source_ref', 'version'];
const RECORD = ['entered_via', 'id', 'kind', 'observed_at', 'principal', 'project', 'recorded_at', 'source_ref', 'text',
  'version', 'withdrawn_at'];
const GOT = ['observed_at', 'record_id', 'recorded_at', 'source_ref', 'text', 'version', 'withdrawn_at'];
const BUNDLE = ['departures', 'history', 'history_left_out', 'namespace', 'record_hashes', 'records', 'schema_version',
  'sha256', 'watermark', 'withdrawal_hashes', 'withdrawals'];
const INSTANT = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/;
const WATERMARK = /^\d+:[0-9a-f]{64}$/;

// An export, and the lines a consumer keeps to restore it: the bundle written again, compactly.
function exported(c: Consumer) {
  const bundle = reply(c.cli('export', {}));
  return {bundle, text: JSON.stringify(bundle) + '\n', env: {CORTEX_WITHDRAWAL_WATERMARK: bundle.watermark as string}};
}
// The files of the database gone, its withdrawal ledger kept: what a consumer does before a restore.
function drop(c: Consumer) {
  for (const suffix of ['', '-journal', '-wal', '-shm']) rmSync(c.database + suffix, {force: true});
}
// An older copy of the database put back beside the ledger of today.
function older(c: Consumer): {kept: string; gone: string} {
  const [kept, gone] = save(c, note('kept', 'alpha stays'), note('gone', 'alpha goes'));
  copyFileSync(c.database, join(c.dir, 'old.sqlite'));
  retire(c, gone);
  copyFileSync(join(c.dir, 'old.sqlite'), c.database);
  return {kept, gone};
}

// ── A consumer by command line ─────────────────────────────────────────────

promise('P01', 'the command line runs from src/cli.ts with a small environment and the two-field scope', t => {
  const c = consumer(t);
  const done = c.cli('batch', batchOf([note('one', 'alpha')]));
  reply(done);
  assert.equal(done.stderr, '');
  assert.ok(statSync(c.database).isFile());
  // The command of the page, copied as it is, keeps stderr to the JSON lines of P20 and P21.
  const written = /`node ((?:--\S+ )+)src\/cli\.ts /.exec(said('P01'))?.[1].trim().split(' ') ?? [];
  assert.deepEqual(written.toSorted(), FLAGS.toSorted(), 'the options of the page are not those of these tests');
  const plain = c.asWritten(written, 'search', {query: 'alpha', limit: 1});
  reply(plain);
  assert.equal(plain.stderr, '');
  assert.match(said('P01'), /not JSON/);
  // CORTEX_STATE_DIR chooses where the key and the copy of the ledger go.
  const [id] = save(c, note('two', 'alpha two'));
  retire(c, id);
  assert.ok(statSync(join(c.dir, 'state', 'withdrawal.key')).isFile());
  assert.ok(statSync(join(c.dir, 'state', 'withdrawn')).isDirectory());
  assert.equal(existsSync(join(c.dir, '.local')), false);
  // Inside the `node --test` of the consumer that folder has to be chosen: the default one is refused, with the
  // reason in a line that is not JSON.
  const inTest = {NODE_TEST_CONTEXT: 'child-v8'};
  reply(c.cli('search', {query: 'alpha', limit: 1}, inTest));
  const refused = c.cli('search', {query: 'alpha', limit: 1}, {...inTest, CORTEX_STATE_DIR: ''});
  assert.deepEqual([refused.status, refused.stdout], [1, '']);
  const [why, error] = refused.stderr.trim().split('\n');
  assert.match(why, /^CORTEX_STATE_DIR is not set to a temporary directory.* Set it to one/);
  assert.deepEqual(JSON.parse(error), {error: 'UNAVAILABLE'});
  assert.equal(existsSync(join(c.dir, '.local')), false);
  assert.match(said('P01'), /`node --test`.*`CORTEX_STATE_DIR`.*`UNAVAILABLE`/);
  // A scope may run out: before that it works, after that every command is refused (P21).
  writeFileSync(c.scope, JSON.stringify({principal: 'fixture-consumer', namespace: 'fixture',
    expires_at: '2999-01-01T00:00:00Z'}));
  reply(c.cli('search', {query: 'alpha', limit: 1}));
  writeFileSync(c.scope, JSON.stringify({principal: 'fixture-consumer', namespace: 'fixture',
    expires_at: '2000-01-01T00:00:00Z'}));
  assert.equal(refusal(c.cli('search', {query: 'alpha', limit: 1})), 'IDENTITY_EXPIRED');
  assert.match(said('P01'), /`CORTEX_STATE_DIR`/);
  assert.match(said('P01'), /`expires_at`.*`IDENTITY_EXPIRED`/);
});

promise('P02', 'batch: its input, and one row per item in the order asked', t => {
  const c = consumer(t);
  const [old] = save(c, note('old', 'alpha old'));
  const answer = reply(c.cli('batch', batchOf([note('a', 'alpha a'), note('b', 'alpha b')], [retirement(old)])));
  assert.deepEqual(fields(answer), ['observe', 'retire', 'watermark']);
  assert.match(answer.watermark, WATERMARK);
  for (const row of [...answer.observe, ...answer.retire]) {
    assert.deepEqual(fields(row), ['receipt', 'record_id', 'replayed', 'state', 'version']);
    assert.ok(typeof row.receipt === 'string' && row.receipt);
    assert.equal(row.replayed, false);
  }
  assert.deepEqual(answer.observe.map((row: {state: string}) => row.state), ['active', 'active']);
  assert.deepEqual(answer.observe.map((row: {record_id: string}) => get(c, row.record_id).text), ['alpha a', 'alpha b']);
  assert.deepEqual([answer.retire[0].record_id, answer.retire[0].state], [old, 'withdrawn']);
  for (const row of [...answer.observe, ...answer.retire]) assert.equal(row.version, get(c, row.record_id).version);
  // One note for several: they leave with it, and the reply gives the code to keep.
  const [a, b] = answer.observe.map((row: {record_id: string}) => row.record_id);
  const linked = reply(c.cli('batch', batchOf([{...note('ab', 'alpha a and b'), reason_code: 'duplicate',
    replaces: [a, b].map(record_id => ({record_id, expected_version: 1}))}])));
  assert.match(linked.watermark, WATERMARK);
  assert.deepEqual(found(c, 'alpha'), [linked.observe[0].record_id]);
  assert.equal(refusal(c.cli('batch', batchOf([], [{...retirement(linked.observe[0].record_id), reason_code: 'because'}]))), 'INVALID_INPUT');
  assert.match(said('P02'), /`wrong`, `outdated`, `duplicate`, `private` or `other`/);
  // Of a list, a note that derives from another of it is erased and not kept; only the module makes such notes.
  const [origin, derived] = save(c, note('origin', 'beta origin'), note('derived', 'beta derived'));
  const before = process.env.CORTEX_STATE_DIR;
  t.after(() => { process.env.CORTEX_STATE_DIR = before; });
  process.env.CORTEX_STATE_DIR = join(c.dir, 'state');
  const store = new Store(c.database);
  try {
    store.execute({principal: 'fixture-consumer', namespace: 'fixture'}, 'claim_add', {idempotency_key: 'k', statement: 'beta',
      support: [{record_id: origin, group: 'g'}, {record_id: derived, derived_from: origin}]});
  } finally { store.close(); }
  reply(c.cli('batch', batchOf([{...note('both', 'beta both'),
    replaces: [origin, derived].map(record_id => ({record_id, expected_version: 1}))}])));
  const answered = reply(c.cli('read', {schema_version: 1, steps: [{op: 'get', record_ids: [origin, derived]}]})).steps[0].records;
  assert.deepEqual(answered.map((row: {status: string}) => row.status), ['replaced', 'withdrawn']);
  const {history} = reply(c.cli('export', {history: true}));
  assert.ok(history.some((row: {record_id: string}) => row.record_id === origin));
  assert.ok(!history.some((row: {record_id: string}) => row.record_id === derived));
  const bytes = readFileSync(c.database);
  assert.deepEqual(['beta origin', 'beta derived'].map(text => bytes.includes(text)), [true, false]);
  assert.match(said('P02'), /derives from another of the list.*is erased.*`withdrawn`/);
});

promise('P03', 'batch: the same request again gives the same receipts and saves nothing more', t => {
  const c = consumer(t);
  const request = batchOf([note('one', 'alpha once')]);
  const first = reply(c.cli('batch', request)).observe[0];
  const again = reply(c.cli('batch', request)).observe[0];
  assert.deepEqual(again, {...first, replayed: true});
  assert.deepEqual(found(c, 'alpha once'), [first.record_id]);
});

promise('P04', 'batch: each refusal has its code and applies nothing', t => {
  const c = consumer(t);
  const [live, gone] = save(c, note('live', 'alpha live'), note('gone', 'alpha gone'));
  retire(c, gone);
  const fresh = note('fresh', 'alpha fresh');
  const cases: Array<[string, unknown]> = [
    ['INVALID_INPUT', batchOf([fresh, {...note('empty', 'x'), text: ''}])],
    ['WITHDRAWN_BEFORE', batchOf([fresh, note('back', 'alpha gone')])],
    ['NOT_FOUND', batchOf([fresh], [retirement('no-such-record')])],
    ['STALE_VERSION', batchOf([fresh], [retirement(live, 'stale', 2)])],
    ['CONFLICT', batchOf([fresh, {...note('live', 'alpha other'), idempotency_key: 'fixture-live'}])],
    ['ALREADY_REVOKED', batchOf([fresh], [retirement(gone, 'twice', 2)])],
  ];
  for (const [code, request] of cases) {
    assert.equal(refusal(c.cli('batch', request)), code);
    assert.deepEqual(found(c, 'alpha'), [live], code);
  }
});

promise('P05', 'batch takes ten notes and a retirement, 64 KiB of text and 1024 bytes of source and reason', t => {
  const c = consumer(t);
  const [old] = save(c, note('old', 'alpha old'));
  const big = {...note('big', 'x'.repeat(65536)), source_ref: 's'.repeat(1024)};
  const nine = Array.from({length: 9}, (_, i) => note(`n${i}`, `alpha ${i}`));
  const answer = reply(c.cli('batch', batchOf([big, ...nine], [{...retirement(old), reason: 'r'.repeat(1024)}])));
  assert.equal(answer.observe.length, 10);
  assert.equal(answer.retire.length, 1);
  assert.equal(get(c, answer.observe[0].record_id).text.length, 65536);
});

promise('P06', 'observe: its input, and a record that reads back exactly as sent', t => {
  const c = consumer(t);
  const sent = {idempotency_key: 'fixture-key', source_ref: 'fixture:ñ-1', observed_at: '2026-12-25T12:00:00.000Z',
    text: 'alpha «ñ» "quoted" 🙂'};
  const saved = reply(c.cli('observe', sent));
  assert.ok(typeof saved.record_id === 'string' && saved.record_id);
  const got = get(c, saved.record_id);
  assert.deepEqual([got.text, got.source_ref, got.observed_at], [sent.text, sent.source_ref, sent.observed_at]);
  assert.match(got.recorded_at, INSTANT);
  // Without milliseconds it is accepted too.
  const short = reply(c.cli('observe',
    {...sent, idempotency_key: 'fixture-short', observed_at: '2026-12-25T12:00:00Z'}));
  assert.equal(get(c, short.record_id).observed_at, sent.observed_at);
  const labelled = {...sent, idempotency_key: 'fixture-labels', text: 'alpha labelled', kind: 'decision', project: 'harbour'};
  const {record_id} = reply(c.cli('observe', labelled));
  const kept = exported(c).bundle.records.find((record: {id: string}) => record.id === record_id);
  assert.deepEqual([kept.kind, kept.project], ['decision', 'harbour']);
  // They filter `search` and `find` (P15, P18).
  const three = {query: 'alpha', limit: 10};
  assert.equal(hits(reply(c.cli('search', three))).length, 3);
  for (const command of ['search', 'find']) {
    assert.deepEqual(hits(reply(c.cli(command, {...three, project: 'harbour'}))), [record_id]);
    assert.deepEqual(hits(reply(c.cli(command, {...three, project: 'other'}))), []);
  }
  assert.equal(refusal(c.cli('observe', {...sent, idempotency_key: 'fixture-other', colour: 'red'})), 'INVALID_INPUT');
  assert.equal(refusal(c.cli('observe', {...labelled, idempotency_key: 'fixture-long', kind: 'k'.repeat(129)})), 'INVALID_INPUT');
});

promise('P07', 'export: schema_version 4, records, watermark and a sha256 over the rest as written', t => {
  const c = consumer(t);
  const [live, gone] = save(c, note('live', 'alpha «ñ» 🙂'), note('gone', 'alpha gone'));
  retire(c, gone);
  const {bundle} = exported(c);
  assert.deepEqual(fields(bundle), BUNDLE);
  assert.equal(bundle.schema_version, 4);
  assert.match(bundle.watermark, WATERMARK);
  const {sha256, ...rest} = bundle;
  assert.equal(sha256, createHash('sha256').update(JSON.stringify(rest)).digest('hex'));
  assert.equal(bundle.records.length, 2);
  const byId = new Map<string, any>(bundle.records.map((record: {id: string}) => [record.id, record]));
  for (const record of bundle.records) {
    assert.deepEqual(fields(record), RECORD);
    assert.match(record.recorded_at, INSTANT);
  }
  assert.deepEqual([byId.get(live).version, byId.get(live).text], [1, 'alpha «ñ» 🙂']);
  assert.deepEqual([byId.get(gone).version, byId.get(gone).text], [2, null]);
  assert.deepEqual([byId.get(live).kind, byId.get(live).project, byId.get(live).entered_via], [null, null, 'direct']);
});

promise('P08', 'export over the backup limit fails with LIMIT_EXCEEDED', t => {
  const c = consumer(t);
  for (const half of [0, 1]) {
    save(c, ...Array.from({length: 70}, (_, i) => note(`${half}-${i}`, `${half} ${i} `.padEnd(65536, 'x'))));
  }
  assert.equal(refusal(c.cli('export', {})), 'LIMIT_EXCEEDED');
});

promise('P09', 'restore: the bundle and its watermark bring the notes back, and not what was withdrawn since', t => {
  const c = consumer(t);
  const [live, gone] = save(c, note('live', 'alpha live'), note('gone', 'alpha gone'));
  const copy = exported(c);
  retire(c, gone);
  drop(c);
  const answer = c.cli('restore', copy.text, copy.env);
  assert.equal(answer.status, 0, answer.stderr);
  assert.deepEqual(found(c, 'alpha'), [live]);
});

promise('P10', 'restore fails on a database that holds data and leaves it as it was', t => {
  const c = consumer(t);
  save(c, note('one', 'alpha one'));
  const copy = exported(c);
  const [later] = save(c, note('two', 'alpha two'));
  assert.equal(refusal(c.cli('restore', copy.text, copy.env)), 'TARGET_NOT_EMPTY');
  assert.ok(found(c, 'alpha').includes(later));
});

promise('P11', 'restore fails without a watermark and writes no record', t => {
  const c = consumer(t);
  save(c, note('one', 'alpha one'));
  const copy = exported(c);
  assert.equal(refusal(c.cli('restore', copy.text)), 'TARGET_NOT_EMPTY');
  drop(c);
  assert.equal(refusal(c.cli('restore', copy.text)), 'UNAVAILABLE');
  assert.deepEqual(found(c, 'alpha'), []);
});

promise('P12', 'status: the capacity of the backups under backup.state', t => {
  const c = consumer(t);
  save(c, note('one', 'alpha'));
  const answer = reply(c.cli('status', {}));
  assert.deepEqual(fields(answer), ['backup']);
  assert.equal(answer.backup.state, 'ok');
  // The other two states, by their names: a consumer warns when the state is not `ok`.
  const big = (from: number, count: number) =>
    save(c, ...Array.from({length: count}, (_, i) => note(`big-${from + i}`, `${from + i} `.padEnd(65536, 'x'))));
  big(0, 70);
  big(70, 40);
  assert.equal(reply(c.cli('status', {})).backup.state, 'near_limit');
  big(110, 30);
  assert.equal(reply(c.cli('status', {})).backup.state, 'over_limit');
});

promise('P13', 'status does not create a database that is not there', t => {
  const c = consumer(t);
  assert.equal(refusal(c.cli('status', {})), 'UNAVAILABLE');
  assert.equal(existsSync(c.database), false);
});

promise('P14', 'a first search creates the database', t => {
  const c = consumer(t);
  assert.deepEqual(reply(c.cli('search', {query: 'init', limit: 1})), {hits: [], truncated: false});
  assert.ok(statSync(c.database).isFile());
  assert.equal(reply(c.cli('status', {})).backup.state, 'ok');
});

promise('P15', 'search: query and limit in, references and truncated out', t => {
  const c = consumer(t);
  save(c, note('a', 'alpha a'), note('b', 'alpha b'));
  const answer = reply(c.cli('search', {query: 'alpha', limit: 1}));
  assert.deepEqual(fields(answer), ['hits', 'truncated']);
  assert.equal(answer.truncated, true);
  assert.deepEqual(answer.hits.map(fields), [HIT]);
});

promise('P16', 'search gives the latest saved first', t => {
  const c = consumer(t);
  const ids = ['one', 'two', 'three', 'four', 'five'].map(key => reply(c.cli('observe', note(key, `alpha ${key}`))).record_id);
  assert.deepEqual(found(c, 'alpha'), [...ids].reverse());
  assert.deepEqual(hits(reply(c.cli('search', {query: 'alpha', limit: 2}))), [ids[4], ids[3]]);
});

promise('P17', 'search matches the query as one contiguous string, punctuation included', t => {
  const c = consumer(t);
  const [tagged] = save(c, note('tagged', '[project:fixture] [decision] alpha'),
    note('loose', 'project fixture decision [decision] [project:fixture]'));
  assert.deepEqual(found(c, '[project:fixture] [decision]'), [tagged]);
});

promise('P18', 'find: up to fourteen words in; references, matched terms and truncated out', t => {
  const c = consumer(t);
  const words = 'amber basalt cedar delta ember fjord garnet harbor indigo juniper kelp lagoon marble nectar';
  const [id] = save(c, note('words', words));
  const answer = reply(c.cli('find', {query: words, limit: 10}));
  assert.deepEqual(hits(answer), [id]);
  assert.equal(answer.truncated, false);
  assert.deepEqual(fields(answer.hits[0]), [...HIT, 'matched_terms'].sort());
});

promise('P19', 'what was withdrawn is in no search, and keeps its row without the text', t => {
  const c = consumer(t);
  const [gone] = save(c, note('gone', 'amber basalt cedar'));
  retire(c, gone);
  assert.deepEqual(found(c, 'amber basalt'), []);
  assert.deepEqual(hits(reply(c.cli('find', {query: 'amber basalt cedar', limit: 10}))), []);
  const got = get(c, gone);
  assert.deepEqual([got.version, got.text], [2, null]);
  assert.match(got.withdrawn_at, INSTANT);
});

promise('P20', 'a warning is one JSON line on stderr, beside a reply that worked', t => {
  const c = consumer(t);
  const {kept} = older(c);
  const done = c.cli('search', {query: 'alpha', limit: 10});
  assert.deepEqual(hits(reply(done)), [kept]);
  assert.deepEqual(lines(done).map(line => line.warning), ['WITHDRAWN_BY_LEDGER']);
  assert.match(done.stderr, /^[^\n]+\n$/);
  assert.match(said('P20'), /refused command/);
});

promise('P21', 'a failure is a code on one JSON line of stderr, exit 1, nothing on stdout; bad usage exits 2', t => {
  const c = consumer(t);
  assert.equal(refusal(c.cli('search', 'not json')), 'INVALID_INPUT');
  assert.equal(refusal(c.cli('search', {query: 'alpha', limit: 0})), 'INVALID_INPUT');
  writeFileSync(c.database, 'not a database '.repeat(100), {mode: 0o600});
  assert.equal(refusal(c.cli('search', {query: 'alpha', limit: 1})), 'UNAVAILABLE');
  writeFileSync(c.scope, JSON.stringify({principal: 'p', namespace: 'n', expires_at: '2000-01-01T00:00:00Z'}));
  assert.equal(refusal(c.cli('search', {query: 'alpha', limit: 1})), 'IDENTITY_EXPIRED');
  const usage = c.cli('no-such-command', {});
  assert.equal(usage.status, 2);
  assert.equal(usage.stdout, '');
  for (const args of [['search', c.scope], ['search'], []]) {
    const missing = c.bare(args);
    assert.deepEqual([missing.status, missing.stdout], [2, ''], args.join(' '));
  }
  // On an older copy of the database a refusal has its warning first, and still exactly one error.
  const old = consumer(t);
  const {kept} = older(old);
  const cases: Array<[string, unknown]> = [
    ['STALE_VERSION', batchOf([note('fresh', 'alpha fresh')], [retirement(kept, 'stale', 2)])],
    ['WITHDRAWN_BEFORE', batchOf([note('fresh', 'alpha fresh'), note('back', 'alpha goes')])],
  ];
  for (const [code, request] of cases) {
    const done = old.cli('batch', request);
    assert.deepEqual([done.status, done.stdout], [1, ''], done.stderr);
    assert.deepEqual(lines(done).map(line => line.warning ?? line.error), ['WITHDRAWN_BY_LEDGER', code]);
    assert.deepEqual(found(old, 'alpha'), [kept], code);
  }
  assert.match(said('P21'), /after any warning lines/);
  // The one failure that replies too: the copy is applied and the pending proposals are not ended,
  // here because the database their store belongs to is gone.
  const lost = consumer(t);
  const [id] = save(lost, note('one', 'alpha one'));
  const other = join(lost.dir, 'other.sqlite');
  reply(lost.cli('search', {query: 'init', limit: 1}, {}, other));
  const proposals = join(lost.dir, 'proposals.sqlite');
  new ProposalStore(proposals, {mainPath: other}).close();
  const copy = exported(lost);
  drop(lost);
  rmSync(other);
  const applied = lost.cli('restore', copy.text, {...copy.env, CORTEX_PROPOSALS_DB: proposals});
  assert.equal(applied.status, 1, applied.stderr);
  assert.match(applied.stdout, /^[^\n]+\n$/);
  assert.deepEqual(lines(applied).map(line => line.error), ['UNAVAILABLE']);
  assert.deepEqual(found(lost, 'alpha'), [id]);
  assert.match(said('P21'), /`restore`.*`CORTEX_PROPOSALS_DB`.*stdout.*records are restored/);
});

promise('P22', 'the withdrawal ledger is the file <database>.withdrawn', t => {
  const c = consumer(t);
  const [gone] = save(c, note('gone', 'alpha gone'));
  retire(c, gone);
  assert.ok(existsSync(c.database + '.withdrawn'), 'no ledger beside the database');
  assert.ok(readFileSync(c.database + '.withdrawn', 'utf8').includes(gone));
});

// ── A consumer that imports modules (transitional) ─────────────────────────

promise('P23', 'loadIdentity gives the scope and isExpired says whether it has run out', t => {
  const c = consumer(t);
  assert.deepEqual(reply(c.modules('identity', {})),
    {scope: {principal: 'fixture-consumer', namespace: 'fixture'}, expired: false});
  writeFileSync(c.scope, JSON.stringify({principal: 'p', namespace: 'n', expires_at: '2000-01-01T00:00:00Z'}));
  assert.equal(reply(c.modules('identity', {})).expired, true);
});

promise('P24', 'a Store opened read-only neither creates a database nor writes in one', t => {
  const c = consumer(t);
  const search: Step[] = [['search', {query: 'alpha', limit: 1}]];
  // The codes of these two refusals are the ones of SQLite, so only the refusal is promised.
  refusal(c.modules('run', search));
  assert.equal(existsSync(c.database), false);
  save(c, note('one', 'alpha'));
  const before = readFileSync(c.database);
  read(c, search);
  refusal(c.modules('run', [['observe', note('two', 'alpha two')]]));
  assert.deepEqual(readFileSync(c.database), before);
});

promise('P25', 'execute get: the seven fields of a record, and NOT_FOUND for one that is not there', t => {
  const c = consumer(t);
  const [id] = save(c, note('one', 'alpha'));
  const got = get(c, id);
  assert.deepEqual(fields(got), GOT);
  assert.deepEqual([got.record_id, got.version, got.text, got.withdrawn_at], [id, 1, 'alpha', null]);
  assert.equal(refusal(c.modules('run', [['get', {record_id: 'no-such-record'}]])), 'NOT_FOUND');
});

promise('P26', 'execute search: hits and truncated, the latest first', t => {
  const c = consumer(t);
  const [first] = save(c, note('one', 'alpha one'));
  const [second] = save(c, note('two', 'alpha two'));
  const [answer] = read(c, [['search', {query: 'alpha', limit: 5}]]);
  assert.deepEqual(fields(answer), ['hits', 'truncated']);
  assert.deepEqual(hits(answer), [second, first]);
  assert.deepEqual(answer.hits.map(fields), [HIT, HIT]);
});

promise('P27', 'execute find on a read-only store: the same references', t => {
  const c = consumer(t);
  const [id] = save(c, note('one', 'amber basalt cedar'));
  const [answer] = read(c, [['find', {query: 'amber basalt', limit: 5}]]);
  assert.deepEqual(hits(answer), [id]);
  assert.equal(answer.truncated, false);
});

promise('P28', 'execute status: the capacity of the backups under backup.state', t => {
  const c = consumer(t);
  save(c, note('one', 'alpha'));
  const [answer] = read(c, [['status', {}]]);
  assert.equal(answer.backup.state, 'ok');
});

promise('P29', 'readBudget reads the two CORTEX_MCP_ variables and execute obeys what it gives', t => {
  const c = consumer(t);
  assert.deepEqual(reply(c.modules('budget', {}, {CORTEX_MCP_DEADLINE_MS: '1234', CORTEX_MCP_WORK_CAP: '7'})),
    {deadlineMs: 1234, workCap: 7});
  assert.equal(refusal(c.modules('budget', {}, {CORTEX_MCP_WORK_CAP: 'many'})), 'INVALID_INPUT');
  save(c, note('a', 'alpha a'), note('b', 'alpha b'));
  const capped = c.modules('run', [['search', {query: 'alpha', limit: 1}]], {CORTEX_MCP_WORK_CAP: '1'});
  assert.equal(refusal(capped), 'WORK_CAP_EXCEEDED');
  // A scan of four megabytes does not end within one millisecond.
  save(c, ...Array.from({length: 70}, (_, i) => note(`big-${i}`, `${i} `.padEnd(65536, 'x'))));
  const scan: Step[] = [['search', {query: 'zq', limit: 1}]];
  read(c, scan);
  assert.equal(refusal(c.modules('run', scan, {CORTEX_MCP_DEADLINE_MS: '1'})), 'DEADLINE_EXCEEDED');
});

promise('P30', 'what execute has to warn about is in store.warnings', t => {
  const c = consumer(t);
  const {kept} = older(c);
  const done = c.modules('run', [['search', {query: 'alpha', limit: 10}]]);
  assert.deepEqual(hits(reply(done)[0]), [kept]);
  assert.deepEqual(lines(done).map(line => line.warning), ['WITHDRAWN_BY_LEDGER']);
});

promise('P31', 'a database copied by file holds one row per record in the table records', t => {
  const c = consumer(t);
  const [gone] = save(c, note('a', 'alpha a'), note('b', 'alpha b'));
  retire(c, gone);
  const copy = join(c.dir, 'copy.sqlite');
  copyFileSync(c.database, copy);
  const db = new DatabaseSync(copy, {readOnly: true});
  try {
    assert.equal(db.prepare('SELECT count(*) AS n FROM records').get()!.n, 2);
  } finally {
    db.close();
  }
});

promise('P32', 'read get: a note in force, one that was replaced and one that was withdrawn, each with why', t => {
  const c = consumer(t);
  const [old, gone] = save(c, note('old', 'alpha old'), note('gone', 'alpha gone'));
  reply(c.cli('batch', batchOf([], [{...retirement(gone), reason_code: 'private'}])));
  const [now] = save(c, {...note('now', 'alpha now'), reason_code: 'outdated', replaces: [{record_id: old, expected_version: 1}]});
  const [step] = reply(c.cli('read', {schema_version: 1, steps: [{op: 'get', record_ids: [now, old, gone, 'none']}]})).steps;
  const [live, replaced, withdrawn, none] = step.records;
  assert.deepEqual([live.status, live.text, live.replaces, live.earlier_versions], ['current', 'alpha now', [old], 1]);
  const {at, ...why} = replaced;
  assert.match(at, INSTANT);
  assert.deepEqual(why, {record_id: old, status: 'replaced', reason_code: 'outdated', via: 'direct', replaced_by: now, current: now});
  assert.deepEqual({...withdrawn, at: null}, {record_id: gone, status: 'withdrawn', reason_code: 'private', via: 'direct', at: null,
    replaced_by: null, current: null});
  assert.deepEqual(none, {record_id: 'none', status: 'not_found'});
});

promise('P33', 'export with the history asked for carries the replaced texts, and restore gives them back as history', t => {
  const c = consumer(t);
  const [old] = save(c, note('old', 'alpha old'));
  save(c, {...note('now', 'alpha now'), replaces: [{record_id: old, expected_version: 1}]});
  const {bundle: plain, env} = exported(c);
  assert.deepEqual([plain.history, plain.history_left_out], [[], 1]);
  assert.doesNotMatch(JSON.stringify(plain), /alpha old/);
  const full = reply(c.cli('export', {history: true}));
  assert.deepEqual([full.history, full.history_left_out], [[{record_id: old, text: 'alpha old'}], 0]);
  drop(c);
  assert.deepEqual(reply(c.cli('restore', full, env)), {restored: 2, history: 1});
  assert.deepEqual(found(c, 'alpha old'), []);
  assert.deepEqual(reply(c.cli('export', {history: true})).history, full.history);
});

// ── The page and this file ─────────────────────────────────────────────────

test('every promise of the page has its test here, and every test its promise', () => {
  const page = readFileSync(PAGE, 'utf8');
  const [, promises] = /^## Promised$(.*?)^## Not promised$/ms.exec(page) ?? [];
  assert.ok(promises, 'the page has no "Promised" section');
  const written = promises.split('\n').filter(line => line.startsWith('- ')).map(line => {
    const id = /^- \*\*(P\d\d)\*\* /.exec(line)?.[1];
    assert.ok(id, `a promise without a number: ${line}`);
    return id;
  });
  assert.equal(new Set(written).size, written.length, 'a number is used twice on the page');
  assert.equal(new Set(tested).size, tested.length, 'a number is used twice in the tests');
  assert.deepEqual(written.toSorted(), tested.toSorted());
});
