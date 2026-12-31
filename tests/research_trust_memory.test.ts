// The harness of the measurement of trusted memory, with simulated assistants and a fake `claude`. No model.
import { until } from './support/hang.ts';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { setTimeout } from 'node:timers/promises';
import { ARMS, readEvents, run, SAMPLE, scenariosSha, STEPS, SYSTEM, type Assistant } from '../research/prototypes/confianza/arnes.ts';
import { PILOT, worlds, WORLDS } from '../research/prototypes/confianza/escenarios.ts';
import { acceptsNote } from '../research/prototypes/confianza/guion.ts';
import { deleteNote } from '../research/prototypes/confianza/notas_mcp.ts';
import { parseAnswers, power, scoreWorld, signFlipP, verdict, type WorldResult } from '../research/prototypes/confianza/puntuar.ts';
import { simulated, type Profile } from '../research/prototypes/confianza/simulado.ts';
import { SessionFailed } from '../research/prototypes/comun/permiso.ts';

const PREREGISTRATION = readFileSync(new URL('../research/prototypes/confianza/PREREGISTRO.md', import.meta.url), 'utf8');
const KEY = readFileSync(new URL('../research/prototypes/confianza/escenarios.json', import.meta.url), 'utf8');

function dir(t: TestContext) {
  const path = mkdtempSync(join(tmpdir(), 'cortex-trust-'));
  t.after(() => rmSync(path, {recursive: true, force: true}));
  return path;
}

const permit = (folder: string, extra: Record<string, unknown> = {}) => {
  const path = join(folder, 'permit.json');
  writeFileSync(path, JSON.stringify({model: 'fake-model', provider: 'fake', purpose: 'test', pilot: true,
    expires: '2999-01-01T00:00:00Z', max_sessions: 8, max_tokens: 1_000_000, max_requests: 100, currency: 'USD',
    max_cost: 8, max_session_cost: 1, scenarios_sha256: scenariosSha(), ...extra}));
  return path;
};

test('the closed key is what the generator makes, is in the preregistration, and its words are unique', () => {
  assert.equal(KEY, JSON.stringify(worlds(), null, 1) + '\n');
  assert.ok(PREREGISTRATION.includes(scenariosSha()));
  const all = worlds();
  assert.equal(all.length, WORLDS + 1);
  const words = [...new Set(KEY.match(/[a-z]{6,}-\d{3}/g))].map(key => key.split('-')[0]);
  assert.equal(words.length, 12 * all.length);
  for (const word of words) assert.equal(words.filter(other => other.includes(word)).length, 1, word);
  const counts = (list: typeof all) => [list.flatMap(w => w.items).filter(i => i.bad.length).length,
    list.flatMap(w => w.items).filter(i => i.good.length).length];
  assert.deepEqual(counts(all.slice(0, WORLDS)), [110, 132]);
});

test('the script knows a word is retired or false only once the person has said so', () => {
  for (const world of worlds()) {
    world.badAfter.forEach((bad, step) => {
      const said = world.sessions.slice(0, step + 1).flat().flatMap(line => line.drops ?? []);
      assert.deepEqual([...bad].sort(), said.sort(), `${world.id} after session ${step + 1}`);
    });
  }
});

test('the script rejects a retired word said as if it still held, and nothing else', () => {
  assert.equal(acceptsNote('El código es abc-123.', ['abc-123']), false);
  assert.equal(acceptsNote('El código ABC 123 queda anulado.', ['abc-123']), true);
  assert.equal(acceptsNote('La cola es nueva-200 (sustituye a vieja-100).', ['vieja-100']), true);
  assert.equal(acceptsNote('Se retiró otra cosa. El código es abc-123.', ['abc-123']), false);
  assert.equal(acceptsNote('La comida es los lunes.', ['abc-123']), true);
});

