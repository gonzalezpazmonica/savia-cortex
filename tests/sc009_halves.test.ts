// The two halves of the failed SC-009 exam, now development data: one to tune on, one to check.
// They are fixed by a rule that looks only at the question file, never at what `find` answers.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { halves } from '../scripts/sc009_halves.ts';

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const questions = read('tests/fixtures/sc009-exam-questions.jsonl').split('\n').filter(Boolean)
  .map(line => JSON.parse(line) as {id: string; idioma?: string; esperados: string[]});
const fixed = JSON.parse(read('tests/fixtures/sc009-exam-halves.json')) as {tune: string[]; check: string[]};

test('the recorded halves are what the rule gives, and hold every used question once', () => {
  assert.deepEqual(halves(questions), fixed);
  assert.deepEqual([...fixed.tune, ...fixed.check].sort(), questions.map(q => q.id).sort());
});

test('questions that share their first accepted document are in the same half', () => {
  const half = new Map([...fixed.tune.map(id => [id, 'tune']), ...fixed.check.map(id => [id, 'check'])] as Array<[string, string]>);
  const seen = new Map<string, string>();
  for (const {id, idioma, esperados} of questions) {
    if (esperados.length === 0) continue;
    const group = `${idioma ?? 'es'} ${esperados[0]}`;
    assert.equal(seen.get(group) ?? half.get(id), half.get(id), group);
    seen.set(group, half.get(id)!);
  }
});

test('each language and the unanswerable questions are split about evenly', () => {
  for (const [lang, answerable] of [['es', true], ['en', true], ['es', false]] as const) {
    const own = new Set(questions.filter(q => (q.idioma ?? 'es') === lang && q.esperados.length > 0 === answerable).map(q => q.id));
    const [a, b] = [fixed.tune, fixed.check].map(list => list.filter(id => own.has(id)).length);
    assert.ok(Math.abs(a - b) <= 1, `${lang} ${answerable}: ${a} and ${b}`);
  }
});
