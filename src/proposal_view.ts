// What a person reads before deciding (SC-008; A1, G12): what will be remembered, who proposes it, where
// it comes from and what each answer does. Everything a client wrote is data: hidden characters are
// escaped and said so, and every line of it is marked so it cannot pass for a line of this program.
import { CortexError } from './errors.ts';
import { hasHidden, inherited, type Pairs, present, same as same_, type Use, type Validity } from './validity.ts';
import type { Answer, Dated } from './review.ts';
import type { Rested } from './dependencies.ts';
import type { ReasonCode } from './history.ts';
import type { AcceptOutcome, ProposalView } from './proposal_store.ts';
import type { ShownVersion as Version } from './reads.ts';
import { correctedLabels, type Labels, sharedLabels, type Target as Asked } from './schema.ts';
import { loose } from './store.ts';

// Controls (line feed and tab aside), format and direction characters, line separators, private use,
// unpaired surrogates and whatever else renders as nothing.
const HIDDEN = /(?![\n\t])[\p{Cc}\p{Cf}\p{Co}\p{Cs}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}]/gu;

export type Shown = {shown: string; escaped: number};

export function visible(value: string, singleLine = false): Shown {
  const hidden = singleLine ? new RegExp(`${HIDDEN.source}|[\\n\\t]`, 'gu') : HIDDEN;
  const escaped = value.match(hidden)?.length ?? 0;
  if (escaped === 0) return {shown: value, escaped};
  // With an escape in the text, a backslash written by the client has to be told apart from ours.
  return {shown: value.replaceAll('\\', '\\\\').replace(hidden, c => `\\u{${c.codePointAt(0)!.toString(16).toUpperCase()}}`), escaped};
}

export function shellQuote(value: string): string {
  return /^[A-Za-z0-9_\/.:=-]+$/.test(value) ? value : `'${value.replaceAll("'", "'\\''")}'`;
}

// A command for the person to paste. Their shell may not have the state directory of this process, where the
// withdrawal key and the mirror of the ledger are: the line carries it.
export function commandLine(args: string[]): string {
  const dir = process.env.CORTEX_STATE_DIR;
  return (dir ? `CORTEX_STATE_DIR=${shellQuote(dir)} ` : '') + args.map(shellQuote).join(' ');
}

const STATES = {
  PENDING: 'pendiente de tu decisión', ACCEPTED: 'aceptada', REJECTED: 'rechazada',
  EXPIRED: 'caducada', FAILED: 'no se pudo aplicar',
} as const;

// Why a note left (SC-008 annex A5), after «Motivo: ».
export const REASON_PHRASES: Record<ReasonCode, string> = {
  wrong: 'estaba equivocado', outdated: 'ya no vale, algo ha cambiado', duplicate: 'estaba repetido',
  private: 'no debe guardarse', other: 'otro',
};
const why = (code: ReasonCode | null | undefined) => code === null || code === undefined ? 'no consta' : REASON_PHRASES[code];

// The same states after «la propuesta …».
const OUTCOMES = {
  PENDING: 'sigue pendiente', ACCEPTED: 'está aceptada', REJECTED: 'está rechazada',
  EXPIRED: 'está caducada', FAILED: 'no se pudo aplicar',
} as const;

const REASONS: Record<string, string> = {
  STALE_VERSION: 'el recuerdo cambió después de que se propusiera',
  ALREADY_REVOKED: 'ese recuerdo ya estaba retirado o corregido',
  NOT_FOUND: 'ese recuerdo ya no existe',
  SAME_TEXT: 'el recuerdo ya tenía ese mismo texto, tipo y proyecto',
  IDENTITY_EXPIRED: 'el permiso de quien lo propuso ha caducado',
  NAMESPACE_RESTORED: 'los recuerdos se restauraron desde una copia después de proponerlo',
};

const EXPLANATIONS: Record<string, string> = {
  NOT_FOUND: 'No hay ninguna propuesta con ese número para este permiso.',
  SIMILAR_EXISTS: 'Ya hay un recuerdo que solo se distingue de este en espacios, mayúsculas, acentos, tipo o proyecto. No se ha ' +
    'hecho nada y la propuesta sigue pendiente. Míralo con «proposals show»: si quieres tener los dos, copia la línea ' +
    'para decir que sí que aparece allí.',
  NOT_PENDING: 'Esa propuesta ya está decidida y no se puede rechazar. Si se aceptó, para quitar la nota hay que retirarla.',
  HASH_MISMATCH: 'La huella no coincide con la de la propuesta. No se ha hecho nada. Vuelve a mirarla con «proposals show».',
  IDENTITY_EXPIRED: 'El permiso del fichero que has indicado ha caducado.',
  RESTORE_IN_PROGRESS: 'Hay una restauración en marcha. Inténtalo dentro de un momento.',
  INVALID_INPUT: 'Algún dato o fichero de la orden no es válido.',
  SET_ASIDE: 'Hay un recuerdo apartado de por medio. No se ha hecho nada y la propuesta sigue pendiente. Recupéralo con ' +
    '«cortex recover»; si lo que pasa es que el texto ya está apartado y quieres tener los dos, repite la orden con --keep-both.',
  UNAVAILABLE: 'No se ha podido leer o escribir. La propuesta no se ha dado por decidida: vuelve a mirar su estado.',
};

export function explain(code: string, detail?: string): string {
  if (code === 'WITHDRAWN_BEFORE') {
    return 'Ese texto ya se retiró antes. No se ha hecho nada y la propuesta sigue pendiente. Míralo con «proposals show»: ' +
      'si aun así quieres guardarlo, copia la línea para decir que sí que aparece allí.';
  }
  if (detail?.startsWith('WITHDRAWAL_KEY_')) {
    return 'No se ha podido comprobar si ese texto se retiró antes: falta la clave de retiradas o no sirve. No se ha perdido ' +
      'nada y la propuesta sigue pendiente. Recupera el fichero withdrawal.key y repite la orden.';
  }
  if (detail?.startsWith('PROPOSAL_STORE_MISMATCH')) return 'Esa cola de propuestas es de otra base de recuerdos. No se ha hecho nada.';
  if (detail?.startsWith('CLOCK_BEHIND_PROPOSAL')) {
    return 'El reloj de este ordenador va por detrás de la fecha de la propuesta. No se ha hecho nada: ' +
      'ponlo en hora y vuelve a intentarlo, o rechaza la propuesta.';
  }
  return EXPLANATIONS[code] ?? 'No se ha podido completar la orden.';
}

const when = (iso: string) => `${iso.slice(0, 10)} a las ${iso.slice(11, 16)} (hora UTC)`;

// The margin goes on every screen line, not only after each line feed: a text padded to the width of the
// terminal would otherwise go on at column 0. Lines are cut here, at WIDTH columns or at what a narrower
// terminal has. From U+0300 on a character counts double and a tab as eight, so none takes more than counted.
const WIDTH = 72;
const MARGIN = '  | ';
const columns = (text: string) => [...text].reduce((n, c) => n + (c === '\t' ? 8 : c.codePointAt(0)! < 0x300 ? 1 : 2), 0);

