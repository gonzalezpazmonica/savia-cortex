// Sizing probe for SC-010 (batch load), written before `cortex batch` existed: each case writes a batch of
// synthetic items in one transaction of the real Store, through its private steps, and watches a read-only reader in
// another process. A `cascade` case retires one record from which all the others derive. Usage:
//   node --disable-warning=ExperimentalWarning --experimental-strip-types scripts/probe_batch_load.ts [workdir]
// Prints one JSON line per measure. Everything it writes stays under workdir (default: the temp directory).
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { cpus, loadavg, tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import * as fts from '../src/fts.ts';
import { Store } from '../src/store.ts';

const SELF = fileURLToPath(import.meta.url);
const CLI = fileURLToPath(new URL('../src/cli.ts', import.meta.url));
const FLAGS = ['--disable-warning=ExperimentalWarning', '--experimental-strip-types'];
const SCOPE = {principal: 'probe', namespace: 'probe'};

const words = ['cortex', 'record', 'source', 'namespace', 'receipt', 'ledger', 'index', 'claim', 'bundle', 'scope'];
function section(seed: number, size: number): string {
  let out = `section ${seed}`;
  for (let i = seed; out.length < size; i = (i * 31 + 7) % 100003) out += ` ${words[i % words.length]}${i}`;
  return out.slice(0, size);
}

function search(database: string): string {
  try {
    const store = new Store(database, true);
    try { store.execute(SCOPE, 'search', {query: 'seed', limit: 5}); } finally { store.close(); }
    return 'OK';
  } catch (error) {
    return (error as {code?: string}).code ?? 'ERROR';
  }
}

// Child: searches in a loop until the stop file appears, then reports what it saw.
function readerLoop(database: string, stop: string) {
  const seen: Record<string, number> = {};
  let worst = 0;
  process.stdout.write('ready\n');
  while (!existsSync(stop)) {
    const from = performance.now();
    const result = search(database);
    worst = Math.max(worst, performance.now() - from);
    seen[result] = (seen[result] ?? 0) + 1;
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
  }
  process.stdout.write(JSON.stringify({seen, worst_ms: Math.round(worst)}) + '\n');
}

// One batch in one transaction, as SC-010 describes it: records, index, receipts and, for retirements,
// the derived records once after all items and the ledger before COMMIT.
function apply(store: any, observe: string[], retire: string[], atEnd: () => void) {
  const receipt = (operation: string, id: string) => store.db.prepare('INSERT INTO receipts VALUES(?,?,?,?,?,?)')
    .run(SCOPE.principal, SCOPE.namespace, operation, randomUUID(), 'probe', JSON.stringify({record_id: id}));
  const ids: string[] = [];
  store.transaction(() => {
    const table = fts.ensureIndex(store.db, SCOPE.namespace);
    for (const text of observe) {
      const id = randomUUID();
      const rowid = store.insert(SCOPE.namespace, {id, version: 1, source_ref: 'probe:doc',
        observed_at: '2026-12-23T00:00:00.000Z', recorded_at: new Date().toISOString(), text, withdrawn_at: null});
      fts.indexRecord(store.db, table, rowid, text);
      receipt('observe', id);
      ids.push(id);
    }
    for (const id of retire) {
      const row = store.db.prepare('SELECT rowid FROM records WHERE namespace=? AND id=?').get(SCOPE.namespace, id);
      store.withdrawRecord(SCOPE.namespace, id, row.rowid);
      receipt('revoke', id);
    }
    if (retire.length > 0) store.settleDerived(SCOPE.namespace);
    atEnd();
  });
  return ids;
}

// `items` records, all but the first declared as derived from it, in claims of 64 references. Written by
// its own process, so that the peak memory of the case is that of the batch alone.
function seedCascade(database: string, items: number, size: number) {
  const store = new Store(database) as any;
  apply(store, ['seed record'], [], () => {});
  const ids = apply(store, Array.from({length: items}, (_, i) => section(i + 1, size)), [], () => {});
  store.transaction(() => {
    const claim = store.db.prepare('INSERT INTO claims VALUES(?,?,?,?,?,0)');
    const ref = store.db.prepare('INSERT INTO claim_refs VALUES(?,?,?,?,?,?)');
    for (let from = 1; from < ids.length; from += 63) {
      claim.run(SCOPE.namespace, `claim-${from}`, 'probe', 1, 'current');
      ref.run(SCOPE.namespace, `claim-${from}`, ids[0], 'support', 'g', null);
      for (const id of ids.slice(from, from + 63)) ref.run(SCOPE.namespace, `claim-${from}`, id, 'support', null, ids[0]);
    }
  });
  store.close();
  process.stdout.write(ids[0]);
}

// Child: one measured case on its own database, so that the peak memory is the case's own.
async function runCase(dir: string, items: number, size: number, spill: boolean, kind: string) {
  const database = join(dir, 'store.sqlite');
  const stop = join(dir, 'stop');
  const cascade = kind === 'cascade';
  let root = '';
  if (cascade) {
    const seeded = spawnSync(process.execPath, [...FLAGS, SELF, '--seed', database, String(items), String(size)],
      {env: process.env, encoding: 'utf8'});
    if (seeded.status !== 0) throw new Error(seeded.stderr);
    root = seeded.stdout;
  }
  const texts = cascade ? [] : Array.from({length: items}, (_, i) => section(i + 1, size));
  const store = new Store(database) as any;
  if (!cascade) apply(store, ['seed record'], [], () => {});
  const retire = cascade ? [root] : kind === 'retire' ? apply(store, texts, [], () => {}) : [];
  if (!spill) store.db.exec('PRAGMA cache_spill=OFF');
  const reader = spawn(process.execPath, [...FLAGS, SELF, '--reader', database, stop],
    {env: process.env, stdio: ['ignore', 'pipe', 'inherit']});
  let out = '';
  const closed = new Promise<void>(resolve => reader.once('close', () => resolve()));
  await new Promise<void>(resolve => reader.stdout!.setEncoding('utf8').on('data', chunk => {
    out += chunk;
    if (out.includes('ready')) resolve();
  }));
  let paused: {result: string; ms: number} | undefined;
  let applied = 0;
  let reading = 0;
  const cpu = process.cpuUsage();
  const from = performance.now();
  apply(store, kind === 'observe' ? texts : [], retire, () => {
    applied = performance.now() - from;
    // A reader in another process while the batch is complete and not yet committed.
    const one = spawnSync(process.execPath, [...FLAGS, SELF, '--once', database], {env: process.env, encoding: 'utf8'});
    paused = JSON.parse(one.stdout);
    // Timed here, around the whole child: its start is not part of COMMIT.
    reading = performance.now() - from - applied;
  });
  const total = performance.now() - from;
  const used = process.cpuUsage(cpu);
  writeFileSync(stop, '');
  await closed;
  const loop = JSON.parse(out.split('\n').filter(Boolean).at(-1)!);
  const withdrawn = Number(store.db.prepare('SELECT count(*) AS n FROM records WHERE version=2').get().n);
  store.close();
  // One search with nothing else running: what the withdrawn set costs every reader from now on.
  const searching = performance.now();
  const after = {result: search(database), ms: Math.round(performance.now() - searching)};
  console.log(JSON.stringify({case: kind, items, bytes_each: size, cache_spill: spill, named: retire.length, withdrawn,
    apply_ms: Math.round(applied), commit_ms: Math.round(total - applied - reading),
    cpu_ms: Math.round((used.user + used.system) / 1000), reader_before_commit: paused, reader_loop: loop, search_after: after,
    peak_rss_mib: Math.round(process.resourceUsage().maxRSS / 1024), load_1m: Math.round(loadavg()[0])}));
}

// The single command and one process, the baselines of the problem statement.
function baselines(dir: string) {
  const scope = join(dir, 'scope.json');
  writeFileSync(scope, JSON.stringify({...SCOPE, expires_at: '2099-01-01T00:00:00Z'}));
  const cli = (database: string) => {
    const from = performance.now();
    const run = spawnSync(process.execPath, [...FLAGS, CLI, 'observe', scope, database], {env: process.env,
      encoding: 'utf8', input: JSON.stringify({source_ref: 'probe:doc', observed_at: '2026-12-23T00:00:00Z',
        text: section(1, 2048), idempotency_key: randomUUID()})});
    if (run.status !== 0) throw new Error(run.stderr);
    return Math.round(performance.now() - from);
  };
  const texts = Array.from({length: 2503}, (_, i) => section(i + 1, 2048));
  console.log(JSON.stringify({case: 'cli observe, empty database', ms: cli(join(dir, 'empty.sqlite'))}));
  const full = join(dir, 'full.sqlite');
  const store = new Store(full) as any;
  let from = performance.now();
  apply(store, texts, [], () => {});
  console.log(JSON.stringify({case: '2503 observations, one transaction', ms: Math.round(performance.now() - from)}));
  store.close();
  console.log(JSON.stringify({case: 'cli observe, 2503 records stored', ms: cli(full)}));
  const each = new Store(join(dir, 'each.sqlite'));
  from = performance.now();
  texts.forEach((text, i) => each.execute(SCOPE, 'observe',
    {source_ref: 'probe:doc', observed_at: '2026-12-23T00:00:00Z', text, idempotency_key: `k${i}`}));
  console.log(JSON.stringify({case: '2503 observations, one commit each', ms: Math.round(performance.now() - from)}));
  each.close();
}

const [flag, ...rest] = process.argv.slice(2);
if (flag === '--once') {
  // Test seam: a slow reader start, which must not count as COMMIT time.
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, Number(process.env.PROBE_ONCE_DELAY_MS ?? 0));
  const from = performance.now();
  const result = search(rest[0]);
  console.log(JSON.stringify({result, ms: Math.round(performance.now() - from)}));
} else if (flag === '--reader') {
  readerLoop(rest[0], rest[1]);
} else if (flag === '--case') {
  await runCase(rest[0], Number(rest[1]), Number(rest[2]), rest[3] === 'spill', rest[4]);
} else if (flag === '--seed') {
  seedCascade(rest[0], Number(rest[1]), Number(rest[2]));
} else {
  const base = flag ?? tmpdir();
  mkdirSync(base, {recursive: true});
  const work = mkdtempSync(join(base, 'probe-batch-'));
  process.env.CORTEX_STATE_DIR = join(work, 'state');
  try {
    console.log(JSON.stringify({node: process.version, cpus: cpus().length, cpu: cpus()[0]?.model,
      platform: `${process.platform} ${process.arch}`, load_1m: Math.round(loadavg()[0])}));
    baselines(work);
    const cases: Array<[number, number, string, string]> = [
      [3, 2048, 'spill', 'observe'], [100, 2048, 'spill', 'observe'],
      [500, 2048, 'spill', 'observe'], [500, 2048, 'off', 'observe'],
      // 500 texts of 16,000 bytes come to just under the 8 MiB of stdin.
      [500, 16000, 'spill', 'observe'], [500, 16000, 'off', 'observe'],
      [127, 65536, 'off', 'observe'],
      // Retirements carry no text in stdin: 500 of them can erase 500 texts of 64 KiB.
      [500, 2048, 'off', 'retire'], [500, 65536, 'off', 'retire'],
      // One named record and the rest derived from it; with the default cache it is today's `revoke`.
      [500, 65536, 'spill', 'cascade'], [500, 65536, 'off', 'cascade'], [1000, 65536, 'off', 'cascade'],
      [2000, 65536, 'off', 'cascade'], [4000, 65536, 'off', 'cascade'],
    ];
    cases.forEach(([items, size, spill, kind], i) => {
      const dir = join(work, `case-${i}`);
      mkdirSync(dir);
      const run = spawnSync(process.execPath, [...FLAGS, SELF, '--case', dir, String(items), String(size), spill, kind],
        {env: process.env, stdio: 'inherit'});
      if (run.status !== 0) process.exitCode = 1;
      rmSync(dir, {recursive: true, force: true});
    });
  } finally {
    rmSync(work, {recursive: true, force: true});
  }
}
