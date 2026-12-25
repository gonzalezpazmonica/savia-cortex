// How much `find` finds on the invented bank of tests/fixtures/findbank-*.json. No model, no network.
//
//   node --experimental-strip-types scripts/findbank.ts dev|reserve [--src <dir>] [--detail]
//
// Round 1 sends each question as written, `limit` 5. Round 2 sends the reformulation written
// beforehand in the bank for every question round 1 failed, and for every one it answered with
// nothing. The reserved half prints totals only. `round2` knows which answers were wrong, so it is
// the ceiling of a second try; `retry if empty` repeats only when nothing came back, which an
// assistant can tell without knowing the answer.
// --src runs another copy of src/ (for example the one before a change) on the same bank.
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

const {values, positionals} = parseArgs({allowPositionals: true, options: {
  src: {type: 'string'}, detail: {type: 'boolean', default: false},
}});
const [half] = positionals;
if (half !== 'dev' && half !== 'reserve') {
  process.stderr.write('Usage: findbank.ts dev|reserve [--src <dir>] [--detail]\n');
  process.exit(2);
}
type Question = {id: string; q: string; reform: string; accept: string[]};
const read = (name: string) => JSON.parse(readFileSync(new URL(`../tests/fixtures/findbank-${name}.json`, import.meta.url), 'utf8'));
const notes = read('notes').notes as Array<{id: string; text: string}>;
const questions = read(half).questions as Question[];

const dir = mkdtempSync(join(tmpdir(), 'cortex-findbank-'));
process.env.CORTEX_STATE_DIR = dir;
const src = resolve(values.src ?? fileURLToPath(new URL('../src', import.meta.url)));
const {Store} = await import(pathToFileURL(join(src, 'store.ts')).href);
const scope = {principal: 'bank', namespace: 'bank'};
const store = new Store(join(dir, 'store.sqlite'));

type Answer = {outcome: string; hits: Array<{source_ref: string}>};
function ask(query: string, accept: string[]) {
  const answer = store.execute(scope, 'find', {query, limit: 5}) as Answer;
  const at = answer.hits.findIndex(hit => accept.includes(hit.source_ref.slice('nota/'.length)));
  return {answered: answer.outcome === 'matches', at, shown: answer.hits.map(hit => hit.source_ref.slice(5))};
}

try {
  notes.forEach(({id, text}) => store.execute(scope, 'observe',
    {source_ref: `nota/${id}`, observed_at: '2026-12-01T10:00:00Z', text, idempotency_key: id}));
  const total = {first: 0, five: 0, five2: 0, wrong: 0, wrong2: 0, silent: 0, empty2: 0};
  let known = 0;
  for (const {id, q, reform, accept} of questions) {
    const one = ask(q, accept);
    const failed = accept.length > 0 ? one.at < 0 : true;
    const two = failed ? ask(reform, accept) : one;
    if (accept.length > 0) {
      known++;
      if (one.at === 0) total.first++;
      if (one.at >= 0) total.five++; else if (!one.answered) total.silent++;
      if (one.at >= 0 || (!one.answered && two.at >= 0)) total.empty2++;
      if (one.at >= 0 || two.at >= 0) total.five2++;
      else if (values.detail && half === 'dev') console.log(`miss ${id} ${q} | ${reform} -> ${one.shown.join(' ')} | ${two.shown.join(' ')} (want ${accept})`);
    } else {
      if (one.answered) total.wrong++;
      if (one.answered || two.answered) total.wrong2++;
    }
  }
  const none = questions.length - known;
  const share = (n: number, of: number) => `${n}/${of} (${(100 * n / of).toFixed(1)} %)`;
  console.log(`${half}: ${notes.length} notes | first ${share(total.first, known)} | top5 ${share(total.five, known)} | ` +
    `false ${share(total.wrong, none)} | silent ${total.silent} | round2 top5 ${share(total.five2, known)} false ${share(total.wrong2, none)} | ` +
    `retry if empty top5 ${share(total.empty2, known)}`);
} finally {
  store.close();
  rmSync(dir, {recursive: true, force: true});
}
