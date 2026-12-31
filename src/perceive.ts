// SC-030: from a text of work to proposals of memory. The program cuts the file into sentences, takes out what looks like a
// password and what was withdrawn, asks the model of this person which are worth remembering and keeps only those that are in
// the file letter by letter. They wait in the proposals for a yes: nothing here writes in the memory.
import { createHash } from 'node:crypto';
import { closeSync, constants, existsSync, fstatSync, openSync, readFileSync } from 'node:fs';
import { basename, resolve } from 'node:path';
import type { FileNotice, Package } from './egress.ts';
import { loadModelConfig } from './egress_config.ts';
import { CortexError } from './errors.ts';
import { isExpired, loadIdentity } from './identity.ts';
import { fileNotice, judgeFile, standing } from './model_exam.ts';
import { rememberProposed, rememberStore } from './perceived.ts';
import { ProposalStore } from './proposal_store.ts';
import { secretIn, secretLines } from './secrets.ts';
import { loose, Store } from './store.ts';
import { split } from './tidy_union.ts';

export const MAX_FILE_BYTES = 65_536;
export const DEFAULT_MAX = 5;
export const MAX_MAX = 20;
// Of the sentences of one call, the same size as a piece of an imported note.
const PACK_BYTES = 4000;
// Sentences looked at together when something of the file is withdrawn.
const STEP = 16;

export type Where = {configPath: string | undefined; scopePath: string; database: string; proposals: string; file: string;
  project: string; max: number};

// ── Cutting ────────────────────────────────────────────────────────────────

// `text`: as the file writes it. `shown`: in one line, as it goes to the model. `lines`: the first and the last, from 0.
type Unit = {at: number; lines: [number, number]; text: string; shown: string};

const ENDED = /[.!?…:;]["'»”’)\]]*$/u;
const GOES_ON = /^\s*\p{Ll}/u;
const MARKER = /^\s*(?:[-*•–—·+]|\d{1,3}[.)]|#{1,6})\s+/u;

// The sentences of a text. A line that does not end and goes on in small letters is one with the next. Where the end of a
// sentence is doubtful the whole stretch stays together: a part of a sentence is never offered as one.
export function unitsOf(source: string): {units: Unit[]; lines: string[]} {
  const found = [...source.matchAll(/([^\r\n]*)(\r\n|\r|\n|$)/g)].filter(line => line[0] !== '');
  const lines = found.map(line => line[1]);
  const units: Unit[] = [];
  for (let first = 0; first < lines.length; first++) {
    if (lines[first].trim() === '') continue;
    let last = first;
    while (last + 1 < lines.length && !ENDED.test(lines[last].trimEnd()) && GOES_ON.test(lines[last + 1]) && !MARKER.test(lines[last + 1])) last++;
    const from = found[first].index + (MARKER.exec(lines[first])?.[0].length ?? 0);
    const block = source.slice(from, found[last].index + lines[last].length);
    const {pieces, safe} = split(block.replace(/[\r\n]/g, ' '));
    let start = 0;
    for (const piece of safe ? pieces : [block]) {
      const at = start + piece.length - piece.trimStart().length;
      const text = block.slice(at, start + piece.trimEnd().length);
      start += piece.length;
      if (text === '') continue;
      const line = (offset: number) => first + (block.slice(0, offset).match(/\r\n|\r|\n/g)?.length ?? 0);
      units.push({at: from + at, lines: [line(at), line(at + text.length)], text, shown: text.replace(/\r\n|\r|\n/g, ' ')});
    }
    first = last;
  }
  return {units, lines};
}

// Which units hold, alone or with their neighbours, a text that was withdrawn. When it is there and cannot be told where,
// all of them.
function withdrawnUnits(main: Store, namespace: string, source: string, units: Unit[]): Set<Unit> {
  const hit = (text: string) => text !== '' && main.withdrawnBefore(namespace, text, true).length > 0;
  const gone = new Set<Unit>();
  if (!hit(source)) return gone;
  const text = (list: Unit[]) => list.map(unit => unit.shown).join('\n');
  // Looking inside a long text is slow, and most of what was withdrawn is a sentence or two: those are found first with
  // short looks, a few sentences at a time, so that the long looks below are few.
  for (let at = 0; at < units.length; at += STEP) {
    // With the first of the next few, for a pair that is cut in two by them.
    const few = units.slice(at, at + STEP + 1);
    if (!hit(text(few))) continue;
    for (const unit of few) if (hit(unit.shown)) gone.add(unit);
    for (let i = 1; i < few.length; i++) {
      const pair = [few[i - 1], few[i]];
      if (!pair.some(unit => gone.has(unit)) && hit(text(pair))) for (const unit of pair) gone.add(unit);
    }
  }
  const rest = units.filter(unit => !gone.has(unit));
  const joined = (from: number, to: number) => text(rest.slice(from, to + 1));
  // By halves, so that a long file is not looked at once for each of its sentences. A longer stretch holds all that a shorter one does.
  const least = (low: number, high: number, yes: (at: number) => boolean) => {
    while (low < high) {
      const middle = (low + high) >> 1;
      if (yes(middle)) high = middle;
      else low = middle + 1;
    }
    return low;
  };
  const last = rest.length - 1;
  for (let from = 0; from <= last && hit(joined(from, last));) {
    const to = least(from, last, end => hit(joined(from, end)));
    const start = least(from, to, at => !hit(joined(at + 1, to)));
    for (const unit of rest.slice(start, to + 1)) gone.add(unit);
    from = to + 1;
  }
  if (gone.size === 0 || hit(text(units.filter(unit => !gone.has(unit))))) return new Set(units);
  return gone;
}

// ── The file ───────────────────────────────────────────────────────────────

function readText(path: string): {source: string; hash: string; observed_at: string} {
  let fd;
  try { fd = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK); } catch (error) {
    throw new CortexError('NOT_FOUND', 'the file cannot be opened', error);
  }
  try {
    const file = fstatSync(fd);
    if (!file.isFile()) throw new CortexError('INVALID_INPUT', 'that is not a file');
    const over = () => new CortexError('LIMIT_EXCEEDED', `the file is over ${MAX_FILE_BYTES} bytes. Nothing was done: cut it in parts`);
    if (file.size > MAX_FILE_BYTES) throw over();
    const bytes = readFileSync(fd);
    if (bytes.length > MAX_FILE_BYTES) throw over();
    let source;
    try { source = new TextDecoder('utf-8', {fatal: true}).decode(bytes); } catch { source = '\0'; }
    if (source.includes('\0')) throw new CortexError('INVALID_INPUT', 'the file is not a text in UTF-8');
    return {source, hash: createHash('sha256').update(bytes).digest('hex'), observed_at: file.mtime.toISOString()};
  } finally {
    closeSync(fd);
  }
}

