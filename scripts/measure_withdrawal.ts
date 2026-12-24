// What SC-014 costs: the same commands on the same invented notes, with no withdrawals and with a tenth of
// the notes withdrawn. Every file stays under <workdir>, including the key and the mirror. Usage:
//   node --disable-warning=ExperimentalWarning --experimental-strip-types \
//     scripts/measure_withdrawal.ts <workdir> [--notes 10000,100000] [--bytes 2048] [--repeat 5]
//     [--before <dir with the src/ of before SC-014>] [--restore 3000]
// With --before, each size is measured with that code and with this one, and the first open of its database
// by this one is timed (it builds the receipt index). Times are wall clock and CPU of the whole process:
// compare them between runs of one machine, never assert on them. Results: docs/research/withdrawal-cost.md.
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { cpus, loadavg, totalmem } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const {values, positionals} = parseArgs({allowPositionals: true, options: {
  notes: {type: 'string', default: '10000,100000'}, bytes: {type: 'string', default: '2048'},
  repeat: {type: 'string', default: '5'}, before: {type: 'string'}, restore: {type: 'string', default: '3000'},
}});
const [workdir] = positionals;
if (!workdir) {
  process.stderr.write('Usage: measure_withdrawal.ts <workdir> [--notes 10000,100000] [--before <src dir>]\n');
  process.exit(2);
}
const noteBytes = Number(values.bytes);
const repeat = Number(values.repeat);
const here = fileURLToPath(new URL('../src', import.meta.url));
const NODE = ['--disable-warning=ExperimentalWarning', '--experimental-strip-types', '--import',
  new URL('./measure_scale_peak.mjs', import.meta.url).href];

const words = ['cortex', 'record', 'source', 'namespace', 'receipt', 'ledger', 'index', 'claim', 'bundle', 'scope'];
function note(i: number): string {
  let out = `note mk${i}q`;
  for (let k = i + 1; out.length < noteBytes; k = (k * 31 + 7) % 100003) out += ` ${words[k % words.length]}${k}`;
  return out.slice(0, noteBytes);
}
const item = (i: number) => ({source_ref: `fixture:note-${i}`, observed_at: '2026-12-24T00:00:00Z',
  text: note(i), idempotency_key: `note-${i}`});
const round = (n: number) => Math.round(n * 10) / 10;
const median = (list: number[]) => round([...list].sort((a, b) => a - b)[Math.floor(list.length / 2)]);
const size = (file: string) => existsSync(file) ? statSync(file).size : 0;

function workspace(tag: string) {
  mkdirSync(workdir, {recursive: true});
  const dir = mkdtempSync(join(resolve(workdir), `wd-${tag}-`));
  const env: NodeJS.ProcessEnv = {...process.env, CORTEX_STATE_DIR: join(dir, 'state'), CORTEX_PEAK_FILE: join(dir, 'peak')};
  for (const name of ['CORTEX_PROPOSALS_DB', 'CORTEX_RESTORE_WAIT_MS', 'CORTEX_WITHDRAWAL_WATERMARK']) delete env[name];
  const scope = join(dir, 'scope.json');
  writeFileSync(scope, JSON.stringify({principal: 'fixture', namespace: 'measure'}));
  return {dir, env, scope, database: join(dir, 'store.sqlite')};
}
type Work = ReturnType<typeof workspace>;

function cli(src: string, work: Work, command: string, input: unknown, database = work.database, env = work.env) {
  const from = performance.now();
  const done = spawnSync(process.execPath, [...NODE, join(src, 'cli.ts'), command, work.scope, database],
    {env, encoding: 'utf8', input: typeof input === 'string' ? input : JSON.stringify(input), maxBuffer: 1 << 26});
  const ms = performance.now() - from;
  const cpu = JSON.parse(readFileSync(env.CORTEX_PEAK_FILE!, 'utf8')).cpu / 1000;
  const failed = done.status === 0 ? undefined : JSON.parse(done.stderr.trim().split('\n')[0]).error as string;
  return {ms, cpu, failed, out: failed === undefined ? JSON.parse(done.stdout) : undefined};
}
type Run = ReturnType<typeof cli>;
const stats = (runs: Run[]) => ({ms: median(runs.map(r => r.ms)), cpu_ms: median(runs.map(r => r.cpu))});
function must(run: Run): Run {
  if (run.failed) throw new Error(run.failed);
  return run;
}
const times = <T>(make: (i: number) => T) => Array.from({length: repeat}, (_, i) => make(i));

