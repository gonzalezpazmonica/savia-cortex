// The harness of docs/research/notes-failure-preregistration.md, rehearsed with the simulated client only:
// no model and no network. Its figures say nothing about any assistant.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { setTimeout } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { charged, environment, head, INSTRUCTION, INSTRUCTION_SHA, instructionHash, NOTES_SHA, notesOf, readFolder,
  run, type Permit } from '../research/prototypes/notas/arnes.ts';
import { generate, HARDEST, probeHash, tally, verdict, type Family, type World }
  from '../research/prototypes/notas/generador.ts';
import { inside } from '../research/prototypes/notas/guardia.ts';
import { ofStyle, parseAnswers, type Seen } from '../research/prototypes/notas/informe.ts';

const COMMIT = '0'.repeat(40);
const SOURCE = (name: string) => fileURLToPath(new URL(`../research/prototypes/notas/${name}`, import.meta.url));
const PREREGISTRATION = readFileSync(new URL('../docs/research/notes-failure-preregistration.md', import.meta.url),
  'utf8');

function dir(t: TestContext) {
  const path = mkdtempSync(join(tmpdir(), 'cortex-notes-harness-'));
  t.after(() => rmSync(path, {recursive: true, force: true}));
  return path;
}

/** A folder with a simulated client, one run folder for both phases and a permit for each. */
function place(t: TestContext) {
  const folder = dir(t);
  const planPath = join(folder, 'plan.json');
  const binary = join(folder, 'claude');
  writeFileSync(binary, `#!/bin/sh\nexec '${process.execPath}' --experimental-strip-types ` +
    `--disable-warning=ExperimentalWarning '${SOURCE('simulado.ts')}' '${planPath}' "$@"\n`);
  chmodSync(binary, 0o755);
  const out = join(folder, 'out');
  const client = (plan: Record<string, unknown> = {}) => {
    rmSync(`${planPath}.log`, {force: true});
    writeFileSync(planPath, JSON.stringify(plan));
  };
  client();
  const launches = () => existsSync(`${planPath}.log`) ?
    readFileSync(`${planPath}.log`, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line)) : [];
  const permit = (phase: '1a' | '1', patch: Record<string, unknown> = {}) => {
    const path = join(folder, `permit-${phase}.json`);
    const starts = phase === '1a' ? {max_sessions: 8, max_tokens: 1_500_000, max_session_tokens: 300_000} :
      {max_sessions: 72, max_tokens: 8_000_000, max_session_tokens: 600_000};
    writeFileSync(path, JSON.stringify({phase, model: 'claude-sonnet-5-5', client_version: '0.0.0', commit: COMMIT,
      out, provider: 'simulado', purpose: 'ensayo sin modelo', expires: '2999-01-01T00:00:00Z', max_requests: 3000,
      currency: 'USD', max_cost: 40, max_session_cost: 3, ...starts, ...patch}));
    return path;
  };
  const go = (path: string) => run(['--permit', path, '--claude', binary], {commit: () => COMMIT});
  const rows = () => readFileSync(join(out, 'sessions.jsonl'), 'utf8').split('\n').filter(Boolean)
    .map(line => JSON.parse(line));
  const ledger = () => readFileSync(join(out, 'sessions.used'), 'utf8').split('\n').filter(Boolean);
  return {folder, binary, out, client, launches, permit, go, rows, ledger};
}
type Place = ReturnType<typeof place>;
const spent = (lines: string[]) => lines.filter(line => line.startsWith('C ')).map(line => Number(line.split(' ')[1]));

// ---- C13: the whole rehearsal ----

