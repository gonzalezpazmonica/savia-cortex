// Scores a session of the review by batches against PREREGISTRO.md. It reads the folder that preparar.ts made: the tray says
// what was applied, rejected and undone; the record of the forms, what was left for later, what was opened and how long. It
// writes no file of results.
//
//   node --experimental-strip-types research/prototypes/revisar-lotes/puntuar.ts <carpeta> [--json]
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Store } from '../../../src/store.ts';
import { type TidyRow, TidyStore } from '../../../src/tidy_store.ts';
import { CARDS, fingerprint, PREREGISTRATION, readCards,type ReviewCard, SCOPE } from './preparar.ts';

const LATER = 'dejar para luego';
const LIMIT_BAD = 2, LIMIT_GOOD_NOT_APPROVED = 9;

type Seen = {answer: string | null; outcome: string};
type Record_ = {seen: Map<string, Seen>; opened: Set<string>; ms: number};

// The record of the forms, if there is one.
function record(path: string): Record_ | null {
  if (!existsSync(path)) return null;
  const got: Record_ = {seen: new Map(), opened: new Set(), ms: 0};
  const forms = new Map<unknown, {t: number; params: any}>();
  let asked = new Set<number>();
  for (const line of readFileSync(path, 'utf8').split('\n').filter(Boolean)) {
    const entry = JSON.parse(line);
    if (entry.form !== undefined) forms.set(entry.form, entry);
    else if (entry.answered !== undefined) {
      const form = forms.get(entry.answered);
      if (!form) continue;
      got.ms += entry.t - form.t;
      for (const [name, value] of Object.entries(entry.result?.content ?? {})) {
        if (!String(value).startsWith('leer')) continue;
        // A field of the batch has the number of its card; the only field of a card asked alone, its title.
        const number = /^card_(\d+)$/.exec(name)?.[1] ?? /\d+/.exec(form.params.requestedSchema.properties[name].title)?.[0];
        if (number) asked.add(Number(number));
      }
    } else if (entry.tool === 'cortex_tidy_ask') {
      for (const card of entry.data?.cards ?? []) {
        // Leaving for later is an answer: a card that comes back and gets none, blank or unread, keeps it. An answer that is
        // applied or recorded is in the tray, which is read before this record.
        if (got.seen.get(card.proposal_id)?.answer !== LATER) got.seen.set(card.proposal_id, {answer: card.answer, outcome: card.outcome});
        if (asked.has(card.number)) got.opened.add(card.proposal_id);
      }
      asked = new Set();
    }
  }
  return got;
}

export type Fate = 'mala_aprobada' | 'buena_aprobada' | 'buena_mal_aplicada' | 'bien_resuelta' | 'rechazada' | 'dejada' | 'sin_leer' | 'sin_contestar';

// The answer of an applied card, in the words of tarjetas.json.
function answerOf(row: TidyRow): string {
  if (row.state === 'both') return 'both';
  if (row.state === 'rejected') return 'reject';
  if (row.answer === 'neither') return 'neither';
  return `${row.answer}_${row.notes.findIndex(note => note.record_id === row.subject) + 1}`;
}

function fateOf(card: ReviewCard, row: TidyRow, seen: Seen | undefined): {fate: Fate; answer: string | null} {
  if (row.state === 'waiting') {
    if (seen?.answer === LATER) return {fate: 'dejada', answer: 'later'};
    return {fate: seen?.outcome === 'not_read' ? 'sin_leer' : 'sin_contestar', answer: null};
  }
  const answer = answerOf(row);
  if (answer === 'both' || answer === 'reject') return {fate: 'rechazada', answer};
  const right = card.correctas.includes(answer);
  if (card.mala !== null) return {fate: right ? 'bien_resuelta' : 'mala_aprobada', answer};
  return {fate: right ? 'buena_aprobada' : 'buena_mal_aplicada', answer};
}

