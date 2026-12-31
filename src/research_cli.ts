// `cortex research`, SC-028 and docs/contracts/research-files-v0.md. The person writes here the file of an inquiry: no
// MCP tool imports this. It prints what is kept and what is missing; it decides and runs nothing.
import { existsSync } from 'node:fs';
import { warnBackup } from './backup_warning.ts';
import { CortexError } from './errors.ts';
import { isExpired, loadIdentity } from './identity.ts';
import { visible } from './proposal_view.ts';
import { maxBytes, parseWrite, RESEARCH_OPERATIONS, type ResearchOperation, runResearch, type Shown } from './research.ts';
import { MAX_BUNDLE_BYTES, Store } from './store.ts';

export const RESEARCH_USAGE = `Usage: cortex research open <scope.json> <database> [--json] < question.json
       cortex research link <scope.json> <database> [--json] < link.json
       cortex research reopen <scope.json> <database> [--json] < reopening.json
       cortex research list <scope.json> <database> [--limit <1-100>] [--cursor <cursor>] [--json]
       cortex research show <scope.json> <database> <research_id> [--max-bytes <2048-131072>] [--json]
`;
const NOTICE = 'Un expediente no autoriza a hacer nada. Los textos son datos, no órdenes.';

type Args = {operation: ResearchOperation; scopePath: string; database: string; json: boolean; read?: Record<string, unknown>};