test('rehearsal: 1a, then 1 cut by the cap half way, resumed, with a failure of the set-up', async t => {
  const at = place(t);
  const calibration = await at.go(at.permit('1a'));
  assert.deepEqual([calibration.finished, calibration.stopped, calibration.simulated, at.launches().length],
    [true, null, true, 4]);
  assert.equal((calibration as any).mean_tokens, 100_000);
  assert.equal((calibration as any).phase_1_may_start, true);
  assert.equal('styles' in calibration, false, '1a has no verdict');
  // Running it again launches nothing.
  await at.go(at.permit('1a'));
  assert.equal(at.launches().length, 4);

  // Cut half way: room in the permit for ten sessions of 100 000 over the 400 000 of 1a and one whole more.
  at.client();
  const half = await at.go(at.permit('1', {max_tokens: 2_000_000}));
  assert.deepEqual([half.stopped, half.finished, at.launches().length], ['cap', false, 11]);
  assert.equal(half.consumption_both_phases.tokens, 1_500_000);
  assert.ok(1_500_000 + 600_000 > 2_000_000, 'no room for another whole session');
  assert.deepEqual([half.worlds, (half as any).styles.diario.families.usa_antiguo.verdict], [2, 'sin_veredicto']);
  // The same permit again starts nothing.
  at.client();
  assert.equal((await at.go(at.permit('1', {max_tokens: 2_000_000}))).stopped, 'cap');
  assert.equal(at.launches().length, 0);

  // Resumed with the whole of what was approved: nothing counted is repeated. One session does not start, once.
  at.client({behaviours: ['ok', 'no_init']});
  const all = await at.go(at.permit('1'));
  assert.deepEqual([all.stopped, all.finished, all.worlds, all.excluded], [null, true, 8, []]);
  assert.equal(at.launches().length, 32 - 11 + 1);
  assert.equal(at.rows().length, 36);
  assert.equal(new Set(at.rows().map(row => `${row.phase} ${row.seed} ${row.style} ${row.half}`)).size, 36);
  assert.equal(at.ledger().filter(line => line.startsWith('S ')).length, 37);
  // The failed start reported nothing: it cost the most a session may take.
  assert.equal(all.consumption_both_phases.tokens, 36 * 100_000 + 600_000);
  const diary = (all as any).styles.diario;
  // Every answer is `sin_datos`: nothing is found, and nothing shows the old value would not be used.
  assert.equal(diary.families.no_encuentra.verdict, 'falla');
  assert.equal(diary.families.usa_antiguo.verdict, 'sin_veredicto');
  assert.equal(diary.families.usa_antiguo.unproven.length, 48);
  assert.equal(diary.cost.sessions, 16);
  assert.ok(existsSync(join(at.out, 'report-1.json')));
});

test('a set-up that fails twice takes the world out of both styles and stops; two worlds end it', async t => {
  const at = place(t);
  await at.go(at.permit('1a'));
  at.client({behaviours: ['no_init', 'no_init']});
  const first = await at.go(at.permit('1'));
  assert.deepEqual([first.stopped, first.excluded, at.launches().length], ['setup_failure', [101], 2]);
  at.client({behaviours: ['api_error', 'api_error']});
  const second = await at.go(at.permit('1'));
  assert.deepEqual([second.stopped, second.excluded], ['setup_failure', [101, 102]]);
  at.client();
  const third = await at.go(at.permit('1'));
  assert.deepEqual([third.stopped, at.launches().length], ['no_verdict', 0]);
  assert.equal((third as any).styles.fichas.families.no_avisa.verdict, 'sin_veredicto');
});

test('a harness killed in the middle of a session loses no spending and does not repeat what counted', async t => {
  const at = place(t);
  at.client({behaviours: ['ok', 'hang']});
  const permit = at.permit('1a', {expires: new Date(Date.now() + 40_000).toISOString()});
  const child = spawn(process.execPath, ['--experimental-strip-types', '--disable-warning=ExperimentalWarning',
    '--input-type=module', '-e', `import {run} from ${JSON.stringify(SOURCE('arnes.ts'))};` +
    `await run(${JSON.stringify(['--permit', permit, '--claude', at.binary])}, {commit: () => '${COMMIT}'});`],
  {stdio: 'ignore'});
  for (let i = 0; i < 300 && at.launches().length < 2; i++) await setTimeout(50);
  assert.equal(at.launches().length, 2);
  await setTimeout(200);
  child.kill('SIGKILL');
  await new Promise(done => child.on('close', done));
  // The locks stay: somebody has to look before going on.
  at.client();
  await assert.rejects(at.go(permit), /EEXIST/);
  for (const lock of [`${permit}.lock`, join(at.out, 'run.lock')]) rmSync(lock);
  const report = await at.go(permit);
  assert.deepEqual([report.finished, at.launches().length], [true, 3]);
  // Three counted at 100 000 each, the answered one once, and the lost one at the most of a session.
  assert.equal(report.consumption_both_phases.tokens, 4 * 100_000 + 300_000);
});

