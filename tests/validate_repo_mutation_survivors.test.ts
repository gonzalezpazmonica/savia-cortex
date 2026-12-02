// Tests that kill the surviving mutants of scripts/validate_repo.py listed in
// docs/research/validate-repo-mutation-audit.md. Each test names its mutant.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test, type TestContext } from 'node:test';

const validator = join(import.meta.dirname, '..', 'scripts', 'validate_repo.py');
const success = 'Repository structure, links, JSON, Python syntax and credential signatures checked.';
const required = ['README.md', 'LICENSE', 'ROADMAP.md', 'CHANGELOG.md', 'CONTRIBUTING.md'];
const gitEnv = {...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1'};
const credential = ': potential credential signature';

function git(dir: string, ...args: string[]) {
  const run = spawnSync('git', ['-C', dir, ...args], {encoding: 'utf8', env: gitEnv});
  assert.ifError(run.error);
  assert.equal(run.status, 0, run.stderr);
}

// Throwaway git repository: required files (minus `omit`) plus `files`, all
// staged with `git add -A`, validated by a copy of scripts/validate_repo.py.
function validate(t: TestContext, files: Record<string, string | Buffer>,
  options: {omit?: string[]; prepare?: (dir: string) => void} = {}) {
  const parent = mkdtempSync(join(tmpdir(), 'cortex-validate-survivors-'));
  t.after(() => rmSync(parent, {recursive: true, force: true}));
  const dir = join(parent, 'repo');
  mkdirSync(join(dir, 'scripts'), {recursive: true});
  git(dir, 'init', '-q');
  copyFileSync(validator, join(dir, 'scripts', 'validate_repo.py'));
  const all: Record<string, string | Buffer> = {};
  for (const name of required) if (!options.omit?.includes(name)) all[name] = '# ' + name + '\n';
  Object.assign(all, files);
  for (const [name, content] of Object.entries(all)) {
    mkdirSync(dirname(join(dir, name)), {recursive: true});
    writeFileSync(join(dir, name), content);
  }
  options.prepare?.(dir);
  git(dir, 'add', '-A');
  const run = spawnSync('python3', ['-I', join(dir, 'scripts', 'validate_repo.py')],
    {encoding: 'utf8', env: gitEnv});
  assert.ifError(run.error);
  assert.equal(run.stderr, '');
  return run;
}

function errorsOf(run: ReturnType<typeof validate>) {
  assert.equal(run.status, 1, run.stdout);
  const [header, ...lines] = run.stdout.trimEnd().split('\n');
  assert.equal(header, 'Repository validation failed:');
  return lines;
}

function assertErrors(run: ReturnType<typeof validate>, expected: string[]) {
  assert.deepEqual(errorsOf(run), expected.map(error => '- ' + error));
}

function assertPasses(run: ReturnType<typeof validate>) {
  assert.equal(run.status, 0, run.stdout);
  assert.equal(run.stdout, success + '\n');
}

test('M02: scalar and null top-level schema values are rejected, not only arrays', t => {
  const run = validate(t, {'schemas/num.json': '1\n', 'schemas/str.json': '"x"\n', 'schemas/nil.json': 'null\n'});
  assertErrors(run, ['nil', 'num', 'str'].map(name =>
    'schemas/' + name + '.json: top-level JSON value must be an object'));
});

test('M03: an undecodable schema is reported as an error, not a traceback', t => {
  const lines = errorsOf(validate(t, {'schemas/bad.json': Buffer.from([0xff, 0x7b, 0x7d])}));
  assert.equal(lines.length, 2);
  assert.match(lines[0], /^- schemas\/bad\.json: 'utf-8' codec can't decode byte 0xff/);
  assert.equal(lines[1], '- schemas/bad.json: validation failed (UnicodeDecodeError)');
});

test('M05: every one of the five required files is required', t => {
  assertErrors(validate(t, {'other.md': '# other\n'}, {omit: required}),
    [...required].sort().map(name => name + ': missing required file'));
});

test('M06: a required file present on disk but not tracked by git is missing', t => {
  const run = validate(t, {'.gitignore': 'README.md\n'});
  assertErrors(run, ['README.md: missing required file']);
});

test('M08: an unlabelled PKCS#8 private key header is a credential signature', t => {
  const key = ['-----BEGIN', 'PRIVATE', 'KEY-----'].join(' ');
  assertErrors(validate(t, {'pkcs8.txt': key + '\n'}), ['pkcs8.txt' + credential]);
});

test('M09: every GitHub token prefix ghp/gho/ghu/ghs/ghr is a credential signature', t => {
  const files: Record<string, string> = {};
  for (const letter of 'pousr') files['gh' + letter + '.txt'] = 'gh' + letter + '_' + 'Q'.repeat(36) + '\n';
  const run = validate(t, files);
  assertErrors(run, Object.keys(files).sort().map(name => name + credential));
});

test('M10: a GitHub token with exactly 30 characters after the prefix is a credential signature', t => {
  const run = validate(t, {'gh30.txt': ['gh', 'p_'].join('') + 'Q'.repeat(30) + '\n'});
  assertErrors(run, ['gh30.txt' + credential]);
});

test('M12: a fine-grained github_pat_ token needs at least 40 characters after the prefix', t => {
  const prefix = ['github', 'pat', ''].join('_');
  const run = validate(t, {
    'pat40.txt': prefix + 'A_'.repeat(20) + '\n',
    'pat39.txt': prefix + 'A_'.repeat(19) + 'A\n'
  });
  assertErrors(run, ['pat40.txt' + credential]);
});

test('M16: a dangling tracked symlink gives only the symlink error', t => {
  const run = validate(t, {}, {prepare: dir => symlinkSync('missing-target', join(dir, 'dangling'))});
  assertErrors(run, ['dangling: symbolic links are unsupported']);
});

test('M22: a file whose own name is a private part is rejected', t => {
  const run = validate(t, {'config/secrets': 'x\n', 'docs/data': 'x\n'});
  const message = ': private/secret path is not permitted in the repository';
  assertErrors(run, ['config/secrets' + message, 'docs/data' + message]);
});

test('M27: percent-encoded local links are decoded before resolution', t => {
  assertPasses(validate(t, {'notes.md': '[notes](my%20notes.md)\n', 'my notes.md': '# notes\n'}));
});

test('M30: a link only matches a tracked directory at a path separator', t => {
  const run = validate(t, {'notes.md': '[prefix](doc)\n', 'docs/guide.md': '# Guide\n'});
  assertErrors(run, ['notes.md: unresolved local link doc']);
});

test('M34: 501 lines without a trailing newline exceed the 500-line limit', t => {
  const text = Array.from({length: 501}, (_, i) => 'line ' + i).join('\n');
  assertErrors(validate(t, {'long.md': text}), ['long.md: markdown exceeds 500 lines']);
});
