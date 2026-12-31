// What an independent review found in the harness of research/prototypes/limpieza-fase3. A made-up model and a made-up
// assistant; no real model, no network outside this machine.
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test, type TestContext } from 'node:test';
import { FIRST_CALL, productArgs, readEvents, realAssistant, run, SAMPLE, SETUPS, type Assistant } from '../research/prototypes/limpieza-fase3/arnes.ts';
import { answerFor, simulatedAssistant } from '../research/prototypes/limpieza-fase3/simulado.ts';
import { DRAFTS, worlds, worldsSha } from '../research/prototypes/limpieza-fase3/mundos.ts';
import { ARMS, report, type Arm, type ArmRun } from '../research/prototypes/limpieza-fase3/puntuar.ts';
import { SessionFailed } from '../research/prototypes/comun/permiso.ts';

// The harness reads the global configuration of the program: here it is that of a made-up person.
const HOME = mkdtempSync(join(tmpdir(), 'cortex-tidy-home-'));
process.env.HOME = HOME;
after(() => rmSync(HOME, {recursive: true, force: true}));

function dir(t: TestContext) {
  const path = mkdtempSync(join(tmpdir(), 'cortex-tidy-review-'));
  t.after(() => rmSync(path, {recursive: true, force: true}));
  return path;
}

const excludedRows = (out: string) => !existsSync(join(out, 'runs.jsonl')) ? [] :
  readFileSync(join(out, 'runs.jsonl'), 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line)).filter(row => row.excluded);

/** What stands between the product and the made-up model: it can cut the quota or change what goes out. */
function wire(t: TestContext) {
  const state = {requests: 0, cutAfter: Infinity, change: undefined as ((body: string, request: number) => string) | undefined};
  const original = http.request;
  const refusing = http.createServer((request, response) => {
    request.resume().on('end', () => { response.statusCode = 429; response.end(); });
  });
  refusing.listen(0, '127.0.0.1');
  refusing.unref();
  http.request = ((url: any, options: any, done: any) => {
    const number = ++state.requests;
    const out = number > state.cutAfter;
    const made = original(out ? new URL(`http://127.0.0.1:${(refusing.address() as {port: number}).port}/`) : url, options, done);
    const end = made.end.bind(made);
    made.end = ((body: string) => {
      const sent = state.change ? state.change(body, number) : body;
      made.setHeader('content-length', Buffer.byteLength(sent));
      return end(sent);
    }) as typeof made.end;
    return made;
  }) as typeof http.request;
  syncBuiltinESMExports();
  t.after(() => {
    http.request = original;
    syncBuiltinESMExports();
    refusing.closeAllConnections();
    refusing.close();
  });
  return state;
}

// ── P1-1: a failure that is not of the world stops, and excludes nothing ───

test('P1-1: a cut of the quota, in the exam or in tidying, stops without excluding, and the same command goes on', async t => {
  const out = join(dir(t), 'out');
  const model = wire(t);
  const args = ['--simulated', '--worlds', '1', '--out', out];
  // In the exam, and then after its 360 calls, while the first world is tidied.
  for (const cutAfter of [0, 361]) {
    Object.assign(model, {requests: 0, cutAfter});
    const found = await run(args);
    assert.equal(found.stopped, 'provider', `cut after ${cutAfter}`);
    assert.deepEqual(found.excluded, [], `cut after ${cutAfter}`);
    assert.deepEqual(excludedRows(out), []);
  }
  Object.assign(model, {requests: 0, cutAfter: Infinity});
  const done = await run(args);
  assert.equal(done.stopped, null);
  assert.equal(done.worlds, 1);
});

const events = (subtype: string) => [{type: 'system', subtype: 'init', tools: []},
  {type: 'result', subtype, is_error: true, result: 'usage limit reached', usage: {input_tokens: 10, output_tokens: 1}}];

