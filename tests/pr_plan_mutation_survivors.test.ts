import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { test, type TestContext } from 'node:test';

// Each test kills a named survivor of the mutation audit of scripts/pr_plan.py
// (docs/research/pr-plan-mutation-audit.md). All repositories are synthetic and local.

const SOURCE = resolve(import.meta.dirname, '..');
const SUMMARY = '## Qué hace este PR (en lenguaje no técnico)';
const CHANGELOG_MESSAGE = 'Spec, contract, release and runtime changes need a changelog entry';
const env = {...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1',
  GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C'};

type Run = ReturnType<typeof spawnSync>;

function python() {
  const probe = spawnSync('python3', ['-c', 'import sys; print(sys.executable)'], {encoding: 'utf8', env});
  if (probe.error || probe.status !== 0) {
    assert.fail('python3 must be on PATH to test scripts/pr_plan.py: ' + (probe.error?.message ?? probe.stderr));
  }
  return probe.stdout.trim();
}

function words(count: number, perLine = count) {
  const all = Array.from({length: count}, (_, i) => `palabra${i}`);
  const lines = [];
  for (let i = 0; i < all.length; i += perLine) lines.push(all.slice(i, i + perLine).join(' '));
  return lines.join('\n');
}

function body({summary = words(150), first = SUMMARY, verification = '## Verificación'} = {}) {
  return [first, '', summary, '', verification, '', 'npm test passed.', '',
    '## Riesgos y reversión', '', 'Revert the commit.', ''].join('\n');
}

function repo(t: TestContext) {
  const interpreter = python();
  const dir = mkdtempSync(join(tmpdir(), 'cortex-pr-plan-survivors-'));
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
  function run(args: string[], extraEnv: Record<string, string> = {}) {
    const result = spawnSync(interpreter, ['scripts/pr_plan.py', ...args],
      {cwd: work, encoding: 'utf8', env: {...env, ...extraEnv}});
    assert.ifError(result.error);
    return result;
  }
  function preflight(text = body(), base = 'base', extraEnv: Record<string, string> = {}) {
    const file = join(dir, 'body.md');
    writeFileSync(file, text);
    return run(['--body-file', file, '--base', base], extraEnv);
  }
  git('init', '--quiet', '--initial-branch=main');
  commit(Object.fromEntries(['README.md', 'LICENSE', 'ROADMAP.md', 'CHANGELOG.md', 'CONTRIBUTING.md']
    .map(name => [name, `# ${name}\n`])));
  git('tag', 'base');
  return {dir, git, write, commit, run, preflight};
}

function passes(run: Run) {
  assert.equal(run.status, 0, String(run.stderr));
  assert.match(String(run.stdout), /^Cortex PR preflight passed$/m);
}

function fails(run: Run, message: string | RegExp, status = 1) {
  const stderr = String(run.stderr);
  assert.doesNotMatch(stderr, /Traceback/, 'expected a controlled failure, got a Python traceback');
  assert.equal(run.status, status, stderr);
  assert.doesNotMatch(String(run.stdout), /Cortex PR preflight passed/);
  if (status === 1) assert.match(stderr, /^PR preflight failed: /);
  if (typeof message === 'string') assert.ok(stderr.includes(message), stderr);
  else assert.match(stderr, message);
}

test('M02: running without --event or --body-file is an argparse usage error', t => {
  const r = repo(t);
  fails(r.run([]), 'one of the arguments --event --body-file is required', 2);
});

test('M04, M05: --body-file without --base is a usage error (exit 2), not a traceback', t => {
  const r = repo(t);
  const file = join(r.dir, 'body.md');
  writeFileSync(file, body());
  fails(r.run(['--body-file', file]), '--body-file requires --base', 2);
});

test('M07, M09: modified and staged tracked files make the local worktree dirty', t => {
  const r = repo(t);
  r.commit({'tests/example.test.ts': 'export {};\n'});
  r.write({'README.md': '# README.md\n\nunstaged edit\n'});
  fails(r.preflight(), 'Local preflight requires a clean worktree');
  r.git('add', 'README.md');
  fails(r.preflight(), 'Local preflight requires a clean worktree');
});

test('M13, M14: a base that conflicts with HEAD fails git merge-tree', t => {
  const r = repo(t);
  r.git('switch', '--quiet', '-c', 'side');
  r.commit({'README.md': '# README.md\n\nside wording\n'});
  r.git('switch', '--quiet', 'main');
  r.commit({'README.md': '# README.md\n\nhead wording\n'});
  fails(r.preflight(body(), 'side'), /'git', 'merge-tree', '--write-tree', '[0-9a-f]{40}', '[0-9a-f]{40}'/);
});

test('M16: changed files come from base...head, so base-only runtime changes are ignored', t => {
  const r = repo(t);
  r.git('switch', '--quiet', '-c', 'side');
  r.commit({'src/example.ts': 'export const example = 1;\n'});
  r.git('switch', '--quiet', 'main');
  r.commit({'tests/example.test.ts': 'export {};\n'});
  passes(r.preflight(body(), 'side'));
});

test('M18: a runtime path with non-ASCII characters still needs CHANGELOG.md', t => {
  const r = repo(t);
  r.commit({'src/año.ts': 'export const year = 1;\n'});
  fails(r.preflight(), CHANGELOG_MESSAGE);
});

test('M20, M21: contract and release changes need CHANGELOG.md', t => {
  for (const path of ['docs/contracts/example.md', 'docs/releases/example.md']) {
    const without = repo(t);
    without.commit({[path]: '# Example\n'});
    fails(without.preflight(), CHANGELOG_MESSAGE);
    const withLog = repo(t);
    withLog.commit({[path]: '# Example\n', 'CHANGELOG.md': '# CHANGELOG.md\n\n- synthetic entry\n'});
    passes(withLog.preflight());
  }
});

test('M23: release paths are prefixes of the repository path, not substrings', t => {
  const r = repo(t);
  r.commit({'tests/src/example.ts': 'export {};\n', 'tests/fixtures/docs/specs/example.md': '# Example\n'});
  passes(r.preflight());
});

test('M27: only the root CHANGELOG.md satisfies the changelog requirement', t => {
  const r = repo(t);
  r.commit({'src/example.ts': 'export const example = 1;\n', 'docs/CHANGELOG.md': '# Elsewhere\n'});
  fails(r.preflight(), CHANGELOG_MESSAGE);
});

test('M28: surrounding blank lines and spaces in the description are ignored', t => {
  const r = repo(t);
  r.commit({'tests/example.test.ts': 'export {};\n'});
  passes(r.preflight(`\n\n  \n${body()}\n   \n`));
});

test('M30: the first line must equal the plain-language heading, not just start with it', t => {
  const r = repo(t);
  r.commit({'tests/example.test.ts': 'export {};\n'});
  fails(r.preflight(body({first: `${SUMMARY} y más`})), `Start the PR description with ${SUMMARY}`);
});

test('M35: summary words are counted across line breaks', t => {
  const r = repo(t);
  r.commit({'tests/example.test.ts': 'export {};\n'});
  passes(r.preflight(body({summary: words(100, 10)})));
});

test('M38: a heading that only starts with Verificación does not count', t => {
  const r = repo(t);
  r.commit({'tests/example.test.ts': 'export {};\n'});
  fails(r.preflight(body({verification: '## Verificación pendiente'})), 'Add a nonempty section named Verificación');
});

test('M40: the summary block cannot stand in for a required section', t => {
  const r = repo(t);
  r.commit({'tests/example.test.ts': 'export {};\n'});
  const text = [SUMMARY, 'Verificación', words(150), '', '## Riesgos y reversión', '', 'Revert the commit.', '']
    .join('\n');
  fails(r.preflight(text), 'Add a nonempty section named Verificación');
});

test('M41, M42: a failing scripts/validate_repo.py fails the preflight', t => {
  const r = repo(t);
  r.commit({'tests/notes.md': 'See [the missing note](missing.md).\n'});
  const run = r.preflight();
  fails(run, /scripts\/validate_repo\.py'\]' returned non-zero exit status 1/);
  assert.match(String(run.stdout), /unresolved local link tests\/missing\.md/);
});

test('M43: scripts/validate_repo.py runs with the interpreter running the preflight', t => {
  const r = repo(t);
  r.commit({'tests/example.test.ts': 'export {};\n'});
  const fake = join(r.dir, 'fake-bin');
  mkdirSync(fake);
  writeFileSync(join(fake, 'python3'), '#!/bin/sh\necho "fake python3 on PATH" >&2\nexit 3\n', {mode: 0o755});
  passes(r.preflight(body(), 'base', {PATH: `${fake}:${process.env.PATH}`}));
});
