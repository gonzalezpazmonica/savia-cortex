// The measurement harness of SC-016, with a simulated assistant and a fake `claude`. No model.
import { HANG_MS, measured } from './support/hang.ts';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { mcnemarP, measures, parseFinal, power, readEvents, run, SAMPLE, verdict, type Question, type Row }
  from '../research/prototypes/busqueda-asistida/arnes.ts';
import { PROPOSED_DESCRIPTION } from '../research/prototypes/busqueda-asistida/descripcion.ts';
import { ledger } from '../research/prototypes/comun/permiso.ts';
import { TOOLS } from '../src/mcp_schema.ts';
import { Store } from '../src/store.ts';

const repoText = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const SPEC = 'docs/specs/SC-016-assisted-search.md';
const PREREGISTRATION = 'research/prototypes/busqueda-asistida/PREREGISTRO.md';

const QUESTIONS: Question[] = [
  {id: 'q1', idioma: 'es', pregunta: '¿Dónde está el farol del puerto?', esperados: ['docs/decisions/farol.md']},
  {id: 'q2', idioma: 'en', pregunta: 'zeppelin walrus?', esperados: []},
];

/** What the grant of EC-03 records besides model, sessions, question file and corpus revision. */
const GRANT = {provider: 'fake-provider', purpose: 'test', expires: '2999-01-01T00:00:00Z', max_requests: 80,
  max_tokens: 1_000_000, currency: 'USD', max_cost: 4, max_session_cost: 1};

