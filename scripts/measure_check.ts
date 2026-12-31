// Times `cortex check` and `cortex check --repair-index` on 4000 invented notes, five times each, with the
// load of the machine before every run. Usage:
//   node --disable-warning=ExperimentalWarning --experimental-strip-types scripts/measure_check.ts <workdir>
//     [--notes 4000] [--repeat 5]
// It works in a new directory inside <workdir> and removes it at the end, also when it fails, is interrupted (SIGINT,
// SIGTERM, SIGHUP, SIGQUIT) or whoever reads its output goes away. An end that it cannot attend to, as a SIGKILL or a
// power cut, leaves it there. It writes and removes nothing else in <workdir>.
import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, rmdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { constants, cpus, loadavg } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const {values, positionals: [workdir]} = parseArgs({allowPositionals: true,
  options: {notes: {type: 'string', default: '4000'}, repeat: {type: 'string', default: '5'}}});
const NOTES = Number(values.notes);
const RUNS = Number(values.repeat);
if (!workdir || [NOTES, RUNS].some(n => !Number.isSafeInteger(n) || n < 1)) {
  process.stderr.write('Usage: measure_check.ts <workdir> [--notes 4000] [--repeat 5]\n');
  process.exit(2);
}
const cli = fileURLToPath(new URL('../src/cli.ts', import.meta.url));

// The commands are not waited for with spawnSync: it would not let a signal be attended to.
let running: ChildProcess | undefined;
let interrupted: 'SIGINT' | 'SIGTERM' | 'SIGHUP' | 'SIGQUIT' | 'SIGPIPE' | undefined;
const interrupt = (signal: NonNullable<typeof interrupted>) => {
  interrupted ??= signal;
  running?.kill('SIGKILL');
};
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGQUIT'] as const) process.on(signal, () => interrupt(signal));
// Node ignores SIGPIPE and gives an error of the output instead, which nobody attended to would end the process here.
let unwritable: Error | undefined;
process.stdout.on('error', (error: NodeJS.ErrnoException) => {
  if (error.code !== 'EPIPE') unwritable ??= error;
  interrupt('SIGPIPE');
});

async function cortex(args: string[], input = '') {
  const start = process.hrtime.bigint();
  const child = running = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', '--experimental-strip-types', cli,
    ...args], {timeout: 600_000, killSignal: 'SIGKILL'});
  let stdout = '', stderr = '';
  child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk; });
  child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
  // A command that ends without reading its input says why in its status.
  child.stdin.on('error', () => {});
  child.stdin.end(input);
  const [status] = await once(child, 'close');
  const seconds = Number(process.hrtime.bigint() - start) / 1e9;
  if (interrupted || status !== 0) throw new Error(`cortex ${args[0]} failed (${status}): ${stderr}`);
  return {seconds, stdout};
}

async function measure(work: string) {
  process.env.CORTEX_STATE_DIR = join(work, 'state');
  const scope = join(work, 'scope.json');
  writeFileSync(scope, JSON.stringify({principal: 'fixture', namespace: 'measure'}));
  const database = join(work, 'store.sqlite');

  for (let from = 0; from < NOTES; from += 500) {
    await cortex(['batch', scope, database], JSON.stringify({schema_version: 1, observe: Array.from({length: Math.min(500, NOTES - from)}, (_, k) => {
      const i = from + k;
      return {source_ref: `fixture:${i}`, observed_at: '2026-12-28T00:00:00Z', idempotency_key: `n${i}`,
        text: `Nota inventada ${i}. ` + 'El recibo quedó guardado en la carpeta del pasillo. '.repeat(1 + (i % 8))};
    })}));
  }
  console.log(`${NOTES} notes, database ${statSync(database).size} bytes, ${cpus().length} cores, Node ${process.version}`);

  for (const [name, flags] of [['check', []], ['check --repair-index', ['--repair-index']]] as const) {
    const times: number[] = [];
    for (let run = 1; run <= RUNS; run++) {
      const load = loadavg().map(value => value.toFixed(1)).join(' ');
      const {seconds, stdout} = await cortex(['check', scope, database, ...flags]);
      const {healthy, notes} = JSON.parse(stdout) as {healthy: boolean; notes: number};
      times.push(seconds);
      console.log(`${name} run ${run}: ${seconds.toFixed(2)} s, load ${load}, healthy ${healthy}, notes ${notes}`);
    }
    const sorted = [...times].sort((a, b) => a - b);
    console.log(`${name}: median ${sorted[Math.floor(RUNS / 2)]!.toFixed(2)} s, min ${sorted[0]!.toFixed(2)} s, max ${sorted[RUNS - 1]!.toFixed(2)} s`);
  }
}

const base = resolve(workdir);
// The first directory that had to be created to get to <workdir>, if any.
const first = mkdirSync(base, {recursive: true});
let work: string | undefined;
try {
  work = mkdtempSync(join(base, 'measure-check-'));
  await measure(work);
} catch (error) {
  if (!interrupted) throw error;
  if (unwritable) process.stderr.write(`The output cannot be written: ${unwritable.message}\n`);
} finally {
  if (work) rmSync(work, {recursive: true, force: true});
  // What it created on the way goes only if it is empty: nobody else has put anything there.
  for (let dir = base; first !== undefined; dir = dirname(dir)) {
    try { rmdirSync(dir); } catch { break; }
    if (dir === resolve(first)) break;
  }
}
if (interrupted) process.exitCode = 128 + constants.signals[interrupted];
