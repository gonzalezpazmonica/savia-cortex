import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

// The runtime suite must run in CI on its own job. When `npm test` shared a job
// with the PR preflight, a preflight failure stopped the job before the tests ran.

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

for (const path of WORKFLOWS) {
  test(`${path} runs the full suite in a job that nothing else can stop`, () => {
    const runners = [...jobs(path)].filter(([, job]) => /\bnpm test\b/.test(job));
    assert.equal(runners.length, 1, 'exactly one job runs npm test');
    const [name, job] = runners[0];
    assert.doesNotMatch(job, /^\s+(?:- )?run:\s*[|>]/m, `${name} must use one-line run steps`);
    const runs = [...job.matchAll(/^\s+(?:- )?run: (.+)$/gm)].map(match => match[1].trim());
    assert.deepEqual(runs, [FLOOR_STEP.slice('run: '.length), 'npm ci --ignore-scripts --no-audit --no-fund', 'npm test'],
      `${name} must only read the floor, install and test`);
    assert.doesNotMatch(job, /^\s+(?:- )?needs:/m, `${name} must not wait on another job`);
    assert.doesNotMatch(job, /^\s+(?:- )?if:/m, `${name} must not skip the job or a step`);
    assert.doesNotMatch(job, /continue-on-error|\|\| true/, `${name} must not hide failures`);
  });

  test(`${path} tests the engines.node floor and the pinned reference`, () => {
    const [, job] = [...jobs(path)].find(([, body]) => /\bnpm test\b/.test(body)) ?? [];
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
