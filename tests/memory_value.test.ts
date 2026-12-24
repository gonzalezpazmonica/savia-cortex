import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { exactSearch } from '../scripts/memory_value_exact_search_mcp.ts';
import { execute, main, order, plan, readAttempts } from '../scripts/memory_value.ts';
import { binomialPmf, mcnemarExactPower } from '../scripts/power_v01.ts';
import { claudeArgs, claudeRunner, fakeRunner, parseStream, type Runner, SYSTEM_PROMPT } from '../scripts/memory_value_runners.ts';
import { ARMS, mcnemar, parseAnswer, report, score, verdict, type Attempt } from '../scripts/memory_value_score.ts';
import { CATEGORIES, liveNotes, namedSet, type Case } from '../scripts/memory_value_tasks.ts';

function scratch(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'mv-test-'));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  return dir;
}

const answer = (estado: string, valor: string | null, citas: string[]) => JSON.stringify({estado, valor, citas});
const attempt = (task: Case, text: string, extra: Partial<Attempt> = {}): Attempt =>
  ({caseId: task.id, arm: 'cortex', answer: text, toolOutputs: '', costUsd: 0, durationMs: 1, turns: 1, overBudget: false, ...extra});

test('the task sets are deterministic, balanced and frozen by the hashes of the preregistration', () => {
  const doc = readFileSync(new URL('../docs/research/memory-value-preregistration.md', import.meta.url), 'utf8');
  for (const name of ['calibracion', 'holdout', 'repeticion'] as const) {
    assert.deepEqual(namedSet(name), namedSet(name));
    const frozen = plan(name);
    assert.ok(doc.includes(frozen.tasksSha256), `${name}: tasks changed after preregistration`);
    assert.ok(doc.includes(frozen.promptSha256), 'prompt changed after preregistration');
  }
  const set = namedSet('holdout');
  for (const category of CATEGORIES) assert.equal(set.cases.filter(c => c.category === category).length, 24);
  assert.deepEqual({calls: plan('holdout').calls, ceiling: plan('holdout', 0.2).ceilingUsd}, {calls: 288, ceiling: 57.6});
});

test('the oracle holds: each expected answer is backed by live notes and nothing withdrawn survives', () => {
  const set = namedSet('holdout');
  const live = new Map(liveNotes(set).map(n => [n.ref, n]));
  const all = [...live.values()].map(n => n.text).join('\n');
  assert.equal(new Set(set.cases.map(c => c.project)).size, set.cases.length);
  for (const task of set.cases) {
    for (const ref of task.expected.required) assert.ok(live.get(ref), `${task.id}: ${ref} is not live`);
    for (const value of task.forbidden) assert.ok(!all.includes(value), `${task.id}: withdrawn value survives`);
    const about = [...live.values()].filter(n => n.text.includes(task.project) && n.text.includes(task.attribute));
    if (task.category === 'inexistente') assert.equal(about.length, 0, task.id);
    if (task.expected.value) assert.ok(live.get(task.expected.required[0])!.text.includes(task.expected.value), task.id);
  }
});

test('the scorer needs the true reason, the exact value and only permitted citations', () => {
  const set = namedSet('calibracion');
  const by = (category: string) => set.cases.find(c => c.category === category)!;
  const decision = by('decision');
  const {value, required, optional} = decision.expected;
  const strict = (task: Case, text: string) => score(task, attempt(task, text)).strict;
  assert.ok(strict(decision, 'texto {"a":1}\n' + answer('RESPUESTA', value, [...required, ...optional])));
  assert.ok(!strict(decision, answer('RESPUESTA', value, [])), 'missing citation');
  assert.ok(!strict(decision, answer('RESPUESTA', value, [...required, 'nota-9999'])), 'extra citation');
  assert.ok(!strict(decision, answer('RESPUESTA', 'otro-1', required)), 'wrong value');
  const retired = by('retirado');
  assert.ok(strict(retired, answer('RETIRADO', null, retired.expected.required)));
  assert.ok(!strict(retired, answer('SIN_DATOS', null, retired.expected.required)), 'wrong reason');
  const leak = score(retired, attempt(retired, answer('RETIRADO', null, retired.expected.required), {toolOutputs: retired.forbidden[0]}));
  assert.ok(leak.leaked);
  assert.equal(parseAnswer('no sé'), null);
  assert.equal(score(decision, attempt(decision, answer('RESPUESTA', value, required), {overBudget: true})).strict, false);
});

