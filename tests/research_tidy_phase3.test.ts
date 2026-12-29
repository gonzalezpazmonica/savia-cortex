// The harness of the measurement of cleaning (research/prototypes/limpieza-fase3), with a made-up model and a made-up
// assistant. No real model, no network outside this machine.
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { run, SAMPLE } from '../research/prototypes/limpieza-fase3/arnes.ts';
import { chanceLimit, examine } from '../research/prototypes/limpieza-fase3/lectores.ts';
import { cases, PILOT, worlds, WORLDS, worldsSha, type World } from '../research/prototypes/limpieza-fase3/mundos.ts';
import { questions } from '../research/prototypes/limpieza-fase3/preguntas.ts';
import { ARMS, isRight, lostFacts, report, resurfaced, signP, type Arm, type ArmRun } from '../research/prototypes/limpieza-fase3/puntuar.ts';
import { answerFor, simulatedAssistant } from '../research/prototypes/limpieza-fase3/simulado.ts';

const ALL = worlds();

function dir(t: TestContext) {
  const path = mkdtempSync(join(tmpdir(), 'cortex-tidy-phase3-'));
  t.after(() => rmSync(path, {recursive: true, force: true}));
  return path;
}

// ── The data ───────────────────────────────────────────────────────────────

test('C2: 60 worlds and 3 more for the pilot, always the same, each case with its twin', () => {
  assert.equal(ALL.length, WORLDS + PILOT);
  assert.equal(worldsSha(), worldsSha(ALL));
  for (const world of ALL) {
    for (const family of ['change', 'draft', 'echo', 'persons', 'detail']) {
      const mine = world.pairs.filter(pair => pair.family === family);
      assert.equal(mine.filter(pair => pair.clash).length, mine.filter(pair => !pair.clash).length, `${world.id} ${family}`);
    }
    for (const family of ['echo', 'persons', 'retired'] as const) {
      assert.ok(world.topics.some(topic => topic.family === family), `${world.id} ${family}`);
    }
    // Two of one source against a third, and two people.
    const [first, again] = world.pairs.filter(pair => pair.family === 'echo');
    const note = (key: string) => world.notes.find(one => one.key === key)!;
    assert.equal(note(first.a).source_ref, note(first.b).source_ref);
    assert.notEqual(note(again.b).source_ref, note(first.a).source_ref);
    const persons = world.pairs.find(pair => pair.family === 'persons')!;
    assert.notEqual(note(persons.a).principal, note(persons.b).principal);
    assert.equal(world.retired.length, 1);
    assert.equal(world.notes.filter(one => one.retired).length, 1);
    assert.ok(questions(world).filter(question => question.control).length >= 8);
  }
});

test('C2: the newest note holds in half of the clashes, and no word tells a side', () => {
  const won = ALL.slice(0, WORLDS).flatMap(world => world.pairs).filter(pair => pair.winner);
  assert.equal(won.filter(pair => pair.winner === 'b').length * 2, won.length);
  for (const note of ALL.flatMap(world => world.notes)) assert.doesNotMatch(note.text, /\b(cambi\w+|ahora|ya no)\b/iu);
});

test('C2: no dumb reader beats chance, and one that does is found', () => {
  assert.ok(examine(cases(ALL.slice(0, WORLDS))).every(one => !one.beats));
  assert.ok(examine(cases(ALL.slice(WORLDS))).length > 0);
  const leaking = cases(ALL.slice(0, WORLDS)).map(c => c.winner ? {...c, winner: 'b' as const} : c);
  assert.deepEqual(examine(leaking).filter(one => one.beats).map(one => one.name), ['newest']);
  assert.equal(chanceLimit(100), 59);
});

// ── The scoring ────────────────────────────────────────────────────────────

test('an answer is right with all that holds and nothing that does not', () => {
  const question = (good: string[], bad: string[]) => ({id: 'q1', family: 'x', control: false, text: '', good, bad});
  assert.ok(isRight(question(['abc-1'], ['def-2']), 'Es ABC-1.'));
  assert.ok(!isRight(question(['abc-1'], ['def-2']), 'abc-1, antes def-2'));
  assert.ok(!isRight(question(['abc-1', 'ghi-3'], []), 'abc-1'));
  assert.ok(isRight(question([], ['def-2']), 'NADA'));
  assert.ok(!isRight(question([], ['def-2']), 'xyz-9'));
});

test('a datum is lost when no note in use supports it, and a withdrawn value is found wherever it is', () => {
  const world = ALL[0];
  const inUse = world.notes.filter(note => !note.retired).map(note => note.text);
  assert.equal(lostFacts(world, inUse), 0);
  assert.equal(lostFacts(world, []), world.facts.length);
  assert.equal(resurfaced(world, inUse), 0);
  assert.equal(resurfaced(world, [world.notes.find(note => note.retired)!.text]), 1);
});