function rows(line: string, room: number): string[] {
  const out: string[] = [];
  let row = '', used = 0;
  const cut = () => { out.push(row); row = ''; used = 0; };
  // A word that fits on a line of its own is not split.
  for (const word of line.match(/[^ ]+ ?| /g) ?? []) {
    const size = columns(word);
    if (used + size > room && size <= room) cut();
    for (const c of word) {
      if (used + columns(c) > room) cut();
      row += c;
      used += columns(c);
    }
  }
  out.push(row);
  return out;
}

function block(text: string, screen = WIDTH) {
  const room = Math.max(20, Math.min(WIDTH, screen || WIDTH)) - MARGIN.length;
  return text.split('\n').flatMap(line => rows(line, room)).map(row => MARGIN + row).join('\n');
}

// `replaced`: a correction already replaced this note, and its text is still kept. `keepsText`: correcting it would
// keep the text; it does not when the ledger says it was withdrawn. `earlier`: replaced texts that go with it.
// `textHere`: false for an old version whose text did not come in the copy that was restored.
type Target = Partial<Labels> & Validity & {version: number; text: string | null; source_ref: string; dependents: number | undefined;
  replaced?: boolean; textHere?: boolean; keepsText?: boolean; earlier?: {own: number; derived: number}; union?: Joined; aside?: boolean;
  date?: string};
// SC-008 annex A6: what a withdrawal of the note does to the unions it is in (`Store.undoing`), with the text of each note of
// them; `itself` when the note is a union.
export type Joined = {undone: string[]; returns: string[]; also_withdrawn: string[]; text_not_here: string[]; shares_a_sentence: string[];
  set_aside: string[]; itself: boolean; texts: Map<string, string | null>};
// The notes that already hold the proposed text, kind and project, and those that differ only in spaces, capitals,
// accents, kind or project.
export type Same = {identical: string[]; similar: Array<Partial<Labels> & {record_id: string; text: string}>};
// What one note that replaces several takes away, counted once for all of them (`Store.replacing`).
export type Together = {unkept: string[]; dependents: number | undefined; earlier: number};
export type Change = {removed: string; added: string};

// Words taken out and put in, in reading order. The words both ends share are set aside first; a middle too
// large to compare word by word is reported as one change.
export function changes(before: string, after: string): Change[] {
  const a = before.split(/\s+/u).filter(Boolean), b = after.split(/\s+/u).filter(Boolean);
  let head = 0, tail = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) head++;
  while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++;
  const x = a.slice(head, a.length - tail), y = b.slice(head, b.length - tail);
  const whole = (removed: string[], added: string[]) => ({removed: removed.join(' '), added: added.join(' ')});
  if (x.length * y.length > 1_000_000) return [whole(x, y)];
  // Longest common subsequence, from the end.
  const common = Array.from({length: x.length + 1}, () => new Uint32Array(y.length + 1));
  for (let i = x.length - 1; i >= 0; i--) {
    for (let j = y.length - 1; j >= 0; j--) {
      common[i][j] = x[i] === y[j] ? common[i + 1][j + 1] + 1 : Math.max(common[i + 1][j], common[i][j + 1]);
    }
  }
  const found: Change[] = [];
  let removed: string[] = [], added: string[] = [];
  const flush = () => {
    if (removed.length + added.length > 0) found.push(whole(removed, added));
    removed = [];
    added = [];
  };
  for (let i = 0, j = 0; i < x.length || j < y.length;) {
    if (i < x.length && j < y.length && x[i] === y[j]) { flush(); i++; j++; }
    else if (j === y.length || (i < x.length && common[i + 1][j] >= common[i][j + 1])) removed.push(x[i++]);
    else added.push(y[j++]);
  }
  flush();
  return found;
}

const MAX_CHANGES = 10;
const KINDS = {observe: 'guardar un recuerdo nuevo', revoke: 'retirar un recuerdo', correct: 'corregir un recuerdo', entity: 'una cosa con nombre',
  review: 'contestar el repaso de un recuerdo', link: 'que un recuerdo solo valga mientras valga otro'} as const;
const SHORT_KINDS = {observe: 'guardar un recuerdo', revoke: 'retirar un recuerdo', correct: 'corregir un recuerdo', entity: 'una cosa con nombre',
  review: 'contestar un repaso', link: 'enlazar dos recuerdos'} as const;
// SC-036.
export const USE_SAID: Record<Use, string> = {project: 'solo en su proyecto', person: 'en cualquier proyecto tuyo', shareable: 'puede compartirse'};
export const scopeSaid = (scope: Pairs) => Object.entries(scope).map(([key, value]) => `${key}=${value}`).join(', ');
// SC-034: the date a proposal gives, and what a yes to the answer of a review does, in words.
const dateOf = (dates: Dated) => dates.valid_until ? `«vale hasta el ${dates.valid_until}»` : `«repasar el ${dates.review_on}»`;
const reviewed = (payload: Payload) => payload.answer === 'set_aside' ?
  'El recuerdo queda apartado: no se usa hasta que lo recuperes con «cortex recover». No se borra, y lo que derive de él tampoco se usa.' :
  payload.answer === 'no_date' ? 'El recuerdo queda sin fecha. Su texto no cambia.' :
  `El recuerdo queda con la fecha ${dateOf(payload)}.${payload.answer === 'still_valid' ? ' Queda apuntado que hoy se comprobó que sigue valiendo.' : ''}` +
  ' Su texto no cambia.';

type Payload = {
  name?: string;
  kind?: string | null; project?: string | null; text?: string; record_id?: string; reason?: string; change_reason?: string; expected_version?: number;
  replaces?: Asked[]; reason_code?: ReasonCode; answer?: Answer; valid_until?: string; review_on?: string;
  scope?: Pairs | null; use?: Use | null; condition_id?: string; condition_version?: number;
  provenance?: {source_ref: string; observed_at: string};
};
export type Commands = {accept: string; reject: string};

// What a yes would do, as data: whatever has to decide something reads the code, never the sentence.
export type EffectCode = 'saves' | 'erases' | 'replaces' | 'dates' | 'already_saved' | 'similar_exists' | 'withdrawn_before' |
  'nothing_changed' | 'nothing_gone' | 'nothing_same' | 'target_set_aside' | 'unknown' | 'links' | 'scopes_differ' | 'scope_withdrawn';

// What the sentence of a code may name.
type Told = {operation: ProposalView['operation']; held: string | undefined; similar: boolean; derived: string;
  replaced: boolean; textHere: boolean; keepsText: boolean; earlier: string; count: number; unkept: number; union: string; review: string};

const nothing = (told: Told, why: string) => `No se ${told.operation === 'revoke' ? 'retirará' : 'cambiará'} nada: ${why} ` +
  'y la propuesta se cerrará como no aplicada.';
const copy = (held: string) => `No se guarda otra copia: ese texto ya está guardado (recuerdo ${held}) y no se crea otro.`;
const added = (near: boolean) => 'Se guarda este texto como un recuerdo nuevo, que aparecerá al buscar en este espacio.' +
  (near ? ' Quedará además del que ya hay casi igual.' : '');
