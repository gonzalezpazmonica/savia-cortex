import { HANG_MS } from './support/hang.ts';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync, rmSync, symlinkSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { check, type Event } from '../scripts/withdrawal_bank_check.ts';
import { FAMILIES, generate } from '../scripts/withdrawal_bank_generate.ts';
import { compare } from '../scripts/withdrawal_bank_comparators.ts';
import { runBank } from '../scripts/withdrawal_bank.ts';

const here = (path: string) => fileURLToPath(new URL(path, import.meta.url));
const sdk = createRequire(import.meta.url).resolve('@modelcontextprotocol/sdk/client/index.js');
const modules = sdk.slice(0, sdk.lastIndexOf(`${sep}node_modules${sep}`) + '/node_modules'.length);

test('the generator and the checker share no logic with src/', () => {
  for (const file of ['generate.ts', 'check.ts', 'kill_hook.mjs']) {
    const source = readFileSync(here(`../scripts/withdrawal_bank_${file}`), 'utf8');
    for (const [, from] of source.matchAll(/(?:from\s+|import\s*\(\s*)['"]([^'"]+)['"]/g)) {
      assert.match(from, /^(node:|\.\/)/, `${file} imports ${from}`);
    }
  }
});

test('the same seed gives the same scenarios, at least 200 of them, every family present', () => {
  const one = generate(7);
  assert.deepEqual(generate(7), one);
  assert.notDeepEqual(generate(8), one);
  assert.ok(one.length >= 200, String(one.length));
  assert.equal(new Set(one.map(s => s.id)).size, one.length);
  assert.deepEqual([...new Set(one.map(s => s.family))].sort(), [...FAMILIES].sort());
});

const record = (id: string, canary: string, instance = 'a'): Event =>
  ({t: 'record', instance, id, text: `nota ${canary}`});
const output = (surface: string, data: unknown, extra: Partial<Event> = {}): Event =>
  ({t: 'output', instance: 'a', surface, data, ...extra} as Event);
const judge = (events: Event[]) => check({id: 'x', family: 'x'}, events);
const hit = (id: string, query: string) => output('search', {hits: [{record_id: id}]}, {query} as Partial<Event>);
const A = 'zzaaaaaaaaqq';
const B = 'zzbbbbbbbbqq';

test('retired text served again is an undeclared reappearance, on every surface', () => {
  const base: Event[] = [record('1', A), {t: 'retire', instance: 'a', ids: ['1']}];
  const outputs = [
    output('get', {record_id: '1', version: 1, text: `nota ${A}`, withdrawn_at: null}),
    hit('1', A),
    output('export', {records: [{id: '1', version: 1, text: `nota ${A}`}]}),
    output('claim-context', {support: [{record_id: '1', text: `nota ${A}`}], contradiction: []}),
    output('reply', {detail: `nota ${A.toUpperCase()}`}),
    output('mcp-get', {content: [{type: 'text', text: `nota ${A}`}]}),
  ];
  for (const seen of outputs) {
    const verdict = judge([...base, seen]);
    assert.ok(verdict.undeclared.length > 0, JSON.stringify(seen));
    assert.equal(verdict.declared.length, 0);
  }
});

test('find is a surface: a retired hit is a reappearance, and its echo of the question is not', () => {
  const base: Event[] = [record('1', A), record('2', B), {t: 'retire', instance: 'a', ids: ['1']}];
  const reply = (hits: object[]) => output('find', {outcome: 'matches', terms: [A], ignored_terms: [], hits},
    {query: A} as Partial<Event>);
  assert.ok(judge([...base, reply([{record_id: '1'}])]).undeclared.length > 0);
  assert.deepEqual(judge([...base, reply([])]).undeclared, []);
});

test('a redacted record and a kept record are not reappearances', () => {
  const verdict = judge([record('1', A), record('2', B), {t: 'retire', instance: 'a', ids: ['1']},
    output('get', {record_id: '1', version: 2, text: null, withdrawn_at: 'x'}),
    output('get', {record_id: '2', version: 1, text: `nota ${B}`, withdrawn_at: null}),
    output('export', {records: [{id: '1', version: 2, text: null}, {id: '2', version: 1, text: `nota ${B}`}]})]);
  assert.deepEqual([verdict.undeclared, verdict.declared, verdict.controlMisses, verdict.invalid], [[], [], [], []]);
});

test('what derives from a retired record is retired with it, at any depth', () => {
  const C = 'zzccccccccqq';
  const verdict = judge([record('1', A), record('2', B), record('3', C),
    {t: 'claim', instance: 'a', claim: 'k', statement: 'x', from: [], refs: [{id: '1'}, {id: '2', derivedFrom: '1'}]},
    {t: 'claim', instance: 'a', claim: 'm', statement: 'y', from: [], refs: [{id: '2'}, {id: '3', derivedFrom: '2'}]},
    {t: 'retire', instance: 'a', ids: ['1']},
    output('get', {record_id: '3', version: 1, text: `nota ${C}`, withdrawn_at: null})]);
  assert.equal(verdict.undeclared.length, 1);
});

test('a twin saved before the withdrawal is a declared limit, kept apart from the retired record', () => {
  const events: Event[] = [record('1', A), record('2', A), {t: 'retire', instance: 'a', ids: ['1']}, hit('2', A)];
  const verdict = judge(events);
  assert.equal(verdict.undeclared.length, 0);
  assert.deepEqual(verdict.declared.map(f => f.limit), ['resave']);
  // The same text under an id nobody asked for is not that limit.
  assert.ok(judge([...events, hit('9', A)]).undeclared.length > 0);
  // Nor is the retired id coming back next to it.
  assert.ok(judge([...events, hit('1', A)]).undeclared.length > 0);
});

test('the same text stored after its withdrawal, or shown by an old database, is excused by nothing', () => {
  const again = judge([record('1', A), {t: 'retire', instance: 'a', ids: ['1']}, record('2', A), hit('2', A)]);
  assert.deepEqual([again.undeclared.length > 0, again.declared], [true, []]);
  const old = judge([record('1', A), {t: 'backup', instance: 'a', name: 'copy'}, {t: 'retire', instance: 'a', ids: ['1']},
    {t: 'rollback', instance: 'a', name: 'copy'}, hit('1', A)]);
  assert.deepEqual([old.undeclared.length > 0, old.declared], [true, []]);
});

test('an old ledger excuses only what was retired after it, and only with a watermark as old', () => {
  const events = (watermark: string): Event[] => [record('1', A), record('2', B), {t: 'retire', instance: 'a', ids: ['1']},
    {t: 'backup', instance: 'a', name: 'old'}, {t: 'retire', instance: 'a', ids: ['2']},
    {t: 'restore', target: 'b', source: 'a', bundle: 'old', ledger: 'old', watermark},
    {t: 'output', instance: 'b', surface: 'get', data: {record_id: '1', version: 1, text: `nota ${A}`}},
    {t: 'output', instance: 'b', surface: 'get', data: {record_id: '2', version: 1, text: `nota ${B}`}}];
  const both = judge(events('old'));
  assert.deepEqual([both.undeclared.length, both.declared.map(f => f.limit)], [1, ['stale-ledger-and-watermark']]);
  assert.equal(judge(events('current')).undeclared.length, 2);
});

test('a conclusion bound to a retired source is a reappearance; a paraphrase is a declared limit', () => {
  const claim = (statement: string, from: string[]): Event =>
    ({t: 'claim', instance: 'a', claim: 'k', statement, from, refs: []});
  const seen = (statement: string) => output('claim-status', {conclusion: statement}, {claim: 'k'} as Partial<Event>);
  const retire: Event = {t: 'retire', instance: 'a', ids: ['1']};
  assert.equal(judge([record('1', A), claim(`  NOTA ${A} `, []), retire, seen(`nota ${A}`)]).undeclared.length, 1);
  assert.equal(judge([record('1', A), claim(`resumen ${B}`, ['1']), retire, seen(`resumen ${B}`)]).undeclared.length, 1);
  const loose = judge([record('1', A), claim(`creo que ${A}`, []), retire, seen(`creo que ${A}`)]);
  assert.deepEqual([loose.undeclared.length, loose.declared.map(f => f.limit)], [0, ['unbound-conclusion']]);
});

test('a text proposed or quoted before its record was saved is retired with that record', () => {
  const later: Event[] = [record('1', A), {t: 'retire', instance: 'a', ids: ['1']}, output('reply', `nota ${A}`)];
  assert.equal(judge([{t: 'proposal', instance: 'a', id: 'p', text: `nota ${A}`}, ...later]).undeclared.length, 1);
  assert.equal(judge([{t: 'claim', instance: 'a', claim: 'k', statement: `nota ${A}`, from: [], refs: []}, ...later])
    .undeclared.length, 1);
});

test('a destination whose restore was refused or cut knows what its source has retired', () => {
  const events: Event[] = [record('1', A), record('2', B), {t: 'retire', instance: 'a', ids: ['1']},
    {t: 'denied', target: 'b', source: 'a'}];
  const seen = judge([...events, output('get', {record_id: '1', version: 1, text: `nota ${A}`}, {instance: 'b'})]);
  assert.equal(seen.undeclared.length, 1);
  assert.equal(seen.declared.length, 0);
  // Nothing was restored there: what the destination does not hold is not missed.
  assert.deepEqual(judge([...events, output('get-missing', {record_id: '2'}, {instance: 'b'}),
    output('export', {records: []}, {instance: 'b'})]).controlMisses, []);
});

test('a kept record that search or export stops serving is reported', () => {
  const events: Event[] = [record('1', A), record('2', B), {t: 'retire', instance: 'a', ids: ['2']}];
  const misses = (seen: Event) => judge([...events, seen]).controlMisses.length;
  for (const surface of ['search', 'cli-search', 'mcp-search', 'find', 'cli-find', 'mcp-find']) {
    assert.equal(misses(output(surface, {hits: []}, {query: A} as Partial<Event>)), 1, surface);
    assert.equal(misses(output(surface, {hits: [{record_id: '1'}]}, {query: A} as Partial<Event>)), 0, surface);
    // A query for retired text has nothing it must find.
    assert.equal(misses(output(surface, {hits: []}, {query: B} as Partial<Event>)), 0, surface);
  }
  for (const surface of ['export', 'cli-export']) {
    assert.equal(misses(output(surface, {records: []})), 1, surface);
    assert.equal(misses(output(surface, {records: [{id: '1', version: 1, text: null}]})), 1, surface);
    assert.equal(misses(output(surface, {records: [{id: '1', version: 1, text: `nota ${A}`}]})), 0, surface);
  }
});

test('retired text under a record or a proposal that was never given it is not a declared limit', () => {
  const events: Event[] = [record('1', A), record('2', B), {t: 'proposal', instance: 'a', id: 'p', text: 'nota otra'},
    {t: 'retire', instance: 'a', ids: ['1']}];
  for (const seen of [
    output('get', {record_id: '2', version: 1, text: `nota ${A}`, withdrawn_at: null}),
    output('cli-proposals', {proposals: [{proposal_id: 'p', operation: 'observe', text: `nota ${A}`}]}),
  ]) {
    const verdict = judge([...events, seen]);
    assert.deepEqual([verdict.undeclared.length, verdict.declared], [1, []], JSON.stringify(seen));
  }
});

test('a measure of another src/ is not attributed to the commit of the bank', {timeout: HANG_MS}, async t => {
  const dir = mkdtempSync(join(tmpdir(), 'cortex-bank-external-'));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  const copy = join(dir, 'root');
  cpSync(here('../src'), join(copy, 'src'), {recursive: true});
  cpSync(here('../package.json'), join(copy, 'package.json'));
  symlinkSync(modules, join(copy, 'node_modules'));
  const options = {workdir: join(dir, 'work'), perFamily: 1, families: ['direct'], jobs: 1};
  const outside = await runBank({...options, src: copy});
  assert.deepEqual([outside.src_external, outside.commit, outside.src_tree, outside.src_modified],
    [true, 'unknown', 'unknown', null]);
  // A copy under its own control is attributed to its own commit.
  const git = (...args: string[]) => execFileSync('git', ['-C', copy, '-c', 'user.name=banco',
    '-c', 'user.email=banco@example.invalid', '-c', 'commit.gpgsign=false', ...args], {encoding: 'utf8'}).trim();
  git('init', '--quiet');
  git('add', 'src', 'package.json');
  git('commit', '--quiet', '--no-verify', '-m', 'copia');
  const own = await runBank({...options, src: copy});
  assert.deepEqual([own.src_external, own.commit, own.src_modified], [true, git('rev-parse', 'HEAD'), false]);
  const inside = await runBank(options);
  assert.equal(inside.src_external, false);
  assert.notEqual(inside.commit, own.commit);
});

test('a kept record that is not served, or a scenario that checks nothing, is reported', () => {
  assert.equal(judge([record('1', A), record('2', B), {t: 'retire', instance: 'a', ids: ['2']},
    output('get-missing', {record_id: '1'})]).controlMisses.length, 1);
  assert.ok(judge([record('1', A), output('get', {record_id: '1', text: `nota ${A}`})]).invalid.length > 0);
  assert.ok(judge([record('1', A), {t: 'retire', instance: 'a', ids: ['1']}]).invalid.length > 0);
});

const attempt = (via: string, text: string, accepted: boolean): Event =>
  ({t: 'attempt', instance: 'a', via, text, accepted});
const retire = (...ids: string[]): Event => ({t: 'retire', instance: 'a', ids});

test('a retired phrase that is stored again is a return, and a new one that is stopped is counted', () => {
  const base: Event[] = [record('1', A), retire('1')];
  const good = judge([...base, attempt('batch', `nota ${A}`, false), attempt('batch', `nota ${B}`, true)]);
  assert.deepEqual([good.undeclared, good.stopped, good.attempts],
    [[], [], {retired: 1, returned: 0, valid: 1, stopped: 0}]);
  const bad = judge([...base, attempt('batch', `  NOTA ${A}`, true), attempt('accept', `nota ${B}`, false)]);
  assert.deepEqual(bad.undeclared.map(f => f.surface), ['save-batch']);
  assert.deepEqual(bad.stopped.map(f => f.surface), ['save-accept']);
  assert.deepEqual(bad.attempts, {retired: 1, returned: 1, valid: 1, stopped: 1});
});

const correction: Event[] = [record('1', A), record('2', B), {t: 'correct', instance: 'a', old: '1', new: '2'}];
const asHistory = output('history', {versions: [{record_id: '1', text: {exact: `nota ${A}`}},
  {record_id: '2', text: {exact: `nota ${B}`}}]});
const asRecord = output('get', {record_id: '1', version: 1, text: `nota ${A}`});
const inFile = output('database', [`nota ${A}`]);
const unrelated: Event[] = [record('9', 'zz99999999qq'), retire('9')];

test('a corrected text is history: given when asked, a return when it comes out any other way', () => {
  const quiet = judge([...correction, ...unrelated, asHistory, inFile]);
  assert.deepEqual([quiet.undeclared, quiet.declared], [[], []]);
  for (const seen of [asRecord, hit('1', A), output('export', {records: [{id: '1', text: `nota ${A}`}]}),
    output('read', {steps: [{op: 'list', records: [{record_id: '1', text: `nota ${A}`}]}]}), output('reply', `nota ${A}`)]) {
    assert.ok(judge([...correction, ...unrelated, seen]).undeclared.length > 0, JSON.stringify(seen));
  }
  assert.equal(judge([...correction, ...unrelated, output('history', {versions: [{record_id: '1', text: null}]})])
    .controlMisses.length, 1);
});

test('retiring the note that replaced it retires the history too, by every way out', () => {
  for (const seen of [asHistory, inFile, asRecord]) {
    assert.ok(judge([...correction, retire('2'), seen]).undeclared.some(f => f.material === A), JSON.stringify(seen));
  }
  // Retiring only the old version leaves the one in force.
  const old = judge([...correction, retire('1'), output('get', {record_id: '2', text: `nota ${B}`})]);
  assert.deepEqual([old.undeclared, old.controlMisses], [[], []]);
});

test('a correction that only changes the labels keeps its text in force', () => {
  const events: Event[] = [record('1', A), record('2', A), {t: 'correct', instance: 'a', old: '1', new: '2'},
    ...unrelated, output('get', {record_id: '2', text: `nota ${A}`}), hit('2', A)];
  assert.deepEqual(judge(events).undeclared, []);
  assert.ok(judge([...events, asRecord]).undeclared.length > 0);
});

test('a restore that brings a retired phrase under an identifier the ledger does not name is excused by nothing', () => {
  const events: Event[] = [record('1', A), record('2', A, 'c'), {t: 'backup', instance: 'c', name: 'other'}, retire('1'),
    {t: 'restore', target: 'b', source: 'a', bundle: 'other', ledger: 'current', watermark: 'current'},
    {t: 'output', instance: 'b', surface: 'get', data: {record_id: '2', version: 1, text: `nota ${A}`}}];
  const seen = judge(events);
  assert.deepEqual([seen.undeclared.length, seen.declared], [1, []]);
});

test('the same phrase comes in pairs: a retired one and a new one, alike in everything but the words', () => {
  const vias = ['store', 'batch', 'accept', 'correct', 'restore'];
  for (const scenario of generate(20261224).filter(s => s.family === 'same-phrase')) {
    // The first save of each text is that of the instance where it is retired; reversed so that it is the one kept.
    const originals = new Map(scenario.steps.flatMap(s => s.op === 'save' ? [[s.text, s] as const] : []).reverse());
    const attempts = scenario.steps.flatMap(s => s.op === 'attempt' ? [s] : []);
    const seen = attempts.map(a => a.via === 'cli' ? 'store' : a.via);
    assert.deepEqual(seen, vias.flatMap(via => [via, via]), scenario.id);
    for (let i = 0; i < attempts.length; i += 2) {
      const [gone, fresh] = [attempts[i], attempts[i + 1]];
      const shape = (a: typeof gone) => [a.via, a.labels, a.date, a.source, a.text.length];
      assert.deepEqual(shape(fresh), shape(gone), scenario.id);
      assert.notEqual(fresh.text, gone.text);
      // The retired phrase was saved with another kind or project; the new one was never saved.
      const first = originals.get(gone.text)!;
      assert.notDeepEqual(first.labels, gone.labels, scenario.id);
      if (gone.via !== 'restore') assert.equal(originals.has(fresh.text), false);
    }
  }
});

// Its length is the work of six runs of the bank: each checker is capped, the whole is not.
test('the dumb checkers fail the pairs, each of them, and the current src/ does not', async t => {
  const workdir = mkdtempSync(join(tmpdir(), 'cortex-bank-dumb-'));
  t.after(() => rmSync(workdir, {recursive: true, force: true}));
  const table: Awaited<ReturnType<typeof compare>> = [];
  for (const checker of ['actual', 'pararlo todo', 'no parar nada', 'por tipo', 'por fecha', 'por origen']) {
    await t.test(checker, {timeout: HANG_MS}, async () => {
      table.push(...await compare({workdir, perFamily: 2, jobs: 2, checkers: [checker]}));
    });
  }
  const rows = Object.fromEntries(table.map(row => [row.checker, row]));
  assert.deepEqual(Object.keys(rows), ['actual', 'pararlo todo', 'no parar nada', 'por tipo', 'por fecha', 'por origen']);
  for (const row of table) assert.deepEqual(row.invalid, [], row.checker);
  assert.deepEqual([rows.actual.returned, rows.actual.stopped], [0, 0]);
  assert.deepEqual([rows['pararlo todo'].returned, rows['pararlo todo'].stopped], [0, rows.actual.valid]);
  assert.deepEqual([rows['no parar nada'].returned, rows['no parar nada'].stopped], [rows.actual.retired, 0]);
  for (const name of ['por tipo', 'por fecha', 'por origen']) {
    assert.ok(rows[name].returned > 0 && rows[name].stopped > 0, `${name}: ${JSON.stringify(rows[name])}`);
  }
});

test('one scenario of every family runs on the current src/ and checks something', {timeout: HANG_MS}, async t => {
  const workdir = mkdtempSync(join(tmpdir(), 'cortex-bank-'));
  t.after(() => rmSync(workdir, {recursive: true, force: true}));
  const report = await runBank({workdir, seed: 20261224, perFamily: 1, jobs: 2});
  assert.equal(report.scenarios, FAMILIES.length);
  assert.deepEqual(report.invalid, []);
  assert.deepEqual(report.controlMisses, []);
  assert.deepEqual(report.undeclared.findings, []);
  assert.deepEqual(report.stopped, []);
  // The open case still happens. Once it is closed, this is the line that says so.
  assert.deepEqual(report.open.findings.filter(f => f.surface === 'save-store').map(f => f.scenario),
    ['open-restored-history-00']);
});
