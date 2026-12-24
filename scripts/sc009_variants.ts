// The table of docs/research/sc009-after-exam.md: each change alone, measured on a replica of `find`
// over the corpus of the failed exam and over the development questions. Development data only.
//
//   node --experimental-strip-types scripts/sc009_variants.ts --corpus-repo <savia checkout>
//
// The replica builds one FTS5 table with the term rules of src/relevance.ts; a configuration replaces
// one of them. Ties are not broken as in `find` (by date and id).
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import { expression, fields, queryTerms, requiredMatches, RULES } from '../src/relevance.ts';
import { REGISTERED, sections, type Question } from './sc009_exam.ts';

export type Config = {
  stem?: 'light-query' | 'light-index' | 'plural-index'; union?: boolean; stop?: boolean;
  docfloor?: boolean; own?: number; rarity?: number; anchor?: number; proximity?: number;
  title?: number; diverse?: boolean; documentScore?: number; divisor?: number; oneUpTo?: number;
};
export type Corpus = Array<[string, string]>;

const plain = (word: string) => word.normalize('NFD').replace(/\p{M}/gu, '');
// The 40 question verbs tried as extra stopwords.
const VERBS = new Set(plain(`dice dicen decir hay había haber ser siendo estar estando tener tenga tenido
  hacer haciendo poder pueda podria deber debia deberia ir va vaya dar da ver ocurre ocurrir pasa pasar
  sigue seguir explica explicar establece establecer indica indican indicar pide piden pedir considera
  considerar conviene convenir poner pone usa usar usan cosas cosa does did doing get gets make makes
  made use used uses need needs should could would`).split(/\s+/));

// A light Spanish and English stemmer, and the smaller one of plurals and final vowel.
function light(term: string): string {
  let stem = term;
  const cut = (ending: RegExp, keeps = 4) => {
    const found = stem.match(ending);
    if (!found || stem.length - found[0].length < keeps) return false;
    stem = stem.slice(0, -found[0].length);
    return true;
  };
  cut(/mente$/, 5);
  if (!cut(/(?<=[^aeiou])es$/)) cut(/s$/);
  cut(/(aciones|acion|icion|sion|cion|tion|amiento|imiento|ation|ing|ando|iendo|ado|ada|ido|ida|ed|ar|er|ir)$/);
  cut(/[aeo]$/);
  return stem.replace(/qu$/, 'c').replace(/z$/, 'c');
}
function plural(term: string): string {
  let stem = term;
  if (stem.length > 4 && /[^aeiou]es$/.test(stem)) stem = stem.slice(0, -2);
  else if (stem.length > 3 && stem.endsWith('s') && !stem.endsWith('ss')) stem = stem.slice(0, -1);
  if (stem.length > 4 && /[aoe]$/.test(stem)) stem = stem.slice(0, -1);
  return stem;
}