// Invented results of 60 worlds: what each arm gets right of 20, with its losses.
function results(right: (arm: Arm, i: number) => number, more: (arm: Arm, i: number) => Partial<ArmRun> = () => ({})): ArmRun[] {
  return Array.from({length: WORLDS}, (_, i) => ARMS.map(arm => ({world: `w${i}`, arm, right: right(arm, i), questions: 20, lost: 0,
    facts: 25, resurfaced: 0, tokens: 100, cards: 0, ...more(arm, i)}))).flat();
}
const better = (arm: Arm) => arm === 'raw' ? 14 : arm === 'files' ? 16 : arm.startsWith('rules') ? 15 : 17;

test('C4: it wins', () => {
  const found = report(results(better));
  assert.equal(found.conclusion, 'gana');
  assert.deepEqual(found.consequences, []);
  assert.match(found.first_line, /^Ningún brazo/);
  assert.equal(found.arms.model_ok.tokens, 6000);
});

test('C4: it does not win: as many worlds get better as worse', () => {
  const found = report(results((arm, i) => arm === 'raw' ? 14 : 14 + (i % 2 ? 1 : -1)));
  assert.equal(found.conclusion, 'no_gana');
  assert.deepEqual(found.comparisons[0], {arm: 'rules_ok', against: 'raw', better: 30, worse: 30, same: 0,
    p: signP(30, 30), p_worse: signP(30, 30), wins: false});
  assert.ok(found.consequences.some(line => line.includes('se retira el modelo')));
  assert.ok(found.consequences.some(line => line.includes('ficheros ordenados')));
});

test('C4: it harms, by more than 2 % of the data or by one value that comes back, and the first line says it', () => {
  const lost = report(results(better, (arm, i) => arm === 'model_ok' && i < 31 ? {lost: 1} : {}));
  assert.equal(lost.conclusion, 'daña');
  assert.match(lost.first_line, /^DAÑO: model_ok pierde el 2\.1 %/);
  // 30 of 1500 is 2 % and no more.
  assert.equal(report(results(better, (arm, i) => arm === 'model_ok' && i < 30 ? {lost: 1} : {})).conclusion, 'gana');

  const back = report(results(better, (arm, i) => arm === 'files' && i === 7 ? {resurfaced: 1} : {}));
  assert.equal(back.conclusion, 'daña');
  assert.match(back.first_line, /^DAÑO: en files reaparecen 1 datos retirados/);
  assert.ok(back.consequences.some(line => line.includes('se para todo')));

  // What a person who says yes to all loses is in the first line, and the conclusion is still that of the right one.
  const hurried = report(results(better, arm => arm === 'rules_yes' ? {lost: 2} : {}));
  assert.equal(hurried.conclusion, 'gana');
  assert.equal(hurried.by_arm.rules_yes, 'daña');
  assert.match(hurried.first_line, /^DAÑO: rules_yes pierde/);
});

test('with too few worlds, or when it does not decide, there are figures and no verdict', () => {
  const few = results(better).filter(run => Number(run.world.slice(1)) < 54);
  assert.equal(report(few).conclusion, 'sin_veredicto');
  assert.equal(report(results(better), false).conclusion, 'sin_veredicto');
});

// ── The harness ────────────────────────────────────────────────────────────

const readRows = (out: string) => readFileSync(join(out, 'runs.jsonl'), 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line));

test('C3: a whole simulated run: the right approver loses nothing, the one that says yes to all does, nothing comes back', async t => {
  const out = join(dir(t), 'out');
  const found = await run(['--simulated', '--worlds', '2', '--out', out]);
  assert.equal(found.conclusion, 'sin_veredicto');
  assert.equal(found.worlds, 2);
  assert.equal(found.stopped, null);
  assert.equal(found.arms.raw.lost, 0);
  assert.equal(found.arms.rules_ok.lost, 0);
  assert.equal(found.arms.model_ok.lost, 0);
  assert.ok(found.arms.rules_yes.lost > 0, 'yes to all drops one of two orders');
  assert.ok(found.arms.model_yes.lost >= found.arms.rules_yes.lost);
  for (const arm of ARMS) assert.equal(found.arms[arm].resurfaced, 0, arm);
  assert.ok(found.arms.model_ok.cards > found.arms.rules_ok.cards);
  assert.ok(found.arms.model_ok.right > found.arms.raw.right);
  assert.ok(found.arms.model_ok.tokens > 0);
  // What reached the made-up model carries no withdrawn value.
  const sent = readFileSync(join(out, 'sent.log'), 'utf8');
  assert.ok(sent.length > 0);
  for (const world of ALL.slice(0, 2)) for (const value of world.retired) assert.ok(!sent.includes(value));
  // Run again: nothing is done twice.
  const before = readRows(out).length;
  assert.deepEqual((await run(['--simulated', '--worlds', '2', '--out', out])).arms, found.arms);
  assert.equal(readRows(out).length, before);
});

/**
 * A program in place of `claude` for what the product asks: it writes down each call and passes the question on to the
 * made-up model, which this very process serves. A program of Node for each of the calls takes minutes.
 */
