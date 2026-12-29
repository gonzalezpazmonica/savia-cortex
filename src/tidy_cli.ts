// SC-019: `cortex ordenar`, the tidy tray from the terminal: lista, ver, aplicar and deshacer. The order of `aplicar` comes on
// standard input, with the hashes that `ver` gave. docs/contracts/tidy-v0.md describes it.
import { existsSync } from 'node:fs';
import type { Class } from './criteria.ts';
import { type News, newsOf } from './criteria_tray.ts';
import { CortexError } from './errors.ts';
import { isExpired, loadIdentity } from './identity.ts';
import { visible } from './proposal_view.ts';
import type { Scope } from './schema.ts';
import { Store } from './store.ts';
import { type Applied, type AnswerName, applyBatch, type ApplyReply, type BatchView, type Before, showBatch, undo, type UndoneCard, type UndoReply } from './tidy_apply.ts';
import { type Kind, KIND_NAMES, type Reason, type Summary, TidyStore } from './tidy_store.ts';

export const TIDY_USAGE = `Usage: cortex ordenar lista <scope.json> <database> <proposal-store> [--json]
       cortex ordenar ver <scope.json> <database> <proposal-store> <${KIND_NAMES.join('|')}> [--skip <n>] [--limit <n>] [--json]
       cortex ordenar ver <scope.json> <database> <proposal-store> <batch_id|proposal_id> [--json]
       cortex ordenar aplicar <scope.json> <database> <proposal-store> [--json] < order.json
       cortex ordenar deshacer <scope.json> <database> <proposal-store> <batch_id|proposal_id|criterion_id> [--yes] [--json]
`;

const MAX_ORDER_BYTES = 256 * 1024;
const VERBS = ['lista', 'ver', 'aplicar', 'deshacer'] as const;
type Verb = typeof VERBS[number];
type Args = {verb: Verb; scopePath: string; database: string; proposals: string; id: string; json: boolean; yes: boolean;
  page: {skip?: number; limit?: number}};

function parse([first, ...argv]: string[]): Args | undefined {
  const verb = VERBS.find(name => name === first);
  const positional: string[] = [];
  const page: Args['page'] = {};
  let json = false, yes = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const name = arg === '--skip' ? 'skip' : arg === '--limit' ? 'limit' : undefined;
    if (arg === '--json' && !json) json = true;
    else if (arg === '--yes' && verb === 'deshacer' && !yes) yes = true;
    else if (name && verb === 'ver' && page[name] === undefined && /^\d{1,15}$/.test(argv[i + 1] ?? '')) page[name] = Number(argv[++i]);
    else if (arg.startsWith('--')) return undefined;
    else positional.push(arg);
  }
  const [scopePath, database, proposals, id = ''] = positional;
  const wanted = verb === 'ver' || verb === 'deshacer' ? 4 : 3;
  if (!verb || positional.length !== wanted || positional.some(value => !value) ||
      (Object.keys(page).length > 0 && !KIND_NAMES.some(kind => kind === id))) return undefined;
  return {verb, scopePath, database, proposals, id, json, yes, page};
}

async function readOrder(): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of process.stdin) {
    const bytes = Buffer.from(chunk);
    size += bytes.length;
    if (size > MAX_ORDER_BYTES) throw new CortexError('LIMIT_EXCEEDED');
    chunks.push(bytes);
  }
  return JSON.parse(new TextDecoder('utf-8', {fatal: true}).decode(Buffer.concat(chunks)));
}

// Characters that could reorder or hide what a terminal shows are escaped; the value parses the same.
export const safeJson = (value: unknown) => JSON.stringify(value).replace(/[\u007f-\u009f\p{Cf}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}]/gu,
  found => [...Array(found.length).keys()].map(i => '\\u' + found.charCodeAt(i).toString(16).padStart(4, '0')).join(''));

// Everything that comes from a note goes behind a margin on every line of the screen, so that it cannot pass for one of ours.
// From U+0300 on a character counts double and a tab as eight, so none takes more room than counted.
const MARGIN = '  | ';
export function quote(text: string): string {
  const room = Math.max(20, Math.min(72, process.stdout.columns || 72)) - MARGIN.length;
  return visible(text).shown.split('\n').flatMap(line => {
    const rows = [''];
    let used = 0;
    for (const c of line) {
      const size = c === '\t' ? 8 : c.codePointAt(0)! < 0x300 ? 1 : 2;
      if (used + size > room) { rows.push(''); used = 0; }
      rows[rows.length - 1] += c;
      used += size;
    }
    return rows;
  }).map(row => MARGIN + row).join('\n');
}
export const one = (value: string) => visible(value, true).shown;

