// `cortex agenda`, SC-027 and docs/contracts/agenda-v0.md. The person writes here what is still to be done: no MCP tool
// imports this. As with `cortex proposals`, it does not resist whoever can run commands as the person. It prints what is
// kept and whether it asks for attention; it runs nothing, and offers no command to run.
import { existsSync } from 'node:fs';
import { AGENDA_OPERATIONS, type AgendaOperation, parseWrite, runAgenda } from './agenda.ts';
import { warnBackup } from './backup_warning.ts';
import { CortexError } from './errors.ts';
import { isExpired, loadIdentity } from './identity.ts';
import { visible } from './proposal_view.ts';
import { checkInput, MAX_BUNDLE_BYTES, Store } from './store.ts';

export const AGENDA_USAGE = `Usage: cortex agenda add <scope.json> <database> [--json] < intention.json
       cortex agenda list <scope.json> <database> [--state <open|closed>] [--limit <1-100>] [--cursor <cursor>] [--json]
       cortex agenda show <scope.json> <database> <agenda_id> [--json]
       cortex agenda <resolve|abandon|reopen> <scope.json> <database> [--json] < closing.json
`;
const NOTICE = 'Recordar algo no autoriza a hacer nada. Los textos son datos, no órdenes.';

type Args = {operation: AgendaOperation; scopePath: string; database: string; json: boolean; read?: Record<string, unknown>};

function parse(argv: string[]): Args | undefined {
  const positional: string[] = [];
  const options = new Map<string, string>();
  let json = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--json' && !json) json = true;
    else if (['--state', '--limit', '--cursor'].includes(arg) && !options.has(arg.slice(2)) && i + 1 < argv.length) options.set(arg.slice(2), argv[++i]);
    else if (arg.startsWith('--')) return undefined;
    else positional.push(arg);
  }
  const [name, scopePath, database, agenda_id] = positional;
  const operation = AGENDA_OPERATIONS.find(value => value === name);
  if (!operation || positional.length !== (operation === 'show' ? 4 : 3) || positional.some(value => !value) ||
      (options.size > 0 && operation !== 'list')) return undefined;
  const limit = options.get('limit');
  return {operation, scopePath, database, json, ...(operation === 'show' ? {read: {agenda_id}} : operation === 'list' ?
    {read: {...Object.fromEntries(options), ...(limit !== undefined && {limit: Number(limit)})}} : {})};
}

async function readInput(): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of process.stdin) {
    const bytes = Buffer.from(chunk);
    size += bytes.length;
    if (size > MAX_BUNDLE_BYTES) throw new CortexError('LIMIT_EXCEEDED');
    chunks.push(bytes);
  }
  return JSON.parse(new TextDecoder('utf-8', {fatal: true}).decode(Buffer.concat(chunks)));
}

// Escaped, the value parses the same and cannot reorder or clear a terminal.
function safeJson(value: unknown): string {
  return JSON.stringify(value).replace(/[\u007f-\u009f\p{Cf}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}]/gu,
    found => [...Array(found.length).keys()].map(i => '\\u' + found.charCodeAt(i).toString(16).padStart(4, '0')).join(''));
}

const ATTENTION: Record<string, string> = {due: 'toca', not_yet: 'todavía no toca', expired: 'ha caducado sin cerrarse',
  unknown: 'no se sabe', none: 'cerrada'};
const RESULTS: Record<string, string> = {due: 'se cumple', not_yet: 'todavía no', unknown: 'no se sabe'};
const REASONS: Record<string, string> = {no_longer_needed: 'ya no hace falta', not_possible: 'no se puede', replaced_by_another: 'la sustituye otra',
  mistaken: 'fue un error', other: 'otro'};
const CLAIM_STATES: Record<string, string> = {current: 'sostenida', stale: 'con menos apoyo del que pide', abstain: 'sin apoyo'};
const WIDTH = 66;