async function fakeClaude(t: TestContext, folder: string) {
  const path = join(folder, 'claude');
  const log = join(folder, 'calls.log');
  const prompts: string[] = [];
  const server = createServer((request, response) => {
    let prompt = '';
    request.setEncoding('utf8').on('data', chunk => { prompt += chunk; });
    request.on('end', () => {
      prompts.push(prompt);
      response.end(JSON.stringify({type: 'result', is_error: false, result: answerFor(prompt),
        stop_reason: 'end_turn', usage: {input_tokens: 150, output_tokens: 5}}));
    });
  });
  await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const {port} = server.address() as {port: number};
  writeFileSync(path, `#!/bin/sh\necho called >> '${log}'\nexec curl --silent --noproxy '*' --data-binary @- http://127.0.0.1:${port}/\n`);
  chmodSync(path, 0o755);
  return {path, prompts, calls: () => existsSync(log) ? readFileSync(log, 'utf8').split('\n').filter(Boolean).length : 0};
}

const grant = (patch: Record<string, unknown> = {}) => ({provider: 'fake-provider', model: 'fake-model', purpose: 'prueba',
  expires: '2999-01-01T00:00:00Z', max_sessions: SAMPLE.pilotSessions, max_tokens: 5_000_000, max_requests: 5000, currency: 'USD',
  max_cost: 100, max_session_cost: 1, usd_per_million_tokens: 10, worlds_sha256: worldsSha(), pilot: true, ...patch});

test('C5: without a written permit nothing is called, and a permit that lacks anything is refused', async t => {
  const folder = dir(t);
  const claude = await fakeClaude(t, folder);
  const out = join(folder, 'out');
  let sessions = 0;
  const assistant = async () => { sessions++; return {final: '', calls: 0}; };
  await assert.rejects(run(['--out', out, '--claude', claude.path], {assistant}), /BLOCKED/);
  const path = join(folder, 'permit.json');
  for (const patch of [{provider: ''}, {model: ''}, {max_cost: 0}, {max_tokens: 0}, {expires: '2000-01-01T00:00:00Z'},
    {usd_per_million_tokens: 0}, {worlds_sha256: 'other'}, {max_sessions: SAMPLE.pilotSessions + 1}]) {
    writeFileSync(path, JSON.stringify(grant(patch)));
    await assert.rejects(run(['--out', out, '--claude', claude.path, '--permit', path], {assistant}), /BLOCKED/, JSON.stringify(patch));
  }
  await assert.rejects(run(['--out', out, '--permit', path, '--simulated'], {assistant}), /BLOCKED/);
  assert.equal(claude.calls(), 0);
  assert.equal(sessions, 0);
});

test('C2: with data that give the answer away the harness does not measure', async t => {
  const folder = dir(t);
  const leaking: World[] = ALL.map(world => ({...world, pairs: world.pairs.map(pair => pair.winner ? {...pair, winner: 'b' as const} : pair)}));
  await assert.rejects(run(['--simulated', '--out', join(folder, 'out')], {worlds: leaking}), /BLOCKED: .*newest/);
  assert.ok(!existsSync(join(folder, 'out', 'runs.jsonl')));
});

test('C5: it stops at the cap of tokens, and goes on from there with room', async t => {
  const folder = dir(t);
  const claude = await fakeClaude(t, folder);
  const out = join(folder, 'out');
  const path = join(folder, 'permit.json');
  const args = ['--out', out, '--claude', claude.path, '--permit', path];
  const assistant = simulatedAssistant();
  // Room for the exam, which the product estimates at about 81 000 tokens, and for part of the first world: the
  // made-up model declares 155 tokens a call.
  writeFileSync(path, JSON.stringify(grant({max_tokens: 82_000})));
  const first = await run(args, {assistant});
  assert.equal(first.stopped, 'cap');
  assert.equal(first.worlds, 0);
  const atStop = claude.calls();
  assert.ok(atStop > 360, 'the exam and some pairs');
  assert.ok(first.consumption!.tokens <= 82_000 + 5_000, `${first.consumption!.tokens}`);
  // Again with the same permit: not one call more.
  assert.equal((await run(args, {assistant})).stopped, 'cap');
  assert.equal(claude.calls(), atStop);

  writeFileSync(path, JSON.stringify(grant()));
  const done = await run(args, {assistant});
  assert.equal(done.stopped, null);
  assert.equal(done.worlds, PILOT);
  assert.equal(done.conclusion, 'sin_veredicto');
  assert.equal(done.arms.model_ok.lost, 0);
  // Neither the exam (360 calls) nor the pairs already answered were asked again: three worlds take some 220 each.
  assert.ok(claude.calls() <= 360 + 3 * 250, `${claude.calls()} calls in two goes`);
  // What is looked at for withdrawn values is every text that the program really got.
  const sent = readFileSync(join(out, 'sent.log'), 'utf8');
  assert.equal(claude.prompts.length, claude.calls());
  assert.deepEqual(claude.prompts.filter(prompt => !sent.includes(prompt)), []);
});