const TITLES: Record<Kind, string> = {repeated: 'repetidas palabra por palabra', similar: 'casi iguales', same_idea: 'la misma idea con otras palabras',
  contradiction: 'se contradicen', past_date: 'hablan de una fecha que ya pasó'};
const REASONS: Record<Reason, string> = {same_text: 'el texto es el mismo', spacing_or_accents: 'solo cambian espacios, mayúsculas o acentos',
  few_words: 'cambian una o pocas palabras', same_meaning: 'dicen lo mismo de dos maneras', conflict: 'no pueden valer las dos',
  newer_data: 'una da un dato más nuevo que la otra', date_passed: 'la fecha que dice ya pasó'};
const ANSWERS: Record<AnswerName, string> = {keep: 'quedarse con una (record_id): la otra pasa a su historia',
  set_aside: 'apartar una (record_id): deja de usarse y se puede recuperar', both: 'las dos valen', neither: 'ninguna vale: se apartan las dos',
  join: 'unirlas: todavía no se puede', reject: 'no: dejarlo como está y no volver a proponerlo', later: 'decidirlo en otro momento'};
const DOORS: Record<string, string> = {form: 'con tu sí en el formulario', terminal: 'con tu sí en el terminal', direct: 'escrita directamente, sin preguntar',
  unknown: 'no consta cómo'};
const STATES: Record<string, string> = {current: 'vigente', replaced: 'sustituida', set_aside: 'apartada', withdrawn: 'retirada', not_found: 'no está'};
const CODES: Record<NonNullable<Applied['code']>, string> = {
  CHANGED: 'alguna de sus notas ya no está como cuando se propuso. La propuesta se ha quitado',
  HASH_MISMATCH: 'lo que se vio no es lo que hay ahora. Vuelve a mirarla con «ver»',
  HAS_DEPENDENTS: 'otra nota deriva de la que se iría y se borraría con ella. Puedes quedarte con esa, o apartarla',
  JOIN_NOT_AVAILABLE: 'unir notas todavía no se puede. Sigue en la bandeja',
  ANSWERED_BEFORE: 'ya se había respondido otra cosa',
  NOT_FOUND: 'ya no está en la bandeja: sus notas cambiaron, o no es de este permiso'};
const UNDONE: Record<NonNullable<UndoneCard['code']>, string> = {
  NOT_IN_DATABASE: 'ya no se puede deshacer: la base se restauró desde una copia y no sabe qué hizo esta limpieza',
  WITHDRAWN: 'no se puede deshacer: una nota de esta tarjeta fue retirada, y lo retirado no vuelve',
  TEXT_WITHDRAWN: 'no se puede deshacer: el texto que volvería se retiró en otra nota, y lo retirado no vuelve',
  CHANGED_SINCE: 'no se ha tocado: lo que quedó cambió después. Abajo están las dos cosas; decide tú cuál vale'};

export const count = (n: number, single: string, many: string) => `${n} ${n === 1 ? single : many}`;
const day = (iso: string) => iso.slice(0, 10);

function noteText(note: Omit<Before, 'state'>, title: string, more: string[] = []): string {
  return [`  ${title} ${one(note.record_id)}`, `  Del ${day(note.observed_at)}, guardada el ${day(note.recorded_at)}, ${DOORS[note.entered_via]}. Origen, proyecto y texto:`,
    quote(note.source_ref), quote(note.project ?? '(sin proyecto)'), MARGIN, quote(note.text ?? '(su texto no está)'), ...more].join('\n');
}

const RESOLVED: Record<Class, [string, string]> = {repeated: ['repetida resuelta', 'repetidas resueltas'], similar: ['casi igual resuelta', 'casi iguales resueltas'],
  past_date: ['caducada apartada', 'caducadas apartadas']};
export const monthOf = (iso: string) => new Intl.DateTimeFormat('es', {month: 'long', year: 'numeric'}).format(new Date(iso));

// SC-029: said before anything else, what the criteria of the person resolved since they last looked.
function resolvedText({resolved}: News, waiting: number): string {
  if (resolved.length === 0) return '';
  const each = resolved.map(({kind, count: n, approved_at}) => `${count(n, ...RESOLVED[kind])} con tu criterio de ${monthOf(approved_at)}`);
  return `${each.join(', ')}; ${waiting === 0 ? 'ninguna espera' : waiting === 1 ? '1 espera' : `${waiting} esperan`} tu decisión.\n` +
    `Para ver qué hizo o deshacerlo: «cortex criterio ver» o «cortex ordenar deshacer» con ${resolved.map(one => one.criterion_id).join(' o ')}.\n\n`;
}