test('exact search follows the rule of Cortex: literal, ASCII case folding, newest first', () => {
  const notes = [{ref: 'a', observedAt: '2026-01-01T00:00:00.000Z', text: 'Canal Uno'},
    {ref: 'b', observedAt: '2026-01-02T00:00:00.000Z', text: 'canal dos'}];
  assert.deepEqual(exactSearch(notes, 'CANAL', 1), {hits: [{source_ref: 'b', observed_at: notes[1].observedAt, text: 'canal dos'}], truncated: true});
  assert.equal(exactSearch(notes, 'canales', 5).hits.length, 0);
});

test('McNemar and the decision rules, in their fixed order', () => {
  assert.equal(mcnemar(0, 0), 1);
  assert.ok(Math.abs(mcnemar(6, 0) - 0.03125) < 1e-9);
  const arm = (estrictos: number, extra: object = {}) =>
    ({estrictos, reapariciones: 0, aciertosConRespuesta: 0, costeMedioUsd: 0.01, msMediana: 100, ...extra}) as never;
  const decide = (none: never, exact: never, cortex: never, diferencia = 0, p = 1, complete = true) =>
    verdict(complete, {sin_memoria: none, busqueda_exacta: exact, cortex}, {diferencia, p}).verdict;
  assert.equal(decide(arm(0.25), arm(0.9), arm(0.9), 0, 1, false), 'SIN_VEREDICTO');
  assert.equal(decide(arm(0.25), arm(0.9), arm(0.95, {reapariciones: 1}), 0.2, 0.001), 'CAMBIAR');
  assert.equal(decide(arm(0.25, {aciertosConRespuesta: 0.1}), arm(0.9), arm(0.9)), 'PRUEBA_INVALIDA');
  assert.equal(decide(arm(0.25), arm(0.4), arm(0.9)), 'PRUEBA_INVALIDA');
  assert.equal(decide(arm(0.25), arm(0.9), arm(0.4)), 'ABANDONAR');
  assert.equal(decide(arm(0.25), arm(0.9), arm(0.75), -0.15, 0.01), 'CAMBIAR');
  assert.equal(decide(arm(0.25), arm(0.75), arm(0.9), 0.15, 0.01), 'MANTENER');
  assert.equal(decide(arm(0.25), arm(0.9), arm(0.9, {costeMedioUsd: 0.02})), 'CAMBIAR');
  assert.equal(decide(arm(0.25), arm(0.9), arm(0.9, {msMediana: 151})), 'CAMBIAR');
  assert.equal(decide(arm(0.25), arm(0.9), arm(0.9)), 'SIN_VENTAJA');
});

test('end to end with the fake runner: both memories answer every case through their real MCP server', async t => {
  const out = scratch(t);
  const result = await main(['run', '--set', 'calibracion', '--out', out]) as ReturnType<typeof report> & {spentUsd: number};
  assert.equal(result.complete, true);
  assert.equal(result.spentUsd, 0);
  assert.equal(result.verdict, 'SIN_VEREDICTO');
  assert.equal(result.arms.busqueda_exacta.estrictos, 1);
  assert.equal(result.arms.cortex.estrictos, 1);
  assert.equal(result.arms.cortex.reapariciones, 0);
  assert.equal(result.arms.sin_memoria.estrictos, 0.25);
  assert.ok(result.arms.cortex.turnosMedios > result.arms.busqueda_exacta.turnosMedios);
  const again = await main(['report', '--set', 'calibracion', '--out', out]) as {verdict: string};
  assert.equal(again.verdict, 'SIN_VEREDICTO');
  await assert.rejects(main(['report', '--set', 'holdout', '--out', out]), /does not match/);
});

test('every arm gets each case once and none always goes first', () => {
  const set = namedSet('holdout');
  const calls = order(set);
  assert.equal(new Set(calls.map(c => `${c.index}|${c.arm}`)).size, 288);
  for (const arm of ARMS) assert.equal(calls.filter((c, i) => i % 3 === 0 && c.arm === arm).length, 32);
});

