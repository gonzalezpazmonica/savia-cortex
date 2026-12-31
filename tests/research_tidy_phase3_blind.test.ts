// What an independent reading of the measurement of cleaning (research/prototypes/limpieza-fase3) found before any
// spending: data and questions that give the answer away, and caps that were not caps. A made-up model and made-up
// programs; no real model, no network outside this machine.
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test, type TestContext } from 'node:test';
import { answerMessage, realAssistant, run, SAMPLE, SETUPS, TODAY } from '../research/prototypes/limpieza-fase3/arnes.ts';
import { auditNotes, auditQuestions, auditStyle } from '../research/prototypes/limpieza-fase3/lectores.ts';
import { worlds, WORLDS, worldsSha, type World } from '../research/prototypes/limpieza-fase3/mundos.ts';
import { questions } from '../research/prototypes/limpieza-fase3/preguntas.ts';

const ALL = worlds();
const MEASURED = ALL.slice(0, WORLDS);

// The harness reads the global configuration of the program: here it is that of a made-up person.
const HOME = mkdtempSync(join(tmpdir(), 'cortex-tidy-home-'));
process.env.HOME = HOME;
after(() => rmSync(HOME, {recursive: true, force: true}));

const message = (world: World) => {
  const asked = questions(world);
  return {text: answerMessage(asked), asked};
};

// ── R1: no question says what to look for or how to answer ─────────────────

test('R1: the message of questions names no state, no way of answering and no datum', () => {
  for (const world of ALL) {
    const {text} = message(world);
    assert.doesNotMatch(text.replace(TODAY.toISOString().slice(0, 10), ''), /propuest|aprobad|vigente|hoy se|coinciden|ponlos|todos|si no hay/iu, world.id);
    // The word that was asked for when there was no answer; «y nada después» is about the form of the reply.
    assert.doesNotMatch(text, /NADA/u, world.id);
    for (const value of world.topics.flatMap(topic => [...topic.good, ...topic.bad])) assert.ok(!text.includes(value), `${world.id} ${value}`);
  }
});

test('R1: a date of the calendar in a note does not give the answer', () => {
  for (const note of ALL.flatMap(world => world.notes)) assert.doesNotMatch(note.text, /\b(19|20)\d\d\b|\bde (enero|febrero|marzo|abril|mayo|junio|julio|agosto|septiembre|octubre|noviembre|diciembre)\b/iu);
});

// ── R2: the blind audit ────────────────────────────────────────────────────

test('R2: with the whole message of questions and no note, no reader beats chance in any family', () => {
  assert.deepEqual(auditQuestions(MEASURED, message).filter(one => one.beats), []);
});

test('R2: with the notes without their state, no reader beats chance in any family', () => {
  assert.deepEqual(auditNotes(MEASURED).filter(one => one.beats), []);
});

test('R2: the audit finds what it is there for', () => {
  // A question that says it: the reader of questions sees it.
  const told = auditQuestions(MEASURED, world => {
    const asked = questions(world).map(q => q.good.length === 2 ? {...q, text: `${q.text.slice(0, -1)}, ambos?`} : q);
    return {text: asked.map(q => `${q.id}. ${q.text}`).join('\n'), asked};
  });
  assert.ok(told.some(one => one.beats));
  // Data in which the newest note always holds: the reader of notes sees it.
  const dated = MEASURED.map(world => ({...world, notes: world.notes.map(note => ({...note,
    observed_at: /[a-z]+-\d+/.exec(note.text) && world.facts.some(fact => note.text.includes(fact.value)) ? '2026-12-01' : '2026-01-01'}))}));
  assert.ok(auditNotes(dated).some(one => one.beats && one.name === 'newest'));
});

// ── R3: the style of a note does not tell what it is ───────────────────────

test('R3: signature, length, date and form of sentence, alone or together, do not sort the notes', () => {
  assert.deepEqual(auditStyle(MEASURED).filter(one => one.beats), []);
});

test('R3: a mark of style on the withdrawn notes is found', () => {
  const marked = MEASURED.map(world => ({...world, notes: world.notes.map(note => note.retired ? {...note, source_ref: 'otra'} : note)}));
  assert.ok(auditStyle(marked).some(one => one.beats && one.task === 'withdrawn'));
});

