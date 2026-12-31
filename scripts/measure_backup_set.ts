// SC-013 annex A1: time, peak memory and number of parts of `export-set` and `check-set`, and how long another process
// that saves meanwhile has to wait. Invented notes only; every file stays under <workdir>, the state directory included.
//   node --disable-warning=ExperimentalWarning --experimental-strip-types \
//     scripts/measure_backup_set.ts <workdir> [--notes 100000] [--bytes 1024] [--withdrawn 1000] [--keep]
// Prints one JSON line. Loading the notes takes nearly all of the time, minutes for each 20,000, and is
// not part of what is measured. Times are of one run of one machine: compare them, never assert on them.
import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { cpus, loadavg } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const {values, positionals: [workdir]} = parseArgs({allowPositionals: true, options: {notes: {type: 'string', default: '100000'},
  bytes: {type: 'string', default: '1024'}, withdrawn: {type: 'string', default: '1000'},
  keep: {type: 'boolean', default: false}}});
const [notes, bytes, withdrawn] = [values.notes, values.bytes, values.withdrawn].map(Number);
if (!workdir || [notes, bytes, withdrawn].some(n => !Number.isSafeInteger(n) || n < 0) || bytes < 64 || withdrawn > notes) {
  process.stderr.write('Usage: measure_backup_set.ts <workdir> [--notes 100000] [--bytes 1024] [--withdrawn 1000] [--keep]\n');
  process.exit(2);
}
mkdirSync(workdir, {recursive: true});
const dir = mkdtempSync(join(resolve(workdir), 'backup-set-'));
// Before the store is loaded: what is opened here writes its mirror and its key there too.
process.env.CORTEX_STATE_DIR = join(dir, 'state');
const {Store, observeFields, revokeFields} = await import('../src/store.ts');

const scope = {principal: 'fixture', namespace: 'measure'};
const [config, database, set, stop] = ['scope.json', 'store.sqlite', 'set', 'stop'].map(name => join(dir, name));
writeFileSync(config, JSON.stringify(scope));
const NODE = ['--disable-warning=ExperimentalWarning', '--experimental-strip-types'];
const CLI = fileURLToPath(new URL('../src/cli.ts', import.meta.url));
const words = ['cortex', 'record', 'source', 'namespace', 'receipt', 'ledger', 'index', 'claim', 'bundle', 'scope'];
function text(i: number): string {
  let out = `note ${i}`;
  for (let k = i + 1; out.length < bytes; k = (k * 31 + 7) % 100003) out += ` ${words[k % words.length]}${k}`;
  return out.slice(0, bytes);
}
const item = (key: string, body: string) => observeFields({source_ref: `fixture:${key}`, observed_at: '2026-12-27T00:00:00Z', text: body, idempotency_key: key});

function measured(args: string[]) {
  const peak = join(dir, 'peak');
  const from = performance.now();
  const run = spawnSync(process.execPath, [...NODE, '--import', new URL('./measure_scale_peak.mjs', import.meta.url).href, CLI, ...args],
    {encoding: 'utf8', input: JSON.stringify({directory: set}), env: {...process.env, CORTEX_PEAK_FILE: peak}});
  const ms = performance.now() - from;
  if (run.status !== 0) throw new Error(`${args[0]}: ${run.stderr}`);
  const {rss, cpu} = JSON.parse(readFileSync(peak, 'utf8'));
  return {s: Math.round(ms / 100) / 10, cpu_s: Math.round(cpu / 1e5) / 10, peak_mib: Math.round(rss / 1048576), reply: JSON.parse(run.stdout)};
}

// The other process: it saves one note after another and says how long the slowest took, before the copy and during it.
const WRITER = `
  import { existsSync } from 'node:fs';
  import { Store } from ${JSON.stringify(new URL('../src/store.ts', import.meta.url).href)};
  const store = new Store(${JSON.stringify(database)});
  let saved = 0;
  const save = () => { const from = performance.now(); store.execute(${JSON.stringify(scope)}, 'observe', {source_ref: 'fixture:meanwhile',
    observed_at: '2026-12-27T00:00:00Z', text: 'meanwhile ' + saved, idempotency_key: 'meanwhile-' + saved++}); return performance.now() - from; };
  let alone = 0, during = 0, count = 0;
  for (let i = 0; i < 10; i++) alone = Math.max(alone, save());
  console.log('ready');
  while (!existsSync(${JSON.stringify(stop)})) { during = Math.max(during, save()); count++; }
  console.log(JSON.stringify({saved: count, slowest_alone_ms: Math.round(alone), slowest_during_ms: Math.round(during)}));
`;

try {
  const from = performance.now();
  const store = new Store(database);
  const ids: string[] = [];
  for (let start = 0; start < notes; start += 5000) {
    store.inBatch(scope, steps => {
      for (let i = start; i < Math.min(notes, start + 5000); i++) ids.push(steps.observe(item(`note-${i}`, text(i))).receipt.record_id);
    });
  }
  const every = Math.floor(notes / Math.max(1, withdrawn));
  store.inBatch(scope, steps => {
    for (let i = 0; i < withdrawn; i++) steps.retire(revokeFields({record_id: ids[i * every], expected_version: 1, reason: 'synthetic', idempotency_key: `w-${i}`}));
    if (withdrawn > 0) steps.watermark();
  });
  store.close();
  const load_s = Math.round((performance.now() - from) / 1000);

  const writer = spawn(process.execPath, [...NODE, '--input-type=module', '-e', WRITER], {stdio: ['ignore', 'pipe', 'inherit']});
  let said = '';
  const ended = new Promise<number | null>(done => writer.once('exit', done));
  await new Promise<void>(done => { writer.stdout.on('data', chunk => { said += chunk; if (said.includes('ready')) done(); }); writer.once('exit', () => done()); });
  let copy;
  try { copy = measured(['export-set', config, database]); } finally { writeFileSync(stop, ''); }
  if (await ended !== 0) throw new Error('the process that saved meanwhile failed');
  const meanwhile = JSON.parse(said.trim().split('\n').at(-1)!);
  const check = measured(['check-set', config]);
  const sizes = readdirSync(set).map(name => statSync(join(set, name)).size);
  console.log(JSON.stringify({notes, bytes, withdrawn, load_s, parts: copy.reply.parts, records: copy.reply.records,
    set_mib: Math.round(sizes.reduce((a, b) => a + b, 0) / 1048576), database_mib: Math.round(statSync(database).size / 1048576),
    export_set: {s: copy.s, cpu_s: copy.cpu_s, peak_mib: copy.peak_mib}, check_set: {s: check.s, cpu_s: check.cpu_s, peak_mib: check.peak_mib},
    meanwhile, node: process.version, cpus: cpus().length, load_1m: Math.round(loadavg()[0])}));
} finally {
  if (!values.keep) rmSync(dir, {recursive: true, force: true});
}
