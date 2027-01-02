// SC-019: `cortex ordenar`, the tidy tray from the terminal: buscar (SC-020, and SC-023 with a model), lista, ver, aplicar and deshacer. The order of `aplicar` comes on
// standard input, with the hashes that `ver` gave. docs/contracts/tidy-v0.md describes it.
import { scopeSaid, USE_SAID } from './proposal_view.ts';
import type { Validity } from './validity.ts';
import { suggestDates } from './review_suggest.ts';
import { existsSync } from 'node:fs';
import { configPathFromEnv } from './egress_config.ts';
import { calls, describeDestination } from './egress_cli.ts';
import type { Class } from './criteria.ts';
import { type News, newsOf, usable } from './criteria_tray.ts';
import { CortexError } from './errors.ts';
import { isExpired, loadIdentity } from './identity.ts';
import { visible } from './proposal_view.ts';
import type { Scope } from './schema.ts';
import { Store } from './store.ts';
import { type Applied, type AnswerName, applyBatch, type ApplyReply, type BatchView, type Before, showBatch, undo, type UndoneCard, type UndoReply } from './tidy_apply.ts';
import { cardRemarks } from './tidy_candidates.ts';
// Only the types: what reaches a model is loaded when --con-modelo asks for it.
import type { Prepared, PreparedUnions, Searched, SearchedUnions, SearchNotice, UnionNotice } from './tidy_model.ts';
import * as said from './tidy_said.ts';
import { type Remark, remarks, type Report, searchNotes } from './tidy_rules.ts';
import { blockedText, doneText, sharedBy, type Kind, KIND_NAMES, type LessonEpisode, type LessonReader, type LessonShown, MAX_WAITING, type Reason, type Summary, TidyStore } from './tidy_store.ts';

export const TIDY_USAGE = `Usage: cortex ordenar buscar <scope.json> <database> <proposal-store> [--con-modelo [--unir] [--without <record_id>]... [--huella <fingerprint>]] [--json]
       cortex ordenar lista <scope.json> <database> <proposal-store> [--json]
       cortex ordenar ver <scope.json> <database> <proposal-store> <${KIND_NAMES.join('|')}> [--skip <n>] [--limit <n>] [--json]
       cortex ordenar ver <scope.json> <database> <proposal-store> <batch_id|proposal_id> [--json]
       cortex ordenar aplicar <scope.json> <database> <proposal-store> [--json] < order.json
       cortex ordenar deshacer <scope.json> <database> <proposal-store> <batch_id|proposal_id|criterion_id> [--yes] [--json]
`;

const MAX_ORDER_BYTES = 256 * 1024;
const VERBS = ['buscar', 'lista', 'ver', 'aplicar', 'deshacer'] as const;
type Verb = typeof VERBS[number];
type Args = {verb: Verb; scopePath: string; database: string; proposals: string; id: string; json: boolean; yes: boolean;
  page: {skip?: number; limit?: number};
  // SC-023, of `buscar`: the notes taken out of the list and the fingerprint of the notice that the person says yes to.
  // `join`: which sentences to join of the notes that already wait as the same idea (SC-024).
  model: {without: string[]; join: boolean; yes?: string} | undefined};

function parse([first, ...argv]: string[]): Args | undefined {
  const verb = VERBS.find(name => name === first);
  const positional: string[] = [];
  const page: Args['page'] = {};
  let json = false, yes = false, withModel = false, join = false, accepted: string | undefined;
  const without: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const name = arg === '--skip' ? 'skip' : arg === '--limit' ? 'limit' : undefined;
    if (arg === '--json' && !json) json = true;
    else if (arg === '--yes' && verb === 'deshacer' && !yes) yes = true;
    else if (name && verb === 'ver' && page[name] === undefined && /^\d{1,15}$/.test(argv[i + 1] ?? '')) page[name] = Number(argv[++i]);
    else if (arg === '--con-modelo' && verb === 'buscar' && !withModel) withModel = true;
    else if (arg === '--unir' && verb === 'buscar' && !join) join = true;
    else if (arg === '--without' && verb === 'buscar' && argv[i + 1]) without.push(argv[++i]);
    else if (arg === '--huella' && verb === 'buscar' && accepted === undefined && /^[0-9a-f]{64}$/.test(argv[i + 1] ?? '')) accepted = argv[++i];
    else if (arg.startsWith('--')) return undefined;
    else positional.push(arg);
  }
  const [scopePath, database, proposals, id = ''] = positional;
  const wanted = verb === 'ver' || verb === 'deshacer' ? 4 : 3;
  if (!verb || (!withModel && (join || without.length > 0 || accepted !== undefined)) || positional.length !== wanted || positional.some(value => !value) ||
      (Object.keys(page).length > 0 && !KIND_NAMES.some(kind => kind === id))) return undefined;
  return {verb, scopePath, database, proposals, id, json, yes, page,
    model: withModel ? {without, join, ...(accepted !== undefined && {yes: accepted})} : undefined};
}