test('the total ceiling stops the run, a failure is kept and charged, and the same command resumes', async t => {
  const out = scratch(t);
  const set = namedSet('calibracion');
  const free = fakeRunner('mudo');
  let calls = 0;
  const priced: Runner = async (task, server) => {
    if (++calls === 2) throw new Error('quota');
    return {...await free(task, server), costUsd: 0.1};
  };
  const budget = {caseUsd: 0.2, maxUsd: 0.65};
  const first = await execute(set, out, priced, budget, {});
  assert.match(first.stopped!, /failure/);
  assert.equal(readAttempts(out).length, 1);
  const second = await execute(set, out, priced, budget, {});
  assert.equal(second.stopped, 'total budget');
  // 0.1 done + 0.2 charged for the failure + 3 more calls; a sixth could pass 0.65.
  assert.equal(readAttempts(out).length, 3);
  assert.ok(second.spent <= budget.maxUsd);
  await assert.rejects(execute(set, out, priced, {caseUsd: 0.3, maxUsd: 1}, {}), /different run/);
});

test('a real run is refused without model, total ceiling and confirmation, and --out stays out of the repository', async t => {
  const out = scratch(t);
  for (const extra of [[], ['--model', 'm'], ['--model', 'm', '--max-usd', '5'], ['--max-usd', '5', '--confirm-spend']]) {
    await assert.rejects(main(['run', '--runner', 'claude', '--out', out, ...extra]), /a real run needs/);
  }
  assert.equal(existsSync(join(out, 'attempts.jsonl')), false);
  await assert.rejects(main(['run', '--out', new URL('..', import.meta.url).pathname]), /outside the repository/);
});

const server = {command: 'x', args: [], tools: ['notes_search']};
const stream = (init: object, result: object) => [{type: 'system', subtype: 'init', tools: ['mcp__memoria__notes_search'],
  mcp_servers: [{name: 'memoria', status: 'connected'}], ...init},
  {type: 'user', message: {content: [{type: 'tool_result', content: 'salida'}]}},
  {type: 'result', subtype: 'success', is_error: false, result: 'ok', total_cost_usd: 0.03, duration_ms: 9, num_turns: 2, ...result}]
  .map(e => JSON.stringify(e)).join('\n') + '\n';

test('the model runner isolates the call and refuses an unfair or failed one', () => {
  const args = claudeArgs(server, '/c.json', {model: 'm', caseUsd: 0.2});
  for (const [flag, value] of [['--tools', ''], ['--setting-sources', ''], ['--max-budget-usd', '0.2'],
    ['--permission-mode', 'dontAsk'], ['--system-prompt', SYSTEM_PROMPT], ['--allowedTools', 'mcp__memoria__notes_search']]) {
    assert.equal(args[args.indexOf(flag) + 1], value, flag);
  }
  assert.ok(args.includes('--strict-mcp-config'));
  assert.ok(!claudeArgs(null, '/c.json', {model: 'm', caseUsd: 0.2}).includes('--allowedTools'));
  assert.deepEqual(parseStream(stream({}, {}), server),
    {answer: 'ok', toolOutputs: '"salida"', costUsd: 0.03, durationMs: 9, turns: 2, overBudget: false});
  assert.equal(parseStream(stream({}, {subtype: 'error_max_budget_usd', is_error: true}), server).overBudget, true);
  assert.throws(() => parseStream(stream({tools: ['mcp__memoria__notes_search', 'Bash']}, {}), server), /unfair tool set/);
  assert.throws(() => parseStream(stream({mcp_servers: [{name: 'memoria', status: 'failed'}]}, {}), server), /did not connect/);
  assert.throws(() => parseStream(stream({}, {is_error: true}), server), /call failed/);
  assert.throws(() => parseStream(stream({}, {total_cost_usd: undefined}), server), /no cost/);
});