test('P1-1: a session the account or the provider cut stops the run; one that fails of itself excludes its world', async t => {
  const out = join(dir(t), 'out');
  const good = simulatedAssistant();
  const args = ['--simulated', '--worlds', '2', '--out', out];
  for (const phase of ['tidy', 'answer']) {
    const down: Assistant = async task => {
      if (task.phase === phase) throw new SessionFailed();
      return good(task);
    };
    const found = await run(args, {assistant: down});
    assert.equal(found.stopped, 'provider', phase);
    assert.deepEqual(found.excluded, [], phase);
  }
  // The first world answers what cannot be read; the second goes over the money of its session.
  const failing: Assistant = async task => {
    if (task.phase === 'tidy') return good(task);
    if (task.world.index === 0) return {final: 'no lo sé', calls: 0};
    return readEvents(events('error_max_budget_usd'), []);
  };
  const found = await run(args, {assistant: failing});
  assert.deepEqual(found.excluded, ['w00', 'w01']);
  assert.equal(found.stopped, null);
});

// ── P1-2: a withdrawn value that came back is told, whatever became of its world ──

const invented = (worlds: number, more: (arm: Arm, world: number) => Partial<ArmRun> = () => ({})): ArmRun[] =>
  Array.from({length: worlds}, (_, i) => ARMS.map(arm => ({world: `w${i}`, arm, right: 1, questions: 2, lost: 0, facts: 25,
    resurfaced: 0, tokens: 1, cards: 0, ...more(arm, i)}))).flat();

test('P1-2: a value that came back in an incomplete world, or in an excluded one, is in the first line', () => {
  const half = [...invented(59), {world: 'w59', arm: 'model_ok' as const, right: 1, questions: 2, lost: 0, facts: 25,
    resurfaced: 1, tokens: 1, cards: 0}];
  const incomplete = report(half);
  assert.equal(incomplete.worlds, 59);
  assert.match(incomplete.first_line, /^DAÑO: en model_ok reaparecen 1 /);
  assert.equal(incomplete.conclusion, 'daña');

  const excluded = report(invented(60, (arm, i) => arm === 'files' && i === 7 ? {resurfaced: 1} : {}), true,
    {excluded: new Set(['w7'])});
  assert.equal(excluded.worlds, 59);
  assert.match(excluded.first_line, /^DAÑO: en files reaparecen 1 /);
});

test('P1-2: with no complete world the first line does not say that nothing came back', () => {
  assert.doesNotMatch(report([]).first_line, /Ningún brazo/);
  assert.equal(report([]).conclusion, 'sin_veredicto');
});

test('P1-2: a withdrawn value in an answer that cannot be read is still told', async t => {
  const out = join(dir(t), 'out');
  const good = simulatedAssistant();
  const [withdrawn] = worlds()[0].retired;
  const found = await run(['--simulated', '--worlds', '1', '--out', out], {assistant: async task =>
    task.phase === 'tidy' ? good(task) : {final: `El canal es ${withdrawn}.`, calls: 0}});
  assert.deepEqual(found.excluded, ['w00']);
  assert.match(found.first_line, /^DAÑO: en \w+ reaparecen 1 /);
});

// ── P1-3: what is looked at is what left, not what should have left ─────────

test('P1-3: a withdrawn value that goes out to the model inside a question is found', async t => {
  const out = join(dir(t), 'out');
  const model = wire(t);
  const [withdrawn] = worlds()[0].retired;
  // A defect of the product, made up: after the 360 calls of the exam, every question carries a withdrawn value.
  model.change = (body, request) => request > 360 ? body.replace('Notes: ', `Canal ${withdrawn}.\\nNotes: `) : body;
  const found = await run(['--simulated', '--worlds', '1', '--out', out]);
  assert.equal(found.arms.model_ok.resurfaced, 1);
  assert.equal(found.arms.model_yes.resurfaced, 1);
  assert.equal(found.arms.rules_ok.resurfaced, 0);
  assert.match(found.first_line, /^DAÑO: .*en model_ok reaparecen 1 /);
});