// The documents of the first `limit` hits of a query over the corpus, under one configuration.
export function replica(corpus: Corpus) {
  const indexes = new Map<string, DatabaseSync>();
  const index = (stem: Config['stem']) => {
    const norm = stem === 'light-index' ? light : stem === 'plural-index' ? plural : (term: string) => term;
    const key = norm === light || norm === plural ? stem! : 'as written';
    let db = indexes.get(key);
    if (db) return {db, norm};
    db = new DatabaseSync(':memory:');
    db.exec("CREATE VIRTUAL TABLE t USING fts5(title, body, tokenize='ascii')");
    const insert = db.prepare('INSERT INTO t(rowid,title,body) VALUES(?,?,?)');
    db.exec('BEGIN');
    corpus.forEach(([ref, text], i) => {
      const {title, body} = fields(ref, text);
      insert.run(i + 1, title.split(' ').map(norm).join(' '), body.split(' ').map(norm).join(' '));
    });
    db.exec('COMMIT');
    indexes.set(key, db);
    return {db, norm};
  };
  const ref = (key: number) => corpus[key - 1][0];

  return (query: string, config: Config, limit = 5): string[] => {
    const {db, norm} = index(config.stem);
    let {searched} = queryTerms(query);
    if (config.stop) searched = searched.filter(term => !VERBS.has(term));
    if (searched.length === 0) return [];
    const match = (term: string) => {
      if (config.stem === 'light-index' || config.stem === 'plural-index') return `"${norm(term)}"`;
      const stem = light(term);
      if (config.stem === 'light-query') return stem.length >= 4 ? `"${stem}"*` : `"${term}"`;
      return config.union && stem.length >= 4 ? `(${expression(term)} OR "${stem}"*)` : expression(term);
    };
    const select = db.prepare('SELECT rowid AS key FROM t WHERE t MATCH ?');
    const held = new Map<number, string[]>();
    const weight = new Map<string, number>();
    for (const term of searched) {
      const rows = select.all(match(term));
      weight.set(term, Math.log(1 + (corpus.length - rows.length + 0.5) / (rows.length + 0.5)));
      for (const row of rows) held.set(Number(row.key), [...held.get(Number(row.key)) ?? [], term]);
    }
    const total = [...weight.values()].reduce((a, b) => a + b, 0);
    const present = new Set([...held.values()].flat());
    const rare = new Set([...weight].sort((a, b) => b[1] - a[1]).map(([term]) => term)
      .filter(term => present.has(term)).slice(0, config.anchor ?? 0));
    const count = searched.length;
    const need = config.divisor === undefined && config.oneUpTo === undefined ? requiredMatches(count) :
      count <= (config.oneUpTo ?? RULES.floorOneUpTo) ? 1 :
        Math.max(RULES.floorMin, Math.ceil(count / (config.divisor ?? RULES.floorDivisor)));
    const documents = new Map<string, Set<string>>();
    for (const [key, list] of held) {
      const terms = documents.get(ref(key)) ?? new Set<string>();
      for (const term of list) terms.add(term);
      documents.set(ref(key), terms);
    }
    const passes = (key: number) => {
      const list = held.get(key)!;
      if (config.anchor && count > config.anchor && !list.some(term => rare.has(term))) return false;
      const enough = config.docfloor ?
        documents.get(ref(key))!.size >= need && list.length >= Math.min(config.own ?? RULES.floorOwn, need) :
        list.length >= need;
      return enough && (config.rarity === undefined ||
        list.reduce((a, term) => a + weight.get(term)!, 0) / total >= config.rarity - 1e-12);
    };
    let ranked = db.prepare(
      `SELECT rowid AS key, bm25(t, ${config.title ?? RULES.titleWeight}.0, ${RULES.bodyWeight}.0) AS score
       FROM t WHERE t MATCH ? ORDER BY score`).all(searched.map(match).join(' OR '))
      .map(row => ({key: Number(row.key), score: Number(row.score)}));
    const reorder = (bonus: (key: number) => number) => {
      ranked = ranked.map(row => ({key: row.key, score: row.score - bonus(row.key)}))
        .sort((a, b) => a.score - b.score);
    };
    if (config.proximity) {
      const near = new Map<number, number>();
      for (let i = 0; i < count - 1; i++) {
        for (const row of select.all(`NEAR(${match(searched[i])} ${match(searched[i + 1])}, 8)`)) {
          near.set(Number(row.key), (near.get(Number(row.key)) ?? 0) + 1);
        }
      }
      reorder(key => config.proximity! * (near.get(key) ?? 0));
    }
    if (config.documentScore) {
      reorder(key => config.documentScore! *
        [...documents.get(ref(key))!].reduce((a, term) => a + weight.get(term)!, 0));
    }
    let found = ranked.filter(row => passes(row.key)).map(row => ref(row.key));
    if (config.diverse) found = [...new Set(found), ...found];
    return found.slice(0, limit);
  };
}

export const CHANGES: Array<[string, Config]> = [
  ['none (the exam)', {}],
  ['floor by document, two of its own', {docfloor: true}],
  ['floor by document, one of its own', {docfloor: true, own: 1}],
  ['floor by document, three of its own', {docfloor: true, own: 3}],
  ['light stems on the query', {stem: 'light-query'}],
  ['light stems on the index', {stem: 'light-index'}],
  ['plurals and final vowel, both sides', {stem: 'plural-index'}],
  ['current prefix or light stem', {union: true}],
  ['40 more stopwords', {stop: true}],
  ['floor by document and 40 more stopwords', {docfloor: true, stop: true}],
  ...[0.25, 0.3, 0.4].map((rarity): [string, Config] => [`floor also by rarity, ${rarity}`, {rarity}]),
  ...[1, 2, 3].map((anchor): [string, Config] => [`one of the ${anchor} rarest`, {anchor}]),
  ...[0.5, 1, 2].map((proximity): [string, Config] => [`proximity ${proximity}`, {proximity}]),
  ...[1, 8].map((title): [string, Config] => [`title weight ${title}`, {title}]),
  ['one hit per document first', {diverse: true}],
  ...[0.1, 0.25, 0.5, 1].map((documentScore): [string, Config] => [`document score ${documentScore}`, {documentScore}]),
  ['floor n/4', {divisor: 4}],
  ['floor n/2', {divisor: 2}],
  ['one match up to four terms', {oneUpTo: 4}],
];

