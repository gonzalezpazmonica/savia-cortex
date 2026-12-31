// The harness of the measurement of cleaning (research/prototypes/limpieza-fase3), with a made-up model and a made-up
// assistant. No real model, no network outside this machine.
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test, type TestContext } from 'node:test';
import { FIRST_CALL, realAssistant, run, SAMPLE, SETUPS } from '../research/prototypes/limpieza-fase3/arnes.ts';
import { chanceLimit, examine } from '../research/prototypes/limpieza-fase3/lectores.ts';
import { cases, PILOT, worlds, WORLDS, worldsSha, type World } from '../research/prototypes/limpieza-fase3/mundos.ts';
import { questions } from '../research/prototypes/limpieza-fase3/preguntas.ts';
import { ARMS, isRight, lostFacts, report, resurfaced, signP, type Arm, type ArmRun } from '../research/prototypes/limpieza-fase3/puntuar.ts';
import { answerFor, simulatedAssistant } from '../research/prototypes/limpieza-fase3/simulado.ts';

const ALL = worlds();

// The harness reads the global configuration of the program: here it is that of a made-up person.
const HOME = mkdtempSync(join(tmpdir(), 'cortex-tidy-home-'));
process.env.HOME = HOME;
after(() => rmSync(HOME, {recursive: true, force: true}));

/** Data that give the answer away: in every clash the later note holds. */
const laterWins = <T extends {a: any; b: any; winner?: 'a' | 'b'}>(one: T, date: (side: 'a' | 'b') => string): T =>
  one.winner ? {...one, winner: date('a') > date('b') ? 'a' as const : 'b' as const} : one;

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
  // And by the date: the note that holds is the later one in half of the clashes of each family.
  for (const family of ['change', 'draft', 'echo']) {
    const later = ALL.slice(0, WORLDS).flatMap(world => world.pairs.filter(pair => pair.winner && pair.family === family)
      .map(pair => {
        const [a, b] = [pair.a, pair.b].map(key => world.notes.find(note => note.key === key)!.observed_at);
        return pair.winner === 'a' ? a > b : b > a;
      }));
    assert.equal(later.filter(Boolean).length * 2, later.length, family);
  }
  for (const note of ALL.flatMap(world => world.notes)) assert.doesNotMatch(note.text, /\b(cambi\w+|ahora|ya no)\b/iu);
});

test('C2: no dumb reader beats chance, and one that does is found', () => {
  assert.ok(examine(cases(ALL.slice(0, WORLDS))).every(one => !one.beats));
  assert.ok(examine(cases(ALL.slice(WORLDS))).length > 0);
  const leaking = cases(ALL.slice(0, WORLDS)).map(c => laterWins(c, side => c[side].observed_at));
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
/** What the made-up program says of its own transport when the harness asks, before anything else. No model is asked. */
const AUTH_STATUS = `case " $* " in *" auth status "*) echo '{"loggedIn":true,"apiProvider":"firstParty"}'; exit 0;; esac`;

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
        stop_reason: 'end_turn', usage: {input_tokens: 150, output_tokens: 5},
        modelUsage: {'fake-model': {inputTokens: 150, outputTokens: 5}}}));
    });
  });
  await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const {port} = server.address() as {port: number};
  writeFileSync(path, `#!/bin/sh\n${AUTH_STATUS}\necho called >> '${log}'\nexec curl --silent --noproxy '*' --data-binary @- http://127.0.0.1:${port}/\n`);
  chmodSync(path, 0o755);
  return {path, prompts, calls: () => existsSync(log) ? readFileSync(log, 'utf8').split('\n').filter(Boolean).length : 0};
}

const grant = (patch: Record<string, unknown> = {}) => ({provider: 'anthropic', model: 'fake-model', purpose: 'prueba',
  expires: '2999-01-01T00:00:00Z', max_sessions: SAMPLE.pilotSessions, max_tokens: 5_000_000, max_requests: 5000, currency: 'USD',
  max_cost: 100, max_session_cost: 1, usd_per_million_tokens: 10, worlds_sha256: worldsSha(), pilot: true,
  margin_tokens: 1000, unverified_first_call: FIRST_CALL, ...patch});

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
  const leaking: World[] = ALL.map(world => ({...world, pairs: world.pairs.map(pair =>
    laterWins(pair, side => world.notes.find(note => note.key === pair[side])!.observed_at))}));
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
  assert.ok(first.consumption!.tokens <= 82_000, `${first.consumption!.tokens}`);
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