// ── What there is to ask ───────────────────────────────────────────────────

export type Out = {secret: number; withdrawn: number; too_long: number};
type Plan = {hash: string; observed_at: string; namespace: string; principal: string; packs: Unit[][]; removed: Unit[]; out: Out;
  state: string; repeated: boolean; before?: ReturnType<Store['withdrawable']>};
// `repeated`: this file, as it is, had its pass already; nothing of it is looked at or sent again.
export type Prepared = {notice: FileNotice; packs: string[][]; out: Out; repeated: boolean};

// Why a model cannot be asked, in one sentence; undefined when it can.
export function unavailable(where: Pick<Where, 'configPath' | 'project'>): string | undefined {
  const {status, may_propose} = standing(where.configPath);
  if (status === 'NOT_CONFIGURED') return 'no hay ningún modelo configurado.';
  if (status !== 'EXAMINED') return 'el modelo no tiene el examen hecho y vigente (cortex modelo examinar).';
  if (!may_propose.same) return 'el modelo no ha aprobado el examen («misma idea»).';
  if (!loadModelConfig(where.configPath).allowed_projects.includes(where.project)) {
    return 'el proyecto no está permitido para salir hacia el modelo (allowed_projects en su configuración).';
  }
  return undefined;
}

const packOf = (units: Unit[]): Package => ({schema_version: 1, notes: units.map((unit, i) => ({n: i + 1, text: unit.shown}))});

function plan(where: Where): Plan {
  const identity = loadIdentity(where.scopePath);
  if (isExpired(identity)) throw new CortexError('IDENTITY_EXPIRED');
  const {namespace, principal} = identity.scope;
  const {source, hash, observed_at} = readText(where.file);
  if (hadItsPass(where, {principal, namespace}, hash)) {
    return {hash, observed_at, namespace, principal, packs: [], removed: [], out: {secret: 0, withdrawn: 0, too_long: 0}, state: '',
      repeated: true};
  }
  const {units, lines} = unitsOf(source);
  const secret = secretLines(lines);
  const hidden = units.filter(unit => secretIn(unit.shown) !== undefined ||
    Array.from({length: unit.lines[1] - unit.lines[0] + 1}, (_, i) => unit.lines[0] + i).some(line => secret.has(line)));
  const clear = units.filter(unit => !hidden.includes(unit));
  const main = new Store(where.database, true);
  let gone: Set<Unit>, state: string, before: Plan['before'];
  try {
    before = main.withdrawable(namespace);
    state = main.withdrawalState(namespace);
    gone = withdrawnUnits(main, namespace, source, clear);
  } finally {
    main.close();
  }
  const size = (unit: Unit) => Buffer.byteLength(unit.shown, 'utf8');
  const kept = clear.filter(unit => !gone.has(unit));
  const long = kept.filter(unit => size(unit) > PACK_BYTES);
  const packs: Unit[][] = [];
  let room = 0;
  for (const unit of kept.filter(unit => !long.includes(unit))) {
    if (size(unit) > room) { packs.push([]); room = PACK_BYTES; }
    packs.at(-1)!.push(unit);
    room -= size(unit);
  }
  return {hash, observed_at, namespace, principal, packs, state, before, repeated: false, removed: [...hidden, ...gone, ...long],
    out: {secret: hidden.length, withdrawn: gone.size, too_long: long.length}};
}

