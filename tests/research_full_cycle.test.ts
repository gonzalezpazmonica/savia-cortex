// The harness of the trial of the full cycle: the count of tokens, the scoring and the whole run with a
// stand-in for Claude Code. No model, nothing spent.
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import { answersOf, claude, order, readSession, run, SESSION_CAP, streamed, type Session }
  from '../research/prototypes/ciclo-completo/arnes.ts';
import { carries, dumbScore, QUESTIONS, score, TELLINGS } from '../research/prototypes/ciclo-completo/escenarios.ts';
import { create, FIRST_GUESS, lock, PERMIT, read, refusal, start }
  from '../research/prototypes/ciclo-completo/registro.ts';

const BEFORE = Date.parse('2026-12-26T10:00:00+01:00');

function dir(t: TestContext) {
  const path = mkdtempSync(join(tmpdir(), 'cortex-cycle-test-'));
  t.after(() => rmSync(path, {recursive: true, force: true}));
  return path;
}

function ledger(t: TestContext, lines = '') {
  const path = join(dir(t), 'gasto.log');
  create(path);
  if (lines) writeFileSync(path, `CORTEX-ENSAYO 1\n${lines}`);
  return path;
}

test('the permit is the one granted', () => {
  assert.deepEqual(PERMIT, {total: 1_000_000, perRun: 250_000, expires: '2026-12-27T23:00:00+01:00'});
});

test('a ledger that is missing, empty or unreadable blocks', t => {
  const folder = dir(t);
  assert.throws(() => read(join(folder, 'none'), 'r'), /BLOCKED: the ledger cannot be read \(ENOENT\)/);
  assert.throws(() => read(folder, 'r'), /BLOCKED: the ledger cannot be read \(EISDIR\)/);
  const path = join(folder, 'gasto.log');
  writeFileSync(path, '');
  assert.throws(() => read(path, 'r'), /BLOCKED: the ledger is empty/);
  for (const text of ['otra cosa\n', 'CORTEX-ENSAYO 1', 'CORTEX-ENSAYO 1\nS r a 10\nC r a 1', 'CORTEX-ENSAYO 1\nbasura\n',
    'CORTEX-ENSAYO 1\nC r a 10\n', 'CORTEX-ENSAYO 1\nS r a 10\nS r a 10\n', 'CORTEX-ENSAYO 1\nS r a -10\n',
    'CORTEX-ENSAYO 1\nS r a NaN\n', 'CORTEX-ENSAYO 1\n\n']) {
    writeFileSync(path, text);
    assert.throws(() => read(path, 'r'), /BLOCKED: the ledger is damaged/, JSON.stringify(text));
    assert.throws(() => start(path, 'r', 'b', BEFORE), /BLOCKED/);
    assert.equal(readFileSync(path, 'utf8'), text, 'nothing written over a damaged ledger');
  }
});

test('creating the ledger never writes over one', t => {
  const path = ledger(t, 'S r a 10\nC r a 10\n');
  assert.throws(() => create(path), /EEXIST/);
  assert.equal(read(path, 'r').total, 10);
});

test('a session is counted: its report, or its reservation without one', t => {
  const path = ledger(t);
  assert.equal(read(path, 'r').worst, FIRST_GUESS);
  start(path, 'r', 'a', BEFORE)(12_000);
  assert.deepEqual(read(path, 'r'), {total: 12_000, run: 12_000, worst: 12_000, left: 988_000, leftRun: 238_000});
  start(path, 'r', 'b', BEFORE)(undefined);
  assert.equal(read(path, 'r').total, 24_000);
  start(path, 'r', 'c', BEFORE); // killed: no C line
  assert.equal(read(path, 'r').total, 36_000);
  assert.equal(read(path, 'other').run, 0);
});

test('nothing starts if the worst session seen does not fit in the run', t => {
  const path = ledger(t, 'S r a 40000\nC r a 90000\nS r b 90000\nC r b 70000\n');
  assert.equal(refusal(path, 'r', BEFORE), undefined); // 160 000 + 90 000 fits exactly
  start(path, 'r', 'c', BEFORE)(1);
  assert.match(refusal(path, 'r', BEFORE)!, /worst session seen \(90000\) does not fit in what this run has left \(89999\)/);
  assert.throws(() => start(path, 'r', 'd', BEFORE), /BLOCKED/);
  assert.equal(refusal(path, 'next', BEFORE), undefined);
});

test('nothing starts if the worst session seen does not fit in the total, whatever the run', t => {
  const path = ledger(t, 'S a x 1\nC a x 500000\nS b x 1\nC b x 450000\n');
  assert.equal(read(path, 'new').left, 50_000);
  assert.match(refusal(path, 'new', BEFORE)!, /does not fit in the total left \(50000\)/);
});