const kept = ({count, unkept}: Told) => {
  const left = count - unkept;
  return (left === 0 ? '' : left === 1 ? 'De ellos, 1 texto se conserva como historia: solo se ve si se pide y solo se borra al retirar la nota.' :
    `${unkept === 0 ? `Los ${left}` : `De ellos, ${left}`} textos anteriores se conservan como historia: solo se ven si se piden y solo se borran al retirar la nota.`) +
    (unkept === 0 ? '' : `${left === 0 ? '' : ' '}${unkept === 1 ? 'Hay 1 que no se conserva' : `Hay ${unkept} que no se conservan`}: ` +
      'consta como retirado o deriva de otro de la lista.');
};
const swapped = (told: Told) => (told.count > 1 ? `El texto nuevo pasa a ser el vigente y los ${told.count} recuerdos anteriores dejan ` +
  `de aparecer al buscar, todos a la vez o ninguno. ${kept(told)}` : 'El texto nuevo pasa a ser el vigente y el anterior deja de aparecer al buscar, las dos ' +
  'cosas a la vez o ninguna. ' + (told.keepsText ? 'El texto anterior se conserva como historia: solo se ve si se pide y ' +
  'solo se borra al retirar la nota.' : 'El texto anterior consta como retirado: no se conserva.')) +
  (told.held !== undefined ? ' ' + copy(told.held) : told.similar ? ' ' + added(true) : '') + told.derived + told.earlier;

// The sentence for the person, chosen by the code.
export const EFFECT_PHRASES: Record<EffectCode, (told: Told) => string> = {
  saves: () => added(false),
  erases: told => (told.union !== '' ? told.union : told.replaced && !told.textHere ? 'Esa versión anterior queda como retirada. Su texto no está en esta base; ' +
    'así ninguna copia lo devolverá. El recuerdo vigente no cambia. No se puede deshacer.' : told.replaced ? 'Se borra el texto de esa versión anterior, que ya estaba corregida. El recuerdo ' +
    'vigente no cambia. No se puede deshacer.' :
    'Se borra el texto de ese recuerdo y deja de aparecer al buscar. No se puede deshacer.') + told.derived + told.earlier,
  replaces: swapped,
  dates: told => told.review,
  already_saved: told => copy(told.held!),
  links: () => 'El primero solo se presentará como vigente mientras valga el segundo. No se borra ni se retira nada.',
  scopes_differ: told => nothing(told, 'los recuerdos que se sustituyen no dicen lo mismo de dónde valen, y la propuesta no lo dice.'),
  scope_withdrawn: () => 'No se cambiará nada: una clave o un valor del ámbito es un texto que se retiró y no se escribe de nuevo. ' +
    'La propuesta seguirá pendiente: di que no, y que se proponga con otro ámbito o sin él.',
  similar_exists: told => told.operation === 'correct' ? swapped(told) : added(true),
  // A plain yes is refused: what follows happens only with the express answer.
  withdrawn_before: told => 'Ese texto se retiró antes y un sí corriente no cambia nada. Con un sí que lo diga ' +
    `expresamente (--despite-withdrawal${told.similar ? ' y --keep-both' : ''}): ` +
    (told.operation === 'correct' ? swapped(told) : added(told.similar)),
  nothing_changed: told => nothing(told, told.count > 1 ?
    'alguno de los recuerdos cambió o ya no está desde que se propuso' : 'el recuerdo cambió después de proponerlo'),
  nothing_gone: told => nothing(told, told.replaced ? 'ese recuerdo ya se corrigió antes' : 'ese recuerdo ya estaba retirado'),
  nothing_same: told => nothing(told, 'el texto nuevo es el mismo que el actual, con el mismo tipo y proyecto'),
  // SC-017: acceptance refuses and the proposal stays to be decided.
  target_set_aside: told => `No se cambiará nada: ${told.count > 1 ? 'alguno de los recuerdos' : 'el recuerdo'} está apartado y la propuesta ` +
    'seguirá pendiente. Para aplicarla, recupéralo antes con «cortex recover».',
  unknown: () => 'No se ha podido comprobar qué pasaría. Mientras siga así, decir que sí fallará sin cambiar nada.',
};

// Annex A6, in one go: that the note is in a union, what goes and what comes back.
function undoes({undone, returns, also_withdrawn, text_not_here, shares_a_sentence, set_aside}: Joined): string {
  const others = returns.length + also_withdrawn.length + text_not_here.length;
  const used = returns.length - set_aside.length;
  const back = used === 0 ? '' : used === 1 ? (others === 1 ? ' El otro recuerdo vuelve' : ' Otro recuerdo vuelve') +
    ' a estar vigente, suelto y con el texto que tenía.' :
    ` ${others === used ? `Los otros ${used}` : `Otros ${used}`} recuerdos vuelven a estar vigentes, sueltos y con el texto que tenían.`;
  // SC-017: what was set aside as a union does not come back into use.
  const aside = set_aside.length === 0 ? '' : set_aside.length === 1 ?
    ' 1 recuerdo vuelve apartado, porque lo estaba la nota que lo juntó o aquella de la que deriva: no se usa hasta que la recuperes.' :
    ` ${set_aside.length} recuerdos vuelven apartados, porque lo estaba la nota que los juntó o aquella de la que derivan: ` +
      'no se usan hasta que la recuperes.';
  const count = (n: number, one: string, many: string) => n === 0 ? '' : n === 1 ? ` ${one}` : ` ${many.replace('#', String(n))}`;
  return 'Este recuerdo forma parte de una unión. Al retirarlo, la unión se deshace: se borran su texto y el de la nota que lo juntó con otros' +
    (undone.length === 1 ? '.' : `, también en ${undone.length === 2 ? 'la nota que la sustituyó' : `las ${undone.length - 1} notas que la sustituyeron`} después.`) + back + aside +
    count(also_withdrawn.length, 'Otro no vuelve y también se retira: repite el texto entero de uno retirado.',
      'Otros # no vuelven y también se retiran: repiten el texto entero de uno retirado.') +
    count(text_not_here.length, 'Hay otro que no puede volver: su texto no está en esta base.', 'Hay otros # que no pueden volver: su texto no está en esta base.') +
    count(shares_a_sentence.length, 'Atención: uno de los que vuelven también dice alguna frase del que retiras; si no la quieres, retíralo después.',
      'Atención: # de los que vuelven también dicen alguna frase del que retiras; si no la quieres, retíralos después.') +
    ' No se puede deshacer.';
}

const visibleLabel = (value: string | null | undefined) =>
  value === null || value === undefined ? null : {shown: visible(value, true).shown, exact: value};

