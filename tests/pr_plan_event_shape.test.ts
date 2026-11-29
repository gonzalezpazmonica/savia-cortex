import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test, type TestContext } from 'node:test';

// A GitHub event file without a usable pull_request must fail like every other
// preflight error ("PR preflight failed: ..."), never with a Python traceback,
// and without echoing the event content or host paths.

const SOURCE = resolve(import.meta.dirname, '..');
const SHAPE_MESSAGE = 'Event has no pull_request with base/head SHAs';
const MARKER = 'synthetic-event-marker';
const env = {...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1',
  GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C'};

function requirePython() {
  const probe = spawnSync('python3', ['--version'], {encoding: 'utf8', env});
  if (probe.error || probe.status !== 0) {
    assert.fail('python3 must be on PATH to test scripts/pr_plan.py --event: '
      + (probe.error?.message ?? probe.stderr));
  }
}

function repo(t: TestContext) {
  requirePython();
  const dir = mkdtempSync(join(tmpdir(), 'cortex-pr-plan-event-shape-'));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  const work = join(dir, 'repo');
  mkdirSync(join(work, 'scripts'), {recursive: true});
  for (const script of ['pr_plan.py', 'validate_repo.py']) {
    copyFileSync(join(SOURCE, 'scripts', script), join(work, 'scripts', script));
  }
  const init = spawnSync('git', ['init', '--quiet', '--initial-branch=main'], {cwd: work, encoding: 'utf8', env});
  assert.ifError(init.error);
  assert.equal(init.status, 0, init.stderr);
  function preflightWithEvent(content: string) {
    const file = join(dir, 'event.json');
    writeFileSync(file, content);
    const run = spawnSync('python3', ['scripts/pr_plan.py', '--event', file], {cwd: work, encoding: 'utf8', env});
    assert.ifError(run.error);
    return {run, file};
  }
  return {preflightWithEvent};
}

const INVALID_EVENTS: Record<string, unknown> = {
  'an event without pull_request': {action: MARKER},
  'an event with a null pull_request': {pull_request: null, action: MARKER},
  'an event whose JSON is not an object': [MARKER],
  'an event whose base and head lack a sha': {pull_request: {base: {ref: MARKER}, head: {ref: MARKER}, body: MARKER}},
  'an event whose base sha is not a string': {pull_request: {base: {sha: 7}, head: {sha: MARKER}, body: null}},
  'an event whose head is not an object': {pull_request: {base: {sha: MARKER}, head: MARKER, body: null}},
};

for (const [name, event] of Object.entries(INVALID_EVENTS)) {
  test(`${name} fails in a controlled way without echoing it`, t => {
    const {run, file} = repo(t).preflightWithEvent(JSON.stringify(event));
    const stderr = String(run.stderr);
    assert.doesNotMatch(stderr, /Traceback/, 'expected a controlled failure, got a Python traceback');
    assert.equal(run.status, 1, stderr);
    assert.doesNotMatch(String(run.stdout), /Cortex PR preflight passed/);
    assert.match(stderr, /^PR preflight failed: /);
    assert.ok(stderr.includes(SHAPE_MESSAGE), stderr);
    assert.ok(!stderr.includes(MARKER), 'the failure must not echo the event content');
    assert.ok(!stderr.includes(file), 'the failure must not echo host paths');
  });
}