// ── The permit limits the call ─────────────────────────────────────────────

/** A made-up program that, if anybody waits for it, leaves `marker` behind: a session that was cut never writes it. */
const outwaited = (marker: string) => `exec '${process.execPath}' -e 'Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 30_000); ` +
  `require("node:fs").writeFileSync("${marker}", "")'`;

/**
 * A made-up program that says of its transport what it is told to, writes down each launch that is not that question
 * (arguments and environment) and then does `then`: by default, to say that a limit was reached.
 */
function launcher(folder: string, options: {status?: string; then?: string} = {}) {
  const path = join(folder, 'claude');
  const log = join(folder, 'launches.log');
  writeFileSync(join(folder, 'status'), options.status ?? '{"loggedIn":true,"apiProvider":"firstParty"}');
  writeFileSync(join(folder, 'reply'), JSON.stringify({type: 'result', is_error: true, result: 'usage limit reached'}));
  writeFileSync(path, `#!/bin/sh\ncase " $* " in *" auth status "*) { printf '%s\\n' "$@"; echo ENV; env; } >> '${log}.status'; ` +
    `cat '${join(folder, 'status')}'; exit 0;; esac\n{ printf '%s\\n' "$@"; echo ENV; env; echo END; } >> '${log}'\n` +
    `${options.then ?? `cat > /dev/null\ncat '${join(folder, 'reply')}'`}\n`);
  chmodSync(path, 0o755);
  const read = (file: string) => existsSync(file) ? readFileSync(file, 'utf8') : '';
  const split = (text: string) => {
    const [args, env = ''] = text.split('\nENV\n');
    return {args: args.split('\n'), env: env.split('\n').filter(line => /^\w+=/.test(line))
      .map(line => line.slice(0, line.indexOf('=')))};
  };
  return {path, launches: () => read(log).split('\nEND\n').filter(Boolean).map(split), asked: () => split(read(`${log}.status`))};
}

/** A run with a permit and the made-up program, that launches no session of its own. */
function permitted(folder: string, claude: {path: string}, patch: Record<string, unknown> = {}) {
  const path = join(folder, 'permit.json');
  writeFileSync(path, JSON.stringify(grant(patch)));
  return ['--out', join(folder, 'out'), '--claude', claude.path, '--permit', path];
}

const noSession = async () => { throw new Error('a session was launched'); };

const refusal = async (running: Promise<unknown>, what: RegExp) => assert.rejects(running, (error: Error) => {
  assert.match(error.message, /^BLOCKED: /);
  assert.match(error.message, what);
  assert.ok(!error.message.includes('\n'), 'in one line');
  return true;
});

test('N1: a provider other than the one whose transport can be checked launches nothing', async t => {
  for (const provider of ['fake-provider', 'bedrock', 'vertex', 'Anthropic ']) {
    const folder = dir(t);
    const claude = launcher(folder);
    await refusal(run(permitted(folder, claude, {provider}), {assistant: noSession}), /provider/);
    assert.deepEqual(claude.launches(), [], provider);
  }
});

test('N1: when the effective transport is another, or cannot be known, nothing is called', async t => {
  for (const [status, what] of [
    ['{"loggedIn":true,"apiProvider":"vertex"}', /vertex/],
    ['{"loggedIn":true,"apiProvider":"bedrock"}', /bedrock/],
    ['{"loggedIn":true}', /cannot be known/],
    ['{"loggedIn":false,"apiProvider":"firstParty"}', /cannot be known/],
    ['not an object', /cannot be known/],
  ] as const) {
    const folder = dir(t);
    const claude = launcher(folder, {status});
    await refusal(run(permitted(folder, claude), {assistant: noSession}), what);
    assert.deepEqual(claude.launches(), [], status);
  }
  // Settings of an administrator win over whatever the harness pins.
  const folder = dir(t);
  const claude = launcher(folder);
  const managed = join(folder, 'managed-settings.json');
  writeFileSync(managed, '{}');
  await refusal(run(permitted(folder, claude), {assistant: noSession, managed: [managed]} as object), /cannot be known/);
  assert.deepEqual(claude.launches(), []);
});

const settingsOf = (args: string[]) => JSON.parse(args[args.indexOf('--settings') + 1] || '{}').env ?? {};

