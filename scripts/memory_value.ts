// Harness of the memory-value experiment (docs/research/memory-value-preregistration.md).
//
//   node --experimental-strip-types scripts/memory_value.ts plan
//   node --experimental-strip-types scripts/memory_value.ts run --set calibracion --runner falso --out <dir>
//   node --experimental-strip-types scripts/memory_value.ts run --set holdout --runner claude \
//        --model <id> --case-usd 0.20 --max-usd 60 --confirm-spend --grant <file> --out <dir>
//
// `plan` and the fake runner call no model and cost nothing. A real run needs the written EC-03 grant.

import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { buildArms } from './memory_value_arms.ts';
import { openGrant, type Permit } from './memory_value_grant.ts';
import { claudeRunner, fakeRunner, type Runner, SYSTEM_PROMPT } from './memory_value_runners.ts';
import { ARMS, type Arm, type Attempt, report } from './memory_value_score.ts';
import { hashOf, namedSet, SEEDS, type SetName, type TaskSet } from './memory_value_tasks.ts';

const repo = fileURLToPath(new URL('..', import.meta.url));

export function plan(name: SetName, caseUsd = 0.20) {
  const set = namedSet(name);
  const calls = set.cases.length * ARMS.length;
  return {set: name, seed: set.seed, cases: set.cases.length, notes: set.notes.length, withdrawn: set.withdrawn.length,
    calls, caseUsd, ceilingUsd: Math.round(calls * caseUsd * 100) / 100,
    tasksSha256: hashOf(set), promptSha256: hashOf(SYSTEM_PROMPT)};
}

// The order of the arms rotates with the case, so that none always goes first.
export function order(set: TaskSet): Array<{index: number; arm: Arm}> {
  return set.cases.flatMap((_, index) => ARMS.map((__, k) => ({index, arm: ARMS[(index + k) % ARMS.length]})));
}

// Runs what is missing and appends one line per attempt. It stops before a call that could take the
// total over `maxUsd`; a failure that is not the arm's stops the run and is kept in failures.jsonl.
export async function execute(set: TaskSet, out: string, runner: Runner, budget: {caseUsd: number; maxUsd: number},
                              header: Record<string, unknown>, permit?: Permit) {
  mkdirSync(out, {recursive: true, mode: 0o700});
  const headerPath = join(out, 'run.json');
  const identity = JSON.stringify({...header, tasksSha256: hashOf(set), promptSha256: hashOf(SYSTEM_PROMPT), caseUsd: budget.caseUsd});
  if (!existsSync(headerPath)) writeFileSync(headerPath, identity);
  else if (readFileSync(headerPath, 'utf8') !== identity) throw new Error('the output directory holds a different run');
  const attemptsPath = join(out, 'attempts.jsonl');
  const attempts = readAttempts(out);
  const arms = buildArms(set, join(out, `memory-${Date.now()}-${process.pid}`));
  const release = permit?.lock();
  try {
    let spent = attempts.reduce((sum, a) => sum + a.costUsd, 0) + lostUsd(out);
    for (const {index, arm} of order(set)) {
      const task = set.cases[index];
      if (attempts.some(a => a.caseId === task.id && a.arm === arm)) continue;
      if (spent + budget.caseUsd > budget.maxUsd + 1e-9) return {stopped: 'total budget', attempts, spent};
      const refused = permit?.blocked();
      if (refused) return {stopped: refused, attempts, spent};
      // Charged before the call: one that fails or is interrupted stays charged.
      const settle = permit?.reserve();
      let attempt: Attempt;
      try {
        attempt = {caseId: task.id, arm, ...await runner(task, arms[arm])};
      } catch (error) {
        // What a failed call cost is unknown: the whole case budget is taken as spent.
        appendFileSync(join(out, 'failures.jsonl'), JSON.stringify({caseId: task.id, arm, chargedUsd: budget.caseUsd,
          error: error instanceof Error ? error.message : String(error)}) + '\n');
        return {stopped: `failure in ${task.id}/${arm}; see failures.jsonl`, attempts, spent: spent + budget.caseUsd};
      }
      settle?.(attempt);
      appendFileSync(attemptsPath, JSON.stringify(attempt) + '\n');
      attempts.push(attempt);
      spent += attempt.costUsd;
    }
    return {stopped: null, attempts, spent};
  } finally {
    release?.();
  }
}

function lines(path: string): any[] {
  return existsSync(path) ? readFileSync(path, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line)) : [];
}

export function readAttempts(out: string): Attempt[] {
  return lines(join(out, 'attempts.jsonl'));
}

