import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { queryTerms, RULES } from '../src/relevance.ts';

const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');
const spec = read('../docs/specs/SC-015-approved-synonyms-and-silence.md');
const results = read('../research/prototypes/relevancia-v2/RESULTADOS.md');

const line = (start: string) => {
  const found = spec.split('\n').find((l) => l.startsWith(start));
  assert.ok(found, `line present: ${start}`);
  return found;
};

test('the results say that the held-out part ran more than once, and why (r1 P2-1)', () => {
  assert.match(results, /La reserva se ejecutó más de una vez/);
  assert.match(results, /mirada posterior.*reserva incluida/);
  assert.match(results, /no se cambió ningún veredicto/);
});

test('scene 1 shows the words that find would really search (r1 P2-2)', () => {
  const question = /Preguntas: \*\*(.+?)\*\*/.exec(spec)?.[1];
  const shown = /He buscado: \*(.+?)\*/.exec(spec)?.[1];
  assert.ok(question && shown, 'scene 1 has a question and the searched words');
  assert.deepEqual(shown.split(', '), queryTerms(question).searched);
});

test('rule 4 says how a term activates a group, and what two groups do (r1 P2-3)', () => {
  const rule = line('4. ');
  assert.match(rule, /activates a group when it equals a word of the group/);
  assert.match(rule, new RegExp(`word of ${RULES.stemFrom} characters or more`));
  assert.match(rule, new RegExp(`without its last ${RULES.stemDrops} characters, never shorter than ${RULES.stemKeeps}`));
  assert.match(rule, /lengths differ by at most 3/);
  assert.match(rule, /activates all of them/);
  assert.match(rule, /activates no further group/);
});

test('rules 4, 5, 6, 7 and 8 each have an acceptance row (r1 P2-3)', () => {
  assert.match(line('| W-7 |'), /Rule 4.*does not widen/);
  assert.match(line('| W-8 |'), /Rule 4.*two groups/);
  assert.match(line('| W-9 |'), /Rule 5.*in no file of the database/);
  assert.match(line('| W-10 |'), /Rule 6.*`via`.*`word_list_version`/);
  assert.match(line('| W-11 |'), /Rule 7.*`cortex_search`/);
  assert.match(line('| W-12 |'), /Rule 8.*201.*ninth word.*refused/);
});