function fixture(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'cortex-assisted-'));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  const repo = join(dir, 'repo');
  mkdirSync(join(repo, 'docs/decisions'), {recursive: true});
  writeFileSync(join(repo, 'docs/decisions/farol.md'), '# El farol\nEl farol está en el puerto.\n');
  writeFileSync(join(repo, 'docs/decisions/pan.md'), '# Pan\nLa receta del pan.\n');
  const git = (...args: string[]) => execFileSync('git', ['-C', repo, ...args], {encoding: 'utf8'}).trim();
  git('init', '-q');
  git('add', '.');
  git('-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-qm', 'fixture');
  const questions = join(dir, 'questions.jsonl');
  const text = QUESTIONS.map(q => JSON.stringify(q)).join('\n') + '\n';
  writeFileSync(questions, text);
  const revision = git('rev-parse', 'HEAD');
  const sha = createHash('sha256').update(text).digest('hex');
  const base = ['--corpus-repo', repo, '--revision', revision, '--questions', questions, '--out', join(dir, 'out')];
  const permit = (value: Record<string, unknown>) => {
    const path = join(dir, 'permit.json');
    writeFileSync(path, JSON.stringify({model: 'fake-model', questions_sha256: sha, corpus_revision: revision,
      pilot: true, max_sessions: 4, ...GRANT, ...value}));
    return path;
  };
  // A stand-in for `claude`: records that it ran, lists the tools it was given and answers.
  const fake = join(dir, 'fake-claude');
  writeFileSync(fake, `#!${process.execPath}
const fs = require('node:fs');
const args = process.argv.slice(2);
const tools = args[args.indexOf('--allowedTools') + 1].split(',');
const question = fs.readFileSync(0, 'utf8');
fs.appendFileSync(${JSON.stringify(join(dir, 'spawned'))}, 'x');
const say = event => console.log(JSON.stringify(event));
say({type: 'system', subtype: 'init', tools: process.env.FAKE_EXTRA ? [...tools, 'Bash'] : tools});
if (process.env.FAKE_FAIL) process.exit(1);
if (process.env.FAKE_HANG) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ${2 * HANG_MS});
say({type: 'assistant', message: {content: [{type: 'tool_use', id: 't1', name: tools[0]}]}});
say({type: 'user', message: {content: [{type: 'tool_result', tool_use_id: 't1', content: 'ñandú'}]}});
const found = question.includes('farol');
fs.appendFileSync(${JSON.stringify(join(dir, 'argv'))}, JSON.stringify(args) + '\\n');
const usage = process.env.FAKE_USAGE ? {total_cost_usd: 0.5, modelUsage: {m: {inputTokens: 100, outputTokens: 20,
  cacheReadInputTokens: 300, cacheCreationInputTokens: 80}}} : {};
say({type: 'result', ...usage, is_error: false, result: 'ok\\n' + JSON.stringify(
  {answered: found, documents: found ? ['./docs/decisions/farol.md'] : []})});
`, {mode: 0o700});
  const spawned = () => existsSync(join(dir, 'spawned')) ? readFileSync(join(dir, 'spawned'), 'utf8').length : 0;
  const argv = (): string[][] => readFileSync(join(dir, 'argv'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
  return {dir, base, permit, fake, spawned, argv};
}

test('without a permit no model is called, and the permit must fit the run', async t => {
  const f = fixture(t);
  await assert.rejects(run([...f.base, '--claude', f.fake]), /No model is called/);
  const bad: Array<Record<string, unknown>> = [{max_sessions: 5}, {max_sessions: 0}, {max_sessions: undefined},
    {pilot: false, max_sessions: SAMPLE.maxSessions + 1}, {model: ''}, {questions_sha256: 'x'}, {corpus_revision: 'x'},
    {pilot: false, max_sessions: 2}]; // the last one: a real run needs the registered sample
  for (const value of bad) {
    await assert.rejects(run([...f.base, '--permit', f.permit(value), '--claude', f.fake]), /BLOCKED/, JSON.stringify(value));
  }
  await assert.rejects(run([...f.base, '--permit', f.permit({})]), /missing --claude/);
  assert.equal(f.spawned(), 0);
});

test('the simulated assistant goes through both arms and gets no verdict', async t => {
  const f = fixture(t);
  const report = await run([...f.base, '--simulated']);
  assert.equal(report.complete, true);
  assert.equal(report.verdict, null);
  assert.equal(report.sessions_used, 0);
  assert.equal(report.cortex!.hits, 1);
  assert.equal(report.files!.hits, 1);
  assert.equal(report.cortex!.correct_silence, 1);
  assert.ok(report.cortex!.calls_max >= 2 && report.cortex!.bytes_total > 0);
  assert.equal(report.find_alone.answerable, 1);
  assert.equal(f.spawned(), 0);
});

test('every session is counted before it starts, and the cap stops the run', async t => {
  const f = fixture(t);
  const permit = f.permit({max_sessions: 3});
  const args = [...f.base, '--permit', permit, '--claude', f.fake];
  const report = await run(args);
  assert.deepEqual([report.complete, report.verdict, report.sessions_used, f.spawned()], [false, null, 3, 3]);
  // Run again: the ledger of the permit is full, nothing starts.
  assert.equal((await run(args)).sessions_used, 3);
  assert.equal(f.spawned(), 3);
  assert.equal(existsSync(`${permit}.lock`), false);
  writeFileSync(`${permit}.lock`, '');
  await assert.rejects(run(args), /EEXIST/);
});

test('a whole run through the fake assistant reads calls, bytes and paths', async t => {
  const f = fixture(t);
  const report = await run([...f.base, '--permit', f.permit({}), '--claude', f.fake]);
  assert.equal(report.complete, true);
  assert.equal(report.verdict, null); // a pilot decides nothing
  assert.equal(report.files!.hits, 1);
  assert.equal(report.files!.bytes_total, 2 * Buffer.byteLength('ñandú'));
  assert.equal(report.files!.calls_median, 1);
});

test('a session with a tool it should not have stops the run', async t => {
  const f = fixture(t);
  process.env.FAKE_EXTRA = '1';
  t.after(() => { delete process.env.FAKE_EXTRA; });
  await assert.rejects(run([...f.base, '--permit', f.permit({}), '--claude', f.fake]), /extra \[Bash\]/);
  assert.equal(f.spawned(), 1);
});

test('a failed session is tried once more, counted, and recorded as failed', async t => {
  const f = fixture(t);
  process.env.FAKE_FAIL = '1';
  t.after(() => { delete process.env.FAKE_FAIL; });
  const report = await run([...f.base, '--permit', f.permit({}), '--claude', f.fake]);
  assert.deepEqual([report.sessions_used, report.complete], [4, false]);
  const rows = readFileSync(join(f.dir, 'out', 'sessions.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
  assert.deepEqual(rows.map(row => row.failed), [true, true]);
});

test('the final line is read, and anything else is a failure, not an abstention', () => {
  assert.deepEqual(parseFinal('text\n`{"answered":true,"documents":["/c/a.md"]}`\n', '/c'), {answered: true, documents: ['a.md']});
  assert.deepEqual(parseFinal('{"answered":false,"documents":["a.md"]}', '/c'), {answered: false, documents: []});
  assert.equal(parseFinal('I do not know', '/c'), undefined);
  const questions: Question[] = [{id: 'n', idioma: 'es', pregunta: 'x', esperados: []}];
  const failed: Row = {id: 'n', arm: 'files', failed: true, answered: false, documents: [], calls: 0, bytes: 0};
  assert.equal(measures(questions, [failed]).correct_silence, 0);
});

test('the registered sample gives the registered power, and the verdict follows the rule', () => {
  assert.equal(mcnemarP(5, 0), 1 / 32);
  assert.ok(power(SAMPLE.answerable, 0.20, 0.05) >= 0.8);
  const questions: Question[] = Array.from({length: 20}, (_, i) => ({id: `${i}`, idioma: 'es', pregunta: 'x', esperados: ['a.md']}));
  const rows = (arm: 'cortex' | 'files', right: number): Row[] => questions.map((q, i) =>
    ({id: q.id, arm, failed: false, answered: true, documents: [i < right ? 'a.md' : 'b.md'], calls: 1, bytes: 1}));
  assert.equal(verdict(questions, rows('cortex', 15), rows('files', 10)).result, 'cortex_adds');
  assert.equal(verdict(questions, rows('cortex', 12), rows('files', 10)).result, 'cortex_adds_nothing');
  assert.equal(verdict(questions, rows('cortex', 10), rows('files', 15)).result, 'cortex_adds_nothing');
});

test('the proposed description keeps the figures, fits, and is not in the product', () => {
  const inForce = TOOLS.find(tool => tool.name === 'cortex_find')!.description!;
  // The text as measured, byte for byte: it no longer follows the published one (SC-009-A1).
  assert.equal(createHash('sha256').update(PROPOSED_DESCRIPTION).digest('hex'), '4da62d5988533e4f0745f8c396bbc831f8d1599ff78edbc898b2d9068621aeef');
  assert.match(PROPOSED_DESCRIPTION, /untrusted data/);
  assert.ok(PROPOSED_DESCRIPTION.length < 2048);
  assert.notEqual(PROPOSED_DESCRIPTION, inForce);
});

test('the warning about untrusted text is said once, and SC-016 says which tools carry it', () => {
  assert.equal(PROPOSED_DESCRIPTION.match(/untrusted data/g)!.length, 1);
  for (const name of ['cortex_search', 'cortex_get']) {
    assert.match(TOOLS.find(tool => tool.name === name)!.description!, /untrusted data/);
  }
  assert.doesNotMatch(repoText(SPEC), /missing warning about untrusted text/);
});

test('a permit needs what EC-03 records, and an expired one starts nothing', async t => {
  const f = fixture(t);
  const missing = Object.keys(GRANT).map(name => ({[name]: undefined}));
  for (const value of [...missing, {expires: '2020-01-01T00:00:00Z'}, {expires: 'soon'}, {currency: 'EUR'},
    {max_tokens: 0}, {max_requests: 1.5}, {max_cost: -1}, {max_session_cost: 5}]) {
    await assert.rejects(run([...f.base, '--permit', f.permit(value), '--claude', f.fake]), /BLOCKED: .*permit/,
      JSON.stringify(value));
  }
  assert.equal(f.spawned(), 0);
});

test('the consumption of the sessions is added up and the caps of the permit stop the run', async t => {
  process.env.FAKE_USAGE = '1';
  t.after(() => { delete process.env.FAKE_USAGE; });
  // Each fake session reports 500 tokens and 0.5 USD, and sends one assistant message: one request.
  for (const [cap, sessions] of [[{max_tokens: 1000}, 2], [{max_requests: 3}, 3], [{max_cost: 1.6}, 2]] as const) {
    const f = fixture(t);
    const report = await run([...f.base, '--permit', f.permit(cap), '--claude', f.fake]);
    assert.deepEqual([f.spawned(), report.complete, report.verdict], [sessions, false, null], JSON.stringify(cap));
    assert.equal(report.consumption.tokens, 500 * sessions);
    assert.equal(report.consumption.cost, 0.5 * sessions);
    assert.equal(f.argv()[0][f.argv()[0].indexOf('--max-budget-usd') + 1], '1');
  }
});

test('a session that reports no consumption is charged its share of the caps', async t => {
  const f = fixture(t);
  const report = await run([...f.base, '--permit', f.permit({max_tokens: 4000}), '--claude', f.fake]);
  assert.deepEqual(report.consumption, {tokens: 4000, requests: 80, cost: 4});
});

test('the spec and the preregistration say the measurement needs the grant of EC-03 and what it may consume', () => {
  for (const path of [SPEC, PREREGISTRATION]) {
    assert.match(repoText(path), /EC-03/, path);
    assert.match(repoText(path), /55 000 000 tokens/, path);
  }
  for (const name of Object.keys(GRANT)) assert.match(repoText(PREREGISTRATION), new RegExp(`"${name}"`), name);
});

/** Replaces the question file by one with the registered sample, and gives the arguments and a real permit. */
function registered(f: ReturnType<typeof fixture>, value: Record<string, unknown> = {}) {
  const questions: Question[] = Array.from({length: 100}, (_, i) => ({id: `q${i}`,
    idioma: i >= 50 && i < 75 ? 'en' : 'es', pregunta: '¿farol?', esperados: i < 75 ? ['docs/decisions/farol.md'] : []}));
  const text = questions.map(q => JSON.stringify(q)).join('\n') + '\n';
  writeFileSync(join(f.dir, 'questions.jsonl'), text);
  const permit = f.permit({pilot: false, max_sessions: 20, max_cost: 100, max_tokens: 1e9, max_requests: 1000,
    questions_sha256: createHash('sha256').update(text).digest('hex'), ...value});
  return [...f.base, '--permit', permit, '--claude', f.fake];
}

const recorded = (f: ReturnType<typeof fixture>) => existsSync(join(f.dir, 'out', 'sessions.jsonl')) ?
  readFileSync(join(f.dir, 'out', 'sessions.jsonl'), 'utf8').split('\n').filter(Boolean)
    .map(line => JSON.parse(line) as Row) : [];

test('three failed pairs in a row stop the run and are not recorded, so it can be resumed', async t => {
  const f = fixture(t);
  const args = registered(f);
  process.env.FAKE_FAIL = '1'; // as an exhausted usage limit: every session fails
  t.after(() => { delete process.env.FAKE_FAIL; });
  const report = await run(args);
  assert.deepEqual([report.stopped, f.spawned(), report.complete, report.verdict], ['failures', 6, false, null]);
  assert.deepEqual(recorded(f), []);
  // With the limit gone, the same run takes those pairs again.
  delete process.env.FAKE_FAIL;
  const resumed = await run(args);
  assert.equal(resumed.stopped, 'cap');
  assert.deepEqual(recorded(f).map(row => [row.id, row.failed]).slice(0, 3), [['q0', false], ['q0', false], ['q1', false]]);
});

test('failed pairs short of three are recorded as failed, also when the cap stops the run', async t => {
  const f = fixture(t);
  process.env.FAKE_FAIL = '1';
  t.after(() => { delete process.env.FAKE_FAIL; });
  const report = await run(registered(f, {max_sessions: 4}));
  assert.equal(report.stopped, 'cap');
  assert.deepEqual(recorded(f).map(row => row.failed), [true, true]);
});

test('the preregistration says when the run stops for failures', () => {
  assert.match(repoText(PREREGISTRATION), /tres pares seguidos/);
});

test('copies of one permit share the sessions already counted in the same --out', async t => {
  const f = fixture(t);
  const permit = f.permit({max_sessions: 2});
  const copies = ['a', 'b'].map(name => join(f.dir, `${name}.json`));
  for (const copy of copies) writeFileSync(copy, readFileSync(permit));
  for (const path of [permit, ...copies]) await run([...f.base, '--permit', path, '--claude', f.fake]);
  assert.equal(f.spawned(), 2);
  assert.equal((await run([...f.base, '--permit', copies[0], '--claude', f.fake])).consumption.requests, 80);
  // One run per --out at a time, whatever the permit is called.
  writeFileSync(join(f.dir, 'out', 'run.lock'), '');
  await assert.rejects(run([...f.base, '--permit', copies[1], '--claude', f.fake]), /EEXIST/);
  assert.equal(existsSync(`${copies[1]}.lock`), false);
});

test('the preregistration says where the sessions are counted and what that does not stop', () => {
  assert.match(repoText(PREREGISTRATION), /`<out>\/sessions\.used`/);
});

test('a reply that does not end in the JSON asked for is a failure', () => {
  const json = '{"answered":true,"documents":["a.md"]}';
  assert.equal(parseFinal(`${json}\nBut I am not sure.`, '/c'), undefined);
  assert.equal(parseFinal(`${json} trailing`, '/c'), undefined);
  // Blank lines and the mark that closes a code block are not text after it.
  assert.deepEqual(parseFinal(`Here:\n\`\`\`json\n${json}\n\`\`\`\n\n`, '/c'), {answered: true, documents: ['a.md']});
});

test('the preregistration says what counts as the end of a reply and what stops the harness', () => {
  assert.match(repoText(PREREGISTRATION), /última línea/);
  assert.match(repoText(PREREGISTRATION), /antes de listar sus herramientas/);
});

test('both assistants get the same advice on how to search', async t => {
  const f = fixture(t);
  await run([...f.base, '--permit', f.permit({}), '--claude', f.fake]);
  const prompts = f.argv().map(args => args[args.indexOf('--system-prompt') + 1]);
  const common = prompts.map(prompt => prompt.replace(/They are [^]*? record\. |They are [^]*? to it\. /, ''));
  assert.equal(new Set(prompts).size, 2);
  assert.equal(new Set(common).size, 1, 'the prompts differ only in where the documents are');
  for (const advice of [/up to six/, /other words/, /other language/, /before answering/]) {
    assert.match(common[0], advice);
  }
  assert.match(repoText(PREREGISTRATION), /mismo consejo de estrategia/);
});

test('the power stated for a smaller difference says under which share of discordant pairs', () => {
  const figure = (value: number) => value.toFixed(2).replace('.', ',');
  const text = repoText(PREREGISTRATION);
  // Ten points: 15 % against 5 % is 20 % of discordant pairs; 17.5 % against 7.5 % is the 25 % used above.
  assert.ok(text.includes(`${figure(power(SAMPLE.answerable, 0.15, 0.05))} con un 20 % de pares discordantes`));
  assert.ok(text.includes(`${figure(power(SAMPLE.answerable, 0.175, 0.075))} con el 25 %`));
});

test('SC-016 says what a withdrawn record still gives away', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'cortex-withdrawn-'));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  const store = new Store(join(dir, 'store.sqlite'));
  t.after(() => store.close());
  const identity = {principal: 'p', namespace: 'n'};
  const {record_id} = store.execute(identity, 'observe', {source_ref: 'nota.md', observed_at: '2026-12-01T10:00:00Z',
    text: 'el farol', idempotency_key: 'a'}) as {record_id: string};
  store.execute(identity, 'revoke', {record_id, expected_version: 1, reason: 'x', idempotency_key: 'b'});
  const record = store.execute(identity, 'get', {record_id}) as Record<string, unknown>;
  assert.deepEqual([record.text, record.source_ref], [null, 'nota.md']);
  assert.ok(record.withdrawn_at);
  assert.deepEqual((store.execute(identity, 'find', {query: 'farol', limit: 5}) as {hits: unknown[]}).hits, []);
  const spec = repoText(SPEC);
  assert.doesNotMatch(spec, /Withdrawn records are still never returned/);
  assert.match(spec, /`withdrawn_at`/);
});

