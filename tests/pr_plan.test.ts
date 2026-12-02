import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { test, type TestContext } from 'node:test';

const SOURCE = resolve(import.meta.dirname, '..');
const SUMMARY = '## Qué hace este PR (en lenguaje no técnico)';
const env = {...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1',
  GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C'};

function requirePython() {
  const probe = spawnSync('python3', ['--version'], {encoding: 'utf8', env});
  if (probe.error || probe.status !== 0) {
    assert.fail('python3 must be on PATH to test scripts/pr_plan.py: '
      + (probe.error?.message ?? probe.stderr));
  }
}

function words(count: number) {
  return Array.from({length: count}, (_, i) => `palabra${i}`).join(' ');
}

function body({summary = words(150), first = SUMMARY, verification = 'npm test passed.',
  risks = 'Revert the commit.', omit = ''} = {}) {
  const sections = [['Verificación', verification], ['Riesgos y reversión', risks]]
    .filter(([heading]) => heading !== omit)
    .map(([heading, text]) => `## ${heading}\n\n${text}\n`);
  return [first, '', summary, '', ...sections].join('\n');
}

function repo(t: TestContext) {
  requirePython();
  const dir = mkdtempSync(join(tmpdir(), 'cortex-pr-plan-'));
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
    git('commit', '--quiet', '--allow-empty', '-m', 'synthetic change');
  }
  function preflight(text = body()) {
    const file = join(dir, 'body.md');
    writeFileSync(file, text);
    const run = spawnSync('python3', ['scripts/pr_plan.py', '--body-file', file, '--base', 'base'],
      {cwd: work, encoding: 'utf8', env});
    assert.ifError(run.error);
    return run;
  }
  git('init', '--quiet', '--initial-branch=main');
  commit(Object.fromEntries(['README.md', 'LICENSE', 'ROADMAP.md', 'CHANGELOG.md', 'CONTRIBUTING.md']
    .map(name => [name, `# ${name}\n`])));
  git('tag', 'base');
  return {write, commit, preflight};
}

function passes(run: ReturnType<typeof spawnSync>) {
  assert.equal(run.status, 0, String(run.stderr));
  assert.match(String(run.stdout), /^Cortex PR preflight passed$/m);
}

function fails(run: ReturnType<typeof spawnSync>, message: string | RegExp) {
  assert.equal(run.status, 1, String(run.stdout));
  assert.doesNotMatch(String(run.stdout), /Cortex PR preflight passed/);
  const stderr = String(run.stderr);
  assert.match(stderr, /^PR preflight failed: /);
  if (typeof message === 'string') assert.ok(stderr.includes(message), stderr);
  else assert.match(stderr, message);
}

test('a well-formed description passes at both word-count bounds', t => {
  const r = repo(t);
  r.commit({'tests/example.test.ts': 'export {};\n'});
  passes(r.preflight());
  passes(r.preflight(body({summary: words(100)})));
  passes(r.preflight(body({summary: words(400)})));
});

test('the description must start with the plain-language heading', t => {
  const r = repo(t);
  r.commit({'tests/example.test.ts': 'export {};\n'});
  fails(r.preflight(body({first: '## Summary'})), `Start the PR description with ${SUMMARY}`);
  fails(r.preflight(`Intro\n${body()}`), `Start the PR description with ${SUMMARY}`);
});

test('the summary must contain 100 to 400 words', t => {
  const r = repo(t);
  r.commit({'tests/example.test.ts': 'export {};\n'});
  for (const count of [99, 401]) {
    fails(r.preflight(body({summary: words(count)})), 'The plain-language summary must contain 100–400 words');
  }
});

test('Verificación and Riesgos y reversión must both be present and nonempty', t => {
  const r = repo(t);
  r.commit({'tests/example.test.ts': 'export {};\n'});
  for (const heading of ['Verificación', 'Riesgos y reversión']) {
    const message = `Add a nonempty section named ${heading}`;
    fails(r.preflight(body({omit: heading})), message);
    const empty = heading === 'Verificación' ? {verification: ' '} : {risks: ' '};
    fails(r.preflight(body(empty)), message);
  }
});

test('runtime and spec changes need CHANGELOG.md, test-only changes do not', t => {
  const message = 'Spec, contract, release and runtime changes need a changelog entry';
  for (const path of ['src/example.ts', 'docs/specs/SC-999.md']) {
    const without = repo(t);
    without.commit({[path]: 'synthetic\n'});
    fails(without.preflight(), message);
    const withLog = repo(t);
    withLog.commit({[path]: 'synthetic\n', 'CHANGELOG.md': '# CHANGELOG.md\n\n- synthetic entry\n'});
    passes(withLog.preflight());
  }
  const testsOnly = repo(t);
  testsOnly.commit({'tests/example.test.ts': 'export {};\n'});
  passes(testsOnly.preflight());
});

test('local preflight refuses a dirty worktree', t => {
  const r = repo(t);
  r.commit({'tests/example.test.ts': 'export {};\n'});
  r.write({'tests/untracked.test.ts': 'export {};\n'});
  fails(r.preflight(), 'Local preflight requires a clean worktree');
});

test('whitespace errors in the diff fail git diff --check', t => {
  const r = repo(t);
  r.commit({'tests/example.test.ts': 'export {}; \n'});
  fails(r.preflight(), /'git', 'diff', '--check', '[0-9a-f]{40}\.\.\.[0-9a-f]{40}'/);
});
