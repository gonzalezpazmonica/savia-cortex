// The SC-009 exam and development measurement must not need commits that exist only on the branch
// that produced them: after a squash merge a clone does not have those commits.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import * as exam from '../scripts/sc009_exam.ts';

const root = fileURLToPath(new URL('..', import.meta.url));
const FROZEN_SRC_TREE = 'f541ec1f9c45db6b3e1360f5ff4efc27fccff2b1'; // git rev-parse 555f19a:src

function temp(run: (dir: string) => void) {
  const dir = mkdtempSync(join(tmpdir(), 'cortex-sc009-repeat-'));
  try { run(dir); } finally { rmSync(dir, {recursive: true, force: true}); }
}

const git = (repo: string, ...args: string[]) => execFileSync('git', ['-C', repo, ...args], {encoding: 'utf8'}).trim();

test('the tree hash of a folder is the one git gives it', () => {
  temp(repo => {
    // 'a.ts' sorts before the folder 'a' and 'a0' after it: git compares folders as 'a/'.
    mkdirSync(join(repo, 'src/a/deep'), {recursive: true});
    for (const [path, text] of [['src/a.ts', 'one\n'], ['src/a0', ''], ['src/a/deep/b.txt', 'niño\n']]) {
      writeFileSync(join(repo, path), text);
    }
    git(repo, 'init', '-q');
    git(repo, 'add', '.');
    assert.equal(exam.treeHash(join(repo, 'src')), git(repo, 'write-tree', '--prefix=src/'));
  });
});

test('the registered implementation is named by the tree of its src/, not only by a commit', () => {
  assert.equal(exam.REGISTERED.implementation_tree, FROZEN_SRC_TREE);
});

// A clone without history: the script, the source and the questions, and no git directory.
function clone(dir: string) {
  for (const path of ['scripts', 'src', 'tests/fixtures/sc009-exam-questions.jsonl', 'package.json']) {
    cpSync(join(root, path), join(dir, path), {recursive: true});
  }
}
const run = (dir: string) => {
  const corpus = join(dir, 'corpus');
  mkdirSync(corpus);
  git(corpus, 'init', '-q');
  return spawnSync(process.execPath, ['--experimental-strip-types', join(dir, 'scripts/sc009_exam.ts'),
    '--corpus-repo', corpus, '--out', join(dir, 'out.json')],
    {encoding: 'utf8', env: {...process.env, GIT_CEILING_DIRECTORIES: tmpdir()}});
};

test('without history the exam accepts exactly the frozen source and goes on to read the corpus', () => {
  temp(dir => {
    clone(dir);
    const {status, stderr} = run(dir);
    assert.notEqual(status, 0); // the corpus given here is empty
    if (exam.treeHash(join(root, 'src')) === FROZEN_SRC_TREE) {
      assert.ok(stderr.includes(exam.REGISTERED.corpus_revision), stderr);
      assert.doesNotMatch(stderr, /frozen implementation/);
    } else assert.match(stderr, /src\/ differs from the frozen implementation/);
  });
});

test('without history the exam refuses a source with one file added', () => {
  temp(dir => {
    clone(dir);
    writeFileSync(join(dir, 'src/extra.ts'), '// not part of the frozen implementation\n');
    const {status, stderr} = run(dir);
    assert.notEqual(status, 0);
    assert.match(stderr, /src\/ differs from the frozen implementation/);
  });
});

test('the development corpus is read from a commit that is already on main', () => {
  const data = JSON.parse(readFileSync(join(root, 'tests/fixtures/sc009-development.json'), 'utf8'));
  // #83; its docs/ differ from those of the branch commit first used only in the SC-009 spec,
  // which scripts/sc009_dev.ts leaves out of the corpus.
  assert.equal(data.corpus_revision, '7e6a247d3a5b57888e70b92380ef3aec2d46a361');
});
