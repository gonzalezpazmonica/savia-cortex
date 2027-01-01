// The yes given in the conversation (docs/specs/SC-008-A2-form-approval.md): after a proposal is stored,
// the person is asked through an MCP elicitation form, and their answer is applied by the same
// `cortex proposals` commands they would type, run as a child process (a yes, by src/mcp_accept.ts, which only adds that
// it was given in the form). This process never opens the main
// database for writing. Off unless the launch says --form.
import { scopeSaid } from './proposal_view.ts';
import { execFile } from 'node:child_process';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ElicitRequestFormParams, ElicitResult } from '@modelcontextprotocol/sdk/types.js';
import { commandLine } from './proposal_view.ts';
import type { ProposalState, ProposalStatus } from './proposal_store.ts';

/** What the server knows of its client: whether it can show a form, and how to ask it to. */
export type FormClient = {
  supported: () => boolean;
  ask: (params: ElicitRequestFormParams, options: {signal?: AbortSignal; timeout: number}) => Promise<ElicitResult>;
};
export type Approval = {state: ProposalState; message: string; record_id?: string};
export const APPROVAL_SCHEMA = {
  type: 'object',
  description: 'What became of the proposal after asking the person, with the text to tell them.',
  properties: {
    state: {enum: ['PENDING', 'ACCEPTED', 'REJECTED', 'EXPIRED', 'FAILED']},
    message: {type: 'string'},
    record_id: {type: 'string'},
  },
  required: ['state', 'message'],
  additionalProperties: false,
};

// Claude Code 2.1.354 shows a form message whole only up to 4 screen rows; from the fifth on it keeps three
// and folds the rest, with no key to unfold it (measured, SC-008 A2). A yes is only worth something over text
// the person saw: what does not fit is decided in the terminal. Counted for a terminal of 80 columns.
export const MAX_ROWS = 4;
export const ROW = 72;
const DEFAULT_TIMEOUT_MS = 300_000;
const COMMAND_TIMEOUT_MS = 30_000;
export const CLI = fileURLToPath(new URL('./cli.ts', import.meta.url));
const ACCEPT = fileURLToPath(new URL('./mcp_accept.ts', import.meta.url));
export const FLAGS = ['--disable-warning=ExperimentalWarning', '--experimental-strip-types'];

export function timeoutFromEnv(raw = process.env.CORTEX_FORM_TIMEOUT_MS): number {
  return raw && /^[1-9]\d{2,6}$/.test(raw) ? Number(raw) : DEFAULT_TIMEOUT_MS;
}

// Columns of the screen; a character from U+0300 on counts double, as in proposals show.
export const width = (part: string) => [...part].reduce((n, c) => n + (c.codePointAt(0)! < 0x300 ? 1 : 2), 0);

/** The screen rows of one line, wrapping by words. Together they are the line. */
export function wrap(line: string): string[] {
  const rows = [''];
  let used = 0;
  for (const word of line.match(/[^ ]+ ?| /g) ?? []) {
    if (used > 0 && used + width(word) > ROW) { rows.push(''); used = 0; }
    for (const c of word) {
      if (used + width(c) > ROW) { rows.push(''); used = 0; }
      rows[rows.length - 1] += c;
      used += width(c);
    }
  }
  return rows;
}

export const rowsOf = (text: string): number => text.split('\n').reduce((total, line) => total + wrap(line).length, 0);

/**
 * A message as it is sent. Claude Code 2.1.358 wraps one that has a single line, but of one with several it cuts each line
 * to its row (measured, SC-021): those come already in rows.
 */
export const onScreen = (message: string): string => message.includes('\n') ? message.split('\n').flatMap(wrap).join('\n') : message;

// The title and the description of the field get one row each, marker included.
const FIELD_ROW = 68;

/**
 * Runs a local command in a process of its own and gives the object it prints; an empty one if it prints none. If the call is
 * cancelled the command is told to stop, and what it says before it ends is still read.
 */