function lostUsd(out: string): number {
  return lines(join(out, 'failures.jsonl')).reduce((sum, f) => sum + f.chargedUsd, 0);
}

function outside(dir: string): string {
  const full = resolve(dir);
  mkdirSync(full, {recursive: true, mode: 0o700});
  const real = realpathSync(full);
  const root = realpathSync(repo);
  if (real === root || real.startsWith(root + sep)) throw new Error('--out must be outside the repository');
  return real;
}

// Only the holdout sets, run with a model, can reach a verdict: a fake run measures the harness and
// calibration only checks the plumbing and the price.
function labelled(runner: string, result: ReturnType<typeof report>) {
  if (runner === 'claude' && result.arms.cortex.n >= SEEDS.holdout.perCategory * 4) return result;
  return {...result, verdict: 'SIN_VEREDICTO', why: runner === 'claude' ?
    'calibración o ejecución incompleta: no decide' : 'ejecutor de pega: no mide ningún modelo'};
}

const repoGit = (...args: string[]) => execFileSync('git', ['-C', repo, ...args], {encoding: 'utf8'}).trim();

export async function main(argv: string[], git = repoGit): Promise<Record<string, unknown>> {
  const {values, positionals} = parseArgs({args: argv, allowPositionals: true, options: {
    set: {type: 'string', default: 'calibracion'}, runner: {type: 'string', default: 'falso'}, out: {type: 'string'},
    model: {type: 'string'}, 'case-usd': {type: 'string', default: '0.20'}, 'max-usd': {type: 'string'},
    'confirm-spend': {type: 'boolean', default: false}, grant: {type: 'string'},
  }});
  const [command] = positionals;
  if (!(values.set! in SEEDS)) throw new Error(`--set is one of ${Object.keys(SEEDS).join(', ')}`);
  const name = values.set as SetName;
  const caseUsd = Number(values['case-usd']);
  if (!(caseUsd > 0)) throw new Error('--case-usd must be a positive number');
  if (command === 'plan') return plan(name, caseUsd);
  if ((command !== 'run' && command !== 'report') || !values.out) throw new Error('usage: plan | run --out <dir> | report --out <dir> --set <name>');
  const out = outside(values.out);
  const set = namedSet(name);
  if (command === 'report') {
    const stored = JSON.parse(readFileSync(join(out, 'run.json'), 'utf8'));
    if (stored.tasksSha256 !== hashOf(set)) throw new Error('--set does not match the tasks of this run');
    // The commit freezes the scorer and the thresholds: an attempt is only scored by the code that ran it.
    if (stored.commit !== git('rev-parse', 'HEAD')) throw new Error(`this run was made at commit ${stored.commit}; check it out`);
    if (stored.runner === 'claude' && git('status', '--porcelain')) throw new Error('scoring a model run needs a clean worktree');
    return labelled(stored.runner, report(set.cases, readAttempts(out)));
  }

  let runner: Runner;
  let maxUsd = Infinity;
  let permit: Permit | undefined;
  const header: Record<string, unknown> = {set: name, runner: values.runner, commit: git('rev-parse', 'HEAD'), node: process.version};
  if (values.runner === 'claude') {
    // Nothing is spent without a model, a total ceiling and an explicit confirmation.
    maxUsd = Number(values['max-usd']);
    if (!values.model || !(maxUsd > 0) || !values['confirm-spend']) {
      throw new Error('a real run needs --model, --max-usd and --confirm-spend; `plan` shows the ceiling');
    }
    // Before the client is started at all. --confirm-spend does not stand in for the grant.
    permit = openGrant(values.grant, repo);
    if (git('status', '--porcelain')) throw new Error('a real run needs a clean worktree: the harness is frozen by its commit');
    header.model = values.model;
    header.claude = execFileSync('claude', ['--version'], {encoding: 'utf8'}).trim();
    runner = claudeRunner({model: values.model, caseUsd, version: header.claude as string});
  } else if (values.runner === 'falso') {
    runner = fakeRunner();
  } else {
    throw new Error('--runner is falso or claude');
  }
  const done = await execute(set, out, runner, {caseUsd, maxUsd}, header, permit);
  const result = {stopped: done.stopped, spentUsd: done.spent, ...labelled(values.runner!, report(set.cases, done.attempts))};
  writeFileSync(join(out, 'report.json'), JSON.stringify(result, null, 2) + '\n');
  return result;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).then(result => process.stdout.write(JSON.stringify(result, null, 2) + '\n'))
    .catch(error => { process.stderr.write(`${error instanceof Error ? error.message : error}\n`); process.exitCode = 1; });
}