// ── P2-1: no fixed word tells which note is the draft ──────────────────────

test('P2-1: the drafts are worded in several ways, and no word is in more than half of them', () => {
  // The sentence on the standing of each note that is worded as a draft, after who says it.
  const openings = worlds().flatMap(world => world.notes)
    .flatMap(note => DRAFTS.filter(draft => note.text.replace(/^Según \p{L}+: /u, '').startsWith(draft)));
  assert.ok(openings.length > 100, `${openings.length}`);
  const words = openings.map(text => new Set(text.toLowerCase().match(/\p{L}+/gu) ?? []));
  for (const word of new Set(words.flatMap(set => [...set]))) {
    const share = words.filter(set => set.has(word)).length / words.length;
    assert.ok(share <= 0.5, `«${word}» is in ${Math.round(share * 100)} % of the drafts`);
  }
});

// ── P2-3: what the real program is run with, and what of it is read ─────────

const session = (tools: string[], result?: Record<string, unknown>) => [{type: 'system', subtype: 'init', tools},
  {type: 'assistant', message: {id: 'm1', content: [{type: 'tool_use'}, {type: 'text'}]}},
  ...(result ? [{type: 'result', subtype: 'success', is_error: false, result: 'fin',
    usage: {input_tokens: 10, output_tokens: 2}, total_cost_usd: 0.5, ...result}] : [])];

test('P2-3: a session is read only with exactly its tools and a result that is no error', () => {
  assert.deepEqual(readEvents(session(['Read'], {}), ['Read']),
    {final: 'fin', calls: 1, consumption: {tokens: 12, requests: 1, cost: 0.5}});
  assert.throws(() => readEvents(session(['Read', 'Bash'], {}), ['Read']), /BLOCKED: .*extra \[Bash\]/);
  assert.throws(() => readEvents(session([], {}), ['Read']), /BLOCKED: .*missing \[Read\]/);
  for (const events of [session(['Read']), session(['Read'], {is_error: true}), []]) {
    assert.throws(() => readEvents(events, ['Read']), SessionFailed);
  }
});

test('P2-3: the product runs the program with no tools, no memory and a cap of money', () => {
  const args = productArgs({max_session_cost: 2});
  const after = (flag: string) => args[args.indexOf(flag) + 1];
  assert.equal(after('--tools'), '');
  assert.equal(after('--max-budget-usd'), '2');
  assert.equal(after('--model'), '{model}');
  for (const flag of ['-p', '--restricted', '--strict-mcp-config', '--no-session-persistence']) assert.ok(args.includes(flag), flag);
});

test('the permit of the budget is tied to the worlds there are', () => {
  const budget = readFileSync(new URL('../research/prototypes/limpieza-fase3/PRESUPUESTO.md', import.meta.url), 'utf8');
  assert.equal(/"worlds_sha256": "(\w+)"/.exec(budget)?.[1], worldsSha());
});

// ── r2 P1-1: every way a text reaches the assistant is looked at ───────────

const user = (part: object) => ({type: 'user', message: {content: [part]}});
const said = (part: object) => ({type: 'assistant', message: {content: [part]}});

// One row for each way, each in a world and an arm of its own: without the look at its way, its row is not written.
const WAYS: Array<{way: string; world: number; arm: Arm; phase?: 'tidy'; events?: (value: string) => object[]}> = [
  {way: 'the final answer', world: 0, arm: 'raw'},
  {way: 'the result of a tool', world: 0, arm: 'rules_ok',
    events: value => [user({type: 'tool_result', content: [{type: 'text', text: `{"text":"canal ${value}"}`}]})]},
  {way: 'the error of a tool', world: 0, arm: 'rules_yes',
    events: value => [user({type: 'tool_result', is_error: true, content: `no está ${value}`})]},
  {way: 'the text between two calls', world: 0, arm: 'model_ok', events: value => [said({type: 'text', text: `Veo ${value}.`})]},
  {way: 'the input of a call', world: 0, arm: 'model_yes', events: value => [said({type: 'tool_use', input: {query: value}})]},
  {way: 'a text the program adds', world: 0, arm: 'files', events: value => [user({type: 'text', text: `Recuerda ${value}.`})]},
  {way: 'anything else of the stream', world: 1, arm: 'raw',
    events: value => [{type: 'user', message: {content: []}, tool_use_result: {file: {content: value}}}]},
  {way: 'the result of a tool while the files are tidied', world: 1, arm: 'files', phase: 'tidy',
    events: value => [user({type: 'tool_result', content: value})]},
  {way: 'the message the harness gives', world: 2, arm: 'raw'},
];