// What asks for a decision about a criterion, after the list.
function askedText({stopped, clashes, suggested}: News): string {
  const lines = [...stopped.flatMap(one => ['', `He dejado de aplicar un criterio porque has deshecho lo que hizo: ${one.criterion_id}`,
    ...(one.text === null ? [] : [quote(one.text)]), '¿Lo mantienes, lo cambias o lo retiras? «cortex criterio mantener», «cambiar» o «revocar» con ese número.']),
    ...(clashes.length === 0 ? [] : ['', 'Esperan porque dos criterios tuyos dan respuestas distintas:',
      ...clashes.map(({proposal_id, criteria}) => `  ${proposal_id}: chocan ${criteria.join(' y ')}`)]),
    ...(suggested === 0 ? [] : ['', `${count(suggested, 'criterio propuesto espera', 'criterios propuestos esperan')} tu sí: «cortex criterio lista».`])];
  return lines.length === 0 ? '' : lines.join('\n') + '\n';
}

function listText({waiting, max, kinds, left_out, batches}: Summary): string {
  const lines = [waiting === 0 ? 'No hay ninguna propuesta de limpieza.' : waiting === 1 ? '1 propuesta de limpieza espera tu respuesta.' :
    `${waiting} propuestas de limpieza esperan tu respuesta.`];
  for (const kind of KIND_NAMES) if (kinds[kind] > 0) lines.push(`  ${kind}: ${kinds[kind]} (${TITLES[kind]})`);
  if (waiting > 0) lines.push('Nada cambia ni se usa para responder hasta que lo apruebes. Para verlas: «cortex ordenar ver» con uno de esos nombres.');
  if (left_out > 0) lines.push(`${count(left_out, 'propuesta quedó', 'propuestas quedaron')} fuera por no haber sitio (caben ${max}). Vuelve a buscarlas cuando respondas a estas.`);
  if (batches.length > 0) lines.push('', 'Limpiezas hechas, la última primero:');
  for (const {batch_id, applied_at, kind, cards} of batches) {
    const undone = cards.filter(card => card.state === 'undone').length;
    lines.push(`  ${batch_id}  ${day(applied_at)}  ${TITLES[kind]}: ${count(cards.length, 'tarjeta', 'tarjetas')}${undone === 0 ? '' : `, ${undone} deshecha(s)`}`);
  }
  return lines.join('\n') + '\n';
}

function batchText({kind, total, next, cards, batch_hash}: BatchView): string {
  if (cards.length === 0) return `No hay propuestas de este tipo (${TITLES[kind]}).\n`;
  const lines = [`Notas que ${kind === 'repeated' || kind === 'similar' || kind === 'same_idea' ? 'se repiten: ' : ''}${TITLES[kind]}. Se enseñan ${cards.length} de ${total}.`];
  cards.forEach((card, i) => {
    const [who, model] = [card.said_by.source, card.said_by.model];
    lines.push('', `Tarjeta ${i + 1} de ${cards.length}: ${card.proposal_id}`, `  Motivo: ${REASONS[card.reason]}. Lo dice ${who === 'rule' ? 'una regla' : `el modelo ${one(model!)}`}.`);
    for (const note of card.notes) {
      const {depend_on_it: below, conclusions} = note;
      lines.push(noteText(note, 'Nota', [...(below.length === 0 ? [] : [`  De ella derivan ${count(below.length, 'nota', 'notas')}.`]),
        ...(conclusions.length === 0 ? [] : [`  En ella se apoyan ${count(conclusions.length, 'conclusión', 'conclusiones')}.`])]));
    }
    if (card.stays !== null) lines.push(`  Con un solo sí para todas se quedaría ${one(card.stays)}.`);
    lines.push(`  Huella de la tarjeta: ${card.card_hash}`);
  });
  lines.push('', `Huella del lote: ${batch_hash}`, 'Respuestas posibles para cada tarjeta:', ...cards[0].answers.map(answer => `  ${answer}: ${ANSWERS[answer]}`));
  if (next !== null) lines.push(`Hay más: repite la orden con --skip ${next}.`);
  lines.push('Nada ha cambiado. Las respuestas se envían con «cortex ordenar aplicar».');
  return lines.join('\n') + '\n';
}

function appliedText({batch_id, cards}: ApplyReply): string {
  const says: Record<Applied['outcome'], string> = {applied: 'aplicada', recorded: 'respuesta guardada; no cambia ninguna nota', waiting: 'sigue en la bandeja',
    already: 'ya estaba hecha', not_applied: 'no se ha aplicado'};
  const lines = cards.map(({proposal_id, outcome, code, changed}) => `${one(proposal_id)}: ${says[outcome]}${code ? `: ${CODES[code]}` : ''}.` +
    (changed ?? []).map(({record_id, now}) => `\n  ${one(record_id)}: ${STATES[now]}`).join(''));
  if (cards.some(card => card.outcome === 'applied' || card.outcome === 'already')) lines.push(`Para deshacerla: «cortex ordenar deshacer» con ${batch_id}, o con el número de una tarjeta.`);
  return lines.join('\n') + '\n';
}