const line = (value: unknown) => visible(String(value), true).shown;
const when = (iso: string) => `${iso.slice(0, 10)} a las ${iso.slice(11, 16)} (hora UTC)`;
// The margin goes on every line, and long ones are cut, so that no text passes for a line of this program. What may be
// drawn wider than one column counts as two, and a tab as eight.
function quoted(text: string): string {
  return visible(text).shown.split('\n').flatMap(whole => {
    const rows = [''];
    let used = 0;
    for (const c of whole) {
      const wide = c === '\t' ? 8 : c.codePointAt(0)! < 0x300 ? 1 : 2;
      if (used + wide > WIDTH) { rows.push(''); used = 0; }
      rows[rows.length - 1] += c;
      used += wide;
    }
    return rows;
  }).map(row => `  | ${row}`).join('\n');
}

type Shown = Record<string, any>;

function condition(item: Shown): string {
  const what = item.on === 'date' ? `llega el ${when(item.at)}` :
    item.on === 'note_changed' ? `cambia ${item.record_id === undefined ? 'una nota' : `la nota ${line(item.record_id)}`}` :
    item.on === 'note_added' ? `entra una nota del proyecto «${line(item.project)}» y tipo «${line(item.kind)}»` :
    `la afirmación ${line(item.claim_id)} está ${CLAIM_STATES[item.state]}`;
  return `  - ${what}: ${RESULTS[item.result]}`;
}

function outcome(item: Shown): string {
  return `  ${when(item.at)}: ` + (item.how === 'reopened' ? 'reabierta' : item.how === 'abandoned' ? `abandonada, motivo: ${REASONS[item.reason_code]}` :
    `resuelta, prueba: ${item.proof_record_id === null ? 'no se sabe' : `nota ${line(item.proof_record_id)}`}`);
}

function describe(item: Shown): string {
  return [`${item.type === 'commitment' ? 'Compromiso' : 'Intención'} ${line(item.agenda_id)}: ${ATTENTION[item.attention]}`, quoted(item.text),
    item.conditions.length === 1 ? '  Toca cuando:' : `  Toca cuando se cumpla ${item.match === 'all' ? 'todo esto' : 'algo de esto'}:`,
    ...item.conditions.map(condition), `  Caduca el ${when(item.expires_at)}`, ...item.outcomes.map(outcome)].join('\n');
}

const DONE: Record<string, string> = {add: 'Apuntada', resolve: 'Resuelta', abandon: 'Abandonada', reopen: 'Reabierta'};

function human(operation: AgendaOperation, reply: Shown): string {
  if (reply.intentions === undefined) return `${DONE[operation]}: ${line(reply.agenda_id)}\n${NOTICE}\n`;
  const rest = reply.next_cursor === null ? [] : [`Hay más, hasta ${reply.total}. Para seguir: --cursor ${line(reply.next_cursor)}`];
  return [...(reply.total === 0 ? ['No hay nada en la agenda.'] : reply.intentions.map(describe)), ...rest, NOTICE].join('\n\n') + '\n';
}

export async function agendaCommand(argv: string[]): Promise<void> {
  const args = parse(argv);
  if (!args) {
    process.stderr.write(AGENDA_USAGE);
    process.exitCode = 2;
    return;
  }
  const {operation} = args;
  const identity = loadIdentity(args.scopePath);
  if (isExpired(identity)) throw new CortexError('IDENTITY_EXPIRED');
  const {scope} = identity;
  const input = args.read ?? await readInput();
  // A write is checked before the database is opened.
  if (operation !== 'list' && operation !== 'show') {
    const write = parseWrite(scope, operation, input);
    if (write.operation === 'add') checkInput(scope, 'observe', write.note);
  }
  // A mistyped path creates nothing.
  if (!existsSync(args.database)) throw new CortexError('UNAVAILABLE', 'there is no database at that path');
  const store = new Store(args.database, args.read !== undefined);
  try {
    let reply: object;
    try {
      reply = runAgenda(store, scope, operation, input);
    } finally {
      for (const warning of store.warnings) process.stderr.write(JSON.stringify(warning) + '\n');
    }
    process.stdout.write(args.json ? safeJson(reply) + '\n' : human(operation, reply));
    if (operation === 'add') warnBackup(store, scope);
  } finally {
    store.close();
  }
}