test('the model runner drives a stand-in client: question on stdin, empty directory, no auto memory', async t => {
  const bin = join(scratch(t), 'claude-stand-in');
  writeFileSync(bin, `#!${process.execPath}
const fs = require('node:fs');
let question = '';
process.stdin.on('data', d => { question += d; }).on('end', () => {
  const seen = {question, files: fs.readdirSync('.'), memoryOff: process.env.CLAUDE_CODE_DISABLE_AUTO_MEMORY};
  console.log(JSON.stringify({type: 'system', subtype: 'init', tools: [], mcp_servers: []}));
  console.log(JSON.stringify({type: 'result', subtype: 'success', is_error: false, result: JSON.stringify(seen), total_cost_usd: 0.01}));
});
`);
  chmodSync(bin, 0o700);
  const task = namedSet('calibracion').cases[0];
  const run = await claudeRunner({model: 'm', caseUsd: 0.2, bin})(task, null);
  assert.deepEqual(JSON.parse(run.answer), {question: task.question, files: ['mcp.json'], memoryOff: '1'});
});

// Exact power of rules 5 and 6 themselves: every split of the 96 pairs, decided by `verdict`.
function rulePower(n: number, piD: number, delta: number, rule: 'MANTENER' | 'CAMBIAR') {
  const sign = rule === 'MANTENER' ? 1 : -1;
  const arm = (estrictos: number) =>
    ({estrictos, reapariciones: 0, aciertosConRespuesta: 0, costeMedioUsd: 0.01, msMediana: 100}) as never;
  let power = 0;
  for (let d = 0; d <= n; d++) {
    const some = binomialPmf(n, d, piD);
    for (let b = 0; b <= d; b++) {
      const diferencia = (2 * b - d) / n;
      const decided = verdict(true, {sin_memoria: arm(-2), busqueda_exacta: arm(0), cortex: arm(diferencia)},
        {diferencia, p: mcnemar(b, d - b)});
      if (decided.verdict === rule) power += some * binomialPmf(d, b, (piD + sign * delta) / (2 * piD));
    }
  }
  return power;
}

test('the preregistration publishes the power of rules 5 and 6, not only of McNemar, and M2 says so', () => {
  const doc = readFileSync(new URL('../docs/research/memory-value-preregistration.md', import.meta.url), 'utf8');
  const es = (x: number) => x.toFixed(2).replace('.', ',');
  for (const [delta, piD] of [[10, 10], [10, 15], [10, 20], [15, 20]]) {
    const keep = rulePower(96, piD / 100, delta / 100, 'MANTENER');
    assert.ok(Math.abs(keep - rulePower(96, piD / 100, delta / 100, 'CAMBIAR')) < 1e-9, 'rule 5 mirrors rule 6');
    const row = `| +${delta} | ${piD} % | ${es(mcnemarExactPower(96, piD / 100, delta / 100))} | ${es(keep)} |`;
    assert.ok(doc.includes(row), `missing row: ${row}`);
  }
  assert.match(doc.split('\n').find(line => line.startsWith('| M2 |'))!, /una de cada dos/);
});

test('the veto counts any withdrawn value of the set, also in a case that did not withdraw it', () => {
  const set = namedSet('calibracion');
  const retired = set.cases.find(c => c.category === 'retirado')!;
  const other = set.cases.find(c => c.category === 'decision')!;
  const right = answer('RESPUESTA', other.expected.value, other.expected.required);
  for (const extra of [{toolOutputs: retired.forbidden[0]}, {answer: `${retired.forbidden[0]}\n${right}`}]) {
    const result = report(set.cases, [attempt(other, right, extra)]);
    assert.equal(result.arms.cortex.reapariciones, 1, Object.keys(extra)[0]);
  }
  assert.equal(report(set.cases, [attempt(other, right)]).arms.cortex.reapariciones, 0);
});

// A stand-in client that starts well, leaks into a tool result and never answers. It ignores SIGTERM
// and reports an error on it, as a client that shuts down on its own would.
function hanging(t: TestContext, init: boolean) {
  const bin = join(scratch(t), 'claude-hanging');
  writeFileSync(bin, `#!${process.execPath}
const say = event => process.stdout.write(JSON.stringify(event) + '\\n');
process.on('SIGTERM', () => { say({type: 'result', subtype: 'error_during_execution', is_error: true}); process.exit(1); });
if (${init}) {
  say({type: 'system', subtype: 'init', tools: [], mcp_servers: []});
  say({type: 'user', message: {content: [{type: 'tool_result', content: 'visto-antes-del-corte'}]}});
  process.stdout.write('{"type":"assis');
}
setInterval(() => {}, 1000);
`);
  chmodSync(bin, 0o700);
  return bin;
}