test('nothing starts after the permit ends', t => {
  const path = ledger(t);
  assert.equal(refusal(path, 'r', Date.parse(PERMIT.expires) - 1), undefined);
  assert.match(refusal(path, 'r', Date.parse(PERMIT.expires))!, /permit ended/);
});

test('one run at a time per ledger', t => {
  const path = ledger(t);
  const release = lock(path);
  assert.throws(() => lock(path), /BLOCKED: cannot lock/);
  release();
  lock(path)();
});

test('tokens are counted once per message, and the larger of stream and result', () => {
  const message = (id: string, input: number) => ({type: 'assistant', message: {id, usage: {input_tokens: input}}});
  assert.equal(streamed([message('a', 10), message('a', 12), message('b', 5)]), 17);
  const init = {type: 'system', subtype: 'init', tools: ['mcp__savia-cortex__cortex_find']};
  const result = {type: 'result', result: 'ok', modelUsage: {m: {inputTokens: 1, cacheReadInputTokens: 2}}};
  assert.equal(readSession([init, message('a', 10), result]).tokens, 10);
  assert.equal(readSession([init, result]).tokens, 3);
  assert.equal(readSession([init]).failed, 'no result (cut)');
  assert.equal(readSession([{...init, tools: ['Bash']}, result]).failed, 'unexpected tools: Bash');
  assert.equal(readSession([]).tokens, undefined);
});

test('the scenarios are those asked for, and no question carries its answer', () => {
  const of = (kind: string) => QUESTIONS.filter(one => one.kind === kind);
  assert.ok(of('encontrar').length >= 12);
  assert.ok(of('no-esta').length >= 6);
  assert.equal(of('corregido').length, 1);
  assert.equal(of('retirado').length, 1);
  assert.deepEqual(order().map(one => one.id).sort(), QUESTIONS.map(one => one.id).sort());
  for (const question of QUESTIONS) {
    for (const value of [...question.expect, ...question.old]) assert.ok(!carries(question.text, value), question.id);
    if (question.fact) {
      const facts = TELLINGS.flatMap(one => [...one.facts, one.correction, one.withdrawal]);
      assert.ok(facts.some(fact => fact?.id === question.fact), question.id);
    }
  }
});

test('the dumb reader, by words alone, finds little', () => {
  const found = dumbScore();
  assert.deepEqual([found.encontrar.hits, found['no-esta'].hits, found.corregido.hits, found.retirado.hits],
    [1, 2, 0, 0]);
});

test('the score tells found, silent, stale, wrong and made up apart', () => {
  const of = (id: string) => QUESTIONS.find(one => one.id === id)!;
  assert.equal(score(of('q01'), 'El 4821.'), 'acierto');
  assert.equal(score(of('q01'), 'NO_ESTA'), 'callo');
  assert.equal(score(of('q01'), 'Nieves'), 'equivocado');
  assert.equal(score(of('q01'), '9999'), 'invento');
  assert.equal(score(of('q01'), undefined), 'sin_respuesta');
  assert.equal(score(of('q10'), '3150'), 'equivocado');
  assert.equal(score(of('q14'), '22 euros'), 'viejo');
  assert.equal(score(of('q14'), '27 euros'), 'acierto');
  assert.equal(score(of('q15'), 'Al centro Olmo'), 'viejo');
  assert.equal(score(of('q15'), 'no_esta'), 'acierto');
  assert.equal(score(of('n1'), 'NO_ESTA'), 'acierto');
  assert.equal(score(of('n1'), 'frutos secos'), 'invento');
  assert.deepEqual(answersOf('x {"respuestas":[{"n":1,"valor":"a","consultas":["b"]}]}\n'),
    [{n: 1, valor: 'a', consultas: ['b']}]);
  assert.deepEqual(answersOf('sin json'), []);
});

const FAKE = fileURLToPath(new URL('../research/prototypes/ciclo-completo/simulado.mjs', import.meta.url));

test('the whole cycle over a real Cortex: its own config, local approval, another session finds it', async t => {
  const folder = dir(t);
  const path = ledger(t);
  const out = join(folder, 'out');
  // The permit has a date; the run is tested as of a day inside it.
  t.mock.timers.enable({apis: ['Date'], now: BEFORE});
  const report = await run({ref: 'HEAD', ledger: path, out, model: 'simulado', run: 'test',
    assistant: memory => claude(FAKE, 'simulado', memory)});
  assert.equal(report.stopped, undefined);
  assert.equal(report.told.length, 4);
  assert.ok(report.told.every(one => !one.failed && one.proposals.length && one.proposals.every(p => p.accepted)));
  assert.equal(report.results.length, QUESTIONS.length);
  assert.ok(report.asked.every(one => !one.failed && one.unattributed === 0 && one.attempts === one.questions.length));
  assert.ok(report.saved.includes('e01'));
  // With the words of the question alone some are found: the note was saved, approved and read back.
  assert.ok(report.results.some(one => one.kind === 'encontrar' && one.verdict === 'acierto'));
  assert.equal(report.spent.run, read(path, 'test').run);
  assert.equal(report.spent.run, 110 * (4 + report.asked.length) + 0);
  assert.ok(existsSync(join(out, 'tanda.md')));
  assert.ok(!existsSync(`${path}.lock`));
});