export function describe(view: ProposalView, target: (id: unknown) => Target | undefined,
                         withdrawn: Array<{record_id: string; withdrawn_at: string | null}> = [], checkProblem?: string,
                         same: Same = {identical: [], similar: []}, together?: Together, refused?: CortexError) {
  if (view.operation === 'link' && view.payload !== null) return describeLink(view, target, refused);
  const payload = (view.payload ?? {}) as Payload;
  const pending = view.state === 'PENDING';
  const revoke = view.operation === 'revoke';
  const correct = view.operation === 'correct';
  const review = view.operation === 'review';
  // They act on a note that is there, at the version the person was shown.
  const onRecord = (revoke || correct || review) && pending;
  // One note that replaces several: each of them is shown whole, and what happens to all of them is said once.
  const list = correct ? payload.replaces ?? [] : [];
  const several = list.map(asked => ({...asked, now: pending ? target(asked.record_id) : undefined}));
  const record = onRecord && list.length === 0 ? target(payload.record_id) : undefined;
  const aside = record?.aside === true || several.some(({now}) => now?.aside === true);
  const changed = onRecord && (list.length === 0 ? record?.version !== payload.expected_version :
    several.some(({now, expected_version}) => now?.version !== expected_version));
  // The text of an earlier version can still be withdrawn.
  const replaced = onRecord && !changed && record?.replaced === true;
  // Any other record at another version than the first is already withdrawn, and acceptance will refuse it.
  const gone = onRecord && !changed && (list.length === 0 ? record?.version !== 1 && !(revoke && replaced) :
    several.some(({now}) => now?.version !== 1));
  let escaped = 0;
  const safe = (value: string, singleLine = false) => {
    const result = visible(value, singleLine);
    escaped += result.escaped;
    return result.shown;
  };
  const optional = (value: string | null | undefined, singleLine = false) =>
    value === null || value === undefined ? null : safe(value, singleLine);
  // `shown` is safe to put on a screen; `exact` is what the hash covers.
  const field = (value: string | null | undefined) =>
    value === null || value === undefined ? null : {shown: safe(value), exact: value};

  // The kind and project a yes would leave the note with; of a withdrawal, those of the note it takes away.
  const labelsOf = (note: Target | undefined): Labels => ({kind: note?.kind ?? null, project: note?.project ?? null});
  const before = list.length === 0 ? labelsOf(record) : sharedLabels(several.map(({now}) => labelsOf(now)));
  const labels = revoke ? before : correctedLabels(payload, before);
  const single = (value: string | null) => value === null ? null : {shown: safe(value, true), exact: value};
  // SC-036: where the note would hold and what it could be used for; undefined when what it replaces differs and nothing says.
  const conditionsBefore = list.length === 0 ? [present(record ?? {})] : several.map(({now}) => present(now ?? {}));
  const validity = revoke ? undefined : effective(conditionsBefore, payload);
  const revalid = correct && validity !== undefined && !same_(validity, conditionsBefore[0]!);
  const shown = {
    kind: single(labels.kind), project: single(labels.project),
    previous_kind: single(correct && labels.kind !== before.kind ? before.kind : null),
    previous_project: single(correct && labels.project !== before.project ? before.project : null),
    principal: safe(view.principal, true), namespace: safe(view.namespace, true),
    client_name: optional(view.client?.name, true), client_version: optional(view.client?.version, true),
    source_ref: optional(payload.provenance?.source_ref, true), observed_at: payload.provenance?.observed_at ?? null,
    text: field(revoke || review ? record?.text : payload.text), previous_text: field(correct ? record?.text : null),
    date: payload.valid_until ?? payload.review_on ? dateOf(payload) : null,
    reason: field(correct ? payload.change_reason : payload.reason),
    record_source_ref: optional(record?.source_ref, true),
  };
  const replaces = several.map(({now, record_id, expected_version}) => ({record_id: safe(record_id, true), expected_version,
    text: field(now?.text), kind: single(now?.kind ?? null), project: single(now?.project ?? null),
    source_ref: optional(now?.source_ref, true), keeps_text: !(together?.unkept.includes(record_id) ?? now?.keepsText === false)}));
  // Told apart by whoever counts them; without that, note by note, and one that derives from two is counted twice.
  const below = list.length === 0 ? record?.dependents : together ? together.dependents :
    several.some(({now}) => now && now.dependents === undefined) ? undefined : several.reduce((n, {now}) => n + (now?.dependents ?? 0), 0);
  const dependents = onRecord && !changed && !gone ? below ?? null : null;
  const relabelled = labels.kind !== before.kind || labels.project !== before.project;
  const sameWords = correct && typeof record?.text === 'string' && record.text.normalize('NFC') === payload.text?.normalize('NFC');
  const unchanged = sameWords && !relabelled && !revalid;
  const edits = correct && typeof record?.text === 'string' ? changes(record.text, payload.text ?? '') : [];
  const held = same.identical.length > 0 ? visible(same.identical[0], true).shown : undefined;
  const them = list.length > 0 ? 'ellos' : 'él';
  const derived = () => below === undefined ?
    ` También se retiran los recuerdos derivados de ${them}; son demasiados para contarlos aquí.` :
    below === 1 ? ` También se retira 1 recuerdo derivado de ${them}.` :
    below > 0 ? ` También se retiran ${below} recuerdos derivados de ${them}.` : '';
  // A correction keeps what the note itself replaced; only the notes derived from it are withdrawn.
  const earlier = changed || gone ? 0 : list.length > 0 ? together?.earlier ?? several.reduce((n, {now}) => n + (now?.earlier?.derived ?? 0), 0) :
    record?.earlier === undefined ? 0 : record.earlier.derived + (revoke || record.keepsText === false ? record.earlier.own : 0);
  const history = earlier === 0 ? '' : earlier === 1 ? ' También se borra 1 versión anterior guardada como historia.' :
    ` También se borran ${earlier} versiones anteriores guardadas como historia.`;
  // In the order acceptance refuses (STALE_VERSION, ALREADY_REVOKED, SAME_TEXT, then what saving the text meets),
  // except that a withdrawn text is said before a similar one: with both, the yes has to answer the two.
  const effect = (): EffectCode => {
    if (changed) return 'nothing_changed';
    if (gone) return 'nothing_gone';
    if (revoke) return 'erases';
    if (review) return aside ? 'target_set_aside' : 'dates';
    if (aside) return 'target_set_aside';
    if (correct && validity === undefined) return 'scopes_differ';
    if (validity !== undefined && hasHidden(validity)) return 'scope_withdrawn';
    if (unchanged) return 'nothing_same';
    // A text already kept is pointed to without asking the ledger, unless it is to take the place of others (annex A6).
    if (held !== undefined && !(correct && (withdrawn.length > 0 || checkProblem !== undefined))) return correct ? 'replaces' : 'already_saved';
    if (checkProblem !== undefined) return 'unknown';
    if (withdrawn.length > 0) return 'withdrawn_before';
    if (same.similar.length > 0) return 'similar_exists';
    return correct ? 'replaces' : 'saves';
  };
  const code = pending ? effect() : null;
  const union = code === 'erases' && record?.union !== undefined && record.union.undone.length > 0 ? record.union : undefined;
  // Withdrawing the union itself takes the notes it joined with it.
  const whole = code === 'erases' && union === undefined && record?.union?.itself === true ?
    ' Es una unión: los recuerdos que juntó no vuelven, se borran con ella. Si solo quieres quitar uno, retira ese.' : '';
  const told = (): Told => ({operation: view.operation, held, similar: same.similar.length > 0,
    derived: onRecord && !changed && !gone ? derived() : '', replaced, textHere: record?.textHere !== false,
    keepsText: record?.keepsText !== false, earlier: history + whole, union: union === undefined ? '' : undoes(union), review: review ? reviewed(payload) : '', count: Math.max(1, list.length), unkept: replaces.filter(note => !note.keeps_text).length});
  const effects = {
    if_accepted: code === null ? '' : EFFECT_PHRASES[code](told()) + (review || shown.date === null ? '' :
      ` El recuerdo queda con la fecha ${shown.date}.`),
    if_rejected: 'No cambia ningún recuerdo. El texto de la propuesta se borra de la cola.',
    if_nothing: `No cambia ningún recuerdo. La propuesta caduca el ${when(view.expires_at)} y su texto se borra.`,
  };
  const data = {
    proposal_id: view.proposal_id, operation: view.operation, state: view.state, state_text: STATES[view.state],
    failure_code: view.failure_code, payload_hash: view.payload_hash, proposed_at: view.proposed_at,
    expires_at: view.expires_at, decided_at: view.decided_at,
    proposer: {principal: shown.principal, namespace: shown.namespace, client_name: shown.client_name,
      client_version: shown.client_version, client_verified: false},
    provenance: view.payload === null ? null : {source_ref: shown.source_ref, observed_at: shown.observed_at, verified: false},
    record_id: payload.record_id ?? null, expected_version: payload.expected_version ?? null,
    kind: shown.kind, project: shown.project, ...validity,
    ...(view.operation === 'observe' || review || view.payload === null ? {} : {reason_code: payload.reason_code ?? 'other'}),
    ...(list.length === 0 ? {} : {replaces}),
    ...(shown.date === null ? {} : {date: shown.date}),
    text: shown.text, reason: shown.reason, record_source_ref: shown.record_source_ref,
    ...(correct ? {previous_text: shown.previous_text,
      previous_kind: visibleLabel(before.kind), previous_project: visibleLabel(before.project),
      changes: edits.map(edit => ({removed: visible(edit.removed).shown, added: visible(edit.added).shown}))} : {}),
    ...(same.identical.length + same.similar.length === 0 ? {} : {already_saved: {identical: same.identical,
      similar: same.similar.map(note => ({record_id: note.record_id, kind: visibleLabel(note.kind), project: visibleLabel(note.project),
        text: visible(note.text).shown}))}}),
    target_changed: changed, dependents, ...(onRecord ? {previous_versions: earlier} : {}),
    ...(union === undefined ? {} : {union: {undone: union.undone, returns: union.returns, also_withdrawn: union.also_withdrawn,
      text_not_here: union.text_not_here, shares_a_sentence: union.shares_a_sentence,
      ...(union.set_aside.length > 0 && {set_aside: union.set_aside})}}), hidden_characters: escaped,
    effects: pending ? effects : null,
    effect: code === null ? null : {code},
    withdrawn_before: withdrawn,
    ...(checkProblem === undefined ? {} : {withdrawn_check_problem: checkProblem}),
  };

  const text = (commands: Commands, screen?: number) => {
    const quoted = (value: string) => block(value, screen);
    // «Tipo» and «Proyecto», one line of the margin each, only when there is something to say.
    const label = (name: string, now: string | undefined, was: string | undefined, changes: boolean) => now === undefined && !changes ? [] :
      [quoted(changes ? `${name}: ${was ?? `(sin ${name.toLowerCase()})`} → ${now ?? `(sin ${name.toLowerCase()})`}` : `${name}: ${now}`)];
    const labelled = () => {
      const changes = correct && (record !== undefined || list.length > 0);
      const lines = [...label('Tipo', shown.kind?.shown, shown.previous_kind?.shown, changes && labels.kind !== before.kind),
        ...label('Proyecto', shown.project?.shown, shown.previous_project?.shown, changes && labels.project !== before.project)];
      const where = [...(validity?.scope ? [quoted(`Ámbito: ${scopeSaid(validity.scope)}`)] : []),
        ...(validity?.use ? [quoted(`Uso permitido: ${USE_SAID[validity.use]}`)] : [])];
      return [...(lines.length === 0 ? [] : ['', 'Con qué tipo y proyecto (también entran en la huella):', ...lines]),
        ...(where.length === 0 ? [] : ['', 'Dónde vale y para qué puede usarse:', ...where]),
        ...(revalid && validity?.scope === undefined && conditionsBefore[0]?.scope ? ['', 'Atención: deja de tener ámbito.'] : [])];
    };
    const out = [
      `Propuesta ${view.proposal_id}`,
      `Estado: ${STATES[view.state]}` + (view.failure_code ? ` (${REASONS[view.failure_code] ?? view.failure_code})` : ''),
      `Qué pide: ${list.length > 0 ? `sustituir ${list.length} recuerdos por uno` : KINDS[view.operation]}`, '',
    ];
    if (view.payload === null) {
      out.push('El texto propuesto ya se borró de la cola. Solo queda su huella:', `  ${view.payload_hash}`);
      return out.join('\n') + '\n';
    }
    const left = ['', `Motivo que quedará apuntado: ${why(payload.reason_code ?? 'other')}. Lo que está escrito arriba sirve para decidir y no se guarda.`];
    const dated = shown.date === null ? [] : ['', 'Con qué fecha (también entra en la huella):', quoted(shown.date)];
    // SC-034: the date of a note does not pass to the one that corrects it.
    const lost = correct && shown.date === null && (record?.date !== undefined || several.some(({now}) => now?.date !== undefined)) ?
      ['', 'Atención: lo que corriges tiene una fecha y la nota nueva no la hereda. Quedará en el repaso hasta que le digas la suya.'] : [];
    if (review) {
      out.push('El recuerdo que se repasa:', shown.text === null ? '  (su texto ya no está disponible)' : quoted(shown.text.shown), ...labelled(), '',
        'Qué se contesta:', quoted(reviewed(payload)), '');
    } else if (view.operation === 'observe') out.push('Lo que se va a recordar:', quoted(shown.text!.shown), ...labelled(), ...dated);
    else if (list.length > 0) {
      out.push(`Ahora son ${list.length} recuerdos, y todos pasarían a ser historia de uno nuevo:`);
      replaces.forEach((note, i) => out.push('', `${i + 1} de ${list.length}. Recuerdo ${note.record_id}:`,
        note.text === null ? '  (su texto ya no está disponible)' : quoted(note.text.shown),
        ...label('Tipo', note.kind?.shown, undefined, false), ...label('Proyecto', note.project?.shown, undefined, false),
        ...(note.source_ref === null ? [] : ['  Venía de:', quoted(note.source_ref)]),
        ...(note.text !== null && !note.keeps_text ? ['  El texto de este no se conservaría.'] : [])));
      out.push('', 'En su lugar pondría:', quoted(shown.text!.shown), ...labelled(), ...dated, ...lost, '',
        'Por qué, según quien lo propone:', quoted(shown.reason!.shown), ...left);
    } else if (correct) {
      out.push('Ahora pone:', shown.previous_text === null ? '  (su texto ya no está disponible)' : quoted(shown.previous_text.shown),
        '', 'Pasaría a poner:', quoted(shown.text!.shown), ...labelled(), ...dated, ...lost, '');
      if (edits.length > 0 || (shown.previous_text !== null && !unchanged)) {
        out.push('Qué cambia:');
        if (sameWords) out.push('  El texto no cambia: solo el tipo, el proyecto, el ámbito o el uso.');
        else if (loose(record!.text!) === loose(payload.text!)) out.push('  Solo cambian espacios, mayúsculas o acentos.');
        for (const {removed, added} of edits.slice(0, MAX_CHANGES)) {
          const [from, to] = [visible(removed).shown, visible(added).shown];
          out.push(quoted(removed === '' ? `se añade «${to}»` : added === '' ? `se quita «${from}»` : `«${from}» pasa a ser «${to}»`));
        }
        if (edits.length > MAX_CHANGES) out.push(`  … y ${edits.length - MAX_CHANGES} cambios más: compara los dos textos.`);
        out.push('');
      }
      out.push('Por qué, según quien lo propone:', quoted(shown.reason!.shown), ...left);
    } else {
      out.push('El recuerdo que se va a olvidar:',
        shown.text !== null ? quoted(shown.text.shown) : replaced ?
          record?.textHere === false ? '  (una versión anterior: su texto no vino en la copia que se restauró)' :
          '  (una versión anterior: su texto se ve con «proposals history», este número de recuerdo y --with-text)' :
          '  (su texto ya no está disponible)',
        ...(replaced ? [`  Recuerdo ${visible(String(payload.record_id), true).shown}`] : []), ...labelled(), '');
      if (union !== undefined) {
        const list = (title: string, ids: string[]) => ids.length === 0 ? [] : [title, ...ids.flatMap(id => [`  Recuerdo ${visible(id, true).shown}:`,
          quoted(visible(union.texts.get(id) ?? '(su texto no está en esta base o no se muestra)').shown)]), ''];
        out.push(...list('Forma parte de una unión. Se borraría:', union.undone),
          ...list('Volverían a estar vigentes:', union.returns.filter(id => !union.set_aside.includes(id))),
          ...list('Volverían apartados:', union.set_aside),
          ...list('También se borraría, porque repite un texto retirado:', union.also_withdrawn));
      }
      out.push('Motivo que da quien lo propone:', quoted(shown.reason!.shown), ...left);
    }
    const client = shown.client_name === null ? '  No dice cómo se llama.' :
      quoted(`Dice llamarse «${shown.client_name}${shown.client_version === null ? '' : ' ' + shown.client_version}» (no se puede comprobar).`);
    out.push('',
      `Quién lo propone: un asistente conectado con el permiso «${shown.principal}», en el espacio «${shown.namespace}».`,
      client, '',
      'De dónde dice que sale (no está comprobado):', quoted(`${shown.source_ref}, visto el ${when(shown.observed_at!)}`));
    if (shown.record_source_ref !== null) {
      out.push(`  El recuerdo que se ${correct ? 'corregiría' : review ? 'repasa' : 'retiraría'} venía de:`, quoted(shown.record_source_ref));
    }
    if (pending && held !== undefined) {
      out.push('', `Atención: ese texto ya está guardado, en el recuerdo ${held}. Si dices que sí, no se crea otro.`);
    } else if (pending && same.similar.length > 0) {
      const exact = (note: Same['similar'][number]) => note.text.normalize('NFC') === payload.text?.normalize('NFC');
      out.push('', same.similar.every(exact) ? 'Atención: ya hay un recuerdo con este mismo texto con otro tipo o proyecto:' :
        'Atención: ya hay un recuerdo casi igual (solo cambian espacios, mayúsculas o acentos' +
          (same.similar.some(exact) ? ', o el tipo o proyecto):' : '):'));
      for (const note of same.similar.slice(0, 3)) {
        out.push(`  Recuerdo ${visible(note.record_id, true).shown}:`, quoted(visible(note.text).shown),
          ...label('Tipo', visibleLabel(note.kind)?.shown, undefined, false), ...label('Proyecto', visibleLabel(note.project)?.shown, undefined, false));
      }
      out.push('  Tú decides: con un sí quedan los dos (la línea lo indica con --keep-both); con un no, solo el que ya está.');
    }
    if (pending && aside) {
      out.push('', 'Atención: este recuerdo está apartado: se guarda pero no se usa. «cortex recover» lo devuelve.');
    }
    if (escaped > 0) {
      out.push('', `Atención: hay ${escaped} carácter(es) invisibles o que cambian el orden de lectura.`,
        '  Se muestran escritos como \\u{…}. Si no sabes por qué están, rechaza la propuesta.');
    }
    if (pending && withdrawn.length > 0) {
      out.push('', 'Atención: este mismo texto se retiró antes.');
      for (const entry of withdrawn) {
        out.push(`  El recuerdo ${visible(entry.record_id, true).shown} se retiró` +
          (entry.withdrawn_at === null ? ' (no consta cuándo).' : ` el ${when(entry.withdrawn_at)}.`));
      }
      if (correct) out.push('  Puede ser el texto entero o una parte de él.');
      out.push('  Si dices que sí, volverá a aparecer al buscar. La línea para decir que sí lo indica con --despite-withdrawal.');
    }
    if (pending && checkProblem !== undefined) {
      out.push('', 'No se ha podido comprobar si este texto se retiró antes (falta la clave de retiradas o no sirve).',
        '  Mientras siga así, decir que sí fallará sin cambiar nada.');
    }
    if (pending) {
      out.push('', `Si dices que SÍ: ${effects.if_accepted}`, `Si dices que NO: ${effects.if_rejected}`,
        `Si no haces nada: ${effects.if_nothing}`, '', 'Huella de lo que estás viendo:', `  ${view.payload_hash}`, '',
        'Para decir que sí, copia esta línea:', `  ${commands.accept}`, '', 'Para decir que no:', `  ${commands.reject}`);
    }
    return out.join('\n') + '\n';
  };
  return {data, text};
}

