// SC-009 acceptance exam: the registered questions against `find` and `search` over the registered
// corpus (docs/research/sc009-exam-preregistration.md), one pass, loaded from one process.
//
//   node --experimental-strip-types scripts/sc009_exam.ts --corpus-repo <savia checkout> --out <results.json>
//
// It refuses to run unless the question file has the registered hash and src/ has the content of the
// frozen commit. That is checked by the git tree hash of src/, computed from the files: a squash
// merge keeps the content and loses the commit.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Store } from '../src/store.ts';

export const REGISTERED = {
  implementation: '555f19ab2a4f849643863f15eeb4bd23b7527711',
  implementation_tree: 'f541ec1f9c45db6b3e1360f5ff4efc27fccff2b1', // git rev-parse <implementation>:src
  corpus_revision: '8538419c619947798e235ac90d9343aa93c9749e',
  questions: 'tests/fixtures/sc009-exam-questions.jsonl',
  questions_sha256: 'cb22c840ce500c08a7d30b3c6b03bee29637190d306b3452704f7a0240c4e133',
};
const FOLDERS = ['docs/rules/domain', 'docs/decisions'];

export type Question = {id: string; idioma?: 'es' | 'en'; pregunta: string; esperados: string[]};
export type Row = {
  id: string; lang: 'es' | 'en'; accept: string[];
  find: {outcome: string; hits: string[]; ms: number; terms?: string[]; required_matches?: number};
  search: {hits: string[]; ms: number};
};
export type Measure = {id: string; count: number; of: number; threshold: string; pass: boolean};

