// What a person reads before deciding (SC-008; A1, G12): what will be remembered, who proposes it, where
// it comes from and what each answer does. Everything a client wrote is data: hidden characters are
// escaped and said so, and every line of it is marked so it cannot pass for a line of this program.
import type { AcceptOutcome, ProposalView } from './proposal_store.ts';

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

// The same states after «la propuesta …».
const OUTCOMES = {
  PENDING: 'sigue pendiente', ACCEPTED: 'está aceptada', REJECTED: 'está rechazada',
  EXPIRED: 'está caducada', FAILED: 'no se pudo aplicar',
} as const;

const REASONS: Record<string, string> = {
  STALE_VERSION: 'el recuerdo cambió después de que se propusiera',
  ALREADY_REVOKED: 'ese recuerdo ya estaba retirado',
  NOT_FOUND: 'ese recuerdo ya no existe',
  IDENTITY_EXPIRED: 'el permiso de quien lo propuso ha caducado',
  NAMESPACE_RESTORED: 'los recuerdos se restauraron desde una copia después de proponerlo',
};

const EXPLANATIONS: Record<string, string> = {
  NOT_FOUND: 'No hay ninguna propuesta con ese número para este permiso.',
  NOT_PENDING: 'Esa propuesta ya está decidida y no se puede rechazar. Si se aceptó, para quitar la nota hay que retirarla.',
  HASH_MISMATCH: 'La huella no coincide con la de la propuesta. No se ha hecho nada. Vuelve a mirarla con «proposals show».',
  IDENTITY_EXPIRED: 'El permiso del fichero que has indicado ha caducado.',
  RESTORE_IN_PROGRESS: 'Hay una restauración en marcha. Inténtalo dentro de un momento.',
  INVALID_INPUT: 'Algún dato o fichero de la orden no es válido.',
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

type Target = {version: number; text: string | null; source_ref: string; dependents: number | undefined};
type Payload = {
  text?: string; record_id?: string; reason?: string; expected_version?: number;
  provenance?: {source_ref: string; observed_at: string};
};
export type Commands = {accept: string; reject: string};

export function describe(view: ProposalView, target: (id: unknown) => Target | undefined,
                         withdrawn: Array<{record_id: string; withdrawn_at: string | null}> = [], checkProblem?: string) {
  const payload = (view.payload ?? {}) as Payload;
  const pending = view.state === 'PENDING';
  const revoke = view.operation === 'revoke';
  const record = revoke && pending ? target(payload.record_id) : undefined;
  const changed = revoke && pending && record?.version !== payload.expected_version;
  // A record at another version than the first is already withdrawn, and acceptance will refuse it.
  const gone = revoke && pending && !changed && record?.version !== 1;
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

  const shown = {
    principal: safe(view.principal, true), namespace: safe(view.namespace, true),
    client_name: optional(view.client?.name, true), client_version: optional(view.client?.version, true),
    source_ref: optional(payload.provenance?.source_ref, true), observed_at: payload.provenance?.observed_at ?? null,
    text: field(revoke ? record?.text : payload.text), reason: field(payload.reason),
    record_source_ref: optional(record?.source_ref, true),
  };
  const dependents = revoke && pending && !changed && !gone ? record?.dependents ?? null : null;
  const effects = {
    if_accepted: !revoke ? 'Se guarda este texto como un recuerdo nuevo, que aparecerá al buscar en este espacio.' :
      changed ? 'No se retirará nada: el recuerdo cambió después de proponerlo y la propuesta se cerrará como no aplicada.' :
      gone ? 'No se retirará nada: ese recuerdo ya estaba retirado y la propuesta se cerrará como no aplicada.' :
      'Se borra el texto de ese recuerdo y deja de aparecer al buscar. No se puede deshacer.' +
        (record?.dependents === undefined ? ' También se retiran los recuerdos derivados de él; son demasiados para contarlos aquí.' :
          record.dependents === 1 ? ' También se retira 1 recuerdo derivado de él.' :
          record.dependents > 0 ? ` También se retiran ${record.dependents} recuerdos derivados de él.` : ''),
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
    text: shown.text, reason: shown.reason, record_source_ref: shown.record_source_ref,
    target_changed: changed, dependents, hidden_characters: escaped,
    effects: pending ? effects : null,
    withdrawn_before: withdrawn,
    ...(checkProblem === undefined ? {} : {withdrawn_check_problem: checkProblem}),
  };

  const text = (commands: Commands, screen?: number) => {
    const quoted = (value: string) => block(value, screen);
    const out = [
      `Propuesta ${view.proposal_id}`,
      `Estado: ${STATES[view.state]}` + (view.failure_code ? ` (${REASONS[view.failure_code] ?? view.failure_code})` : ''),
      `Qué pide: ${revoke ? 'retirar un recuerdo' : 'guardar un recuerdo nuevo'}`, '',
    ];
    if (view.payload === null) {
      out.push('El texto propuesto ya se borró de la cola. Solo queda su huella:', `  ${view.payload_hash}`);
      return out.join('\n') + '\n';
    }
    if (!revoke) out.push('Lo que se va a recordar:', quoted(shown.text!.shown));
    else {
      out.push('El recuerdo que se va a olvidar:',
        shown.text === null ? '  (su texto ya no está disponible)' : quoted(shown.text.shown), '',
        'Motivo que da quien lo propone:', quoted(shown.reason!.shown));
    }
    const client = shown.client_name === null ? '  No dice cómo se llama.' :
      quoted(`Dice llamarse «${shown.client_name}${shown.client_version === null ? '' : ' ' + shown.client_version}» (no se puede comprobar).`);
    out.push('',
      `Quién lo propone: un asistente conectado con el permiso «${shown.principal}», en el espacio «${shown.namespace}».`,
      client, '',
      'De dónde dice que sale (no está comprobado):', quoted(`${shown.source_ref}, visto el ${when(shown.observed_at!)}`));
    if (shown.record_source_ref !== null) {
      out.push('  El recuerdo que se retiraría venía de:', quoted(shown.record_source_ref));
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

type Listed = ProposalView & {withheld?: 'CLOCK_BEHIND_PROPOSAL'};

export function describeList(views: Listed[], command: (verb: 'show' | 'reject', id: string) => string,
  screen?: number): string {
  if (views.length === 0) return 'No hay propuestas pendientes.\n';
  return views.map(view => {
    if (view.withheld) {
      return [
        `${view.proposal_id}: ${view.operation === 'revoke' ? 'retirar un recuerdo' : 'guardar un recuerdo'}, ` +
          STATES[view.state],
        block('Texto retenido: el reloj de este ordenador va por detrás de la fecha de la propuesta. ' +
          'Ponlo en hora para verla.', screen),
        `  Para rechazarla: ${command('reject', view.proposal_id)}`,
      ].join('\n');
    }
    const payload = view.payload as Payload | null;
    const content = payload === null ? '(texto ya borrado)' : visible(payload.text ?? payload.reason ?? '', true).shown;
    const start = [...content];
    return [
      `${view.proposal_id}: ${view.operation === 'revoke' ? 'retirar un recuerdo' : 'guardar un recuerdo'}, ` +
        `${STATES[view.state]}` + (view.state === 'PENDING' ? `, caduca el ${when(view.expires_at)}` : ''),
      block(`${view.operation === 'revoke' && payload ? 'Motivo: ' : ''}${start.slice(0, 80).join('')}${start.length > 80 ? '…' : ''}`, screen),
      `  Para verla entera: ${command('show', view.proposal_id)}`,
    ].join('\n');
  }).join('\n\n') + '\n';
}

export function describeOutcome(outcome: AcceptOutcome, watermark?: string, watermarkProblem?: string): string {
  if (outcome.state !== 'ACCEPTED') {
    const why = outcome.failure_code ? `: ${REASONS[outcome.failure_code] ?? outcome.failure_code}` : '';
    return `No se ha aceptado: la propuesta ${OUTCOMES[outcome.state]}${why}. No se ha cambiado ningún recuerdo por esta orden.\n`;
  }
  const out = [
    (outcome.repeated ? 'Esta propuesta ya estaba aceptada; no se ha vuelto a aplicar. ' : 'Aceptada. ') +
      (outcome.proposal.operation === 'revoke' ? 'El recuerdo queda retirado.' : 'El recuerdo queda guardado.'),
    `Recuerdo: ${outcome.applied!.record_id} (versión ${outcome.applied!.version})`,
  ];
  if (watermark !== undefined) out.push('Guarda este código: lo necesitarás para restaurar una copia.', `  ${watermark}`);
  if (watermarkProblem !== undefined) {
    out.push('No se ha podido calcular el código para restaurar copias:', `  ${visible(watermarkProblem, true).shown}`);
  }
  return out.join('\n') + '\n';
}
