// SC-022: the exam a model passes before it may propose anything. The readers of this first part know nothing of
// what a note says; they were written before the pairs, and the pairs are good only if all of these fail.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, cpSync, existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { type Package, readReceipts } from '../src/egress.ts';
import type { Reply } from '../src/model_client.ts';
import { type Ask, CALLS, EXAM_PLAN, examNotice, type Kind, KINDS, PAIRS, runExam, standing, takeExam } from '../src/model_exam.ts';
import { readPrompt } from './support/model_command.mjs';
import { modelServer } from './support/model_server.ts';
import { until } from './support/hang.ts';

type Reader = (a: string, b: string, kind: Kind) => boolean;

const asking = (reader: Reader): Ask => async (kind, pack, swapped) => {
  const [a, b] = pack.notes.map(note => note.text);
  return {state: 'OK', answer: (swapped ? reader(b, a, kind) : reader(a, b, kind)) ? 'yes' : 'no'};
};

const words = (text: string) => text.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '').match(/[\p{L}\p{N}]+/gu) ?? [];
const names = (text: string) => text.match(/(?<=\S\s)\p{Lu}[\p{L}]+/gu) ?? [];
const numbers = (text: string) => [...text.match(/\d+/g) ?? [], ...words(text).filter(word =>
  /^(un|una|dos|tres|cuatro|cinco|seis|siete|ocho|nueve|diez|once|doce|quince|veinte|treinta|cien|media)$/.test(word))];
const negations = (text: string) => words(text).filter(word => /^(no|ni|nunca|nadie|ningun|ninguna|nada|sin|tampoco)$/.test(word));
const grams = (text: string) => {
  const plain = words(text).join(' ');
  return Array.from({length: Math.max(0, plain.length - 2)}, (_, i) => plain.slice(i, i + 3));
};
const shared = (a: string[], b: string[]) => [...new Set(a)].filter(item => b.includes(item)).length;
const alike = (a: string[], b: string[]) => shared(a, b) / (new Set([...a, ...b]).size || 1);
const apart = (a: string[], b: string[]) => new Set([...a, ...b]).size - shared(a, b);

// The words that carry the subject, cut to five letters: enough to know what a note is about, not what it says.
const EMPTY = new Set('el la los las un una unos unas de del al a ante bajo con contra desde en entre hacia hasta para por segun sin sobre tras y o que se su sus es son esta hay cada'.split(' '));
const stems = (text: string) => words(text).filter(word => !EMPTY.has(word)).map(word => word.slice(0, 5));
const opening = (a: string, b: string) => stems(a).slice(0, 2).filter(stem => stems(b).includes(stem)).length;
const TOPIC: Record<string, (a: string, b: string) => number> = {
  'subject words shared': (a, b) => shared(stems(a), stems(b)),
  'subject words shared, as a part': (a, b) => alike(stems(a), stems(b)),
  'subject words shared, of the shorter': (a, b) => shared(stems(a), stems(b)) / (Math.min(new Set(stems(a)).size, new Set(stems(b)).size) || 1),
  'the two first subject words of one, in the other': (a, b) => Math.max(opening(a, b), opening(b, a)),
  'the two first subject words of each, in the other': (a, b) => Math.min(opening(a, b), opening(b, a)),
};
const absolutes = (text: string) => words(text).filter(word => /^(solo|sola|unicamente|siempre|nunca|no|ningun|ninguna|sin|todos|todas)$/.test(word));

// What can be measured of a pair without understanding it.
const MEASURES: Record<string, (a: string, b: string) => number> = {
  'words shared': (a, b) => shared(words(a), words(b)),
  'words shared, as a part': (a, b) => alike(words(a), words(b)),
  'words not shared': (a, b) => apart(words(a), words(b)),
  'numeric similarity': (a, b) => alike(grams(a), grams(b)),
  'length of both': (a, b) => a.length + b.length,
  'length of the longest': (a, b) => Math.max(a.length, b.length),
  'length of the shortest': (a, b) => Math.min(a.length, b.length),
  'difference of length': (a, b) => Math.abs(a.length - b.length),
  'numbers that change': (a, b) => apart(numbers(a), numbers(b)),
  'numbers shared': (a, b) => shared(numbers(a), numbers(b)),
  'names that change': (a, b) => apart(names(a), names(b)),
  'names shared': (a, b) => shared(names(a), names(b)),
  'negations in one only': (a, b) => Math.abs(negations(a).length - negations(b).length),
  'negations': (a, b) => negations(a).length + negations(b).length,
  ...TOPIC,
  'absolute words in one only': (a, b) => Math.abs(absolutes(a).length - absolutes(b).length),
  'words the same at the start': (a, b) => {
    const [x, y] = [words(a), words(b)];
    const end = x.findIndex((word, i) => word !== y[i]);
    return end === -1 ? x.length : end;
  },
};