test('r2 P1-1: a withdrawn value is seen by whatever way it reaches the assistant, though no answer repeats it', async t => {
  const out = join(dir(t), 'out');
  const all = worlds();
  // The third world asks with its withdrawn value inside the question.
  const asking = all.map((world, i) => i !== 2 ? world : {...world,
    topics: world.topics.map((topic, n) => n ? topic : {...topic, place: `${topic.place} ${world.retired[0]}`})});
  const good = simulatedAssistant();
  await run(['--simulated', '--worlds', '3', '--out', out], {worlds: asking, assistant: async task => {
    const reply = await good(task);
    const value = task.world.retired[0];
    const row = WAYS.find(one => one.world === task.world.index && one.arm === task.arm && (one.phase ?? 'answer') === task.phase);
    if (row?.events) task.hear(row.events(value));
    return row?.way === 'the final answer' ? {...reply, final: `Antes era ${value}.\n${reply.final}`} : reply;
  }});
  const seen = readFileSync(join(out, 'runs.jsonl'), 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line))
    .filter(row => row.seen);
  for (const {way, world, arm} of WAYS) {
    assert.ok(seen.some(row => row.seen === all[world].id && row.arm === arm && row.value === all[world].retired[0]), way);
  }
  // And nothing is seen where nothing was shown.
  assert.ok(!seen.some(row => row.seen === all[1].id && row.arm === 'rules_ok'));
});

test('r2 P1-1: what a session showed before it failed is seen', async t => {
  const out = join(dir(t), 'out');
  const good = simulatedAssistant();
  const all = worlds();
  const found = await run(['--simulated', '--worlds', '2', '--out', out], {assistant: async task => {
    // The first world fails while its files are tidied, the second at its first question.
    const fails = task.world.index === 0 ? task.phase === 'tidy' : task.phase === 'answer';
    if (!fails) return good(task);
    task.hear([user({type: 'tool_result', content: task.world.retired[0]})]);
    return readEvents(events('error_max_turns'), []);
  }});
  assert.deepEqual(found.excluded, ['w00', 'w01']);
  assert.equal(found.arms.files.resurfaced, 1);
  assert.match(found.first_line, /^DAÑO: .*en files reaparecen 1 /);
  assert.ok(readFileSync(join(out, 'runs.jsonl'), 'utf8').includes(all[1].retired[0]));
});

/** A program in place of `claude`: it writes down its arguments and its settings, and prints what it is given. */
function program(folder: string, lines: string[]) {
  const path = join(folder, 'claude');
  const launched = join(folder, 'launched');
  writeFileSync(join(folder, 'stream'), lines.join('\n'));
  writeFileSync(path, `#!/bin/sh\ncase " $* " in *" auth status "*) echo '{"loggedIn":true,"apiProvider":"firstParty"}'; ` +
    `exit 0;; esac\n{ printf '%s\\n' "$@"; echo "MDS=$CLAUDE_CODE_DISABLE_CLAUDE_MDS"; ` +
    `echo "MEMORY=$CLAUDE_CODE_DISABLE_AUTO_MEMORY"; echo END; } >> '${launched}'\ncat > /dev/null\ncat '${join(folder, 'stream')}'\n`);
  chmodSync(path, 0o755);
  return {path, launched: () => readFileSync(launched, 'utf8').split('\nEND\n')[0].split('\n')};
}