function load(src: string, work: Work, count: number): string[] {
  const ids: string[] = [];
  for (let start = 0; start < count; start += 500) {
    const reply = must(cli(src, work, 'batch', {schema_version: 1,
      observe: Array.from({length: Math.min(500, count - start)}, (_, i) => item(start + i))})).out;
    ids.push(...reply.observe.map((r: {record_id: string}) => r.record_id));
  }
  return ids;
}
const retire = (src: string, work: Work, ids: string[], tag: string) => must(cli(src, work, 'batch', {schema_version: 1,
  retire: ids.map((record_id, i) => ({record_id, expected_version: 1, reason: 'measure', idempotency_key: `${tag}-${i}`}))}));

// The commands a person or an assistant runs, on the database as it is. `next` numbers the new notes.
function commands(src: string, work: Work, next: number, stored: number) {
  const search = times(() => must(cli(src, work, 'search', {query: `mk${stored}q`, limit: 10})));
  const observed = times(i => must(cli(src, work, 'observe', item(next + i))));
  const revoked = times(i => must(cli(src, work, 'revoke', {record_id: observed[i].out.record_id, expected_version: 1,
    reason: 'measure', idempotency_key: `rv-${next + i}`})));
  const batch = must(cli(src, work, 'batch', {schema_version: 1,
    observe: Array.from({length: 500}, (_, i) => item(next + 1000 + i))}));
  const retired = retire(src, work, batch.out.observe.map((r: {record_id: string}) => r.record_id), `rt-${next}`);
  return {search: stats(search), observe: stats(observed), revoke: stats(revoked),
    batch_observe_500: stats([batch]), batch_retire_500: stats([retired])};
}

function measure(name: string, src: string, notes: number, upgrade?: string) {
  const work = workspace(`${name}-${notes}`);
  try {
    const from = performance.now();
    const ids = load(src, work, notes);
    const load_seconds = round((performance.now() - from) / 1000);
    const none = commands(src, work, notes, notes - 1);
    const step = performance.now();
    for (let start = 0; start < notes / 10; start += 500) retire(src, work, ids.slice(start, start + 500), `w${start}`);
    const withdraw_tenth_seconds = round((performance.now() - step) / 1000);
    const tenth = commands(src, work, notes + 5000, notes - 1);
    // The first note is withdrawn: with marks, saving it again stops.
    const again = cli(src, work, 'observe', {...item(0), idempotency_key: 'again'});
    let first_open_by_new_code;
    if (upgrade) {
      const copy = join(work.dir, 'upgrade.sqlite');
      copyFileSync(work.database, copy);
      copyFileSync(work.database + '.withdrawn', copy + '.withdrawn');
      first_open_by_new_code = stats([must(cli(upgrade, work, 'search', {query: 'mk1q', limit: 1}, copy))]);
    }
    return {code: name, notes, load_average: loadavg().map(round), load_seconds, none_withdrawn: none, withdraw_tenth_seconds,
      tenth_withdrawn: tenth, observe_withdrawn_text: {outcome: again.failed ?? 'stored', ms: round(again.ms), cpu_ms: round(again.cpu)},
      database_mb: round(size(work.database) / 1048576), ledger_kb: round(size(work.database + '.withdrawn') / 1024),
      ...(first_open_by_new_code ? {first_open_by_new_code} : {})};
  } finally {
    rmSync(work.dir, {recursive: true, force: true});
  }
}

// `restore` compares every record it would bring back with text. Sizes that still export.
function restore(name: string, src: string, notes: number) {
  const work = workspace(`${name}-restore`);
  try {
    const ids = load(src, work, notes);
    const bundle = JSON.stringify(must(cli(src, work, 'export', {})).out);
    retire(src, work, ids.slice(0, 500), 'gone');
    const after = must(cli(src, work, 'export', {})).out;
    const runs = times(i => {
      const target = join(work.dir, `target-${i}.sqlite`);
      copyFileSync(work.database + '.withdrawn', target + '.withdrawn');
      return must(cli(src, work, 'restore', bundle, target, {...work.env, CORTEX_WITHDRAWAL_WATERMARK: after.watermark}));
    });
    return {code: name, restore_notes: notes, withdrawn_since_export: 500, restore: stats(runs)};
  } finally {
    rmSync(work.dir, {recursive: true, force: true});
  }
}

const out = (value: unknown) => process.stdout.write(JSON.stringify(value) + '\n');
out({machine: {cpu: cpus()[0].model, threads: cpus().length, memory_gib: Math.round(totalmem() / 2 ** 30)}, node: process.version});
const codes: Array<[string, string]> = [...(values.before ? [['before', resolve(values.before)] as [string, string]] : []), ['sc014', here]];
for (const [name, src] of codes) if (Number(values.restore) > 0) out(restore(name, src, Number(values.restore)));
for (const notes of values.notes!.split(',').filter(Boolean).map(Number)) {
  for (const [name, src] of codes) out(measure(name, src, notes, name === 'before' ? here : undefined));
}
