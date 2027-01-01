// What an independent reading of the measurement of cleaning (research/prototypes/limpieza-fase3) found before any
// spending: data and questions that give the answer away, and caps that were not caps. A made-up model and made-up
// programs; no real model, no network outside this machine.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test, type TestContext } from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { answerMessage, realAssistant, run, SAMPLE, SETUPS, TODAY } from '../research/prototypes/limpieza-fase3/arnes.ts';
import { auditNotes, auditQuestions, auditStyle, chanceLimit } from '../research/prototypes/limpieza-fase3/lectores.ts';
import { COUPLES, worlds, WORLDS, worldsSha, type World } from '../research/prototypes/limpieza-fase3/mundos.ts';
import { questions } from '../research/prototypes/limpieza-fase3/preguntas.ts';
import { readGate, writeGate } from '../research/prototypes/limpieza-fase3/puerta.ts';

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

const FIRST_CALL = 'Qué modelo contesta solo se sabe después de cada llamada: la primera que conteste otro, y en una sesión ' +
  'también la que puede haber salido antes de leerla, pueden ir a otro modelo, se pagan y cuentan en los topes; después no sale ' +
  'ninguna más.';

const grant = (patch: Record<string, unknown> = {}) => ({provider: 'anthropic', model: 'fake-model', purpose: 'prueba',
  expires: '2999-01-01T00:00:00Z', max_sessions: SAMPLE.pilotSessions, max_tokens: 5_000_000, max_requests: 5000, currency: 'USD',
  max_cost: 100, max_session_cost: 1, usd_per_million_tokens: 10, worlds_sha256: worldsSha(), pilot: true,
  margin_tokens: 1000, unverified_first_call: FIRST_CALL, ...patch});

function dir(t: TestContext) {
  const path = mkdtempSync(join(tmpdir(), 'cortex-tidy-blind-'));
  t.after(() => rmSync(path, {recursive: true, force: true}));
  return path;
}

/** A made-up program that, if anybody waits for it, leaves `marker` behind: a session that was cut never writes it. */
const outwaited = (marker: string) => `exec '${process.execPath}' -e 'Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 30_000); ` +
  `require("node:fs").writeFileSync("${marker}", "")'`;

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
  return program(folder, `cat '${join(folder, 'stream')}'\n${outwaited(join(folder, 'waited'))}`);
}