// The variants of the Spanish ceiling: a question counts if any of them answers it.
export const CEILING: Config[] = [
  {}, {stem: 'light-query'}, {stem: 'light-index'}, {stem: 'plural-index'}, {union: true}, {stop: true},
  {docfloor: true}, {docfloor: true, own: 1}, {divisor: 4}, {oneUpTo: 99}, {docfloor: true, proximity: 1},
  {docfloor: true, title: 1}, {title: 1}, {proximity: 1}, {documentScore: 0.5}, {documentScore: 1},
  {oneUpTo: 99, title: 1}, {oneUpTo: 99, documentScore: 0.5}, {oneUpTo: 99, proximity: 1},
];

type Asked = {id: string; lang: string; query: string; accept: string[]};

function main(repo: string) {
  const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
  const git = (at: string, ...args: string[]) =>
    execFileSync('git', ['-C', at, ...args], {encoding: 'utf8', maxBuffer: 256 * 1024 * 1024});
  const documents = (at: string, revision: string, ...folders: string[]): Corpus =>
    git(at, 'ls-tree', '-r', '--name-only', '-z', revision, '--', ...folders).split('\0')
      .filter(path => path.endsWith('.md') && !path.includes('SC-009'))
      .flatMap(path => sections(git(at, 'show', `${revision}:${path}`)).map((text): [string, string] => [path, text]));

  const exam: Asked[] = read(REGISTERED.questions).split('\n').filter(Boolean)
    .map(line => JSON.parse(line) as Question)
    .map(q => ({id: q.id, lang: q.idioma ?? 'es', query: q.pregunta, accept: q.esperados}));
  const halves = JSON.parse(read('tests/fixtures/sc009-exam-halves.json')) as {tune: string[]; check: string[]};
  const dev = JSON.parse(read('tests/fixtures/sc009-development.json'));
  const examSearch = replica(documents(repo, REGISTERED.corpus_revision, 'docs/rules/domain', 'docs/decisions'));
  const here = new URL('..', import.meta.url).pathname;
  const devSearch = replica([...dev.sections, ...documents(here, dev.corpus_revision, 'docs')]);
  const sets: Array<[string, typeof examSearch, Asked[]]> = [
    ['tune', examSearch, exam.filter(q => halves.tune.includes(q.id))],
    ['check', examSearch, exam.filter(q => halves.check.includes(q.id))],
    ['development', devSearch, dev.questions.map((q: any, i: number) =>
      ({id: `d${i}`, lang: q.lang, query: q.q, accept: q.accept}))],
  ];
  const answered = (search: typeof examSearch, q: Asked, config: Config) =>
    search(q.query, config).some(ref => q.accept.includes(ref));

  for (const [label, config] of CHANGES) {
    const cells = sets.map(([name, search, asked]) => {
      const known = asked.filter(q => q.accept.length);
      const unknown = asked.filter(q => !q.accept.length);
      const hit = known.filter(q => answered(search, q, config)).length;
      const silent = unknown.filter(q => search(q.query, config).length === 0).length;
      const spanish = known.filter(q => q.lang === 'es');
      return `${name} ${hit + silent} (${hit}/${known.length} + ${silent}/${unknown.length}, ` +
        `es ${spanish.filter(q => answered(search, q, config)).length}/${spanish.length})`;
    });
    console.log(`${label.padEnd(42)}${cells.join('  ')}`);
  }
  const spanish = exam.filter(q => q.lang === 'es' && q.accept.length);
  const never = spanish.filter(q => !CEILING.some(config => answered(examSearch, q, config)));
  const best = Math.max(...CEILING.map(config => spanish.filter(q => answered(examSearch, q, config)).length));
  console.log(`Best single variant in Spanish: ${best}/${spanish.length}`);
  console.log(`Spanish ceiling over ${CEILING.length} variants: ${spanish.length - never.length}/${spanish.length}; ` +
    `never: ${never.map(q => q.id).join(' ')}`);
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const at = process.argv.indexOf('--corpus-repo');
  if (at < 0 || !process.argv[at + 1]) throw new Error('usage: --corpus-repo <path>');
  main(process.argv[at + 1]);
}