function isPinned(args: string[], what: string) {
  const env = settingsOf(args);
  assert.equal(env.ANTHROPIC_BASE_URL, 'https://api.anthropic.com', what);
  for (const name of ['CLAUDE_CODE_USE_BEDROCK', 'CLAUDE_CODE_USE_VERTEX', 'CLAUDE_CODE_USE_FOUNDRY', 'HTTPS_PROXY',
    'HTTP_PROXY', 'ANTHROPIC_UNIX_SOCKET', 'ANTHROPIC_CUSTOM_HEADERS']) assert.equal(env[name], '', `${what} ${name}`);
}

const anAnswer = (claude: string, folder: string, patch: Record<string, unknown> = {}) =>
  realAssistant(claude, grant(patch), folder)({arm: 'raw', phase: 'answer', world: ALL[0], message: 'hola',
    scope: join(folder, 'scope'), database: join(folder, 'db'), state: join(folder, 'state'), hear: () => {}});

test('N1: every launch, also the question of its transport, pins the provider, the address and the model', async t => {
  const folder = dir(t);
  const claude = launcher(folder);
  assert.equal((await run(permitted(folder, claude))).stopped, 'provider');
  await assert.rejects(anAnswer(claude.path, folder));
  const [product, session] = claude.launches();
  for (const [what, {args}] of [['status', claude.asked()], ['product', product], ['session', session]] as const) {
    isPinned(args, what);
    for (const name of ['SMALL_FAST_MODEL', 'DEFAULT_HAIKU_MODEL', 'DEFAULT_SONNET_MODEL', 'DEFAULT_OPUS_MODEL']) {
      assert.equal(settingsOf(args)[`ANTHROPIC_${name}`], 'fake-model', `${what} ${name}`);
    }
  }
});

/** Invented values of variables that send a call elsewhere, or that have no business in it. */
const ASTRAY = {ANTHROPIC_BASE_URL: 'https://otro.invalid', ANTHROPIC_BEDROCK_BASE_URL: 'https://otro.invalid',
  CLAUDE_CODE_USE_BEDROCK: '1', CLAUDE_CODE_USE_VERTEX: '1', CLAUDE_CODE_USE_FOUNDRY: '1', HTTPS_PROXY: 'http://otro.invalid',
  https_proxy: 'http://otro.invalid', ALL_PROXY: 'http://otro.invalid', ANTHROPIC_API_KEY: 'inventada',
  ANTHROPIC_AUTH_TOKEN: 'inventada', ANTHROPIC_MODEL: 'otro-modelo', ANTHROPIC_UNIX_SOCKET: '/nada',
  CLAUDE_CONFIG_DIR: '/nada', NODE_OPTIONS: '--no-warnings', UNA_VARIABLE_CUALQUIERA: 'x'};
/** All that a launch may carry. The last four are the shell's own. */
const NEEDED = ['PATH', 'HOME', 'USER', 'LOGNAME', 'LANG', 'LC_ALL', 'TZ', 'TMPDIR', 'CORTEX_STATE_DIR', 'CORTEX_MODEL_CALL',
  'CLAUDE_CODE_DISABLE_AUTO_MEMORY', 'CLAUDE_CODE_DISABLE_CLAUDE_MDS', 'PWD', 'OLDPWD', 'SHLVL', '_'];

