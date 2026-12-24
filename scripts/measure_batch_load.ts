// SC-010 B1: the recorded load of invented sections of about 2 KB, one `cortex observe` per section
// or in batches of 500 with `cortex batch`. Usage:
//   node --disable-warning=ExperimentalWarning --experimental-strip-types \
//     scripts/measure_batch_load.ts <single|batch> <sections> <workdir> [path/to/cli.ts]
// Prints one JSON line. Commits are read from the change counter of the database header (rollback
// journal: it grows by one per commit that writes). Everything it writes stays under workdir.
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { cpus, loadavg } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

const [mode, count, workdir, cliPath] = process.argv.slice(2);
const sections = Number(count);
if ((mode !== 'single' && mode !== 'batch') || !Number.isSafeInteger(sections) || sections < 1 || !workdir) {
  process.stderr.write('Usage: measure_batch_load.ts <single|batch> <sections> <workdir> [cli.ts]\n');
  process.exit(2);
}
const cli = cliPath ?? fileURLToPath(new URL('../src/cli.ts', import.meta.url));

const words = ['cortex', 'record', 'source', 'namespace', 'receipt', 'ledger', 'index', 'claim', 'bundle', 'scope'];
function section(seed: number): string {
  let out = `section ${seed}`;
  for (let i = seed; out.length < 2048; i = (i * 31 + 7) % 100003) out += ` ${words[i % words.length]}${i}`;
  return out.slice(0, 2048);
}
const item = (i: number) => ({source_ref: `fixture:section-${i}`, observed_at: '2026-12-23T00:00:00Z',
  text: section(i + 1), idempotency_key: `section-${i}-r1`});

mkdirSync(workdir, {recursive: true});
const work = mkdtempSync(join(workdir, `measure-${mode}-`));
const env = {...process.env, CORTEX_STATE_DIR: join(work, 'state')};
const scope = join(work, 'scope.json');
const database = join(work, 'store.sqlite');
writeFileSync(scope, JSON.stringify({principal: 'fixture', namespace: 'measure'}));

function run(command: string, input: unknown): number {
  const from = performance.now();
  const done = spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', '--experimental-strip-types',
    cli, command, scope, database], {env, encoding: 'utf8', input: JSON.stringify(input), maxBuffer: 1 << 26});
  if (done.status !== 0) throw new Error(`${command}: ${done.stderr}`);
  return performance.now() - from;
}

const commitsSoFar = () => readFileSync(database).readUInt32BE(24);

try {
  // The empty store is created first, so that its schema commits are not counted as part of the load.
  run('search', {query: 'none', limit: 1});
  const before = commitsSoFar();
  const times: number[] = [];
  const from = performance.now();
  if (mode === 'single') {
    for (let i = 0; i < sections; i++) times.push(run('observe', item(i)));
  } else {
    for (let start = 0; start < sections; start += 500) {
      times.push(run('batch', {schema_version: 1,
        observe: Array.from({length: Math.min(500, sections - start)}, (_, i) => item(start + i))}));
    }
  }
  const total = performance.now() - from;
  const commits = commitsSoFar() - before;
  const db = new DatabaseSync(database, {readOnly: true});
  const records = Number(db.prepare('SELECT count(*) AS n FROM records').get()!.n);
  db.close();
  times.sort((a, b) => a - b);
  console.log(JSON.stringify({mode, sections, processes: times.length, commits, records,
    total_s: Math.round(total / 100) / 10, process_median_ms: Math.round(times[Math.floor(times.length / 2)]),
    process_max_ms: Math.round(times.at(-1)!), node: process.version, cpus: cpus().length,
    load_1m_end: Math.round(loadavg()[0])}));
} finally {
  rmSync(work, {recursive: true, force: true});
}