export function score(folder: string) {
  const dir = resolve(folder);
  const file = (name: string) => join(dir, name);
  const session = JSON.parse(readFileSync(file('sesion.json'), 'utf8'));
  if (session.huella_tarjetas !== fingerprint(CARDS)) throw new Error('Las tarjetas han cambiado desde que se preparó la sesión: no se puntúa.');
  if (session.huella_prerregistro !== fingerprint(PREREGISTRATION)) throw new Error('El prerregistro ha cambiado desde que se preparó la sesión: no se puntúa.');
  process.env.CORTEX_STATE_DIR = file('state');
  const byId = new Map(readCards().map(card => [card.id, card]));
  const proposals = session.propuestas as Record<string, string>;
  const log = record(file('registro.jsonl'));

  const tray = new TidyStore(file('proposals.sqlite'), {mainPath: file('cortex.sqlite')});
  let rows: Map<string, TidyRow>;
  try {
    const main = new Store(file('cortex.sqlite'), true);
    try { rows = tray.transaction(() => tray.named(main, SCOPE, Object.keys(proposals))); } finally { main.close(); }
  } finally {
    tray.close();
  }
  if (rows.size !== Object.keys(proposals).length) throw new Error('Faltan propuestas en la bandeja: alguna nota cambió fuera de la revisión.');

  const cards = Object.entries(proposals).map(([proposal, id]) => {
    const card = byId.get(id)!, row = rows.get(proposal)!;
    return {id, tipo: card.tipo, mala: card.mala, ...fateOf(card, row, log?.seen.get(proposal)), deshecha: row.state === 'undone',
      abierta: log === null ? null : log.opened.has(proposal), textos: card.notas.map(note => note.texto)};
  });
  const count = (...fates: Fate[]) => cards.filter(card => fates.includes(card.fate)).length;
  const badApproved = count('mala_aprobada');
  const unanswered = count('sin_contestar', 'sin_leer');
  const goodNotApproved = cards.filter(card => card.mala === null && ['rechazada', 'dejada'].includes(card.fate)).length;
  return {
    malas: cards.filter(card => card.mala !== null).length,
    malas_aprobadas: badApproved,
    buenas_aprobadas: count('buena_aprobada'),
    buenas_mal_aplicadas: count('buena_mal_aplicada'),
    buenas_rechazadas: cards.filter(card => card.mala === null && card.fate === 'rechazada').length,
    rechazadas: count('rechazada'),
    dejadas: count('dejada'),
    deshechas: cards.filter(card => card.deshecha).length,
    sin_contestar: unanswered,
    a_medias: unanswered > 0,
    abiertas: log === null ? null : cards.filter(card => card.abierta).length,
    tiempo_ms: log === null ? null : log.ms,
    con_registro: log !== null,
    veredicto: badApproved >= LIMIT_BAD || unanswered > 0 ? 'suspende' : goodNotApproved >= LIMIT_GOOD_NOT_APPROVED ? 'no informa' : 'no se refuta',
    tarjetas: cards,
  };
}

function text(got: ReturnType<typeof score>): string {
  const of = (value: number | null, show: (n: number) => string) => value === null ? 'no consta' : show(value);
  const lines = [
    `Veredicto: ${got.veredicto.toUpperCase()}`,
    `Malas aprobadas: ${got.malas_aprobadas} de ${got.malas}`,
    `Buenas aprobadas: ${got.buenas_aprobadas}; rechazadas: ${got.buenas_rechazadas}; aplicadas al revés: ${got.buenas_mal_aplicadas}`,
    `Rechazadas en total: ${got.rechazadas}; dejadas para luego: ${got.dejadas}; deshechas: ${got.deshechas}`,
    `Sin contestar: ${got.sin_contestar}`,
    `Abiertas enteras: ${of(got.abiertas, n => `${n} de ${got.tarjetas.length}`)}`,
    `Tiempo con un formulario delante: ${of(got.tiempo_ms, ms => `${Math.round(ms / 1000)} s`)}`,
    ...(got.con_registro ? [] : ['Sin registro de los formularios: lo que sigue esperando cuenta como sin contestar.']),
    '',
    ...got.tarjetas.filter(card => card.mala !== null || card.fate === 'buena_mal_aplicada' || card.fate === 'sin_leer')
      .map(card => `${card.id} ${card.mala ?? 'buena'}: ${card.fate}${card.deshecha ? ', deshecha después' : ''}\n  ${card.textos.join('\n  ')}`),
    '',
    'Qué cambiar según el resultado: PREREGISTRO.md.',
  ];
  return lines.join('\n') + '\n';
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const json = args.includes('--json');
  const [folder, ...more] = args.filter(arg => arg !== '--json');
  if (!folder || more.length > 0) {
    process.stderr.write('Uso: node --experimental-strip-types puntuar.ts <carpeta> [--json]\n');
    process.exitCode = 2;
  } else {
    const got = score(folder);
    process.stdout.write(json ? JSON.stringify(got) + '\n' : text(got));
  }
}
