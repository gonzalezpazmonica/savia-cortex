// The yes given in the conversation (docs/specs/SC-008-A2-form-approval.md): after a proposal is stored,
// the person is asked through an MCP elicitation form, and their answer is applied by the same
// `cortex proposals` commands they would type, run as a child process. This process never opens the main
// database for writing. Off unless the launch says --form.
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
const MAX_ROWS = 4;
const ROW = 72;
const DEFAULT_TIMEOUT_MS = 300_000;
const COMMAND_TIMEOUT_MS = 30_000;
const CLI = fileURLToPath(new URL('./cli.ts', import.meta.url));
const FLAGS = ['--disable-warning=ExperimentalWarning', '--experimental-strip-types'];

function timeoutFromEnv(raw = process.env.CORTEX_FORM_TIMEOUT_MS): number {
  return raw && /^[1-9]\d{2,6}$/.test(raw) ? Number(raw) : DEFAULT_TIMEOUT_MS;
}

// Screen rows the text takes, wrapping by words; a character from U+0300 on counts double, as in proposals show.
function rowsOf(text: string): number {
  const width = (part: string) => [...part].reduce((n, c) => n + (c.codePointAt(0)! < 0x300 ? 1 : 2), 0);
  return text.split('\n').reduce((total, line) => {
    let rows = 1, used = 0;
    for (const word of line.match(/[^ ]+ ?| /g) ?? []) {
      let size = width(word);
      if (used > 0 && used + size > ROW) { rows++; used = 0; }
      for (; size > ROW; size -= ROW) rows++;
      used += size;
    }
    return total + rows;
  }, 0);
}

type Shown = {
  operation: 'observe' | 'revoke'; state: ProposalState; payload_hash: string;
  text: {shown: string} | null; target_changed: boolean; dependents: number | null; hidden_characters: number;
  effects: {if_accepted: string} | null; withdrawn_before: unknown[]; withdrawn_check_problem?: string;
};

// Why this proposal is not put in a form, in words for the person; undefined if it can be.
function unfit(shown: Shown): string | undefined {
  if (shown.operation === 'revoke' && (shown.target_changed || !shown.effects?.if_accepted.startsWith('Se borra'))) {
    return 'El recuerdo cambió o ya estaba retirado.';
  }
  if (!shown.text || !shown.effects) return 'No se puede enseñar el texto.';
  if (rowsOf(shown.text.shown.replaceAll('\t', '    ')) > MAX_ROWS) {
    return 'El texto no cabe entero en el formulario, que solo enseña cuatro líneas.';
  }
  // The assistant reads this: SC-014 rule 5 forbids telling it that a text was withdrawn, or that it could not
  // be checked. `proposals show` tells the person. Last, so that any other reason answers as for a new text.
  if (shown.withdrawn_before.length > 0 || shown.withdrawn_check_problem !== undefined) {
    return 'Esta propuesta se decide en la terminal, no en un formulario.';
  }
  return undefined;
}

// The message is the stored text and nothing else, so that all four rows are its own. The question and what
// an answer does go in the one field, whose title and description Claude Code cuts past one row.
function form(shown: Shown): {params: ElicitRequestFormParams; yes: string; no: string} {
  const revoke = shown.operation === 'revoke';
  const [yes, no] = revoke ? ['retirar', 'conservar'] : ['guardar', 'descartar'];
  const description = shown.hidden_characters > 0 ? 'Ojo: hay caracteres ocultos (\\u{…}). Esc: pendiente.' :
    !revoke ? 'Esc: queda pendiente.' :
    shown.dependents === 0 ? 'No se puede deshacer. Esc: pendiente.' :
    `No se puede deshacer. Arrastra ${shown.dependents ?? 'muchos'} derivados.`;
  return {yes: yes!, no: no!, params: {mode: 'form', message: shown.text!.shown.replaceAll('\t', '    '), requestedSchema: {
    type: 'object',
    properties: {decision: {type: 'string', title: revoke ? '¿Retirar este recuerdo?' : '¿Guardar esta nota?',
      description, enum: [yes!, no!]}},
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
    new Promise<Record<string, any>>(done => {
      execFile(process.execPath, [...FLAGS, CLI, 'proposals', verb, ...files, id, ...extra, '--json'],
        {timeout: COMMAND_TIMEOUT_MS, maxBuffer: 4 * 1024 * 1024, encoding: 'utf8'}, (_error, stdout, stderr) => {
          // Codes and warnings of the command (no payload text) go on to this server's log.
          for (const line of stderr.split('\n')) {
            if (line.startsWith('{')) process.stderr.write(line + '\n');
          }
          try { done(JSON.parse(stdout) as Record<string, any>); } catch { done({}); }
        });
    });

  // The command the person can copy. `show` ends with the lines that say yes or no.
  const terminal = (id: string) => 'Para decidirlo, ejecuta esto en tu terminal; al final salen las líneas para decir ' +
    `que sí o que no:\n  ${commandLine([process.execPath, ...FLAGS, CLI, 'proposals', 'show', ...files, id])}`;

  const waiting = (id: string, why: string): Approval =>
    ({state: 'PENDING', message: `Pendiente: no se ha cambiado ningún recuerdo. ${why}\n${terminal(id)}`});

  // Decided while the form was open, and not as the form says: the decision is not the form answer's.
  const elsewhere = (status: ProposalStatus): Approval => ({
    state: status.state, ...(status.record_id ? {record_id: status.record_id} : {}),
    message: `Se decidió fuera del formulario mientras estaba abierto (${status.state}); el formulario no ha cambiado nada.`,
  });

  // `yes` is what the form answered; `done` is what the command said.
  const ended = (status: ProposalStatus, revoke: boolean, yes: boolean, done: Record<string, any>): Approval => {
    if (status.state === (yes ? 'REJECTED' : 'ACCEPTED')) return elsewhere(status);
    if (status.state === 'ACCEPTED') {
      const code = typeof done.watermark === 'string' ?
        ` Guarda este código, hace falta para restaurar una copia: ${done.watermark}` :
        typeof done.watermark_problem === 'string' ?
          ` No se ha podido calcular el código para restaurar copias: ${done.watermark_problem}.` : '';
      return {state: 'ACCEPTED', record_id: status.record_id!, message: revoke ?
        `La persona ha dicho que sí en el formulario: el recuerdo queda retirado.${code}` :
        'La persona ha dicho que sí en el formulario: la nota queda guardada.'};
    }
    const messages = {
      REJECTED: revoke ? 'La persona ha decidido conservarlo: no se ha retirado nada.' :
        'La persona ha descartado la nota: no se ha guardado nada.',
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
      const why = unfit(shown);
      if (why) return waiting(id, why);
      const {params, yes, no} = form(shown);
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
        return now.state === 'PENDING' ? waiting(id, 'El formulario se cerró sin elegir.') : elsewhere(now);
      }
      // The hash is the one of what was shown: `accept` refuses any other content.
      const done = decision === yes ? await cli('accept', id, ['--hash', shown.payload_hash]) : await cli('reject', id);
      const after = options.status(id);
      if (after.state === 'PENDING') return waiting(id, 'La respuesta no se ha podido aplicar.');
      return ended(after, shown.operation === 'revoke', decision === yes, done);
    } finally {
      open.delete(id);
    }
  };
}