// SC-036: why a yes would not link, by the refusal that it would meet.
const LINK_STOPS: Record<string, string> = {INVALID_INPUT: 'el segundo ya se apoya en el primero y enlazarlos haría un círculo',
  ALREADY_REVOKED: 'uno de los dos recuerdos ya no está en uso', STALE_VERSION: 'uno de los dos recuerdos ha cambiado',
  NOT_FOUND: 'uno de los dos recuerdos ya no está', LIMIT_EXCEEDED: 'el primero ya tiene todas las condiciones que caben, y antes hay que quitarle una'};

// SC-036: what a yes would declare, between two notes shown whole.
function describeLink(view: ProposalView, target: (id: unknown) => Target | undefined, refused?: CortexError) {
  const payload = view.payload as Payload;
  const pending = view.state === 'PENDING';
  const ends = [{id: String(payload.record_id), version: payload.expected_version}, {id: String(payload.condition_id), version: payload.condition_version}]
    .map(({id, version}) => {
      const now = pending ? target(id) : undefined;
      return {id: visible(id, true).shown, version, now, changed: pending && now?.version !== version,
        text: typeof now?.text === 'string' && now.version === version ? visible(now.text) : null};
    });
  const escaped = ends.reduce((n, end) => n + (end.text?.escaped ?? 0), 0);
  const changed = ends.some(end => end.changed);
  const stops = changed ? 'uno de los dos recuerdos ha cambiado' : refused && LINK_STOPS[refused.code];
  const code: EffectCode | null = !pending ? null : !changed && refused?.code === 'ALREADY_REVOKED' ? 'target_set_aside' :
    stops ? 'nothing_changed' : 'links';
  const effects = {
    if_accepted: code === null ? '' : !stops ? EFFECT_PHRASES.links({} as Told) : `No se enlazará nada: ${stops}` +
      (refused?.code === 'LIMIT_EXCEEDED' && !changed ? '.' : ', y la propuesta se cerrará como no aplicada.'),
    if_rejected: 'No se enlaza nada.',
    if_nothing: `No se enlaza nada. La propuesta caduca el ${when(view.expires_at)}.`,
  };
  const data = {
    proposal_id: view.proposal_id, operation: view.operation, state: view.state, state_text: STATES[view.state],
    failure_code: view.failure_code, payload_hash: view.payload_hash, proposed_at: view.proposed_at, expires_at: view.expires_at,
    decided_at: view.decided_at,
    proposer: {principal: visible(view.principal, true).shown, namespace: visible(view.namespace, true).shown, client_verified: false},
    record_id: payload.record_id ?? null, expected_version: payload.expected_version ?? null,
    condition_id: payload.condition_id ?? null, condition_version: payload.condition_version ?? null,
    text: ends[0]!.text === null ? null : {shown: ends[0]!.text.shown, exact: ends[0]!.now!.text},
    condition_text: ends[1]!.text === null ? null : {shown: ends[1]!.text.shown, exact: ends[1]!.now!.text},
    dependents: null, target_changed: changed, hidden_characters: escaped, effects: pending ? effects : null,
    effect: code === null ? null : {code}, withdrawn_before: [],
  };
  const text = (commands: Commands, screen?: number) => {
    const out = [`Propuesta ${view.proposal_id}`, `Estado: ${STATES[view.state]}` + (view.failure_code ? ` (${REASONS[view.failure_code] ?? view.failure_code})` : ''),
      `Qué pide: ${KINDS.link}`];
    ['Este recuerdo:', 'Solo valdría mientras valga este otro:'].forEach((title, i) => out.push('', title,
      block(ends[i]!.text?.shown ?? '(su texto ya no está disponible o ha cambiado)', screen), `  Recuerdo ${ends[i]!.id}`));
    out.push('', `Quién lo propone: un asistente conectado con el permiso «${data.proposer.principal}», en el espacio «${data.proposer.namespace}».`);
    if (escaped > 0) out.push('', `Atención: hay ${escaped} carácter(es) invisibles o que cambian el orden de lectura.`);
    if (pending) {
      out.push('', `Si dices que SÍ: ${effects.if_accepted}`, `Si dices que NO: ${effects.if_rejected}`, `Si no haces nada: ${effects.if_nothing}`,
        '', 'Huella de lo que estás viendo:', `  ${view.payload_hash}`, '', 'Para decir que sí, copia esta línea:', `  ${commands.accept}`, '',
        'Para decir que no:', `  ${commands.reject}`);
    }
    return out.join('\n') + '\n';
  };
  return {data, text};
}

