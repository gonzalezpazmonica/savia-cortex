import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

// The runtime suite must run in CI on jobs of its own. When `npm test` shared a job
// with the PR preflight, a preflight failure stopped the job before the tests ran. It is split into
// parts that run side by side (scripts/test_shards.ts), and another job checks that nothing was lost.

const WORKFLOWS = ['.github/workflows/pull-request.yml', '.github/workflows/default-branch.yml'];
const REFERENCE = '22.23.3';
// The floor is not a literal here: CI must read it from `engines.node`, so the
// declared minimum and the tested minimum cannot drift apart.
const FLOOR_STEP = String.raw`run: jq -re '"version=" + (.engines.node | capture("^>=(?<v>[0-9]+\\.[0-9]+\\.[0-9]+)$").v)' package.json >> "$GITHUB_OUTPUT"`;

function read(path: string): string {
  return readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
}

function jobs(path: string): Map<string, string> {
  const body = read(path).split(/^jobs:\n/m)[1];
  assert.ok(body, `${path} has no jobs`);
  const found = new Map<string, string>();
  for (const chunk of body.split(/^(?=  [A-Za-z0-9_-]+:\s*$)/m)) {
    const name = chunk.match(/^  ([A-Za-z0-9_-]+):/)?.[1];
    if (name) found.set(name, chunk);
  }
  return found;
}

test('package.json declares the Node floor as >=X.Y.Z, the form CI extracts', () => {
  const engines = JSON.parse(read('package.json')).engines?.node;
  assert.match(engines, /^>=\d+\.\d+\.\d+$/);
});

const suite = (path: string) => [...jobs(path)].filter(([, job]) => /\bnpm (?:test\b|run test:shard )/.test(job));
const runs = (job: string) => [...job.matchAll(/^\s+(?:- )?run: (.+)$/gm)].map(match => match[1].trim());

for (const path of WORKFLOWS) {
  test(`${path} runs the full suite, in parts, in a job that nothing else can stop`, () => {
    const runners = suite(path);
    assert.equal(runners.length, 1, 'exactly one job runs the suite');
    const [name, job] = runners[0];
    assert.doesNotMatch(job, /^\s+(?:- )?run:\s*[|>]/m, `${name} must use one-line run steps`);
    const parts = /^\s+shard: \[([\d, ]+)\]$/m.exec(job)?.[1].split(', ').map(Number) ?? [];
    assert.ok(parts.length > 1, `${name} runs in parts`);
    assert.deepEqual(parts, parts.map((_, i) => i + 1), 'every part, from the first to the last');
    assert.deepEqual(runs(job), [FLOOR_STEP.slice('run: '.length), 'npm ci --ignore-scripts --no-audit --no-fund',
      `npm run test:shard -- \${{ matrix.shard }}/${parts.length} --report shard-report.json`],
    `${name} must only read the floor, install and test`);
    assert.doesNotMatch(job, /^\s+(?:- )?needs:/m, `${name} must not wait on another job`);
    assert.doesNotMatch(job, /^\s+(?:- )?if:/m, `${name} must not skip the job or a step`);
    assert.doesNotMatch(job, /^\s+(?:exclude|include):/m, `${name} must run every part with every runtime`);
    assert.doesNotMatch(job, /continue-on-error|\|\| true/, `${name} must not hide failures`);
    assert.match(job, /^\s+name: shard-\$\{\{ matrix\.runtime \}\}-\$\{\{ matrix\.shard \}\}\n\s+path: shard-report\.json$/m,
      'what ran is kept for the check');
  });

  // The limit of a job only cuts a hang (docs/specs/test-deadlines.md): a part takes about half of it at most.
  test(`${path} cuts a job of the suite at 30 minutes at most`, () => {
    for (const [name, job] of suite(path)) {
      const minutes = Number(/^\s+timeout-minutes: (\d+)$/m.exec(job)?.[1]);
      assert.ok(minutes > 0 && minutes <= 30, `${name}: ${minutes}`);
    }
  });

  test(`${path} fails if a test file or a test was lost among the parts`, () => {
    const [[suiteName]] = suite(path);
    const checks = [...jobs(path)].filter(([, job]) => job.includes('test:shards-check'));
    assert.equal(checks.length, 1, 'exactly one job checks the parts');
    const [name, job] = checks[0];
    assert.match(job, new RegExp(`^    needs: ${suiteName}$`, 'm'));
    // Also when a part fails: a job that is skipped is not a red one.
    assert.match(job, /^    if: always\(\)$/m);
    assert.match(job, /^\s+pattern: shard-\*\n\s+path: shards$/m);
    assert.deepEqual(runs(job), ['npm run test:shards-check -- shards --runtimes 2'], name);
    assert.doesNotMatch(job, /^\s+- if:|^\s{8}if:|continue-on-error|\|\| true/m);
  });

  test(`${path} tests the engines.node floor and the pinned reference`, () => {
    const [, job] = suite(path)[0] ?? [];
    assert.ok(job);
    assert.match(job, /^\s+runtime: \[floor, reference\]$/m);
    assert.match(job, /^\s+id: floor$/m);
    assert.ok(job.includes(FLOOR_STEP), 'floor step reads engines.node from package.json');
    assert.ok(job.includes(`node-version: \${{ matrix.runtime == 'floor' && steps.floor.outputs.version || '${REFERENCE}' }}`),
      'setup-node uses the extracted floor or the pinned reference');
    assert.doesNotMatch(job, /verified floor/, 'no floor claim that engines.node does not back');
  });

  test(`${path} pins every action by commit SHA`, () => {
    const uses = [...read(path).matchAll(/^\s+(?:- )?uses: (\S+)/gm)].map(match => match[1]);
    assert.ok(uses.length > 0);
    for (const ref of uses) assert.match(ref, /@[0-9a-f]{40}$/, ref);
  });
}