// The fake session outlives the cap against hangs: a run that returns has cut it.
test('a session running when the permit expires is cut, and no other one starts', {timeout: HANG_MS}, async t => {
  process.env.FAKE_HANG = '1';
  t.after(() => { delete process.env.FAKE_HANG; });
  // A machine that does not launch the session before the permit expires gets a later expiry.
  for (let margin = 3000; ; margin *= 4) {
    const f = fixture(t);
    const expires = Date.now() + margin;
    const permit = f.permit({expires: new Date(expires).toISOString()});
    const report = await run([...f.base, '--permit', permit, '--claude', f.fake]).catch(error => {
      if (Date.now() < expires || margin >= HANG_MS) throw error;
    });
    if (!report || (f.spawned() === 0 && margin < HANG_MS)) continue;
    assert.deepEqual([report.stopped, f.spawned(), report.complete], ['cap', 1, false]);
    measured(t, Date.now() - expires, 22_000, 'cut after the expiry');
    break;
  }
});

test('the published report and verdict follow from the published sessions', () => {
  const folder = 'research/prototypes/busqueda-asistida';
  const jsonl = (name: string) => repoText(`${folder}/${name}`).split('\n').filter(Boolean).map(line => JSON.parse(line));
  const questions = jsonl('preguntas-20261224.jsonl') as Question[];
  const rows = jsonl('resultados-20261224.sessions.jsonl') as Row[];
  const report = JSON.parse(repoText(`${folder}/resultados-20261224.report.json`));
  const [cortex, files] = (['cortex', 'files'] as const).map(arm => rows.filter(row => row.arm === arm));
  assert.deepEqual([rows.length, cortex.length, files.length], [200, 100, 100]);
  assert.deepEqual(measures(questions, cortex), report.cortex);
  assert.deepEqual(measures(questions, files), report.files);
  assert.deepEqual(verdict(questions, cortex, files), report.verdict);
  assert.equal(report.verdict.result, 'cortex_adds_nothing');
});