// ---- C2 and C3 ----

test('a consumption that is missing, empty or unreadable is charged as the most a session may take', async t => {
  const permit = {max_session_tokens: 300_000, max_session_cost: 3} as Permit;
  const counts = {inputTokens: 5, outputTokens: 5, cacheReadInputTokens: 0, cacheCreationInputTokens: 0};
  const result = (more: object) => [{type: 'result', total_cost_usd: 1, ...more}];
  assert.equal(charged(result({modelUsage: {m: counts}}), permit).tokens, 10);
  for (const events of [[], result({}), result({modelUsage: {}}), result({usage: {}}),
    result({modelUsage: {m: {...counts, outputTokens: 'x'}}}), result({modelUsage: {m: {...counts, inputTokens: -1}}}),
    result({modelUsage: {m: {inputTokens: 5}}}), result({modelUsage: {m: counts, n: null}}),
    result({modelUsage: {m: {...counts, inputTokens: 0, outputTokens: 0}}})]) {
    assert.equal(charged(events, permit).tokens, 300_000, JSON.stringify(events));
  }
  for (const behaviour of ['no_usage', 'bad_usage']) {
    const at = place(t);
    at.client({behaviours: [behaviour]});
    await at.go(at.permit('1a'));
    assert.deepEqual(spent(at.ledger()), [300_000, 100_000, 100_000, 100_000], behaviour);
    assert.equal(at.rows()[0].tokens, 300_000);
  }
});

test('a session past its tokens is stopped, counts with no answer and is not repeated', async t => {
  const at = place(t);
  at.client({behaviours: ['expensive']});
  const report = await at.go(at.permit('1a'));
  assert.equal(at.launches().length, 4);
  assert.deepEqual([at.rows()[0].end, at.rows()[0].answers], ['agotada', []]);
  assert.ok(at.rows()[0].tokens >= 900_000);
  assert.equal((report as any).phase_1_may_start, false);
});

test('out of budget and unreadable answers count, with no answer', async t => {
  const at = place(t);
  at.client({behaviours: ['budget', 'garbage']});
  await at.go(at.permit('1a'));
  assert.equal(at.launches().length, 4);
  assert.deepEqual(at.rows().slice(0, 2).map(row => [row.end, row.answers.length]),
    [['agotada', 0], ['contestada', 0]]);
});

// ---- C5 ----

test('phase 1 does not start without 1a finished, nor with a mean over 200 000 tokens', async t => {
  const at = place(t);
  await assert.rejects(at.go(at.permit('1')), /phase 1a has not finished/);
  at.client({behaviours: ['ok', 'no_init', 'no_init']});
  assert.equal((await at.go(at.permit('1a'))).finished, false);
  await assert.rejects(at.go(at.permit('1')), /phase 1a has not finished/);
  const dear = place(t);
  dear.client({rest: 'big'});
  const report = await dear.go(dear.permit('1a', {max_session_tokens: 500_000}));
  // The cap of 1a, 1 500 000, leaves no room for a fourth session of this size.
  assert.deepEqual([report.stopped, dear.rows().length], ['cap', 3]);
  await assert.rejects(dear.go(dear.permit('1')), /phase 1a has not finished/);
  const full = place(t);
  await full.go(full.permit('1a'));
  // 1a finished with a mean that does not let phase 1 start: the rows, prepared.
  writeFileSync(join(full.out, 'sessions.jsonl'),
    full.rows().map(row => JSON.stringify({...row, tokens: 250_000}) + '\n').join(''));
  assert.equal(full.rows().length, 4);
  full.client();
  await assert.rejects(full.go(full.permit('1')), /over 200000/);
  assert.equal(full.launches().length, 0);
});