test('R5: a session is cut inside when the room of the permit runs out', async t => {
  // Turns of 400 tokens (0.004 USD) with a margin of 500: cut while there is room for the request that may have left.
  for (const [room, seen] of [[{tokens: 2000, requests: 100, cost: 50}, 3], [{tokens: 100_000, requests: 3, cost: 50}, 2],
    [{tokens: 100_000, requests: 100, cost: 0.02}, 3]] as const) {
    const folder = dir(t);
    const claude = endless(folder);
    const task = {arm: 'raw' as const, phase: 'answer' as const, world: ALL[0], message: 'hola', scope: join(folder, 'scope'),
      database: join(folder, 'db'), state: join(folder, 'state'), hear: () => {}, room};
    await assert.rejects(realAssistant(claude.path, grant({margin_tokens: 500}), folder)(task), (error: any) => {
      assert.equal(error.name, 'Capped', error.message);
      // What it had shown, and the request that may already have left.
      assert.equal(error.consumption.requests, seen + 1);
      assert.ok(error.consumption.tokens <= room.tokens, `${error.consumption.tokens}`);
      return true;
    });
    assert.ok(!existsSync(join(folder, 'waited')), 'cut, not waited for');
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

// ── Second reading: the name of the subject, and caps and models that were still looked at late ──

test('R2: the name by which a note calls its subject does not say which one holds', () => {
  const second = new Set(COUPLES.flat().map(([, alias]) => alias));
  const usesSecond = (text: string) => [...second].some(name => text.includes(` ${name}`));
  for (const family of ['change', 'draft', 'echo']) {
    const chosen = MEASURED.flatMap(world => world.pairs.filter(pair => pair.family === family && pair.winner).map(pair =>
      usesSecond(world.notes.find(note => note.key === pair[pair.winner!])!.text)));
    const right = chosen.filter(Boolean).length;
    assert.ok(right < chanceLimit(chosen.length) && chosen.length - right < chanceLimit(chosen.length), `${family} ${right}`);
  }
});

test('R2: a subject called one way when the note holds and another when not is found', () => {
  const marked = MEASURED.map(world => ({...world, notes: world.notes.map(note => ({...note,
    text: note.text.replace(/(?<=(?:del|para el) ).+?(?= de \p{Lu}|, )/u,
      world.facts.some(fact => note.text.includes(fact.value)) ? 'archivo norte' : 'archivo sur')}))}));
  assert.ok(auditNotes(marked).some(one => one.beats));
});

test('P2-4: the preregistration and the budget say what the data and the permit are', () => {
  const read = (name: string) => readFileSync(new URL(`../research/prototypes/limpieza-fase3/${name}`, import.meta.url), 'utf8');
  const prereg = read('PREREGISTRO.md');
  const counts = MEASURED.map(world => world.notes.length);
  assert.ok(prereg.includes(`Mundos de ${Math.min(...counts)} a ${Math.max(...counts)} notas`));
  assert.ok(prereg.lastIndexOf('### Correcciones') < prereg.indexOf('## Potencia'), 'corrections under what was seen');
  assert.equal(/"unverified_first_call": "([^"]+)"/.exec(read('PRESUPUESTO.md'))?.[1], FIRST_CALL);
});

// The audit of style passed with one seed and failed with most: these were in how the notes were built.
test('R3: how long a note is, or what its subject is, does not come from the family it was built for', () => {
  const notes = MEASURED.flatMap(world => world.notes.map(note => ({length: note.text.length,
    sentences: note.text.split(/(?<=\.) /).length, held: !note.retired &&
      (note.text.match(/[a-z]+-\d+/g) ?? []).every(value => world.facts.some(fact => fact.value === value))})));
  // With no second sentence in some, the notes with a detail, which all hold, were the long ones.
  assert.deepEqual([...new Set(notes.map(note => note.sentences))], [3]);
  const mean = (held: boolean) => {
    const mine = notes.filter(note => note.held === held);
    return mine.reduce((sum, note) => sum + note.length, 0) / mine.length;
  };
  assert.ok(Math.abs(mean(true) - mean(false)) < 1, `${mean(true)} ${mean(false)}`);
  // One family was always about the same two subjects, and all its notes hold.
  for (const family of new Set(MEASURED.flatMap(world => world.topics.map(topic => topic.family)))) {
    const couples = new Set(MEASURED.flatMap(world => world.topics.filter(topic => topic.family === family)
      .map(topic => COUPLES.findIndex(couple => couple.some(([name]) => name === topic.name)))));
    assert.ok(couples.size > 2, `${family} ${[...couples]}`);
  }
});

const lines = (path: string) => existsSync(path) ? readFileSync(path, 'utf8').split('\n').filter(Boolean) : [];
const AUTH = `case " $* " in *" auth status "*) echo '{"loggedIn":true,"apiProvider":"firstParty"}'; exit 0;; esac`;
const HARNESS = fileURLToPath(new URL('../research/prototypes/limpieza-fase3/arnes.ts', import.meta.url));

/** The harness in a process of its own, killed with all it launched once `when` says so. Its locks are then removed. */
async function killed(args: string[], hung: string, when: () => boolean = () => true) {
  const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', '--experimental-strip-types', HARNESS, ...args],
    {detached: true, stdio: 'ignore'});
  const over = once(child, 'exit');
  const until = async (done: () => boolean, ms: number) => {
    for (const end = Date.now() + ms; !done() && Date.now() < end && child.exitCode === null;) await wait(100);
  };
  await until(() => lines(hung).length > 0, 300_000);
  assert.equal(child.exitCode, null, 'the run ended before it could be killed');
  await until(when, 10_000);
  process.kill(-child.pid!, 'SIGKILL');
  for (const pid of lines(hung)[0].split(' ').map(Number)) {
    try { process.kill(pid, 'SIGKILL'); } catch { /* gone with the group */ }
  }
  await over;
  const value = (name: string) => args[args.indexOf(name) + 1];
  rmSync(`${value('--permit')}.lock`, {force: true});
  rmSync(join(value('--out'), 'run.lock'), {force: true});
}

/** A program that answers 1000 tokens a call and, the first time, never answers the call number `at`. */
function hangsAt(folder: string, at: number) {
  const path = join(folder, 'claude');
  const [log, hung] = [join(folder, 'calls.log'), join(folder, 'hung')];
  writeFileSync(path, `#!/bin/sh\n${AUTH}\necho called >> '${log}'\ncat > /dev/null\n` +
    `if [ ! -e '${hung}' ] && [ $(wc -l < '${log}') -ge ${at} ]; then echo "$PPID $$" > '${hung}'; exec sleep 300; fi\n` +
    `echo '${reply('fake-model', 1000)}'\n`);
  chmodSync(path, 0o755);
  return {path, hung, calls: () => lines(log).length};
}

test('P1-2: what a killed run had sent is charged as the gate counted it, and the maximum holds over both goes', async t => {
  const folder = dir(t);
  const claude = hangsAt(folder, 60);
  // The exam is about 81 000 tokens of text: what is left after the cut has to be enough to start it again.
  const args = permitted(folder, claude, {max_tokens: 150_000});
  await killed(args, claude.hung);
  // With another folder, what was cut could not be charged.
  const elsewhere = args.map((arg, i) => args[i - 1] === '--out' ? join(folder, 'elsewhere') : arg);
  await assert.rejects(run(elsewhere, {assistant: noSession}), /BLOCKED: .*was cut in .*go on with that --out/);
  assert.equal(claude.calls(), 60);
  const found = await run(args, {assistant: noSession});
  assert.equal(found.stopped, 'cap');
  assert.equal(claude.calls(), 150);
  assert.deepEqual(spentBy(folder), {tokens: 150_000, requests: 150, cost: spentBy(folder).cost});
  assert.equal(found.consumption!.tokens, 150_000);
  assert.deepEqual(found.notes.filter((note: string) => note.startsWith('Se pasó')), []);
});

test('P1-2: a killed run whose gate had seen another model launches nothing again', async t => {
  const folder = dir(t);
  const claude = hangsAt(folder, 2);
  const args = permitted(folder, claude);
  await killed(args, claude.hung);
  // A folder that has lost its count of what was cut: nothing is guessed.
  const count = join(folder, 'out', 'sessions.used'), kept = readFileSync(count, 'utf8');
  rmSync(count);
  await assert.rejects(run(args, {assistant: noSession}), /BLOCKED: .*does not have it/);
  writeFileSync(count, kept);
  const sent = join(folder, 'out', 'sent.log');
  writeGate(sent, {...readGate(sent), blocked: 'model', others: ['otro-modelo']});
  for (let go = 0; go < 2; go++) await assert.rejects(run(args, {assistant: noSession}), /BLOCKED: .*otro-modelo/);
  assert.equal(claude.calls(), 2);
});

// A run whose exam is done, so that the next start goes to its sessions. It is made once: the exam is 360 calls.
const DONE = mkdtempSync(join(tmpdir(), 'cortex-tidy-examined-'));
after(() => rmSync(DONE, {recursive: true, force: true}));
const LEDGERS = [join(DONE, 'permit.json.used'), join(DONE, 'out', 'sessions.used')];
let examinedOnce: Promise<string[]> | undefined;

/** The same folder, with its ledgers as the exam left them and `session` as what each session of the program does. */
async function examined(session: object[], then = outwaited(join(DONE, 'waited'))) {
  const path = join(DONE, 'claude');
  const [sessions, hung] = [join(DONE, 'sessions.log'), join(DONE, 'hung')];
  writeFileSync(join(DONE, 'stream'), session.map(event => `${JSON.stringify(event)}\n`).join(''));
  writeFileSync(join(DONE, 'session.sh'), `cat '${join(DONE, 'stream')}'\necho "$PPID $$" > '${hung}'\n${then}\n`);
  writeFileSync(path, `#!/bin/sh\n${AUTH}\ncat > /dev/null\n` +
    `case " $* " in *" stream-json "*) echo called >> '${sessions}'; exec sh '${join(DONE, 'session.sh')}';; esac\n` +
    `echo '${reply('fake-model', 100)}'\n`);
  chmodSync(path, 0o755);
  const args = (patch: Record<string, unknown> = {}) => permitted(DONE, {path}, {max_tokens: 50_000_000, ...patch});
  examinedOnce ??= (async () => {
    // Three starts: the exam and the two goes of the model, which the made-up one did not earn.
    const first = await run(args({max_sessions: 3}), {assistant: noSession});
    assert.equal(first.stopped, 'cap');
    assert.equal(first.consumption!.requests, 360);
    return LEDGERS.map(file => readFileSync(file, 'utf8'));
  })();
  const saved = await examinedOnce;
  LEDGERS.forEach((file, i) => writeFileSync(file, saved[i]));
  for (const file of [sessions, hung, join(DONE, 'waited'), `${join(DONE, 'permit.json')}.open`]) rmSync(file, {force: true});
  return {path, args, hung, sessions: () => lines(sessions).length};
}

const charges = () => lines(LEDGERS[0]).filter(line => line.startsWith('C ')).map(line => line.split(' ').slice(1, 3).map(Number));
const init = (more: Record<string, unknown> = {}) =>
  ({type: 'system', subtype: 'init', tools: SETUPS.tidy.allowed, model: 'fake-model', ...more});
const step = (n: number, tokens: number, model: string | undefined = 'fake-model') => ({type: 'assistant',
  message: {id: `m${n}`, model, content: [{type: 'tool_use', input: {}}], usage: {input_tokens: tokens, output_tokens: 0}}});

test('P1-1: a session starts only with room for two requests, the one it reads and the one that may have left', async () => {
  const long = [init(), ...[1, 2, 3, 4].map(n => step(n, 800))];
  // The exam left 360 requests, 36 000 tokens and 0.36 USD spent.
  const dear = {margin_tokens: 100_000, max_session_cost: 0.1};
  for (const patch of [{max_requests: 361}, {max_tokens: 37_999}, {...dear, max_cost: 1.86}]) {
    const claude = await examined(long);
    const found = await run(claude.args(patch));
    assert.equal(found.stopped, 'cap', JSON.stringify(patch));
    assert.equal(claude.sessions(), 0, JSON.stringify(patch));
  }
  for (const patch of [{max_requests: 362}, {max_tokens: 38_000}, {...dear, max_cost: 2.37}]) {
    const claude = await examined(long);
    const found = await run(claude.args(patch));
    assert.equal(claude.sessions(), 1, JSON.stringify(patch));
    const total = found.consumption!;
    const most = {max_requests: 5000, max_tokens: 50_000_000, max_cost: 100, ...patch};
    assert.ok(total.requests <= most.max_requests && total.tokens <= most.max_tokens && total.cost <= most.max_cost + 1e-9,
      JSON.stringify(total));
  }
});

test('P1-2: a session of a killed run is charged the turns it had shown and the request that may have left', async () => {
  const claude = await examined([init(), ...[1, 2, 3].map(n => step(n, 400))], 'exec sleep 300');
  const args = claude.args();
  const open = `${join(DONE, 'permit.json')}.open`;
  await killed(args, claude.hung, () => existsSync(open) && readFileSync(open, 'utf8').includes('2200'));
  const started = lines(LEDGERS[0]).filter(line => line.startsWith('S ')).length;
  const found = await run(claude.args({max_sessions: started}), {assistant: noSession});
  assert.equal(found.stopped, 'cap');
  assert.deepEqual(charges().at(-1), [2200, 4]);
});

test('P1-2: a session that ends with no result is charged what it had shown, not a share of the caps', async () => {
  const claude = await examined([init(), step(1, 400)], 'exit 0');
  assert.equal((await run(claude.args())).stopped, 'provider');
  assert.deepEqual(charges().slice(-2), [[1400, 2], [1400, 2]]);
});

test('P1-4: the first turn signed by another model cuts its session, and what it showed is charged', async () => {
  const claude = await examined([init(), step(1, 400, 'otro-modelo'), step(2, 400, 'otro-modelo')]);
  await assert.rejects(run(claude.args()), /BLOCKED: .*otro-modelo/);
  assert.ok(!existsSync(join(DONE, 'waited')), 'cut, not waited for');
  assert.equal(claude.sessions(), 1);
  assert.deepEqual(charges().at(-1), [1400, 2]);
});

test('P1-4: a turn that the program writes by itself is no model, and an answer that names none is refused', async t => {
  const folder = dir(t);
  const result = (modelUsage?: object) => ({type: 'result', subtype: 'success', is_error: false, result: 'fin',
    usage: {input_tokens: 10, output_tokens: 1}, ...(modelUsage && {modelUsage})});
  const answer = (events: object[]) => {
    writeFileSync(join(folder, 'stream'), events.map(event => `${JSON.stringify(event)}\n`).join(''));
    const claude = program(folder, `cat '${join(folder, 'stream')}'`);
    return realAssistant(claude.path, grant(), folder)({arm: 'raw', phase: 'answer', world: ALL[0], message: 'hola',
      scope: join(folder, 'scope'), database: join(folder, 'db'), state: join(folder, 'state'), hear: () => {}});
  };
  const begun = init({tools: SETUPS.cortex.allowed});
  const own = {type: 'assistant', message: {id: 'x', model: '<synthetic>', content: [{type: 'text', text: 'API error'}],
    usage: {input_tokens: 0, output_tokens: 0}}};
  assert.equal((await answer([begun, own, result({'fake-model': {inputTokens: 1}})])).final, 'fin');
  await assert.rejects(answer([begun, result()]), /BLOCKED: .*none named/);
});

test('P2-1: a program that announces another model is cut before it says anything', async t => {
  const folder = dir(t);
  writeFileSync(join(folder, 'stream'), `${JSON.stringify(init({model: 'otro-modelo', tools: SETUPS.cortex.allowed}))}\n`);
  const claude = program(folder, `cat '${join(folder, 'stream')}'\n${outwaited(join(folder, 'waited'))}`);
  await assert.rejects(realAssistant(claude.path, grant(), folder)({arm: 'raw', phase: 'answer', world: ALL[0], message: 'hola',
    scope: join(folder, 'scope'), database: join(folder, 'db'), state: join(folder, 'state'), hear: () => {}}), /otro-modelo/);
  assert.ok(!existsSync(join(folder, 'waited')), 'cut, not waited for');
});

// Thousands of calls go through the gate in this suite alone: compiling it on each of them ran past the time of CI.
test('the gate that stands in front of each call starts without compiling anything', async t => {
  const folder = dir(t);
  const claude = program(folder, `echo '${reply('fake-model', 5000)}'`);
  await run(permitted(folder, claude), {assistant: noSession});
  const {args} = JSON.parse(readFileSync(join(folder, 'out', 'model.json'), 'utf8')) as {args: string[]};
  assert.deepEqual(args.filter(arg => /puerta\.\w+$/.test(arg)).map(arg => arg.slice(arg.lastIndexOf('.'))), ['.mjs']);
});
