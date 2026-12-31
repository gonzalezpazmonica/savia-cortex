import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';

// The rule of docs/specs/test-deadlines.md: tests wait for facts, and the only deadline that ends
// a hang is the one of tests/support/hang.ts.
const root = new URL('.', import.meta.url);

// The watch is an allow list: a deadline has to be read as the shared cap, or a whole multiple of it.
// Anything else is an offence, whatever the way it is written. Being textual, it does not follow a
// timer that was renamed on import or a key built at run time.
const DECLARATION = /\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=(?![=>])\s*([^;\n]+)/g;
const INTEGER = /^[1-9][\d_]*$/;

// The constants of a source that stand for the cap, and those that are a whole number.
function constants(source: string, caps: Set<string>) {
  const values = new Map<string, string[]>();
  for (const [, name, value] of source.matchAll(DECLARATION)) values.set(name, [...values.get(name) ?? [], value.trim()]);
  const named = new Set(caps);
  const whole = new Set<string>();
  for (const [name, all] of values) {
    named.delete(name);
    if (all.every(value => isCap(value, named, whole))) named.add(name);
    else if (all.every(value => INTEGER.test(value))) whole.add(name);
  }
  return {named, whole};
}

function isCap(value: string, named: Set<string>, whole: Set<string>): boolean {
  const factors = value.split('*').map(factor => factor.trim());
  return factors.some(factor => named.has(factor)) &&
    factors.every(factor => named.has(factor) || whole.has(factor) || INTEGER.test(factor));
}

// The expressions that start at `from`, split at the commas of this level.
function expressions(source: string, from: number, lineEnds: boolean): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = from;
  let at = from;
  for (; at < source.length; at++) {
    const c = source[at];
    if ('([{'.includes(c)) depth++;
    else if (')]}'.includes(c)) { if (depth-- === 0) break; }
    else if (depth === 0 && (c === ';' || (lineEnds && (c === '\n' || c === ',')))) break;
    else if (depth === 0 && c === ',') { parts.push(source.slice(start, at)); start = at + 1; }
  }
  parts.push(source.slice(start, at));
  return parts.map(part => part.trim()).filter(part => part !== '');
}

const SHARED = ['race_budget.ts', '../scripts/sc006_limits.ts'].reduce(
  (caps, file) => constants(readFileSync(new URL(file, root), 'utf8'), caps).named, new Set(['HANG_MS']));