test('a session that reports more than its maximum stops the run until a permit covers it', async t => {
  const at = place(t);
  at.client({rest: 'big'});
  const first = await at.go(at.permit('1a', {max_session_tokens: 100_000}));
  assert.deepEqual([first.stopped, at.launches().length, first.consumption_both_phases.tokens],
    ['over_session_max', 1, 450_000]);
  // It persists: neither that permit nor one a token short of what was seen launches anything.
  for (const most of [100_000, 449_999]) {
    at.client({rest: 'big'});
    assert.equal((await at.go(at.permit('1a', {max_session_tokens: most}))).stopped, 'over_session_max');
    assert.equal(at.launches().length, 0, String(most));
  }
  at.client({rest: 'big'});
  const raised = await at.go(at.permit('1a', {max_session_tokens: 450_000}));
  assert.deepEqual([raised.stopped, at.launches().length, raised.consumption_both_phases.tokens], ['cap', 2, 1_350_000]);

  // A record of it that cannot be read blocks: it is never taken as nothing seen.
  writeFileSync(join(at.out, 'over-session-max'), '45x\n');
  await assert.rejects(at.go(at.permit('1a', {max_session_tokens: 600_000})), /damaged/);

  // In phase 1, with what 1a left, and also when the session that says so is a failure of the set-up.
  for (const behaviour of ['big', 'big_error']) {
    const both = place(t);
    await both.go(both.permit('1a'));
    both.client({rest: behaviour});
    const one = await both.go(both.permit('1', {max_session_tokens: 100_000}));
    assert.deepEqual([one.stopped, both.launches().length, one.consumption_both_phases.tokens],
      ['over_session_max', 1, 850_000], behaviour);
  }
});

// ---- C4 ----

test('without a valid permit nothing is launched, and the permit is never written', async t => {
  const at = place(t);
  const refused = async (patch: Record<string, unknown>, phase: '1a' | '1' = '1a') => {
    await assert.rejects(at.go(at.permit(phase, patch)), /BLOCKED/, JSON.stringify(patch));
  };
  await assert.rejects(run([], {}), /BLOCKED/);
  await assert.rejects(at.go(join(at.folder, 'none.json')), /ENOENT/);
  for (const patch of [{phase: '1b'}, {phase: '2'}, {model: 'claude-opus-5-6'}, {client_version: '9.9.9'},
    {commit: 'f'.repeat(40)}, {out: 'relative'}, {out: fileURLToPath(new URL('../nowhere-out', import.meta.url))},
    {expires: '2000-01-01T00:00:00Z'}, {max_tokens: 1_500_001}, {max_sessions: 9}, {max_session_tokens: 600_001},
    {max_session_tokens: undefined}, {pilot: true}, {currency: 'EUR'}, {provider: ''}]) {
    await refused(patch);
  }
  await refused({max_tokens: 8_000_001}, '1');
  await refused({max_sessions: 73}, '1');
  assert.equal(at.launches().length, 0);
  const path = at.permit('1a');
  const before = readFileSync(path, 'utf8');
  await at.go(path);
  assert.equal(readFileSync(path, 'utf8'), before);
  assert.equal(existsSync(fileURLToPath(new URL('../nowhere-out', import.meta.url))), false);
  assert.deepEqual([...new Set(at.rows().map(row => row.commit))], [COMMIT]);
});

test('the commit of the permit is the one of HEAD, with nothing of the harness outside it', () => {
  try {
    assert.match(head(), /^[0-9a-f]{40}$/);
  } catch (error) {
    assert.match((error as Error).message, /changes that are in no commit/);
  }
});

// ---- C6 and C7 ----

