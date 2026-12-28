// The two kinds of consumer of docs/contracts/consumers.md, on a temporary store with invented data:
// one that runs the command line, and one that imports modules of src/ in a process of its own.
// Both get the small environment such a program passes, never the one of the test run.
import { HANG_MS } from './hang.ts';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

const SRC = fileURLToPath(new URL('../../src', import.meta.url));
const SELF = fileURLToPath(import.meta.url);
export const FLAGS = ['--experimental-strip-types', '--disable-warning=ExperimentalWarning'];

export type Run = {status: number | null; stdout: string; stderr: string};
export type Env = Record<string, string>;
export type Step = [operation: string, input: unknown];

function run(args: string[], input: unknown, env: Env, flags = FLAGS): Run {
  const done = spawnSync(process.execPath, [...flags, ...args], {
    encoding: 'utf8', env, maxBuffer: 1 << 26, timeout: HANG_MS, killSignal: 'SIGKILL',
    input: typeof input === 'string' ? input : JSON.stringify(input)});
  if (done.error) throw done.error;
  return {status: done.status, stdout: done.stdout, stderr: done.stderr};
}

export function consumer(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'cortex-consumer-'));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  const scope = join(dir, 'scope.json');
  writeFileSync(scope, JSON.stringify({principal: 'fixture-consumer', namespace: 'fixture'}));
  const database = join(dir, 'cortex.sqlite');
  const environment: Env = {HOME: dir, PATH: '/usr/bin:/bin', LANG: 'C.UTF-8', CORTEX_STATE_DIR: join(dir, 'state'),
    CORTEX_MCP_DEADLINE_MS: '60000', CORTEX_MCP_WORK_CAP: '100000'};

  const cli = (command: string, input: unknown, env: Env = {}, db = database) =>
    run([join(SRC, 'cli.ts'), command, scope, db], input, {...environment, ...env});
  const modules = (action: 'identity' | 'budget' | 'run', input: unknown, env: Env = {}, db = database, who = scope) =>
    run([SELF, action, who, db], input, {...environment, ...env});

  // The command line with exactly these arguments, for the ones that are missing some.
  const bare = (args: string[]) => run([join(SRC, 'cli.ts'), ...args], {}, environment);

  // The same command line with only these options of Node, as somebody who copies them from the page.
  const asWritten = (flags: string[], command: string, input: unknown) =>
    run([join(SRC, 'cli.ts'), command, scope, database], input, environment, flags);

  return {dir, scope, database, cli, bare, asWritten, modules};
}

// The process of the consumer that imports modules: it loads them by path, as such a program does, and
// reports a failure as {error: <code>} on one line.
async function imports([action, scope, db]: string[]) {
  const load = (name: string) => import(pathToFileURL(join(SRC, `${name}.ts`)).href);
  try {
    const {loadIdentity, isExpired} = await load('identity');
    const {Store} = await load('store');
    const {readBudget} = await load('mcp_budget');
    const input = JSON.parse(readFileSync(0, 'utf8'));
    if (action === 'budget') {
      process.stdout.write(JSON.stringify(readBudget(process.env)) + '\n');
      return;
    }
    const who = loadIdentity(scope);
    if (action === 'identity') {
      process.stdout.write(JSON.stringify({scope: who.scope, expired: isExpired(who)}) + '\n');
      return;
    }
    const store = new Store(db, true);
    try {
      const replies = (input as Step[]).map(([operation, args]) =>
        store.execute(who.scope, operation, args, readBudget(process.env)));
      process.stdout.write(JSON.stringify(replies) + '\n');
      for (const warning of store.warnings) process.stderr.write(JSON.stringify(warning) + '\n');
    } finally {
      store.close();
    }
  } catch (error) {
    process.stderr.write(JSON.stringify({error: (error as {code?: unknown}).code ?? null}) + '\n');
    process.exitCode = 1;
  }
}

if (process.argv[1] === SELF) await imports(process.argv.slice(2));