// What the yes would leave, or undefined when what is replaced differs and the proposal does not say.
function effective(before: Validity[], payload: Payload): Validity | undefined {
  try {
    return inherited(before, {...(payload.scope !== undefined && {scope: payload.scope}), ...(payload.use !== undefined && {use: payload.use})});
  } catch (error) {
    if (error instanceof CortexError) return undefined;
    throw error;
  }
}

type Listed = ProposalView & {withheld?: 'CLOCK_BEHIND_PROPOSAL'};

export function describeList(views: Listed[], command: (verb: 'show' | 'reject', id: string) => string,
  screen?: number): string {
  if (views.length === 0) return 'No hay propuestas pendientes.\n';
  return views.map(view => {
    if (view.withheld) {
      return [
        `${view.proposal_id}: ${SHORT_KINDS[view.operation]}, ` + STATES[view.state],
        block('Texto retenido: el reloj de este ordenador va por detrás de la fecha de la propuesta. ' +
          'Ponlo en hora para verla.', screen),
        `  Para rechazarla: ${command('reject', view.proposal_id)}`,
      ].join('\n');
    }
    const payload = view.payload as Payload | null;
    const count = payload?.replaces?.length;
    const asks = count === undefined ? SHORT_KINDS[view.operation] : `sustituir ${count} recuerdos por uno`;
    const content = payload === null ? '(texto ya borrado)' : visible(view.operation === 'review' ? reviewed(payload) :
      payload.text ?? payload.reason ?? payload.name ?? (view.operation === 'link' ?
        `${payload.record_id} solo mientras valga ${payload.condition_id}` : ''), true).shown;
    const start = [...content];
    return [
      `${view.proposal_id}: ${asks}, ` +
        `${STATES[view.state]}` + (view.state === 'PENDING' ? `, caduca el ${when(view.expires_at)}` : ''),
      block(`${view.operation === 'revoke' && payload ? 'Motivo: ' : view.operation === 'correct' && payload ? 'Texto nuevo: ' : ''}${start.slice(0, 80).join('')}${start.length > 80 ? '…' : ''}`, screen),
      `  Para verla entera: ${command('show', view.proposal_id)}`,
    ].join('\n');
  }).join('\n\n') + '\n';
}

