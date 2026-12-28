// Times `cortex check` and `cortex check --repair-index` on 4000 invented notes, five times each, with the
// load of the machine before every run. Usage:
//   node --disable-warning=ExperimentalWarning --experimental-strip-types scripts/measure_check.ts <workdir>
import { spawnSync } from 'node:child_process';
import { mkdirSync, statSync, writeFileSync } from 'node:fs';
import { cpus, loadavg } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const NOTES = 4000;
const RUNS = 5;
const workdir = process.argv[2];
if (!workdir) {
  process.stderr.write('Usage: measure_check.ts <workdir>\n');
  process.exit(2);
}
const work = resolve(workdir);
mkdirSync(work, {recursive: true});
process.env.CORTEX_STATE_DIR = join(work, 'state');
const scope = join(work, 'scope.json');
writeFileSync(scope, JSON.stringify({principal: 'fixture', namespace: 'measure'}));
const database = join(work, 'store.sqlite');
const cli = fileURLToPath(new URL('../src/cli.ts', import.meta.url));

function cortex(args: string[], input = '') {
  const start = process.hrtime.bigint();
  const run = spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', '--experimental-strip-types', cli,
    ...args], {encoding: 'utf8', input, maxBuffer: 1 << 26, timeout: 600_000});
  const seconds = Number(process.hrtime.bigint() - start) / 1e9;
  if (run.status !== 0) throw new Error(`cortex ${args[0]} failed (${run.status}): ${run.stderr}`);
  return {seconds, stdout: run.stdout};
}

for (let from = 0; from < NOTES; from += 500) {
  cortex(['batch', scope, database], JSON.stringify({schema_version: 1, observe: Array.from({length: 500}, (_, k) => {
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
    const {seconds, stdout} = cortex(['check', scope, database, ...flags]);
    const {healthy, notes} = JSON.parse(stdout) as {healthy: boolean; notes: number};
    times.push(seconds);
    console.log(`${name} run ${run}: ${seconds.toFixed(2)} s, load ${load}, healthy ${healthy}, notes ${notes}`);
  }
  const sorted = [...times].sort((a, b) => a - b);
  console.log(`${name}: median ${sorted[2]!.toFixed(2)} s, min ${sorted[0]!.toFixed(2)} s, max ${sorted[4]!.toFixed(2)} s`);
}