export async function readOrder(): Promise<unknown> {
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
  contradiction: 'se contradicen', past_date: 'hablan de una fecha que ya pasó',
  union: 'se pueden unir con sus propias frases', lesson: 'lecciones que salen de lo que pasó'};
const REASONS: Record<Reason, string> = {same_text: 'el texto es el mismo', spacing_or_accents: 'solo cambian espacios, mayúsculas o acentos',
  few_words: 'cambian una o pocas palabras', same_meaning: 'dicen lo mismo de dos maneras', conflict: 'no pueden valer las dos',
  newer_data: 'una da un dato más nuevo que la otra', date_passed: 'la fecha que dice ya pasó',
  each_adds: 'dicen casi lo mismo y cada una aporta algo', from_episodes: 'sale de estos episodios'};
const ANSWERS: Record<AnswerName, string> = {keep: 'quedarse con una (record_id): la otra pasa a su historia',
  set_aside: 'apartar una (record_id): deja de usarse y se puede recuperar', both: 'las dos valen', neither: 'ninguna vale: se apartan las dos',
  join: 'unirlas en una nota: solo en las tarjetas de tipo «union»',
  approve: 'sí: guardarla como una nota más, que se usa para responder', reject: 'no: dejarlo como está y no volver a proponerlo', later: 'decidirlo en otro momento'};
const DOORS: Record<string, string> = {form: 'con tu sí en el formulario', terminal: 'con tu sí en el terminal', direct: 'escrita directamente, sin preguntar',
  unknown: 'no consta cómo'};
const STATES: Record<string, string> = {current: 'vigente', replaced: 'sustituida', set_aside: 'apartada', withdrawn: 'retirada',
  condition_not_met: 'guardada, pero su condición no se cumple', agenda: 'de la agenda', not_found: 'no está'};
const CODES: Record<NonNullable<Applied['code']>, string> = {
  CHANGED: 'alguna de sus notas ya no está como cuando se propuso. La propuesta se ha quitado',
  HASH_MISMATCH: 'lo que se vio no es lo que hay ahora. Vuelve a mirarla con «ver»',
  HAS_DEPENDENTS: 'otra nota deriva de la que se iría y se borraría con ella. Puedes quedarte con esa, o apartarla',
  JOIN_NOT_AVAILABLE: 'esta tarjeta no dice con qué frases unirlas. Para eso: «cortex ordenar buscar --con-modelo --unir». Sigue en la bandeja',
  NOT_JOINABLE: 'ya no se pueden unir: ha cambiado algo de ellas o de lo que se apoya en ellas, o llevan un texto retirado o apartado. La propuesta se ha quitado',
  ANSWERED_BEFORE: 'ya se había respondido otra cosa',
  NOT_FOUND: 'ya no está en la bandeja: sus notas cambiaron, o no es de este permiso',
  ALREADY_SAVED: 'ya hay una nota que dice lo mismo. Sigue en la bandeja',
  SIMILAR_NOTE: 'ya hay una nota casi igual. Sigue en la bandeja',
  NOTE_SET_ASIDE: 'ese texto es el de una nota apartada. Para volver a usarla, recupérala con «cortex recover». Sigue en la bandeja',
  SCOPES_DIFFER: 'no dicen lo mismo de dónde valen o para qué pueden usarse, y al quedarte con una se perdería lo de la otra. '
    + 'Puedes apartar una, o dejar las dos. Sigue en la bandeja'};