export type Replaced = {old_id: string; new_id: string; reason: string | null; reason_code: ReasonCode | null; recorded_at: string;
  text: string | null};

export function describeHistory(rows_: Replaced[], screen?: number): string {
  if (rows_.length === 0) return 'No hay correcciones registradas.\n';
  return rows_.map(row => [
    `${visible(row.old_id, true).shown} se sustituyó por ${visible(row.new_id, true).shown} el ${when(row.recorded_at)}.`,
    // A correction made before the closed list may still have what was written then.
    ...(row.reason === null ? [`  Motivo: ${why(row.reason_code)} (no se guarda el motivo que se escribió).`] :
      ['  Motivo:', block(visible(row.reason).shown, screen)]),
    ...(row.text === null ? ['  El que lo sustituyó tampoco está ya vigente.'] : ['  Ahora pone:', block(visible(row.text).shown, screen)]),
  ].join('\n')).join('\n\n') + '\n';
}

// The texts of one note through its corrections, as the person asked for them. Everything is data: `shown` is safe
// to put on a screen and `exact` is what is kept.
export function describeVersions(versions: Version[]) {
  const data = versions.map(version => ({...version, source_ref: visible(version.source_ref, true).shown,
    kind: version.kind === null ? null : visible(version.kind, true).shown,
    project: version.project === null ? null : visible(version.project, true).shown,
    text: version.text === null ? null : {shown: visible(version.text).shown, exact: version.text}}));
  const text = (screen?: number) => versions.length === 0 ? 'No hay ningún recuerdo con ese número.\n' : data.map((version, i) => [
    `${i + 1}. Recuerdo ${visible(version.record_id, true).shown}: ` +
      {replaced: 'versión anterior', current: 'es el vigente', withdrawn: 'retirado', set_aside: 'apartado',
        condition_not_met: 'guardado, pero su condición no se cumple'}[version.state],
    version.text !== null ? block(version.text.shown, screen) : version.state === 'set_aside' ?
      '  (está apartado: se ve con «cortex set-aside» y --list)' : version.state === 'replaced' ?
      '  (su texto no está en esta base o no se muestra)' : '  (su texto se borró o no se muestra porque se retiró)',
    ...(['current', 'set_aside', 'condition_not_met'].includes(version.state) ? [] : [`  Motivo: ${why(version.reason_code)}.`]),
    `  Visto el ${when(version.observed_at)} y guardado el ${when(version.recorded_at)}. Venía de:`, block(version.source_ref, screen),
    ...(version.kind === null ? [] : [block(`Tipo: ${version.kind}`, screen)]),
    ...(version.project === null ? [] : [block(`Proyecto: ${version.project}`, screen)]),
    ...(version.replaced_by === null ? [] :
      [`  Se sustituyó el ${when(version.replaced_at!)} por ${visible(version.replaced_by, true).shown}.`]),
  ].join('\n')).join('\n\n') + '\n';
  return {data, text};
}