// The lines of one source that declare a deadline of their own.
function offences(source: string): number[] {
  const {named, whole} = constants(source, SHARED);
  const found: number[] = [];
  const at = (index: number) => found.push(source.slice(0, index).split('\n').length);
  // A literal 0 is "do not wait" (SQLite busy timeout), not a deadline.
  for (const match of source.matchAll(/(?<![\w$])timeout['"]?\]?\s*(?::|=(?![=>]))\s*/g)) {
    const [value = ''] = expressions(source, match.index + match[0].length, true);
    if (value !== '0' && !isCap(value, named, whole)) at(match.index);
  }
  // A shorthand {timeout} is judged where `timeout` was given its value.
  for (const match of source.matchAll(/(\.)?(?<![\w$])(setTimeout|AbortSignal\.timeout)\s*\(/g)) {
    const args = expressions(source, match.index + match[0].length, false);
    const [first = '', second] = args;
    // A method (socket.setTimeout) and AbortSignal.timeout take the delay first; a timer takes it
    // second, and with one argument (node:timers/promises) it only waits.
    const delayFirst = match[1] !== undefined || match[2] !== 'setTimeout';
    const delay = delayFirst ? first : second;
    // A timer that only resolves the promise waiting for it is a pause, not a deadline.
    if (delay === undefined || (!delayFirst && /^(resolve|done)$/.test(first))) continue;
    if (!isCap(delay, named, whole)) at(match.index);
  }
  return found;
}

// Timers that stand for work of another process: they end nothing and fail nothing.
const FAKE_WORK: Record<string, number> = {'restore_empty_window.test.ts': 1, 'open_faults.test.ts': 1,
  'backup_set_export.test.ts': 1};

test('no test declares a timeout of its own: the one cap against hangs is tests/support/hang.ts', () => {
  const offenders: string[] = [];
  const known: Record<string, number> = {};
  for (const name of readdirSync(root, {recursive: true, encoding: 'utf8'})) {
    if (!/\.(ts|mjs|js)$/.test(name) || name === 'support/hang.ts' || name === 'hang_cap.test.ts' ||
      name.startsWith('fixtures/')) continue;
    const lines = offences(readFileSync(new URL(name, root), 'utf8'));
    if (lines.length === FAKE_WORK[name]) known[name] = lines.length;
    else offenders.push(...lines.map(line => `${name}:${line}`));
  }
  assert.deepEqual(offenders, []);
  assert.deepEqual(known, FAKE_WORK, 'an entry of FAKE_WORK has no timer left');
});

// B12 seeds 1500 records and loads six batches: its length is the work of the machine, and load
// reaches any total. Each wait it makes (a CLI process, a call) already ends at the cap by itself.
test('B12 caps each wait and not the whole of its work', () => {
  const b12 = readFileSync(new URL('sc010_batch_readers.test.ts', root), 'utf8');
  assert.match(b12, /^test\('B12: [^']*', async t => \{$/m);
  const batch = readFileSync(new URL('support/batch.ts', root), 'utf8');
  assert.equal(batch.match(/timeout: HANG_MS, killSignal: 'SIGKILL'/g)?.length, 2, 'both ways of running the CLI');
});

test('the watch sees a deadline however it is written', () => {
  const own = [
    "test('a', {timeout: 5000}, run);",
    "test('a', {timeout: 20_000}, run);",
    "test('a', {timeout: 10 * 1000}, run);",
    "test('a', {'timeout': 5000}, run);",
    "const LIMIT = 5000;\ntest('a', {timeout: LIMIT}, run);",
    "test('a', {timeout: (5000)}, run);",
    "test('a', {timeout: HANG_MS / 90}, run);",
    'const late = new Promise((_, reject) => setTimeout(() => reject(new Error()), 3000));',
    'const late = new Promise((_, reject) => setTimeout(reject, 3000));',
    'const timer = setTimeout(() => {\n  child.kill();\n}, CHILD_DEADLINE_MS);',
    "const timer = setTimeout(() => resolve('late'), 3000);",
    'const signal = AbortSignal.timeout(3000);',
    'const HANG_MS = 5000;\nspawnSync(node, args, {timeout: HANG_MS});',
    'const timeout = 5000;\nspawnSync(node, args, {timeout});',
  ];
  assert.deepEqual(own.filter(source => offences(source).length === 0), []);
});

test('the watch leaves alone the shared cap, its multiples and the pauses that only wait', () => {
  const fine = [
    "test('a', {timeout: HANG_MS}, run);",
    'const COMMANDS = 32;\nspawnSync(node, args, {timeout: CLI_TIMEOUT_MS * COMMANDS});',
    'const LIMIT = HANG_MS;\nspawnSync(node, args, {timeout: LIMIT});',
    'new DatabaseSync(path, {timeout: 0});',
    'socket.setTimeout(HANG_MS, () => socket.destroy());',
    'const timer = setTimeout(() => child.kill(), 2 * HANG_MS);',
    'await new Promise(resolve => setTimeout(resolve, 500));',
    'await new Promise<void>(resolve => { this.waiters.push(resolve); setTimeout(resolve, 100); });',
    'await setTimeout(150);',
    "db.exec('PRAGMA busy_timeout = 10000');",
  ];
  assert.deepEqual(fine.filter(source => offences(source).length > 0), []);
});

// A bound on how long something takes goes through `measured()` (docs/specs/test-deadlines.md): asserted directly, it
// fails on a slow machine with the code right. Textual too: it knows a measured time by its name or by the clock it is
// read from.
const TIME = /(?:performance|Date)\.now\(\)\s*-|\b(?:took|ms|elapsed|seconds|cpu|wall|waited|\w+_ms|\w+Ms)\b/;

function bounds(source: string): number[] {
  const found: number[] = [];
  for (const match of source.matchAll(/\bassert(?:\.ok)?\(/g)) {
    const [condition = ''] = expressions(source, match.index + match[0].length, false);
    const code = condition.replace(/'[^']*'|"[^"]*"|`[^`]*`/g, "''");
    if (/(?<![<])<(?![<])/.test(code) && TIME.test(code)) found.push(source.slice(0, match.index).split('\n').length);
  }
  return found;
}

// A limit that tells apart two behaviours 8 s of injected delay from each other, not how fast the machine is.
const APART: Record<string, number> = {'docs_sc010_batch_load.test.ts': 1};
const sources = () => readdirSync(root, {recursive: true, encoding: 'utf8'})
  .filter(name => /\.(ts|mjs|js)$/.test(name) && name !== 'hang_cap.test.ts' && name !== 'support/hang.ts' && !name.startsWith('fixtures/'))
  .map(name => [name, readFileSync(new URL(name, root), 'utf8')] as const);

test('no test asserts by itself how long something takes', () => {
  const offenders: string[] = [];
  const known: Record<string, number> = {};
  for (const [name, source] of sources()) {
    const lines = bounds(source);
    if (lines.length === APART[name]) known[name] = lines.length;
    else offenders.push(...lines.map(line => `${name}:${line}`));
  }
  assert.deepEqual(offenders.sort(), []);
  assert.deepEqual(known, APART, 'an entry of APART has no bound left');
});

test('every file with a bound that the battery only reports is in the run that asserts it', () => {
  const script = readFileSync(new URL('../scripts/measure_timings.sh', root), 'utf8');
  const absent = sources().filter(([name, source]) => name.endsWith('.test.ts') && /^\s*measured\(/m.test(source) &&
    !script.split(/\s+/).includes(`tests/${name}`)).map(([name]) => name);
  assert.deepEqual(absent.sort(), []);
});

test('the watch of the bounds sees a time however it is compared, and leaves the rest', () => {
  const own = ['assert.ok(took < 1000, `${took} ms`);', 'assert.ok(performance.now() - from < 5000);',
    'assert.ok(Date.now() - started <= 500);', "assert.ok(cpu.sort((a, b) => a - b)[5] < 1000, 'x');", 'assert(seconds < 10);'];
  assert.deepEqual(own.filter(source => bounds(source).length === 0), []);
  const fine = ['assert.ok(waited >= 250, `took < ${waited}`);', 'assert.ok(items.length < 30);',
    'assert.ok(rows.every(row => row.ms >= 0));', 'measured(t, took, 1000, "x");'];
  assert.deepEqual(fine.filter(source => bounds(source).length > 0), []);
});

// A wait of so many turns of so many milliseconds is a deadline of its own, written as a loop.
const TURNS = /\bfor\s*\([^\n]*<\s*\d+[^\n]*\)\s*\{?\s*await new Promise(?:<\w+>)?\(\w+\s*=>\s*setTimeout\(/;

test('no test waits for a fact a number of turns of its own', () => {
  assert.match('for (let i = 0; i < 500 && alive(pid); i++) await new Promise(resolve => setTimeout(resolve, 20));', TURNS);
  assert.doesNotMatch('while (alive(pid)) await new Promise(resolve => setTimeout(resolve, 20));', TURNS);
  assert.deepEqual(sources().filter(([, source]) => TURNS.test(source)).map(([name]) => name).sort(), []);
});

// H1 of the review: its length is the work of six runs of the bank, so the cap is of each checker.
test('the comparators of the withdrawal bank cap each checker and not the whole of their work', () => {
  const bank = readFileSync(new URL('withdrawal_bank.test.ts', root), 'utf8');
  assert.match(bank, /^test\('the dumb checkers[^']*', async t => \{$/m);
  assert.match(bank, /await t\.test\(checker, \{timeout: HANG_MS\}, /);
});
