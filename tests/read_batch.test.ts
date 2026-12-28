// SC-010 annex A2: `cortex read`, several reads of one snapshot through the public door. Invented data only.
import assert from 'node:assert/strict';
import { copyFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { parseBatch, runBatch } from '../src/batch.ts';
import { MAX_OUTPUT_BYTES, MAX_READ_IDS, MAX_READ_ROWS, MAX_READ_STEPS } from '../src/read_batch.ts';
import { cli, saved, scope, withdrawn, workspace, type Workspace } from './support/sc014.ts';

type Note = {record_id: string; status?: string; text?: string; source_ref?: string; version?: number};
type Step = {op: string; records?: Note[]; hits?: Note[]; total?: number; next_cursor?: string | null;
  truncated?: boolean; outcome?: string};

const request = (...steps: object[]) => ({schema_version: 1, steps});
const run = (w: Workspace, input: unknown, db = w.db) => cli(w, ['read', w.scope, db], input);
function read(w: Workspace, ...steps: object[]): Step[] {
  const done = run(w, request(...steps));
  assert.equal(done.status, 0, done.stderr);
  const reply = JSON.parse(done.stdout);
  assert.equal(reply.schema_version, 1);
  return reply.steps;
}
function refusal(w: Workspace, input: unknown) {
  const done = run(w, input);
  assert.equal(done.status, 1, done.stdout);
  assert.equal(done.stdout, '');
  return JSON.parse(done.stderr.trim().split('\n').at(-1)!);
}
const ids = (notes: Note[] | undefined) => notes!.map(note => note.record_id);

// Saves notes, returning their ids, and leaves no store open.
function notes(w: Workspace, ...texts: string[]) {
  const store = w.open();
  const made = texts.map((text, i) => saved(store, `n${i}`, text));
  store.close();
  return made;
}

test('C1: get gives each asked note in order; an absent one and one of another space are told alike', t => {
  const w = workspace(t);
  const [a, b] = notes(w, 'first invented note', 'second invented note');
  const store = w.open();
  const foreign = (store.execute({principal: 'p', namespace: 'other'}, 'observe', {source_ref: 'fixture:f',
    observed_at: '2026-01-01T00:00:00Z', text: 'foreign invented note', idempotency_key: 'f'}) as {record_id: string}).record_id;
  store.close();
  const [step] = read(w, {op: 'get', record_ids: [b, 'absent', foreign, a, b]});
  assert.equal(step.op, 'get');
  assert.deepEqual(ids(step.records), [b, 'absent', foreign, a, b]);
  assert.deepEqual(step.records![1], {record_id: 'absent', status: 'not_found'});
  assert.deepEqual(step.records![2], {record_id: foreign, status: 'not_found'});
  assert.deepEqual([step.records![3].status, step.records![3].text, step.records![3].source_ref, step.records![3].version],
    ['current', 'first invented note', 'fixture:n0', 1]);
});

test('search and find give hits with or without text, and every step is answered in one reply', t => {
  const w = workspace(t);
  const [a] = notes(w, 'the invented lighthouse keeps a logbook', 'an invented harbour');
  const [bare, full, found, listed] = read(w, {op: 'search', query: 'lighthouse', limit: 5},
    {op: 'search', query: 'lighthouse', limit: 5, text: true},
    {op: 'find', query: 'lighthouse logbook', limit: 5, text: true}, {op: 'list', limit: 10});
  assert.deepEqual(ids(bare.hits), [a]);
  assert.equal('text' in bare.hits![0], false);
  assert.equal(bare.truncated, false);
  assert.equal(full.hits![0].text, 'the invented lighthouse keeps a logbook');
  assert.equal(found.outcome, 'matches');
  assert.equal(found.hits![0].text, 'the invented lighthouse keeps a logbook');
  assert.equal(listed.total, 2);
  assert.equal('text' in listed.records![0], false);
});

test('C2: list pages the current notes, filtered by exact source_ref, with a total', t => {
  const w = workspace(t);
  const made = notes(w, 'one', 'two', 'three', 'four', 'five');
  const [first] = read(w, {op: 'list', limit: 2, text: true});
  assert.deepEqual(ids(first.records), made.slice(0, 2));
  assert.deepEqual(first.records!.map(note => note.text), ['one', 'two']);
  assert.equal(first.total, 5);
  const [second] = read(w, {op: 'list', limit: 3, cursor: first.next_cursor});
  assert.deepEqual(ids(second.records), made.slice(2));
  assert.equal(second.next_cursor, null);
  const [exact, partial] = read(w, {op: 'list', limit: 5, source_ref: 'fixture:n3'},
    {op: 'list', limit: 5, source_ref: 'fixture:n'});
  assert.deepEqual([ids(exact.records), exact.total, exact.next_cursor], [[made[3]], 1, null]);
  assert.deepEqual([partial.records, partial.total], [[], 0]);
});

test('C2: a cursor neither skips nor repeats while notes are saved and retired between pages', t => {
  const w = workspace(t);
  const made = notes(w, 'one', 'two', 'three', 'four', 'five');
  const [first] = read(w, {op: 'list', limit: 2});
  const store = w.open();
  // The note the cursor stands on, one already listed and one still to come are retired; one is added.
  withdrawn(store, 'r0', made[0]);
  withdrawn(store, 'r1', made[1]);
  withdrawn(store, 'r3', made[3]);
  const added = saved(store, 'late', 'six');
  store.close();
  const rest: string[] = [];
  for (let cursor = first.next_cursor; cursor;) {
    const [page] = read(w, {op: 'list', limit: 1, cursor});
    rest.push(...ids(page.records));
    assert.equal(page.total, 3);
    cursor = page.next_cursor!;
  }
  assert.deepEqual(rest, [made[2], made[4], added]);
});

test('C2: a cursor of another filter or of a database that is not the same one is refused', t => {
  const w = workspace(t);
  notes(w, 'one', 'two', 'three');
  const [first] = read(w, {op: 'list', limit: 2});
  assert.deepEqual(refusal(w, request({op: 'list', limit: 2, source_ref: 'fixture:n1', cursor: first.next_cursor})),
    {error: 'INVALID_INPUT', step: 0});
  assert.deepEqual(refusal(w, request({op: 'list', limit: 2, cursor: 'not a cursor'})), {error: 'INVALID_INPUT', step: 0});
  const other = join(w.dir, 'other.sqlite');
  const store = w.open(other);
  for (const key of ['x', 'y', 'z']) saved(store, key, key);
  store.close();
  const done = run(w, request({op: 'list', limit: 2, cursor: first.next_cursor}), other);
  assert.equal(done.status, 1);
  assert.equal(JSON.parse(done.stderr).error, 'STALE_CURSOR');
});

test('C2: a cursor past what an older copy of the database holds is refused', t => {
  const w = workspace(t);
  notes(w, 'one');
  copyFileSync(w.db, join(w.dir, 'old'));
  const store = w.open();
  for (const key of ['two', 'three']) saved(store, key, key);
  store.close();
  const [first] = read(w, {op: 'list', limit: 2});
  copyFileSync(join(w.dir, 'old'), w.db);
  assert.deepEqual(refusal(w, request({op: 'list', limit: 2, cursor: first.next_cursor})), {error: 'STALE_CURSOR', step: 0});
});

test('C3: past a limit the whole request is refused, naming the step and the limit', t => {
  const w = workspace(t);
  const [a] = notes(w, 'x'.repeat(65536));
  const get = {op: 'get', record_ids: [a]};
  assert.deepEqual(refusal(w, request(...Array(MAX_READ_STEPS + 1).fill(get))),
    {error: 'LIMIT_EXCEEDED', step: MAX_READ_STEPS, limit: 'steps', max: MAX_READ_STEPS});
  assert.deepEqual(refusal(w, request(get, {op: 'get', record_ids: Array(MAX_READ_IDS).fill(a)})),
    {error: 'LIMIT_EXCEEDED', step: 1, limit: 'record_ids', max: MAX_READ_IDS});
  assert.deepEqual(refusal(w, request({op: 'list', limit: 501})), {error: 'LIMIT_EXCEEDED', step: 0, limit: 'page_rows', max: 500});
  assert.deepEqual(refusal(w, request({op: 'search', query: 'x', limit: 51})),
    {error: 'LIMIT_EXCEEDED', step: 0, limit: 'hits', max: 50});
  const pages = Array(MAX_READ_ROWS / 500).fill({op: 'list', limit: 500});
  assert.deepEqual(refusal(w, request(...pages, get)),
    {error: 'LIMIT_EXCEEDED', step: pages.length, limit: 'rows', max: MAX_READ_ROWS});
  // 129 copies of a 64 KiB note pass 8 MiB.
  assert.deepEqual(refusal(w, request(get, {op: 'get', record_ids: Array(129).fill(a)})),
    {error: 'LIMIT_EXCEEDED', step: 1, limit: 'output_bytes', max: MAX_OUTPUT_BYTES});
  // Just under the limit, asked in this process: the reply is larger than the buffer of the CLI helper.
  const reader = w.open(w.db, {}, true).reader(scope);
  const inside = JSON.stringify(reader.batch(request({op: 'get', record_ids: Array(120).fill(a)}))) + '\n';
  assert.ok(Buffer.byteLength(inside) > 7 * 1024 * 1024 && Buffer.byteLength(inside) <= MAX_OUTPUT_BYTES);
});

test('a request that is not well formed is refused with its step and without its text', t => {
  const w = workspace(t);
  notes(w, 'one');
  for (const step of [{op: 'export'}, {op: 'get', record_ids: []}, {op: 'list', limit: 1, history: true},
    {op: 'search', query: 'SECRET-QUERY', limit: 0}, {op: 'list', limit: 1, text: 'yes'},
    {op: 'find', query: Array.from({length: 40}, (_, i) => `invented${i}`).join(' '), limit: 1}]) {
    assert.deepEqual(refusal(w, request({op: 'list', limit: 1}, step)), {error: 'INVALID_INPUT', step: 1});
  }
  for (const input of [{schema_version: 2, steps: [{op: 'list', limit: 1}]}, request(),
    {...request({op: 'list', limit: 1}), namespace: 'other'}]) {
    assert.deepEqual(refusal(w, input), {error: 'INVALID_INPUT'});
  }
});

test('C4: past 4096 records, where export refuses, list and get read all of them', t => {
  const w = workspace(t);
  const store = w.open();
  const made: string[] = [];
  for (let part = 0; part < 9; part++) {
    const observe = Array.from({length: 500}, (_, i) => ({source_ref: 'fixture:bulk', observed_at: '2026-01-01T00:00:00Z',
      text: `invented bulk note ${part}-${i}`, idempotency_key: `${part}-${i}`}));
    made.push(...runBatch(store, scope, parseBatch({schema_version: 1, observe})).observe.map(done => done.record_id));
  }
  store.close();
  assert.equal(made.length, 4500);
  assert.equal(JSON.parse(cli(w, ['export', w.scope, w.db], {}).stderr).error, 'LIMIT_EXCEEDED');
  const listed: string[] = [];
  for (let cursor: string | null | undefined; cursor !== null;) {
    const [page] = read(w, {op: 'list', limit: 500, text: true, ...(cursor && {cursor})});
    assert.equal(page.total, 4500);
    listed.push(...ids(page.records));
    cursor = page.next_cursor;
  }
  assert.deepEqual(listed, made);
  const [got] = read(w, {op: 'get', record_ids: made.slice(-500)});
  assert.ok(got.records!.every(note => note.status === 'current' && note.text));
});

const every = (id: string) => [{op: 'get', record_ids: [id]}, {op: 'search', query: 'marker', limit: 5, text: true},
  {op: 'find', query: 'obsolete marker', limit: 5, text: true}, {op: 'list', limit: 10, text: true}];

test('C5: a retired note and a corrected one come out through no step', t => {
  const w = workspace(t);
  const [gone, old] = notes(w, 'obsolete marker alpha', 'obsolete marker beta');
  const store = w.open();
  withdrawn(store, 'r', gone);
  store.acceptProposal(scope, 'correction', {operation: 'correct', record_id: old, expected_version: 1,
    text: 'replacement note', change_reason: 'synthetic reason',
    provenance: {source_ref: 'fixture:c', observed_at: '2026-01-01T00:00:00Z'}}, () => {});
  store.close();
  for (const retired of [gone, old]) {
    const done = run(w, request(...every(retired)));
    assert.equal(done.status, 0, done.stderr);
    assert.doesNotMatch(done.stdout, /obsolete marker (alpha|beta)/);
    const [got, search, find, list] = JSON.parse(done.stdout).steps as Step[];
    // SC-008 A5: the answer says why it is not there, without its text.
    const {at, current, ...said} = got.records![0] as unknown as Record<string, unknown>;
    const live = list.records![0].record_id;
    assert.deepEqual([said, current], retired === gone
      ? [{record_id: gone, status: 'withdrawn', reason_code: 'other', via: 'direct', replaced_by: null}, null]
      : [{record_id: old, status: 'replaced', reason_code: 'other', via: 'unknown', replaced_by: live}, live]);
    assert.equal(typeof at, 'string');
    assert.deepEqual([search.hits, find.hits], [[], []]);
    assert.deepEqual(list.records!.map(note => note.text), ['replacement note']);
    assert.equal(list.total, 1);
  }
});

test('C5: with a database older than its ledger nothing retired comes out, and the warning arrives', t => {
  const w = workspace(t);
  const [gone, kept] = notes(w, 'obsolete marker alpha', 'kept marker beta');
  copyFileSync(w.db, join(w.dir, 'old'));
  const store = w.open();
  withdrawn(store, 'r', gone);
  store.close();
  copyFileSync(join(w.dir, 'old'), w.db);
  const done = run(w, request(...every(gone)));
  assert.equal(done.status, 0, done.stderr);
  assert.doesNotMatch(done.stdout, /obsolete marker (alpha|beta)/);
  const lines = done.stderr.trim().split('\n').map(line => JSON.parse(line));
  assert.deepEqual(lines.map(line => [line.warning, line.record_ids]), [['WITHDRAWN_BY_LEDGER', [gone]]]);
  const [got, , , list] = JSON.parse(done.stdout).steps as Step[];
  assert.equal(got.records![0].status, 'withdrawn');
  assert.deepEqual([ids(list.records), list.total], [[kept], 1]);
});

test('C5: a missing database is not created, and a wrong call says how to call it', t => {
  const w = workspace(t);
  const missing = join(w.dir, 'missing.sqlite');
  const done = run(w, request({op: 'list', limit: 1}), missing);
  assert.equal(done.status, 1);
  assert.equal(JSON.parse(done.stderr).error, 'UNAVAILABLE');
  assert.equal(existsSync(missing), false);
  const short = cli(w, ['read', w.scope], {});
  assert.deepEqual([short.status, short.stderr], [2, 'Usage: cortex read <scope.json> <database>\n']);
});