// Asked before anything is cut. A store that does not exist has seen no file, and is not created to ask.
function hadItsPass(where: Where, owner: {principal: string; namespace: string}, hash: string): boolean {
  if (!existsSync(where.proposals)) return false;
  const queue = new ProposalStore(where.proposals, {mainPath: where.database});
  try {
    return queue.hadPass(owner, hash);
  } finally {
    queue.close();
  }
}

const requestOf = (where: Where, packs: Unit[][]) => ({configPath: where.configPath, scopePath: where.scopePath,
  database: where.database, project: where.project, packs: packs.map(packOf)});

// Whether this file, as it is, had its pass. It cuts nothing and looks for nothing withdrawn.
export function alreadyProposed(where: Where): boolean {
  const {namespace, principal} = loadIdentity(where.scopePath).scope;
  return hadItsPass(where, {principal, namespace}, readText(where.file).hash);
}

// What would leave. It sends nothing.
export function preparePerceive(where: Where): Prepared {
  const {packs, out, repeated} = plan(where);
  return {notice: fileNotice(requestOf(where, packs)), packs: packs.map(pack => pack.map(unit => unit.shown)), out, repeated};
}

// ── Asking and proposing ───────────────────────────────────────────────────

// `unsure`: bytes of which it is not known whether they left.
export type Perceived = {added: number; out: Out & {not_in_text: number; part: number; kept: number; waiting: number; answered: number; over_max: number;
  no_room: number};
  notice: FileNotice; sent: {calls: number; bytes: number; unsure: number}; unusable: number; stopped: string | null};

// After one of these the next call would fail too.
const ENDS_ALL = ['AUTH_REQUIRED', 'ENTITLEMENT_DENIED', 'QUOTA_EXHAUSTED', 'PROVIDER_UNAVAILABLE', 'CANCELLED', 'BUDGET_EXCEEDED'];

const sizeOf = (units: Unit[]) => units.reduce((total, unit) => total + Buffer.byteLength(unit.shown, 'utf8'), 0);

// Whether a sentence is in a unit from a place where one may start to a full stop: it is there, but the program could not
// tell that it is a sentence of its own.
function within(unit: Unit, said: string): boolean {
  if (!ENDED.test(said)) return false;
  for (let at = unit.shown.indexOf(said); at !== -1; at = unit.shown.indexOf(said, at + 1)) {
    const before = unit.shown.slice(0, at);
    const after = unit.shown.slice(at + said.length);
    if ((before === '' || (/\s$/u.test(before) && ENDED.test(before.trimEnd()))) && (after === '' || /^\s/u.test(after))) return true;
  }
  return false;
}

const short = (value: string) => createHash('sha256').update(value).digest('hex').slice(0, 32);