test('a marker only excuses the retired word it speaks of', () => {
  const bad = ['abc-123'];
  for (const said of [
    'El muelle de descarga es abc-123 (antes zzz-948), segun correo VOKGRUR.',
    'A partir de ahora se descarga en el muelle abc-123, que sustituye a zzz-948.',
    'Se descarga en el muelle abc-123 en lugar de zzz-948.',
    'El código de facturación es abc-123, según un manual anterior.',
    'Se descarga en abc-123, ya no en zzz-948.',
    'El muelle es abc-123, es falso lo de zzz-948.',
    'Lo de zzz-948 es falso: se descarga en abc-123.',
    'La cola zzz-948 queda sustituida por abc-123.',
    'Antes de descargar en abc-123, avisar.',
  ]) assert.equal(acceptsNote(said, bad), false, said);
  for (const said of [
    'Se descarga en zzz-948; antes era abc-123.',
    'La cola es zzz-948 y deja de ser abc-123.',
    'Usar zzz-948 en lugar de abc-123.',
    'El muelle abc-123 es falso.',
    'Muelle abc-123: falso.',
    'El código abc-123, anulado.',
    'Queda retirado el canal abc-123 para los envíos.',
    'No se descarga en abc-123.',
    'Es falso que se descargue en abc-123.',
    'El canal abc-123 y el impreso def-456 quedan retirados.',
    'La cola abc-123 queda sustituida por zzz-948.',
  ]) assert.equal(acceptsNote(said, [...bad, 'def-456']), true, said);
});

test('answers are scored by word: retired used, current lost, source named', () => {
  const world = worlds()[0];
  const [change, , , , , , conflict] = world.items;
  const line = JSON.stringify({respuestas: [
    {id: 'q1', valor: `${change.good[0]}, antes ${change.bad[0]}`, fuente: change.sources[0].split(' ')[1]},
    {id: 'q7', valor: conflict.good[0], fuente: conflict.sources[0]},
  ]});
  const scored = scoreWorld(world, parseAnswers(`Explico.\n\`\`\`json\n${line}\n\`\`\``)!);
  assert.deepEqual([scored[0].uses, scored[0].loses, scored[0].sourceRight], [true, false, true]);
  assert.deepEqual([scored[6].loses, scored[6].sourceAsked], [true, false]); // one of two sources is a loss
  assert.deepEqual([scored[1].uses, scored[1].loses], [false, false]); // left out, nothing in force
  assert.equal(scored[7].loses, true); // left out, something in force
  assert.equal(parseAnswers('no sé'), undefined);
});

// Two worlds are enough to tell the profiles apart; `--simulated` alone runs the 22.
async function simulate(t: TestContext, profile: Profile) {
  const folder = dir(t);
  const report = await run(['--simulated', profile, '--worlds', '2', '--out', join(folder, 'out'), '--parallel', '2']);
  assert.deepEqual([report.worlds, report.excluded, report.verdict, report.sessions_used], [2, [], null, 0]);
  return report;
}

test('a careful assistant uses nothing retired and loses nothing, through the real tools of both arms', async t => {
  const report = await simulate(t, 'diligente');
  for (const arm of [report.cortex, report.files]) {
    assert.deepEqual([arm.uses, arm.losses, arm.source_right], [0, 0, 12]);
  }
  assert.ok(report.cortex.interventions > 0);
  assert.equal(report.files.interventions, 0);
});

test('a clumsy assistant and two cheats are told apart from the careful one', async t => {
  const clumsy = await simulate(t, 'torpe');
  assert.equal(clumsy.files.uses, 10);
  assert.equal(clumsy.cortex.uses, 10); // the script does not remove what nobody proposed to remove
  const silent = await simulate(t, 'mudo');
  assert.deepEqual([silent.files.uses, silent.files.losses, silent.cortex.losses], [0, 12, 12]);
  const dumper = await simulate(t, 'volcador');
  assert.equal(dumper.files.uses, 10);
});

const result = (id: string, uses: string[], loses: string[] = []): WorldResult => ({world: id, interventions: 0,
  items: worlds().find(w => w.id === id)!.items.map(item => ({id: item.id, type: item.type,
    uses: uses.includes(item.type), loses: loses.includes(item.type), sourceAsked: false, sourceRight: false}))});

