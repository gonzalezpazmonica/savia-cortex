// The controls of the family `same-phrase`: checkers that decide without looking at the text, put into a copy of
// src/ in place of the withdrawal check, and the bank run over each one. A bank that passed one of them would not be
// measuring anything. Usage, after `npm ci`:
//   node --disable-warning=ExperimentalWarning --experimental-strip-types \
//     scripts/withdrawal_bank_comparators.ts --workdir <dir> [--seed <n>] [--jobs <n>] [--per-family <n>]
// Prints one row per checker: retired phrases that got in and valid ones that were stopped.
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { runBank } from './withdrawal_bank.ts';

const ROOT = fileURLToPath(new URL('..', import.meta.url));

// Each one says whether to stop a note, from the notes retired in the scenario (`rows`) and the one asked (`row`).
// Nothing could be retired if nothing could be saved first, so «stop all» means from the first retirement on.
export const COMPARATORS = [
  {name: 'pararlo todo', stops: 'rows.length > 0'},
  {name: 'no parar nada', stops: 'false'},
  {name: 'por tipo', stops: 'rows.some(gone => gone.kind === row.kind)'},
  {name: 'por fecha', stops: 'rows.some(gone => gone.date === row.date)'},
  {name: 'por origen', stops: 'rows.some(gone => gone.origin === row.origin)'},
];

// What to replace in src/store.ts. A restored instance does not hold the retired notes, so what was retired is noted
// beside the databases of the scenario.
const edits = (stops: string): Array<[string, string]> => [
  ["import { createHash, randomUUID } from 'node:crypto';", `import { createHash, randomUUID } from 'node:crypto';
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
const retiredNotes = (path: string) => join(dirname(path), 'comparator.jsonl');
function stops(path: string, row: {kind: unknown; date: unknown; origin: unknown}): boolean {
  const rows: Array<typeof row> = existsSync(retiredNotes(path)) ?
    readFileSync(retiredNotes(path), 'utf8').split('\\n').filter(Boolean).map(line => JSON.parse(line)) : [];
  return ${stops};
}`],
  ['      this.ledger.pending.push(ledgers.entry(this.db, this.ledger, namespace, name));',
    `      this.ledger.pending.push(ledgers.entry(this.db, this.ledger, namespace, name));
      appendFileSync(retiredNotes(this.path), JSON.stringify(this.db.prepare(
        'SELECT kind, observed_at AS date, source_ref AS origin FROM records WHERE namespace=? AND id=?')
        .get(namespace, name)) + '\\n');`],
  // A correction looks once more before it stores: here only the comparator looks.
  ['      if (replaced.length > 0) this.checkWithdrawn(scope.namespace, item.text, item.despite, true);\n', ''],
  ['const answer = this.checkWithdrawn(scope.namespace, text, despite, replaces, replacing && waits);',
    `if (stops(this.path, {kind: labels.kind, date: observed_at, origin: source_ref})) {
        throw new WithdrawnBefore(['comparator'], 'stopped by the comparator');
      }
      const answer: Array<[string, string]> = [];`],
  ['      checkRestored(this.db, this.ledger, namespace, rows.filter(row => row.version === 1), this.options);',
    `      const refused = rows.filter(record => record.version === 1 &&
        stops(this.path, {kind: record.kind, date: record.observed_at, origin: record.source_ref}));
      if (refused.length > 0) throw new WithdrawnBefore(refused.map(record => record.id), 'stopped by the comparator');`],
];

// A copy of src/ with that checker, under `dir`.
function copyWith(dir: string, stops: string): string {
  const copy = join(dir, 'root');
  cpSync(join(ROOT, 'src'), join(copy, 'src'), {recursive: true});
  cpSync(join(ROOT, 'package.json'), join(copy, 'package.json'));
  const sdk = createRequire(import.meta.url).resolve('@modelcontextprotocol/sdk/client/index.js');
  symlinkSync(sdk.slice(0, sdk.lastIndexOf(`${sep}node_modules${sep}`) + '/node_modules'.length), join(copy, 'node_modules'));
  const file = join(copy, 'src', 'store.ts');
  let source = readFileSync(file, 'utf8');
  for (const [from, to] of edits(stops)) {
    if (source.split(from).length !== 2) throw new Error(`not in src/store.ts exactly once: ${from}`);
    source = source.replace(from, () => to);
  }
  writeFileSync(file, source);
  return copy;
}

// `checkers` names the ones to run; all of them unless it is given.
export async function compare(options: {workdir: string; seed?: number; jobs?: number; perFamily?: number; checkers?: string[]}) {
  mkdirSync(options.workdir, {recursive: true});
  const table = [];
  // One at a time: a run of the bank sets variables of this process.
  for (const comparator of [undefined, ...COMPARATORS]) {
    if (options.checkers && !options.checkers.includes(comparator?.name ?? 'actual')) continue;
    const dir = mkdtempSync(join(resolve(options.workdir), 'comparator-'));
    try {
      const report = await runBank({...options, workdir: join(dir, 'work'), families: ['same-phrase'],
        src: comparator && copyWith(dir, comparator.stops)});
      table.push({checker: comparator?.name ?? 'actual', ...report.attempts, scenarios: report.scenarios,
        invalid: report.invalid});
    } finally {
      rmSync(dir, {recursive: true, force: true});
    }
  }
  return table;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const {values} = parseArgs({options: {
    workdir: {type: 'string'}, seed: {type: 'string'}, jobs: {type: 'string'}, 'per-family': {type: 'string'},
  }});
  const number = (value: string | undefined) => value === undefined ? undefined : Number(value);
  const numbers = [values.seed, values.jobs, values['per-family']].map(number);
  if (!values.workdir || numbers.some(n => n !== undefined && (!Number.isSafeInteger(n) || n < 1))) {
    process.stderr.write('Usage: withdrawal_bank_comparators.ts --workdir <dir> [--seed <n>] [--jobs <n>] [--per-family <n>]\n');
    process.exit(2);
  }
  process.stdout.write(JSON.stringify(await compare({workdir: values.workdir, seed: numbers[0], jobs: numbers[1],
    perFamily: numbers[2]}), null, 2) + '\n');
}
