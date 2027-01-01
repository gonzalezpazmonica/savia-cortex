// The suite of `npm test`, split into jobs that run side by side (docs/specs/test-deadlines.md).
//   run I/N [--report FILE]        runs part I of N as `npm test` would, and writes what each file ran
//   check [DIR|FILE] [--runtimes K]  fails if a test file is in no job or in two, or, given the reports of
//                                  the jobs, if what they ran does not add up to the whole suite
// The files are the ones on disk: a new test file enters a job by itself.
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export type Report = {runtime: string; shard: number; shards: number; exit: number; total: number; failed: number;
  files: Record<string, number>};

const GLOB = 'tests/*.test.ts';
// Every `node --test` of the suite loads it: it keeps the run out of the state of whoever runs it.
const PRELOAD = '--import ./tests/support/state_dir.ts';
export function testFiles(root: string): string[] {
  return readdirSync(join(root, 'tests'), {recursive: true, encoding: 'utf8'})
    .filter(name => /\.test\.[cm]?[jt]s$/.test(name)).map(name => `tests/${name}`).sort();
}

// In name order, one file to each job in turn. The same files give the same parts, and there is no table to
// keep: with what each file took on 2026-12-30, turns even out the jobs as well as a table of times did.
export function partition(files: string[], count: number): string[][] {
  const sorted = files.toSorted();
  return Array.from({length: count}, (_, job) => sorted.filter((_, i) => i % count === job));
}

// What `npm test` would not run: it takes the files directly under tests/.
const outsideNpmTest = (files: string[]) => files.filter(file => !/^tests\/[^/]+\.test\.ts$/.test(file))
  .map(file => `${file}: npm test does not run it (${GLOB})`);

export function verify(files: string[], reports: Report[], runtimes: number): string[] {
  const problems = outsideNpmTest(files);
  const byRuntime = Map.groupBy(reports, report => report.runtime);
  if (byRuntime.size !== runtimes) problems.push(`${byRuntime.size} runtime(s) reported, ${runtimes} expected`);
  const counts = new Map<string, [string, number][]>();
  for (const [runtime, group] of byRuntime) {
    const shards = Math.max(...group.map(report => report.shards));
    for (let shard = 1; shard <= shards; shard++) {
      if (!group.some(report => report.shard === shard)) problems.push(`job ${shard} of ${shards} (${runtime}): no report`);
    }
    const seen = new Map<string, number>();
    for (const report of group) {
      const job = `job ${report.shard} of ${report.shards} (${runtime})`;
      const sum = Object.values(report.files).reduce((a, b) => a + b, 0);
      if (report.exit !== 0 || report.failed !== 0) problems.push(`${job}: failed`);
      if (sum !== report.total) problems.push(`${job}: its files count ${sum} tests and the runner counts ${report.total}`);
      for (const [file, tests] of Object.entries(report.files)) {
        seen.set(file, (seen.get(file) ?? 0) + 1);
        counts.set(file, [...counts.get(file) ?? [], [runtime, tests]]);
        if (!files.includes(file)) problems.push(`${file}: reported by ${job} and not a test file`);
      }
    }
    for (const file of files) {
      const times = seen.get(file) ?? 0;
      if (times !== 1) problems.push(`${file}: run by ${times === 0 ? 'no job' : `${times} jobs`} (${runtime})`);
    }
  }
  // The versions of Node run the same suite: a test that one of them does not register is a test lost.
  for (const [file, [[first, tests], ...others]] of counts) {
    for (const [runtime, other] of others) {
      if (other !== tests) problems.push(`${file}: ${other} tests with ${runtime} and ${tests} with ${first}`);
    }
  }
  return problems;
}

function run(root: string, shard: number, shards: number, reportPath: string | undefined): number {
  const script = (JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as {scripts: {test: string}}).scripts.test;
  const [node, ...args] = script.split(' ');
  if (node !== 'node' || args.pop() !== GLOB || !script.includes(PRELOAD)) {
    throw new Error(`the test script of package.json must be node, ${PRELOAD} and ${GLOB}`);
  }
  const files = partition(testFiles(root), shards)[shard - 1];
  const dir = mkdtempSync(join(tmpdir(), 'cortex-shard-'));
  const counted = join(dir, 'counted.json');
  const reporter = pathToFileURL(join(import.meta.dirname, 'test_shard_reporter.mjs')).href;
  console.log(`# job ${shard} of ${shards}: ${files.length} test files`);
  const result = spawnSync(process.execPath, [...args,
    `--test-reporter=${process.stdout.isTTY ? 'spec' : 'tap'}`, '--test-reporter-destination=stdout',
    `--test-reporter=${reporter}`, `--test-reporter-destination=${counted}`, ...files], {cwd: root, stdio: 'inherit'});
  const exit = result.status ?? 1;
  if (reportPath) {
    const {files: ran, totals} = JSON.parse(readFileSync(counted, 'utf8')) as
      {files: Record<string, number>; totals: {tests: number; fail: number; cancelled: number}};
    const relative = Object.entries(ran).map(([file, tests]) => [file.slice(resolve(root).length + 1), tests]);
    const report: Report = {runtime: process.version, shard, shards, exit, total: totals.tests,
      failed: totals.fail + totals.cancelled, files: Object.fromEntries(relative.sort())};
    mkdirSync(dirname(resolve(reportPath)), {recursive: true});
    writeFileSync(reportPath, JSON.stringify(report, null, 1) + '\n');
  }
  rmSync(dir, {recursive: true, force: true});
  return exit;
}

function check(root: string, from: string | undefined, runtimes: number): number {
  const files = testFiles(root);
  let reports: Report[] = [];
  if (from) {
    const paths = statSync(from).isDirectory()
      ? readdirSync(from, {recursive: true, encoding: 'utf8'}).filter(name => name.endsWith('.json')).map(name => join(from, name))
      : [from];
    reports = paths.map(path => JSON.parse(readFileSync(path, 'utf8')) as Report);
  }
  const problems = from ? verify(files, reports, runtimes) : outsideNpmTest(files);
  if (problems.length > 0) {
    console.error(problems.join('\n'));
    return 1;
  }
  const totals = new Map(reports.map(report => [report.runtime, 0]));
  for (const report of reports) totals.set(report.runtime, totals.get(report.runtime)! + report.total);
  console.log(`${files.length} test files, each in one job` +
    [...totals].map(([runtime, total]) => `; ${runtime}: ${total} tests`).join(''));
  return 0;
}

function main(argv: string[]): number {
  const usage = 'usage: test_shards.ts run I/N [--report FILE] | check [DIR|FILE] [--runtimes K]';
  const [command, ...rest] = argv;
  const option = (name: string) => {
    const at = rest.indexOf(name);
    return at < 0 ? undefined : rest.splice(at, 2)[1];
  };
  const root = process.cwd();
  if (command === 'run') {
    const report = option('--report');
    const [shard, shards] = /^([1-9]\d*)\/([1-9]\d*)$/.exec(rest[0] ?? '')?.slice(1).map(Number) ?? [];
    if (rest.length === 1 && shard <= shards) return run(root, shard, shards, report);
  } else if (command === 'check') {
    const runtimes = Number(option('--runtimes') ?? '1');
    if (rest.length <= 1 && Number.isInteger(runtimes) && runtimes > 0) return check(root, rest[0], runtimes);
  }
  console.error(usage);
  return 2;
}

if (import.meta.main ?? pathToFileURL(resolve(process.argv[1] ?? '')).href === import.meta.url) {
  process.exitCode = main(process.argv.slice(2));
}
