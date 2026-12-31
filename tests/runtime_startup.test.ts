import { HANG_MS } from './support/hang.ts';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { fts5Problem } from '../src/runtime.ts';
import { CortexError, Store } from '../src/store.ts';

// Fail-closed startup check (ADR-003 amendment): a SQLite without FTS5 must stop the CLI,
// the MCP server and the store with a clear message, before any database file is created.
const ROOT = fileURLToPath(new URL('..', import.meta.url));

test('this runtime passes the FTS5 startup check', () => {
  assert.equal(fts5Problem(), undefined);
});

test('a SQLite without the fts5 module is reported with version, cause and remedy', () => {
  const missing = () => ({
    exec() { throw new Error('no such module: fts5'); },
    close() {},
  }) as unknown as DatabaseSync;
  const problem = fts5Problem(missing, 'v22.14.0');
  assert.ok(problem);
  assert.match(problem, /Node\.js v22\.14\.0/);
  assert.match(problem, /no such module: fts5/);
  assert.match(problem, />= 22\.16\.0/);
  assert.match(problem, /no database was opened/);
});

test('an FTS5 that answers wrongly is also a problem, and the probe database is closed', () => {
  let closed = false;
  const wrong = () => ({
    exec() {},
    prepare: () => ({run() {}, get: () => undefined}),
    close() { closed = true; },
  }) as unknown as DatabaseSync;
  assert.match(fts5Problem(wrong, 'v22.99.0') ?? '', /wrong result/);
  assert.ok(closed);
});

test('a failure to even open the probe database is a problem, not a crash', () => {
  assert.match(fts5Problem(() => { throw new Error('boom'); }) ?? '', /boom/);
});

test('Store refuses to start without FTS5 and does not create the database file', () => {
  const dir = mkdtempSync(join(tmpdir(), 'cortex-runtime-'));
  try {
    const path = join(dir, 'cortex.db');
    assert.throws(() => new Store(path, false, () => 'no FTS5 here'), (error: unknown) =>
      error instanceof CortexError && error.code === 'UNAVAILABLE' && error.detail === 'no FTS5 here');
    assert.deepEqual(readdirSync(dir), []);
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});

// A preload that wraps node:sqlite so that creating any FTS5 table fails the way a build
// without the module does. It lives outside the repository, in a fresh temp directory.
function withoutFts5<T>(body: (dir: string, preload: string) => T): T {
  const dir = mkdtempSync(join(tmpdir(), 'cortex-nofts5-'));
  try {
    const wrapper = join(dir, 'wrapper.mjs');
    writeFileSync(wrapper, `
      import { DatabaseSync as Real } from 'node:sqlite';
      export * from 'node:sqlite';
      export class DatabaseSync extends Real {
        exec(sql) {
          if (/USING\\s+fts5/i.test(sql)) throw new Error('no such module: fts5');
          return super.exec(sql);
        }
      }
    `);
    const hooks = join(dir, 'hooks.mjs');
    writeFileSync(hooks, `
      export async function resolve(specifier, context, next) {
        if (specifier === 'node:sqlite' && !String(context.parentURL).endsWith('/wrapper.mjs')) {
          return {url: ${JSON.stringify(pathToFileURL(wrapper).href)}, shortCircuit: true};
        }
        return next(specifier, context);
      }
    `);
    const preload = join(dir, 'preload.mjs');
    writeFileSync(preload, `import { register } from 'node:module'; register(${JSON.stringify(pathToFileURL(hooks).href)});`);
    return body(dir, preload);
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
}

function run(preload: string, entry: string, args: string[], input: string) {
  return spawnSync(process.execPath, [
    '--disable-warning=ExperimentalWarning', '--experimental-strip-types', '--import', pathToFileURL(preload).href,
    entry, ...args,
  ], {cwd: ROOT, encoding: 'utf8', input, timeout: HANG_MS});
}

for (const [name, entry, input] of [['CLI', 'src/cli.ts', '{}'], ['MCP server', 'src/mcp.ts', '']] as const) {
  test(`${name} fails closed with a clear message when SQLite lacks FTS5`, {timeout: HANG_MS}, () => {
    withoutFts5((dir, preload) => {
      const scope = join(dir, 'scope.json');
      writeFileSync(scope, JSON.stringify({principal: 'fixture', namespace: 'one'}));
      const database = join(dir, 'cortex.db');
      const args = entry.endsWith('cli.ts') ? ['search', scope, database] : [scope, database];
      const result = run(preload, entry, args, input);
      assert.equal(result.status, 1, result.stderr);
      assert.equal(result.stdout, '');
      const lines = result.stderr.trim().split('\n');
      assert.equal(lines.length, 1, result.stderr);
      const report = JSON.parse(lines[0]);
      assert.equal(report.error, 'UNAVAILABLE');
      assert.match(report.detail, /cannot run FTS5/);
      assert.match(report.detail, />= 22\.16\.0/);
      assert.ok(!result.stderr.includes(dir), 'the message must not leak the database path');
      assert.deepEqual(readdirSync(dir).sort(), ['hooks.mjs', 'preload.mjs', 'scope.json', 'wrapper.mjs']);
    });
  });
}
