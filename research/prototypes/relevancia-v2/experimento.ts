// Disposable experiment of PREREGISTRO.md. Not product code.
//
//   node --experimental-strip-types research/prototypes/relevancia-v2/experimento.ts
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { aboveFloor, expression, fields, queryTerms, requiredMatches, RULES, terms, type Matched } from '../../../src/relevance.ts';
import { Store } from '../../../src/store.ts';
import { noise } from './ruido.ts';

type Doc = {ref: string; text: string};
type Question = {id: string; lang: string; kind: 'syn' | 'same' | 'none' | 'trap'; q: string; accept: string[]};
type Partition = {docs: Doc[]; questions: Question[]};
type Answer = {outcome: string; refs: string[]; margin: number};

const read = (name: string) => JSON.parse(readFileSync(new URL(name, import.meta.url), 'utf8'));
const GRID = [0, 0.02, 0.05, 0.10, 0.15, 0.20, 0.30, 0.50];
const GROUPS: string[][] = read('./sinonimos.json').groups.map((group: string[]) => group.map(word => {
  const [term, ...rest] = terms(word);
  if (!term || rest.length) throw new Error(`not a single word: ${word}`);
  return term;
}));

function activates(term: string, member: string): boolean {
  if (term === member) return true;
  const points = [...member];
  if (points.length < RULES.stemFrom) return false;
  const stem = points.slice(0, Math.max(RULES.stemKeeps, points.length - RULES.stemDrops)).join('');
  return term.startsWith(stem) && Math.abs([...term].length - points.length) <= 3;
}

const alternatives = (term: string, synonyms: boolean): string[] => !synonyms ? [term] :
  [...new Set([term, ...GROUPS.filter(group => group.some(member => activates(term, member))).flat()])];

function index(corpus: Doc[]) {
  const db = new DatabaseSync(':memory:');
  db.exec("CREATE VIRTUAL TABLE t USING fts5(title, body, tokenize='ascii')");
  const insert = db.prepare('INSERT INTO t(rowid,title,body) VALUES(?,?,?)');
  corpus.forEach(({ref, text}, i) => {
    const {title, body} = fields(ref, text);
    insert.run(i + 1, title, body);
  });
  return (query: string, synonyms: boolean): Answer => {
    const {searched} = queryTerms(query);
    if (searched.length === 0) return {outcome: 'no_searchable_terms', refs: [], margin: 0};
    const slots = searched.map(term => ({term, match: `(${alternatives(term, synonyms).map(expression).join(' OR ')})`}));
    const found = new Map<number, Matched[]>();
    const select = db.prepare('SELECT rowid AS key FROM t WHERE t MATCH ?');
    for (const {term, match} of slots) {
      for (const field of ['title', 'body'] as const) {
        for (const row of select.all(`${field} : ${match}`)) {
          const list = found.get(Number(row.key)) ?? [];
          if (list.at(-1)?.term !== term) list.push({term, fields: [field]});
          found.set(Number(row.key), list);
        }
      }
    }
    const documents = new Map([...found.keys()].map(key => [key, corpus[key - 1].ref]));
    const relevant = aboveFloor(found, documents, requiredMatches(searched.length));
    if (relevant.size === 0) return {outcome: 'nothing_relevant', refs: [], margin: 0};
    // Ties: newest first, as `find` does with records written one after another.
    const ranked = db.prepare(`SELECT rowid AS key, -bm25(t, ${RULES.titleWeight}, ${RULES.bodyWeight}) AS score
      FROM t WHERE t MATCH ? ORDER BY score DESC, rowid DESC`).all(slots.map(slot => slot.match).join(' OR '))
      .filter(row => relevant.has(Number(row.key)));
    const best = new Map<string, number>();
    for (const row of ranked) {
      const ref = corpus[Number(row.key) - 1].ref;
      if (!best.has(ref)) best.set(ref, Number(row.score));
    }
    const [first, second] = [...best.values()];
    const margin = second === undefined ? 1 : first > 0 ? (first - second) / first : 0;
    return {outcome: 'matches', refs: ranked.slice(0, 5).map(row => corpus[Number(row.key) - 1].ref), margin};
  };
}

// The replica without A or B must answer as `find` does, or nothing below means anything.
function fidelity(corpus: Doc[], questions: Question[]): number {
  const home = mkdtempSync(join(tmpdir(), 'relevancia-v2-'));
  try {
    const store = new Store(join(home, 'db.sqlite'), false);
    const scope = {principal: 'experiment', namespace: 'experiment'};
    corpus.forEach(({ref, text}, i) => store.execute(scope, 'observe',
      {source_ref: ref, observed_at: '2026-12-24T00:00:00Z', text, idempotency_key: `k${i}`}));
    const answer = index(corpus);
    let same = 0;
    for (const question of questions) {
      const real = store.execute(scope, 'find', {query: question.q, limit: 5}) as {outcome: string; hits: Array<{source_ref: string}>};
      const copy = answer(question.q, false);
      const refs = real.hits.map(hit => hit.source_ref);
      if (real.outcome === copy.outcome && JSON.stringify(refs) === JSON.stringify(copy.refs)) same++;
      else console.error('differs', question.id, real.outcome, refs, copy.outcome, copy.refs);
    }
    store.close();
    return same;
  } finally {
    rmSync(home, {recursive: true, force: true});
  }
}

