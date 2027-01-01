// `cortex controles`, SC-035 and docs/guides/control-questions.md. As with `cortex proposals`, it is where the person says
// yes, and it does not resist whoever can run commands as the person. It prints references and questions, never a note.
import { existsSync } from 'node:fs';
import { ask, type Result, summary, withdrawn } from './control.ts';
import { accept, type Draft, drafts, openTray, propose, reject } from './control_tray.ts';
import { CortexError } from './errors.ts';
import { isExpired, loadIdentity } from './identity.ts';
import { visible } from './proposal_view.ts';
import type { Scope } from './schema.ts';
import { Store } from './store.ts';

export const CONTROL_USAGE = `Usage: cortex controles pasar <scope.json> <database> [--json]
       cortex controles lista <scope.json> <database>
       cortex controles guardar <scope.json> <database> <proposal-store> <--buscar|--encontrar> <question> [--espera <id>]... [--sin <id>]...
       cortex controles actualizar <scope.json> <database> <proposal-store> <id> [--espera <id>]... [--sin <id>]...
       cortex controles borrar <scope.json> <database> <proposal-store> <id>
       cortex controles pendientes <scope.json> <database> <proposal-store>
       cortex controles <aceptar|rechazar> <scope.json> <database> <proposal-store> <draft_id>
`;

const VERBS = ['pasar', 'lista', 'guardar', 'actualizar', 'borrar', 'pendientes', 'aceptar', 'rechazar'] as const;

function parse(argv: string[]) {
  const positional: string[] = [];
  const expect: string[] = [], absent: string[] = [];
  let json = false, read: 'search' | 'find' | undefined, question: string | undefined;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--json') json = true;
    else if ((arg === '--buscar' || arg === '--encontrar') && !read && argv[i + 1]) {
      read = arg === '--buscar' ? 'search' : 'find';
      question = argv[++i];
    } else if ((arg === '--espera' || arg === '--sin') && argv[i + 1]) (arg === '--sin' ? absent : expect).push(argv[++i]);
    else if (arg.startsWith('--')) return undefined;
    else positional.push(arg);
  }
  const verb = VERBS.find(name => name === positional[0]);
  const [, scopePath, database, queue, id] = positional;
  const reading = verb === 'pasar' || verb === 'lista';
  const counts = reading ? [3, 4] : verb === 'guardar' || verb === 'pendientes' ? [4] : [5];
  if (!verb || !counts.includes(positional.length) || (verb === 'guardar') !== (read !== undefined) ||
      (expect.length + absent.length > 0 && verb !== 'guardar' && verb !== 'actualizar')) return undefined;
  return {verb, scopePath, database, queue, id, json, read, question,
    ...(expect.length > 0 ? {expect} : {}), ...(absent.length > 0 ? {absent} : {})};
}

// Without the text of a question that says something withdrawn.
function shown<T extends {question: string}>(store: Store, {namespace}: Scope, held: T[]) {
  const barred = withdrawn(store, namespace, [], held.map(one => one.question)).texts;
  return held.map(one => barred.has(one.question) ? {...one, question: null} : one);
}

const line = (value: string | null) => value === null ? '(texto retenido: dice algo que se retiró)' : `«${visible(value, true).shown}»`;
const WENT = {withdrawn: 'se retiró', set_aside: 'se apartó', replaced: 'se corrigió, y sale la que la sustituye'};

function said({id, question, outcome, missing, extra, left}: Result): string[] {
  const word = {same: 'igual', changed: 'DISTINTA', expected_left: 'igual salvo lo que se dejó de usar', not_asked: 'NO SE PUDO PREGUNTAR'}[outcome];
  return [`${word}: ${line(question)} (${id})`,
    ...missing.map(note => `  falta ${note}`), ...extra.map(note => `  sobra ${note}`),
    ...left.map(({record_id, how}) => `  la nota esperada ${WENT[how]}: ${record_id}`),
    ...(left.length > 0 ? [`  para actualizar lo esperado, como propuesta: cortex controles actualizar <scope.json> <base> <bandeja> ${id}`] : [])];
}

export function controlCommand(argv: string[]) {
  const args = parse(argv);
  if (!args) {
    process.stderr.write(CONTROL_USAGE);
    process.exitCode = 2;
    return;
  }
  const identity = loadIdentity(args.scopePath);
  if (isExpired(identity)) throw new CortexError('IDENTITY_EXPIRED');
  const {scope} = identity;
  if (!existsSync(args.database)) throw new CortexError('UNAVAILABLE', 'there is no database at that path');
  const print = (data: object) => process.stdout.write(JSON.stringify({schema_version: 1, ...data}) + '\n');
  const {verb} = args;
  // Only a yes writes in the memory.
  const main = new Store(args.database, verb !== 'aceptar');
  try {
    if (verb === 'pasar') {
      const result = summary(ask(main, scope));
      if (args.json) print(result);
      else process.stdout.write([`Preguntas de control: ${result.total}. Distintas: ${result.changed}.`, ...result.results.flatMap(said)].join('\n') + '\n');
      if (result.results.some(row => row.outcome === 'changed' || row.outcome === 'not_asked')) process.exitCode = 1;
    } else if (verb === 'lista') {
      print({questions: shown(main, scope, main.controlQuestions(scope.namespace))});
    } else {
      // A database from before the restore mark gets it from any command that writes: the tray needs it.
      if (main.restoreMark() === undefined) new Store(args.database).close();
      const tray = openTray(args.queue, args.database);
      try {
        const {expect, absent, read, question, id} = args;
        const one = (draft: Draft) => print({state: 'PENDING', ...shown(main, scope, [draft])[0]});
        if (verb === 'pendientes') print({drafts: shown(main, scope, drafts(tray, scope))});
        else if (verb === 'guardar') one(propose(main, tray, scope, {question, read, expect, absent}));
        else if (verb === 'actualizar') one(propose(main, tray, scope, {replaces: id, expect, absent}));
        else if (verb === 'borrar') one(propose(main, tray, scope, {replaces: id, remove: true}));
        else if (verb === 'aceptar') print(accept(main, tray, scope, id));
        else print(reject(tray, scope, id));
      } finally { tray.close(); }
    }
  } finally {
    for (const warning of main.warnings) process.stderr.write(JSON.stringify(warning) + '\n');
    main.close();
  }
}
