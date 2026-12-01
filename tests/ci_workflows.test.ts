import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

// The runtime suite must run in CI on its own job. When `npm test` shared a job
// with the PR preflight, a description failure stopped the job before the tests
// and 46 PRs merged evidence that CI had never executed.

const FLOOR = '22.16.0';
const WORKFLOWS = ['.github/workflows/pull-request.yml', '.github/workflows/default-branch.yml'];

function jobs(path: string): Map<string, string> {
  const text = readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
  const body = text.split(/^jobs:\n/m)[1];
  assert.ok(body, `${path} has no jobs`);
  const found = new Map<string, string>();
  for (const chunk of body.split(/^(?=  [A-Za-z0-9_-]+:\s*$)/m)) {
    const name = chunk.match(/^  ([A-Za-z0-9_-]+):/)?.[1];
    if (name) found.set(name, chunk);
  }
  return found;
}

for (const path of WORKFLOWS) {
  test(`${path} runs the full suite in a job that nothing else can stop`, () => {
    const runners = [...jobs(path)].filter(([, job]) => /^\s+run: npm test\s*$/m.test(job));
    assert.equal(runners.length, 1, 'exactly one job runs npm test');
    const [name, job] = runners[0];
    const runs = [...job.matchAll(/^\s+run: (.+)$/gm)].map(match => match[1].trim());
    assert.deepEqual(runs, ['npm ci --ignore-scripts --no-audit --no-fund', 'npm test'],
      `${name} must only install and test`);
    assert.doesNotMatch(job, /^\s+needs:/m, `${name} must not wait on another job`);
    assert.doesNotMatch(job, /continue-on-error|\|\| true/, `${name} must not hide failures`);
    assert.match(job, new RegExp(`'${FLOOR.replaceAll('.', '\\.')}'`), `${name} must test the Node floor ${FLOOR}`);
  });

  test(`${path} pins every action by commit SHA`, () => {
    const text = readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
    const uses = [...text.matchAll(/^\s+(?:- )?uses: (\S+)/gm)].map(match => match[1]);
    assert.ok(uses.length > 0);
    for (const ref of uses) assert.match(ref, /@[0-9a-f]{40}$/, ref);
  });
}