// One record per section of a document: the text from a heading up to the next one (as in sc009_dev.ts).
export function sections(text: string): string[] {
  return text.split(/^(?=#{1,3} )/m).filter(part => part.trim() !== '');
}

// The hash git gives the tree of a folder of plain files (no links, no executables, as in src/).
export function treeHash(dir: string): string {
  const object = (type: string, body: Buffer) =>
    createHash('sha1').update(`${type} ${body.length}\0`).update(body).digest();
  const tree = (folder: string): Buffer => object('tree', Buffer.concat(readdirSync(folder, {withFileTypes: true})
    .map(entry => ({entry, order: Buffer.from(entry.isDirectory() ? `${entry.name}/` : entry.name)}))
    .sort((a, b) => Buffer.compare(a.order, b.order))
    .flatMap(({entry}) => {
      const path = join(folder, entry.name);
      return entry.isDirectory()
        ? [Buffer.from(`40000 ${entry.name}\0`), tree(path)]
        : [Buffer.from(`100644 ${entry.name}\0`), object('blob', readFileSync(path))];
    })));
  return tree(dir).toString('hex');
}

const found = (hits: string[], accept: string[]) =>hits.some(hit => accept.includes(hit));

// E-1 to E-5. Thresholds are compared in integers: 100 * count against percent * of.
export function measures(rows: Row[]): Measure[] {
  const known = rows.filter(row => row.accept.length > 0);
  const none = rows.filter(row => row.accept.length === 0);
  const hits = (list: Row[]) => list.filter(row => found(row.find.hits, row.accept)).length;
  const least = (id: string, count: number, of: number, percent: number, threshold = `at least ${percent} %`) =>
    ({id, count, of, threshold, pass: of > 0 && 100 * count >= percent * of});
  const lost = known.filter(row => row.find.outcome !== 'matches').length;
  return [
    least('E-1', hits(known), known.length, 70),
    least('E-2', hits(known) - known.filter(row => found(row.search.hits, row.accept)).length, known.length, 40,
      'at least 40 points'),
    least('E-3', none.filter(row => row.find.outcome !== 'matches').length, none.length, 60),
    {id: 'E-4', count: lost, of: known.length, threshold: 'at most 10 %', pass: 100 * lost <= 10 * known.length},
    ...(['es', 'en'] as const).map(lang => {
      const own = known.filter(row => row.lang === lang);
      return least(`E-5 ${lang}`, hits(own), own.length, 60);
    }),
  ];
}

type Answer = {outcome?: string; terms?: string[]; required_matches?: number; hits: Array<{source_ref: string}>};

export function runExam(repo: string, revision: string, questions: Question[]) {
  const git = (...args: string[]) =>
    execFileSync('git', ['-C', repo, ...args], {encoding: 'utf8', maxBuffer: 64 * 1024 * 1024});
  const paths = git('ls-tree', '-r', '--name-only', '-z', revision, '--', ...FOLDERS).split('\0')
    .filter(path => path.endsWith('.md'));
  const present = new Set(paths);
  const missing = [...new Set(questions.flatMap(q => q.esperados))].filter(path => !present.has(path));
  if (missing.length > 0) throw new Error(`BLOCKED: accepted documents not in the corpus: ${missing.join(', ')}`);
  const corpus = paths.flatMap(path => sections(git('show', `${revision}:${path}`)).map(text => [path, text]));

  const dir = mkdtempSync(join(tmpdir(), 'cortex-sc009-exam-'));
  const previous = process.env.CORTEX_STATE_DIR;
  process.env.CORTEX_STATE_DIR = dir;
  const scope = {principal: 'exam', namespace: 'exam'};
  let store: Store | undefined;
  try {
    store = new Store(join(dir, 'store.sqlite'));
    const began = performance.now();
    for (const [i, [source_ref, text]] of corpus.entries()) {
      store.execute(scope, 'observe',
        {source_ref, observed_at: '2026-12-01T10:00:00Z', text, idempotency_key: `exam-${i}`});
    }
    const load_ms = Math.round(performance.now() - began);
    const call = (operation: 'find' | 'search', query: string) => {
      const start = performance.now();
      const answer = store!.execute(scope, operation, {query, limit: 5}) as Answer;
      const ms = Math.round((performance.now() - start) * 1000) / 1000;
      return {answer, hits: answer.hits.map(hit => hit.source_ref), ms};
    };
    const rows: Row[] = questions.map(({id, idioma, pregunta, esperados}) => {
      const find = call('find', pregunta);
      const search = call('search', pregunta);
      return {
        id, lang: idioma ?? 'es', accept: esperados,
        find: {outcome: find.answer.outcome!, hits: find.hits, ms: find.ms, terms: find.answer.terms,
          required_matches: find.answer.required_matches},
        search: {hits: search.hits, ms: search.ms},
      };
    });
    return {documents: paths.length, records: corpus.length, load_ms, rows};
  } finally {
    store?.close();
    if (previous === undefined) delete process.env.CORTEX_STATE_DIR;
    else process.env.CORTEX_STATE_DIR = previous;
    rmSync(dir, {recursive: true, force: true});
  }
}

function times(rows: Row[], operation: 'find' | 'search') {
  const all = rows.map(row => row[operation].ms).sort((a, b) => a - b);
  const at = (share: number) => all[Math.max(0, Math.ceil(share * all.length) - 1)];
  return {calls: all.length, median: at(0.5), p95: at(0.95), max: at(1)};
}

function main(args: string[]) {
  const option = (name: string) => {
    const value = args[args.indexOf(name) + 1];
    if (!args.includes(name) || !value) throw new Error(`usage: --corpus-repo <path> --out <results.json>`);
    return value;
  };
  const repo = option('--corpus-repo');
  const out = option('--out');
  const root = fileURLToPath(new URL('..', import.meta.url));
  if (treeHash(join(root, 'src')) !== REGISTERED.implementation_tree) {
    throw new Error('src/ differs from the frozen implementation');
  }
  const file = readFileSync(join(root, REGISTERED.questions));
  if (createHash('sha256').update(file).digest('hex') !== REGISTERED.questions_sha256) {
    throw new Error('the question file is not the registered one');
  }
  const questions = file.toString('utf8').split('\n').filter(line => line !== '').map(line => JSON.parse(line) as Question);
  const run = runExam(repo, REGISTERED.corpus_revision, questions);
  const result = {
    ...REGISTERED, node: process.version, documents: run.documents, records: run.records, load_ms: run.load_ms,
    measures: measures(run.rows), times_ms: {find: times(run.rows, 'find'), search: times(run.rows, 'search')},
    rows: run.rows,
  };
  writeFileSync(out, JSON.stringify(result, null, 1) + '\n', {flag: 'wx'});
  console.log(`corpus: ${run.documents} documents, ${run.records} records, loaded in ${run.load_ms} ms`);
  for (const m of result.measures) console.log(`${m.id} ${m.count}/${m.of} ${m.pass ? 'PASS' : 'FAIL'} (${m.threshold})`);
  console.log(JSON.stringify(result.times_ms));
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) main(process.argv.slice(2));