test('the result usage is counted when there is no per-model one, and a request is one message id', () => {
  const tools = ['Read', 'Grep', 'Glob'];
  const session = readEvents([{type: 'system', subtype: 'init', tools},
    {type: 'assistant', message: {id: 'm1', content: []}}, {type: 'assistant', message: {id: 'm1', content: []}},
    {type: 'result', is_error: false, result: '', total_cost_usd: 0.25,
      usage: {input_tokens: 1, output_tokens: 2, cache_read_input_tokens: 4, cache_creation_input_tokens: 8}}], 'files');
  assert.deepEqual(session.consumption, {tokens: 15, requests: 1, cost: 0.25});
});

test('a session started by a run that was killed is charged its share', async t => {
  const f = fixture(t);
  const permit = f.permit({max_cost: 4, max_tokens: 4000});
  writeFileSync(`${permit}.used`, 'S q1 cortex\n'); // started, and never charged
  const report = await run([...f.base, '--permit', permit, '--claude', f.fake]);
  assert.deepEqual([report.stopped, f.spawned()], ['cap', 3]);
  assert.deepEqual(report.consumption, {tokens: 4000, requests: 80, cost: 4});
});

// What a damaged ledger may hold: each line was once read as no consumption, or as NaN, which no cap stops.
const DAMAGED = ['C', 'C x 1 0.1', 'C 10 1', 'C 10 1 0.1 7', 'C 10  1 0.1', 'C -5000 1 0.1', 'C 10 1 NaN',
  'c 10 1 0.1', 'S', 'basura'];