export function runCommand(args: string[], input?: string, {timeout = COMMAND_TIMEOUT_MS, signal}: {timeout?: number; signal?: AbortSignal} = {}): Promise<Record<string, any>> {
  return new Promise(done => {
    const stop = () => { child.kill('SIGTERM'); };
    const child = execFile(process.execPath, [...FLAGS, ...args], {timeout, maxBuffer: 4 * 1024 * 1024, encoding: 'utf8'},
      (_error, stdout, stderr) => {
        signal?.removeEventListener('abort', stop);
        // Codes and warnings of the command (no payload text) go on to this server's log.
        for (const line of stderr.split('\n')) {
          // Why a yes over a withdrawn text is refused is for the person's terminal, not for this log.
          if (line.startsWith('{') && !/"WITHDRAW(N_BEFORE|AL_KEY)/.test(line)) process.stderr.write(line + '\n');
        }
        try { done(JSON.parse(stdout) as Record<string, any>); } catch { done({}); }
      });
    if (signal?.aborted) stop(); else signal?.addEventListener('abort', stop, {once: true});
    if (input === undefined) return;
    // A command that ends before reading it all says so by its answer.
    child.stdin!.on('error', () => {});
    child.stdin!.end(input);
  });
}

type Operation = 'observe' | 'revoke' | 'correct' | 'link' | 'review';
type Label = {shown: string} | null | undefined;
type Labelled = {kind?: Label; project?: Label};
// What this server reads of `cortex proposals show --json`.
type Shown = Labelled & {
  operation: Operation; state: ProposalState; payload_hash: string; effect: {code?: unknown} | null;
  text: {shown: string} | null; previous_text?: {shown: string} | null;
  previous_kind?: Label; previous_project?: Label;
  date?: string;
  already_saved?: {identical: string[]; similar: Array<Labelled & {record_id: string; text: string}>};
  dependents: number | null; previous_versions?: number; hidden_characters: number;
  scope?: Record<string, string>; use?: string;
};

// What a yes would do, by its code (EffectCode in proposal_view.ts), decides whether to ask; its sentence is for
// people. A code that is not here is not asked about. `withdrawn_before` is, like any other text (SC-014 rule 5):
// a missing form would give it away, `accept` refuses that yes, and `proposals show` tells the person why.
// `unknown` too: it is the same check when it cannot be made, and it ends the same way.
const NEW_TEXT = ['similar_exists', 'withdrawn_before', 'unknown'];
// A link between two notes shows both whole (SC-036), which no form holds, and the answer to a review (SC-034) is decided
// in the terminal.
const ASKED: Record<Exclude<Operation, 'link' | 'review'>, string[]> = {
  observe: ['saves', ...NEW_TEXT], correct: ['replaces', ...NEW_TEXT], revoke: ['erases'],
};
const NOT_ASKED: Record<string, string> = {
  nothing_changed: 'El recuerdo cambió o ya estaba retirado.', nothing_gone: 'El recuerdo cambió o ya estaba retirado.',
  nothing_same: 'El texto nuevo es el que ya tiene el recuerdo.', already_saved: 'Ese texto ya está guardado en otro recuerdo.',
};

type Form = {params: ElicitRequestFormParams; yes: string; no: string; accept: string[]};

const NAMES = [['kind', 'tipo'], ['project', 'proyecto']] as const;

// The form of a proposal, or why there is none, in words for the person. The message is made of stored texts, so that
// the four rows are theirs; what an answer does goes in the one field. The kind and project of the only text go there
// too, where no line of the text can pass for them; of several, before each one.
function form(shown: Shown): Form | string {
  const code = shown.effect?.code;
  if (shown.operation === 'link') return 'Un enlace entre dos recuerdos se decide en la terminal, donde se ven los dos enteros.';
  if (shown.operation === 'review') return 'La respuesta a un repaso se decide en la terminal.';
  if (typeof code !== 'string' || !ASKED[shown.operation]?.includes(code)) {
    return typeof code === 'string' && Object.hasOwn(NOT_ASKED, code) ? NOT_ASKED[code]! : 'No se sabe qué haría un sí.';
  }
  const correct = shown.operation === 'correct';
  if (!shown.text || (correct && !shown.previous_text)) return 'No se puede enseñar el texto.';
  const tabs = (text: string) => text.replaceAll('\t', '    ');
  const kept = (shown.already_saved?.identical.length ?? 0) > 0;
  // With the very text already in a note, no other one is created and there is nothing to choose.
  const near = kept ? [] : shown.already_saved?.similar ?? [];
  // Each text with its name, unless there is only one.
  const texts: Array<[string, string, Labelled]> = [
    ...(correct ? [['Ahora pone', shown.previous_text!.shown, {kind: shown.previous_kind, project: shown.previous_project}]] as
      Array<[string, string, Labelled]> : []),
    ...near.map((note): [string, string, Labelled] => ['Ya guardada', note.text, note]),
    [correct ? 'Pasará a poner' : 'Nueva, casi igual', shown.text.shown, shown],
  ];
  // Those that any of the texts has are said of every one.
  const used = shown.operation === 'revoke' ? [] : NAMES.filter(([key]) => texts.some(([, , labels]) => labels[key]));
  if (texts.some(([, , labels]) => used.some(([key]) => /[«»]/.test(labels[key]?.shown ?? '')))) {
    return 'El tipo o el proyecto lleva comillas «» y en el formulario no se distinguiría del texto.';
  }
  const named = (labels: Labelled) => used.map(([key, name]) => labels[key] ? `${name} «${labels[key].shown}»` : `sin ${name}`).join(', ');
  if (texts.length > 1 && texts.some(([, text]) => text.includes('\n'))) {
    return 'Son varios textos con saltos de línea y en el formulario no se distinguiría dónde acaba cada uno.';
  }
  const message = texts.length === 1 ? tabs(shown.text.shown) : texts.map(([name, text, labels]) =>
    `${name}${used.length > 0 ? ` (${named(labels)})` : ''}: «${tabs(text)}»`).join('\n');
  if (rowsOf(message) > MAX_ROWS) return 'El texto no cabe entero en el formulario, que solo enseña cuatro líneas.';

  const versions = shown.previous_versions ?? 0;
  // A correction keeps the versions of its own note: these are of the notes derived from it.
  if (correct && versions > 0) return 'Se borrarían además versiones de notas derivadas, y decirlo no cabe en el formulario.';
  const derived = shown.dependents === 0 || shown.operation === 'observe' ? [] :
    [`${correct ? 'Retira' : 'Arrastra'} ${shown.dependents === 1 ? '1 derivado' : `${shown.dependents ?? 'muchos'} derivados`}.`];
  const [title, yes, no, effect] = {
    observe: near.length > 0 ? ['¿Guardar también esta nota?', 'guardar las dos', 'descartar', []] :
      ['¿Guardar esta nota?', 'guardar', 'descartar', []],
    correct: ['¿Corregir este recuerdo?', 'corregir', 'dejar como está', ['El anterior se conserva como historia.',
      ...(kept ? ['El nuevo ya está guardado.'] : []), ...derived]],
    revoke: [versions === 0 ? '¿Retirar este recuerdo?' : versions === 1 ? '¿Retirar este recuerdo y su versión anterior?' :
      `¿Retirar este recuerdo y sus ${versions} versiones anteriores?`, 'retirar', 'conservar',
      ['Se borra su texto. No se puede deshacer.', ...derived]],
  }[shown.operation] as [string, string, string, string[]];
  const own = texts.length > 1 ? [] : used.map(([key, name]) => `${name[0]!.toUpperCase()}${name.slice(1)}: «${shown[key]!.shown}».`);
  // SC-036: where it would hold and what for is part of what is said yes to, and SC-034: so is the date it would get.
  const where = [...(shown.scope ? [`Ámbito: ${scopeSaid(shown.scope)}.`] : []), ...(shown.use ? [`Uso: ${shown.use}.`] : [])];
  const dated = shown.date === undefined ? [] : [`Fecha: ${shown.date}.`];
  const said = [...(shown.hidden_characters > 0 ? ['Ojo: signos ocultos \\u{…}.'] : []), ...own, ...where, ...dated, ...effect].join(' ');
  if (title.length > FIELD_ROW || width(said) > FIELD_ROW) {
    return own.length > 0 ? 'El tipo y el proyecto no caben enteros en el formulario.' : 'Lo que haría un sí no cabe entero en el formulario.';
  }
  const description = [`${said} Esc: pendiente.`, said].find(text => said !== '' && width(text) <= FIELD_ROW) ?? 'Esc: queda pendiente.';
  return {yes, no, accept: near.length > 0 ? ['--keep-both'] : [], params: {mode: 'form', message: onScreen(message), requestedSchema: {
    type: 'object',
    properties: {decision: {type: 'string', title, description, enum: [yes, no]}},
    required: ['decision'],
  }}};
}

export type FormOptions = {
  scopePath: string; databasePath: string; proposalsPath: string; client: FormClient;
  status: (id: string) => ProposalStatus;
  diagnostic: (code: string) => void;
};

/** Returns the step that follows a stored proposal: ask, apply the answer and say what happened. */
export function formApproval(options: FormOptions) {
  const files = [options.scopePath, options.databasePath, options.proposalsPath].map(path => resolve(path));
  const timeout = timeoutFromEnv();
  const open = new Set<string>();

  // One `cortex proposals` command, exactly as typed in a terminal. A nonzero exit is not read here: the
  // state of the proposal afterwards says what happened.
  const cli = (verb: 'show' | 'accept' | 'reject', id: string, extra: string[] = []) =>
    runCommand([...(verb === 'accept' ? [ACCEPT] : [CLI, 'proposals']), verb, ...files, id, ...extra, '--json']);

  // The command the person can copy. `show` ends with the lines that say yes or no.
  const terminal = (id: string) => 'Para decidirlo, ejecuta esto en tu terminal; al final salen las líneas para decir ' +
    `que sí o que no:\n  ${commandLine([process.execPath, ...FLAGS, CLI, 'proposals', 'show', ...files, id])}`;

  // Also what a yes over a withdrawn text answers, so that it cannot be told apart from no answer.
  const UNDECIDED = 'El formulario no ha aplicado ningún cambio.';
  const waiting = (id: string, why: string): Approval =>
    ({state: 'PENDING', message: `Pendiente: no se ha cambiado ningún recuerdo. ${why}\n${terminal(id)}`});

  // Decided while the form was open, and not as the form says: the decision is not the form answer's.
  const elsewhere = (status: ProposalStatus): Approval => ({
    state: status.state, ...(status.record_id ? {record_id: status.record_id} : {}),
    message: `Se decidió fuera del formulario mientras estaba abierto (${status.state}); el formulario no ha cambiado nada.`,
  });

  // `yes` is what the form answered; `done` is what the command said.
  const ended = (status: ProposalStatus, operation: Operation, yes: boolean, done: Record<string, any>): Approval => {
    if (status.state === (yes ? 'REJECTED' : 'ACCEPTED')) return elsewhere(status);
    if (status.state === 'ACCEPTED') {
      const code = typeof done.watermark === 'string' ?
        ` Guarda este código, hace falta para restaurar una copia: ${done.watermark}` :
        typeof done.watermark_problem === 'string' ?
          ` No se ha podido calcular el código para restaurar copias: ${done.watermark_problem}.` : '';
      const kept = done.already_saved === true;
      const what = {
        observe: kept ? 'ese texto ya estaba guardado y no se ha creado otra nota.' : 'la nota queda guardada.',
        correct: `el recuerdo queda corregido${kept ? ' por otro que ya tenía ese texto' : ''}; el anterior se conserva como historia.`,
        revoke: 'el recuerdo queda retirado, y su texto borrado.',
      }[operation];
      return {state: 'ACCEPTED', record_id: status.record_id!, message: `La persona ha dicho que sí en el formulario: ${what}${code}`};
    }
    const messages = {
      REJECTED: {
        observe: 'La persona ha descartado la nota: no se ha guardado nada.',
        correct: 'La persona ha decidido dejarlo como está: no se ha corregido nada.',
        revoke: 'La persona ha decidido conservarlo: no se ha retirado nada.',
      }[operation],
      EXPIRED: 'La propuesta caducó: no se ha cambiado ningún recuerdo.',
      FAILED: `No se pudo aplicar (${status.error}): no se ha cambiado ningún recuerdo.`,
    };
    return {state: status.state, message: messages[status.state as keyof typeof messages]};
  };

  return async (id: string, request: {signal?: AbortSignal}): Promise<Approval> => {
    // A replay of an earlier call may find the proposal already decided: nothing is asked again.
    const before = options.status(id);
    if (before.state !== 'PENDING') {
      return {state: before.state, message: `Esta propuesta ya estaba decidida (${before.state}); no se ha cambiado nada ahora.`};
    }
    if (!options.client.supported()) return waiting(id, 'Este programa no puede enseñar el formulario.');
    if (open.has(id)) return waiting(id, 'Ya hay un formulario abierto para esta propuesta.');
    open.add(id);
    try {
      const shown = (await cli('show', id)).proposal as Shown | undefined;
      if (!shown || shown.state !== 'PENDING') return waiting(id, 'No se ha podido leer la propuesta.');
      const made = form(shown);
      if (typeof made === 'string') return waiting(id, made);
      const {params, yes, no} = made;
      let reply: ElicitResult;
      try {
        reply = await options.client.ask(params, {signal: request.signal, timeout});
      } catch {
        options.diagnostic('FORM_NOT_ANSWERED');
        return waiting(id, 'El formulario no se ha contestado.');
      }
      // Only an explicit, submitted choice between the two words decides.
      const decision = reply.action === 'accept' ? reply.content?.decision : undefined;
      if (request.signal?.aborted || (decision !== yes && decision !== no)) {
        const now = options.status(id);
        return now.state === 'PENDING' ? waiting(id, UNDECIDED) : elsewhere(now);
      }
      // The hash is the one of what was shown: `accept` refuses any other content.
      const done = decision === yes ? await cli('accept', id, ['--hash', shown.payload_hash, ...made.accept]) : await cli('reject', id);
      const after = options.status(id);
      if (after.state === 'PENDING') return waiting(id, UNDECIDED);
      return ended(after, shown.operation, decision === yes, done);
    } finally {
      open.delete(id);
    }
  };
}
