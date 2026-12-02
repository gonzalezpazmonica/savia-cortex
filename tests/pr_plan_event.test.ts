import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { test, type TestContext } from 'node:test';

// Exercises the `--event` path of scripts/pr_plan.py, the one GitHub Actions runs
// (.github/workflows/pull-request.yml). The `--body-file`/`--base` path is covered elsewhere.

const SOURCE = resolve(import.meta.dirname, '..');
const SUMMARY = '## Qué hace este PR (en lenguaje no técnico)';
const CHANGELOG_MESSAGE = 'Spec, contract, release and runtime changes need a changelog entry';
const env = {...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1',
  GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C'};

type Run = ReturnType<typeof spawnSync>;

function requirePython() {
  const probe = spawnSync('python3', ['--version'], {encoding: 'utf8', env});
  if (probe.error || probe.status !== 0) {
    assert.fail('python3 must be on PATH to test scripts/pr_plan.py --event: '
      + (probe.error?.message ?? probe.stderr));
  }
}

function body() {
  const summary = Array.from({length: 150}, (_, i) => `palabra${i}`).join(' ');
  return [SUMMARY, '', summary, '', '## Verificación', '', 'npm test passed.', '',
    '## Riesgos y reversión', '', 'Revert the commit.', ''].join('\n');
}

// Synthetic history, all local and without network:
//   base ── src     (src/example.ts, no CHANGELOG.md)
//      └─── tests   (tests/example.test.ts only)
function repo(t: TestContext) {
  requirePython();
  const dir = mkdtempSync(join(tmpdir(), 'cortex-pr-plan-event-'));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  const work = join(dir, 'repo');
  mkdirSync(join(work, 'scripts'), {recursive: true});
  for (const script of ['pr_plan.py', 'validate_repo.py']) {
    copyFileSync(join(SOURCE, 'scripts', script), join(work, 'scripts', script));
  }
  function git(...args: string[]) {
    const run = spawnSync('git', ['-c', 'user.name=Cortex Fixture', '-c', 'user.email=fixture@example.invalid',
      '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args],
    {cwd: work, encoding: 'utf8', env});
    assert.ifError(run.error);
    assert.equal(run.status, 0, run.stderr);
    return run.stdout.trim();
  }
  function write(files: Record<string, string>) {
    for (const [name, text] of Object.entries(files)) {
      mkdirSync(dirname(join(work, name)), {recursive: true});
      writeFileSync(join(work, name), text);
    }
  }
  function commit(files: Record<string, string>) {
    write(files);
    git('add', '--all');
    git('commit', '--quiet', '-m', 'synthetic change');
    return git('rev-parse', 'HEAD');
  }
  function eventFile(content: string) {
    const file = join(dir, 'event.json');
    writeFileSync(file, content);
    return file;
  }
  function event(base: string, head: string, prBody: string | null = body()) {
    return eventFile(JSON.stringify({pull_request: {base: {sha: base}, head: {sha: head}, body: prBody}}));
  }
  function preflight(...args: string[]) {
    const run = spawnSync('python3', ['scripts/pr_plan.py', ...args], {cwd: work, encoding: 'utf8', env});
    assert.ifError(run.error);
    return run;
  }
  git('init', '--quiet', '--initial-branch=main');
  const base = commit(Object.fromEntries(['README.md', 'LICENSE', 'ROADMAP.md', 'CHANGELOG.md', 'CONTRIBUTING.md']
    .map(name => [name, `# ${name}\n`])));
  git('switch', '--quiet', '-c', 'src');
  const src = commit({'src/example.ts': 'export const example = 1;\n'});
  git('switch', '--quiet', '-c', 'tests', base);
  const tests = commit({'tests/example.test.ts': 'export {};\n'});
  const checkout = (rev: string) => git('switch', '--quiet', '--detach', rev);
  return {sha: {base, src, tests}, write, checkout, eventFile, event, preflight, dir};
}

function passes(run: Run) {
  assert.equal(run.status, 0, String(run.stderr));
  assert.match(String(run.stdout), /^Cortex PR preflight passed$/m);
}

function fails(run: Run, message: string) {
  const stderr = String(run.stderr);
  assert.doesNotMatch(stderr, /Traceback/, 'expected a controlled failure, got a Python traceback');
  assert.equal(run.status, 1, stderr);
  assert.doesNotMatch(String(run.stdout), /Cortex PR preflight passed/);
  assert.match(stderr, /^PR preflight failed: /);
  assert.ok(stderr.includes(message), stderr);
}

test('an event with real base/head SHAs and a valid body passes even on a dirty worktree', t => {
  const r = repo(t);
  r.checkout(r.sha.tests);
  // The clean-worktree requirement belongs to local preflight only: CI checks the event range.
  r.write({'README.md': '# README.md\n\nlocal edit\n', 'tests/untracked.test.ts': 'export {};\n'});
  passes(r.preflight('--event', r.event(r.sha.base, r.sha.tests)));
});

test('a null event body fails on the heading check, not with a TypeError', t => {
  const r = repo(t);
  r.checkout(r.sha.tests);
  fails(r.preflight('--event', r.event(r.sha.base, r.sha.tests, null)),
    `Start the PR description with ${SUMMARY}`);
});

test('an unreadable or invalid event file fails in a controlled way', t => {
  const r = repo(t);
  fails(r.preflight('--event', r.eventFile('{"pull_request": ')), 'Expecting value');
  fails(r.preflight('--event', join(r.dir, 'missing-event.json')), 'No such file or directory');
});

test('the checked range comes from the event SHAs, not from HEAD', t => {
  const r = repo(t);
  // src/ change without CHANGELOG.md inside base...head fails even though HEAD has no such change.
  r.checkout(r.sha.tests);
  fails(r.preflight('--event', r.event(r.sha.base, r.sha.src)), CHANGELOG_MESSAGE);
  // The same change outside base...head passes even though HEAD carries it.
  r.checkout(r.sha.src);
  passes(r.preflight('--event', r.event(r.sha.base, r.sha.tests)));
  // The event base is honoured too: once the src/ commit is the base, it is outside the range.
  passes(r.preflight('--event', r.event(r.sha.src, r.sha.src)));
  fails(r.preflight('--event', r.event(r.sha.base, r.sha.src)), CHANGELOG_MESSAGE);
});

test('--event and --body-file are mutually exclusive', t => {
  const r = repo(t);
  r.checkout(r.sha.tests);
  const bodyFile = join(r.dir, 'body.md');
  writeFileSync(bodyFile, body());
  const run = r.preflight('--event', r.event(r.sha.base, r.sha.tests), '--body-file', bodyFile,
    '--base', r.sha.base);
  assert.equal(run.status, 2, String(run.stderr));
  assert.doesNotMatch(String(run.stdout), /Cortex PR preflight passed/);
  assert.match(String(run.stderr), /argument --body-file: not allowed with argument --event/);
});