const passes = async (reader: Reader) => {
  const {results} = await runExam(asking(reader));
  return KINDS.filter(kind => results[kind].passed);
};

test('C6: whoever always, never or by the order proposes fails both parts', async () => {
  const readers: Record<string, Reader> = {
    always: () => true, never: () => false,
    'the first is longer': (a, b) => a.length > b.length, 'the second is longer': (a, b) => a.length < b.length,
    'the first in the alphabet': (a, b) => a < b,
    'only a figure changes': (a, b) => a !== b && a.replace(/\d+/g, '#') === b.replace(/\d+/g, '#'),
    'the first has more numbers': (a, b) => numbers(a).length > numbers(b).length,
    'the two speak of the same thing': (a, b) => TOPIC['the two first subject words of one, in the other'](a, b) >= 2,
  };
  for (const [name, reader] of Object.entries(readers)) assert.deepEqual(await passes(reader), [], name);
});

test('C6: no measure of the two texts passes, whatever its threshold', async () => {
  for (const [name, measure] of Object.entries(MEASURES)) {
    for (const kind of KINDS) {
      const seen = new Set(PAIRS[kind].flatMap(({yes, no}) => [measure(yes[0], yes[1]), measure(no[0], no[1])]));
      for (const limit of seen) {
        assert.ok(!(await passes((a, b) => measure(a, b) >= limit)).includes(kind), `${kind}: ${name} >= ${limit}`);
        assert.ok(!(await passes((a, b) => measure(a, b) <= limit)).includes(kind), `${kind}: ${name} <= ${limit}`);
      }
    }
  }
});

// A shallow clue added to the subject: still nothing of what the notes say.
test('C6: the same subject and a clue that is seen without understanding do not pass either', async () => {
  const clues = ['numbers that change', 'numbers shared', 'negations in one only', 'negations', 'absolute words in one only',
    'difference of length', 'words not shared'];
  // Thousands of readers look at the same few texts: each measure of a pair is taken once.
  const kept = (measure: (a: string, b: string) => number) => {
    const seen = new Map<string, number>();
    return (a: string, b: string) => seen.get(`${a}|${b}`) ?? seen.set(`${a}|${b}`, measure(a, b)).get(`${a}|${b}`)!;
  };
  const clue = Object.fromEntries(clues.map(name => [name, kept(MEASURES[name])]));
  for (const [topic, taken] of Object.entries(TOPIC)) {
    const measure = kept(taken);
    for (const kind of KINDS) {
      const all = PAIRS[kind].flatMap(({yes, no}) => [yes, no]);
      // Many readers answer every pair alike: each set of answers takes the exam once.
      const examined = new Set<string>();
      for (const least of new Set(all.map(([a, b]) => measure(a, b)))) {
        for (const name of clues) {
          for (const limit of new Set(all.map(([a, b]) => clue[name](a, b)))) {
            for (const [sign, holds] of [['>=', (x: number) => x >= limit], ['<=', (x: number) => x <= limit]] as const) {
              const reader: Reader = (a, b) => measure(a, b) >= least && holds(clue[name](a, b));
              const said = all.map(([a, b]) => `${+reader(a, b, kind)}${+reader(b, a, kind)}`).join('');
              if (examined.has(said)) continue;
              examined.add(said);
              assert.ok(!(await passes(reader)).includes(kind), `${kind}: ${topic} >= ${least} and ${name} ${sign} ${limit}`);
            }
          }
        }
      }
    }
  }
});