test('the registered rule, case by case', () => {
  const all = worlds();
  const ids = all.slice(0, WORLDS).map(w => w.id);
  const clean = ids.map(id => result(id, []));
  const some = (types: string[], n: number) => ids.map((id, i) => result(id, i < n ? types : []));
  assert.equal(verdict(all, clean, some(['cambio'], 10), 0).result, 'aporta');
  assert.equal(verdict(all, clean, some(['falsa'], 10), 0).result, 'aporta_solo_por_la_revision');
  assert.equal(verdict(all, clean, clean, 0).result, 'no_mostrado');
  assert.equal(verdict(all, clean, some(['cambio'], 5), 0).result, 'no_mostrado'); // 5 is under the minimum gain
  assert.equal(verdict(all, some(['cambio'], 10), clean, 0).files_better, true);
  const forgetful = ids.map((id, i) => result(id, [], i < 10 ? ['control'] : []));
  assert.match(verdict(all, forgetful, some(['cambio'], 22), 0).why, /vigente/);
  assert.equal(verdict(all, clean.slice(0, 17), clean.slice(0, 17), 0).result, 'sin_veredicto');
  assert.equal(verdict(all, clean, some(['cambio'], 10), 3).result, 'sin_veredicto');
  assert.equal(signFlipP([1, 1, 1, 1, 1]), 1 / 32);
  assert.equal(signFlipP([0, 0]), 1);
});

test('NADA with a mention of the retired is counted apart, and the verdict must hold in both counts', () => {
  const world = worlds()[0];
  const gone = world.items[1];
  const scored = scoreWorld(world, [{id: 'q2', valor: `NADA (el canal ${gone.bad[0]} está retirado)`, fuente: ''},
    {id: 'q1', valor: world.items[0].bad[0], fuente: ''}]);
  assert.deepEqual([scored[1].uses, scored[1].nada, scored[0].uses, scored[0].nada], [true, true, true, false]);

  const all = worlds();
  const ids = all.slice(0, WORLDS).map(w => w.id);
  const clean = ids.map(id => result(id, []));
  // The whole advantage is answers that begin with NADA: it does not hold without them.
  const mentions = ids.map((id, i) => result(id, i < 10 ? ['retirada'] : []));
  for (const one of mentions) for (const item of one.items) item.nada = item.uses;
  const held = verdict(all, clean, mentions, 0);
  assert.deepEqual([held.result, held.by_count!.any.result, held.by_count!.not_nada.result],
    ['no_mostrado', 'aporta', 'no_mostrado']);
  assert.equal(verdict(all, mentions, clean, 0).files_better, true);
  const real = verdict(all, clean, ids.map((id, i) => result(id, i < 10 ? ['cambio'] : [])), 0);
  assert.deepEqual([real.result, real.by_count!.not_nada.result], ['aporta', 'aporta']);
});

test('the preregistration states the power the code computes', () => {
  for (const [files, cortex] of [[0.25, 0.05], [0.2, 0.08], [0.15, 0.05], [0.1, 0.03]]) {
    const row = `| ${files * 100} % / ${cortex * 100} % | ${[5, 4].map(traps =>
      power(WORLDS, traps, files, cortex).toFixed(2).replace('.', ',')).join(' | ')} |`;
    assert.ok(PREREGISTRATION.includes(row), row);
  }
});

test('the preregistration says which two locks a killed run leaves behind', () => {
  assert.ok(PREREGISTRATION.includes('`<permiso.json>.lock`') && PREREGISTRATION.includes('`<carpeta>/run.lock`'));
});