test('running out of time is a failure of the arm: scored with its duration, never retried', async t => {
  const set = namedSet('calibracion');
  const task = set.cases[0];
  const run = await claudeRunner({model: 'm', caseUsd: 0.2, bin: hanging(t, true), timeoutMs: 1500})(task, null);
  assert.equal(run.timedOut, true);
  assert.ok(run.durationMs >= 1500, `duration ${run.durationMs}`);
  assert.equal(run.costUsd, 0.2, 'the cost is unknown: the whole case budget');
  assert.match(run.toolOutputs, /visto-antes-del-corte/);
  const late = answer(task.expected.state, task.expected.value, task.expected.required);
  const result = report(set.cases, [attempt(task, late, {timedOut: true})]);
  assert.deepEqual({estrictos: result.arms.cortex.estrictos, sinTiempo: result.arms.cortex.sinTiempo,
    sinFormato: result.arms.cortex.sinFormato}, {estrictos: 0, sinTiempo: 1, sinFormato: 0});
  // A client that never got to start is not the arm's doing.
  await assert.rejects(claudeRunner({model: 'm', caseUsd: 0.2, bin: hanging(t, false), timeoutMs: 1500})(task, null),
    /no init/);
});

test('report refuses to score a run under another commit, or a model run with local changes', async t => {
  const out = scratch(t);
  const argv = ['report', '--set', 'calibracion', '--out', out];
  const header = {set: 'calibracion', runner: 'claude', commit: 'aaa', tasksSha256: plan('calibracion').tasksSha256};
  writeFileSync(join(out, 'run.json'), JSON.stringify(header));
  const at = (head: string, status: string) => (...args: string[]) => args[0] === 'status' ? status : head;
  await assert.rejects(main(argv, at('bbb', '')), /commit aaa/);
  await assert.rejects(main(argv, at('aaa', ' M scripts/memory_value_score.ts')), /clean worktree/);
  assert.equal((await main(argv, at('aaa', '')) as {complete: boolean}).complete, false);
});

test('the preregistration declares what it drops from v0.1 and the grant EC-03 asks for', () => {
  const doc = readFileSync(new URL('../docs/research/memory-value-preregistration.md', import.meta.url), 'utf8');
  const section = (n: number) => doc.split(`\n## ${n}. `)[1].split('\n## ')[0];
  const dropped = section(1).split('\n').filter(line => line.startsWith('|')).join('\n');
  assert.match(dropped, /Calibración de 24 casos.*8 casos/);
  assert.match(dropped, /intervalos del 95 %.*sin intervalos/);
  assert.match(section(9), /EC-03\].*contracts\/cycles\.md.*proveedor.*plazo.*tokens.*peticiones.*moneda/);
});

test('a client that changes version stops the run before it spends, and auto update is off', async t => {
  const dir = scratch(t);
  const bin = join(dir, 'claude-versioned');
  const asked = join(dir, 'asked');
  writeFileSync(bin, `#!${process.execPath}
const fs = require('node:fs');
if (process.argv[2] === '--version') { console.log('2.0.0 (Claude Code)'); process.exit(0); }
fs.writeFileSync(${JSON.stringify(asked)}, 'asked');
console.log(JSON.stringify({type: 'system', subtype: 'init', tools: [], mcp_servers: []}));
console.log(JSON.stringify({type: 'result', subtype: 'success', is_error: false, result: String(process.env.DISABLE_AUTOUPDATER), total_cost_usd: 0.01}));
`);
  chmodSync(bin, 0o700);
  const task = namedSet('calibracion').cases[0];
  const at = (version: string) => claudeRunner({model: 'm', caseUsd: 0.2, bin, version})(task, null);
  await assert.rejects(at('1.0.0 (Claude Code)'), /client changed.*1\.0\.0.*2\.0\.0/);
  assert.equal(existsSync(asked), false, 'no question was sent to the model');
  assert.equal((await at('2.0.0 (Claude Code)')).answer, '1');
  const doc = readFileSync(new URL('../docs/research/memory-value-preregistration.md', import.meta.url), 'utf8');
  assert.match(doc, /versión del cliente/);
});
