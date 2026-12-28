import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';

// The rule of docs/specs/test-deadlines.md: tests wait for facts, and the only deadline that ends
// a hang is the one of tests/support/hang.ts.
const root = new URL('.', import.meta.url);

// The lines of one source that declare a deadline of their own.
function offences(source: string): number[] {
  // A literal 0 is "do not wait" (SQLite busy timeout), not a deadline.
  return source.split('\n').flatMap((line, i) => /\btimeout\s*[:=]\s*[1-9]/.test(line) ? [i + 1] : []);
}

test('no test declares a timeout of its own: the one cap against hangs is tests/support/hang.ts', () => {
  const offenders: string[] = [];
  for (const name of readdirSync(root, {recursive: true, encoding: 'utf8'})) {
    if (!/\.(ts|mjs|js)$/.test(name) || name === 'support/hang.ts' || name === 'hang_cap.test.ts' ||
      name.startsWith('fixtures/')) continue;
    for (const line of offences(readFileSync(new URL(name, root), 'utf8'))) offenders.push(`${name}:${line}`);
  }
  assert.deepEqual(offenders, []);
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
    'spawnSync(node, args, {timeout: CLI_TIMEOUT_MS * MAX_CLI_COMMANDS});',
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