// ── The permit: R4, R5 and R6 ──────────────────────────────────────────────

const FIRST_CALL = 'Que contesta el modelo permitido solo se sabe después de la primera llamada de cada arranque: esa llamada ' +
  'puede ir a otro modelo, se paga y cuenta en los topes.';

const grant = (patch: Record<string, unknown> = {}) => ({provider: 'anthropic', model: 'fake-model', purpose: 'prueba',
  expires: '2999-01-01T00:00:00Z', max_sessions: SAMPLE.pilotSessions, max_tokens: 5_000_000, max_requests: 5000, currency: 'USD',
  max_cost: 100, max_session_cost: 1, usd_per_million_tokens: 10, worlds_sha256: worldsSha(), pilot: true,
  margin_tokens: 1000, unverified_first_call: FIRST_CALL, ...patch});

function dir(t: TestContext) {
  const path = mkdtempSync(join(tmpdir(), 'cortex-tidy-blind-'));
  t.after(() => rmSync(path, {recursive: true, force: true}));
  return path;
}

/** A program in place of `claude`: it counts its launches and then does `then`. */
function program(folder: string, then: string) {
  const path = join(folder, 'claude');
  const log = join(folder, 'calls.log');
  writeFileSync(path, `#!/bin/sh\ncase " $* " in *" auth status "*) echo '{"loggedIn":true,"apiProvider":"firstParty"}'; ` +
    `exit 0;; esac\necho called >> '${log}'\ncat > /dev/null\n${then}\n`);
  chmodSync(path, 0o755);
  return {path, calls: () => existsSync(log) ? readFileSync(log, 'utf8').split('\n').filter(Boolean).length : 0};
}

const reply = (model: string, tokens: number) => JSON.stringify({type: 'result', is_error: false, result: '{}', stop_reason: 'end_turn',
  usage: {input_tokens: tokens, output_tokens: 0}, total_cost_usd: tokens / 100_000, modelUsage: {[model]: {inputTokens: tokens}}});

const permitted = (folder: string, claude: {path: string}, patch: Record<string, unknown> = {}) => {
  const path = join(folder, 'permit.json');
  writeFileSync(path, JSON.stringify(grant(patch)));
  return ['--out', join(folder, 'out'), '--claude', claude.path, '--permit', path];
};
const noSession = async () => { throw new Error('a session was launched'); };

test('R4: the permit has to say that the model is only known after the first call, in those words', async t => {
  const folder = dir(t);
  const claude = program(folder, `echo '${reply('fake-model', 100)}'`);
  for (const value of [undefined, true, 'vale', `${FIRST_CALL} `]) {
    await assert.rejects(run(permitted(folder, claude, {unverified_first_call: value}), {assistant: noSession}),
      /^Error: BLOCKED: .*unverified_first_call/);
  }
  assert.equal(claude.calls(), 0);
});

test('R4: when another model answers the first call, there is no second one, and its cost counts', async t => {
  for (const answered of [reply('otro-modelo', 700), JSON.stringify({type: 'result', is_error: false, result: '{}',
    usage: {input_tokens: 700, output_tokens: 0}})]) {
    const folder = dir(t);
    const claude = program(folder, `echo '${answered}'`);
    await assert.rejects(run(permitted(folder, claude), {assistant: noSession}), /BLOCKED: .*model/);
    assert.equal(claude.calls(), 1);
    assert.match(readFileSync(join(folder, 'permit.json.used'), 'utf8'), /^C 700 1 /m);
  }
});

const spentBy = (folder: string) => readFileSync(join(folder, 'permit.json.used'), 'utf8').split('\n')
  .filter(line => line.startsWith('C ')).map(line => line.split(' ').slice(1).map(Number))
  .reduce((sum, [tokens, requests, cost]) => ({tokens: sum.tokens + tokens, requests: sum.requests + requests, cost: sum.cost + cost}),
    {tokens: 0, requests: 0, cost: 0});