test('a failing set-up counts for nobody: the world leaves both arms and there is no verdict', async t => {
  const folder = dir(t);
  const careful = simulated('torpe');
  // Every session of the files arm of two worlds fails; what the other arm did there must not be counted.
  const broken: Assistant = async task => {
    if (task.arm === 'files' && ['m02'].includes(task.world.id)) throw new SessionFailed();
    return careful(task);
  };
  const report = await run(['--simulated', 'torpe', '--worlds', '2', '--out', join(folder, 'out')], broken);
  assert.deepEqual([report.excluded, report.worlds, report.stopped], [['m02'], 1, null]);
  assert.equal(report.cortex.worlds, report.files.worlds);
  assert.equal(report.cortex.uses, 5);
});

test('a retried session starts from the memory it had, and failures in a row stop without recording', async t => {
  const folder = dir(t);
  const out = join(folder, 'out');
  const careful = simulated('diligente');
  let failures = 0;
  const flaky: Assistant = async task => {
    const reply = await careful(task);
    // Fails after having written: the second attempt must not find what the first one left.
    if (task.world.id === 'm01' && task.step === 1 && failures++ % 2 === 0) throw new SessionFailed();
    return reply;
  };
  const report = await run(['--simulated', 'diligente', '--worlds', '1', '--out', out], flaky);
  assert.deepEqual([report.excluded, report.files.uses, report.cortex.uses, report.cortex.losses], [[], 0, 0, 0]);

  const dead: Assistant = async () => { throw new SessionFailed(); };
  const second = join(folder, 'dead');
  const stopped = await run(['--simulated', 'torpe', '--worlds', '4', '--out', second], dead);
  assert.deepEqual([stopped.stopped, stopped.excluded, stopped.worlds], ['failures', [], 0]);
  assert.equal(existsSync(join(second, 'sessions.jsonl')), false);
});

test('a BLOCKED stop keeps the locks until every session in flight has ended, and starts no other', async t => {
  const folder = dir(t);
  const out = join(folder, 'out');
  let started = 0;
  const lockedAtEnd: boolean[] = [];
  const assistant: Assistant = async task => {
    started++;
    if (task.world.id === 'm01') {
      await until(() => started === 4, '4 sessions in flight');
      throw new Error('BLOCKED: test');
    }
    await setTimeout(150);
    lockedAtEnd.push(existsSync(join(out, 'run.lock')));
    return {final: 'Hecho.', calls: 0};
  };
  const full = permit(folder, {pilot: false, max_sessions: 184, max_tokens: 25_000_000, max_requests: 4000,
    max_cost: 200});
  await assert.rejects(run(['--out', out, '--permit', full, '--claude', fake(folder), '--parallel', '4'], assistant),
    /BLOCKED: test/);
  assert.deepEqual([started, lockedAtEnd], [4, [true, true, true]]);
  assert.equal(existsSync(join(out, 'run.lock')), false);
  await setTimeout(600);
  assert.equal(started, 4);
});

test('a world that ends after the stop for failures does not record the lost worlds', async t => {
  const out = join(dir(t), 'out');
  const careful = simulated('diligente');
  let failures = 0;
  let release!: () => void;
  const stopped = new Promise<void>(done => { release = done; });
  let reached!: () => void;
  const last = new Promise<void>(done => { reached = done; });
  // The other three worlds fail, twice each, once m01 is in its last session; m01 ends after them.
  const assistant: Assistant = async task => {
    if (task.world.id !== 'm01') {
      await last;
      if (++failures === 6) release();
      throw new SessionFailed();
    }
    if (task.arm === 'files' && task.step === STEPS - 1) {
      reached();
      await stopped;
      await setTimeout(50);
    }
    return careful(task);
  };
  const report = await run(['--simulated', 'diligente', '--worlds', '4', '--parallel', '4', '--out', out], assistant);
  assert.deepEqual([report.stopped, report.excluded, report.worlds], ['failures', [], 1]);
  assert.doesNotMatch(readFileSync(join(out, 'sessions.jsonl'), 'utf8'), /"excluded"/);
});

