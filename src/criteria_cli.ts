// SC-029: `cortex criterio`, the criteria from the terminal: lista, ver, proponer, cambiar, aprobar, rechazar, mantener and revocar.
// docs/guides/criteria.md explains it. The form of a conversation (src/criteria_form.ts) runs this same command.
import { existsSync } from 'node:fs';
import { CLASS_NAMES, CLASSES, type Class } from './criteria.ts';
import { approve, type CaseNote, decline, draft, keep, notesUsed, type Overview, overview, type Pending, revoke, type Seen, showPending } from './criteria_tray.ts';
import { CortexError } from './errors.ts';
import { isExpired, loadIdentity } from './identity.ts';
import { Store } from './store.ts';
import { count, monthOf, one, open, quote, safeJson } from './tidy_cli.ts';

const RULE = `--tipo <${CLASS_NAMES.join('|')}> --accion <${[...new Set(CLASS_NAMES.flatMap(kind => [...CLASSES[kind].actions]))].join('|')}>
                       [--proyecto <nombre> | --sin-proyecto] [--origen <source_ref>] [--dias <n>]`;
export const CRITERIA_USAGE = `Usage: cortex criterio lista <scope.json> <database> <proposal-store> [--json]
       cortex criterio ver <scope.json> <database> <proposal-store> <criterion_id|draft_id> [--json]
       cortex criterio proponer <scope.json> <database> <proposal-store> [--json]
                       ${RULE}
       cortex criterio cambiar <scope.json> <database> <proposal-store> <criterion_id> [--json]
                       ${RULE}
       cortex criterio aprobar <scope.json> <database> <proposal-store> <draft_id> --hash <hash> [--json]
       cortex criterio rechazar <scope.json> <database> <proposal-store> <draft_id> [--json]
       cortex criterio mantener|revocar <scope.json> <database> <proposal-store> <criterion_id> [--json]
`;

const VERBS = ['lista', 'ver', 'proponer', 'cambiar', 'aprobar', 'rechazar', 'mantener', 'revocar'] as const;
type Verb = typeof VERBS[number];
type Args = {verb: Verb; scopePath: string; database: string; proposals: string; id: string; json: boolean; hash: string; rule: Record<string, unknown>};
const OPTIONS: Record<string, string> = {'--tipo': 'kind', '--accion': 'action', '--proyecto': 'project', '--origen': 'source_ref', '--dias': 'older_than_days'};

function parse([first, ...argv]: string[]): Args | undefined {
  const verb = VERBS.find(name => name === first);
  const positional: string[] = [];
  const rule: Args['rule'] = {};
  let json = false, hash: string | undefined;
  const ruled = verb === 'proponer' || verb === 'cambiar';
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const key = Object.hasOwn(OPTIONS, arg) ? OPTIONS[arg] : undefined;
    if (arg === '--json' && !json) json = true;
    else if (arg === '--hash' && verb === 'aprobar' && hash === undefined && argv[i + 1]) hash = argv[++i];
    else if (arg === '--sin-proyecto' && ruled && rule.project === undefined) rule.project = null;
    else if (key && ruled && rule[key] === undefined && argv[i + 1] !== undefined && (key !== 'older_than_days' || /^\d{1,6}$/.test(argv[i + 1]))) {
      const value = argv[++i];
      rule[key] = key === 'older_than_days' ? Number(value) : value;
    } else if (arg.startsWith('--')) return undefined;
    else positional.push(arg);
  }
  const [scopePath, database, proposals, id = ''] = positional;
  if (!verb || positional.length !== (verb === 'lista' || verb === 'proponer' ? 3 : 4) || positional.some(value => !value) ||
      (verb === 'aprobar') !== (hash !== undefined) || (ruled && (rule.kind === undefined || rule.action === undefined))) return undefined;
  return {verb, scopePath, database, proposals, id, json, hash: hash ?? '', rule};
}

const WHO: Record<Pending['by'], string> = {cortex: 'Lo propone Cortex, porque has respondido igual las últimas veces', assistant: 'Lo propuso un asistente',
  person: 'Lo escribiste tú'};
const STATES: Record<Seen['state'], string> = {active: 'vigente', paused: 'parado: has deshecho lo que hizo', revoked: 'revocado'};
const day = (iso: string) => iso.slice(0, 10);
const HIDDEN = 'Su texto nombra algo que se retiró: ni se enseña ni se aplica.';
const GONE = 'Su texto nombra algo que se retiró: ni se enseña ni se puede aprobar.';

const notesText = (notes: CaseNote[]) => notes.map(({record_id, text, stayed}) => `    ${stayed ? 'Se quedó' : 'Nota'} ${one(record_id)}:\n${quote(text!)}`);

function criterionText(it: Seen): string[] {
  const {criterion_id, state, text, approved_at, times, undone} = it;
  return [`${criterion_id}  (${STATES[state]}, de ${monthOf(approved_at)})`, text === null ? `  ${HIDDEN}` : quote(text),
    `  ${times === 0 ? 'Todavía no ha actuado' : `ha actuado ${count(times, 'vez', 'veces')}`}${undone === 0 ? '' : `, ${count(undone, 'deshecha', 'deshechas')}`}.`];
}

