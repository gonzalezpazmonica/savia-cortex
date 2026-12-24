// How Cortex behaves with many notes: start, search, get, observe, batch load, revoke, export,
// restore, peak memory and size on disk. Invented notes only; every file stays under <workdir>,
// including the withdrawal mirror. Usage:
//   node --disable-warning=ExperimentalWarning --experimental-strip-types \
//     scripts/measure_scale.ts <workdir> [--notes 1000,10000,100000] [--bytes 2048]
//     [--repeat 5] [--boundary] [--src <dir>] [--keep]
// Prints one JSON line per corpus size (and one for --boundary). --src measures another copy of
// src/ (for example the one before a change) with the same notes. Times are wall clock of a warm
// file cache: compare them between runs of one machine, never assert on them.
// What each number means: docs/research/scale-behaviour.md.
import { spawn, spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { cpus, loadavg, totalmem } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

const {values, positionals} = parseArgs({allowPositionals: true, options: {
  notes: {type: 'string', default: '1000,10000,100000'}, bytes: {type: 'string', default: '2048'},
  repeat: {type: 'string', default: '5'}, boundary: {type: 'boolean', default: false},
  src: {type: 'string'}, keep: {type: 'boolean', default: false},
}});
const sizes = values.notes!.split(',').filter(Boolean).map(Number);
const noteBytes = Number(values.bytes);
const repeat = Number(values.repeat);
const [workdir] = positionals;
if (!workdir || [...sizes, noteBytes, repeat].some(n => !Number.isSafeInteger(n) || n < 1) || noteBytes < 128) {
  process.stderr.write('Usage: measure_scale.ts <workdir> [--notes 1000,10000] [--bytes 2048] [--repeat 5] [--boundary] [--src <dir>] [--keep]\n');
  process.exit(2);
}
const src = resolve(values.src ?? fileURLToPath(new URL('../src', import.meta.url)));
const {Store} = await import(pathToFileURL(join(src, 'store.ts')).href);
const peakHook = new URL('./measure_scale_peak.mjs', import.meta.url).href;
const NODE = ['--disable-warning=ExperimentalWarning', '--experimental-strip-types', '--import', peakHook];
const SCOPE = {principal: 'fixture', namespace: 'measure'};

// Common words are in every note; `mk<i>q` is in one note only.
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
const mb = (bytes: number) => round(bytes / 1048576);
const size = (file: string) => existsSync(file) ? statSync(file).size : 0;

type Run = {ms: number; cpu_ms: number; peak_mb: number; out: any; error?: string};

function usage(env: NodeJS.ProcessEnv) {
  const {rss, cpu} = JSON.parse(readFileSync(env.CORTEX_PEAK_FILE!, 'utf8'));
  return {peak_mb: mb(rss), cpu_ms: Math.round(cpu / 1000)};
}

// Wall clock, CPU time (less sensitive to what else the machine does) and peak memory.
const stats = (runs: Run[]) => ({ms: median(runs.map(r => r.ms)), cpu_ms: median(runs.map(r => r.cpu_ms)),
  peak_mb: Math.max(...runs.map(r => r.peak_mb))});

function workspace(tag: string) {
  mkdirSync(workdir, {recursive: true});
  const dir = mkdtempSync(join(resolve(workdir), `scale-${tag}-`));
  const env: NodeJS.ProcessEnv = {...process.env, CORTEX_STATE_DIR: join(dir, 'state'),
    CORTEX_PEAK_FILE: join(dir, 'peak')};
  for (const name of ['CORTEX_PROPOSALS_DB', 'CORTEX_RESTORE_WAIT_MS', 'CORTEX_WITHDRAWAL_WATERMARK',
    'CORTEX_MCP_DEADLINE_MS', 'CORTEX_MCP_WORK_CAP']) delete env[name];
  // The in-process opens below write their mirror here too.
  process.env.CORTEX_STATE_DIR = env.CORTEX_STATE_DIR;
  const scope = join(dir, 'scope.json');
  writeFileSync(scope, JSON.stringify(SCOPE));
  return {dir, env, scope, database: join(dir, 'store.sqlite')};
}
type Work = ReturnType<typeof workspace>;

function cli(work: Work, command: string, input: unknown, database = work.database, env = work.env): Run {
  const from = performance.now();
  const done = spawnSync(process.execPath, [...NODE, join(src, 'cli.ts'), command, work.scope, database],
    {env, encoding: 'utf8', input: typeof input === 'string' ? input : JSON.stringify(input), maxBuffer: 1 << 26});
  const ms = performance.now() - from;
  const used = usage(env);
  if (done.status === 0) return {ms: round(ms), ...used, out: JSON.parse(done.stdout)};
  const line = done.stderr.trim().split('\n')[0];
  return {ms: round(ms), ...used, out: undefined, error: JSON.parse(line).error};
}

function must(run: Run, what: string): Run {
  if (run.error) throw new Error(`${what}: ${run.error}`);
  return run;
}

// One MCP server, talked to over its stdio as a client does.
async function mcp(work: Work) {
  const from = performance.now();
  const child = spawn(process.execPath, [...NODE, join(src, 'mcp.ts'), work.scope, work.database],
    {env: work.env, stdio: ['pipe', 'pipe', 'ignore']});
  let buffer = '';
  const waiting: Array<(message: any) => void> = [];
  child.stdout.on('data', chunk => {
    buffer += chunk;
    for (let end = buffer.indexOf('\n'); end >= 0; end = buffer.indexOf('\n')) {
      const line = buffer.slice(0, end);
      buffer = buffer.slice(end + 1);
      waiting.shift()?.(JSON.parse(line));
    }
  });
  let next = 0;
  const send = (message: object) => child.stdin.write(JSON.stringify({jsonrpc: '2.0', ...message}) + '\n');
  const request = (method: string, params: object) => new Promise<any>(done => {
    waiting.push(done);
    send({id: ++next, method, params});
  });
  await request('initialize', {protocolVersion: '2025-06-18', capabilities: {}, clientInfo: {name: 'measure', version: '0'}});
  const start_ms = round(performance.now() - from);
  send({method: 'notifications/initialized'});
  return {
    start_ms,
    async call(name: string, args: object) {
      const times: number[] = [];
      let reply: any;
      for (let i = 0; i < repeat; i++) {
        const at = performance.now();
        reply = (await request('tools/call', {name, arguments: args})).result;
        times.push(performance.now() - at);
      }
      return {ms: median(times), outcome: reply.isError ? String(reply.content[0].text) : 'ok'};
    },
    async close() {
      const gone = new Promise(done => child.once('exit', done));
      child.stdin.end();
      await gone;
      return usage(work.env).peak_mb;
    },
  };
}

function opening(work: Work, readOnly: boolean): number {
  const times: number[] = [];
  for (let i = 0; i < repeat; i++) {
    const at = performance.now();
    new Store(work.database, readOnly).close();
    times.push(performance.now() - at);
  }
  return median(times);
}

function load(work: Work, from: number, to: number) {
  const batches: Run[] = [];
  for (let start = from; start < to; start += 500) {
    batches.push(must(cli(work, 'batch', {schema_version: 1,
      observe: Array.from({length: Math.min(500, to - start)}, (_, i) => item(start + i))}), 'batch'));
  }
  return batches;
}

// Export, then restore the bundle into an empty database with the ledger and watermark of the source.
function roundTrip(work: Work) {
  const exported = cli(work, 'export', {});
  if (exported.error) return {export: {...stats([exported]), outcome: exported.error}, restore: null};
  const bundle = JSON.stringify(exported.out);
  const target = join(work.dir, `restored-${exported.out.records.length}.sqlite`);
  if (existsSync(work.database + '.withdrawn')) copyFileSync(work.database + '.withdrawn', target + '.withdrawn');
  else writeFileSync(target + '.withdrawn', '');
  const restored = cli(work, 'restore', bundle, target, {...work.env, CORTEX_WITHDRAWAL_WATERMARK: exported.out.watermark});
  return {
    export: {...stats([exported]), outcome: 'ok', bundle_mb: mb(Buffer.byteLength(bundle))},
    restore: {...stats([restored]), outcome: restored.error ?? 'ok'},
  };
}

async function measure(notes: number) {
  const work = workspace(String(notes));
  try {
    const from = performance.now();
    const batches = load(work, 0, notes);
    const loadSeconds = (performance.now() - from) / 1000;
    const disk = {database_mb: mb(size(work.database)), note_text_mb: mb(notes * noteBytes)};

    const open_ms = {write: opening(work, false), read_only: opening(work, true)};
    const cliSearch = (query: string) => {
      return stats(Array.from({length: repeat}, () => must(cli(work, 'search', {query, limit: 10}), 'search')));
    };
    const rare = `mk${notes >> 1}q`;
    const queries = {rare, common: 'receipt', no_match: 'qzxqzx', two_letters: 'zz'};
    const search_cli = Object.fromEntries(Object.entries(queries).map(([name, query]) => [name, cliSearch(query)]));

    const server = await mcp(work);
    const search_mcp: Record<string, unknown> = {};
    for (const [name, query] of Object.entries(queries)) search_mcp[name] = await server.call('cortex_search', {query, limit: 10});
    const found = must(cli(work, 'search', {query: rare, limit: 1}), 'search').out.hits[0].record_id;
    const get_mcp = await server.call('cortex_get', {record_id: found});
    const mcp_peak_mb = await server.close();

    const observed = Array.from({length: repeat}, (_, i) => must(cli(work, 'observe', item(notes + i)), 'observe'));
    // One note past `notes`: at 100000 this is where the work cap of the MCP search (100000) is passed.
    const after = await mcp(work);
    const search_mcp_after_observe = {common: await after.call('cortex_search', {query: queries.common, limit: 10}),
      two_letters: await after.call('cortex_search', {query: queries.two_letters, limit: 10})};
    await after.close();

    const trip = roundTrip(work);

    const revoked = observed.map((run, i) => must(cli(work, 'revoke',
      {record_id: run.out.record_id, expected_version: 1, reason: 'measure', idempotency_key: `revoke-${i}`}), 'revoke'));
    const ids: string[] = batches[0].out.observe.slice(0, 500).map((r: any) => r.record_id);
    const retired = must(cli(work, 'batch', {schema_version: 1, retire: ids.map((record_id, i) =>
      ({record_id, expected_version: 1, reason: 'measure', idempotency_key: `retire-${i}`}))}), 'retire');

    return {
      notes, note_bytes: noteBytes, load_average: loadavg().map(round),
      load: {seconds: round(loadSeconds), notes_per_second: Math.round(notes / loadSeconds),
        first_batch_ms: batches[0].ms, last_batch_ms: batches.at(-1)!.ms,
        first_batch_cpu_ms: batches[0].cpu_ms, last_batch_cpu_ms: batches.at(-1)!.cpu_ms,
        peak_mb: Math.max(...batches.map(b => b.peak_mb))},
      disk: {...disk, after_retiring_mb: mb(size(work.database)), ledger_kb: round(size(work.database + '.withdrawn') / 1024)},
      open_ms, mcp_start_ms: server.start_ms, mcp_peak_mb,
      search_cli, search_mcp, search_mcp_after_observe, get_mcp,
      observe_cli: stats(observed),
      revoke_cli: stats(revoked),
      retire_batch_500: stats([retired]),
      ...trip,
    };
  } finally {
    if (!values.keep) rmSync(work.dir, {recursive: true, force: true});
  }
}

// The largest corpus that still exports, grown in steps of 100 notes, then its restore.
function boundary() {
  const work = workspace('boundary');
  try {
    let fits = 0;
    let last: ReturnType<typeof roundTrip> | undefined;
    for (let notes = 100; notes <= 4200; notes += 100) {
      load(work, notes - 100, notes);
      const trip = roundTrip(work);
      if (trip.export.outcome !== 'ok') {
        return {note_bytes: noteBytes, largest_exported_notes: fits, first_refused_notes: notes,
          refusal: trip.export.outcome, at_largest: last};
      }
      fits = notes;
      last = trip;
    }
    return {note_bytes: noteBytes, largest_exported_notes: fits, first_refused_notes: null, at_largest: last};
  } finally {
    if (!values.keep) rmSync(work.dir, {recursive: true, force: true});
  }
}

process.stdout.write(JSON.stringify({machine: {cpu: cpus()[0].model, threads: cpus().length,
  memory_gib: Math.round(totalmem() / 2 ** 30)}, node: process.version}) + '\n');
for (const notes of sizes) process.stdout.write(JSON.stringify(await measure(notes)) + '\n');
if (values.boundary) process.stdout.write(JSON.stringify(boundary()) + '\n');