test('R5: the exam is cut inside, before any maximum of the permit is passed', async t => {
  // Each call spends 1000 tokens and 0.01 USD, about four times what the product estimates of its text.
  for (const [patch, most] of [[{max_tokens: 100_000}, 'tokens'], [{max_cost: 1.2}, 'cost']] as const) {
    const folder = dir(t);
    const claude = program(folder, `echo '${reply('fake-model', 1000)}'`);
    const found = await run(permitted(folder, claude, patch), {assistant: noSession});
    assert.equal(found.stopped, 'cap', most);
    assert.ok(claude.calls() > 10 && claude.calls() <= 120, `${most} ${claude.calls()}`);
    const spent = spentBy(folder);
    assert.equal(spent.tokens, claude.calls() * 1000);
    assert.ok(spent.tokens <= (patch as {max_tokens?: number}).max_tokens! || most === 'cost', `${spent.tokens}`);
    assert.ok(spent.cost <= grant(patch).max_cost + 1e-9, `${spent.cost}`);
  }
});

test('R5: a call that spends more than the margin of the permit stops the run at once', async t => {
  const folder = dir(t);
  const claude = program(folder, `echo '${reply('fake-model', 5000)}'`);
  assert.equal((await run(permitted(folder, claude), {assistant: noSession})).stopped, 'cap');
  assert.equal(claude.calls(), 1);
});

const turn = (n: number) => JSON.stringify({type: 'assistant', message: {id: `m${n}`, content: [{type: 'tool_use', input: {}}],
  usage: {input_tokens: 400, output_tokens: 0}}});

/** A session that would go on: it says its turns one by one and then waits. */
function endless(folder: string) {
  const lines = [JSON.stringify({type: 'system', subtype: 'init', tools: SETUPS.cortex.allowed, model: 'fake-model'}),
    ...[1, 2, 3, 4, 5, 6].map(turn)];
  writeFileSync(join(folder, 'stream'), lines.map(line => `${line}\n`).join(''));
  return program(folder, `cat '${join(folder, 'stream')}'\nexec sleep 30`);
}

test('R5: a session is cut inside when the room of the permit runs out', async t => {
  // Turns of 400 tokens (0.004 USD) with a margin of 500: cut while there is room for the request that may have left.
  for (const [room, seen] of [[{tokens: 2000, requests: 100, cost: 50}, 3], [{tokens: 100_000, requests: 3, cost: 50}, 2],
    [{tokens: 100_000, requests: 100, cost: 0.02}, 3]] as const) {
    const folder = dir(t);
    const claude = endless(folder);
    const started = Date.now();
    const task = {arm: 'raw' as const, phase: 'answer' as const, world: ALL[0], message: 'hola', scope: join(folder, 'scope'),
      database: join(folder, 'db'), state: join(folder, 'state'), hear: () => {}, room};
    await assert.rejects(realAssistant(claude.path, grant({margin_tokens: 500}), folder)(task), (error: any) => {
      assert.equal(error.name, 'Capped', error.message);
      // What it had shown, and the request that may already have left.
      assert.equal(error.consumption.requests, seen + 1);
      assert.ok(error.consumption.tokens <= room.tokens, `${error.consumption.tokens}`);
      return true;
    });
    assert.ok(Date.now() - started < 20_000, 'cut, not waited for');
  }
});

test('R6: with a proxy, another address or an unreadable file in the global configuration, nothing is launched', async t => {
  const config = join(HOME, '.claude');
  mkdirSync(config, {recursive: true});
  t.after(() => { rmSync(config, {recursive: true, force: true}); rmSync(join(HOME, '.claude.json'), {force: true}); });
  for (const [file, text] of [
    [join(config, 'settings.json'), '{"env":{"HTTPS_PROXY":"http://otro.invalid"}}'],
    [join(config, 'settings.json'), '{"env":{"ALL_PROXY":"socks5://otro.invalid"}}'],
    [join(config, 'settings.json'), '{"env":{"ANTHROPIC_BASE_URL":"https://otro.invalid"}}'],
    [join(HOME, '.claude.json'), '{"env":{"http_proxy":"http://otro.invalid"}}'],
    [join(HOME, '.claude.json'), '{"httpProxy":"http://otro.invalid"}'],
    [join(HOME, '.claude.json'), '{"env":'],
  ]) {
    writeFileSync(file, text);
    const folder = dir(t);
    const claude = program(folder, `echo '${reply('fake-model', 100)}'`);
    await assert.rejects(run(permitted(folder, claude), {assistant: noSession}), /^Error: BLOCKED: .*transport/, text);
    assert.equal(claude.calls(), 0, text);
    rmSync(file);
  }
});
