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

function git(dir: string, ...args: string[]) {
  const run = spawnSync('git', ['-C', dir, ...args], {encoding: 'utf8', env: gitEnv});
  assert.ifError(run.error);
  assert.equal(run.status, 0, run.stderr);
}

// Builds a throwaway git repository with the required files plus `files`, stages
// everything (the validator reads `git ls-files`) and runs a copy of the validator.
function validate(t: TestContext, files: Record<string, string | Buffer>,
  options: {omit?: string[]; prepare?: (dir: string) => void} = {}) {
  const parent = mkdtempSync(join(tmpdir(), 'cortex-validate-'));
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

function assertErrors(run: ReturnType<typeof validate>, expected: string[]) {
  assert.equal(run.status, 1, run.stdout);
  const [header, ...lines] = run.stdout.trimEnd().split('\n');
  assert.equal(header, 'Repository validation failed:');
  assert.deepEqual(lines, expected.map(error => '- ' + error));
}

const lines = (count: number) => Array.from({length: count}, (_, i) => 'line ' + i).join('\n') + '\n';

test('a minimal compliant repository passes, including the permitted edge cases', t => {
  const run = validate(t, {
    'schemas/ok.schema.json': '{"type": "object"}\n',
    '.env.example': 'CORTEX_EXAMPLE=1\n',
    'tool.py': 'print("ok")\n',
    'docs/guide.md': '# Guide\n',
    'notes.md': [
      '[directory](docs)', '[file](docs/guide.md#top)', '[anchor](#section)',
      '[external](https://example.invalid/missing.md)', '[mail](mailto:nobody@example.invalid)', ''
    ].join('\n'),
    'long.md': lines(500)
  });
  assert.equal(run.status, 0, run.stdout);
  assert.equal(run.stdout, success + '\n');
});

test('a missing required file is reported', t => {
  assertErrors(validate(t, {}, {omit: ['LICENSE']}), ['LICENSE: missing required file']);
});

test('schemas must be valid JSON objects', t => {
  const run = validate(t, {'schemas/list.json': '[]\n', 'schemas/broken.json': '{\n'});
  assert.equal(run.status, 1);
  const errors = run.stdout.trimEnd().split('\n').slice(1);
  assert.equal(errors.length, 2);
  assert.match(errors[0], /^- schemas\/broken\.json: Expecting property name enclosed in double quotes/);
  assert.equal(errors[1], '- schemas/list.json: top-level JSON value must be an object');
});

test('tracked symbolic links are rejected', t => {
  const run = validate(t, {}, {prepare: dir => symlinkSync('README.md', join(dir, 'alias.md'))});
  assertErrors(run, ['alias.md: symbolic links are unsupported']);
});

test('environment files and private directories are rejected, .env.example is not', t => {
  const run = validate(t, {
    '.env': 'X=1\n', 'config/.env.local': 'X=1\n', 'config/.env.example': 'X=1\n',
    'private/note.txt': 'x\n', 'data/rows.csv': 'x\n', 'nested/secrets/key.txt': 'x\n',
    'vaults/v.txt': 'x\n', 'database/ok.txt': 'x\n'
  });
  const message = ': private/secret path is not permitted in the repository';
  assertErrors(run, ['.env', 'config/.env.local', 'data/rows.csv', 'nested/secrets/key.txt',
    'private/note.txt', 'vaults/v.txt'].map(path => path + message));
});

test('NUL bytes and undecodable files are rejected', t => {
  const run = validate(t, {'nul.txt': 'a\u0000b\n', 'latin1.txt': Buffer.from([0xff, 0xfe, 0x41])});
  assertErrors(run, ['latin1.txt: validation failed (UnicodeDecodeError)', 'nul.txt: NUL byte found']);
});

test('synthetic credential signatures are rejected', t => {
  // Assembled at run time so this test file never carries a matching signature itself.
  const token = ['gh', 'p_'].join('') + 'Q'.repeat(36);
  const access = ['AK', 'IA'].join('') + 'Z'.repeat(16);
  const key = ['-----BEGIN', 'RSA', 'PRIVATE', 'KEY-----'].join(' ');
  const run = validate(t, {
    'token.txt': 'token=' + token + '\n', 'access.txt': access + '\n', 'key.txt': key + '\n',
    'short.txt': ['gh', 'p_'].join('') + 'Q'.repeat(29) + '\n'
  });
  const message = ': potential credential signature';
  assertErrors(run, ['access.txt', 'key.txt', 'token.txt'].map(path => path + message));
});

test('Python files must compile', t => {
  assertErrors(validate(t, {'bad.py': 'def broken(:\n'}), ['bad.py: validation failed (SyntaxError)']);
});

test('markdown local links must resolve inside the repository', t => {
  const run = validate(t, {
    'docs/a.md': '[missing](missing.md)\n',
    'docs/b.md': '[outside](../../outside.md)\n',
    'docs/c.md': '[untracked dir](empty)\n'
  }, {prepare: dir => mkdirSync(join(dir, 'docs', 'empty'))});
  assertErrors(run, [
    'docs/a.md: unresolved local link docs/missing.md',
    'docs/b.md: local link escapes the repository',
    'docs/c.md: unresolved local link docs/empty'
  ]);
});

test('markdown files may not exceed 500 lines', t => {
  assertErrors(validate(t, {'long.md': lines(501)}), ['long.md: markdown exceeds 500 lines']);
});