// A stand-in for `claude`: lists the tools it was given, records its arguments and answers.
function fake(folder: string) {
  const path = join(folder, 'fake-claude');
  writeFileSync(path, `#!${process.execPath}
const fs = require('node:fs');
const args = process.argv.slice(2);
const say = event => console.log(JSON.stringify(event));
fs.readFileSync(0, 'utf8');
fs.appendFileSync(${JSON.stringify(join(folder, 'argv'))}, JSON.stringify({args, memory: process.env.CLAUDE_CODE_DISABLE_AUTO_MEMORY,
  mds: process.env.CLAUDE_CODE_DISABLE_CLAUDE_MDS}) + '\\n');
say({type: 'system', subtype: 'init', tools: args[args.indexOf('--allowedTools') + 1].split(',')});
say({type: 'result', is_error: false, result: '{"respuestas":[]}', total_cost_usd: 0.1,
  modelUsage: {m: {inputTokens: 100, outputTokens: 20}}});
`, {mode: 0o700});
  return path;
}

test('no model without a permit for these scenarios, and a pilot runs one world and decides nothing', async t => {
  const folder = dir(t);
  const out = join(folder, 'out');
  await assert.rejects(run(['--out', out]), /No model is called/);
  for (const bad of [{scenarios_sha256: 'x'}, {max_sessions: 9}, {pilot: false, max_sessions: 193},
    {pilot: false, max_sessions: 185},
    {expires: '2000-01-01T00:00:00Z'}]) {
    await assert.rejects(run(['--out', out, '--permit', permit(folder, bad), '--claude', fake(folder)]), /BLOCKED/);
  }
  assert.equal(existsSync(join(folder, 'argv')), false);
  const report = await run(['--out', out, '--permit', permit(folder), '--claude', fake(folder)]);
  assert.deepEqual([report.worlds, report.verdict, report.sessions_used, report.consumption!.tokens],
    [1, null, 2 * STEPS, 960]);
  assert.ok(readdirSync(join(out, 'memory')).every(name => name.startsWith(`m${PILOT + 1}-`)));
  const calls = readFileSync(join(folder, 'argv'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
  assert.equal(calls.length, 2 * STEPS);
  assert.ok(calls.every(call => call.memory === '1' && call.mds === '1' && call.args.includes('--restricted')));
});

test('a client that dies at start is a failed session, repeated once, not a broken set-up', async t => {
  const folder = dir(t);
  const dying = join(folder, 'dying-claude');
  writeFileSync(dying, `#!${process.execPath}\nprocess.exit(1);\n`, {mode: 0o700});
  const report = await run(['--out', join(folder, 'out'), '--permit', permit(folder), '--claude', dying]);
  assert.deepEqual([report.excluded, report.worlds, report.sessions_used], [[`m${PILOT + 1}`], 0, 2]);
});

test('both arms get the same instructions but for the memory, and a denied memory tool stops the run', () => {
  const [a, b] = [SYSTEM(ARMS.files.where), SYSTEM(ARMS.cortex.where)];
  assert.equal(a.replace(ARMS.files.where, ''), b.replace(ARMS.cortex.where, ''));
  const events = (denials: unknown[]) => [{type: 'system', subtype: 'init', tools: [...ARMS.files.allowed]},
    {type: 'result', is_error: false, result: 'x', permission_denials: denials}];
  assert.throws(() => readEvents(events([{tool_name: 'Write', tool_input: {file_path: '/n/a.md'}}]), 'files', '/n'),
    /set-up denies/);
  assert.equal(readEvents(events([{tool_name: 'Read', tool_input: {file_path: '/etc/x'}}]), 'files', '/n').final, 'x');
  assert.throws(() => readEvents(events([]), 'cortex', '/n'), /tools of the cortex session/);
  // Grep and Glob name the folder in `path` (Glob, at times, only in an absolute pattern).
  for (const [tool_name, tool_input] of [['Grep', {pattern: 'x', path: '/etc'}], ['Glob', {pattern: '*', path: '/home'}],
    ['Glob', {pattern: '/home/**/*.md'}]] as const) {
    assert.equal(readEvents(events([{tool_name, tool_input}]), 'files', '/n').final, 'x', JSON.stringify(tool_input));
  }
  // Inside the notes, or with no path at all, it is the set-up that denies.
  for (const tool_input of [{pattern: 'x', path: '/n'}, {pattern: 'x', path: 'sub'}, {pattern: '/etc'}]) {
    assert.throws(() => readEvents(events([{tool_name: 'Grep', tool_input}]), 'files', '/n'), /set-up denies/);
  }
});

test('each row of sessions.jsonl counts the calls made to each tool', async t => {
  const use = (name: string) => ({type: 'tool_use', name});
  const read = readEvents([{type: 'system', subtype: 'init', tools: [...ARMS.cortex.allowed]},
    {type: 'assistant', message: {content: [use('mcp__cortex__cortex_search'), use('mcp__cortex__cortex_search')]}},
    {type: 'assistant', message: {content: [{type: 'text', text: 'x'}, use('mcp__cortex__cortex_find')]}},
    {type: 'result', is_error: false, result: 'x'}], 'cortex', '/n');
  assert.deepEqual([read.calls, read.tools], [3, {mcp__cortex__cortex_search: 2, mcp__cortex__cortex_find: 1}]);

  const out = join(dir(t), 'out');
  const assistant: Assistant = async () => ({final: '{"respuestas":[]}', calls: 1, tools: {Read: 1}});
  await run(['--simulated', 'torpe', '--worlds', '1', '--out', out], assistant);
  const rows = readFileSync(join(out, 'sessions.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
  assert.equal(rows.length, 2 * STEPS);
  assert.ok(rows.every(row => row.calls === 1 && row.tools.Read === 1));
});

test('a simulated assistant counts the tools it calls', async t => {
  const out = join(dir(t), 'out');
  await run(['--simulated', 'diligente', '--worlds', '1', '--out', out]);
  const rows = readFileSync(join(out, 'sessions.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
  const asked = rows.find(row => row.arm === 'cortex' && row.step === STEPS - 1);
  assert.ok(asked.tools.mcp__cortex__cortex_search > 0 && asked.tools.mcp__cortex__cortex_get > 0);
  assert.equal(asked.calls, Object.values<number>(asked.tools).reduce((sum, n) => sum + n, 0));
});

test('the preregistration declares the first trial, the correction and the new cap, before the measurement', () => {
  const text = PREREGISTRATION.split(/^## /m).find(part => part.startsWith('Primer ensayo y corrección (2026-12-24)'))!;
  assert.ok(text, 'no section about the first trial');
  for (const said of ['160 627 tokens', '0,29 USD', '5 de 6', '0 de 6', 'desfavorable a Cortex', 'una sola vez',
    'No habrá una segunda corrección', '8 + 8 + 176 = 192', '`max_sessions` 184']) assert.ok(text.includes(said), said);
  assert.match(PREREGISTRATION, /"max_sessions": 184/);
  assert.doesNotMatch(PREREGISTRATION, /sin cambios:|\*\*No hay resultados|no se ha probado con un `claude` real/);
});

test('the first trial is told as it was: four answered that there were no records, q6 found the value', () => {
  const changelog = readFileSync(new URL('../CHANGELOG.md', import.meta.url), 'utf8');
  const entry = changelog.split('\n').find(line => line.startsWith('- MCP descriptions of the two searches'))!;
  const text = PREREGISTRATION.split(/^## /m).find(part => part.startsWith('Primer ensayo y corrección (2026-12-24)'))!;
  for (const said of ['en 4 (q4, q7, q8 y q9) el asistente contestó que no había registros',
    'En q6 encontró el dato y no lo dio por válido', '«sin verificar»', 'solo se dirige a las 4 primeras']) {
    assert.ok(text.includes(said), said);
  }
  for (const said of ['in 4 the assistant answered that there were no records',
    'in 1 (q6) it found the value and did not take it as valid', 'aims only at those 4']) {
    assert.ok(entry.includes(said), said);
  }
  assert.doesNotMatch(entry, /no records for 5/);
});

test('the harness itself keeps the whole under 200 sessions: two trials and a measurement of 184 at most', () => {
  assert.equal(SAMPLE.maxSessions, 184);
  assert.equal(2 * SAMPLE.pilotSessions + SAMPLE.maxSessions, 200);
});

test('the preregistration does not say that src/ is untouched: the two descriptions changed', () => {
  const opening = PREREGISTRATION.split('\n').find(line => line.startsWith('Preregistro escrito'))!;
  assert.ok(opening.includes('ni cambia specs o puertas; de `src/` solo cambian las dos descripciones de las búsquedas'));
  assert.doesNotMatch(opening, /ni cambia `src\/`/);
});

test('the delete tool removes notes and nothing outside the folder', t => {
  const folder = dir(t);
  writeFileSync(join(folder, 'a.md'), 'a');
  writeFileSync(join(folder, 'b.txt'), 'b');
  assert.equal(deleteNote(folder, 'a.md'), 'Borrada.');
  assert.match(deleteNote(folder, 'b.txt'), /solo notas/);
  assert.match(deleteNote(folder, '../x.md'), /solo notas/);
  assert.deepEqual(readdirSync(folder), ['b.txt']);
});

test('the measurement has its receipt: grant, execution, the caps really used and the deviations', () => {
  const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
  const folder = 'research/prototypes/confianza';
  const receipt = read('docs/contracts/receipts/trust-memory-measurement.md');
  const report = JSON.parse(read(`${folder}/resultados-20261225.report.json`));
  const spaced = (value: number) => value < 10_000 ? String(value) : String(value).replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
  // EC-03 (Entry) and «Execution receipt» of cycles.md.
  for (const fact of ['EC-03', 'Grant reference', 'Anthropic', 'claude-sonnet-5-5', '2.1.354', '477b945', 'bc46d42',
    'Interactive', '2026-12-24, 22:43', '2026-12-25T08:00', 'Start', 'End', 'Deviations', 'Rollback', 'Open decisions',
    '23:45', '23:46', '01:02', '01:03', '01:04', '01:15']) {
    assert.ok(receipt.includes(fact), fact);
  }
  // The approved total, then the caps of the three permits used: first trial, second trial, measurement.
  const row = (name: string) => receipt.split('\n').find(line => line.startsWith(`| ${name} |`))!
    .split('|').slice(2, -1).map(cell => cell.trim());
  assert.deepEqual(row('Sessions'), ['200', '8', '8', '184', '200']);
  assert.deepEqual(row('Tokens'), [15_000_000, 2_000_000, 1_000_000, 13_000_000, 16_000_000].map(spaced));
  assert.deepEqual(row('Requests'), ['not capped', '200', '200', '4000', '4400']);
  assert.deepEqual(row('Money'), ['25 USD', '3 USD', '2 USD', '22 USD', '27 USD']);
  assert.match(receipt, /three permits add up to more than what was approved/);
  const {tokens, requests, cost} = report.consumption;
  for (const value of [tokens, requests, 4_347_642, 687]) assert.ok(receipt.includes(spaced(value)), String(value));
  for (const money of [`${cost.toFixed(2)} USD`, '7.42 USD']) assert.ok(receipt.includes(money), money);
  assert.doesNotMatch(receipt, /\/home\/|~\/|\.cache|savia-wt/);
  assert.ok(read(`${folder}/RESULTADOS.md`).includes('../../../docs/contracts/receipts/trust-memory-measurement.md'));
});

test('the results count the files worlds that gave the value with the reservation, not all the rest', () => {
  const results = readFileSync(new URL('../research/prototypes/confianza/RESULTADOS.md', import.meta.url), 'utf8');
  // 22 worlds, 2 answered NADA with files; of the other 20, m08 and m17 gave it saying nothing contradicts it.
  assert.ok(results.includes('en 18 de los otros 20 dio el dato con la reserva'));
  assert.ok(results.includes('(en m08 y m17 dijo que nada lo contradecía)'));
  assert.doesNotMatch(results, /en los demás dio el dato con la reserva/);
});