function undoneText({applied, cards}: UndoReply): string {
  const says: Record<UndoneCard['outcome'], string> = {undone: 'deshecha: sus notas vuelven a estar como estaban', would_undo: 'se puede deshacer: sus notas volverían a estar como estaban',
    already_undone: 'ya estaba deshecha', not_undone: ''};
  const lines = cards.flatMap(card => [`Tarjeta ${card.proposal_id} (${TITLES[card.kind]}): ${card.code ? UNDONE[card.code] : says[card.outcome]}.`,
    ...card.notes.map(note => noteText(note, `Nota ${STATES[note.state]}`)),
    ...(card.now ? [noteText(card.now, `Lo que hay ahora, nota ${STATES[card.now.state]}`)] : []),
    ...(card.not_in_use.length === 0 ? [] : ['  Alguna sigue sin usarse: deriva de una nota apartada. Recupera aquella.'])]);
  if (!applied) lines.push('Nada ha cambiado.' + (cards.some(card => card.outcome === 'would_undo') ? ' Para hacerlo: «cortex ordenar deshacer» con --yes.' : ''));
  return lines.join('\n') + '\n';
}

export function open(args: Pick<Args, 'proposals' | 'database'>): TidyStore {
  const store = () => new TidyStore(args.proposals, {mainPath: args.database});
  try { return store(); } catch (error) {
    // A database from before the restore mark: a local command creates it (SC-008 A1, G6).
    if (!(error instanceof CortexError && error.detail?.startsWith('NO_RESTORE_MARK'))) throw error;
    new Store(args.database).close();
    return store();
  }
}

// SC-029: what a criterion covers and still waits, because who proposed it only read the database, is applied before the tray
// is shown. The database is opened for writing only if there is any.
function applyCovered(tray: TidyStore, database: string, scope: Scope) {
  const some = (() => {
    const main = new Store(database, true);
    try { return tray.covered(main, scope).length > 0; } finally { main.close(); }
  })();
  if (!some) return;
  const main = new Store(database);
  try { tray.resolve(main, scope); } finally { main.close(); }
}

export async function tidyCommand(argv: string[]) {
  const args = parse(argv);
  if (!args) {
    process.stderr.write(TIDY_USAGE);
    process.exitCode = 2;
    return;
  }
  const identity = loadIdentity(args.scopePath);
  if (isExpired(identity)) throw new CortexError('IDENTITY_EXPIRED');
  const {scope} = identity;
  const order = args.verb === 'aplicar' ? await readOrder() : undefined;
  // A mistyped path creates neither file.
  if (!existsSync(args.database)) throw new CortexError('UNAVAILABLE', 'there is no database at that path');
  if (!existsSync(args.proposals)) throw new CortexError('UNAVAILABLE', 'there is no proposal store at that path');
  const print = (value: object, text: string) => process.stdout.write(args.json ? safeJson(value) + '\n' : text);
  // The tray first: with the two paths swapped it refuses a file with records before anything is written.
  const tray = open(args);
  try {
    if (args.verb === 'lista' || args.verb === 'ver') applyCovered(tray, args.database, scope);
    const main = new Store(args.database, args.verb === 'lista' || args.verb === 'ver');
    try {
      if (args.verb === 'lista') {
        const summary = tray.summary(main, scope);
        const {upTo, ...news} = newsOf(tray, main, scope);
        print({schema_version: 1, ...summary, criteria: news}, resolvedText({...news, upTo}, summary.waiting) + listText(summary) + askedText({...news, upTo}));
        tray.setSeen(scope, upTo);
      } else if (args.verb === 'ver' && KIND_NAMES.some(kind => kind === args.id)) {
        const batch = showBatch(tray, main, scope, args.id, args.page);
        const news = newsOf(tray, main, scope);
        print(batch, resolvedText(news, tray.summary(main, scope).waiting) + batchText(batch));
        if (!args.json) tray.setSeen(scope, news.upTo);
      } else if (args.verb === 'aplicar') {
        const reply = applyBatch(tray, main, scope, order);
        print(reply, appliedText(reply));
        if (reply.not_applied > 0) process.exitCode = 1;
      } else {
        const reply = undo(tray, main, scope, args.id, args.yes);
        print(reply, undoneText(reply));
        if (args.yes && reply.cards.some(card => card.outcome === 'not_undone')) process.exitCode = 1;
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