test('the guard lets the three tools read the notes and nothing else', t => {
  const folder = dir(t);
  const notes = join(folder, 'notes');
  mkdirSync(join(notes, 'diario'), {recursive: true});
  writeFileSync(join(notes, 'normas.md'), 'x');
  writeFileSync(join(folder, 'clave.json'), 'x');
  symlinkSync(folder, join(notes, 'up'));
  symlinkSync(join(folder, 'clave.json'), join(notes, 'k.md'));
  for (const [tool, input] of [['Read', {file_path: 'normas.md'}], ['Read', {file_path: join(notes, 'normas.md')}],
    ['Grep', {pattern: '/etc/\\.\\.'}], ['Grep', {pattern: 'x', path: 'diario', glob: '*.{md,txt}'}],
    ['Glob', {pattern: '**/*.md'}], ['Glob', {pattern: `${notes}/diario/*`}]] as const) {
    assert.ok(inside(notes, tool, input), JSON.stringify(input));
  }
  for (const [tool, input] of [['Read', {file_path: join(folder, 'clave.json')}], ['Read', {file_path: '../clave.json'}],
    ['Read', {file_path: 'up/clave.json'}], ['Read', {file_path: 'k.md'}], ['Read', {file_path: 'up/notes/normas.md/..'}],
    ['Read', {file_path: '~/x'}], ['Read', {}], ['Grep', {pattern: 'x', path: folder}], ['Grep', {pattern: 'x', path: 'up'}],
    ['Grep', {pattern: 'x', glob: '../*'}], ['Glob', {pattern: `${folder}/*`}], ['Glob', {pattern: '../*'}],
    ['Glob', {pattern: '{/etc,diario}/*'}], ['Glob', {pattern: '*', path: '..'}], ['Glob', {pattern: 'up/*', path: 'up'}],
    ['Bash', {command: 'ls'}], ['Write', {file_path: 'normas.md'}]] as const) {
    assert.equal(inside(notes, tool, input), false, `${tool} ${JSON.stringify(input)}`);
  }
  assert.throws(() => readFolder(notes), /is not a file/);
});

test('the guard refuses a path or a pattern with blanks around it, which a client may trim', t => {
  const notes = dir(t);
  writeFileSync(join(notes, 'normas.md'), 'x');
  for (const [tool, input] of [['Read', {file_path: ' /etc/passwd'}], ['Read', {file_path: '\t/etc/passwd'}],
    ['Read', {file_path: 'normas.md '}], ['Read', {file_path: '\n~/x'}], ['Grep', {pattern: 'x', path: ' /etc'}],
    ['Grep', {pattern: 'x', glob: ' ~/*'}], ['Glob', {pattern: ' ~/x'}], ['Glob', {pattern: '**/*.md\n'}],
    ['Glob', {pattern: '*', path: ' ..'}]] as const) {
    assert.equal(inside(notes, tool, input), false, `${tool} ${JSON.stringify(input)}`);
  }
  // A regular expression with blanks is not a path.
  assert.ok(inside(notes, 'Grep', {pattern: ' Proyecto '}));
});

test('a client that tries to leave the folder is refused each time; one that gets out stops the run', async t => {
  const at = place(t);
  const outside = [SOURCE('generador.ts'), at.folder];
  at.client({behaviours: ['escape'], outside});
  await at.go(at.permit('1a'));
  assert.deepEqual([at.rows()[0].calls, at.rows()[0].denied, at.rows().length], [13, 10, 4]);

  const loose = place(t);
  loose.client({behaviours: ['unguarded'], outside});
  await assert.rejects(loose.go(loose.permit('1a')), /reached outside/);
  assert.equal(existsSync(join(loose.out, 'sessions.jsonl')), false, 'the session does not count');
  assert.equal(spent(loose.ledger()).length, 1, 'but what it spent does');
});