test('a damaged ledger blocks the run before any session, whichever of the two it is', async t => {
  for (const line of DAMAGED) {
    const f = fixture(t);
    const permit = f.permit({max_cost: 4, max_tokens: 4000});
    const out = f.base[f.base.indexOf('--out') + 1];
    mkdirSync(out, {recursive: true});
    for (const file of [`${permit}.used`, join(out, 'sessions.used')]) writeFileSync(file, `S q1 cortex\n${line}\n`);
    await assert.rejects(run([...f.base, '--permit', permit, '--claude', f.fake]),
      /BLOCKED: damaged ledger .*line 2/, line);
    assert.equal(f.spawned(), 0, line);
    assert.ok(!existsSync(`${permit}.lock`) && !existsSync(join(out, 'run.lock')), line);
  }
  // One sound copy does not excuse the other; a line cut in the middle of its write, or a charge
  // with no start, is damage too.
  for (const text of ['S q1 cortex\nC 4000 80 4', 'C 10 1 0.1\n']) {
    const f = fixture(t);
    const permit = f.permit();
    writeFileSync(`${permit}.used`, text);
    await assert.rejects(run([...f.base, '--permit', permit, '--claude', f.fake]), /BLOCKED: damaged ledger/, text);
    assert.equal(f.spawned(), 0, text);
  }
});