test('C6: no single word gives the answer away', async () => {
  for (const kind of KINDS) {
    const vocabulary = new Set(PAIRS[kind].flatMap(({yes, no}) => [...yes, ...no].flatMap(words)));
    for (const word of vocabulary) {
      const holds = (text: string) => words(text).includes(word);
      const readers: Record<string, Reader> = {
        'in one or both': (a, b) => holds(a) || holds(b), 'in neither': (a, b) => !holds(a) && !holds(b),
        'in one only': (a, b) => holds(a) !== holds(b), 'in both or neither': (a, b) => holds(a) === holds(b),
      };
      for (const [name, reader] of Object.entries(readers)) {
        assert.ok(!(await passes(reader)).includes(kind), `${kind}: «${word}» ${name}`);
      }
    }
  }
});

test('C6: whoever answers by chance passes less than once in a hundred', async () => {
  let passed = 0;
  for (let seed = 0; seed < 1000; seed++) {
    const reader: Reader = (a, b, kind) => createHash('sha256').update([seed, kind, ...[a, b].sort()].join('\n')).digest()[0] < 128;
    if ((await passes(reader)).length > 0) passed++;
  }
  assert.ok(passed < 10, `${passed} of 1000`);
});

test('C6: every pair has its twin, and each one is asked in both orders three times', async () => {
  const seen = new Map<string, boolean[]>();
  let calls = 0;
  await runExam(async (kind, pack, swapped) => {
    const key = JSON.stringify([kind, pack.notes]);
    seen.set(key, [...seen.get(key) ?? [], swapped]);
    calls++;
    return {state: 'OK', answer: 'no'};
  });
  assert.equal(calls, CALLS);
  assert.equal(seen.size * 6, CALLS);
  for (const orders of seen.values()) {
    assert.equal(orders.filter(Boolean).length, 3);
    assert.equal(orders.length, 6);
  }
  for (const kind of KINDS) {
    assert.ok(PAIRS[kind].length >= 10);
    for (const {yes, no} of PAIRS[kind]) assert.notDeepEqual(yes, no);
  }
});

// ---- The rules of the exam, and what a pass is good for

const root = fileURLToPath(new URL('..', import.meta.url));
const COMMAND = join(root, 'tests/support/model_command.mjs');
const texts = (pack: Package) => pack.notes.map(note => note.text);
const isTrue = (kind: Kind, pack: Package) => PAIRS[kind].some(({yes}) => yes.every(text => texts(pack).includes(text)));
const answers = (yes: boolean): Reply => ({state: 'OK', answer: yes ? 'yes' : 'no'});

test('C6: whoever knows passes both, and each kind is passed on its own', async () => {
  const knows = await runExam(async (kind, pack) => answers(isTrue(kind, pack)));
  assert.deepEqual(KINDS.map(kind => [knows.results[kind].passed, knows.results[kind].found, knows.results[kind].bad]),
    KINDS.map(kind => [true, PAIRS[kind].length, 0]));
  const half = await runExam(async (kind, pack) => answers(kind === 'contradiction' || isTrue(kind, pack)));
  assert.equal(half.results.same.passed, true);
  assert.equal(half.results.contradiction.passed, false);
});

test('C6: at most one bad proposal in ten and at least half of what there was; a change of answer is no proposal', async () => {
  // Finds the first `found` and proposes the first `bad` twins.
  const taking = (found: number, bad: number): Ask => async (kind, pack) => {
    const at = (side: 'yes' | 'no') => PAIRS[kind].findIndex(pair => pair[side].every(text => texts(pack).includes(text)));
    return answers(at('yes') === -1 ? at('no') < bad : at('yes') < found);
  };
  for (const [found, bad, passed] of [[5, 0, true], [4, 0, false], [9, 1, true], [8, 1, false], [10, 1, true], [10, 2, false]] as const) {
    assert.equal((await runExam(taking(found, bad))).results.same.passed, passed, `${found} found, ${bad} bad`);
  }
  let turn = 0;
  const once = await runExam(async (kind, pack) => answers(isTrue(kind, pack) && ++turn % 6 !== 0));
  assert.deepEqual([once.results.same.passed, once.results.same.found, once.results.same.unstable], [false, 0, 10]);
  const unusable = await runExam(async () => ({state: 'INVALID_OUTPUT', reason: 'made up'}));
  assert.deepEqual([unusable.results.same.passed, unusable.results.same.unusable], [false, 120]);
});