function listText({criteria, pending, clashes}: Overview): string {
  const lines = criteria.length === 0 ? ['No tienes ningún criterio. Cada propuesta de limpieza espera tu respuesta.'] : ['Tus criterios:', ...criteria.flatMap(it => ['', ...criterionText(it)])];
  if (criteria.some(it => it.state === 'paused')) lines.push('', 'Los parados esperan que digas si se mantienen («mantener»), se cambian («cambiar») o se retiran («revocar»).');
  if (pending.length > 0) lines.push('', 'Esperan tu sí. No hacen nada hasta entonces; míralos con «cortex criterio ver»:');
  for (const {draft_id, by, text, cases} of pending) lines.push('', `${draft_id}  ${WHO[by]}${cases.length === 0 ? '' : ` (${cases.length} casos)`}.`, text === null ? `  ${GONE}` : quote(text));
  if (clashes.length > 0) lines.push('', 'Propuestas en las que chocan dos criterios; las decides tú:');
  for (const {proposal_id, criteria: which} of clashes) lines.push(`  ${proposal_id}: ${which.join(' y ')}`);
  return lines.join('\n') + '\n';
}

function pendingText({draft_id, by, text, hash, replaces, cases, covers}: Pending & {covers: number}): string {
  if (text === null) return `${WHO[by]}. ${GONE}\nPara quitarlo: «cortex criterio rechazar» con ${draft_id}\n`;
  const lines = [`${WHO[by]}. Si dices que sí, desde entonces Cortex hará solo esto:`, '', quote(text), '',
    `Ahora mismo resolvería ${count(covers, 'propuesta que espera', 'propuestas que esperan')}. Lo que haga queda anotado y se puede deshacer.`];
  if (replaces !== null) lines.push(`Ocupa el lugar de ${one(replaces)}, que queda revocado.`);
  if (cases.length > 0) lines.push('', 'Se basa en estas respuestas tuyas:');
  for (const it of cases) lines.push(`  ${day(it.answered_at)}, tarjeta ${it.proposal_id}`, ...notesText(it.notes));
  lines.push('', `Para decir que sí: «cortex criterio aprobar» con ${draft_id} --hash ${hash}`, `Para decir que no: «cortex criterio rechazar» con ${draft_id}`);
  return lines.join('\n') + '\n';
}

function usedText(it: Seen, notes: Array<CaseNote[] | null>): string {
  const lines = criterionText(it);
  it.uses.forEach((use, i) => lines.push('', `  ${day(use.at)}, tarjeta ${use.proposal_id}${use.undone ? ', deshecha' : ''}`,
    ...(notes[i] === null ? [`    Notas ${use.record_ids.join(' y ')}: no se enseñan, porque algo suyo se retiró.`] : notesText(notes[i]!))));
  if (it.uses.some(use => !use.undone)) lines.push('', `Para deshacerlo: «cortex ordenar deshacer» con el número de una tarjeta, o con ${it.criterion_id} para todas.`);
  return lines.join('\n') + '\n';
}

export async function criteriaCommand(argv: string[], door: 'terminal' | 'form' = 'terminal') {
  const args = parse(argv);
  if (!args) {
    process.stderr.write(CRITERIA_USAGE);
    process.exitCode = 2;
    return;
  }
  const identity = loadIdentity(args.scopePath);
  if (isExpired(identity)) throw new CortexError('IDENTITY_EXPIRED');
  const {scope} = identity;
  // A mistyped path creates neither file.
  if (!existsSync(args.database)) throw new CortexError('UNAVAILABLE', 'there is no database at that path');
  if (!existsSync(args.proposals)) throw new CortexError('UNAVAILABLE', 'there is no proposal store at that path');
  const print = (value: object, text: string) => process.stdout.write(args.json ? safeJson({schema_version: 1, ...value}) + '\n' : text);
  const tray = open(args);
  try {
    const main = new Store(args.database, ['lista', 'ver', 'proponer', 'cambiar', 'rechazar'].includes(args.verb));
    const {id} = args;
    const also = (resolved: string[]) => resolved.length === 0 ? '' : ` Ya ha resuelto ${count(resolved.length, 'propuesta que esperaba', 'propuestas que esperaban')}.`;
    try {
      if (args.verb === 'lista') {
        const view = overview(tray, main, scope);
        print(view, listText(view));
      } else if (args.verb === 'ver') {
        const seen = overview(tray, main, scope).criteria.find(it => it.criterion_id === id);
        if (seen) {
          const notes = notesUsed(main, scope, seen.uses);
          print({...seen, notes}, usedText(seen, notes));
        } else {
          const pending = showPending(tray, main, scope, id);
          print(pending, pendingText(pending));
        }
      } else if (args.verb === 'proponer' || args.verb === 'cambiar') {
        const made = draft(tray, main, scope, args.rule, 'person', args.verb === 'cambiar' ? id : null);
        const pending = showPending(tray, main, scope, made.draft_id);
        print(pending, pendingText(pending));
      } else if (args.verb === 'aprobar') {
        const done = approve(tray, main, scope, id, args.hash, door);
        print(done, `${done.already ? 'Ya estaba aprobado' : 'Aprobado'}: ${id}.${also(done.resolved)}\n`);
      } else if (args.verb === 'rechazar') {
        decline(tray, main, scope, id);
        print({draft_id: id, declined: true}, 'No se guarda. Cortex no volverá a proponerlo.\n');
      } else if (args.verb === 'mantener') {
        const resolved = keep(tray, main, scope, id);
        print({criterion_id: id, state: 'active', resolved}, `Se mantiene: ${id}.${also(resolved)}\n`);
      } else {
        revoke(tray, main, scope, id);
        print({criterion_id: id, state: 'revoked'}, `Revocado: ${id}. Ya no actúa. Lo que hizo sigue hecho; para deshacerlo: «cortex ordenar deshacer» con ese número.\n`);
      }
      if (main.mirrorLinked) process.stderr.write(JSON.stringify({warning: 'WITHDRAWAL_MIRROR_NOT_WRITTEN'}) + '\n');
    } finally {
      for (const warning of main.warnings) process.stderr.write(JSON.stringify(warning) + '\n');
      main.close();
    }
  } finally {
    tray.close();
  }
}