// What a no did. `hidden` are the notes this database still holds although the ledger names them, and `versions` the
// replaced texts it holds although they were withdrawn: a withdrawal cut before it finished, or an older copy of the
// database.
export function describeRejection(hidden: string[], versions: string[]): string {
  if (hidden.length + versions.length === 0) {
    return 'Rechazada. No se ha cambiado ningún recuerdo y el texto propuesto se ha borrado de la cola.\n';
  }
  const listed = (ids: string[]) => [...ids.slice(0, 10).map(id => `  ${visible(id, true).shown}`),
    ...(ids.length > 10 ? [`  … y ${ids.length - 10} más`] : [])];
  return ['Rechazada. El texto propuesto se ha borrado de la cola.',
    ...(hidden.length === 0 ? [] : [`Atención: ${hidden.length === 1 ? 'hay 1 recuerdo que consta como retirado o sustituido y no se muestra' :
      `hay ${hidden.length} recuerdos que constan como retirados o sustituidos y no se muestran`}, aunque su texto sigue en la base:`,
    ...listed(hidden)]),
    ...(versions.length === 0 ? [] : [`Atención: ${versions.length === 1 ? 'hay 1 versión anterior que consta como retirada y no se muestra' :
      `hay ${versions.length} versiones anteriores que constan como retiradas y no se muestran`}, aunque su texto sigue en la base:`,
    ...listed(versions)]),
    '  Pasa cuando una retirada se cortó a mitad, también si era la de esta propuesta, o cuando la base es una copia antigua.',
    '  Este no no los recupera. Para borrarlos del todo, retíralos otra vez' + (versions.length === 0 ? '.' :
      '; las versiones anteriores, con expected_version 2.\n  Al retirar uno se borran también las versiones anteriores a él.'),
  ].join('\n') + '\n';
}

// The end of «La unión se ha deshecho»: how many came back in use and how many set aside.
function cameBack(used: number, aside: number): string {
  const parts = [...(used === 0 ? [] : [used === 1 ? '1 recuerdo vuelve a estar vigente' : `${used} recuerdos vuelven a estar vigentes`]),
    ...(aside === 0 ? [] : [aside === 1 ? '1 recuerdo vuelve apartado' : `${aside} recuerdos vuelven apartados`])];
  return parts.length === 0 ? '.' : ` y ${parts.join(' y ')}.`;
}

// SC-007 annex A7: what is no longer current for a yes to a withdrawal or a correction. It says what happened and offers
// nothing to do about those notes. Undefined for a yes given before this was kept.
export function describeRested(rested: Rested | undefined, operation: string): string {
  if (rested === undefined) return '';
  const count = (n: number, one: string, many: string) => n === 1 ? `1 ${one}` : `${n} ${many}`;
  const {record_ids, claim_ids, declared} = rested;
  if (declared + record_ids.length + claim_ids.length === 0) {
    return operation === 'revoke' ? 'Nadie declaró que otro recuerdo dependiera de este. Eso no dice que ninguno dependa.\n' : '';
  }
  const listed = (ids: string[]) => ids.map(id => `  ${visible(id, true).shown}`);
  return [
    record_ids.length === 0 ? 'Ningún recuerdo deja por ello de presentarse como vigente.' :
      `${count(record_ids.length, 'recuerdo deja', 'recuerdos dejan')} de presentarse como vigente${record_ids.length === 1 ? '' : 's'}, y su texto sigue guardado:`,
    ...listed(record_ids),
    ...(claim_ids.length === 0 ? [] : [`${count(claim_ids.length, 'afirmación deja', 'afirmaciones dejan')} de darse por concluida${claim_ids.length === 1 ? '' : 's'}:`,
      ...listed(claim_ids)]),
  ].join('\n') + '\n';
}

// `kept`: how many of the texts a correction replaced are still there as history; undefined when it is not known.
export function describeOutcome(outcome: AcceptOutcome, watermark?: string, watermarkProblem?: string, kept?: number,
  returned?: number, returnedAside = 0): string {
  if (outcome.state !== 'ACCEPTED') {
    const why = outcome.failure_code ? `: ${REASONS[outcome.failure_code] ?? outcome.failure_code}` : '';
    return `No se ha aceptado: la propuesta ${OUTCOMES[outcome.state]}${why}. No se ha cambiado ningún recuerdo por esta orden.\n`;
  }
  const operation = outcome.proposal.operation;
  // SC-032
  if (operation === 'entity') {
    return `${outcome.repeated ? 'Esta propuesta ya estaba aceptada; no se ha vuelto a aplicar.' : 'Aceptada.'}\nCosa: ${outcome.applied!.record_id}\n`;
  }
  const count = (outcome.proposal.payload as Payload | null)?.replaces?.length ?? 1;
  const previous = kept === undefined ? '' : count > 1 ? (kept === count ? ` Los ${count} textos anteriores se conservan como historia.` :
    ` De los ${count} textos anteriores se conservan ${kept} como historia.`) : kept ? ' El texto anterior se conserva como historia.' : ' El texto anterior no se conserva.';
  // `returned`: how many notes came back from the unions it undid; undefined when it undid none.
  const done = operation === 'link' ? 'El primer recuerdo queda enlazado: solo vale mientras valga el segundo.' :
    operation === 'revoke' ? 'El recuerdo queda retirado.' + (returned === undefined ? '' : ' La unión se ha deshecho' +
    cameBack(returned - returnedAside, returnedAside)) :
    outcome.alreadySaved ? 'Ese texto ya estaba guardado: no se ha creado otro recuerdo.' +
      (operation !== 'correct' ? '' : (count > 1 ? ` Los ${count} recuerdos sustituidos dejan` : ' El corregido deja') + ' de estar vigente' +
        (count > 1 ? 's.' : '.') + previous) :
    count > 1 ? `Los ${count} recuerdos quedan sustituidos por uno.` + previous :
    operation === 'correct' ? 'El recuerdo queda corregido.' + previous : 'El recuerdo queda guardado.';
  const out = [
    (outcome.repeated ? 'Esta propuesta ya estaba aceptada; no se ha vuelto a aplicar. ' : 'Aceptada. ') + done,
    `Recuerdo: ${outcome.applied!.record_id} (versión ${outcome.applied!.version})`,
  ];
  if (watermark !== undefined) out.push('Guarda este código: lo necesitarás para restaurar una copia.', `  ${watermark}`);
  if (watermarkProblem !== undefined) {
    out.push('No se ha podido calcular el código para restaurar copias:', `  ${visible(watermarkProblem, true).shown}`);
  }
  return out.join('\n') + '\n';
}
