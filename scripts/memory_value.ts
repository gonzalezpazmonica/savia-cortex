// Harness of the memory-value experiment (docs/research/memory-value-preregistration.md).
//
//   node --experimental-strip-types scripts/memory_value.ts plan
//   node --experimental-strip-types scripts/memory_value.ts run --set calibracion --out <dir>
//
// Only the local deterministic runner exists: nothing here calls a model or costs money. A runner for an
// external model is future work (preregistration, section 10).

import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { buildArms } from './memory_value_arms.ts';
import { fakeRunner, type Runner, SYSTEM_PROMPT } from './memory_value_runners.ts';
import { ARMS, type Arm, type Attempt, report } from './memory_value_score.ts';
import { hashOf, namedSet, SEEDS, type SetName, type TaskSet } from './memory_value_tasks.ts';

const repo = fileURLToPath(new URL('..', import.meta.url));

export function plan(name: SetName) {
  const set = namedSet(name);
  return {set: name, seed: set.seed, cases: set.cases.length, notes: set.notes.length, withdrawn: set.withdrawn.length,
    calls: set.cases.length * ARMS.length, tasksSha256: hashOf(set), promptSha256: hashOf(SYSTEM_PROMPT)};
}

// The order of the arms rotates with the case, so that none always goes first.
export function order(set: TaskSet): Array<{index: number; arm: Arm}> {
  return set.cases.flatMap((_, index) => ARMS.map((__, k) => ({index, arm: ARMS[(index + k) % ARMS.length]})));
}

// Runs what is missing and appends one line per attempt. A failure that is not the arm's stops the run
// and is kept in failures.jsonl.
export async function execute(set: TaskSet, out: string, runner: Runner, header: Record<string, unknown>) {
  mkdirSync(out, {recursive: true, mode: 0o700});
  const headerPath = join(out, 'run.json');
  const identity = JSON.stringify({...header, tasksSha256: hashOf(set), promptSha256: hashOf(SYSTEM_PROMPT)});
  if (!existsSync(headerPath)) writeFileSync(headerPath, identity);
  else if (readFileSync(headerPath, 'utf8') !== identity) throw new Error('the output directory holds a different run');
  const attemptsPath = join(out, 'attempts.jsonl');
  const attempts = readAttempts(out);
  const arms = buildArms(set, join(out, `memory-${Date.now()}-${process.pid}`));
  for (const {index, arm} of order(set)) {
    const task = set.cases[index];
    if (attempts.some(a => a.caseId === task.id && a.arm === arm)) continue;
    let attempt: Attempt;
    try {
      attempt = {caseId: task.id, arm, ...await runner(task, arms[arm])};
    } catch (error) {
      appendFileSync(join(out, 'failures.jsonl'), JSON.stringify({caseId: task.id, arm,
        error: error instanceof Error ? error.message : String(error)}) + '\n');
      return {stopped: `failure in ${task.id}/${arm}; see failures.jsonl`, attempts};
    }
    appendFileSync(attemptsPath, JSON.stringify(attempt) + '\n');
    attempts.push(attempt);
  }
  return {stopped: null, attempts};
}

function lines(path: string): any[] {
  return existsSync(path) ? readFileSync(path, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line)) : [];
}

export function readAttempts(out: string): Attempt[] {
  return lines(join(out, 'attempts.jsonl'));
}

function outside(dir: string): string {
  const full = resolve(dir);
  mkdirSync(full, {recursive: true, mode: 0o700});
  const real = realpathSync(full);
  const root = realpathSync(repo);
  if (real === root || real.startsWith(root + sep)) throw new Error('--out must be outside the repository');
  return real;
}

// A verdict is about a model. The only runner calls none, so no run reaches one.
function unmeasured(result: ReturnType<typeof report>) {
  return {...result, verdict: 'SIN_VEREDICTO', why: 'ejecutor local determinista: no mide ningún modelo'};
}

const repoGit = (...args: string[]) => execFileSync('git', ['-C', repo, ...args], {encoding: 'utf8'}).trim();

export async function main(argv: string[], git = repoGit): Promise<Record<string, unknown>> {
  const {values, positionals} = parseArgs({args: argv, allowPositionals: true, options: {
    set: {type: 'string', default: 'calibracion'}, runner: {type: 'string', default: 'falso'}, out: {type: 'string'},
  }});
  const [command] = positionals;
  if (!(values.set! in SEEDS)) throw new Error(`--set is one of ${Object.keys(SEEDS).join(', ')}`);
  const name = values.set as SetName;
  if (command === 'plan') return plan(name);
  if ((command !== 'run' && command !== 'report') || !values.out) throw new Error('usage: plan | run --out <dir> | report --out <dir> --set <name>');
  const out = outside(values.out);
  const set = namedSet(name);
  if (command === 'report') {
    const stored = JSON.parse(readFileSync(join(out, 'run.json'), 'utf8'));
    if (stored.tasksSha256 !== hashOf(set)) throw new Error('--set does not match the tasks of this run');
    // The commit freezes the scorer and the thresholds: an attempt is only scored by the code that ran it.
    if (stored.commit !== git('rev-parse', 'HEAD')) throw new Error(`this run was made at commit ${stored.commit}; check it out`);
    return unmeasured(report(set.cases, readAttempts(out)));
  }

  if (values.runner !== 'falso') throw new Error('--runner is falso: there is no other runner');
  const header = {set: name, runner: values.runner, commit: git('rev-parse', 'HEAD'), node: process.version};
  const done = await execute(set, out, fakeRunner(), header);
  const result = {stopped: done.stopped, ...unmeasured(report(set.cases, done.attempts))};
  writeFileSync(join(out, 'report.json'), JSON.stringify(result, null, 2) + '\n');
  return result;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).then(result => process.stdout.write(JSON.stringify(result, null, 2) + '\n'))
    .catch(error => { process.stderr.write(`${error instanceof Error ? error.message : error}\n`); process.exitCode = 1; });
}
