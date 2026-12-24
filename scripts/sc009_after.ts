// The failed SC-009 exam as development data: the current `find` over the same corpus and questions,
// with the floor of the exam and with the floor by document, on each half. It accepts nothing.
//
//   node --experimental-strip-types scripts/sc009_after.ts --corpus-repo <savia checkout>
import { readFileSync } from 'node:fs';
import { RULES } from '../src/relevance.ts';
import { measures, REGISTERED, runExam, type Question, type Row } from './sc009_exam.ts';

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const questions = read(REGISTERED.questions).split('\n').filter(Boolean).map(line => JSON.parse(line) as Question);
const halves = JSON.parse(read('tests/fixtures/sc009-exam-halves.json')) as {tune: string[]; check: string[]};
const at = process.argv.indexOf('--corpus-repo');
if (at < 0 || !process.argv[at + 1]) throw new Error('usage: --corpus-repo <path>');

const report = (rows: Row[]) => measures(rows).map(m => `${m.id} ${m.count}/${m.of}`).join('  ');
for (const [name, own] of [['floor of the exam', Infinity], ['floor by document', RULES.floorOwn]] as const) {
  Object.assign(RULES, {floorOwn: own});
  const {rows, records} = runExam(process.argv[at + 1], REGISTERED.corpus_revision, questions);
  console.log(`${name} (${records} records)`);
  for (const [half, ids] of Object.entries(halves)) console.log(`  ${half.padEnd(5)} ${report(rows.filter(row => ids.includes(row.id)))}`);
  console.log(`  all   ${report(rows)}`);
  const times = rows.map(row => row.find.ms).sort((a, b) => a - b);
  console.log(`  find ms: median ${times[times.length >> 1]}, max ${times.at(-1)}`);
  console.log(`  answered: ${rows.filter(r => r.accept.length && r.find.hits.some(h => r.accept.includes(h))).map(r => r.id).join(' ')}`);
  console.log(`  silenced: ${rows.filter(r => !r.accept.length && r.find.outcome !== 'matches').map(r => r.id).join(' ')}`);
}
