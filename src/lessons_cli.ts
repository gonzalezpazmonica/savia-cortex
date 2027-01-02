// SC-004 annex A1 (PROPOSED): `cortex lessons`. `look` says what has repeated and `propose` takes to the tidy tray the lessons that
// come on standard input. Seeing them, answering and undoing are those of the tray: `cortex ordenar`. See docs/contracts/episodes-v0.md.
import { existsSync } from 'node:fs';
import { CortexError } from './errors.ts';
import { isExpired, loadIdentity } from './identity.ts';
import { lessonReader, look, type LookReply, MIN_CASES, propose, type ProposeReply } from './lessons.ts';
import { Store } from './store.ts';
import { casesText, count, episodesText, openTray, quote, readOrder, safeJson } from './tidy_cli.ts';

export const LESSONS_USAGE = `Usage: cortex lessons look <scope.json> <database> <proposal-store> <episode-file> [--min <n>] [--json]
       cortex lessons propose <scope.json> <database> <proposal-store> <episode-file> [--json] < lessons.json
`;

type Args = {verb: 'look' | 'propose'; paths: string[]; json: boolean; min: number};
function parse([verb, ...argv]: string[]): Args | undefined {
  if (verb !== 'look' && verb !== 'propose') return undefined;
  const paths: string[] = [];
  let json = false, min: number | undefined;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--json' && !json) json = true;
    else if (argv[i] === '--min' && verb === 'look' && min === undefined && /^\d{1,3}$/.test(argv[i + 1] ?? '')) min = Number(argv[++i]);
    else if (!argv[i] || argv[i].startsWith('--')) return undefined;
    else paths.push(argv[i]);
  }
  return paths.length === 4 ? {verb, paths, json, min: min ?? MIN_CASES} : undefined;
}

const waitingText = (waiting: string[]) => waiting.length === 0 ? [] :
  [`  Ya ${count(waiting.length, 'lección espera', 'lecciones esperan')} tu respuesta: «cortex ordenar ver» con lesson.`];

function lookText({min, repeated, repeated_operations = [], answered, short_of_proof}: LookReply): string {
  const lines = repeated.length + repeated_operations.length === 0 ? [`Nada nuevo ha acabado mal ${min} veces o más con la misma intención y una prueba distinta cada vez.`] : [];
  for (const {intent, project, cases, told, episodes, ended_otherwise, inconclusive, waiting} of repeated) {
    lines.push(`Esto se ha repetido: ${casesText(cases, told)} (los que tienen la misma prueba cuentan como uno). Intención y proyecto:`, quote(intent), quote(project ?? '(sin proyecto)'),
      ...episodesText('Acabaron mal:', episodes), ...episodesText('Con la misma intención, acabaron al revés:', ended_otherwise),
      ...episodesText('Con la misma intención, no concluyentes:', inconclusive),
      ...waitingText(waiting), '');
  }
  for (const {operation_id, result_class, project, cases, told, episodes, ended_otherwise, inconclusive, waiting} of repeated_operations) {
    lines.push(`En una misma operación se ha repetido la misma clase de resultado: ${casesText(cases, told)} (los que tienen la misma prueba cuentan como uno). Operación, clase y proyecto:`,
      quote(operation_id), quote(result_class), quote(project ?? '(sin proyecto)'),
      ...episodesText('Acabaron mal:', episodes), ...episodesText('En la misma operación, acabaron al revés:', ended_otherwise),
      ...episodesText('En la misma operación, no concluyentes:', inconclusive), ...waitingText(waiting), '');
  }
  if (answered > 0) lines.push(`${count(answered, 'repetición más ya la respondiste', 'repeticiones más ya las respondiste')} y no hay nada nuevo.`);
  if (short_of_proof > 0) lines.push(`${count(short_of_proof, 'repetición más solo llega', 'repeticiones más solo llegan')} a ${min} contando relatos sin prueba.`);
  if (repeated.length + repeated_operations.length > 0) lines.push('Cortex no escribe la lección: si ves una, propónla tú o tu asistente con «cortex lessons propose».');
  return lines.join('\n') + '\n';
}

const OUTCOMES: Record<ProposeReply['lessons'][number]['outcome'], string> = {added: 'espera en la bandeja', already_waiting: 'ya estaba esperando en la bandeja',
  already_saved: 'ya hay una nota que dice lo mismo', answered_before: 'ya la respondiste, y no trae ningún caso nuevo de lo mismo',
  left_out: 'no cabe: responde antes a las que esperan'};
const proposeText = ({lessons}: ProposeReply) => [...lessons.map(({outcome, proposal_id}, i) => `Lección ${i + 1}: ${OUTCOMES[outcome]}${proposal_id ? ` (${proposal_id})` : ''}.`),
  'Nada se usa para responder hasta que lo apruebes. Para verlas: «cortex ordenar ver» con lesson.'].join('\n') + '\n';

export async function lessonsCommand(argv: string[]) {
  const args = parse(argv);
  if (!args) {
    process.stderr.write(LESSONS_USAGE);
    process.exitCode = 2;
    return;
  }
  const [scopePath, database, proposals, episodes] = args.paths;
  const identity = loadIdentity(scopePath);
  if (isExpired(identity)) throw new CortexError('IDENTITY_EXPIRED');
  const {scope} = identity;
  const input = args.verb === 'propose' ? await readOrder() : undefined;
  // A mistyped path creates no file. The tray is made by the first proposal, once the episodes are there.
  if (!existsSync(database)) throw new CortexError('UNAVAILABLE', 'there is no database at that path');
  if (!existsSync(episodes)) throw new CortexError('UNAVAILABLE', 'there is no episode file at that path');
  const print = (value: object, text: string) => process.stdout.write(args.json ? safeJson(value) + '\n' : text);
  // Without a tray, nothing has been answered.
  const tray = args.verb === 'propose' || existsSync(proposals) ? openTray(proposals, database, lessonReader(database)) : undefined;
  try {
    // Read-only: neither verb changes a note.
    const main = new Store(database, true);
    try {
      if (args.verb === 'propose') {
        const reply = propose(tray!, main, scope, {database, episodes}, input);
        print(reply, proposeText(reply));
        if (reply.lessons.some(({outcome}) => outcome === 'left_out')) process.exitCode = 1;
      } else {
        const reply = look(tray, main, scope, {database, episodes}, args.min);
        print(reply, lookText(reply));
      }
    } finally {
      for (const warning of main.warnings) process.stderr.write(JSON.stringify(warning) + '\n');
      main.close();
    }
  } finally {
    tray?.close();
  }
}