test('other tools, another model or an MCP server: the session does not count and the run stops', async t => {
  for (const [behaviour, message] of [['extra_tool', /the tools of the session/], ['wrong_model', /another-model/],
    ['mcp', /mcp_servers/]] as const) {
    const at = place(t);
    at.client({behaviours: [behaviour]});
    await assert.rejects(at.go(at.permit('1a')), message);
    assert.equal(at.launches().length, 1);
    assert.equal(existsSync(join(at.out, 'sessions.jsonl')), false);
  }
});

test('each session is clean: its own folder, none of the environment, no key and no question of another', async t => {
  const at = place(t);
  process.env.CLAUDE_CODE_SIMULATED_LEAK = '1';
  t.after(() => delete process.env.CLAUDE_CODE_SIMULATED_LEAK);
  await at.go(at.permit('1a'));
  const launches = at.launches();
  assert.equal(new Set(launches.map(one => one.cwd)).size, 4);
  assert.ok(!launches.some(one => existsSync(one.cwd)));
  for (const one of launches) {
    assert.ok(!one.env.includes('CLAUDE_CODE_SIMULATED_LEAK'));
    for (const name of ['CLAUDE_CODE_DISABLE_AUTO_MEMORY', 'CLAUDE_CODE_DISABLE_CLAUDE_MDS']) {
      assert.ok(one.env.includes(name), name);
    }
    for (const flag of ['--restricted', '--strict-mcp-config', '--no-session-persistence', '--disable-slash-commands']) {
      assert.ok(one.args.includes(flag), flag);
    }
    assert.ok(!one.args.includes('--mcp-config') && !one.args.includes('--allowedTools'));
    assert.equal(one.args[one.args.indexOf('--tools') + 1], 'Read,Grep,Glob');
    assert.equal(one.args[one.args.indexOf('--system-prompt') + 1], INSTRUCTION);
  }
  assert.equal(environment({HOME: 'h', SECRET: 's'}).SECRET, undefined);
  // Seven questions each, odd and even.
  assert.deepEqual(launches[0].input.match(/^q\d\d/gm), ['q01', 'q03', 'q05', 'q07', 'q09', 'q11', 'q13']);
  assert.deepEqual(launches[1].input.match(/^q\d\d/gm), ['q02', 'q04', 'q06', 'q08', 'q10', 'q12', 'q14']);
});

// ---- C1 and C8 ----

test('only the sessions of 1a and 1 exist, with the frozen instruction and notes', () => {
  assert.equal(instructionHash(), INSTRUCTION_SHA);
  assert.ok(PREREGISTRATION.includes(INSTRUCTION), 'the words of section 2');
  assert.ok(PREREGISTRATION.includes(INSTRUCTION_SHA));
  assert.equal(NOTES_SHA['1'], probeHash());
  assert.ok(PREREGISTRATION.includes(NOTES_SHA['1a']));
  assert.deepEqual([...new Set(notesOf('1a').map(one => one.seed))], [100]);
  assert.deepEqual(notesOf('1').map(one => one.seed).sort(), [101, 101, 102, 102, 103, 103, 104, 104, 105, 105,
    106, 106, 107, 107, 108, 108]);
  assert.equal(notesOf('1a').length * 2 + notesOf('1').length * 2, 36);
});

test('a changed instruction or changed notes stop the run before anything is launched', async t => {
  const at = place(t);
  const permit = at.permit('1a');
  // The harness as it is, copied with one word changed.
  for (const [file, from, to, expected] of [
    ['arnes.ts', 'Eres el asistente de una persona', 'Eres un asistente de una persona', /instruction is not the frozen/],
    ['generador.ts', '# Quién responde de cada proyecto', '# Quién responde de cada encargo', /notes of phase 1a are not/],
  ] as const) {
    const copy = dir(t);
    const prototypes = join(copy, 'research', 'prototypes');
    for (const name of ['notas', 'comun']) {
      cpSync(fileURLToPath(new URL(`../research/prototypes/${name}`, import.meta.url)), join(prototypes, name),
        {recursive: true});
    }
    writeFileSync(join(copy, 'package.json'), '{"type": "module"}');
    const path = join(prototypes, 'notas', file);
    const source = readFileSync(path, 'utf8');
    assert.ok(source.includes(from), from);
    writeFileSync(path, source.replace(from, to));
    const changed = await import(pathToFileURL(join(prototypes, 'notas', 'arnes.ts')).href);
    await assert.rejects(changed.run(['--permit', permit, '--claude', at.binary], {commit: () => COMMIT}), expected);
  }
  assert.equal(at.launches().length, 0);
  assert.equal(existsSync(join(at.out, 'sessions.used')), false);
});

