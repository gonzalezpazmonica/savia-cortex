// SC-009 development measurement: the implementer's own questions (tests/fixtures/sc009-development.json)
// against `find` and `search`, under the current matching rules and a few variants. It is not the exam.
//
//   node --experimental-strip-types scripts/sc009_dev.ts [--detail]
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { RULES } from '../src/relevance.ts';
import { Store } from '../src/store.ts';

type Question = {q: string; lang: 'es' | 'en'; accept: string[]};
const root = fileURLToPath(new URL('..', import.meta.url));
const data = JSON.parse(readFileSync(join(root, 'tests/fixtures/sc009-development.json'), 'utf8')) as
  {corpus_revision: string; sections: Array<[string, string]>; questions: Question[]};
const git = (...args: string[]) => execFileSync('git', ['-C', root, ...args], {encoding: 'utf8'});

// One record per section of each document: the text from a heading up to the next one.
function sections(path: string): Array<[string, string]> {
  return git('show', `${data.corpus_revision}:${path}`).split(/^(?=#{1,3} )/m)
    .filter(part => part.trim() !== '').map(part => [path, part]);
}

const docs = git('ls-tree', '-r', '--name-only', data.corpus_revision, 'docs').split('\n')
  .filter(path => path.endsWith('.md') && !path.includes('SC-009'));
const corpus = [...data.sections, ...docs.flatMap(sections)];

const dir = mkdtempSync(join(tmpdir(), 'cortex-sc009-dev-'));
process.env.CORTEX_STATE_DIR = dir;
const scope = {principal: 'dev', namespace: 'dev'};
const store = new Store(join(dir, 'store.sqlite'));
type Answer = {outcome?: string; hits: Array<{source_ref: string}>};

function measure(rules: Partial<Record<keyof typeof RULES, number>>, detail = false) {
  const original = {...RULES};
  Object.assign(RULES, rules);
  const share = (list: boolean[]) => `${list.filter(Boolean).length}/${list.length}`;
  const top: Record<string, boolean[]> = {es: [], en: []};
  const literal: boolean[] = [];
  const silent: boolean[] = [];
  const lost: boolean[] = [];
  for (const {q, lang, accept} of data.questions) {
    const answer = store.execute(scope, 'find', {query: q, limit: 5}) as Answer;
    const good = answer.hits.some(hit => accept.includes(hit.source_ref));
    if (accept.length === 0) silent.push(answer.outcome !== 'matches');
    else {
      top[lang].push(good);
      lost.push(answer.outcome !== 'matches');
      literal.push((store.execute(scope, 'search', {query: q, limit: 5}) as Answer).hits.some(hit => accept.includes(hit.source_ref)));
    }
    if (detail && (accept.length === 0 ? answer.outcome === 'matches' : !good)) {
      console.log(`  miss [${lang}] ${q} -> ${answer.outcome}: ${[...new Set(answer.hits.map(hit => hit.source_ref))].join(', ')}`);
    }
  }
  Object.assign(RULES, original);
  return `E1 ${share([...top.es, ...top.en])} (es ${share(top.es)}, en ${share(top.en)})  search ${share(literal)}  ` +
    `E3 ${share(silent)}  E4 ${share(lost)}`;
}

try {
  corpus.forEach(([source_ref, text], i) => store.execute(scope, 'observe',
    {source_ref, observed_at: '2026-12-01T10:00:00Z', text, idempotency_key: `dev-${i}`}));
  console.log(`corpus: ${corpus.length} records; questions: ${data.questions.length}`);
  console.log(`current rules       ${measure({}, process.argv.includes('--detail'))}`);
  // Each variant changes the frozen rules; 'spec text' is SC-009 as approved, before tuning.
  const variants: Array<[string, Partial<Record<keyof typeof RULES, number>>]> = [
    ['spec text', {floorOneUpTo: 2, stemKeeps: 4}],
    ['one up to 2', {floorOneUpTo: 2}], ['one up to 4', {floorOneUpTo: 4}], ['keeps 4', {stemKeeps: 4}],
    ['keeps 6', {stemKeeps: 6}], ['stem from 6', {stemFrom: 6}], ['stem drops 1', {stemDrops: 1}],
    ['stem drops 3', {stemDrops: 3}], ['floor min 3', {floorMin: 3}], ['floor n/2', {floorDivisor: 2}],
    ['floor n/4', {floorDivisor: 4}], ['title 1', {titleWeight: 1}], ['title 8', {titleWeight: 8}],
  ];
  for (const [name, rules] of variants) console.log(`${name.padEnd(19)} ${measure(rules)}`);
} finally {
  store.close();
  rmSync(dir, {recursive: true, force: true});
}
