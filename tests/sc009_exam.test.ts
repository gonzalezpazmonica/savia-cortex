// The script of the SC-009 exam (scripts/sc009_exam.ts) and its independent recount
// (scripts/sc009_exam_check.py), on synthetic data only: the exam itself is not repeated here.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { measures, runExam, sections, type Row } from '../scripts/sc009_exam.ts';

const check = fileURLToPath(new URL('../scripts/sc009_exam_check.py', import.meta.url));

// `good` answerable questions answered by find, `literal` by search, out of `total`, for one language.
function answerable(lang: 'es' | 'en', total: number, good: number, literal = 0, silent = 0): Row[] {
  return Array.from({length: total}, (_, i) => ({
    id: `${lang}${i}`, lang, accept: ['a.md'],
    find: {outcome: i >= total - silent ? 'nothing_relevant' : 'matches', hits: i < good ? ['x.md', 'a.md'] : [], ms: 1},
    search: {hits: i < literal ? ['a.md'] : [], ms: 1},
  }));
}
const unanswerable = (total: number, silent: number): Row[] => Array.from({length: total}, (_, i) => ({
  id: `n${i}`, lang: 'es', accept: [],
  find: {outcome: i < silent ? 'nothing_relevant' : 'matches', hits: [], ms: 1}, search: {hits: [], ms: 1},
}));

test('the five measures count hits, silences and languages, and compare without rounding', () => {
  const rows = [...answerable('es', 10, 6, 1), ...answerable('en', 10, 8, 1, 2), ...unanswerable(5, 3)];
  const result = measures(rows);
  assert.deepEqual(result.map(({id, count, of, pass}) => [id, count, of, pass]), [
    ['E-1', 14, 20, true], ['E-2', 12, 20, true], ['E-3', 3, 5, true], ['E-4', 2, 20, true],
    ['E-5 es', 6, 10, true], ['E-5 en', 8, 10, true],
  ]);
});

test('each threshold fails one question past its limit', () => {
  const rows = [...answerable('es', 10, 5, 3), ...answerable('en', 10, 8, 3, 3), ...unanswerable(5, 2)];
  assert.deepEqual(measures(rows).map(measure => measure.pass), [false, false, false, false, false, true]);
});

test('sections split a document at headings of level one to three', () => {
  assert.deepEqual(sections('intro\n# A\ntext\n## B\n#### not\n\n### C\n'),
    ['intro\n', '# A\ntext\n', '## B\n#### not\n\n', '### C\n']);
});

function corpus(run: (repo: string, revision: string, dir: string) => void) {
  const dir = mkdtempSync(join(tmpdir(), 'cortex-sc009-exam-test-'));
  try {
    const repo = join(dir, 'repo');
    mkdirSync(join(repo, 'docs/rules/domain/sub'), {recursive: true});
    mkdirSync(join(repo, 'docs/decisions'), {recursive: true});
    mkdirSync(join(repo, 'docs/other'), {recursive: true});
    writeFileSync(join(repo, 'docs/rules/domain/watering.md'), '# Watering\nTomatoes are watered at dawn.\n');
    writeFileSync(join(repo, 'docs/rules/domain/sub/loans.md'), '# Loans\nA book is lent for two weeks.\n');
    writeFileSync(join(repo, 'docs/decisions/adr.md'), '# Decision\nThe greenhouse stays closed in winter.\n');
    writeFileSync(join(repo, 'docs/other/out.md'), '# Outside\nTomatoes again.\n');
    const git = (...args: string[]) => execFileSync('git', ['-C', repo, ...args], {encoding: 'utf8'});
    git('init', '-q');
    git('add', '.');
    git('-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-qm', 'corpus');
    run(repo, git('rev-parse', 'HEAD').trim(), dir);
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
}
const question = (id: string, pregunta: string, esperados: string[]) =>
  ({id, idioma: 'en', pregunta, esperados});

test('a run sends every question to find and search over the two document folders only', () => {
  corpus((repo, revision) => {
    const run = runExam(repo, revision, [
      question('a', 'When are the tomatoes watered?', ['docs/rules/domain/watering.md']),
      question('b', 'for two weeks', ['docs/rules/domain/sub/loans.md']),
      question('c', 'Which printer is installed?', []),
    ]);
    assert.equal(run.documents, 3);
    assert.equal(run.records, 3);
    const [a, b, c] = run.rows;
    assert.deepEqual(a.find.hits, ['docs/rules/domain/watering.md']);
    assert.deepEqual(a.search.hits, []);
    assert.deepEqual(b.search.hits, ['docs/rules/domain/sub/loans.md']);
    assert.equal(c.find.outcome, 'nothing_relevant');
    assert.ok(run.rows.every(row => row.find.ms >= 0 && row.search.ms >= 0));
  });
});

test('an accepted document missing from the corpus blocks the run before any query', () => {
  corpus((repo, revision) => {
    assert.throws(() => runExam(repo, revision, [question('a', 'tomatoes', ['docs/rules/domain/gone.md'])]),
      /BLOCKED.*docs\/rules\/domain\/gone\.md/);
  });
});

test('the independent recount reaches the same numbers from the question file and the raw hits', () => {
  const rows = [...answerable('es', 10, 5, 3), ...answerable('en', 10, 8, 3, 3), ...unanswerable(5, 2)];
  const dir = mkdtempSync(join(tmpdir(), 'cortex-sc009-check-test-'));
  try {
    const questions = join(dir, 'q.jsonl');
    const results = join(dir, 'r.json');
    writeFileSync(questions, rows.map(row =>
      JSON.stringify({id: row.id, idioma: row.lang, esperados: row.accept})).join('\n') + '\n');
    writeFileSync(results, JSON.stringify({rows, measures: measures(rows)}));
    const out = execFileSync('python3', ['-I', check, questions, results], {encoding: 'utf8'});
    assert.match(out, /^E-1 13\/20 FAIL$/m);
    assert.match(out, /^E-2 7\/20 FAIL$/m);
    assert.match(out, /^E-5 en 8\/10 PASS$/m);
    assert.match(out, /^agrees with the script$/m);
    const altered = measures(rows);
    altered[0].count += 1;
    writeFileSync(results, JSON.stringify({rows, measures: altered}));
    assert.throws(() => execFileSync('python3', ['-I', check, questions, results], {stdio: 'pipe'}));
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});