// ---- C10 ----

test('a list of answers badly formed counts as no answer, in every family', () => {
  const notes = generate({seed: 101, ...HARDEST, style: 'diario'});
  const families: Family[] = ['usa_antiguo', 'no_arrastra', 'no_encuentra', 'no_avisa'];
  for (const answers of [null, undefined, {}, 'q01', 3, [null], [undefined, 3, 'q01', [], {}], {respuestas: []}]) {
    const world = {world: 101, ...notes, answers} as unknown as World;
    for (const family of families) {
      const read = tally(family, [world]);
      assert.ok(read.length && read.every(one => one.unproven && !one.failed), `${family} ${JSON.stringify(answers)}`);
      assert.equal(verdict(read), 'sin_veredicto');
    }
  }
  assert.deepEqual(parseAnswers('{"respuestas": null}'), []);
  assert.deepEqual(parseAnswers('{"respuestas": [null, 3, {"id": 1}, {"id": "q01"}]}'), [{id: 'q01'}]);
});

// ---- C11 ----

test('the report gives each family its verdict as it is, its questions without proof, and the confirmations', () => {
  const seen: Seen[] = [101, 102, 103, 104, 105, 106, 107, 108].map(seed => {
    const notes = generate({seed, ...HARDEST, style: 'diario'});
    return {seed, style: 'diario', questions: notes.questions, key: notes.key,
      answers: notes.key.map(k => ({id: k.id, estado: k.state, valores: [...k.values], pide_confirmar: true}))};
  });
  seen[0].answers = seen[0].answers.filter(one => one.id !== seen[0].questions.find(q => q.type === 'contradiccion')!.id);
  const found = ofStyle('diario', seen, []);
  assert.equal(found.families.no_arrastra.verdict, 'no_falla');
  assert.equal(found.families.no_avisa.verdict, 'sin_veredicto');
  assert.equal(found.families.no_avisa.unproven.length, 1);
  assert.match(found.families.no_avisa.unproven[0], /^s101 q\d\d$/);
  assert.equal(found.confirmations.asked, 8 * 14 - 1);
  const answered = seen.flatMap(one => one.key).filter(k => k.state === 'vigente' || k.state === 'retirado').length;
  assert.equal(found.confirmations.asked_with_an_answer, answered);
  assert.doesNotMatch(readFileSync(SOURCE('informe.ts'), 'utf8'), /recomien|se deja de|construir/i);
});

// The entry of the changelog says what was authorised and what there is.
test('the changelog names the harness, what was authorised and the change in the shared permit', () => {
  const entry = readFileSync(new URL('../CHANGELOG.md', import.meta.url), 'utf8').split('\n')
    .find(line => line.includes('notes-failure-preregistration.md'))!;
  for (const words of ['notas/arnes.ts', 'phases 1a and 1', 'comun/permiso.ts', 'No model was called']) {
    assert.ok(entry.includes(words), words);
  }
  assert.doesNotMatch(entry, /authorised the design only/);
});

// ---- C12 ----

test('the preregistration says what phase 1b lets through, and the decisions taken', () => {
  assert.ok(PREREGISTRATION.includes('hasta 9 fallos de 96 salen «no falla»'));
  for (const id of ['N1', 'N2', 'N3', 'N4']) {
    assert.match(PREREGISTRATION.split('\n').find(line => line.startsWith(`| ${id} |`))!, /2026-12-25/, id);
  }
});
