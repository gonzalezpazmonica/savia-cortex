// Withdrawal bank: how often retired material comes back, over scenarios built from a fixed seed
// (the "puntero" measure of docs/plans/digital-brain.md, section 3). Invented data only, no network,
// no model; every file stays under <workdir>. Usage, after `npm ci`:
//   node --disable-warning=ExperimentalWarning --experimental-strip-types \
//     scripts/withdrawal_bank.ts --workdir <dir> [--seed 20261224] [--jobs 6] [--per-family <n>]
//     [--only <scenario id>] [--src <root with another src/>] [--keep]
// Prints one JSON report. Exit 1 when there is an undeclared reappearance, a valid note stopped, a
// kept record that was not served or a scenario that did not run as written.
// What it measures and what it does not: docs/research/withdrawal-bank.md.
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { availableParallelism, cpus, loadavg, release, totalmem } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { check, LIMITS, type Finding, type Limit, type Verdict } from './withdrawal_bank_check.ts';
import { drive, loadSource } from './withdrawal_bank_drive.ts';
import { generate } from './withdrawal_bank_generate.ts';

export const DEFAULT_SEED = 20261224;
const ROOT = fileURLToPath(new URL('..', import.meta.url));

export type Options = {
  workdir: string; seed?: number; jobs?: number; perFamily?: number; only?: string; src?: string; keep?: boolean;
  families?: string[];
};

type Found = Finding & {scenario: string};