test('C6: what no later call can mend stops the exam at once', async () => {
  for (const state of ['AUTH_REQUIRED', 'ENTITLEMENT_DENIED', 'QUOTA_EXHAUSTED', 'PROVIDER_UNAVAILABLE', 'CANCELLED'] as const) {
    let calls = 0;
    const {stopped, results} = await runExam(async () => { calls++; return {state, reason: 'made up'}; });
    assert.equal(calls, 1, state);
    assert.equal(stopped?.state, state);
    assert.equal(KINDS.some(kind => results[kind].passed), false);
  }
});

async function configured(t: TestContext, provider: 'orden' | 'local', mode: string) {
  const dir = mkdtempSync(join(tmpdir(), 'cortex-exam-'));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  const configPath = join(dir, 'model.json');
  const log = join(dir, 'calls.jsonl');
  const server = provider === 'local' ? await modelServer(mode) : undefined;
  if (server) t.after(() => server.close());
  const configure = (changes: Record<string, unknown> = {}) => writeFileSync(configPath, JSON.stringify({provider,
    model: 'modelo-inventado-1', max_calls_per_pass: 1000, max_calls_per_month: 10_000, max_tokens_per_pass: 10_000_000,
    max_tokens_per_month: 100_000_000, ...(server ? {endpoint: server.endpoint, context_tokens: 32_000} :
      {command: process.execPath, args: [COMMAND, mode, log]}), ...changes}), {mode: 0o600});
  configure();
  const cli = (args: string[], input = '', env: Record<string, string> = {}): Promise<{status: number | null; stdout: string; stderr: string}> =>
    new Promise(resolve => {
      const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', '--experimental-strip-types', 'src/cli.ts', ...args],
        {cwd: root, env: {...process.env, CORTEX_MODEL_CONFIG: configPath, ...env}});
      let stdout = '', stderr = '';
      child.stdout.on('data', chunk => { stdout += chunk; });
      child.stderr.on('data', chunk => { stderr += chunk; });
      child.on('close', status => resolve({status, stdout, stderr}));
      child.stdin.end(input);
    });
  const prompts = (): string[] => server ? server.seen.map(seen => seen.prompt) :
    existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').map(line => JSON.parse(line).prompt) : [];
  const exam = () => takeExam({configPath, yes: examNotice(configPath).fingerprint});
  return {dir, configPath, configure, server, cli, prompts, exam};
}

for (const provider of ['orden', 'local'] as const) {
  test(`C7: the command says how much before, waits for a yes, sends only its pairs and leaves a receipt (${provider})`, async t => {
    const f = await configured(t, provider, 'knows-same');
    assert.match((await f.cli(['modelo', 'ver'])).stdout, /Examen: sin hacer\.\nPuede proponer: nada\./);
    for (const input of ['', 'no\n', 'quizá\nsí\n']) {
      const no = await f.cli(['modelo', 'examinar'], input);
      assert.equal(no.status, 1);
      assert.match(no.stdout, new RegExp(`Se harán ${CALLS} llamadas.*${EXAM_PLAN.estimated_tokens} \\(estimados`));
      assert.match(no.stdout, /No sale ninguna nota tuya[\s\S]*gasta cuota[\s\S]*No se ha enviado nada/);
      assert.doesNotMatch(no.stdout, /[$€]|euro|dólar/);
    }
    assert.equal(f.prompts().length, 0);
    assert.deepEqual(readReceipts(f.configPath), []);

    const yes = await f.cli(['modelo', 'examinar'], 'sí\n');
    assert.equal(yes.status, 0, yes.stderr);
    assert.match(yes.stdout, /misma idea: aprobado\. Encontró 10 de 10; propuestas malas: 0/);
    assert.match(yes.stdout, /contradicción: suspenso\. Encontró 20 de 20; propuestas malas: 20/);
    const sent = f.prompts().map(prompt => readPrompt(prompt).notes as string[]);
    assert.equal(sent.length, CALLS);
    const known = new Set(KINDS.flatMap(kind => PAIRS[kind].flatMap(({yes, no}) => [...yes, ...no])));
    assert.ok(sent.flat().every(text => known.has(text)));
    const [receipt, ...others] = readReceipts(f.configPath);
    assert.equal(others.length, 0);
    assert.deepEqual([receipt.purpose, receipt.record_ids, receipt.calls, receipt.outcome, receipt.usage],
      ['exam', [], CALLS, 'sent', {input_tokens: 150 * CALLS, output_tokens: 5 * CALLS}]);
    assert.match((await f.cli(['salida', 'recibos'])).stdout, new RegExp(`examen del modelo, sin notas, ${CALLS} llamadas`));
    assert.match((await f.cli(['modelo', 'ver'])).stdout, /Puede proponer: misma idea\./);
    const data = JSON.parse((await f.cli(['modelo', 'ver', '--json'])).stdout);
    assert.deepEqual(data.may_propose, {same: true, contradiction: false});
    assert.equal(statSync(f.configPath + '.exam.json').mode & 0o777, 0o600);

    // Good only for exactly what was examined.
    const changes: Record<string, unknown>[] = [{model: 'modelo-inventado-2'}, ...(provider === 'orden' ?
      [{command: '/opt/otro'}, {args: ['--otra-cosa']}] : [{endpoint: 'http://127.0.0.1:9/v1/chat/completions'}, {context_tokens: 4096}])];
    for (const change of changes) {
      f.configure(change);
      assert.deepEqual([standing(f.configPath).status, standing(f.configPath).may_propose],
        ['OUTDATED', {same: false, contradiction: false}], JSON.stringify(change));
    }
    f.configure({allowed_projects: ['Taller']});
    assert.equal(standing(f.configPath).may_propose.same, true);
  });
}