export async function perceive(where: Where, yes: string, signal?: AbortSignal): Promise<Perceived> {
  const made = plan(where);
  const request = requestOf(where, made.packs);
  const notice = fileNotice(request);
  if (notice.fingerprint !== yes) {
    throw new CortexError('EGRESS_NOTICE_CHANGED', 'the yes was not given to what there is now. Nothing left. Ask for a new notice');
  }
  // Before anything leaves: a proposal store that cannot be used stops it here.
  const queue = new ProposalStore(where.proposals, {mainPath: where.database});
  try {
    // A withdrawal finds there what is proposed from this text. Written with the database held, as a withdrawal writes it.
    Store.holdingWrites(where.database, () => rememberStore(where.database, resolve(where.proposals)));
    const chosen = new Set<Unit>();
    const strangers = new Set<string>();
    const parts = new Set<string>();
    const sent = {calls: 0, bytes: 0, unsure: 0};
    let unusable = 0, stopped: string | null = null;
    for (const [done, units] of made.packs.entries()) {
      if (signal?.aborted) { stopped = 'CANCELLED'; break; }
      let reply;
      try {
        reply = await judgeFile({...request, yes, done, signal, holds: main => main.withdrawalState(made.namespace) === made.state});
      } catch (error) {
        const code = error instanceof CortexError ? error.code : '';
        // What was already chosen is kept; before the first call there is nothing to keep.
        if (done === 0 || !code.startsWith('EGRESS_')) throw error;
        stopped = code;
        if (code === 'EGRESS_OUTCOME_UNKNOWN') sent.unsure += sizeOf(units);
        break;
      }
      // `failed`: nothing left.
      if (reply.outcome === 'sent') { sent.calls++; sent.bytes += sizeOf(units); }
      else if (reply.outcome !== 'failed') sent.unsure += sizeOf(units);
      if (reply.state !== 'OK') {
        if (ENDS_ALL.includes(reply.state)) { stopped = reply.state; break; }
        unusable++;
        continue;
      }
      for (const said of reply.sentences) {
        const unit = units.find(unit => unit.shown === said || unit.text === said);
        if (unit) chosen.add(unit);
        // What was taken out and comes back all the same is already counted.
        else if (!made.removed.some(unit => unit.shown === said || unit.text === said)) {
          (units.some(unit => within(unit, said)) ? parts : strangers).add(said);
        }
      }
    }

    const out = {...made.out, not_in_text: strangers.size, part: parts.size, kept: 0, waiting: 0, answered: 0, over_max: 0, no_room: 0};
    const scope = {principal: made.principal, namespace: made.namespace};
    const proposed = queue.proposed(scope);
    const before = proposed.filter(proposal => proposal.operation === 'observe');
    const waiting = new Set(proposed.filter(proposal => proposal.state === 'PENDING').map(proposal => loose(proposal.text!)));
    const name = basename(where.file);
    // What already waits from a file of this name takes its place under the cap.
    const room = where.max - before.filter(proposal => proposal.state === 'PENDING' && proposal.key.startsWith(`perceive:${short(name)}:`)).length;
    const seen = new Set<string>();
    const ids: string[] = [];
    // Some note withdrawn since the texts were read, and not among them: what it said cannot be compared.
    let blind = false;
    const main = new Store(where.database, true);
    // With the database held: what is withdrawn from here on finds the proposals, and what was before is seen here.
    try { Store.holdingWrites(where.database, () => {
      // What went while the model was answering: a sentence of a note is not told by the marks, only a whole text.
      const lost = [...main.withdrawable(made.namespace).withdrawn].filter(id => !made.before?.withdrawn.has(id))
        .map(id => made.before?.texts.get(id));
      blind = lost.includes(undefined);
      const went = (text: string) => blind || lost.some(gone => Store.saysEither(gone!, text));
      for (const unit of [...chosen].sort((a, b) => a.at - b.at)) {
        const near = loose(unit.text);
        if (seen.has(near)) continue;
        seen.add(near);
        // The key tells the file by its name and the sentence by what is compared, so that a no is remembered.
        const key = `perceive:${short(name)}:${short(near)}`;
        const mine = before.filter(proposal => proposal.key === key || proposal.key.startsWith(`${key}:`));
        const same = main.sameText(made.namespace, unit.text);
        if (went(unit.text) || main.withdrawnBefore(made.namespace, unit.text, true).length > 0) out.withdrawn++;
        else if (same.identical.length + same.similar.length > 0) out.kept++;
        else if (waiting.has(near)) out.waiting++;
        else if (mine.some(proposal => proposal.state === 'REJECTED' || proposal.state === 'ACCEPTED')) out.answered++;
        else if (ids.length >= room) out.over_max++;
        else {
          try {
            const proposal = queue.create(scope, 'observe', {text: unit.text, project: where.project, expected_version: 0,
              provenance: {source_ref: `perceive:${name}#sha256:${made.hash};line=${unit.lines[0] + 1};at=${unit.at}`, observed_at: made.observed_at},
              // One that ran out unanswered may be proposed again.
              idempotency_key: mine.length === 0 ? key : `${key}:${mine.length}`});
            ids.push(proposal.proposal_id);
            // One at a time: the next one opens the store to the same sweep. If it cannot be written the proposal stays:
            // only a clock set back or ahead would need it.
            try { rememberProposed(where.database, proposal.proposed_at, made.namespace, proposal.proposal_id); } catch { /* as above */ }
          } catch (error) {
            if (!(error instanceof CortexError) || error.code !== 'LIMIT_EXCEEDED') throw error;
            out.no_room++;
          }
        }
      }
    }); } finally {
      main.close();
    }
    // A pass cut short, or with something that could not be looked at or queued, may be made again.
    if (stopped === null && unusable === 0 && out.no_room === 0 && !blind && !made.repeated) queue.recordPass(scope, made.hash, ids);
    return {added: ids.length, out, notice, sent, unusable, stopped};
  } finally {
    queue.close();
  }
}
