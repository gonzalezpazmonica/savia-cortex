// SC-010 annex A3: the `start` and `history` steps of `cortex read`, through the public door. Invented data only.
import assert from 'node:assert/strict';
import { copyFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { cli, revocation, saved, scope, withdrawn, workspace, type Workspace } from './support/sc014.ts';
import { MAX_OUTPUT_BYTES, ReadError } from '../src/read_batch.ts';
import { readRequest } from '../src/start.ts';
import type { Store } from '../src/store.ts';

type Note = {number: number; record_id: string; recorded_at: string; observed_at: string; kind: string | null;
  project: string | null; text: string; cut?: boolean; text_bytes?: number};
type Start = {op: string; project: string; notes: Note[]; total: number; omitted: number; cut: number; bytes: number;
  totals: Array<{kind: string | null; total: number; delivered: number; omitted: number}>;
  other_projects: number; with_earlier_versions: number; rest: Record<string, unknown> | null};
type History = {op: string; record_id: string; status: string; versions: Array<{record_id: string; state: string;
  text: string | null; recorded_at: string; replaced_at: string | null}>};

const request = (...steps: object[]) => ({schema_version: 1, steps});
const run = (w: Workspace, input: unknown, db = w.db) => cli(w, ['read', w.scope, db], input);
function answered(w: Workspace, ...steps: object[]) {
  const done = run(w, request(...steps));
  assert.equal(done.status, 0, done.stderr);
  return JSON.parse(done.stdout);
}
const start = (w: Workspace, extra: object = {}) => answered(w,
  {op: 'start', project: 'alpha', kinds: ['rule', 'decision'], max_bytes: 100_000, ...extra}).steps[0] as Start;
function refusal(w: Workspace, input: unknown) {
  const done = run(w, input);
  assert.equal(done.status, 1, done.stdout);
  assert.equal(done.stdout, '');
  return JSON.parse(done.stderr.trim().split('\n').at(-1)!);
}
function using(w: Workspace, apply: (store: Store) => void) {
  const store = w.open();
  apply(store);
  store.close();
}
function correct(store: Store, key: string, id: string, text: string): string {
  const done = store.acceptProposal(scope, key, {operation: 'correct', record_id: id, expected_version: 1,
    change_reason: 'synthetic', text,
    provenance: {source_ref: 'fixture:' + key, observed_at: '2026-01-02T00:00:00Z'}}, () => {});
  return (done as {record_id: string}).record_id;
}
const texts = (step: Start) => step.notes.map(note => note.text);
const size = (note: Note) => Buffer.byteLength(JSON.stringify(note)) + 1;

test('C1: start gives the current notes of the project and those without one, with number, date and text', t => {
  const w = workspace(t);
  using(w, store => {
    saved(store, 'a', 'invented rule of alpha', {kind: 'rule', project: 'alpha'});
    saved(store, 'b', 'invented rule of nobody', {kind: 'rule'});
    saved(store, 'c', 'invented note without labels');
  });
  const step = start(w);
  assert.deepEqual(texts(step), ['invented rule of alpha', 'invented rule of nobody', 'invented note without labels']);
  assert.deepEqual(step.notes.map(note => note.number), [1, 2, 3]);
  for (const note of step.notes) assert.match(note.recorded_at, /^\d{4}-\d\d-\d\dT/);
  assert.deepEqual([step.total, step.omitted, step.cut, step.rest], [3, 0, 0, null]);
});

test('C2: totals by kind and omitted notes are always said, with a step that gives the rest', t => {
  const w = workspace(t);
  using(w, store => {
    for (let i = 0; i < 30; i++) saved(store, `r${i}`, `invented rule ${100 + i}`, {kind: 'rule', project: 'alpha'});
    for (let i = 0; i < 3; i++) saved(store, `m${i}`, `invented memo ${100 + i}`, {kind: 'memo', project: 'alpha'});
  });
  const step = start(w, {max_bytes: 2048});
  assert.ok(step.notes.length > 0 && step.notes.length < 33);
  assert.equal(step.bytes, step.notes.reduce((sum, note) => sum + size(note), 0));
  assert.ok(step.bytes <= 2048);
  assert.equal(step.total, 33);
  assert.equal(step.omitted, 33 - step.notes.length);
  assert.deepEqual(step.totals.map(row => [row.kind, row.total]), [['rule', 30], ['decision', 0], ['memo', 3]]);
  for (const row of step.totals) assert.equal(row.delivered + row.omitted, row.total);
  // Every note is reached by following `rest`, each one once.
  const seen: string[] = [];
  let next = step.rest;
  for (let page = 0; next && page < 40; page++) {
    const more = answered(w, next).steps[0] as Start;
    assert.ok(more.bytes <= 2048);
    seen.push(...more.notes.map(note => note.record_id));
    next = more.rest;
  }
  assert.equal(next, null);
  assert.deepEqual([seen.length, new Set(seen).size], [33, 33]);
});

test('C2: a note is given whole or marked as cut with its length', t => {
  const w = workspace(t);
  const long = 'invented ñ 😀 '.repeat(600);
  using(w, store => { saved(store, 'a', long, {kind: 'rule', project: 'alpha'}); });
  const step = start(w, {max_bytes: 2048});
  const [note] = step.notes;
  assert.equal(note.cut, true);
  assert.equal(note.text_bytes, Buffer.byteLength(long));
  assert.ok(note.text.length > 0 && long.startsWith(note.text) && note.text.isWellFormed());
  assert.ok(size(note) <= 2048);
  assert.deepEqual([step.cut, step.omitted], [1, 0]);
  const [page] = answered(w, step.rest!).steps as Start[];
  assert.deepEqual([page.notes[0].cut, page.rest], [true, null]);
  // With room for it the note is whole and says nothing about cuts.
  const whole = start(w, {max_bytes: 100_000}).notes[0];
  assert.deepEqual([whole.text, whole.cut, whole.text_bytes], [long, undefined, undefined]);
});

test('C3: each kind has its share, with the oldest and the newest of it', t => {
  const w = workspace(t);
  using(w, store => {
    for (let i = 0; i < 20; i++) saved(store, `o${i}`, `invented rule old ${100 + i}`, {kind: 'rule', project: 'alpha'});
    for (let i = 0; i < 20; i++) saved(store, `n${i}`, `invented rule new ${100 + i}`, {kind: 'rule', project: 'alpha'});
    for (let i = 0; i < 20; i++) saved(store, `d${i}`, `invented choice ${100 + i}`, {kind: 'decision', project: 'alpha'});
  });
  const step = start(w, {max_bytes: 4096});
  const rules = texts(step).filter(text => text.includes('rule'));
  const old = rules.filter(text => text.includes(' old '));
  assert.ok(rules.includes('invented rule old 100'), 'the oldest rule is missing');
  assert.ok(rules.includes('invented rule new 119'), 'the newest rule is missing');
  assert.ok(Math.abs(old.length - (rules.length - old.length)) <= 1, `${old.length} old of ${rules.length}`);
  const choices = texts(step).filter(text => text.includes('choice'));
  assert.ok(Math.abs(choices.length - rules.length) <= 2, `${choices.length} decisions and ${rules.length} rules`);
});

test('C3: what one kind does not use goes to the others, and unasked kinds get only what is left', t => {
  const w = workspace(t);
  using(w, store => {
    saved(store, 'd', 'invented choice', {kind: 'decision', project: 'alpha'});
    for (let i = 0; i < 20; i++) saved(store, `r${i}`, `invented rule ${100 + i}`, {kind: 'rule', project: 'alpha'});
    saved(store, 'm', 'invented memo', {kind: 'memo', project: 'alpha'});
  });
  const step = start(w, {max_bytes: 4096});
  assert.ok(step.notes.filter(note => note.kind === 'rule').length > step.notes.length / 2 + 2);
  assert.equal(step.notes.filter(note => note.kind === 'memo').length, 0);
  assert.equal(texts(start(w, {max_bytes: 100_000})).at(-1), 'invented memo');
});

test('C3: with more kinds than the budget has room for, the first ones still get their note', t => {
  const w = workspace(t);
  const kinds = Array.from({length: 16}, (_, i) => `kind${i}`);
  using(w, store => {
    for (const kind of kinds) saved(store, kind, 'invented long text '.repeat(200), {kind, project: 'alpha'});
  });
  const step = start(w, {kinds, max_bytes: 2048});
  assert.ok(step.notes.length > 1, `${step.notes.length} notes`);
  // The first kinds in the order asked, without a gap; the totals say which have none.
  assert.deepEqual(step.notes.map(note => note.kind), kinds.slice(0, step.notes.length));
  assert.deepEqual(step.totals.map(row => row.delivered), kinds.map((_, i) => i < step.notes.length ? 1 : 0));
  assert.ok(step.notes.every(note => note.cut && note.text.length > 0));
  assert.ok(step.bytes <= 2048);
  assert.deepEqual([step.total, step.omitted], [16, 16 - step.notes.length]);
  assert.ok(step.rest);
});

test('C4: nothing of another project, nothing retired or replaced; earlier versions and warnings are said', t => {
  const w = workspace(t);
  let gone = '';
  using(w, store => {
    saved(store, 'f', 'invented foreign rule', {kind: 'rule', project: 'beta'});
    gone = saved(store, 'g', 'invented retired rule', {kind: 'rule', project: 'alpha'});
    const before = saved(store, 'a', 'invented former rule', {kind: 'rule', project: 'alpha'});
    correct(store, 'fix', before, 'invented corrected rule');
  });
  copyFileSync(w.db, join(w.dir, 'old.sqlite'));
  using(w, store => { withdrawn(store, 'r', gone); });
  const reply = answered(w, {op: 'start', project: 'alpha', kinds: ['rule'], max_bytes: 100_000});
  const [step] = reply.steps as Start[];
  assert.deepEqual(texts(step), ['invented corrected rule']);
  assert.deepEqual([step.total, step.other_projects, step.with_earlier_versions], [1, 1, 1]);
  assert.doesNotMatch(JSON.stringify(reply), /foreign|retired rule|former/);
  assert.deepEqual(reply.warnings, []);
  // An older copy of the database put back: what was withdrawn since is left out and the reply says so.
  copyFileSync(join(w.dir, 'old.sqlite'), w.db);
  const old = answered(w, {op: 'start', project: 'alpha', kinds: ['rule'], max_bytes: 100_000});
  assert.doesNotMatch(JSON.stringify(old.steps), /retired rule/);
  assert.equal(old.warnings[0].warning, 'WITHDRAWN_BY_LEDGER');
});

test('C5: history gives the versions from the oldest to the one in force, and no other step does', t => {
  const w = workspace(t);
  let first = '', second = '', third = '';
  using(w, store => {
    first = saved(store, 'a', 'invented version one', {kind: 'rule', project: 'alpha'});
    second = correct(store, 'f1', first, 'invented version two');
    third = correct(store, 'f2', second, 'invented version three');
  });
  const [history] = answered(w, {op: 'history', record_id: third}).steps as History[];
  assert.equal(history.status, 'found');
  assert.deepEqual(history.versions.map(v => [v.record_id, v.state, v.text]), [[first, 'replaced', 'invented version one'],
    [second, 'replaced', 'invented version two'], [third, 'current', 'invented version three']]);
  for (const version of history.versions) assert.match(version.recorded_at, /^\d{4}-/);
  assert.match(history.versions[0].replaced_at!, /^\d{4}-/);
  const others = answered(w, {op: 'start', project: 'alpha', kinds: ['rule'], max_bytes: 100_000},
    {op: 'get', record_ids: [first, second, third]}, {op: 'list', limit: 10, text: true},
    {op: 'search', query: 'version', limit: 10, text: true}, {op: 'find', query: 'version', limit: 10, text: true});
  assert.doesNotMatch(JSON.stringify(others), /version one|version two/);
});

test('C5: of a retired note no text comes out, and an unknown one is not found', t => {
  const w = workspace(t);
  let first = '', second = '';
  using(w, store => {
    first = saved(store, 'a', 'invented secret one');
    second = correct(store, 'f1', first, 'invented secret two');
  });
  copyFileSync(w.db, join(w.dir, 'old.sqlite'));
  using(w, store => { withdrawn(store, 'r', second); });
  const gone = () => {
    const reply = answered(w, {op: 'history', record_id: first}, {op: 'history', record_id: second},
      {op: 'history', record_id: 'absent'});
    assert.deepEqual((reply.steps as History[]).map(step => [step.status, step.versions]),
      [['withdrawn', []], ['withdrawn', []], ['not_found', []]]);
    assert.doesNotMatch(JSON.stringify(reply), /secret/);
  };
  gone();
  copyFileSync(join(w.dir, 'old.sqlite'), w.db);
  gone();
});

test('C5: a history past the byte limit of the contract is refused whole', t => {
  const w = workspace(t);
  let id = '';
  using(w, store => {
    id = saved(store, 'a', 'x'.repeat(65536));
    for (let i = 0; i < 3; i++) id = correct(store, `f${i}`, id, String(i).repeat(65536));
  });
  const steps = Array(32).fill({op: 'history', record_id: id});
  const error = refusal(w, request(...steps));
  assert.deepEqual([error.error, error.limit, error.max], ['LIMIT_EXCEEDED', 'output_bytes', 8388608]);
});

test('C4: an earlier text the ledger keeps from history is not counted as one it can give', t => {
  const w = workspace(t);
  let first = '', second = '', last = '', one = '', two = '';
  using(w, store => {
    // Two notes: one with a single earlier version, one with two.
    one = saved(store, 'a', 'invented former one', {project: 'alpha'});
    two = correct(store, 'fa', one, 'invented present one');
    first = saved(store, 'b', 'invented first two', {project: 'alpha'});
    second = correct(store, 'fb', first, 'invented second two');
    last = correct(store, 'fc', second, 'invented present two');
  });
  copyFileSync(w.db, join(w.dir, 'old.sqlite'));
  // Only old versions are withdrawn; then the copy that still holds their texts is put back.
  using(w, store => {
    for (const [key, id] of [['r1', one], ['r2', first]]) {
      store.execute(scope, 'revoke', {...revocation(key, id), expected_version: 2});
    }
  });
  copyFileSync(join(w.dir, 'old.sqlite'), w.db);
  const reply = answered(w, {op: 'start', project: 'alpha', kinds: ['rule'], max_bytes: 100_000},
    {op: 'history', record_id: two}, {op: 'history', record_id: last});
  const [step, ...histories] = reply.steps as [Start, ...History[]];
  assert.deepEqual(texts(step), ['invented present one', 'invented present two']);
  const given = histories.filter(history => history.versions.some(v => v.state === 'replaced')).length;
  assert.equal(given, 1);
  assert.equal(step.with_earlier_versions, given);
  assert.equal(reply.warnings[0].warning, 'WITHDRAWN_BY_LEDGER');
  // Asked alone, `start` says it too.
  const alone = answered(w, {op: 'start', project: 'alpha', kinds: ['rule'], max_bytes: 100_000});
  assert.equal(alone.steps[0].with_earlier_versions, 1);
  assert.equal(alone.warnings[0].warning, 'WITHDRAWN_BY_LEDGER');
});

test('the warnings of the database count for the byte limit of the reply', t => {
  const w = workspace(t);
  const weigh = (part: unknown) => Buffer.byteLength(JSON.stringify(part)) + 1;
  let gone = '', big = '', probe = '';
  using(w, store => {
    gone = saved(store, 'g', 'invented retired note');
    big = saved(store, 'b', 'x'.repeat(65536));
    probe = saved(store, 'f1', 'y');
  });
  const ask = (ids: string[]) => {
    const store = w.open();
    try {
      return readRequest(store, scope, request({op: 'get', record_ids: ids}, {op: 'history', record_id: 'absent'})) as
        {steps: Array<{records?: object[]}>; warnings: Array<{warning: string}>};
    } finally {
      store.close();
    }
  };
  // Two fillers of chosen length bring the steps to 100 bytes under the limit.
  const measured = ask([big, probe]);
  const [large, small] = measured.steps[0].records!.map(weigh);
  // Records are joined by one comma less than their weights count.
  const rest = MAX_OUTPUT_BYTES - 100 - 64 - weigh(measured.steps[1]) - weigh({...measured.steps[0], records: []}) + 1;
  const copies = Math.floor((rest - 40_000) / large);
  const fillers = rest - copies * large;
  const lengths = [Math.floor(fillers / 2), Math.ceil(fillers / 2)].map(bytes => bytes - small + 1);
  const ids = Array<string>(copies).fill(big);
  using(w, store => { lengths.forEach((length, i) => ids.push(saved(store, `f${i + 2}`, 'y'.repeat(length)))); });
  const within = ask(ids);
  assert.deepEqual(within.warnings, []);
  assert.equal(64 + within.steps.reduce((sum, step) => sum + weigh(step), 0), MAX_OUTPUT_BYTES - 100);
  // The same steps over an older copy of the database, which has something to warn of.
  copyFileSync(w.db, join(w.dir, 'old.sqlite'));
  using(w, store => { withdrawn(store, 'r', gone); });
  copyFileSync(join(w.dir, 'old.sqlite'), w.db);
  assert.equal(ask([big]).warnings[0].warning, 'WITHDRAWN_BY_LEDGER');
  assert.throws(() => ask(ids), (error: unknown) => {
    assert.ok(error instanceof ReadError, String(error));
    assert.deepEqual([error.code, error.context], ['LIMIT_EXCEEDED', {step: 1, limit: 'output_bytes', max: 8388608}]);
    return true;
  });
});

test('start and history share a request with other steps; a bad step names itself and reads nothing', t => {
  const w = workspace(t);
  let id = '';
  using(w, store => { id = saved(store, 'a', 'invented lighthouse', {kind: 'rule'}); });
  const good = {op: 'start', project: 'alpha', kinds: ['rule'], max_bytes: 4096};
  const reply = answered(w, {op: 'get', record_ids: [id]}, good, {op: 'history', record_id: id});
  assert.deepEqual(reply.steps.map((step: {op: string}) => step.op), ['get', 'start', 'history']);
  for (const bad of [{...good, kinds: []}, {...good, kinds: ['rule', 'rule']}, {...good, max_bytes: 100},
    {...good, project: undefined}, {...good, cursor: 'x'}, {...good, more: 1}, {op: 'history'}]) {
    assert.deepEqual(refusal(w, request(good, bad)), {error: 'INVALID_INPUT', step: 1});
  }
  assert.deepEqual(refusal(w, request({...good, max_bytes: 5_000_000})),
    {error: 'LIMIT_EXCEEDED', step: 0, limit: 'start_bytes', max: 4194304});
  assert.deepEqual(refusal(w, request(good, {op: 'list', limit: 5, cursor: 'x'})), {error: 'INVALID_INPUT', step: 1});
});

test('annex A2 no longer says that `cortex read` has no history: it points to annex A3', () => {
  const annex = readFileSync(new URL('../docs/specs/SC-010-A2-batch-read.md', import.meta.url), 'utf8');
  assert.doesNotMatch(annex, /what a correction replaced cannot be read here/);
  assert.match(annex, /`history`.*SC-010-A3-start-read\.md/);
});

test('annex A3 does not describe a line of annex A2, which may change without it', () => {
  const annex = readFileSync(new URL('../docs/specs/SC-010-A3-start-read.md', import.meta.url), 'utf8');
  assert.doesNotMatch(annex, /line of annex A2|says that version 1 cannot/);
  assert.match(annex, /a corrected text is kept, is not given at the start and can be consulted/);
});
