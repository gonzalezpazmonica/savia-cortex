// SC-006 annex A5: how long `cortex check` and its repair take. Invented notes only; every file stays under
// <workdir>, including the withdrawal mirror, and is removed at the end. Usage:
//   node --disable-warning=ExperimentalWarning --experimental-strip-types \
//     scripts/measure_check.ts <workdir> [--notes 4000] [--bytes 2048] [--repeat 5]
// Prints one JSON line. Times are of the whole command, start of Node included, with a warm file cache: wall
// clock (*_ms) and processor time (cpu_median_ms), which moves much less with what else the machine does.
// Compare them between runs of one machine, never assert on them.
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { cpus, loadavg } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const {values, positionals} = parseArgs({allowPositionals: true, options: {
  notes: {type: 'string', default: '4000'}, bytes: {type: 'string', default: '2048'},
  repeat: {type: 'string', default: '5'},
}});
const notes = Number(values.notes);
const bytes = Number(values.bytes);
const repeat = Number(values.repeat);
const [workdir] = positionals;
if (!workdir || [notes, bytes, repeat].some(n => !Number.isSafeInteger(n) || n < 1) || bytes < 128) {
  process.stderr.write('Usage: measure_check.ts <workdir> [--notes 4000] [--bytes 2048] [--repeat 5]\n');
  process.exit(2);
}

const words = ['cortex', 'record', 'source', 'namespace', 'receipt', 'ledger', 'index', 'claim', 'bundle', 'scope'];
function note(i: number): string {
  let out = `note mk${i}q`;
  for (let k = i + 1; out.length < bytes; k = (k * 31 + 7) % 100003) out += ` ${words[k % words.length]}${k}`;
  return out.slice(0, bytes);
}
const item = (i: number) => ({source_ref: `fixture:note-${i}`, observed_at: '2026-12-27T00:00:00Z',
  text: note(i), idempotency_key: `note-${i}`});

mkdirSync(workdir, {recursive: true});
const dir = mkdtempSync(join(resolve(workdir), 'measure-check-'));
const env: NodeJS.ProcessEnv = {...process.env, CORTEX_STATE_DIR: join(dir, 'state'),
  CORTEX_PEAK_FILE: join(dir, 'usage')};
for (const name of ['CORTEX_PROPOSALS_DB', 'CORTEX_RESTORE_WAIT_MS', 'CORTEX_WITHDRAWAL_WATERMARK']) delete env[name];
const scope = join(dir, 'scope.json');
const database = join(dir, 'store.sqlite');
const cli = fileURLToPath(new URL('../src/cli.ts', import.meta.url));
// Writes what the command used when it ends (scripts/measure_scale_peak.mjs).
const usageHook = new URL('./measure_scale_peak.mjs', import.meta.url).href;

// One command of the public CLI: how long it took and what it answered.
function run(command: string, flags: string[] = [], input?: unknown) {
  const from = performance.now();
  const done = spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', '--experimental-strip-types',
    '--import', usageHook, cli, command, scope, database, ...flags],
  {env, encoding: 'utf8', input: input === undefined ? '' : JSON.stringify(input), maxBuffer: 1 << 26});
  const ms = performance.now() - from;
  if (done.status !== 0) throw new Error(`${command}: ${done.stderr || done.stdout}`);
  const cpu = JSON.parse(readFileSync(env.CORTEX_PEAK_FILE!, 'utf8')).cpu / 1000;
  return {ms, cpu, out: JSON.parse(done.stdout)};
}

// Every run must have looked at all the notes and found them sound: a faster failure is not a time.
function timing(flags: string[]) {
  const runs = Array.from({length: repeat}, () => {
    const {ms, cpu, out} = run('check', flags);
    if (!out.healthy || out.notes !== notes || (flags.length > 0 && !out.repair?.done)) {
      throw new Error(`check: ${JSON.stringify(out)}`);
    }
    return {ms, cpu};
  });
  const sorted = (list: number[]) => list.map(Math.round).sort((a, b) => a - b);
  const wall = sorted(runs.map(r => r.ms));
  const middle = Math.floor(repeat / 2);
  return {median_ms: wall[middle], min_ms: wall[0], max_ms: wall[repeat - 1],
    cpu_median_ms: sorted(runs.map(r => r.cpu))[middle]};
}

try {
  writeFileSync(scope, JSON.stringify({principal: 'fixture', namespace: 'measure'}));
  for (let start = 0; start < notes; start += 500) {
    run('batch', [], {schema_version: 1,
      observe: Array.from({length: Math.min(500, notes - start)}, (_, i) => item(start + i))});
  }
  const load_before = Math.round(loadavg()[0] * 10) / 10;
  const check = timing([]);
  const repair = timing(['--repair-index']);
  process.stdout.write(JSON.stringify({notes, bytes, repeat,
    database_mb: Math.round(statSync(database).size / 104857.6) / 10, check, repair,
    node: process.versions.node, cpus: cpus().length, load_before,
    load_after: Math.round(loadavg()[0] * 10) / 10}) + '\n');
} finally {
  rmSync(dir, {recursive: true, force: true});
}