test('N2: what is launched gets a closed list of variables, not the environment of who runs the harness', async t => {
  const before = Object.fromEntries(Object.keys(ASTRAY).map(name => [name, process.env[name]]));
  Object.assign(process.env, ASTRAY);
  t.after(() => {
    for (const [name, value] of Object.entries(before)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });
  const folder = dir(t);
  const claude = launcher(folder);
  await run(permitted(folder, claude));
  await assert.rejects(anAnswer(claude.path, folder));
  const [product, session] = claude.launches();
  for (const [what, {env}] of [['status', claude.asked()], ['product', product], ['session', session]] as const) {
    assert.ok(env.includes('PATH') && env.includes('HOME'), what);
    assert.deepEqual(env.filter(name => !NEEDED.includes(name)), [], what);
  }
});

test('N3: each field of the permit is refused when it does not say what it has to', async t => {
  const folder = dir(t);
  const claude = launcher(folder);
  for (const [field, ...values] of [
    ['provider', '', undefined, 7],
    ['model', '', undefined, 'sonnet', 'haiku', 'opus', 'default', 'opusplan', 'sonnet[1m]'],
    ['purpose', '', undefined],
    ['expires', undefined, '2000-01-01T00:00:00Z', 'mañana', 3000],
    ['pilot', undefined, 'true', 1],
    ['max_sessions', 0, 1.5, '5', SAMPLE.pilotSessions + 1],
    ['max_requests', 0, 1.5, '5000'],
    ['max_tokens', 0, 1.5, '5000000'],
    ['currency', 'EUR', undefined],
    ['max_cost', 0, 0.5, '100'],
    ['max_session_cost', 0, '1'],
    ['usd_per_million_tokens', 0, '10'],
    ['worlds_sha256', 'other', undefined],
  ] as const) {
    for (const value of values) {
      // `max_session_cost` is named beside `max_cost` in the refusal of either.
      await refusal(run(permitted(folder, claude, {[field]: value}), {assistant: noSession}),
        new RegExp(field === 'worlds_sha256' ? 'other worlds' : field === 'expires' ? 'expire' : `\\b${field}\\b`));
    }
  }
  assert.deepEqual(claude.launches(), []);
});

test('N3: with no room for the exam in calls, tokens or money, not one call is made', async t => {
  // The exam is 360 calls and about 81 000 tokens, which at 10 USD a million are 0.81 USD.
  for (const patch of [{max_requests: 359}, {max_tokens: 80_000}, {max_cost: 0.8, max_session_cost: 0.8}]) {
    const folder = dir(t);
    const claude = launcher(folder);
    assert.equal((await run(permitted(folder, claude, patch), {assistant: noSession})).stopped, 'cap', JSON.stringify(patch));
    assert.deepEqual(claude.launches(), [], JSON.stringify(patch));
  }
});

test('N3: after the sessions of the permit nothing more is launched, and each carries its cap of money', async t => {
  const folder = dir(t);
  const claude = launcher(folder);
  const args = permitted(folder, claude, {max_sessions: 1, max_session_cost: 0.9});
  assert.equal((await run(args)).stopped, 'provider');
  assert.equal((await run(args)).stopped, 'cap');
  await assert.rejects(anAnswer(claude.path, folder, {max_session_cost: 0.9}));
  const launches = claude.launches();
  assert.equal(launches.length, 2, 'one call of the product and the session of the test');
  for (const {args: given} of launches) assert.equal(given[given.indexOf('--max-budget-usd') + 1], '0.9');
});

test('N3: the date of the permit ends a call of the product and a session that are still going', async t => {
  const folder = dir(t);
  const waited = join(folder, 'waited');
  const claude = launcher(folder, {then: outwaited(waited)});
  const soon = () => new Date(Date.now() + 4000).toISOString();
  assert.equal((await run(permitted(folder, claude, {expires: soon()}), {assistant: noSession})).stopped, 'cap');
  await assert.rejects(anAnswer(claude.path, folder, {expires: soon()}));
  assert.ok(!existsSync(waited), 'cut, not waited for');
});

test('N3: an answer from a model that is not that of the permit stops the run', async t => {
  const init = (model: string) => ({type: 'system', subtype: 'init', tools: SETUPS.cortex.allowed, model});
  const result = (model: string) => ({type: 'result', subtype: 'success', is_error: false, result: 'fin',
    usage: {input_tokens: 1, output_tokens: 1}, modelUsage: {[model]: {inputTokens: 1, outputTokens: 1}}});
  for (const lines of [[init('otro-modelo'), result('fake-model')], [init('fake-model'), result('otro-modelo')]]) {
    const folder = dir(t);
    writeFileSync(join(folder, 'stream'), lines.map(line => JSON.stringify(line)).join('\n'));
    const claude = launcher(folder, {then: `cat > /dev/null\ncat '${join(folder, 'stream')}'`});
    await refusal(anAnswer(claude.path, folder), /model/);
  }
  const folder = dir(t);
  writeFileSync(join(folder, 'other'), JSON.stringify({...result('otro-modelo'), is_error: true, result: 'usage limit reached'}));
  const claude = launcher(folder, {then: `cat > /dev/null\ncat '${join(folder, 'other')}'`});
  await refusal(run(permitted(folder, claude), {assistant: noSession}), /model/);
});