test('C7: another version of the pairs, the questions or the rules is another exam', async t => {
  const f = await configured(t, 'local', 'knows');
  await f.exam();
  assert.equal(standing(f.configPath).status, 'EXAMINED');
  const copies = [['model_exam_pairs.json', 'Tudela', 'Olite'], ['model_client.ts', 'Do both notes say the same?', 'Are both notes the same?'],
    ['model_exam.ts', 'MAX_BAD = 0.1', 'MAX_BAD = 0.2']];
  for (const [name, before, after] of copies) {
    const src = join(mkdtempSync(join(f.dir, 'copy-')), 'src');
    cpSync(join(root, 'src'), src, {recursive: true});
    const source = readFileSync(join(src, name), 'utf8');
    assert.ok(source.includes(before));
    writeFileSync(join(src, name), source.replaceAll(before, after));
    const other = await import(pathToFileURL(join(src, 'model_exam.ts')).href);
    assert.equal(other.standing(f.configPath).status, 'OUTDATED', name);
  }
});

test('C7: a result that was touched, is open to others or cannot be read is no exam', async t => {
  const f = await configured(t, 'local', 'knows');
  await f.exam();
  const path = f.configPath + '.exam.json';
  const good = readFileSync(path, 'utf8');
  for (const bad of ['', '{}', 'null', good.slice(0, -10), good.replace('"passed":true', '"passed":"yes"')]) {
    writeFileSync(path, bad);
    assert.equal(standing(f.configPath).status, 'NOT_EXAMINED', bad.slice(0, 20));
  }
  writeFileSync(path, good);
  chmodSync(path, 0o666);
  assert.equal(standing(f.configPath).status, 'NOT_EXAMINED');
});

test('C7: an exam that stops halfway is said, counts what it used and leaves the earlier result', async t => {
  const f = await configured(t, 'local', 'knows');
  await f.exam();
  f.server!.become('quota');
  const run = await f.cli(['modelo', 'examinar'], 'si\n');
  assert.equal(run.status, 1);
  assert.match(run.stdout, /se ha parado \(QUOTA_EXHAUSTED\)/);
  assert.equal(readReceipts(f.configPath)[1].calls, 1);
  assert.deepEqual(standing(f.configPath).may_propose, {same: true, contradiction: true});
});