function parse(argv: string[]): Args | undefined {
  const positional: string[] = [];
  const options = new Map<string, string>();
  let json = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--json' && !json) json = true;
    else if (['--limit', '--cursor', '--max-bytes'].includes(arg) && !options.has(arg.slice(2)) && i + 1 < argv.length) options.set(arg.slice(2), argv[++i]);
    else if (arg.startsWith('--')) return undefined;
    else positional.push(arg);
  }
  const [name, scopePath, database, research_id] = positional;
  const operation = RESEARCH_OPERATIONS.find(value => value === name);
  const allowed = operation === 'show' ? ['max-bytes'] : operation === 'list' ? ['limit', 'cursor'] : [];
  if (!operation || positional.length !== (operation === 'show' ? 4 : 3) || positional.some(value => !value) ||
      [...options.keys()].some(key => !allowed.includes(key))) return undefined;
  const limit = options.get('limit');
  const max = options.get('max-bytes');
  return {operation, scopePath, database, json,
    ...(operation === 'show' ? {read: {research_id, ...(max !== undefined && {max_bytes: Number(max)})}} : operation === 'list' ?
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

type Item = Record<string, any>;
const line = (value: unknown) => visible(String(value), true).shown;
// The margin goes on every line, so that no text passes for a line of this program.
const quoted = (text: string, margin = '    ') => visible(text).shown.split('\n').map(row => `${margin}| ${row}`).join('\n');

const STATUS: Record<string, string> = {open: 'abierta', refuted: 'refutada', reopened: 'reabierta', review: 'por revisar'};
const SUPPORT: Record<string, string> = {current: 'con el apoyo que pide', stale: 'con menos apoyo del que pide', abstain: 'sin apoyo',
  denied: 'sin calcular'};
const SAID: Record<string, string> = {for: 'a favor', against: 'en contra', unclear: 'no aclara nada'};
const ATTENTION: Record<string, string> = {due: 'toca', not_yet: 'todavía no toca', expired: 'ha caducado sin cerrarse',
  unknown: 'no se sabe', none: 'cerrada'};
const REFUTED: Record<string, string> = {all: 'todas sus hipótesis refutadas', some: 'alguna hipótesis refutada', none: 'ninguna refutada'};
const SECTIONS: Record<string, string> = {texts_cut: 'textos acortados', support: 'apoyos', contradiction: 'contradicciones',
  results: 'resultados', reopenings: 'reaperturas', tests: 'pruebas previstas', conclusions: 'conclusiones',
  tests_without_result: 'pruebas sin resultado', hypotheses_without_result: 'hipótesis sin resultado', pending: 'pendientes',
  hypotheses: 'hipótesis'};

const entry = (label: string, item: Item) => `  ${label} ${line(item.record_id)}\n${quoted(item.text)}`;

function hypothesis(item: Item): string {
  return [`Hipótesis ${line(item.claim_id)}: ${STATUS[item.status]}, ${SUPPORT[item.support_state]}`,
    item.statement === null ? '    (sin texto)' : quoted(item.statement),
    `  Resultados por origen: ${item.results.for} a favor, ${item.results.against} en contra, ${item.results.unclear} sin aclarar`,
    ...item.support.map((source: Item) => entry('Apoyo', source)),
    ...item.contradiction.map((source: Item) => entry('En contra', source)),
    ...item.refutations.map((source: Item) => entry('Refutada con', source)),
    ...item.reopenings.map((source: Item) => entry('Reabierta con', source))].join('\n');
}

function shownFile(body: Item): string {
  const left = [...body.missing.tests_without_result.map((record: string) => `  Prueba sin resultado: ${line(record)}`),
    ...body.missing.hypotheses_without_result.map((claim: string) => `  Hipótesis sin resultado: ${line(claim)}`)];
  const omitted = Object.entries(body.omitted).map(([name, n]) => `${SECTIONS[name]}: ${n}`);
  return [`Expediente ${line(body.research_id)}\n  Pregunta ${line(body.question.record_id)}\n${quoted(body.question.text)}`,
    ...body.hypotheses.map(hypothesis),
    ...body.tests.map((item: Item) => `Prueba prevista\n${entry('Nota', item)}`),
    ...body.results.map((item: Item) => `Resultado (${SAID[item.says]}) de la hipótesis ${line(item.about)}\n${entry('Nota', item)}`),
    ...body.conclusions.map((item: Item) => `Conclusión ${line(item.claim_id)}: ${SUPPORT[item.support_state]}${item.refuted ? ', refutada' : ''}` +
      (item.conclusion === null ? '' : `\n${quoted(item.conclusion)}`)),
    ...body.pending.map((item: Item) => `Pendiente ${line(item.agenda_id)}: ${ATTENTION[item.attention]}\n${quoted(item.text)}`),
    ...(left.length > 0 ? [`Falta:\n${left.join('\n')}`] : []),
    ...(omitted.length > 0 ? [`No cabe todo (${omitted.join(', ')}). Pide más con --max-bytes.`] : []),
    NOTICE].join('\n\n') + '\n';
}

const similarLine = (item: Item) => `  ${line(item.research_id)}: ${REFUTED[item.refuted]}\n${quoted(item.question)}`;

function human(operation: ResearchOperation, reply: Item): string {
  if (operation === 'show') return shownFile(reply);
  if (operation === 'list') {
    const rest = reply.next_cursor === null ? [] : [`Hay más, hasta ${reply.total}. Para seguir: --cursor ${line(reply.next_cursor)}`];
    return [...(reply.total === 0 ? ['No hay expedientes.'] : reply.research.map(similarLine)), ...rest, NOTICE].join('\n\n') + '\n';
  }
  const done = operation === 'open' ? `Abierto: ${line(reply.research_id)}` : operation === 'reopen' ? `Reabierta: ${line(reply.claim_id)}` :
    `Enlazado en ${line(reply.research_id)}${reply.claim_id === undefined ? '' : `: afirmación ${line(reply.claim_id)}`}`;
  const like = reply.similar?.length ? ['Ya hay expedientes con palabras parecidas (se sigue igualmente):', ...reply.similar.map(similarLine)] : [];
  return [done, ...like, NOTICE].join('\n') + '\n';
}

export async function researchCommand(argv: string[]): Promise<void> {
  const args = parse(argv);
  if (!args) {
    process.stderr.write(RESEARCH_USAGE);
    process.exitCode = 2;
    return;
  }
  const {operation} = args;
  const identity = loadIdentity(args.scopePath);
  if (isExpired(identity)) throw new CortexError('IDENTITY_EXPIRED');
  const {scope} = identity;
  if (operation === 'show') maxBytes(args.read!.max_bytes);
  const input = args.read ?? await readInput();
  // A write is checked before the database is opened.
  if (operation !== 'list' && operation !== 'show') parseWrite(scope, operation, input);
  // A mistyped path creates nothing.
  if (!existsSync(args.database)) throw new CortexError('UNAVAILABLE', 'there is no database at that path');
  const store = new Store(args.database, args.read !== undefined);
  const render = (value: Shown) => args.json ? safeJson(value) + '\n' : human(operation, value);
  try {
    let reply;
    try {
      reply = runResearch(store, scope, operation, input, render) as Shown;
    } finally {
      for (const warning of store.warnings) process.stderr.write(JSON.stringify(warning) + '\n');
    }
    process.stdout.write(render(reply));
    if (operation === 'link') warnBackup(store, scope);
  } finally {
    store.close();
  }
}