type Row = {question: Question; correct: boolean; silent: boolean; margin: number; refs: string[]};

function run(answer: ReturnType<typeof index>, questions: Question[], synonyms: boolean, tau: number): Row[] {
  return questions.map(question => {
    const {outcome, refs, margin} = answer(question.q, synonyms);
    const silent = outcome !== 'matches' || margin < tau;
    return {question, silent, margin, refs, correct: !silent && refs.some(ref => question.accept.includes(ref))};
  });
}

function score(rows: Row[], base: Row[]) {
  const of = (kind: Question['kind']) => rows.filter(row => row.question.kind === kind);
  const answerable = rows.filter(row => row.question.kind !== 'none');
  return {
    syn: of('syn').filter(row => row.correct).length,
    same: of('same').filter(row => row.correct).length,
    trap: of('trap').filter(row => row.correct).length,
    correct: answerable.filter(row => row.correct).length,
    noneSilent: of('none').filter(row => row.silent).length,
    falseSilent: answerable.filter(row => row.silent).length,
    gained: rows.filter((row, i) => row.correct && !base[i].correct).map(row => row.question.id),
    lost: rows.filter((row, i) => !row.correct && base[i].correct).map(row => row.question.id),
    es: `${answerable.filter(r => r.question.lang === 'es' && r.correct).length}/${answerable.filter(r => r.question.lang === 'es').length}`,
    en: `${answerable.filter(r => r.question.lang === 'en' && r.correct).length}/${answerable.filter(r => r.question.lang === 'en').length}`,
  };
}

const partitions = {diseno: read('./diseno.json') as Partition, reserva: read('./reserva.json') as Partition};
const corpora = Object.fromEntries(Object.entries(partitions).map(([name, p]) => [name, [...p.docs, ...noise()]]));

for (const [name, partition] of Object.entries(partitions)) {
  console.log(`fidelity ${name}: ${fidelity(corpora[name], partition.questions)}/${partition.questions.length}`);
}

// τ is chosen on the design partition only.
const design = index(corpora.diseno);
const tau = (synonyms: boolean) => {
  const base = run(design, partitions.diseno.questions, synonyms, 0);
  const answerable = partitions.diseno.questions.filter(q => q.kind !== 'none').length;
  const options = GRID.map(value => ({value, s: score(run(design, partitions.diseno.questions, synonyms, value), base)}));
  for (const {value, s} of options) {
    console.log(`design tau=${value} synonyms=${synonyms}: none silent ${s.noneSilent}, correct ${s.correct}, false silent ${s.falseSilent}`);
  }
  return options.filter(o => o.s.falseSilent <= answerable * 0.1)
    .reduce((a, b) => b.s.noneSilent + b.s.correct > a.s.noneSilent + a.s.correct ? b : a, options[0]).value;
};
const tauAlone = tau(false);
const tauCombined = tau(true);
console.log(`chosen tau: B ${tauAlone}, A+B ${tauCombined}`);

const CONFIGS: Array<[string, boolean, number]> = [
  ['none', false, 0], ['A', true, 0], ['B', false, tauAlone], ['A+B', true, tauCombined],
];
for (const [name, partition] of Object.entries(partitions)) {
  const answer = name === 'diseno' ? design : index(corpora[name]);
  const base = run(answer, partition.questions, false, 0);
  console.log(`\n## ${name}`);
  console.log('| Variante | τ | Sinónimo /20 | Mismas /10 | Trampa /5 | Aciertos /35 | Sin respuesta calladas /15 | Calladas con respuesta /35 | es | en |');
  console.log('|---|---|---|---|---|---|---|---|---|---|');
  const details: string[] = [];
  for (const [label, synonyms, value] of CONFIGS) {
    const rows = run(answer, partition.questions, synonyms, value);
    const s = score(rows, base);
    console.log(`| ${label} | ${value} | ${s.syn} | ${s.same} | ${s.trap} | ${s.correct} | ${s.noneSilent} | ${s.falseSilent} | ${s.es} | ${s.en} |`);
    if (label !== 'none') details.push(`${label}: gana ${s.gained.join(' ') || '—'}; pierde ${s.lost.join(' ') || '—'}`);
  }
  console.log(details.join('\n'));
  // Why B behaves as it does: the margins of right answers against those of questions with none.
  const margins = (pick: (row: Row) => boolean) => base.filter(row => !row.silent && pick(row))
    .map(row => row.margin).sort((a, b) => a - b).map(m => m.toFixed(2)).join(' ');
  console.log(`margins of right answers: ${margins(row => row.correct)}`);
  console.log(`margins of unanswerable: ${margins(row => row.question.kind === 'none')}`);
  const active = new Set(partition.questions.flatMap(q => queryTerms(q.q).searched.filter(t => alternatives(t, true).length > 1)));
  console.log(`terms of the questions that the list widens: ${[...active].sort().join(' ')}`);
  // Added AFTER seeing the results above: not preregistered, decides nothing.
  for (const synonyms of [false, true]) {
    const from = run(answer, partition.questions, synonyms, 0);
    for (const value of GRID.slice(1)) {
      const s = score(run(answer, partition.questions, synonyms, value), from);
      console.log(`post hoc ${name} synonyms=${synonyms} tau=${value}: none silent ${s.noneSilent}/15, right answers lost ${s.lost.length}`);
    }
  }
}
