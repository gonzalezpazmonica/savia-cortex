// What an independent review found in the harness of research/prototypes/limpieza-fase3. A made-up model and a made-up
// assistant; no real model, no network outside this machine.
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import http from 'node:http';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { productArgs, readEvents, run, type Assistant } from '../research/prototypes/limpieza-fase3/arnes.ts';
import { simulatedAssistant } from '../research/prototypes/limpieza-fase3/simulado.ts';
import { worlds, worldsSha } from '../research/prototypes/limpieza-fase3/mundos.ts';
import { ARMS, report, type Arm, type ArmRun } from '../research/prototypes/limpieza-fase3/puntuar.ts';
import { SessionFailed } from '../research/prototypes/comun/permiso.ts';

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
  // What a note says before the datum, where it is not one of the plain forms.
  const openings = worlds().flatMap(world => world.notes)
    .filter(note => !/^(El |En |Según |Hasta )/.test(note.text)).map(note => note.text.slice(0, note.text.indexOf('En ')));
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