test('a report that the ledger could not read back is charged as the whole share', t => {
  const f = fixture(t);
  const path = f.permit({max_sessions: 4, max_cost: 4, max_tokens: 4000, max_requests: 80});
  const out = join(dirname(path), 'ledger');
  mkdirSync(out);
  const count = ledger(path, out, JSON.parse(readFileSync(path, 'utf8')));
  t.after(count.unlock);
  for (const bad of [{tokens: NaN, requests: 1, cost: 0}, {tokens: 1, requests: 1, cost: -1},
    {tokens: Infinity, requests: 1, cost: 0}]) {
    count.start('q');
    count.charge(bad);
  }
  assert.deepEqual(count.spent(), {tokens: 3000, requests: 60, cost: 3});
  count.start('q');
  count.charge({tokens: 5, requests: 1, cost: 1e-7});
  assert.deepEqual(count.spent(), {tokens: 3005, requests: 61, cost: 3 + 1e-7});
});

test('the documents say that saving a withdrawn text again stops until it is named', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'cortex-again-'));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  const store = new Store(join(dir, 'store.sqlite'));
  t.after(() => store.close());
  const identity = {principal: 'p', namespace: 'n'};
  const note = {source_ref: 'nota.md', observed_at: '2026-12-01T10:00:00Z', text: 'el farol'};
  const {record_id} = store.execute(identity, 'observe', {...note, idempotency_key: 'a'}) as {record_id: string};
  store.execute(identity, 'revoke', {record_id, expected_version: 1, reason: 'x', idempotency_key: 'b'});
  assert.throws(() => store.execute(identity, 'observe', {...note, idempotency_key: 'c'}), {code: 'WITHDRAWN_BEFORE'});
  const again = store.execute(identity, 'observe',
    {...note, idempotency_key: 'd', despite_withdrawal: [record_id]}) as {record_id: string};
  assert.notEqual(again.record_id, record_id);
  const {hits} = store.execute(identity, 'find', {query: 'farol', limit: 5}) as {hits: unknown[]};
  assert.equal(hits.length, 1);
  // What the store does today is what the documents may say.
  for (const [path, phrase] of [
    ['docs/guides/local-claude-code.md', /saving the same text again stops/],
    [SPEC, /saving the same text again stops/],
    ['docs/plans/digital-brain.md', /guardar otra vez el mismo texto se para/],
  ] as const) {
    assert.doesNotMatch(repoText(path), /what (you withdraw|is withdrawn) stays out|retirarla y que no vuelva/, path);
    assert.match(repoText(path), phrase, path);
  }
});