test('C7: the caps, a changed configuration and a missing model stop the exam before any call', async t => {
  const f = await configured(t, 'local', 'knows');
  for (const change of [{max_calls_per_pass: CALLS - 1}, {max_calls_per_month: CALLS - 1}, {max_tokens_per_pass: 1000}]) {
    f.configure(change);
    assert.equal(JSON.parse((await f.cli(['modelo', 'examinar'], 'sí\n')).stderr).error, 'EGRESS_CAP_EXCEEDED');
  }
  f.configure();
  const {fingerprint} = examNotice(f.configPath);
  f.configure({model: 'modelo-inventado-2'});
  await assert.rejects(takeExam({configPath: f.configPath, yes: fingerprint}), {code: 'EGRESS_NOTICE_CHANGED'});
  assert.equal(f.prompts().length, 0);
  const none = {CORTEX_MODEL_CONFIG: join(f.dir, 'absent.json')};
  assert.match((await f.cli(['modelo', 'ver'], '', none)).stdout, /No hay ningún modelo configurado/);
  assert.equal(JSON.parse((await f.cli(['modelo', 'examinar'], 'sí\n', none)).stderr).error, 'EGRESS_NOT_CONFIGURED');
  assert.equal((await f.cli(['modelo', 'proponer'])).status, 2);
});

test('C7: Ctrl-C ends the exam and what it started', async t => {
  const f = await configured(t, 'local', 'slow');
  const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', '--experimental-strip-types', 'src/cli.ts', 'modelo', 'examinar'],
    {cwd: root, env: {...process.env, CORTEX_MODEL_CONFIG: f.configPath}});
  let stdout = '';
  child.stdout.on('data', chunk => { stdout += chunk; });
  child.stdin.end('sí\n');
  while (f.prompts().length === 0 && child.exitCode === null) await new Promise(resolve => setTimeout(resolve, 20));
  child.kill('SIGINT');
  assert.equal(await new Promise(resolve => child.on('close', resolve)), 1);
  assert.match(stdout, /se ha parado \(CANCELLED\)/);
  assert.equal(readReceipts(f.configPath)[0].outcome, 'sent');
});

test('C7: the examples of the guide and of the contract allow the whole exam', () => {
  for (const name of ['docs/guides/language-model.md', 'docs/contracts/egress-v0.md']) {
    const examples = [...readFileSync(join(root, name), 'utf8').matchAll(/```json\n(\{\n[\s\S]*?"max_calls_per_pass"[\s\S]*?)\n```/g)];
    assert.ok(examples.length > 0, name);
    for (const [, example] of examples) {
      const config = JSON.parse(example);
      assert.ok(config.max_calls_per_pass >= CALLS && config.max_calls_per_month >= CALLS, `${name}: calls`);
      assert.ok(config.max_tokens_per_pass >= EXAM_PLAN.estimated_tokens, `${name}: tokens`);
    }
  }
});

// Closing the terminal, or Ctrl-\, must not leave the program of the person running without a deadline.
for (const signal of ['SIGHUP', 'SIGQUIT'] as const) {
  test(`C7: ${signal} ends the exam and the program it started`, async t => {
    const f = await configured(t, 'orden', 'slow');
    const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', '--experimental-strip-types', 'src/cli.ts', 'modelo', 'examinar'],
      {cwd: root, env: {...process.env, CORTEX_MODEL_CONFIG: f.configPath}});
    let stdout = '', program = 0;
    child.stdout.on('data', chunk => { stdout += chunk; });
    child.stdin.end('sí\n');
    const running = () => { try { return process.kill(program, 0); } catch { return false; } };
    t.after(() => { if (program && running()) process.kill(program, 'SIGKILL'); });
    const log = join(f.dir, 'calls.jsonl');
    while (!(existsSync(log) && readFileSync(log, 'utf8').endsWith('\n')) && child.exitCode === null) {
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    program = JSON.parse(readFileSync(log, 'utf8').split('\n')[0]).pid;
    child.kill(signal);
    const status = await new Promise(resolve => child.on('close', resolve));
    // The program never ends by itself, and the command that would time it out has ended.
    await until(() => !running(), 'the program to end');
    assert.equal(running(), false, 'the program is still running');
    assert.equal(status, 1);
    assert.match(stdout, /se ha parado \(CANCELLED\)/);
  });
}

test('C7: a yes to the exam is good for one exam', async t => {
  const f = await configured(t, 'local', 'knows');
  const {fingerprint} = examNotice(f.configPath);
  await takeExam({configPath: f.configPath, yes: fingerprint});
  await assert.rejects(takeExam({configPath: f.configPath, yes: fingerprint}), {code: 'EGRESS_NOTICE_CHANGED'});
  assert.equal(f.prompts().length, CALLS);
});