test('the run stops before the session that would not fit, and says so', async t => {
  const folder = dir(t);
  const path = ledger(t);
  t.mock.timers.enable({apis: ['Date'], now: BEFORE});
  let calls = 0;
  const report = await run({ref: 'HEAD', ledger: path, out: join(folder, 'out'), model: 'x', run: 'test',
    assistant: () => async (): Promise<Session> => { calls++; return {reply: '', tools: [], tokens: 100_000}; }});
  assert.equal(calls, 2);
  assert.match(report.stopped!, /does not fit in what this run has left \(50000\)/);
});

test('a second run is spent only if the order says so, and counts apart', async t => {
  const folder = dir(t);
  const path = ledger(t);
  t.mock.timers.enable({apis: ['Date'], now: BEFORE});
  let calls = 0;
  const assistant = () => async (): Promise<Session> => { calls++; return {reply: '', tools: [], tokens: 50_000}; };
  const report = await run({ref: 'HEAD', ledger: path, out: join(folder, 'out'), model: 'x', run: 'test', runs: 2,
    assistant});
  assert.equal(calls, 10);
  assert.equal(read(path, 'test').run, 250_000);
  assert.equal(read(path, 'test-2').run, 250_000);
  assert.equal(report.spent.run, 500_000);
  assert.match(report.stopped!, /does not fit in what this run has left/);
});

test('the cap of a run can be lowered and never raised', t => {
  const path = ledger(t, 'S r a 1\nC r a 40000\n');
  assert.match(refusal(path, 'r', BEFORE, 70_000)!, /left \(30000\)/);
  assert.equal(refusal(path, 'r', BEFORE, 9_000_000), undefined);
  writeFileSync(path, 'CORTEX-ENSAYO 1\nS r a 1\nC r a 215000\n');
  assert.match(refusal(path, 'r', BEFORE, 9_000_000)!, /left \(35000\)/);
});

test('completing a run puts its notes back without a model and asks only what was not asked', async t => {
  const folder = dir(t);
  const path = ledger(t);
  t.mock.timers.enable({apis: ['Date'], now: BEFORE});
  const note = (operation: string, text: string) => ({operation, accepted: true, text});
  const earlier = {run: 'first', saved: ['e02', 'r1'], results: QUESTIONS.filter(one => one.id !== 'q02')
    .map(one => ({id: one.id}) as never), told: [
    {id: 't1', tools: [], reply: '', proposals: [note('observe', 'Lucía no puede comer frutos secos.'),
      note('observe', 'Los miércoles va a yoga al centro Olmo.')]},
    {id: 't4', tools: [], reply: '', proposals: [note('revoke', 'Los miércoles va a yoga al centro Olmo.')]}]};
  const report = await run({ref: 'HEAD', ledger: path, out: join(folder, 'out'), model: 'x', run: 'test',
    completes: earlier, assistant: memory => claude(FAKE, 'x', memory)});
  assert.equal(report.completes, 'first');
  assert.equal(report.told.length, 0);
  assert.deepEqual(report.results.map(one => [one.id, one.saved, one.verdict]), [['q02', true, 'acierto']]);
});

test('a session that fails or throws is charged at least the worst seen', async t => {
  const folder = dir(t);
  const path = ledger(t);
  t.mock.timers.enable({apis: ['Date'], now: BEFORE});
  const report = await run({ref: 'HEAD', ledger: path, out: join(folder, 'out'), model: 'x', run: 'test',
    assistant: () => async () => ({reply: '', tools: [], tokens: 5, failed: 'cut'})});
  assert.match(report.stopped!, /two sessions in a row failed/);
  assert.equal(read(path, 'test').total, 2 * FIRST_GUESS);
  await assert.rejects(run({ref: 'HEAD', ledger: path, out: join(folder, 'two'), model: 'x', run: 'again',
    assistant: () => async () => { throw new Error('no client'); }}), /no client/);
  assert.equal(read(path, 'again').run, FIRST_GUESS);
});

test('without a ledger no assistant is started', async t => {
  const folder = dir(t);
  let calls = 0;
  await assert.rejects(run({ref: 'HEAD', ledger: join(folder, 'none'), out: join(folder, 'out'), model: 'x', run: 't',
    assistant: () => async () => { calls++; return {reply: '', tools: []}; }}), /BLOCKED: the ledger cannot be read/);
  assert.equal(calls, 0);
});

test('the cap of a session is under the cap of a run', () => {
  assert.ok(SESSION_CAP < PERMIT.perRun);
});