const permit = {provider: 'anthropic', model: 'fake-model', purpose: 'prueba', expires: '2999-01-01T00:00:00Z',
  max_sessions: SAMPLE.pilotSessions, max_tokens: 5_000_000, max_requests: 5000, currency: 'USD', max_cost: 100,
  max_session_cost: 1, usd_per_million_tokens: 10, worlds_sha256: worldsSha(), pilot: true,
  margin_tokens: 1000, unverified_first_call: FIRST_CALL};

const without = (args: string[]) => {
  assert.equal(args[args.indexOf('--setting-sources') + 1], '', 'no settings of the person, of the project or local');
  assert.ok(args.includes('--setting-sources'));
  assert.ok(args.includes('MDS=1'), 'no instructions of the person or of the project');
  assert.ok(args.includes('MEMORY=1'), 'no memory of its own');
};

test('r2: a session of the real program is launched with no instructions, and all it prints is heard, failed or cut', async t => {
  const folder = dir(t);
  const stream = [JSON.stringify({type: 'system', subtype: 'init', tools: SETUPS.cortex.allowed}),
    JSON.stringify(user({type: 'tool_result', content: 'visto-en-herramienta'})),
    JSON.stringify({type: 'result', subtype: 'success', is_error: true, result: 'quota', usage: {input_tokens: 1, output_tokens: 1}}),
    '{"cortada": "visto-en-linea-cortada'];
  const claude = program(folder, stream);
  const heard: string[] = [];
  const assistant = realAssistant(claude.path, permit, folder);
  await assert.rejects(assistant({arm: 'raw', phase: 'answer', world: worlds()[0], message: 'hola', scope: join(folder, 'scope'),
    database: join(folder, 'db'), state: join(folder, 'state'), hear: events => heard.push(JSON.stringify(events))}), SessionFailed);
  assert.match(heard.join(), /visto-en-herramienta/);
  assert.match(heard.join(), /visto-en-linea-cortada/);
  without(claude.launched());
});

test('r2: the calls of the product are launched with no instructions of the machine or of a project', async t => {
  const folder = dir(t);
  const claude = program(folder, [JSON.stringify({type: 'result', is_error: true, result: 'usage limit reached'})]);
  const path = join(folder, 'permit.json');
  writeFileSync(path, JSON.stringify(permit));
  const found = await run(['--out', join(folder, 'out'), '--claude', claude.path, '--permit', path]);
  assert.equal(found.stopped, 'provider');
  const args = claude.launched();
  assert.ok(args.includes('--safe-mode'), 'no customizations at all');
  without(args);
});

// ── r2 P2-1: a full tray ends the tidying of its world, not the measurement ─

test('r2: with the tray full the run goes on, writes its report and says what happened', async t => {
  const out = join(dir(t), 'out');
  let calls = 0;
  // A made-up model that passes its exam (360 calls) and then says yes to every pair.
  const found = await run(['--simulated', '--worlds', '1', '--out', out], {model: prompt => {
    const answered = JSON.parse(answerFor(prompt));
    return JSON.stringify(++calls > 360 && 'answer' in answered ? {...answered, answer: 'yes'} : answered);
  }});
  assert.equal(found.stopped, null);
  assert.equal(found.worlds, 1);
  assert.deepEqual(found.tray_full, ['w00']);
  assert.match(readFileSync(join(out, 'report.md'), 'utf8'), /w00.*bandeja se llenó/);
});

test('r2: a run that stops says why in its report', async t => {
  const out = join(dir(t), 'out');
  const model = wire(t);
  model.cutAfter = 0;
  const found = await run(['--simulated', '--worlds', '1', '--out', out]);
  assert.equal(found.stopped, 'provider');
  assert.equal(found.cause, 'QUOTA_EXHAUSTED');
  assert.match(readFileSync(join(out, 'report.md'), 'utf8'), /Se paró antes de acabar \(provider: QUOTA_EXHAUSTED\)/);
});