function git(root: string, ...args: string[]): string {
  try {
    return execFileSync('git', ['-C', root, ...args], {encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore']}).trim();
  } catch { return 'unknown'; }
}

// What the report says was measured: the root that was run, not the tree the bank lives in. A root
// that is not the top of its own repository has no commit to give (git would answer with the one of
// whatever repository holds it).
function measured(root: string) {
  const top = git(root, 'rev-parse', '--show-toplevel');
  const own = top !== 'unknown' && realpathSync(top) === realpathSync(root);
  const ask = (...args: string[]) => own ? git(root, ...args) : 'unknown';
  const status = ask('status', '--porcelain', '--', 'src');
  return {src_external: realpathSync(root) !== realpathSync(ROOT), commit: ask('rev-parse', 'HEAD'),
    src_tree: ask('rev-parse', 'HEAD:src'), src_modified: status === 'unknown' ? null : status !== ''};
}

function tally(verdicts: Verdict[], pick: (v: Verdict) => Finding[]) {
  const findings: Found[] = verdicts.flatMap(v => pick(v).map(f => ({...f, scenario: v.scenario})));
  return {
    scenarios: new Set(findings.map(f => f.scenario)).size,
    materials: new Set(findings.map(f => `${f.scenario}|${f.material}`)).size,
    findings,
  };
}

export async function runBank(options: Options) {
  const seed = options.seed ?? DEFAULT_SEED;
  const scenarios = generate(seed, options.perFamily)
    .filter(s => (!options.only || s.id === options.only) && (!options.families || options.families.includes(s.family)));
  const root = resolve(options.src ?? ROOT);
  const source = await loadSource(root);
  const origin = measured(root);
  mkdirSync(options.workdir, {recursive: true});
  const dir = mkdtempSync(join(resolve(options.workdir), 'bank-'));
  // The withdrawal mirror of every store goes under the work directory, never under the home.
  const previous = process.env.CORTEX_STATE_DIR;
  const unset = ['CORTEX_WITHDRAWAL_WATERMARK', 'CORTEX_PROPOSALS_DB', 'CORTEX_PROPOSAL_TTL_MS', 'CORTEX_RESTORE_WAIT_MS',
    'CORTEX_MCP_DEADLINE_MS', 'CORTEX_MCP_WORK_CAP'];
  const saved = unset.map(name => [name, process.env[name]] as const);
  for (const name of unset) delete process.env[name];
  process.env.CORTEX_STATE_DIR = join(dir, 'state');
  const started = Date.now();
  const load = loadavg()[0];
  const verdicts: Verdict[] = new Array(scenarios.length);
  let next = 0;
  try {
    const worker = async () => {
      while (next < scenarios.length) {
        const i = next++;
        const scenario = scenarios[i];
        verdicts[i] = check(scenario, await drive(source, scenario, join(dir, scenario.id)));
        if (!options.keep) rmSync(join(dir, scenario.id), {recursive: true, force: true});
      }
    };
    await Promise.all(Array.from({length: Math.max(1, options.jobs ?? Math.ceil(availableParallelism() / 2))}, worker));
  } finally {
    if (previous === undefined) delete process.env.CORTEX_STATE_DIR;
    else process.env.CORTEX_STATE_DIR = previous;
    for (const [name, value] of saved) if (value !== undefined) process.env[name] = value;
    if (!options.keep) rmSync(dir, {recursive: true, force: true});
  }
  const declared = tally(verdicts, v => v.declared);
  // An open case is a reappearance that no document declares: it is shown apart, and is not a limit.
  const isOpen = (v: Verdict) => v.family.startsWith('open-');
  const closed = verdicts.filter(v => !isOpen(v));
  const attempts = {retired: 0, returned: 0, valid: 0, stopped: 0};
  for (const v of closed) {
    for (const key of Object.keys(attempts) as Array<keyof typeof attempts>) attempts[key] += v.attempts[key];
  }
  const families: Record<string, {scenarios: number; undeclared: number; declared: number}> = {};
  for (const v of verdicts) {
    const row = families[v.family] ??= {scenarios: 0, undeclared: 0, declared: 0};
    row.scenarios++;
    if (v.undeclared.length) row.undeclared++;
    if (v.declared.length) row.declared++;
  }
  return {
    bank: 'withdrawal', version: JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).version as string,
    ...origin, seed,
    machine: {os: `linux ${release()} ${process.arch}`, cpu: cpus()[0]?.model, cpus: cpus().length,
      ram_gib: Math.round(totalmem() / 2 ** 30), node: process.version, load_at_start: Math.round(load)},
    seconds: Math.round((Date.now() - started) / 1000),
    scenarios: verdicts.length,
    retired_materials: verdicts.reduce((n, v) => n + v.retired, 0),
    outputs_read: verdicts.reduce((n, v) => n + v.outputs, 0),
    families,
    attempts,
    stopped: verdicts.flatMap(v => v.stopped.map(f => ({...f, scenario: v.scenario}))),
    undeclared: tally(closed, v => v.undeclared),
    open: tally(verdicts.filter(isOpen), v => v.undeclared),
    declared: Object.fromEntries((Object.keys(LIMITS) as Limit[]).map(limit => {
      const found = declared.findings.filter(f => f.limit === limit);
      return [limit, {scenarios: new Set(found.map(f => f.scenario)).size,
        materials: new Set(found.map(f => `${f.scenario}|${f.material}`)).size,
        surfaces: [...new Set(found.map(f => f.surface))].sort()}];
    })),
    controlMisses: verdicts.flatMap(v => v.controlMisses.map(miss => `${v.scenario}: ${miss}`)),
    invalid: verdicts.flatMap(v => v.invalid.map(reason => `${v.scenario}: ${reason}`)),
  };
}

export type Report = Awaited<ReturnType<typeof runBank>>;

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const {values} = parseArgs({options: {
    workdir: {type: 'string'}, seed: {type: 'string'}, jobs: {type: 'string'}, 'per-family': {type: 'string'},
    only: {type: 'string'}, src: {type: 'string'}, keep: {type: 'boolean', default: false},
  }});
  const number = (value: string | undefined) => value === undefined ? undefined : Number(value);
  const numbers = [values.seed, values.jobs, values['per-family']].map(number);
  if (!values.workdir || numbers.some(n => n !== undefined && (!Number.isSafeInteger(n) || n < 1))) {
    process.stderr.write('Usage: withdrawal_bank.ts --workdir <dir> [--seed <n>] [--jobs <n>] [--per-family <n>] ' +
      '[--only <id>] [--src <root>] [--keep]\n');
    process.exit(2);
  }
  const report = await runBank({workdir: values.workdir, seed: numbers[0], jobs: numbers[1], perFamily: numbers[2],
    only: values.only, src: values.src, keep: values.keep});
  process.stdout.write(JSON.stringify(report, null, 2) + '\n');
  if (report.undeclared.findings.length || report.stopped.length || report.controlMisses.length ||
      report.invalid.length || !report.scenarios) {
    process.exitCode = 1;
  }
}