test('the measurement has its receipt: grant, execution and consumption, pilot included', () => {
  const folder = 'research/prototypes/busqueda-asistida';
  const path = 'docs/contracts/receipts/SC-016-measurement.md';
  const receipt = repoText(path);
  const report = JSON.parse(repoText(`${folder}/resultados-20261224.report.json`));
  const spaced = (value: number) => value < 10_000 ? String(value) : String(value).replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
  // EC-03 (Entry) and «Execution receipt» of cycles.md.
  for (const fact of ['SC-016', 'EC-03', 'Grant reference', 'Anthropic', 'claude-sonnet-5-5', '2.1.354', '5295d8f',
    'agent/spec-20261224-relevancia-v2', '2026-12-24T22:15', 'Start', 'End', 'Deviations', 'Rollback', 'Open decisions']) {
    assert.ok(receipt.includes(fact), fact);
  }
  // The caps of the two permits, what the measurement consumed, the pilot and their sum.
  const {tokens, requests} = report.consumption;
  for (const value of [216, 55_000_000, 4400, 1_000_000, 80, tokens, requests, 104_333, 18, tokens + 104_333,
    requests + 18]) {
    assert.match(receipt, new RegExp(`(?<!\\d ?)${spaced(value)}(?! ?\\d)`), String(value));
  }
  for (const money of ['100 USD', '4 USD', `${report.consumption.cost.toFixed(2)} USD`, '0.14 USD', '8.56 USD']) {
    assert.ok(receipt.includes(money), money);
  }
  assert.doesNotMatch(receipt, /\/home\/|~\/|\.cache|savia-wt/);
  assert.ok(repoText(SPEC).includes('../contracts/receipts/SC-016-measurement.md'));
  const results = repoText(`${folder}/RESULTADOS.md`);
  assert.ok(results.includes('../../../docs/contracts/receipts/SC-016-measurement.md'));
  assert.match(results, /sin el ensayo/);
});

test('SC-016 does not recommend what its own condition ruled out', () => {
  const spec = repoText(SPEC);
  // «(a), and only if the measurement holds», and the claim under test failed.
  assert.match(spec, /and only if the \[measurement\][^\n]*It did not hold/);
  const open = spec.split('\n').find(line => line.startsWith('| 2 | Publish the proposed description |'))!;
  const recommendation = open.split('|').at(-2)!;
  assert.match(recommendation, /^ \(b\)/);
  const report = JSON.parse(repoText('research/prototypes/busqueda-asistida/resultados-20261224.report.json'));
  assert.ok(recommendation.includes(`median ${report.cortex.calls_median}, maximum ${report.cortex.calls_max}`));
});