const UNDONE: Record<NonNullable<UndoneCard['code']>, string> = {
  NOT_IN_DATABASE: 'ya no se puede deshacer: la base se restauró desde una copia y no sabe qué hizo esta limpieza',
  WITHDRAWN: 'no se puede deshacer: una nota de esta tarjeta fue retirada, y lo retirado no vuelve',
  TEXT_WITHDRAWN: 'no se puede deshacer: el texto que volvería se retiró en otra nota, y lo retirado no vuelve',
  CHANGED_SINCE: 'no se ha tocado: lo que quedó cambió después. Abajo están las dos cosas; decide tú cuál vale'};

export const count = (n: number, single: string, many: string) => `${n} ${n === 1 ? single : many}`;
const day = (iso: string) => iso.slice(0, 10);

function noteText(note: Omit<Before, 'state'> & Validity, title: string, more: string[] = []): string {
  // SC-036.
  const where = [...(note.scope ? [`  Ámbito: ${scopeSaid(note.scope)}`] : []), ...(note.use ? [`  Uso permitido: ${USE_SAID[note.use]}`] : [])];
  return [`  ${title} ${one(note.record_id)}`, `  Del ${day(note.observed_at)}, guardada el ${day(note.recorded_at)}, ${DOORS[note.entered_via]}. Origen, proyecto y texto:`,
    quote(note.source_ref), quote(note.project ?? '(sin proyecto)'), MARGIN, quote(note.text ?? '(su texto no está)'), ...where, ...more].join('\n');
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

const VERDICTS: Record<string, string> = {good: 'acabó bien', bad: 'acabó mal', partial: 'a medias, no concluyente', unknown: 'no se sabe cómo acabó, no concluyente'};

// Some episodes, each with how it ended and whether it came with a proof.
export function episodesText(title: string, episodes: LessonEpisode[]): string[] {
  return episodes.length === 0 ? [] : [`  ${title}`, ...episodes.flatMap(episode => {
    const {episode_id, verdict, basis, date, observed, uncertainty} = episode, done = doneText(episode, value => `«${one(value)}»`);
    return [
    `  - ${one(episode_id)}: ${VERDICTS[verdict]}; ${date === 'unknown' ? 'sin fecha' : `del ${day(date)}`}; ${basis === 'observed' ? 'nombra una prueba' : 'relato sin prueba'}.`,
    ...(done === '' ? [] : [`    ${done[0]!.toUpperCase()}${done.slice(1)}.`]),
    ...(observed === 'unknown' ? [] : [quote(observed)]), ...(uncertainty === 'unknown' ? [] : ['    Lo que no se sabe:', quote(uncertainty)])];
  })];
}
export const casesText = (cases: number, told: number) => `${count(cases, 'caso', 'casos')} con prueba y ${count(told, 'relato', 'relatos')} sin prueba`;

function lessonLines(lesson: LessonShown): string[] {
  const unknown = [...(lesson.applies_when === null ? ['cuándo se aplica'] : []), ...(lesson.not_when === null ? ['cuándo no se aplica'] : [])];
  return ['  Texto que se guardaría, proyecto y origen:', quote(lesson.text), MARGIN, quote(lesson.project ?? '(sin proyecto)'), quote(lesson.source_ref),
    ...(unknown.length === 0 ? [] : [`  ATENCIÓN: no se conoce ${unknown.join(' ni ')}.`]),
    ...episodesText(`La respaldan ${casesText(lesson.cases, lesson.told)} (los que tienen la misma prueba cuentan como uno):`, lesson.episodes),
    ...(lesson.blocked === undefined ? [] : [`  Además, ${blockedText(lesson.blocked)}.`]),
    ...episodesText(`${sharedBy(lesson)}, acabaron al revés:`, lesson.ended_otherwise),
    ...episodesText(`${sharedBy(lesson)}, no concluyentes:`, lesson.inconclusive),
    ...episodesText(`${sharedBy(lesson)}, acabaron igual y no se citan:`, lesson.ended_alike),
    '  Es una propuesta: que haya pasado así no quiere decir que vuelva a pasar.'];
}

function listText({waiting, max, kinds, left_out, out_of_reach, batches}: Summary): string {
  const lines = [waiting === 0 ? 'No hay ninguna propuesta de limpieza.' : waiting === 1 ? '1 propuesta de limpieza espera tu respuesta.' :
    `${waiting} propuestas de limpieza esperan tu respuesta.`];
  for (const kind of KIND_NAMES) if ((kinds[kind] ?? 0) > 0) lines.push(`  ${kind}: ${kinds[kind]} (${TITLES[kind]})`);
  if (waiting > 0) lines.push('Nada cambia ni se usa para responder hasta que lo apruebes. Para verlas: «cortex ordenar ver» con uno de esos nombres.');
  if (left_out > 0) lines.push(`${count(left_out, 'propuesta quedó', 'propuestas quedaron')} fuera por no haber sitio (caben ${max}). Vuelve a buscarlas cuando respondas a estas.`);
  if (out_of_reach > 0) lines.push(`${count(out_of_reach, 'lección espera', 'lecciones esperan')} y ahora no se puede leer su fichero de episodios. No se ha perdido nada: vuelve a ponerlo en su sitio.`);
  if (batches.length > 0) lines.push('', 'Limpiezas hechas, la última primero:');
  for (const {batch_id, applied_at, kind, cards} of batches) {
    const undone = cards.filter(card => card.state === 'undone').length;
    lines.push(`  ${batch_id}  ${day(applied_at)}  ${TITLES[kind]}: ${count(cards.length, 'tarjeta', 'tarjetas')}${undone === 0 ? '' : `, ${undone} deshecha(s)`}`);
  }
  return lines.join('\n') + '\n';
}

// SC-034: besides the cards of the tray, the search may leave dates proposed in the queue.
type Searching = Report & {dates_proposed?: number};

function searchText({notes, compared, possible, added, waiting, kinds, left_out, apart, other_kind, dates_proposed = 0}: Searching, withModel = false): string {
  const lines = [`He mirado ${count(notes, 'nota vigente', 'notas vigentes')} y comparado ${compared} parejas de ${possible} posibles.`,
    `Propuestas nuevas: ${added}. Esperan tu respuesta: ${waiting}.`];
  for (const kind of KIND_NAMES) if ((kinds[kind] ?? 0) > 0) lines.push(`  ${kind}: ${kinds[kind]} (${TITLES[kind]})`);
  if (apart > 0) lines.push(`${count(apart, 'pareja no se propone', 'parejas no se proponen')} porque vienen de personas o proyectos distintos y no consta la relación.`);
  if (other_kind > 0) lines.push(`${count(other_kind, 'pareja no se propone', 'parejas no se proponen')} porque sus notas son de tipos distintos.`);
  if (left_out > 0) lines.push(`${count(left_out, 'propuesta queda', 'propuestas quedan')} fuera por no haber sitio (caben ${MAX_WAITING}). Vuelve a buscar cuando respondas a estas.`);
  if (dates_proposed > 0) lines.push(`${count(dates_proposed, 'fecha escrita en una nota queda propuesta', 'fechas escritas en notas quedan propuestas')} como «vale hasta»: «cortex proposals list».`);
  if (!withModel) lines.push('Sin modelo: no se han buscado contradicciones.');
  if (waiting > 0) lines.push('Nada ha cambiado. Para verlas: «cortex ordenar ver» con uno de esos nombres.');
  return lines.join('\n') + '\n';
}

const QUESTIONS = {same: 'misma idea', contradiction: 'contradicción'} as const;
const NOTHING: Record<Exclude<Prepared['status'], 'NOTICE'>, string> = said.NOTHING;
const STOPPED: Record<NonNullable<Searched['stopped']>, string> = said.STOPPED;

function modelLines({counts, kinds}: Pick<Prepared, 'counts' | 'kinds'>): string[] {
  const lines: string[] = [];
  if (kinds !== null) {
    for (const [name, {state, refused, answered}] of Object.entries(kinds) as Array<[keyof typeof QUESTIONS, NonNullable<typeof kinds>['same']]>) {
      if (state === 'not_passed') lines.push(`No se ha buscado «${QUESTIONS[name]}»: el modelo no ha aprobado esa parte del examen.`);
      if (state === 'refused') lines.push(`Ya no se busca «${QUESTIONS[name]}»: has dicho que no a ${refused} de ${answered} propuestas de ese tipo de este modelo.`);
    }
    if (kinds.contradiction.state !== 'searched') lines.push('Sin contradicciones tampoco se buscan datos superados.');
  }
  if (counts !== null) {
    lines.push(`Con el modelo se han comparado ${counts.compared} parejas de ${counts.possible} posibles. De cada nota se eligen las cinco más parecidas de su proyecto; quedan ${counts.left} por preguntar.`);
    if (counts.held_back > 0) lines.push(`${count(counts.held_back, 'nota no se envía', 'notas no se envían')} porque ${counts.held_back === 1 ? 'lleva' : 'llevan'} dentro un texto retirado.`);
    if (counts.apart > 0) lines.push(`Por «${QUESTIONS.same}» no se pregunta en ${count(counts.apart, 'pareja', 'parejas')}: sus notas son de personas distintas, no consta de quién son, o son de tipos distintos.`);
  }
  return lines;
}

function noticeText(notice: SearchNotice): string {
  return [`Van a salir ${count(notice.notes.length, 'nota', 'notas')}, en ${count(notice.pairs, 'pareja', 'parejas')}: como mucho ${calls(notice.calls)} y unos ` +
      `${notice.estimated_tokens} tokens (estimados, sin contar la respuesta). Suele ser mucho menos: el primer «no» descarta la pareja.`,
    ...noticeLines(notice), ...modelLines(notice), ...yesLines(notice.fingerprint)].join('\n');
}

function noticeLines(notice: SearchNotice | UnionNotice): string[] {
  return [`Destino: ${describeDestination(notice)}`, `Modelo: ${one(notice.model!)}`, `Proyectos permitidos: ${notice.projects.map(one).join(', ')}`,
    ...notice.notes.map((note, i) => `\n${i + 1}. ${one(note.record_id)}  proyecto ${one(note.project)}\n${quote(note.text)}`),
    '\nDe cada nota sale solo su texto, con un número. Para quitar una: --without <identificador>.'];
}
const yesLines = (fingerprint: string) => [`Huella de este aviso: ${fingerprint}`,
  'Todavía no se ha enviado nada. Para decir que sí, repite la orden añadiendo --huella y esa huella.', ''];

function searchedText(done: Searched): string {
  const lines = [`Propuestas nuevas del modelo ${one(done.model)}: ${done.added.length}. En esta pasada se ha preguntado por ${count(done.asked, 'pareja', 'parejas')}, ` +
    `en ${calls(done.used.calls)} y unos ${done.used.tokens} tokens.`, ...modelLines(done)];
  return [...lines, ...endLines(done), ''].join('\n');
}

function endLines(done: Pick<Searched, 'unusable' | 'changed' | 'stopped'>): string[] {
  const lines: string[] = [];
  if (done.unusable > 0) lines.push(`${count(done.unusable, 'respuesta no servía y se ha descartado', 'respuestas no servían y se han descartado')}.`);
  if (done.changed > 0) lines.push(`${count(done.changed, 'pareja no se propone', 'parejas no se proponen')} porque sus notas han cambiado mientras tanto.`);
  if (done.stopped !== null) lines.push(`La búsqueda se ha parado: ${STOPPED[done.stopped]}. Lo ya propuesto se queda y la próxima sigue donde iba.`);
  lines.push('El recibo: «cortex salida recibos». Las propuestas: «cortex ordenar lista».');
  return lines;
}

// All that the union would say, sentence by sentence, and what stays out of it.
function unionLines({source_ref, sentences, lost, same_source}: NonNullable<BatchView['cards'][number]['union']>): string[] {
  const list = (copied: typeof sentences) => copied.flatMap(({record_id, sentence, text}) => [`  Frase ${sentence} de ${one(record_id)}:`, quote(text)]);
  return ['  Así quedaría la nota, con estas frases copiadas tal cual, en este orden:', ...list(sentences), '  Su origen sería:', quote(source_ref),
    ...(lost.length === 0 ? ['  No se pierde ninguna frase.'] : ['  Se perderían de lo que se usa, y quedarían en la historia de su nota:', ...list(lost)]),
    same_source ? '  Las dos vienen de la misma fuente: la unión cuenta como un solo apoyo.' : '  La unión es una nota y cuenta como un solo apoyo.',
    '  Las dos notas pasan a su historia. Si después se retira una, la unión se deshace y la otra vuelve entera.'];
}

function unionCounts({counts, kind}: Pick<PreparedUnions, 'counts' | 'kind'>): string[] {
  const lines: string[] = [];
  if (kind?.state === 'not_passed') lines.push(`El modelo no ha aprobado la parte «${QUESTIONS.same}» del examen, y sin ella no se le pregunta cómo unir.`);
  if (kind?.state === 'refused') lines.push(`Ya no se buscan uniones: has dicho que no a ${kind.refused} de ${kind.answered} de este modelo.`);
  if (counts !== null) {
    lines.push(`De ${count(counts.waiting, 'pareja que espera', 'parejas que esperan')} como «${QUESTIONS.same}» de este modelo, quedan ${counts.left} por preguntar.`);
    if (counts.not_joinable > 0) lines.push(`${count(counts.not_joinable, 'no se puede unir', 'no se pueden unir')}: no consta bien de quién o de dónde son, ` +
      'algo se apoya en ellas, no está claro dónde acaba cada frase, o llevan dentro un texto retirado.');
  }
  return lines;
}

function unionNoticeText(notice: UnionNotice): string {
  return [`Van a salir ${count(notice.notes.length, 'nota', 'notas')}, en ${count(notice.pairs, 'pareja', 'parejas')}: ${calls(notice.calls)} y unos ` +
      `${notice.estimated_tokens} tokens (estimados, sin contar la respuesta). El modelo solo contesta con números de frase; Cortex copia las frases.`,
    ...noticeLines(notice), ...unionCounts(notice), ...yesLines(notice.fingerprint)].join('\n');
}

function searchedUnionsText(done: SearchedUnions): string {
  const lines = [`Uniones propuestas por el modelo ${one(done.model)}: ${done.added.length}, en ${calls(done.used.calls)} y unos ${done.used.tokens} tokens.`, ...unionCounts(done)];
  return [...lines, ...endLines(done), ''].join('\n');
}

function batchText({kind, total, next, cards, batch_hash}: BatchView, more: (card: BatchView['cards'][number]) => Remark[]): string {
  if (cards.length === 0) return `No hay propuestas de este tipo (${TITLES[kind]}).\n`;
  const lines = [kind === 'lesson' ? `Lecciones propuestas. Se enseñan ${cards.length} de ${total}.` : `Notas que ${kind === 'repeated' || kind === 'similar' || kind === 'same_idea' ? 'se repiten: ' : ''}${TITLES[kind]}. Se enseñan ${cards.length} de ${total}.`];
  cards.forEach((card, i) => {
    const [who, model] = [card.said_by.source, card.said_by.model];
    lines.push('', `Tarjeta ${i + 1} de ${cards.length}: ${card.proposal_id}`, `  Motivo: ${REASONS[card.reason]}. Lo dice ${who === 'rule' ? 'una regla' : who === 'person' ? 'la persona' : `el modelo ${one(model!)}`}.`);
    if (card.lesson) lines.push(...lessonLines(card.lesson));
    for (const note of card.notes) {
      const {depend_on_it: below, conclusions} = note;
      lines.push(noteText(note, 'Nota', [...(below.length === 0 ? [] : [`  De ella derivan ${count(below.length, 'nota', 'notas')}.`]),
        ...(conclusions.length === 0 ? [] : [`  En ella se apoyan ${count(conclusions.length, 'conclusión', 'conclusiones')}.`])]));
    }
    if (card.union !== undefined) lines.push(...unionLines(card.union));
    if (card.stays !== null) lines.push(`  Con un solo sí para todas se quedaría ${one(card.stays)}.`);
    for (const {says, words} of [...remarks(card), ...more(card)]) lines.push(`  ${says}`, ...(words === undefined ? [] : [quote(words)]));
    lines.push(`  Huella de la tarjeta: ${card.card_hash}`);
  });
  lines.push('', `Huella del lote: ${batch_hash}`, 'Respuestas posibles para cada tarjeta:', ...cards[0].answers.map(answer => `  ${answer}: ${ANSWERS[answer]}`));
  if (next !== null) lines.push(`Hay más: repite la orden con --skip ${next}.`);
  lines.push('Nada ha cambiado. Las respuestas se envían con «cortex ordenar aplicar».');
  return lines.join('\n') + '\n';
}

function appliedText({kind, batch_id, cards}: ApplyReply): string {
  const says: Record<Applied['outcome'], string> = {applied: 'aplicada', recorded: 'respuesta guardada; no cambia ninguna nota', waiting: 'sigue en la bandeja',
    already: 'ya estaba hecha', not_applied: 'no se ha aplicado'};
  const lines = cards.map(({proposal_id, outcome, code, changed}) => `${one(proposal_id)}: ${says[outcome]}${code ? `: ${kind === 'lesson' && code === 'CHANGED' ? 'lo que la respaldaba ya no está. La propuesta se ha quitado' : CODES[code]}` : ''}.` +
    (changed ?? []).map(({record_id, now}) => `\n  ${one(record_id)}: ${STATES[now]}`).join(''));
  if (cards.some(card => card.outcome === 'applied' || card.outcome === 'already')) lines.push(`Para deshacerla: «cortex ordenar deshacer» con ${batch_id}, o con el número de una tarjeta.`);
  return lines.join('\n') + '\n';
}

// What goes with a lesson that is undone, by its identifiers.
function alsoText({also_affected = [], also_claims = []}: UndoneCard, applied: boolean): string[] {
  const ids = [...also_affected, ...also_claims];
  return ids.length === 0 ? [] : [`  Con ella ${applied ? 'dejan' : 'dejarían'} de usarse también ${count(also_affected.length, 'nota que deriva', 'notas que derivan')} de ella y ` +
    `${count(also_claims.length, 'conclusión que se apoya', 'conclusiones que se apoyan')} en ellas:`, ...ids.map(id => `  - ${one(id)}`)];
}

function undoneText({applied, cards}: UndoReply): string {
  const says: Record<UndoneCard['outcome'], string> = {undone: 'deshecha: sus notas vuelven a estar como estaban', would_undo: 'se puede deshacer: sus notas volverían a estar como estaban',
    already_undone: 'ya estaba deshecha', not_undone: ''};
  const lesson = {...says, undone: 'deshecha: la lección ya no se usa. Se recupera con «cortex recover»', would_undo: 'se puede deshacer: la lección dejaría de usarse'};
  const lines = cards.flatMap(card => [`Tarjeta ${card.proposal_id} (${TITLES[card.kind]}): ${card.code ? UNDONE[card.code] : (card.kind === 'lesson' ? lesson : says)[card.outcome]}.`,
    ...card.notes.map(note => noteText(note, `Nota ${STATES[note.state]}`)),
    ...(card.now ? [noteText(card.now, `Lo que hay ahora, nota ${STATES[card.now.state]}`)] : []),
    ...(card.not_in_use.length === 0 ? [] : ['  Alguna sigue sin usarse: deriva de una nota apartada. Recupera aquella.']),
    ...alsoText(card, applied)]);
  if (!applied) lines.push('Nada ha cambiado.' + (cards.some(card => card.outcome === 'would_undo') ? ' Para hacerlo: «cortex ordenar deshacer» con --yes.' : ''));
  return lines.join('\n') + '\n';
}

export const open = ({proposals, database}: Pick<Args, 'proposals' | 'database'>): TidyStore => openTray(proposals, database);

// Without `lessons` those that wait are counted and not shown.
export function openTray(proposals: string, database: string, lessons?: LessonReader): TidyStore {
  const store = () => new TidyStore(proposals, {mainPath: database, ...(lessons && {lessons})});
  try { return store(); } catch (error) {
    // A database from before the restore mark: a local command creates it (SC-008 A1, G6).
    if (!(error instanceof CortexError && error.detail?.startsWith('NO_RESTORE_MARK'))) throw error;
    new Store(database).close();
    return store();
  }
}

function hasCriteria(database: string, scope: Scope): boolean {
  const main = new Store(database, true);
  try { return usable(main, scope).length > 0; } finally { main.close(); }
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
  // The episodes are only loaded by this command, never by what imports this file.
  const {lessonReader} = await import('./lessons.ts');
  const tray = openTray(args.proposals, args.database, lessonReader(args.database));
  let found: Searching | undefined;
  try {
    if (args.verb === 'lista' || args.verb === 'ver') applyCovered(tray, args.database, scope);
    // The search only reads the database, unless a criterion of the person may apply something of what it finds.
    const main = new Store(args.database, args.verb === 'buscar' ? !hasCriteria(args.database, scope) : args.verb === 'lista' || args.verb === 'ver');
    try {
      if (args.verb === 'buscar') {
        found = searchNotes(tray, main, scope);
        // SC-034: a date written in a note is proposed as the day it holds until. It waits for its own yes.
        const dates = suggestDates(main, scope, args.proposals);
        if (dates > 0) {
          process.stderr.write(JSON.stringify({notice: 'VALIDITY_DATES_PROPOSED', count: dates}) + '\n');
          found = {...found, dates_proposed: dates};
        }
        if (args.model === undefined) print({schema_version: 1, ...found}, searchText(found));
      } else if (args.verb === 'lista') {
        const summary = tray.summary(main, scope);
        const {upTo, ...news} = newsOf(tray, main, scope);
        print({schema_version: 1, ...summary, criteria: news}, resolvedText({...news, upTo}, summary.waiting) + listText(summary) + askedText({...news, upTo}));
        tray.setSeen(scope, upTo);
      } else if (args.verb === 'ver' && KIND_NAMES.some(kind => kind === args.id)) {
        const batch = showBatch(tray, main, scope, args.id, args.page);
        const news = newsOf(tray, main, scope);
        print(batch, resolvedText(news, tray.summary(main, scope).waiting) + batchText(batch, card => cardRemarks(tray, main, scope, card)));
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
  if (args.model !== undefined && found !== undefined) await askTheModel(args, args.model, scope, found, print);
}

const ENDING = ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGQUIT'] as const;

// SC-023. The rules have already searched, and what they found is in the tray whatever happens here.
async function askTheModel(args: Args, {without, join, yes}: NonNullable<Args['model']>, scope: Scope, report: Report,
    print: (value: object, text: string) => void) {
  const {prepareSearch, prepareUnions, searchUnions, searchWithModel} = await import('./tidy_model.ts');
  const where = {configPath: configPathFromEnv(), scopePath: args.scopePath, database: args.database, proposals: args.proposals, without};
  const progress = (what: 'reading' | 'asking', done: number, of: number) => {
    if (done > 0 && done % 20 === 0) process.stderr.write(`${what === 'reading' ? 'notas miradas' : 'parejas preguntadas'}: ${done} de ${of}\n`);
  };
  const say = (model: Prepared | Searched, text: string) => {
    const contradictions = model.status === 'SEARCHED' && model.kinds.contradiction.state === 'searched' ? 'searched' : report.contradictions;
    print({schema_version: 1, ...report, contradictions, model}, searchText(report, true) + '\n' + text);
  };
  const sayUnions = (unions: PreparedUnions | SearchedUnions, text: string) =>
    print({schema_version: 1, ...report, unions}, searchText(report, true) + '\n' + text);
  if (yes === undefined && join) {
    const prepared = prepareUnions(where, scope);
    return sayUnions(prepared, prepared.status === 'NOTICE' ? unionNoticeText(prepared) :
      [`${NOTHING[prepared.status]}. No ha salido ninguna nota.`, ...unionCounts(prepared), ''].join('\n'));
  }
  if (yes === undefined) {
    const prepared = prepareSearch(where, scope, progress);
    return say(prepared, prepared.status === 'NOTICE' ? noticeText(prepared) :
      [`${NOTHING[prepared.status]}. No ha salido ninguna nota.`, ...modelLines(prepared), ''].join('\n'));
  }
  const stop = new AbortController();
  const cancel = () => stop.abort();
  // The program of the model has a group of its own: whatever ends Cortex has to end it.
  for (const name of ENDING) process.once(name, cancel);
  try {
    const done = join ? await searchUnions(where, scope, yes, stop.signal, progress) : await searchWithModel(where, scope, yes, stop.signal, progress);
    if ('kind' in done) sayUnions(done, searchedUnionsText(done)); else say(done, searchedText(done));
    if (done.stopped !== null) process.exitCode = 1;
  } finally {
    for (const name of ENDING) process.off(name, cancel);
  }
}
