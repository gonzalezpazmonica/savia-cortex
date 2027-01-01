import { createHash, randomUUID } from 'node:crypto';
import { backup, DatabaseSync } from 'node:sqlite';
import * as agenda from './agenda.ts';
import { backupStatus, type BackupStatus, checkRestored, exportBundle, canJoin, JOIN_NOT_YET, type JoinAnswers, type JoinSide, planJoin, type JoinPlan, planRestore, readBundle, readSide, sayUnchecked } from './bundle.ts';
import { exportSet, openSet, restoreSet } from './bundle_set.ts';
import type { BatchNote, Replacing } from './batch.ts';
import * as claims from './claims.ts';
import * as control from './control.ts';
import * as criteria from './criteria.ts';
import { rested, type Rested } from './dependencies.ts';
import { CortexError, saying, SimilarExists, WithdrawnBefore } from './errors.ts';
import * as fts from './fts.ts';
import * as history from './history.ts';
import * as ledgers from './ledger.ts';
import { gateError, keyError, type Ledger, reaches, WATERMARK } from './ledger.ts';
import { addKeys, keyedHash, loose, normalise, readKeyring } from './marks.ts';
import * as names from './names.ts';
import type { Budget } from './mcp_budget.ts';
import { afterOpen, beforeOpen, checkRuntime, type Opening } from './open.ts';
import { waitingContradictions } from './pending.ts';
import { type Compared, currentNotes, keptNotes, reader, type Reader, shown, type ShownVersion } from './reads.ts';
import * as relevance from './relevance.ts';
import * as research from './research.ts';
import { linkNotes, linkRefusal } from './link.ts';
import * as review from './review.ts';
import { acquireRestoreLock, READ_RESTORE_WAIT_MS, RESTORE_WAIT_MS, type RestoreLock, waitForRestore } from './restore_lock.ts';
import { fts5Problem } from './runtime.ts';
import * as validity from './validity.ts';
import { forgetProposed } from './perceived.ts';
import * as uses from './uses.ts';
import { bounded, checkVersion, clearUnchecked, correctedLabels, createTables, type Dict, type Door, ensureRestoreMark, fieldColumns, integer, type LabelFilter, labelFilter, type Labels, labelsFrom, markUnchecked, NO_FIELDS, type NoteFields, object, OBSERVE_KEYS, reasonCode, type RecordRow, restoreMark, type Scope, sha, sharedLabels, type Target, targetsFrom, timestamp, uncheckedUnions, updateIndexes } from './schema.ts';
import { forgetWithdrawnSources, type SourceWrite } from './sources.ts';

// What the other files of the store give is imported from here.
export { CortexError, loose, SimilarExists, WithdrawnBefore };
export { backupWarning, type BackupStatus, MAX_BUNDLE_BYTES } from './bundle.ts';
export type { StoreWarning } from './ledger.ts';
export { bounded, integer, object, scopeFrom, timestamp } from './schema.ts';

// `existing`: the text was already kept, so no note was created and `record_id` is the one that holds it.
// `rested_on_it`: of a withdrawal or a correction, what is no longer given as current for it (SC-007 annex A7).
type Receipt = { record_id: string; version: number; receipt: string; existing?: true; rested_on_it?: Rested };
export type SameText = {identical: string[]; similar: string[]};
type Command = 'observe' | 'search' | 'find' | 'get' | 'revoke' | 'export' | 'export-set' | 'restore' | 'restore-set' |
  'claim_add' | 'claim_group' | 'claim_view' | 'withdraw' | 'recompute' | 'status';

// How long a connection waits for another process's write lock before failing with
// UNAVAILABLE (cause SQLITE_BUSY). A restore holds the lock for several back-to-back commits
// (schema, then data) and each commit is bound by fsync, so on a slow or shared disk the sum
// outlasted the old 3 s and a racing observe failed (CI run 48041144262). The wait stays
// bounded: it never retries forever and never turns the failure into a success.
export const BUSY_TIMEOUT_MS = 10_000;
// A read-only store belongs to the MCP server, whose single thread cannot answer anything
// else while it waits, so it keeps the shorter wait (tests/mcp_live_visibility.test.ts): as long as
// a tool call may take by default, since a later answer would be refused. It was 3 s until the
// COMMIT of a large retirement, which zeroes what it frees (SC-009), outlasted it (SC-010 B12).
export const READ_BUSY_TIMEOUT_MS = 5_000;

// Whether a text says another one whole, word by word, whatever the spaces, capitals and punctuation (SC-008 annex A6).
const wordsOf = (text: string) => ` ${normalise(text).split(/[^\p{L}\p{M}\p{N}]+/u).filter(Boolean).join(' ')} `;
const asWords = (text: string) => ({words: wordsOf(text), plain: normalise(text)});
const says = (text: ReturnType<typeof asWords>, other: ReturnType<typeof asWords>) => other.words.trim() === '' ?
  text.plain.includes(other.plain) : text.words.includes(other.words);
const repeats = (text: string, other: string) => says(asWords(text), asWords(other));
const sentences = (text: string) => text.split(/(?<=[.!?…;:])\s+|\n+/u).filter(sentence => wordsOf(sentence).trim() !== '');

const beforeDetail = (inside: boolean) => (inside ? 'this text, or a part of it,' : 'this text') + ' was withdrawn before. Nothing was written and nothing was ' +
  'deleted. To store it anyway, repeat the command naming every record in record_ids: ' +
  'despite_withdrawal in the input, or --despite-withdrawal <record_id> when accepting a proposal';

// The fields of one `observe` and one `revoke`, checked in this order. A batch item (SC-010) takes the same.
export function observeFields(data: Dict) {
  if (Object.keys(data).some(key => key !== 'namespace' && !OBSERVE_KEYS.includes(key))) throw new CortexError('INVALID_INPUT');
  return {source_ref: bounded(data.source_ref, 1024), observed_at: timestamp(data.observed_at),
    text: bounded(data.text, 65536), idempotency_key: bounded(data.idempotency_key, 256), labels: bothLabels(labelsFrom(data)),
    validity: validity.present(validity.saidFrom(data)),
    despite: despiteFrom(data.despite_withdrawal), despiteAside: despiteFrom(data.despite_set_aside)};
}

const bothLabels = ({kind = null, project = null}: LabelFilter): Labels => ({kind, project});

// SC-014 rule 4: the express answer, the identifiers of the withdrawn records that held the same text. It
// is not part of the payload: a replay is the same write with or without it.
export const MAX_DESPITE = 1024;
// The ceiling of `repeatsWithdrawn` for an old reason: room for 1024 bytes of prose (some 300 cuts on each side).
const MAX_REASON_CUTS = 100_000;
export function despiteFrom(value: unknown): string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length < 1 || value.length > MAX_DESPITE) throw new CortexError('INVALID_INPUT');
  return value.map(id => bounded(id, 128));
}

export function revokeFields(data: Dict) {
  const code = reasonCode(data);
  return {record_id: bounded(data.record_id, 128),
    expected_version: integer(data.expected_version, 1, Number.MAX_SAFE_INTEGER),
    reason: bounded(data.reason, 1024), idempotency_key: bounded(data.idempotency_key, 256),
    ...(code !== undefined && {reason_code: code})};
}

// Why a note leaves and by which door (SC-008 annex A5). `other` is what is kept when nobody gave a reason of the list.
type Leaving = {reason_code: history.ReasonCode; via: Door};
const leaving = (reason_code: history.ReasonCode = 'other', via: Door = 'direct'): Leaving => ({reason_code, via});

// The input limits of one write or search, for the CLI to check before the database is opened or
// created. `execute` checks them again; the order (namespace first) is the same.
export function checkInput(scope: Scope, operation: string, input: unknown): void {
  if (operation !== 'observe' && operation !== 'revoke' && operation !== 'search' && operation !== 'find') return;
  const data = object(input);
  if (data.namespace !== undefined && data.namespace !== scope.namespace) throw new CortexError('UNAUTHORIZED');
  if (operation === 'observe') observeFields(data);
  else if (operation === 'revoke') revokeFields(data);
  else {
    bounded(data.query, 1024);
    integer(data.limit, 1, 50);
    labelsFrom(data);
  }
}

// SC-017: what setting a note aside, or recovering it, would do or did. `already`: there was nothing to change.
// `also_affected`: what derives from it and stops or goes back to being served; `also_claims`: the conclusions that rest on
// any note whose service changes; `held_by`: the other notes set aside that keep this one from being served whatever is
// done with its own; `withdrawn_before`: the withdrawals of a text that recovering it would put back in use.
export type AsideReply = {action: 'set_aside' | 'recover'; record_id: string; already: boolean; also_affected: string[];
  also_claims: string[]; record: Record<string, unknown>; held_by?: string[]; withdrawn_before?: Array<{record_id: string; withdrawn_at: string | null}>};
// By which door and when a union was set aside, kept while a transaction undoes it.
type AsideAs = {via: string; at: string};

// SC-019: how a note of a card stands now, by the one rule of what is served.
export type Standing = 'current' | 'replaced' | 'withdrawn' | 'set_aside' | 'not_found' |
  // Kept and not in force: only from `tidyInForce`.
  'condition_not_met' | 'agenda';
// A note of a card as the person is shown it. `depend_on_it` are the notes derived from it, and `conclusions` those that rest on it.
export type TidyNote = {record_id: string; version: number; text: string; source_ref: string; observed_at: string; recorded_at: string} &
  NoteFields & {depend_on_it: string[]; conclusions: string[]} & validity.Validity;
// What one answer does: `left` goes to the history of `kept`, or is set aside when there is none. `batch_id`, `position` in it and `answer`
// are for the tray to know, from the receipt alone, what a cut did not let it write.
// `criterion`: the one that gave the answer (SC-029), when it was not the person.
export type TidyChange = {kept: string | null; left: string[]; reason_code: history.ReasonCode; batch_id: string; position: number;
  answer: string; criterion?: string};
export type TidyReceipt = Receipt & Omit<TidyChange, 'reason_code'> & {at: string};
// SC-024: a union to be written: its text and which sentence of which note each part is. `make` in `applyUnion` gives it.
export type UnionText = {text: string; source_ref: string; observed_at: string; sentences: Array<{record_id: string; sentence: number}>};
// What undoing a card does, would do, or why it cannot. `returns` are in force again; `not_in_use`, those that still are not
// served because they derive from a note set aside.
export type TidyUndone = {outcome: 'undone' | 'would_undo' | 'already_undone' | 'not_undone'; returns: string[]; not_in_use: string[];
  code?: 'NOT_IN_DATABASE' | 'WITHDRAWN' | 'TEXT_WITHDRAWN' | 'CHANGED_SINCE'};

const MAX_NAMED = 20;
const setAsideDetail = (ids: string[]) => `this text is the one of a note that is set aside (record_id ${ids.slice(0, MAX_NAMED).join(', ')}). ` +
  'Nothing was written. To use it again run: cortex recover <scope.json> <database> <record_id> --version 1. To keep both, ' +
  'repeat naming every one in despite_set_aside in the input, or --keep-both when accepting a proposal';

// The write steps of `observe` and `revoke` inside one transaction, for src/batch.ts (SC-010).
export type BatchSteps = {
  // Also the replacement of the notes it names.
  observe(item: BatchNote): {receipt: Receipt; replayed: boolean};
  // Without the settlement of derived records: `settle` runs it once, after all items.
  retire(item: ReturnType<typeof revokeFields>): {receipt: Receipt; replayed: boolean};
  // How many records the transaction erases if `settle` runs now: those retired and those still derived.
  withdrawnCount(): number;
  settle(code?: history.ReasonCode): void;
  // The notes written in place of others that are still in force and say a withdrawn text that nobody named (annex A6).
  repeating(): {notes: Array<{record_id: string; withdrawn: string[]}>; detail: string};
  // The ids among these that no reader is served any more.
  hidden(ids: string[]): Set<string>;
  // Appends the ledger and reports the watermark in force, as `revoke` does.
  watermark(): string;
  // SC-025 annex A1: writes of the registry of sources in this same transaction.
  sources(apply: (db: DatabaseSync, namespace: string) => void): void;
};

// Asked once, when the module is loaded, of an in-memory database: no option of a store answers for it.
const ownRuntime = fts5Problem();

export type StoreOptions = {
  // Take the exclusive restore lock before the database is opened and keep it until close().
  // The CLI sets it for `restore`, so even the schema statements of the open are covered.
  exclusive?: boolean;
  // Longest wait for a restore that holds the lock; default RESTORE_WAIT_MS (READ_ for a
  // read-only store). Past it the open fails with RESTORE_IN_PROGRESS.
  restoreWaitMs?: number;
  // SC-014 rule 6: the operator states by name that this command does not check for withdrawn text.
  skipWithdrawalCheck?: boolean;
  // SC-019 annex A1: the proposal store with the tidy tray, for `search` and `find` to say what is in a pending contradiction.
  tray?: string;
  // SC-014: the records a `restore` keeps although their text was withdrawn under another identifier.
  keep?: string[];
  // Test seam of the SC-007 A1 slice: it runs between the committed withdrawal and its recomputation, with no lock of
  // the database held. A throw there is a deterministic interruption.
  afterWithdrawalRecorded?: () => void;
  // May lower how many derived records a withdrawal walks, never raise it.
  traversalBound?: number;
  // SC-031: order as if no note had been delivered (`--no-uses`).
  noUses?: boolean;
};

// A copy of a database has to hold every table as the database does, but the search indexes, which are built from them.
const INDEXES = /^((fts|rel)_ns_\d+(_\w+)?|namespaces|relevance_synced|sqlite_\w+)$/;
const JOIN_CHANGED = 'one of the two databases, or an answer, is not as it was in the summary that was confirmed. ' +
  'Nothing was joined. Ask for the summary again and confirm the new one';
const JOIN_NEEDS_CHOICE = 'some notes need a person to choose. Nothing was joined. The summary names them';

export class Store {
  private readonly db: DatabaseSync;
  private readonly readOnly: boolean;
  // How far the relevance index of each namespace has been compared with the records.
  private readonly compared: Compared = new Map();
  private readonly path: string;
  private readonly waitMs: number;
  private lock?: RestoreLock;
  private restoring = false;
  // What this store knows of its withdrawal ledger, its pending lines included.
  private readonly ledger: Ledger;
  // Records whose text the open transaction erased, for their receipts (SC-014 rule 7).
  private erased: Array<{namespace: string; id: string}> = [];
  // SC-008 annex A6: the unions that the open transaction undid, what it withdrew because it was asked to, and the notes that
  // are to come back at its end, and `also`, those of them, or old versions of theirs, that were withdrawn.
  // `aside`: one of those unions was set aside (SC-017), so what comes back from it is set aside too.
  private undone = {unions: new Set<string>(), texts: [] as string[], back: new Set<string>(), also: new Set<string>(),
    aside: new Map<string, AsideAs>()};
  // The notes that the open transaction wrote in place of others, and what a withdrawal that was asked for took away.
  private made = new Set<string>();
  private asked = new Set<string>();
  // For a batch, which decides at its end: the texts that it takes away, and for each note it wrote in place of others, the
  // records its author named and those that the ledger has as withdrawn and this database has not erased yet. A text that goes
  // only because a note was replaced has in `after` the record whose withdrawal took it: who replaced that one, or what it
  // derives from, said yes to its text before it went.
  private goneTexts = new Map<string, {text: string; after?: string}>();
  private written = new Map<string, {text: string; despite: Set<string>; waits: string[]}>();
  // The claims whose sentence went with it (SC-007 annex A7).
  private unsaid: Array<{namespace: string; id: string}> = [];
  private readonly options: StoreOptions;
  // Held for the life of the store as defence in depth: before the engines floor
  // (22.16.0) node:sqlite finalized a statement that only its iterator references
  // if the GC ran mid-export.

  constructor(path: string, readOnly = false, runtimeProblem?: () => string | undefined,
              busyTimeoutMs = readOnly ? READ_BUSY_TIMEOUT_MS : BUSY_TIMEOUT_MS,
              options: StoreOptions = {}) {
    // What a caller says of the runtime can add a refusal, never take away the check of Cortex.
    checkRuntime(() => ownRuntime);
    if (runtimeProblem) checkRuntime(runtimeProblem);
    this.readOnly = readOnly;
    this.options = options;
    this.path = path;
    this.waitMs = options.restoreWaitMs ?? (readOnly ? READ_RESTORE_WAIT_MS : RESTORE_WAIT_MS);
    this.ledger = ledgers.openLedger(path);
    const opening: Opening = {path, readOnly, exclusive: options.exclusive === true,
      ledgersBefore: this.ledger.before, waitMs: this.waitMs};
    // Before the file is opened: wait for a running restore, or become the one.
    if (options.exclusive && !readOnly) this.lock = acquireRestoreLock(path, this.waitMs);
    else waitForRestore(path, this.waitMs);
    try {
      beforeOpen(opening);
      this.db = new DatabaseSync(path, {readOnly});
    } catch (error) {
      this.lock?.release();
      throw error;
    }
    this.db.exec(`PRAGMA busy_timeout = ${Math.trunc(busyTimeoutMs)}`);
    try {
      afterOpen(this.db, opening);
      if (readOnly) return;
    } catch (error) {
      this.db.close();
      this.lock?.release();
      throw error;
    }
    // Freed pages are zeroed, so erased text and index terms, and what a withdrawal replaces (SC-014),
    // do not linger in the file.
    this.db.exec('PRAGMA secure_delete = ON');
    // A transaction that outgrows the page cache would otherwise spill and take the exclusive lock long
    // before COMMIT, so that readers wait for the whole write: a large batch (SC-010) and any write that
    // builds the relevance index again (SC-009). The price is memory: every changed page until COMMIT.
    this.db.exec('PRAGMA cache_spill=OFF');
    // SC-035: a database that is about to be brought up to date is asked its control questions before and after.
    let migrated: ((done: boolean) => void) | undefined;
    try {
      migrated = options.exclusive ? undefined : control.aroundMigration(this.db, checkVersion(this.db), () => new Store(path, true));
      createTables(this.db);
      ensureRestoreMark(this.db);
      // Every withdrawal the base, its ledger or the state-dir mirror knows is written to all of
      // them: while any of them survives no earlier withdrawal is silently left out (a base lost
      // together with its ledger is rebuilt from the mirror, which lives outside the database glob).
      // A store opened to restore writes no ledger before the gate has passed (SC-007 A5 rule 10).
      if (!options.exclusive) {
        this.syncLedgers();
        this.forgetOldReasons();
        this.keyOldStatements();
        uses.forgetWithdrawn(this.db, path);
      }
      updateIndexes(this.db, apply => this.transaction(apply));
      migrated?.(true);
    } catch (error) {
      migrated?.(false);
      this.db.close();
      this.lock?.release();
      throw error instanceof CortexError ? error : new CortexError('UNAVAILABLE', undefined, error);
    }
  }

  // The database this store was opened on.
  get file(): string { return this.path; }

  // Set when a write to the mirror was refused because the mirror is a link.
  get mirrorLinked(): boolean { return this.ledger.mirrorLinked; }

  // What the command has to tell the operator besides its reply.
  get warnings(): ledgers.StoreWarning[] { return this.ledger.warnings; }

  // Whether it was opened for writing.
  get writable(): boolean { return !this.readOnly; }

  // Every read that src/reads.ts publishes, for this scope.
  reader(scope: Scope): Reader {
    const namespace = scope.namespace;
    return saying(reader({db: this.db, namespace, readOnly: this.readOnly, compared: this.compared,
      ...this.hidden(namespace), validityOf: id => this.validityOf(namespace, id), repeats: this.repeats(namespace), holdsWithdrawn: this.holdsWithdrawn(namespace), warnWithheld: ids => ledgers.warnWithheld(this.ledger, ids), transaction: apply => this.transaction(apply),
      clock: this.clock, ...(!this.options.noUses && {uses: () => uses.read(this.path, namespace)}),
      contradictions: () => this.options.tray ? waitingContradictions(this.options.tray, scope) : []}));
  }

  // SC-031: what was just given to who asked counts once per note. Called where a reply leaves Cortex, never by a read
  // that another command makes for itself. It never fails.
  delivered(scope: Scope, reply: unknown): void {
    try {
      uses.count(this.path, scope.namespace, uses.delivered(reply), new Date(this.clock()).toISOString().slice(0, 10));
    } catch { /* nor is a reply or a clock that counting cannot take */ }
  }

  // SC-027: the clock that the agenda is compared with, in milliseconds since the epoch. SC-031 takes the day from it.
  private clock = () => Date.now();

  private get traversalBound(): number {
    const {traversalBound: asked} = this.options;
    return Number.isInteger(asked) ? Math.min(asked!, claims.DEFAULT_TRAVERSAL_BOUND) : claims.DEFAULT_TRAVERSAL_BOUND;
  }

  // SC-032: the things of a namespace, without any name that was withdrawn.
  things(namespace: string): names.Thing[] {
    return names.things(this.db, namespace, this.holdsWithdrawn(namespace));
  }

  private holdsWithdrawn(namespace: string): (text: string) => boolean {
    return text => this.withdrawnBefore(namespace, text, true).length > 0;
  }

  // SC-032: what a person does to a thing with a name without a proposal (src/names.ts).
  editName(scope: Scope, asked: names.Edit): void {
    this.transaction(() => names.edit(this.db, scope.namespace, asked));
  }

  // SC-027: one write of the agenda (src/agenda.ts), in one transaction and with its receipt.
  inAgenda(scope: Scope, write: agenda.AgendaWrite): {agenda_id: string; receipt: string} {
    const namespace = scope.namespace;
    this.hiddenByLedger(namespace);
    // Asked inside the transaction: another process may have withdrawn something in between.
    const kept = () => keptNotes(this.db, namespace, this.hiddenByLedger(namespace));
    const facts = () => currentNotes(this.db, namespace, this.hiddenByLedger(namespace));
    if (write.operation !== 'add') {
      const {operation, key, agenda_id, ...rest} = write;
      return this.transaction(() => this.keyed(scope, `agenda_${operation}`, key, [agenda_id, ...Object.values(rest)], () => {
        agenda.close(this.db, namespace, write, kept(), facts(), agenda.instant(this.clock));
        return {agenda_id, receipt: randomUUID()} as unknown as Receipt;
      }).receipt) as unknown as {agenda_id: string; receipt: string};
    }
    // The receipt is that of the note, an `observe`, so that its withdrawal takes the plain hash of its text out of it.
    const {type, match, conditions, expires_at} = write.entry;
    const [, operation, key, payload, create] = this.observeItem(scope, observeFields(write.note), 'observe', 'terminal');
    const receipt = this.write(scope, operation, key, [...payload, ['agenda', type, match, conditions, expires_at]], () => {
      const at = agenda.instant(this.clock);
      agenda.checkEntry(this.db, namespace, write.entry, facts(), at);
      const saved = create();
      agenda.insert(this.db, namespace, saved.record_id, write.entry, at);
      return saved;
    });
    return {agenda_id: receipt.record_id, ...receipt};
  }

  // SC-028: one write of the file of an inquiry (src/research.ts), in one transaction and with its receipt.
  inResearch(scope: Scope, write: research.ResearchWrite): {research_id: string; receipt: string} {
    const namespace = scope.namespace;
    this.hiddenByLedger(namespace);
    const {operation, key, ...asked} = write;
    return this.transaction(() => this.keyed(scope, `research_${operation}`, key, Object.values(asked), () => {
      // Asked inside the transaction: another process may have withdrawn something in between.
      const named = this.hiddenByLedger(namespace);
      const view = {db: this.db, namespace, named, gone: this.hidden(namespace).gone(), facts: currentNotes(this.db, namespace, named),
        repeats: this.repeats(namespace)};
      const done = research.apply(view, write, keptNotes(this.db, namespace, named), agenda.instant(this.clock));
      return {...done, receipt: randomUUID()} as unknown as Receipt;
    }).receipt) as unknown as {research_id: string; receipt: string};
  }

  // SC-031: every note saved under a project, in force or not: identifiers only.
  projectNotes(namespace: string, project: string): string[] {
    return this.db.prepare('SELECT id FROM records WHERE namespace=? AND project=?').all(namespace, project).map(row => String(row.id));
  }

  // SC-008 A1: which restore of the database this is.
  restoreMark(): string | undefined {
    return restoreMark(this.db);
  }

  // SC-008 A1 (G15): the apply receipt of a proposal, written in the same transaction as its change. It is
  // kept under an operation of its own, so no key given to `observe`, `revoke` or `batch` can collide with it.
  // One query for the whole queue: every operation on a proposal store asks for every pending proposal.
  acceptances(proposals: Array<Scope & {id: string}>): Array<[string, Receipt]> {
    // The join starts from the asked list, so each one is a primary key lookup.
    return this.db.prepare(`
      SELECT r.request_key, r.response FROM json_each(?) AS asked CROSS JOIN receipts AS r
      ON r.principal=asked.value->>'principal' AND r.namespace=asked.value->>'namespace'
        AND r.operation='accept' AND r.request_key=asked.value->>'id'
    `).all(JSON.stringify(proposals)).map(row => [String(row.request_key), JSON.parse(String(row.response)) as Receipt]);
  }

  // SC-014 rule 5, for the local acceptance command only: the withdrawn records that held this text, and
  // when (null when this database does not say). Fails closed without the key, as a write would.
  // `inside`: also those whose whole text is within it, which is what a note that replaces others is asked (annex A6).
  withdrawnBefore(namespace: string, text: string, inside = false): Array<{record_id: string; withdrawn_at: string | null}> {
    this.ledger.marks = undefined;
    return this.withdrawnWhen(namespace, (inside ? ledgers.within : ledgers.matching)(this.ledger, namespace, text));
  }

  // SC-023: what `withdrawnBefore` said of a text goes on being so while this does not change. Looking inside a long text
  // takes a while; this does not.
  withdrawalState(namespace: string): string {
    this.ledger.marks = undefined;
    return ledgers.marksState(this.ledger, namespace);
  }

  // SC-030: whether one of two texts says the other whole.
  static saysEither(text: string, other: string): boolean {
    return repeats(text, other) || repeats(other, text);
  }

  // SC-030: runs `apply` while no other process can write the database, so that nothing is withdrawn during it. It writes
  // nothing in it.
  static holdingWrites<T>(path: string, apply: () => T): T {
    waitForRestore(path, RESTORE_WAIT_MS);
    const db = new DatabaseSync(path);
    try {
      try {
        db.exec(`PRAGMA busy_timeout = ${BUSY_TIMEOUT_MS}`);
        db.exec('BEGIN IMMEDIATE');
      } catch (error) { throw new CortexError('UNAVAILABLE', undefined, error); }
      return apply();
    } finally {
      // Closing undoes the transaction, which changed nothing.
      db.close();
    }
  }

  // SC-030: what a withdrawal can take from this namespace and what it has taken (src/history.ts).
  withdrawable(namespace: string) {
    return history.withdrawable(this.db, namespace);
  }

  private withdrawnWhen(namespace: string, ids: string[]) {
    const when = this.db.prepare('SELECT withdrawn_at FROM records WHERE namespace=? AND id=?');
    return ids.map(id => {
      const at = when.get(namespace, id)?.withdrawn_at;
      return {record_id: id, withdrawn_at: typeof at === 'string' ? at : null};
    });
  }

  // SC-018: the current notes of these projects, less those whose text was withdrawn under another identifier. The
  // walk and `use` happen in one read transaction: no write can commit between them, so what `use` gets is what there
  // is until it returns. Fails closed when what was withdrawn cannot be told.
  outgoing<T>(namespace: string, projects: string[],
      use: (notes: Array<{record_id: string; project: string; text: string}>) => T): T {
    if (!this.lock) waitForRestore(this.path, this.waitMs);
    this.db.exec('BEGIN');
    try {
      const current = currentNotes(this.db, namespace, this.hiddenByLedger(namespace));
      this.ledger.marks = undefined;
      const withdrawn = ledgers.matcher(this.ledger, namespace);
      const found: Array<{record_id: string; project: string; text: string}> = [];
      for (const project of projects) {
        const filter = labelFilter(this.db, {project});
        const rows = this.db.prepare(`SELECT id, text FROM records WHERE +namespace=?${filter.sql} AND ${current.sql} ORDER BY rowid`);
        for (const row of rows.iterate(namespace, ...filter.bind, ...current.bind)) {
          const text = String(row.text);
          if (withdrawn(text).length === 0) found.push({record_id: String(row.id), project, text});
        }
      }
      // In WAL a read holds back no writer. The file has been read by now, so the mode cannot change under this one.
      if (this.db.prepare('PRAGMA journal_mode').get()!.journal_mode === 'wal') {
        throw new CortexError('UNAVAILABLE', 'DATABASE_IN_WAL: the database is in WAL mode, in which a note could be ' +
          'withdrawn while it leaves. Nothing left. Put it back with PRAGMA journal_mode=DELETE');
      }
      return use(found);
    } finally {
      this.db.exec('COMMIT');
    }
  }

  // Whether a text is one that was withdrawn, compared as `withdrawnBefore` does, for many texts: the key is read once,
  // at the first one asked, and it fails closed without it.
  private repeats(namespace: string): (text: string) => boolean {
    let matches: ((text: string) => string[]) | undefined;
    return text => {
      if (!matches) {
        this.ledger.marks = undefined;
        matches = ledgers.matcher(this.ledger, namespace);
      }
      return matches(text).length > 0;
    };
  }

  // SC-026: of what another file keeps in this namespace, what may no longer be shown: the notes among `ids` that were
  // withdrawn, or derived from one that was, and the texts that hold a withdrawn text whole. A corrected note that was
  // not withdrawn is neither. Reads only; without the key that made the marks it fails, as a write would.
  // `quiet` is for a namespace other than the one of the command: its ids are not said in a warning.
  withdrawnAmong(namespace: string, ids: string[], texts: string[],
      {quiet = false} = {}): {notes: Set<string>; texts: Set<string>} {
    this.ledger.marks = undefined;
    const {warnedByLedger} = this.ledger;
    if (quiet) this.ledger.warnedByLedger = true;
    let hidden: Set<string>;
    try {
      hidden = this.hiddenByLedger(namespace);
    } finally {
      if (quiet) this.ledger.warnedByLedger = warnedByLedger;
    }
    const gone = new Set([...this.hidden(namespace).gone(), ...hidden]);
    const version = this.db.prepare('SELECT version FROM records WHERE namespace=? AND id=?');
    const withdrawn = (id: string) => gone.has(id) ||
      (version.get(namespace, id)?.version === 2 && !this.isReplaced(namespace, id));
    return {notes: new Set(ids.filter(withdrawn)),
      texts: new Set([...new Set(texts)].filter(text => ledgers.repeatsWithdrawn(this.ledger, namespace, text)))};
  }

  // For a command that reads no record itself: says that the database is older than its ledger (rule 8).
  // Gives every id it hides; the warning lists only the first ones.
  checkLedger(namespace: string): string[] {
    return [...this.hiddenByLedger(namespace)];
  }

  // The express answers recorded in this database (SC-014 rule 4).
  answers(namespace: string): Array<{record_id: string; withdrawn_id: string; operation: string; answer: string; recorded_at: string}> {
    return this.db.prepare(`SELECT record_id, withdrawn_id, operation, answer, recorded_at FROM withdrawal_overrides
      WHERE namespace=? ORDER BY rowid`).all(namespace) as ReturnType<Store['answers']>;
  }

  // SC-014 rule 9. The first outcome recorded stands.
  recordOutcome(scope: Scope, proposalId: string, state: 'REJECTED' | 'FAILED', failureCode: string | null): void {
    this.transaction(() => {
      this.db.prepare('INSERT OR IGNORE INTO proposal_outcomes VALUES(?,?,?,?,?,?)')
        .run(scope.principal, scope.namespace, proposalId, state, failureCode, new Date().toISOString());
    });
  }

  // The recorded outcomes of the asked proposals; none in a database written before the table existed.
  outcomes(proposals: Array<Scope & {id: string}>): Array<{id: string; state: string; failure_code: string | null}> {
    if (!this.db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='proposal_outcomes'").get()) return [];
    return this.db.prepare(`
      SELECT o.proposal_id AS id, o.state, o.failure_code FROM json_each(?) AS asked CROSS JOIN proposal_outcomes AS o
      ON o.principal=asked.value->>'principal' AND o.namespace=asked.value->>'namespace'
        AND o.proposal_id=asked.value->>'id'
    `).all(JSON.stringify(proposals)) as ReturnType<Store['outcomes']>;
  }

  // Applies an accepted proposal once. `check` runs inside the write transaction, before the change and only
  // when it has not been applied yet: what it throws leaves the database as it was. `keepBoth` is the person's
  // answer to "there is a note that differs only in spaces, capitals, accents, kind or project". `door` is where the
  // person was asked, as the caller says it.
  acceptProposal(scope: Scope, proposalId: string, payload: Record<string, unknown>, check: (mark: string | undefined) => void,
                 despite: string[] = [], keepBoth = false, door: Door = 'unknown') {
    const provenance = payload.operation === 'entity' ? {} : object(payload.provenance);
    // A note that already holds this very text, kind and project is pointed to, and no other one is created.
    // `replaced` are the notes that a correction is about to replace.
    const save = (labels: Labels, replaced: string[] = [], held = validity.present(validity.saidFrom(payload))): Receipt => {
      const item = {...observeFields({...provenance, text: payload.text, idempotency_key: proposalId,
        ...(despite.length > 0 ? {despite_withdrawal: despite} : {})}), labels, validity: held};
      if (keepBoth) item.despiteAside = this.asideWith(scope.namespace, item.text);
      if (replaced.length > 0) this.checkWithdrawn(scope.namespace, item.text, item.despite, true);
      const {identical, similar} = this.sameText(scope.namespace, item.text, replaced, labels, held);
      if (identical.length > 0) return {record_id: identical[0], version: 1, receipt: randomUUID(), existing: true};
      if (similar.length > 0 && !keepBoth) {
        throw new SimilarExists(similar, 'a note differs from this one only in spaces, capitals, accents, kind or ' +
          'project. Nothing was written. To keep both, repeat the command adding --keep-both');
      }
      return this.observeItem(scope, item, 'accept', door, replaced.length > 0)[4]();
    };
    const change = payload.operation === 'entity' ? () => ({record_id: names.apply(this.db, scope.namespace, payload), version: 1, receipt: randomUUID()}) :
      payload.operation === 'observe' ? () => save(bothLabels(labelsFrom(payload))) :
      // SC-036: the yes to «this note holds only while that one does».
      payload.operation === 'link' ? () => linkNotes(this.db, scope.namespace, new Set(this.hiddenByLedger(scope.namespace)), payload) :
      payload.operation === 'review' ? () => this.answerReview(scope.namespace, payload, door) :
      payload.operation === 'correct' ? () => this.telling(scope.namespace,
        targetsFrom(payload.replaces ?? [{record_id: payload.record_id, expected_version: payload.expected_version}]).map(old => old.record_id),
        () => this.correct(scope, proposalId, payload, door, save)) :
      () => this.telling(scope.namespace, [String(payload.record_id)],
        this.revokeItem(scope, revokeFields({...payload, idempotency_key: proposalId}),
          why => this.settleDerived(scope.namespace, why), door)[4]);
    return this.write(scope, 'accept', proposalId, payload, () => {
      check(this.restoreMark());
      const receipt = change();
      // SC-034: the date of a new or corrected note is written with it. Without the field nothing is, so it never passes on by itself.
      if (payload.operation === 'observe' || payload.operation === 'correct') {
        review.record(this.db, scope.namespace, receipt.record_id, review.datesFrom(payload), door);
      }
      return receipt;
    });
  }

  // SC-034: the notes whose date a person has said, a day or none.
  saidOfDates(namespace: string): Set<string> {
    return review.settled(this.db, namespace);
  }

  // SC-034: the yes to what a person answered about the date of a note that is still in force, at the version they saw.
  // Setting it aside is that of SC-017.
  private answerReview(namespace: string, payload: Record<string, unknown>, door: Door): Receipt {
    const id = bounded(payload.record_id, 128);
    const version = integer(payload.expected_version, 1, Number.MAX_SAFE_INTEGER);
    const answer = review.ANSWERS.find(name => name === payload.answer);
    if (answer === undefined) throw new CortexError('INVALID_INPUT');
    const current = currentNotes(this.db, namespace, this.hiddenByLedger(namespace));
    const held = this.db.prepare('SELECT version FROM records WHERE namespace=? AND id=?').get(namespace, id);
    if (held && held.version !== version) throw new CortexError('STALE_VERSION');
    if (!this.db.prepare(`SELECT 1 FROM records WHERE namespace=? AND id=? AND ${current.sql}`).get(namespace, id, ...current.bind)) {
      throw new CortexError('NOT_FOUND');
    }
    if (answer === 'set_aside') {
      this.aside(namespace, 'set_aside', id, version);
      this.db.prepare('INSERT INTO set_aside VALUES(?,?,?,?,?)').run(namespace, id, id, door, new Date().toISOString());
    }
    review.record(this.db, namespace, id, {answer, ...review.datesFrom(payload)}, door);
    return {record_id: id, version, receipt: randomUUID()};
  }

  // SC-008 annex A3: replaces notes by a new one, inside the caller's transaction, so that all of it happens or nothing.
  // The reason is not called `reason` in the payload on purpose: a version that does not know corrections reads every
  // unknown proposal as a withdrawal, and refuses one without it.
  private correct(scope: Scope, proposalId: string, payload: Record<string, unknown>, door: Door,
                  save: (labels: Labels, replaced: string[], held: validity.Validity) => Receipt): Receipt {
    const namespace = scope.namespace;
    bounded(payload.change_reason, 1024);
    const targets = targetsFrom(payload.replaces ?? [{record_id: payload.record_id, expected_version: payload.expected_version}]);
    const text = bounded(payload.text, 65536);
    const olds = this.replaceable(namespace, targets);
    const before = sharedLabels(targets.map(target => this.fieldsOf(namespace, target.record_id)));
    const labels = correctedLabels(payload, before);
    const said = validity.saidFrom(payload, true);
    const conditions = targets.map(target => validity.read(this.db, namespace, target.record_id));
    const held = validity.inherited(conditions, said);
    if (olds.length === 1 && olds[0].text.normalize('NFC') === text.normalize('NFC') &&
        labels.kind === before.kind && labels.project === before.project && validity.same(held, conditions[0]!)) throw new CortexError('SAME_TEXT');
    const why = leaving(reasonCode(payload), door);
    const receipt = this.replace(namespace, olds, why, () => save(labels, olds.map(old => old.id), held), said);
    this.settleDerived(namespace, why);
    return receipt;
  }

  // The notes that are to be replaced, each current and at the version its author saw. Checked before anything is written.
  private replaceable(namespace: string, targets: Target[]): Array<{id: string; text: string}> {
    const read = this.db.prepare('SELECT version, text FROM records WHERE namespace=? AND id=?');
    const aside = claims.setAsideIds(this.db, namespace);
    return targets.map(({record_id: id, expected_version}) => {
      const current = read.get(namespace, id);
      if (!current) throw new CortexError('NOT_FOUND');
      if (current.version !== expected_version) throw new CortexError('STALE_VERSION');
      if (current.version !== 1) throw new CortexError('ALREADY_REVOKED');
      this.refuseAside(aside, id);
      return {id, text: String(current.text)};
    });
  }

  // Annexes A3 and A5: `save` writes the new note and these become its history. It is not a withdrawal: an old text gets
  // no mark, and its ledger line is written after COMMIT. What derives from an old note is for the caller to settle.
  private replace(namespace: string, olds: Array<{id: string; text: string}>, why: Leaving, save: () => Receipt,
                  said: validity.Said = {}): Receipt {
    agenda.checkReplaced(this.db, namespace, olds.map(old => old.id));
    // SC-036: what replaces a note holds where it held. Read before any of them leaves.
    const held = validity.inherited(olds.map(old => validity.read(this.db, namespace, old.id)), said);
    const unkept = new Set(this.unkept(namespace, olds.map(old => old.id)));
    for (const {id} of olds) if (unkept.has(id)) this.withdrawRecord(namespace, id, why, false);
    const receipt = save();
    // One that was there already keeps what it says, so it has to say the same.
    if (!receipt.existing) this.keepValidity(namespace, receipt.record_id, held);
    else if (!validity.same(validity.read(this.db, namespace, receipt.record_id), held)) validity.inherited([held, validity.read(this.db, namespace, receipt.record_id)]);
    if (olds.length === 1) agenda.follow(this.db, namespace, olds[0].id, receipt);
    this.made.add(receipt.record_id);
    // What derives from them goes, and one that this note had replaced before goes alone, as if all had been named at once
    // (annex A6): the text that stays has just been said yes to.
    const below = new Set(receipt.existing ? this.derivedFrom(namespace, olds.map(old => old.id)) : []);
    const joined = this.before(namespace, below.size === 0 ? [] : [receipt.record_id]).filter(id => below.has(id));
    this.eraseRecords(namespace, [...joined, ...this.before(namespace, joined)], why, name => name);
    const at = new Date().toISOString();
    // The old notes leave once the new one and what links them are written: the database takes them in no other order.
    for (const {id, text} of olds) {
      history.link(this.db, namespace, id, receipt.record_id, at);
      if (!unkept.has(id)) {
        this.unindex(namespace, id, text);
        history.keep(this.db, namespace, id, text);
        // SC-019: the ledger says that it came back from this very note. Its line goes before the commit, or a cut would leave
        // that as the last word, and withdrawing the note that stays would bring this one back.
        const again = this.reinstated(namespace).get(id) === receipt.record_id;
        (again ? this.ledger.pending : this.ledger.superseded).push({namespace, id, superseded_by: receipt.record_id});
      }
      history.depart(this.db, namespace, id, {how: 'replaced', ...why, at});
    }
    return receipt;
  }

  // Which of these notes would be withdrawn, and not kept as history, by a note that replaces them all: in a database
  // older than its ledger, one that was withdrawn already; and one that derives from another of them.
  unkept(namespace: string, ids: string[]): string[] {
    const derived = new Set(ids.length > 1 ? ids.flatMap(id => this.derivedFrom(namespace, [id])) : []);
    return ids.filter(id => derived.has(id) || !this.keepsText(namespace, id));
  }

  // The notes kept that hold this text, in force or not, oldest first. The same text under another kind or project is
  // another note, and as similar as one that differs in capitals. The text of an intention (SC-027) is not a note that
  // holds it, and one that corrects an intention is not compared with any. Reads only.
  sameText(namespace: string, text: string, except: string | string[] = [], labels: Labels = {kind: null, project: null},
           held: validity.Validity = {}): SameText {
    const kept = keptNotes(this.db, namespace, this.hiddenByLedger(namespace));
    const facts = agenda.notAgenda(this.db, namespace);
    const exact = text.normalize('NFC');
    const near = loose(text);
    // A note that derives from one being corrected is withdrawn with the correction.
    const asked = [except].flat();
    const leaving = new Set([...asked, ...this.derivedFrom(namespace, asked)]);
    const found: SameText = {identical: [], similar: []};
    if (asked.some(id => agenda.isIntention(this.db, namespace, id))) return found;
    for (const row of this.db.prepare(`SELECT id, text, ${fieldColumns(this.db).labels} FROM records
      WHERE namespace=? AND ${kept.sql}${facts.sql} ORDER BY recorded_at, id`).iterate(namespace, ...kept.bind, ...facts.bind)) {
      if (leaving.has(String(row.id))) continue;
      if (String(row.text).normalize('NFC') === exact && row.kind === labels.kind && row.project === labels.project &&
          validity.same(this.validityOf(namespace, String(row.id)), held)) found.identical.push(String(row.id));
      else if (loose(String(row.text)) === near) found.similar.push(String(row.id));
    }
    return found;
  }

  // One note as `get` gives it, with its fields (SC-006 annex A4) and, as `get` of `cortex read`, its `status` and what
  // it replaced or why it left (SC-008 annex A5).
  note(scope: Scope, id: string) {
    const note = this.execute(scope, 'get', {record_id: id}) as ReturnType<typeof shown>;
    const [step] = this.reader(scope).batch({schema_version: 1, steps: [{op: 'get', record_ids: [id]}]}).steps;
    const [{status, ...said}] = step.records as unknown as Array<{status: string} & Record<string, unknown>>;
    return {...note, ...this.fieldsOf(scope.namespace, id), status, ...said, record_id: id};
  }

  private fieldsOf(namespace: string, id: string): NoteFields {
    return {...this.db.prepare(`SELECT ${fieldColumns(this.db).all} FROM records WHERE namespace=? AND id=?`)
      .get(namespace, id)} as NoteFields;
  }

  // What replaced what, oldest first; with `id`, only the chain of corrections that note belongs to. A reason written
  // before annex A5 that repeats a text withdrawn since, in a database older than its ledger, is not given.
  supersessions(namespace: string, id?: string): history.Supersession[] {
    const rows = history.supersessions(this.db, namespace, id);
    if (rows.every(row => row.reason === null)) return rows;
    const {gone, hiddenByLedger} = this.hidden(namespace);
    const read = this.db.prepare('SELECT text FROM records WHERE namespace=? AND id=?');
    const texts = [...new Set([...gone(), ...hiddenByLedger()])].map(name => read.get(namespace, name)?.text ??
      history.textOf(this.db, namespace, name)).filter(text => typeof text === 'string').map(loose);
    return rows.map(row => row.reason !== null && texts.some(text => loose(row.reason!).includes(text)) ? {...row, reason: null} : row);
  }

  // Every version of a note, from the oldest to the one in force: all the pages of the history read (src/reads.ts).
  history(namespace: string, id: string): ShownVersion[] {
    const read = this.reader({principal: '', namespace});
    const versions: ShownVersion[] = [];
    for (let skip: number | null = 0; skip !== null;) {
      const page: ReturnType<Reader['history']> = read.history({record_id: id, skip});
      versions.push(...page.versions);
      skip = page.next;
    }
    return versions;
  }

  // The replaced texts, of any note, that this database still holds and `history` does not give because they were
  // withdrawn. Says so to the operator too.
  withheldVersions(namespace: string): string[] {
    const ids = history.withheld(this.db, namespace, this.withheldTexts(namespace), this.reinstated(namespace).keys());
    ledgers.warnWithheld(this.ledger, ids);
    return ids;
  }

  private withheldTexts(namespace: string): Set<string> {
    const derived = claims.hasClaims(this.db) ? claims.derivedFromWithdrawn(this.db, namespace) : [];
    return new Set([...this.withdrawnInLedger(namespace), ...derived]);
  }

  // What every read and every copy leaves out: see `Hidden` in src/bundle.ts.
  private hidden(namespace: string) {
    return {hiddenByLedger: () => this.hiddenByLedger(namespace),
      gone: () => history.withThoseBefore(this.db, namespace, this.withheldTexts(namespace), this.reinstated(namespace).keys())};
  }

  // Whether a replaced text of this note is there to be withdrawn.
  isHistory(namespace: string, id: string): boolean {
    return history.textOf(this.db, namespace, id) !== undefined;
  }

  // Whether the note is an old version of another, with its text here or left out of the copy it was restored from.
  isReplaced(namespace: string, id: string): boolean {
    return history.isReplaced(this.db, namespace, id);
  }

  // Whether correcting this note would keep its text: not when the ledger says it was withdrawn.
  keepsText(namespace: string, id: string): boolean {
    return !this.withdrawnInLedger(namespace).has(id);
  }

  // How many old versions a withdrawal of these notes takes away besides their own texts: those they replaced, and those
  // of the notes derived from them.
  earlierVersions(namespace: string, notes: string | string[]): {own: number; derived: number} {
    const ids = [notes].flat();
    const held = (names: string[]) => names.filter(name => this.isReplaced(namespace, name));
    const own = new Set(held(this.before(namespace, ids)));
    const below = this.derivedFrom(namespace, ids);
    const derived = held([...new Set([...below, ...this.before(namespace, below)])]);
    return {own: own.size, derived: derived.filter(name => !ids.includes(name) && !own.has(name)).length};
  }

  // What a note that replaces all of these would take away: the ones not kept as history, the notes derived from them
  // and the old versions that go with both. `dependents` is undefined past the traversal bound.
  replacing(namespace: string, ids: string[]): {unkept: string[]; dependents: number | undefined; earlier: number} {
    const unkept = this.unkept(namespace, ids);
    return {unkept, dependents: this.dependents(namespace, ids),
      earlier: this.earlierVersions(namespace, ids).derived + (unkept.length === 0 ? 0 : this.earlierVersions(namespace, unkept).own)};
  }

  // The watermark in force, for a reply that repeats a revocation.
  watermark(namespace: string): string {
    return this.transaction(() => this.currentWatermark(namespace));
  }

  // How many other records a revocation of these would withdraw with them; undefined past the traversal bound.
  dependents(namespace: string, notes: string | string[]): number | undefined {
    if (!claims.hasClaims(this.db)) return 0;
    const below = claims.descendants(this.db, namespace, [notes].flat(), this.traversalBound);
    const version = this.db.prepare('SELECT version FROM records WHERE namespace=? AND id=?');
    return below?.filter(child => version.get(namespace, child)?.version === 1).length;
  }

  // SC-006 annex A6. What this database holds, for a join, while no other program can change it. Writes nothing.
  joining<T>(scope: Scope, use: (side: JoinSide) => T): T {
    this.db.exec('BEGIN');
    try { return use(this.side(scope.namespace)); } finally { this.db.exec('ROLLBACK'); }
  }

  private side(namespace: string): JoinSide {
    this.checkDamage(true);
    this.ledger.marks = undefined;
    return readSide(this.db, this.ledger, namespace, this.hidden(namespace));
  }

  // What joining `from` would do here. Writes nothing.
  joinPlan(scope: Scope, from: JoinSide, answers: JoinAnswers): JoinPlan {
    return this.joining(scope, to => planJoin(from, to, answers));
  }

  // The whole database in a new file, as it is now.
  async copyTo(file: string): Promise<void> {
    try { await backup(this.db, file); } catch (error) { throw new CortexError('UNAVAILABLE', undefined, error); }
  }

  // Whether the file is a sound copy of what this database holds now, in every namespace.
  private isCopy(file: string): boolean {
    const copy = new DatabaseSync(file, {readOnly: true});
    try {
      if (copy.prepare('PRAGMA integrity_check').get()!.integrity_check !== 'ok') return false;
      const tables = this.db.prepare("SELECT name FROM sqlite_schema WHERE type='table'").all().map(row => String(row.name)).filter(name => !INDEXES.test(name));
      return tables.every(table => {
        // The free reasons of before SC-008 annex A5 are looked at again by an open, so they may be fewer here.
        const columns = copy.prepare('SELECT name FROM pragma_table_info(?)').all(table).map(row => `"${row.name}"`)
          .filter(name => name !== '"reason"' || table === 'source_reasons');
        if (columns.length === 0) return true;
        const digest = (db: DatabaseSync) => {
          const hash = createHash('sha256');
          for (const row of db.prepare(`SELECT ${columns.join(',')} FROM ${table} ORDER BY rowid`).iterate()) {
            hash.update(JSON.stringify(Object.values(row)) + '\n');
          }
          return hash.digest('hex');
        };
        return digest(copy) === digest(this.db);
      });
    } finally {
      copy.close();
    }
  }

  // Joins `from` in one transaction: all of it or nothing. `confirmed` is the fingerprint of the summary that a person
  // saw and `copy` a copy of this database made for this join. Both are compared under the write lock.
  join(scope: Scope, from: JoinSide, answers: JoinAnswers, confirmed: string, copy: string): JoinPlan['summary'] {
    const namespace = scope.namespace;
    return this.transaction(() => {
      const {work, summary} = planJoin(from, this.side(namespace), answers);
      if (!canJoin(summary)) throw new CortexError('JOIN_NOT_YET', JOIN_NOT_YET);
      if (summary.fingerprint !== confirmed || !this.isCopy(copy)) throw new CortexError('JOIN_CHANGED', JOIN_CHANGED);
      if (summary.needs_choice > 0) throw new CortexError('JOIN_NEEDS_CHOICE', JOIN_NEEDS_CHOICE);
      const now = new Date().toISOString();
      const why = leaving('other', 'terminal');
      for (const id of [...work.withdraw, ...work.finish]) this.withdrawRecord(namespace, id, why);
      for (const note of work.enter) this.insert(namespace, {...note, version: 1, withdrawn_at: null});
      for (const {note, id, there} of work.versions) {
        if (there) continue;
        this.insert(namespace, note.text === null ? {...note, id, version: 2, withdrawn_at: note.withdrawn_at ?? now} :
          {...note, id, version: 1, withdrawn_at: null});
      }
      // In the order they were replaced in the source, which is the order of the versions.
      for (const {note, id, by, there} of work.versions) {
        const {at, reason_code, via} = note.left!;
        const text = there ? String(this.db.prepare('SELECT text FROM records WHERE namespace=? AND id=?').get(namespace, id)!.text) : note.text;
        history.link(this.db, namespace, id, by, at ?? note.withdrawn_at ?? now);
        if (there) this.unindex(namespace, id, text!);
        if (text !== null) history.keep(this.db, namespace, id, text);
        history.depart(this.db, namespace, id, {how: 'replaced', reason_code, via, at});
        this.ledger.superseded.push({namespace, id, superseded_by: by});
      }
      this.settleDerived(namespace, why);
      const update = this.db.prepare(`UPDATE records SET source_ref=?, observed_at=?, recorded_at=?, kind=?, project=?, entered_via=?,
        principal=? WHERE namespace=? AND id=? AND version=1`);
      for (const {id, note} of work.update) {
        update.run(note.source_ref, note.observed_at, note.recorded_at, note.kind, note.project, note.entered_via, note.principal, namespace, id);
      }
      for (const held of work.questions) control.save(this.db, namespace, held);
      for (const {id, withdrawn} of work.kept) ledgers.recordAnswer(this.db, namespace, id, 'join', withdrawn.map(name => [name, 'kept']));
      const remember = this.db.prepare('INSERT OR REPLACE INTO cortex_meta VALUES(?,?)');
      for (const [choice, answer] of work.answered) remember.run(`join:${choice}`, answer);
      fts.rebuild(this.db, namespace);
      relevance.rebuild(this.db, namespace);
      // The keys before the marks they made: a mark without its key stops every later write.
      if (work.lines.some(line => line.mark !== undefined)) {
        const ring = addKeys(work.keys);
        if (ring.status !== 'ok') throw keyError('WITHDRAWAL_KEY_UNREADABLE');
      }
      this.ledger.pending.push(...work.lines);
      return summary;
    });
  }

  // SC-035: the control questions (src/control.ts) and one write of them, in one transaction.
  controlQuestions(namespace: string): control.Question[] { return control.stored(this.db, namespace); }
  inControls(write: (db: DatabaseSync) => void): void { this.transaction(() => write(this.db)); }

  // SC-025: one idempotent write of the registry of sources. What it is and what it writes is in src/sources.ts.
  inSources(scope: Scope, write: SourceWrite): object {
    return this.transaction(() => {
      // A source is linked to any note that has not left, in force or not.
      const current = () => keptNotes(this.db, scope.namespace, this.hiddenByLedger(scope.namespace));
      const {receipt, replayed} = this.keyed(scope, write.operation, write.key, write.payload,
        () => write.apply(this.db, scope.namespace, current()) as unknown as Receipt);
      if (replayed) write.replayed(this.db, scope.namespace, receipt);
      return receipt;
    });
  }

  // Rebuild one namespace index from the canonical records table; returns the indexed count.
  rebuildIndex(namespace: string): number {
    if (this.readOnly) throw new CortexError('UNAVAILABLE');
    const name = bounded(namespace, 128);
    return this.transaction(() => {
      relevance.rebuild(this.db, name);
      return fts.rebuild(this.db, name);
    });
  }

  close() {
    try {
      this.db.close();
    } finally {
      this.lock?.release();
      this.lock = undefined;
    }
  }

  private transaction<T>(apply: () => T): T {
    // A restore that started after this store was opened is waited for here too, before the
    // write lock is asked for; the remaining window is covered by busy_timeout.
    if (!this.lock && !this.restoring) waitForRestore(this.path, this.waitMs);
    this.db.exec('BEGIN IMMEDIATE');
    this.ledger.pending = [];
    this.ledger.superseded = [];
    this.ledger.marks = undefined;
    this.erased = [];
    this.undone = {unions: new Set(), texts: [], back: new Set(), also: new Set(), aside: new Map()};
    this.made = new Set();
    this.asked = new Set();
    this.goneTexts = new Map();
    this.written = new Map();
    const said = this.ledger.warnings.length;
    this.unsaid = [];
    try {
      const value = apply();
      // SC-025: before `keyReceipts`, which empties the list of what was erased.
      forgetWithdrawnSources(this.db, this.erased);
      const erased = this.erased;
      this.keyReceipts();
      this.recordWithdrawn();
      this.ledger.pending = [];
      ledgers.checkSuperseded(this.ledger);
      // SC-031: their counts leave in the same cut.
      uses.forgetGone(this.path, erased);
      // SC-030: and the proposals made from a text that say what goes, while the text is still in hand.
      forgetProposed(this.path, erased.flatMap(({namespace, id}) => {
        const text = this.goneTexts.get(id)?.text;
        return text === undefined ? [] : [{namespace, held: (other: string) => Store.saysEither(text, other)}];
      }));
      this.db.exec('COMMIT');
      ledgers.recordSuperseded(this.ledger);
      return value;
    } catch (error) {
      try { this.db.exec('ROLLBACK'); } catch { /* the original error is the one to report */ }
      // No union was undone, and none came back.
      for (let at = this.ledger.warnings.length - 1; at >= said; at--) {
        if (['UNION_UNDONE', 'UNION_NOT_CHECKED'].includes(this.ledger.warnings[at].warning)) this.ledger.warnings.splice(at, 1);
      }
      throw error;
    } finally {
      this.ledger.pending = [];
      ledgers.settleAnnounced(this.ledger);
    }
  }

  private writeInProgress(): number[] | undefined {
    return ledgers.writeInProgress(this.ledger);
  }

  // One idempotent write inside the caller's transaction: a known key answers its stored receipt.
  private keyed(scope: Scope, operation: string, key: string, payload: unknown, apply: () => Receipt) {
    const identity = [scope.principal, scope.namespace, operation, key];
    const hash = sha(payload);
    const existing = this.db.prepare(
      'SELECT payload_hash, response FROM receipts WHERE principal=? AND namespace=? AND operation=? AND request_key=?'
    ).get(...identity);
    if (existing) {
      if (!this.samePayload(String(existing.payload_hash), hash)) throw new CortexError('CONFLICT');
      return {receipt: JSON.parse(String(existing.response)) as Receipt, replayed: true};
    }
    const receipt = apply();
    this.db.prepare('INSERT INTO receipts VALUES(?, ?, ?, ?, ?, ?)').run(
      ...identity, hash, JSON.stringify(receipt)
    );
    return {receipt, replayed: false};
  }

  private samePayload(stored: string, hash: string): boolean {
    if (!stored.startsWith('h:')) return stored === hash;
    const keyId = stored.split(':')[1];
    const ring = readKeyring();
    if (ring.status === 'absent') throw keyError('WITHDRAWAL_KEY_MISSING');
    if (ring.status === 'unreadable') throw keyError('WITHDRAWAL_KEY_UNREADABLE');
    const key = ring.keys.get(keyId);
    if (key === undefined) throw keyError('WITHDRAWAL_KEY_CHANGED');
    return keyedHash(keyId, key, hash) === stored;
  }

  // SC-014 rule 7, in the transaction that erases: the `observe` receipt of each erased record, and that of
  // the proposal that saved it (version 1: it created the record), keep the keyed form of their hash. Without
  // a key they stay as they were, and `entry` has already said that no mark was left.
  private keyReceipts() {
    if (this.erased.length + this.unsaid.length === 0) return;
    const ring = readKeyring();
    if (ring.status !== 'ok') return;
    const key = ring.keys.get(ring.current)!;
    // The receipt of a claim holds a hash of its sentence.
    const claim = this.db.prepare(`SELECT rowid, payload_hash FROM receipts WHERE operation='claim_add'
      AND namespace=? AND json_extract(response,'$.record_id')=?`);
    const find = this.db.prepare(`SELECT rowid, payload_hash FROM receipts WHERE operation IN ('observe','accept')
      AND namespace=? AND json_extract(response,'$.record_id') IN (SELECT value FROM json_each(?))
      AND json_extract(response,'$.version')=1`);
    const update = this.db.prepare('UPDATE receipts SET payload_hash=? WHERE rowid=?');
    const keyed = (rows: ReturnType<typeof find.all>) => {
      for (const row of rows) {
        const stored = String(row.payload_hash);
        if (!stored.startsWith('h:')) update.run(keyedHash(ring.current, key, stored), row.rowid as number);
      }
    };
    for (const namespace of new Set(this.erased.map(entry => entry.namespace))) {
      const ids = this.erased.filter(entry => entry.namespace === namespace).map(entry => entry.id);
      keyed(find.all(namespace, JSON.stringify(ids)));
    }
    for (const {namespace, id} of this.unsaid) keyed(claim.all(namespace, id));
    this.erased = [];
    this.unsaid = [];
  }

  private write(scope: Scope, operation: string, key: string, payload: unknown, apply: () => Receipt,
                reply: (receipt: Receipt) => Receipt = receipt => receipt) {
    // `reply` runs inside the transaction, after the ledger has what this write withdraws.
    return this.transaction(() => {
      const {receipt} = this.keyed(scope, operation, key, payload,
        () => this.maintaining(scope.namespace, apply, operation !== 'observe'));
      this.flushWithdrawn();
      return reply(receipt);
    });
  }

  // Runs a write with the relevance index of the namespace kept in step, in the caller's
  // transaction: rebuilt first if something else changed the base, purged of what the write hid.
  private maintaining<T>(namespace: string, apply: () => T, hides = true): T {
    relevance.ensure(this.db, namespace);
    const result = apply();
    if (hides) relevance.purge(this.db, namespace);
    relevance.markSynced(this.db, namespace);
    return result;
  }

  // Adds to the receipt of a write what is no longer current for it, among what somebody declared to rest on `ids` or on
  // what rests on them. The receipt keeps it, so a repeat says the same. Claims that wait to be recomputed count as they
  // will be. `ids` may be filled in by the write.
  private telling(namespace: string, ids: string[], apply: () => Receipt): Receipt {
    const named = this.hiddenByLedger(namespace);
    const before = claims.conditions(this.db, namespace, named, true);
    const receipt = apply();
    // A link to a version before a correction is a declared one too.
    const all = [...ids, ...history.replacedBy(this.db, namespace, ids)];
    return Object.assign(receipt, {rested_on_it: rested(before, claims.conditions(this.db, namespace, named, true), all, receipt.record_id)});
  }

  private flushWithdrawn() {
    this.recordWithdrawn();
    this.ledger.pending = [];
  }

  private observeItem(scope: Scope, item: BatchNote, operation = 'observe', door: Door = 'direct', replaces = item.replacing !== undefined) {
    const {source_ref, observed_at, text, idempotency_key, despite, despiteAside, labels, replacing} = item;
    const held = item.validity;
    // Without kind and project the payload is the one it always was, so that keys used before them still answer.
    const labelled = labels.kind === null && labels.project === null ? [] : [labels.kind, labels.project];
    const create = (): Receipt => {
      this.refuseWithdrawnValues(scope.namespace, held);
      const waits: string[] = [];
      const answer = this.checkWithdrawn(scope.namespace, text, despite, replaces, replacing && waits);
      // SC-017: the text of a note set aside is not stored again without saying so.
      const aside = this.asideWith(scope.namespace, text);
      if (aside.some(id => !despiteAside.includes(id))) throw new CortexError('SET_ASIDE', setAsideDetail(aside));
      const id = this.addNote(scope.namespace, {source_ref, observed_at, text, ...labels, entered_via: door, principal: scope.principal});
      this.keepValidity(scope.namespace, id, held);
      if (replacing) this.written.set(id, {text, despite: new Set(despite), waits});
      ledgers.recordAnswer(this.db, scope.namespace, id, operation, answer);
      return {record_id: id, version: 1, receipt: randomUUID()};
    };
    return [scope, 'observe', idempotency_key, [source_ref, observed_at, text, ...labelled, ...(replacing ? [replacing] : []),
      ...(Object.keys(held).length > 0 ? [held] : [])],
      replacing ? () => this.replaceItem(scope.namespace, replacing, door, create, held) : create] as const;
  }

  // SC-036 and SC-014: a text that was withdrawn is not written as a word of a scope either, neither given nor kept from the
  // notes that are replaced. The word is not repeated.
  private refuseWithdrawnValues(namespace: string, held: validity.Validity) {
    if (validity.words(held).some(word => this.withdrawnBefore(namespace, word).length > 0)) {
      throw new CortexError('INVALID_INPUT', `${validity.WITHDRAWN_WORD}: a key or a value of the scope is a text that was withdrawn. ` +
        'Nothing was written. Give another "scope", or none');
    }
  }

  // The one way a write of this store gives a note its conditions.
  private keepValidity(namespace: string, id: string, held: validity.Validity) {
    this.refuseWithdrawnValues(namespace, held);
    validity.write(this.db, namespace, id, held);
  }

  // Writes a new note, in force and in both indexes, and gives its identifier.
  private addNote(namespace: string, note: Pick<RecordRow, 'source_ref' | 'observed_at' | keyof NoteFields> & {text: string}): string {
    const id = randomUUID();
    const table = fts.ensureIndex(this.db, namespace);
    const rowid = this.insert(namespace, {id, version: 1, ...note, recorded_at: new Date().toISOString(), withdrawn_at: null});
    fts.indexRecord(this.db, table, rowid, note.text);
    relevance.add(this.db, relevance.indexTable(this.db, namespace)!, rowid, id, note.source_ref, note.text);
    return id;
  }

  // The item of a batch that replaces notes. What derives from them is settled with the rest of the batch.
  private replaceItem(namespace: string, {targets, reason_code}: Replacing, door: Door, create: () => Receipt, said: validity.Said): Receipt {
    return this.replace(namespace, this.replaceable(namespace, targets), leaving(reason_code, door), create, said);
  }

  // `after` runs only when this call retires the record, not on a replay.
  private revokeItem(scope: Scope, item: ReturnType<typeof revokeFields>, after: (why: Leaving) => void, door: Door = 'direct') {
    const {record_id: id, expected_version: version, reason, idempotency_key, reason_code} = item;
    const why = leaving(reason_code, door);
    return [scope, 'revoke', idempotency_key, [id, version, reason, ...(reason_code === undefined ? [] : [reason_code])], () => {
      const current = this.db.prepare('SELECT rowid, version FROM records WHERE namespace=? AND id=?').get(scope.namespace, id);
      if (!current) throw new CortexError('NOT_FOUND');
      // A union that this same transaction undid was in force when its author asked for this.
      const undone = this.undone.unions.has(id) && version === 1;
      if (current.version !== version && !undone) throw new CortexError('STALE_VERSION');
      // A corrected note is at version 2, and its replaced text can still be withdrawn.
      if (!this.erasable(scope.namespace, id) && !undone) throw new CortexError('ALREADY_REVOKED');
      this.withdrawRecord(scope.namespace, id, why, true);
      after(why);
      return {record_id: id, version: 2, receipt: randomUUID()};
    }] as const;
  }

  // The notes set aside that hold this text, whatever its spaces, capitals and accents.
  private asideWith(namespace: string, text: string): string[] {
    const aside = claims.setAsideIds(this.db, namespace);
    if (aside.size === 0) return [];
    const near = loose(text);
    const rule = claims.hiddenRow(this.db, this.hiddenByLedger(namespace), true);
    return this.db.prepare(`SELECT id, text FROM records WHERE namespace=? AND id IN (SELECT value FROM json_each(?))
      AND NOT ${rule.sql} ORDER BY recorded_at, id`).all(namespace, JSON.stringify([...aside]), ...rule.bind(namespace))
      .filter(row => loose(String(row.text)) === near).map(row => String(row.id));
  }

  private refuseAside(aside: ReadonlySet<string>, id: string) {
    if (aside.has(id)) {
      throw new CortexError('SET_ASIDE', `the note ${id} is set aside. Nothing was written. Recover it first, or withdraw it`);
    }
  }

  // SC-017: sets a note aside, or recovers it, at the version the person saw. It is not a withdrawal: the note stays as
  // it is and the ledger is not written. Repeating it changes nothing. Without `apply` it only says what would happen.
  // Recovering asks, as storing does, for a text withdrawn since in another note (SC-014 rule 4).
  setAside(scope: Scope, action: AsideReply['action'], input: unknown, apply: boolean, door: Door = 'terminal'): AsideReply {
    const data = object(input);
    const id = bounded(data.record_id, 128);
    const version = integer(data.expected_version, 1, Number.MAX_SAFE_INTEGER);
    const despite = new Set(despiteFrom(data.despite_withdrawal));
    const namespace = scope.namespace;
    this.hiddenByLedger(namespace);
    const asked = (reply: AsideReply) => {
      const held = action === 'recover' && !reply.already && !this.options.skipWithdrawalCheck ?
        this.withdrawnInside(namespace, [...(reply.held_by ? [] : [id]), ...reply.also_affected]) : [];
      const found = [...new Set(held.flatMap(([, gone]) => gone))];
      return {held, found, reply: found.length === 0 ? reply : {...reply, withdrawn_before: this.withdrawnWhen(namespace, found)}};
    };
    if (!apply) {
      this.ledger.marks = undefined;
      return asked(this.aside(namespace, action, id, version)).reply;
    }
    return this.transaction(() => this.maintaining(namespace, () => {
      const {held, found, reply} = asked(this.aside(namespace, action, id, version));
      if (reply.already) return reply;
      if (found.some(gone => !despite.has(gone))) throw new WithdrawnBefore(found, 'this text, or a part of it, was withdrawn before, ' +
        'in another note. Nothing was written and the note is still set aside. To put it back in use anyway, repeat the command ' +
        'adding --despite-withdrawal <record_id> for every record in record_ids');
      for (const [name, gone] of held) {
        ledgers.recordAnswer(this.db, namespace, name, 'recover', gone.map(other => [other, 'despite_withdrawal']));
      }
      if (action === 'recover' && !reply.held_by && this.options.skipWithdrawalCheck) {
        ledgers.recordAnswer(this.db, namespace, id, 'recover', ledgers.skippedCheck(this.ledger, namespace));
      }
      if (action === 'set_aside') {
        this.db.prepare('INSERT INTO set_aside VALUES(?,?,?,?,?)').run(namespace, id, id, door, new Date().toISOString());
      } else {
        this.db.prepare('DELETE FROM set_aside WHERE namespace=? AND root=?').run(namespace, id);
        relevance.rebuild(this.db, namespace);
      }
      return reply;
    }, action === 'set_aside'));
  }

  // What the action comes to, checked against the database as it is now.
  private aside(namespace: string, action: AsideReply['action'], id: string, version: number): AsideReply {
    const rule = claims.hiddenRow(this.db, this.hiddenByLedger(namespace), true);
    const row = this.db.prepare(`SELECT id,version,source_ref,observed_at,recorded_at,text,withdrawn_at,${fieldColumns(this.db).all},
      ${rule.sql} AS hidden FROM records WHERE namespace=? AND id=?`).get(...rule.bind(namespace), namespace, id) as
      (RecordRow & {hidden: number}) | undefined;
    if (!row) throw new CortexError('NOT_FOUND');
    if (row.hidden) throw this.notInForce(namespace, id);
    if (row.version !== version) throw new CortexError('STALE_VERSION');
    const rows = claims.setAside(this.db, namespace);
    const own = rows.some(held => held.id === id && held.root === id);
    const roots = [...new Set(rows.filter(held => held.id === id && held.root !== id).map(held => held.root))];
    if (action === 'recover' && !own && roots.length > 0) {
      throw new CortexError('SET_ASIDE', `this note derives from one that is set aside. Recover that one: record_id ${roots.join(', ')}`);
    }
    const already = action === 'set_aside' ? own : !own;
    // Whose service this changes, one question for both actions: in force by the rule, whatever is set aside, and not held
    // by the setting aside of another note. What is withdrawn, replaced or held elsewhere stays as it is.
    const held = new Set(rows.filter(row => row.root !== id).map(row => row.id));
    const below = action === 'set_aside' ? this.derivedFrom(namespace, [id]) : rows.filter(row => row.root === id).map(row => row.id);
    const changes = already ? [] : this.inForce(namespace, [...new Set([id, ...below])]).filter(name => !held.has(name));
    const {hidden: _, ...record} = row;
    return {action, record_id: id, already, also_affected: changes.filter(name => name !== id),
      also_claims: claims.restingOn(this.db, namespace, changes), record, ...(!already && roots.length > 0 && {held_by: roots})};
  }

  // Those of these notes that the rule of what is served lets through, leaving aside what is set aside (SC-017).
  private inForce(namespace: string, ids: string[]): string[] {
    const rule = claims.hiddenRow(this.db, this.hiddenByLedger(namespace), true);
    const found = new Set(this.db.prepare(`SELECT id FROM records WHERE namespace=? AND id IN (SELECT value FROM json_each(?))
      AND NOT ${rule.sql}`).all(namespace, JSON.stringify(ids), ...rule.bind(namespace)).map(row => String(row.id)));
    return ids.filter(id => found.has(id));
  }

  // The withdrawn texts that each of these notes holds and that nobody has said yes to for it: a note that replaced
  // others is asked for those inside it too (SC-008 annex A6).
  private withdrawnInside(namespace: string, names: string[]): Array<[string, string[]]> {
    const hidden = this.hiddenByLedger(namespace);
    return names.flatMap((name): Array<[string, string[]]> => {
      const text = hidden.has(name) ? undefined : this.textHere(namespace, name);
      if (text === undefined) return [];
      const inside = history.replacedDirectly(this.db, namespace, name).length > 0;
      const answered = this.answeredFor(namespace, name);
      const gone = (inside ? ledgers.within : ledgers.matching)(this.ledger, namespace, text).filter(other => !answered.has(other));
      return gone.length === 0 ? [] : [[name, gone]];
    });
  }

  // The withdrawn records that the person has said yes to for this note; '' for a check skipped by name.
  private answeredFor(namespace: string, id: string): Set<string> {
    return new Set(this.db.prepare('SELECT withdrawn_id FROM withdrawal_overrides WHERE namespace=? AND record_id=?')
      .all(namespace, id).map(row => String(row.withdrawn_id)));
  }

  // The text of a note set aside, for whoever decides about it; undefined for any other note.
  asideText(namespace: string, id: string): string | undefined {
    if (!this.setAsideAmong(namespace, [id]).length) return undefined;
    const rule = claims.hiddenRow(this.db, this.hiddenByLedger(namespace), true);
    const text = this.db.prepare(`SELECT text FROM records WHERE namespace=? AND id=? AND NOT ${rule.sql}`)
      .get(namespace, id, ...rule.bind(namespace))?.text;
    return typeof text === 'string' ? text : undefined;
  }

  setAsideAmong(namespace: string, ids: string[]): string[] {
    const aside = claims.setAsideIds(this.db, namespace);
    return ids.filter(id => aside.has(id));
  }

  // SC-019: how the notes of each card stand. Reads only. A note that the ledger alone has as replaced by another of its own
  // card is current: the change was cut before its end, and sending the order again ends it.
  tidyStandings(namespace: string, cards: string[][]): Array<Map<string, Standing>> {
    const hidden = this.hiddenByLedger(namespace);
    const gone = this.hidden(namespace).gone();
    const {replaced} = this.named(namespace);
    const derived = claims.hasClaims(this.db) ? claims.derivedFromWithdrawn(this.db, namespace) : new Set<string>();
    const aside = claims.setAsideIds(this.db, namespace);
    const read = this.db.prepare('SELECT id, version, withdrawn_at FROM records WHERE namespace=? AND id=?');
    return cards.map(ids => {
      const named = new Set([...hidden].filter(id => !(ids.includes(id) && ids.includes(replaced.get(id) ?? ''))));
      const left = history.departures(this.db, namespace, gone, named);
      return new Map(ids.map((id): [string, Standing] => {
        const row = read.get(namespace, id) as Pick<RecordRow, 'id' | 'version' | 'withdrawn_at'> | undefined;
        if (!row) return [id, 'not_found'];
        const how = left(row).at(-1)?.how;
        return [id, how === 'withdrawn' || derived.has(id) ? 'withdrawn' : how ?? (aside.has(id) ? 'set_aside' : 'current')];
      }));
    });
  }

  // The same for a card that waits or is about to, which is only about notes that every read gives as in force (`currentNotes`
  // in src/reads.ts): not one whose condition is not met, nor the text of an intention. What was applied is undone without
  // asking it, because a note can wait for a condition and be where the card left it.
  tidyInForce(namespace: string, cards: string[][]): Array<Map<string, Standing>> {
    const {replaced} = this.named(namespace);
    const own = new Set(cards.flatMap(ids => ids.filter(id => ids.includes(replaced.get(id) ?? ''))));
    const {lapsed} = claims.conditions(this.db, namespace, new Set([...this.hiddenByLedger(namespace)].filter(id => !own.has(id))));
    return this.tidyStandings(namespace, cards).map(card => new Map([...card].map(([id, how]): [string, Standing] =>
      [id, how !== 'current' ? how : lapsed.has(id) ? 'condition_not_met' : agenda.isIntention(this.db, namespace, id) ? 'agenda' : how])));
  }

  // SC-036: why a yes to this proposed link would not link, if it would not.
  linkRefusal(namespace: string, payload: Record<string, unknown>): CortexError | undefined {
    return linkRefusal(this.db, namespace, new Set(this.hiddenByLedger(namespace)), payload);
  }

  // SC-036: where a note holds and what for, as it may be told. `validity.read` gives it as it is kept, for writes only.
  validityOf(namespace: string, id: string): validity.Validity {
    return this.teller(namespace)(id);
  }

  // `validityOf` for one note after another: the marks and the key are read once, at the first word.
  teller(namespace: string, closed = true): (id: string) => validity.Validity {
    const gone = this.goneWords(namespace, closed);
    return id => validity.unsaid(validity.read(this.db, namespace, id), gone(id));
  }

  // The same for the words that somebody proposes.
  wordsToTell<T extends validity.Validity>(namespace: string, held: T): T {
    return validity.unsaid(held, this.goneWords(namespace)());
  }

  // Whether a word is the text of a withdrawn note; of the note `id`, less those that the person said yes to for it. Without
  // the key it cannot be told: `closed` hides the word, and a copy stops instead, so that none loses it for good.
  private goneWords(namespace: string, closed = true): (id?: string) => validity.Gone {
    let find: ((text: string) => string[]) | undefined;
    return id => {
      let answered: Set<string> | undefined;
      return word => {
        try {
          if (find === undefined) {
            this.ledger.marks = undefined;
            find = ledgers.matcher(this.ledger, namespace);
          }
          const found = find(word);
          if (found.length === 0) return false;
          answered ??= id === undefined ? new Set() : this.answeredFor(namespace, id);
          return found.some(other => !answered!.has(other));
        } catch (error) {
          if (closed && error instanceof CortexError && error.detail?.startsWith('WITHDRAWAL_KEY_')) return true;
          throw error;
        }
      };
    };
  }

  // The notes of a card, whole. Only for ones that `tidyStandings` has as current.
  tidyNotes(namespace: string, ids: string[]): TidyNote[] {
    const read = this.db.prepare(`SELECT id AS record_id, version, text, source_ref, observed_at, recorded_at, ${fieldColumns(this.db).all}
      FROM records WHERE namespace=? AND id=? AND version=1`);
    return ids.map(id => {
      const row = read.get(namespace, id);
      if (!row) throw new CortexError('STALE_VERSION');
      return {...row, ...this.validityOf(namespace, id),
        depend_on_it: this.derivedFrom(namespace, [id]).filter(name => this.erasable(namespace, name)).sort(),
        conclusions: claims.restingOn(this.db, namespace, [id])} as TidyNote;
    });
  }

  // What this database has applied and undone of these cards.
  tidied(scope: Scope, ids: string[]): Map<string, {applied: TidyReceipt; undone: boolean}> {
    const rows = this.db.prepare(`SELECT operation, request_key, response FROM receipts WHERE principal=? AND namespace=?
      AND operation IN ('tidy','tidy_undo') AND request_key IN (SELECT value FROM json_each(?))`)
      .all(scope.principal, scope.namespace, JSON.stringify(ids));
    const undone = new Set(rows.filter(row => row.operation === 'tidy_undo').map(row => row.request_key));
    return new Map(rows.filter(row => row.operation === 'tidy').map(row =>
      [String(row.request_key), {applied: JSON.parse(String(row.response)) as TidyReceipt, undone: undone.has(row.request_key)}]));
  }

  // Applies the answer to one card, once: all of it or nothing. `check` runs in the transaction, before the change: it looks at
  // every note of the card, and what it throws leaves the database as it was. The receipt keeps no text and no hash of one.
  applyTidy(scope: Scope, cardId: string, change: TidyChange, check: () => void, door: Door): TidyReceipt {
    const namespace = scope.namespace;
    const {reason_code, ...rest} = change;
    const {kept, left, answer} = rest;
    return this.write(scope, 'tidy', cardId, [kept, left, answer], () => {
      check();
      const at = new Date().toISOString();
      const receipt = {record_id: kept ?? left[0], version: 1, receipt: randomUUID(), ...rest, at};
      if (kept === null) {
        for (const id of left) this.db.prepare('INSERT INTO set_aside VALUES(?,?,?,?,?)').run(namespace, id, id, door, at);
        return receipt;
      }
      // What derives from a replaced note is withdrawn, and that could not be undone.
      const notes = this.tidyNotes(namespace, left);
      if (notes.some(note => note.depend_on_it.length > 0)) throw new CortexError('HAS_DEPENDENTS');
      this.replace(namespace, notes.map(note => ({id: note.record_id, text: note.text})), leaving(reason_code, door),
        () => ({record_id: kept, version: 1, receipt: receipt.receipt, existing: true}));
      return receipt;
    }) as TidyReceipt;
  }

  // SC-024: writes a union in place of its notes, once: all of it or nothing. `make` runs in the transaction and gives it from the
  // notes as they are there, or throws. A text withdrawn before, whole or inside, is refused: here there is no answer to that.
  applyUnion(scope: Scope, cardId: string, {left, batch_id, position}: Pick<TidyChange, 'left' | 'batch_id' | 'position'>,
      make: () => UnionText, door: Door): TidyReceipt {
    const namespace = scope.namespace;
    return this.write(scope, 'tidy', cardId, ['join', left], () => {
      const {text, source_ref, observed_at, sentences} = make();
      const notes = this.tidyNotes(namespace, left);
      const found = ledgers.within(this.ledger, namespace, text);
      if (found.length > 0) throw new WithdrawnBefore(found, beforeDetail(true));
      const aside = this.asideWith(namespace, text);
      if (aside.length > 0) throw new CortexError('SET_ASIDE', setAsideDetail(aside));
      const [{kind, project, principal}] = notes;
      const {record_id, receipt} = this.replace(namespace, notes.map(note => ({id: note.record_id, text: note.text})), leaving('duplicate', door),
        () => ({record_id: this.addNote(namespace, {source_ref, observed_at, text, kind, project, principal, entered_via: door}), version: 1, receipt: randomUUID()}));
      const insert = this.db.prepare('INSERT INTO union_sentences VALUES(?,?,?,?,?,?)');
      sentences.forEach((copied, i) => insert.run(namespace, record_id, i + 1, copied.record_id, 1, copied.sentence));
      return {record_id, version: 1, receipt, kept: record_id, left, batch_id, position, answer: 'join', at: new Date().toISOString()};
    }) as TidyReceipt;
  }

  // Undoes what `applyTidy` or `applyUnion` did of one card, all of it or nothing: each note that left is in force as it was. Without `apply`
  // it only says what would happen. It never chooses: a note withdrawn since is not brought back, and neither is anything
  // when what stayed is no longer in force.
  undoTidy(scope: Scope, cardId: string, apply: boolean, stopAfter = criteria.limitsFromEnv().stopAfter): TidyUndone {
    const namespace = scope.namespace;
    this.hiddenByLedger(namespace);
    this.ledger.marks = undefined;
    if (!apply) return this.tidyBack(scope, cardId).reply;
    return this.transaction(() => {
      const {reply, applied} = this.tidyBack(scope, cardId);
      if (reply.outcome !== 'would_undo' || !applied) return reply;
      this.maintaining(namespace, () => {
        if (applied.answer === 'join') this.eraseUnion(namespace, applied.kept!);
        if (applied.kept !== null) for (const id of reply.returns) this.comeBack(namespace, id, undefined);
        else if (reply.returns.length > 0) {
          this.db.prepare('DELETE FROM set_aside WHERE namespace=? AND root IN (SELECT value FROM json_each(?))')
            .run(namespace, JSON.stringify(reply.returns));
          relevance.rebuild(this.db, namespace);
        }
        this.keyed(scope, 'tidy_undo', cardId, [cardId], () => ({record_id: applied.record_id, version: 1, receipt: randomUUID()}));
      });
      // SC-029: a criterion that the person goes against stops, in the same step, until they say what to do with it.
      if (applied.criterion !== undefined) {
        this.db.prepare(`UPDATE criteria SET state='paused', changed_at=? WHERE namespace=? AND id=? AND principal=? AND state='active' AND ?-forgiven>=?`)
          .run(new Date().toISOString(), namespace, applied.criterion, scope.principal, this.undoneOf(scope, applied.criterion), stopAfter);
      }
      return {...reply, outcome: 'undone', not_in_use: this.setAsideAmong(namespace, reply.returns)};
    });
  }

  // The union goes and its notes can come back. Nobody withdrew what it said, so no mark is left of it.
  private eraseUnion(namespace: string, id: string) {
    this.undone.unions.add(id);
    this.eraseRecords(namespace, [id], leaving(), () => undefined);
    for (const entry of this.ledger.pending) if (entry.namespace === namespace && entry.id === id) delete entry.mark;
  }

  // SC-029: the criteria of this person, the first approved first, and what each one did.
  criteria(scope: Scope): criteria.Criterion[] {
    return criteria.stored(this.db, scope.namespace, scope.principal);
  }

  criterionUses(scope: Scope): Map<string, criteria.Use[]> {
    return criteria.usesOf(this.db, scope);
  }

  private undoneOf(scope: Scope, id: string): number {
    return this.criterionUses(scope).get(id)?.filter(use => use.undone).length ?? 0;
  }

  // Writes down a criterion that the person has just said yes to; the one it takes the place of ends in the same step. False if it
  // was there already: the same yes again.
  addCriterion(scope: Scope, id: string, rule: criteria.Rule, door: Door, replaces: string | null): boolean {
    const text = criteria.textOf(rule);
    return this.transaction(() => {
      const held = this.criteria(scope);
      if (held.some(one => one.criterion_id === id)) return false;
      if (replaces !== null) this.endCriterion(scope, replaces);
      if (held.some(one => one.state !== 'revoked' && one.criterion_id !== replaces && criteria.sameRule(one.rule, rule))) throw new CortexError('CONFLICT');
      const at = new Date().toISOString();
      criteria.insert(this.db, scope.namespace, {criterion_id: id, principal: scope.principal, text, rule, hash: criteria.sealOf(text, rule),
        state: 'active', via: door, approved_at: at, changed_at: at});
      return true;
    });
  }

  // `active` keeps one that had stopped, and counts from now; `revoked` is for good. Neither undoes anything.
  setCriterion(scope: Scope, id: string, state: 'active' | 'revoked'): void {
    this.transaction(() => {
      if (state === 'revoked') return this.endCriterion(scope, id);
      const held = this.criteria(scope).find(one => one.criterion_id === id);
      if (!held) throw new CortexError('NOT_FOUND');
      if (held.state === 'revoked') throw new CortexError('ALREADY_REVOKED');
      this.db.prepare("UPDATE criteria SET state='active', changed_at=?, forgiven=? WHERE namespace=? AND id=?")
        .run(new Date().toISOString(), this.undoneOf(scope, id), scope.namespace, id);
    });
  }

  private endCriterion(scope: Scope, id: string) {
    const held = this.criteria(scope).find(one => one.criterion_id === id);
    if (!held) throw new CortexError('NOT_FOUND');
    if (held.state === 'revoked') throw new CortexError('ALREADY_REVOKED');
    this.db.prepare("UPDATE criteria SET state='revoked', changed_at=? WHERE namespace=? AND id=?").run(new Date().toISOString(), scope.namespace, id);
  }

  private tidyBack(scope: Scope, cardId: string): {reply: TidyUndone; applied?: TidyReceipt} {
    const namespace = scope.namespace;
    const no = (code: TidyUndone['code']) => ({reply: {outcome: 'not_undone' as const, returns: [], not_in_use: [], code}});
    const held = this.tidied(scope, [cardId]).get(cardId);
    // Restored from a copy, or put back from before: nothing here says what this card did.
    if (!held) return no('NOT_IN_DATABASE');
    const {applied, undone} = held;
    if (undone) return {reply: {outcome: 'already_undone', returns: [], not_in_use: []}};
    const {kept, left, at, answer} = applied;
    const now = this.tidyStandings(namespace, [[...(kept === null ? [] : [kept]), ...left]])[0];
    // SC-024: undoing this union was cut once the ledger said so and before the database did. It is ended here.
    if (answer === 'join' && this.erasable(namespace, kept!) && left.every(id => this.reinstated(namespace).get(id) === kept &&
        history.replacedInto(this.db, namespace, id) === kept)) now.set(kept!, 'current');
    if ([...now.values()].some(standing => standing === 'withdrawn' || standing === 'not_found')) return no('WITHDRAWN');
    // One that the person has recovered is where undoing would leave it.
    const returns = left.filter(id => kept !== null || now.get(id) !== 'current');
    if (this.withdrawnInside(namespace, returns).length > 0) return no('TEXT_WITHDRAWN');
    const own = new Map(claims.setAside(this.db, namespace).filter(row => row.id === row.root).map(row => [row.id, row.at]));
    const there = kept === null ? returns.every(id => now.get(id) === 'set_aside' && own.get(id) === at) :
      now.get(kept) === 'current' && left.every(id => history.replacedInto(this.db, namespace, id) === kept);
    if (!there) return no('CHANGED_SINCE');
    if (kept !== null && !left.every(id => this.isHistory(namespace, id))) return no('NOT_IN_DATABASE');
    // Undoing a union erases it, so nothing may have come to rest on it, nor another note been put in its history.
    if (answer === 'join' && (this.derivedFrom(namespace, [kept!]).length > 0 || claims.restingOn(this.db, namespace, [kept!]).length > 0 ||
        history.replacedDirectly(this.db, namespace, kept!).length !== left.length)) return no('CHANGED_SINCE');
    return {reply: {outcome: 'would_undo', returns, not_in_use: []}, applied};
  }

  // Why a note that is not in force cannot be set aside nor recovered: what became of it and when, never its text.
  private notInForce(namespace: string, id: string): CortexError {
    const {gone, hiddenByLedger} = this.hidden(namespace);
    const row = this.db.prepare('SELECT id, version, withdrawn_at FROM records WHERE namespace=? AND id=?')
      .get(namespace, id) as Pick<RecordRow, 'id' | 'version' | 'withdrawn_at'>;
    const ways = history.departures(this.db, namespace, gone(), hiddenByLedger())(row);
    // Hidden by the rule without a way of its own: withdrawn and not settled yet.
    const {how, at} = ways.at(-1) ?? {how: 'withdrawn', at: null};
    const when = at === null ? 'at a date that is not known' : `on ${at}`;
    return new CortexError('ALREADY_REVOKED', how === 'replaced' ?
      `this note was replaced ${when} by ${history.replacedInto(this.db, namespace, id) ?? 'another'}. It is not in force` :
      `this note was withdrawn ${when}. Its text is gone and it cannot be recovered`);
  }

  // SC-010: one BEGIN IMMEDIATE transaction over the steps above. Readers go on answering while it is
  // applied: the connection was opened with cache_spill=OFF.
  inBatch<T>(scope: Scope, apply: (steps: BatchSteps) => T): T {
    const namespace = scope.namespace;
    this.hiddenByLedger(namespace);
    // The relevance index is brought into step once around the whole batch, not once per item.
    return this.transaction(() => this.maintaining(namespace, () => this.purged(namespace, () => apply({
      observe: item => this.keyed(...this.observeItem(scope, item)),
      retire: item => this.keyed(...this.revokeItem(scope, item, () => {})),
      withdrawnCount: () => {
        const derived = claims.hasClaims(this.db) ? [...claims.derivedFromWithdrawn(this.db, namespace)] : [];
        const all = new Set([...derived, ...this.before(namespace, derived)]);
        return this.ledger.pending.filter(entry => entry.superseded_by === undefined).length + [...all].filter(id => this.erasable(namespace, id)).length;
      },
      settle: code => this.settleDerived(namespace, leaving(code)),
      repeating: () => ({notes: this.repeatingAsked(namespace), detail: beforeDetail(true)}),
      sources: apply => apply(this.db, namespace),
      hidden: ids => {
        const derived = claims.hasClaims(this.db) ? claims.derivedFromWithdrawn(this.db, namespace) : new Set<string>();
        const version = this.db.prepare('SELECT version FROM records WHERE namespace=? AND id=?');
        return new Set(ids.filter(id => derived.has(id) || version.get(namespace, id)?.version !== 1));
      },
      // Called when the batch retires: purged here so that the ledger is still appended after it.
      watermark: () => {
        relevance.purge(this.db, namespace);
        this.flushWithdrawn();
        return this.currentWatermark(namespace);
      },
    })), false));
  }

  // A batch that did not ask for the watermark and took notes out of the current ones.
  private purged<T>(namespace: string, apply: () => T): T {
    const result = apply();
    if (this.ledger.superseded.length + this.ledger.pending.length > 0) relevance.purge(this.db, namespace);
    return result;
  }

  // `place` is for a restore, which knows the order in which its notes were saved.
  private insert(namespace: string, given: Omit<RecordRow, keyof NoteFields> & Partial<NoteFields>, place: number | null = null) {
    const row = {...NO_FIELDS, ...given};
    return this.db.prepare(`
      INSERT INTO records(rowid,namespace,id,version,source_ref,observed_at,recorded_at,text,withdrawn_at,
        kind,project,entered_via,principal)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)
    `).run(place, namespace, row.id, row.version, row.source_ref, row.observed_at,
      row.recorded_at, row.text, row.withdrawn_at, row.kind, row.project, row.entered_via, row.principal).lastInsertRowid;
  }

  private syncLedgers() {
    ledgers.syncLedgers(this.db, this.ledger);
  }

  private recordWithdrawn() {
    ledgers.recordWithdrawn(this.ledger);
  }

  private currentWatermark(namespace: string): string {
    return ledgers.currentWatermark(this.db, this.ledger, namespace);
  }

  private noteHidden(namespace: string) {
    ledgers.noteHidden(this.db, this.ledger, namespace);
  }

  private checkDamage(writing: boolean) {
    ledgers.checkDamage(this.ledger, writing);
  }

  // Every read and every write asks here which ids the ledger hides (SC-014 rule 8).
  private hiddenByLedger(namespace: string): Set<string> {
    this.checkDamage(false);
    return ledgers.hiddenByLedger(this.db, this.ledger, namespace, () => this.writeInProgress());
  }

  // The ids the ledger names as withdrawn, not only as replaced by a correction.
  private withdrawnInLedger(namespace: string): Set<string> {
    return this.named(namespace).withdrawn;
  }

  private named(namespace: string): ledgers.Named {
    ledgers.checkDamage(this.ledger, false);
    return ledgers.namedNow(this.ledger, namespace, () => this.writeInProgress());
  }

  // SC-008 annex A6: the notes that came back from a union, and from which one, as the ledger says. This database may
  // still have them as replaced: a withdrawal cut before its end, or a file from before it.
  private reinstated(namespace: string): Map<string, string> {
    return this.named(namespace).reinstated;
  }

  // What these notes replaced and is still of them.
  private before(namespace: string, ids: string[]): string[] {
    return history.replacedBy(this.db, namespace, ids, this.reinstated(namespace).keys());
  }

  // SC-014 rules 4 and 6, before a text is stored: stops at a withdrawn one unless every record that held
  // it was named, or the check was skipped by name. Returns what there is to record about the answer.
  // A note that replaces others is asked for a withdrawn text inside it too (SC-008 annex A6).
  // `waits` takes, instead of stopping, those whose withdrawal has not ended here: a batch that was cut, and is sent again,
  // may be the one that ends it. `repeatingAsked` answers for them.
  private checkWithdrawn(namespace: string, text: string, despite: string[], inside = false, waits?: string[]): Array<[string, string]> {
    if (this.options.skipWithdrawalCheck) return ledgers.skippedCheck(this.ledger, namespace);
    const found = (inside ? ledgers.within : ledgers.matching)(this.ledger, namespace, text);
    const named = new Set(despite);
    // Not ended: its text is still here, or the note is not, as the one that such a batch wrote and withdrew.
    const known = this.db.prepare('SELECT 1 FROM records WHERE namespace=? AND id=?');
    if (found.some(id => !named.has(id))) {
      if (waits === undefined || found.some(id => !named.has(id) && known.get(namespace, id) && !this.erasable(namespace, id))) {
        throw new WithdrawnBefore(found, beforeDetail(inside));
      }
      waits.push(...found);
    }
    return found.filter(id => named.has(id)).map(id => [id, 'despite_withdrawal']);
  }

  // Annex A6: a batch has no order, so a note that it writes in place of others is asked for the texts that it withdraws too,
  // once it is known which of those notes stay. An answer given for one of them is kept.
  private repeatingAsked(namespace: string): Array<{record_id: string; withdrawn: string[]}> {
    if (this.options.skipWithdrawalCheck || this.written.size === 0) return [];
    const texts = [...this.goneTexts].map(([id, {text, after}]) => ({id, after, words: asWords(text)}));
    const version = this.db.prepare('SELECT version FROM records WHERE namespace=? AND id=?');
    return [...this.written].flatMap(([record_id, {text, despite, waits}]) => {
      if (version.get(namespace, record_id)?.version !== 1) return [];
      const words = asWords(text);
      // What this note replaced, and what derives from that: a text that goes only for them was said yes to with it.
      const targets = history.replacedDirectly(this.db, namespace, record_id);
      const from = [...targets, ...this.before(namespace, targets)];
      const own = new Set([...from, ...this.derivedFrom(namespace, from)]);
      const gone = texts.filter(({after, words: other}) => (after === undefined || !own.has(after)) && says(words, other));
      const found = [...new Set([...waits, ...gone.map(({id}) => id)])];
      if (found.some(id => !despite.has(id))) return [{record_id, withdrawn: found}];
      ledgers.recordAnswer(this.db, namespace, record_id, 'observe', found.map(id => [id, 'despite_withdrawal']));
      return [];
    });
  }

  // SC-007 A5 rules 10 and 11. Before anything is written: a ledger that was there before this restore
  // opened the database, read whole, that reaches the watermark of the operator and the one the bundle
  // carries. Returns what any ledger file says of each note. There is no way to skip it.
  private gate(namespace: string, carried: string | undefined): ledgers.Named {
    const present = this.ledger.before.filter(file => ledgers.onDisk(file));
    if (present.length === 0) throw gateError('WITHDRAWAL_LEDGER_MISSING');
    const all = ledgers.ledgerPaths(this.path).filter(file => ledgers.onDisk(file));
    const read = new Map([...new Set([...present, ...all])].map(file => [file, ledgers.ledgerIds(this.ledger, file, namespace)]));
    const required = process.env.CORTEX_WITHDRAWAL_WATERMARK;
    if (!required) throw gateError('WITHDRAWAL_WATERMARK_MISSING');
    if (!WATERMARK.test(required)) throw gateError('WITHDRAWAL_WATERMARK_INVALID');
    const marks = carried === undefined ? [required] : [required, carried];
    if (!present.some(file => marks.every(mark => reaches(read.get(file)!, mark)))) {
      throw gateError('WITHDRAWAL_LEDGER_STALE');
    }
    return ledgers.ledgerNames(this.ledger, [...read.keys()], namespace);
  }

  // SC-006 revocation: the text is erased and unindexed in the caller's transaction, and so is that of every note
  // it replaced. The note itself goes first to the ledger: a line of it hides those before it (src/history.ts).
  // SC-008 annex A6: a union that joined it with others may repeat its text, so it goes too, and so does what replaced it
  // later. The others that were joined wait for the end of the transaction, which may still withdraw them: `settleDerived`
  // brings them back. `asked`: someone asked for it, or for what leads to it; not so what goes only because a note was replaced.
  private withdrawRecord(namespace: string, id: string, why = leaving(), asked = true) {
    const {own, unions, back} = this.leavingWith(namespace, id, asked ? undefined : this.joinedWithSource(namespace, id));
    if (asked) for (const name of [...own, ...unions]) this.asked.add(name);
    for (const name of own) {
      const text = this.textHere(namespace, name);
      if (text !== undefined) this.undone.texts.push(text);
    }
    for (const name of unions) this.undone.unions.add(name);
    // Before they are erased, which forgets that they were set aside: each union keeps its own.
    for (const [union, held] of this.asideAmongUnions(namespace, unions)) this.undone.aside.set(union, held);
    for (const name of back) this.undone.back.add(name);
    // The unions first: whatever cuts the line of the ledger short, none is served once it names the note.
    this.eraseRecords(namespace, [...unions, ...own], why, () => asked ? undefined : id);
  }

  // What a withdrawal of this note takes with it, and which notes come back or would.
  private leavingWith(namespace: string, id: string, spared?: string): history.Undone & {own: string[]} {
    const {unions, back} = history.unionsOver(this.db, namespace, id, spared);
    const own = [id, ...this.before(namespace, [id])];
    // Asked for the union itself after a withdrawal that did not end: the ledger already says which ones come back.
    const pending = [...this.reinstated(namespace)].filter(([name, from]) => own.includes(from) &&
      history.replacedInto(this.db, namespace, name) === from);
    const cut = new Set(pending.map(([, from]) => from));
    return {own: own.filter(name => !cut.has(name)), unions: [...cut, ...unions], back: [...back, ...pending.map(([name]) => name)]};
  }

  // How each of these unions was set aside, of those that were.
  private asideAmongUnions(namespace: string, unions: string[]): Map<string, AsideAs> {
    if (unions.length === 0) return new Map();
    return new Map(claims.setAside(this.db, namespace).filter(row => row.id === row.root && unions.includes(row.id))
      .map(({id, via, at}) => [id, {via, at}]));
  }

  // What a note that comes back was set aside as: a union that joined it, at once or later, was.
  private asideAbove(namespace: string, id: string, aside: ReadonlyMap<string, AsideAs>): AsideAs | undefined {
    for (let by = history.replacedInto(this.db, namespace, id); by !== undefined; by = history.replacedInto(this.db, namespace, by)) {
      const held = aside.get(by);
      if (held) return held;
    }
    return undefined;
  }

  // The note of this transaction that replaced both a later version of this one and a note that this one derives from.
  private joinedWithSource(namespace: string, id: string): string | undefined {
    if (this.made.size === 0) return undefined;
    let by = history.replacedInto(this.db, namespace, id);
    while (by !== undefined && !this.made.has(by)) by = history.replacedInto(this.db, namespace, by);
    return by !== undefined && this.derivedFrom(namespace, history.replacedDirectly(this.db, namespace, by)).includes(id) ? by : undefined;
  }

  // The text of a note, in force or replaced, if this database has it.
  private textHere(namespace: string, id: string): string | undefined {
    const text = this.db.prepare('SELECT text FROM records WHERE namespace=? AND id=?').get(namespace, id)?.text;
    return typeof text === 'string' ? text : history.textOf(this.db, namespace, id);
  }

  // Annex A6: whether a note that was in a union may be served again. Not if it repeats, whole, a text that is leaving, or
  // one that was withdrawn while it was history, unless the person said yes to that; nor if it derives from a withdrawn note.
  private mayComeBack(namespace: string, id: string, text: string, leavingTexts: string[], unions: ReadonlySet<string>): boolean {
    if (leavingTexts.some(gone => repeats(text, gone))) return false;
    if (claims.hasClaims(this.db) && claims.derivedFromWithdrawn(this.db, namespace).has(id)) return false;
    const answered = this.answeredFor(namespace, id);
    if (answered.has('')) return true;
    try {
      return ledgers.matching(this.ledger, namespace, text).every(name => answered.has(name) || unions.has(name));
    } catch (error) {
      // Without the key it cannot be asked, and a withdrawal is never held back for want of it (SC-014 rule 1).
      if (error instanceof CortexError && error.detail?.startsWith('WITHDRAWAL_KEY_')) return true;
      throw error;
    }
  }

  // Annex A6, for the view: what withdrawing this note would do to the unions it is in. Reads only.
  // `returns` come back, `also_withdrawn` repeat a text that leaves or was withdrawn, `text_not_here` were left out of the copy
  // that was restored, and `shares_a_sentence` are those that come back and say a sentence of the withdrawn note too.
  undoing(namespace: string, id: string): {undone: string[]; returns: string[]; also_withdrawn: string[]; text_not_here: string[];
      shares_a_sentence: string[]; set_aside: string[]} {
    this.ledger.marks = undefined;
    const {own, unions, back} = this.leavingWith(namespace, id);
    const told = {undone: unions, returns: [] as string[], also_withdrawn: [] as string[], text_not_here: [] as string[], shares_a_sentence: [] as string[],
      set_aside: [] as string[]};
    const texts = own.map(name => this.textHere(namespace, name)).filter(text => text !== undefined);
    // One that goes takes its own text with it, which another may repeat.
    const waiting = back.filter(name => this.erasable(namespace, name));
    for (let again = true; again;) {
      again = false;
      for (const name of waiting) {
        const text = this.textHere(namespace, name);
        if (text === undefined || told.also_withdrawn.includes(name) || this.mayComeBack(namespace, name, text, texts, new Set(unions))) continue;
        told.also_withdrawn.push(name);
        texts.push(text, ...this.before(namespace, [name]).map(old => this.textHere(namespace, old)).filter(old => old !== undefined));
        again = true;
      }
    }
    const aside = this.asideAmongUnions(namespace, unions);
    const held = new Set([...claims.setAsideIds(this.db, namespace), ...uncheckedUnions(this.db, namespace)]);
    for (const name of waiting) {
      if (told.also_withdrawn.includes(name)) continue;
      const text = this.textHere(namespace, name);
      if (text !== undefined && (held.has(name) || this.asideAbove(namespace, name, aside))) told.set_aside.push(name);
      (text === undefined ? told.text_not_here : told.returns).push(name);
      if (text !== undefined) told.also_withdrawn.push(...this.repeating(namespace, name, texts));
      if (text !== undefined && texts.some(gone => sentences(gone).some(sentence => repeats(text, sentence)))) told.shares_a_sentence.push(name);
    }
    return told;
  }

  // The old versions of a note that comes back which repeat a text that leaves: they go, with those before them.
  private repeating(namespace: string, id: string, texts: string[]): string[] {
    const found = this.before(namespace, [id]).filter(old => {
      const text = history.textOf(this.db, namespace, old);
      return text !== undefined && texts.some(gone => repeats(text, gone));
    });
    return [...new Set([...found, ...this.before(namespace, found)])].filter(old => this.erasable(namespace, old));
  }

  // Whether two or more notes were joined into this one.
  isUnion(namespace: string, id: string): boolean {
    return history.isUnion(this.db, namespace, id);
  }

  // Annex A6, at the end of a withdrawal: the notes that were joined with a withdrawn one are in force again as they were.
  // Answers whether it had to withdraw any instead.
  private returnJoined(namespace: string, why: Leaving): boolean {
    const {unions, texts, back, also} = this.undone;
    const waiting = () => [...back].filter(id => this.erasable(namespace, id));
    for (let again = true, any = false;; any = true) {
      again = false;
      for (const id of waiting()) {
        const text = this.textHere(namespace, id);
        if (text === undefined || this.mayComeBack(namespace, id, text, texts, unions)) continue;
        for (const name of [id, ...this.before(namespace, [id])]) if (this.erasable(namespace, name)) also.add(name);
        this.withdrawRecord(namespace, id, why, this.asked.size > 0);
        again = true;
      }
      if (again) continue;
      const ids = waiting();
      for (const id of ids) {
        if (!this.isHistory(namespace, id)) continue;
        const old = this.repeating(namespace, id, texts);
        // With nothing asked for, they go with the unions that they repeat, after the same record.
        const after = this.asked.size > 0 ? undefined : [...unions].map(union => this.goneTexts.get(union)?.after).find(Boolean);
        this.eraseRecords(namespace, old, why, () => after);
        for (const name of old) also.add(name);
      }
      if (ids.length > 0) relevance.purge(this.db, namespace);
      // Asked before any of them comes back, which takes its link away.
      const aside = new Map(ids.map(id => [id, this.asideAbove(namespace, id, this.undone.aside)]));
      const marked = uncheckedUnions(this.db, namespace);
      for (const id of ids) this.comeBack(namespace, id, aside.get(id));
      if (unions.size > 0) {
        const back = ids.filter(id => !this.isReplaced(namespace, id));
        const joined = back.filter(id => aside.get(id));
        const unchecked = back.filter(id => marked.has(id) && !aside.get(id));
        const derived = this.setAsideAmong(namespace, back).filter(id => !aside.get(id) && !unchecked.includes(id));
        this.sayUndone(back, joined, derived, unchecked, [...unions], [...also]);
      }
      this.undone = {unions: new Set(), texts: [], back: new Set(), also: new Set(), aside: new Map()};
      return any;
    }
  }

  private comeBack(namespace: string, id: string, aside: AsideAs | undefined) {
    const from = history.replacedInto(this.db, namespace, id)!;
    const list = [this.ledger.superseded, this.ledger.pending].find(entries => entries.some(entry => entry.namespace === namespace &&
      entry.id === id && entry.superseded_by === from));
    // Joined in this same transaction, the ledger never says it left.
    if (list) list.splice(list.findIndex(entry => entry.namespace === namespace && entry.id === id), 1);
    else if (this.reinstated(namespace).get(id) !== from) this.ledger.pending.push({namespace, id, reinstated_from: from});
    const text = history.textOf(this.db, namespace, id);
    // Its text did not come in the copy: it stays as replaced here, and a copy that has it gives it back.
    if (text === undefined) return;
    const mark = this.undone.unions.size === 0 ? undefined : ledgers.entry(this.db, this.ledger, namespace, id).mark;
    // A union that said the very same leaves no mark: it would be taken for a withdrawal of the text that comes back.
    for (const entry of this.ledger.pending) if (this.undone.unions.has(entry.id) && entry.mark === mark) delete entry.mark;
    // For the same reason it does not stop a note of this batch that says it.
    for (const union of this.undone.unions) {
      if (normalise(this.goneTexts.get(union)?.text ?? '') === normalise(text)) this.goneTexts.delete(union);
    }
    history.comeBack(this.db, namespace, id, text);
    // SC-024: a union restored without its sentences, or with others, is served once the person has looked at it, not before.
    if (uncheckedUnions(this.db, namespace).has(id)) {
      clearUnchecked(this.db, namespace, id);
      aside ??= {via: 'unknown', at: new Date().toISOString()};
      this.ledger.warnings.push({warning: 'UNION_NOT_CHECKED', record_ids: [id], detail: 'a note that joined others is back, set aside: the copy it was ' +
        'restored from did not say, or said wrongly, which note each of its sentences comes from. Read it and, if it is right, ' +
        'run cortex recover <scope.json> <database> <record_id> --version 1'});
    }
    // SC-017: what the person set aside as a union does not come back into use by undoing it.
    if (aside) this.db.prepare('INSERT INTO set_aside VALUES(?,?,?,?,?)').run(namespace, id, id, aside.via, aside.at);
    const {rowid, source_ref} = this.db.prepare('SELECT rowid, source_ref FROM records WHERE namespace=? AND id=?').get(namespace, id)!;
    fts.indexRecord(this.db, fts.ensureIndex(this.db, namespace), rowid as number, text);
    if (!aside) relevance.add(this.db, relevance.indexTable(this.db, namespace)!, rowid as number, id, String(source_ref), text);
  }

  // `aside` come back set aside as their union was; `derived`, not served because what they derive from is set aside; `unchecked`, set aside
  // because nobody has looked at them since a copy that did not say where their sentences come from.
  private sayUndone(record_ids: string[], aside: string[], derived: string[], unchecked: string[], unions: string[], also: string[]) {
    const held = (derived.length === 0 ? '' : `. ${derived.length} of them derive from a note that is set aside and are not used ` +
      `until it is recovered (${derived.join(', ')})`) + (unchecked.length === 0 ? '' : `. ${unchecked.length} of them are set aside until ` +
      `they are looked at (${unchecked.join(', ')})`);
    const all = derived.length + unchecked.length === 0;
    const back = aside.length === 0 ? (all ? 'in force again (record_ids)' : 'back (record_ids)') :
      aside.length === record_ids.length ? 'back, set aside as the note that joined them was (record_ids)' :
      `back (record_ids); ${aside.length} of them are set aside as the note that joined them was (${aside.join(', ')})` +
        (all ? ' and the rest are in force' : '');
    this.ledger.warnings.push({warning: 'UNION_UNDONE', record_ids, withdrawn_ids: [...unions, ...also],
      detail: `a withdrawn note had been joined with others: ${unions.length} note(s) that replaced them were withdrawn with it, and ` +
        `${record_ids.length} of the others are ${back}` + held + (also.length === 0 ? '' :
        `. ${also.length} more that repeat a withdrawn text, or go with one that does, were withdrawn too`) + '. withdrawn_ids names all that went'});
  }

  // Every text that is withdrawn leaves through here, and `repeatingAsked` is told of it: `after` answers for `goneTexts`.
  private eraseRecords(namespace: string, names: string[], why: Leaving, after: (name: string) => string | undefined) {
    for (const name of names) {
      if (!this.erasable(namespace, name)) continue;
      const text = this.textHere(namespace, name);
      if (text !== undefined) this.goneTexts.set(name, {text, after: after(name)});
      this.ledger.pending.push(ledgers.entry(this.db, this.ledger, namespace, name));
      const replaced = history.textOf(this.db, namespace, name);
      const at = this.hideRecord(namespace, name, replaced);
      if (replaced !== undefined) history.erase(this.db, namespace, name);
      history.depart(this.db, namespace, name, {how: 'withdrawn', ...why, at});
      for (const id of claims.forgetStatements(this.db, namespace, name)) this.unsaid.push({namespace, id});
      this.erased.push({namespace, id: name});
    }
  }

  // Whether there is something of the note to withdraw: its own text, the one a correction replaced, or an old version
  // whose text was left out of the copy this database was restored from, so that no other copy brings it back.
  private erasable(namespace: string, id: string): boolean {
    return this.db.prepare('SELECT version FROM records WHERE namespace=? AND id=?').get(namespace, id)?.version === 1 ||
      this.isReplaced(namespace, id);
  }

  // Before a text leaves its record: nothing that a search or a reason of a correction would find is left of it.
  private unindex(namespace: string, id: string, replaced?: string) {
    const row = this.db.prepare('SELECT rowid, version, text FROM records WHERE namespace=? AND id=?').get(namespace, id)!;
    this.forgetInReasons(namespace, row.text ?? replaced);
    if (row.version === 1) fts.unindexRecord(this.db, fts.ensureIndex(this.db, namespace), row.rowid as number);
  }

  // Leaves the record as every read shows a withdrawn one: without text and out of the index.
  private hideRecord(namespace: string, id: string, replaced?: string): string {
    this.unindex(namespace, id, replaced);
    const at = new Date().toISOString();
    this.db.prepare(`
      UPDATE records SET version=2, text=NULL, withdrawn_at=? WHERE namespace=? AND id=?
    `).run(at, namespace, id);
    return at;
  }

  // The notes derived from these, at any depth. Reads only.
  private derivedFrom(namespace: string, ids: string[]): string[] {
    return claims.hasClaims(this.db) ? claims.descendants(this.db, namespace, ids, Infinity)! : [];
  }

  // No reason of a correction keeps a copy of a text that no read gives any more.
  private forgetInReasons(namespace: string, text: unknown) {
    const reasons = this.db.prepare('SELECT old_id, reason FROM supersessions WHERE namespace=? AND reason IS NOT NULL').all(namespace);
    if (reasons.length === 0 || typeof text !== 'string') return;
    const gone = loose(text);
    const forget = this.db.prepare('UPDATE supersessions SET reason=NULL WHERE namespace=? AND old_id=?');
    for (const row of reasons) if (loose(String(row.reason)).includes(gone)) forget.run(namespace, String(row.old_id));
  }

  // SC-008 annex A5, once per database: the free reasons that corrections kept before it. One that repeats a withdrawn
  // text is erased, by the marks of the ledger; without a key to compare with, the next open tries again. One with too
  // many places to cut would take minutes: it is erased without comparing.
  // Comparing a long reason takes long, so it is done before the write lock is taken: the others can write meanwhile, and
  // a withdrawal made meanwhile looks at the reasons itself (`forgetInReasons`).
  private forgetOldReasons() {
    const pending = () => this.db.prepare("SELECT 1 FROM supersessions WHERE reason IS NOT NULL LIMIT 1").get() !== undefined &&
      this.db.prepare("SELECT 1 FROM cortex_meta WHERE key='reasons_checked'").get() === undefined;
    const reasons = () => this.db.prepare('SELECT namespace, old_id, reason FROM supersessions WHERE reason IS NOT NULL ORDER BY namespace')
      .all() as Array<{namespace: string; old_id: string; reason: string}>;
    const compared = new Map<string, boolean>();
    const repeats = ({namespace, reason}: {namespace: string; reason: string}) => {
      const key = JSON.stringify([namespace, reason]);
      const known = compared.get(key) ?? ledgers.repeatsWithdrawn(this.ledger, namespace, reason, MAX_REASON_CUTS);
      compared.set(key, known);
      return known;
    };
    if (!pending()) return;
    try {
      reasons().forEach(repeats);
      this.transaction(() => {
        if (!pending()) return;
        const forget = this.db.prepare('UPDATE supersessions SET reason=NULL WHERE namespace=? AND old_id=?');
        // Only a reason written since is compared here.
        for (const row of reasons()) if (repeats(row)) forget.run(row.namespace, row.old_id);
        this.db.exec("INSERT INTO cortex_meta VALUES('reasons_checked', '1')");
      });
    } catch (error) {
      // A damaged ledger or a missing key is for the commands that need them to say.
      if (!(error instanceof CortexError && error.detail?.startsWith('WITHDRAWAL_'))) throw error;
    }
  }

  // SC-007 annex A7, once per database: the receipts of the sentences that were erased when it was brought up to date
  // (src/schema.ts), which has no key at hand. Without a key the next open tries again.
  private keyOldStatements() {
    const erased = () => this.db.prepare("SELECT 1 FROM cortex_meta WHERE key='statements_keyed'").get() !== undefined ? [] :
      this.db.prepare("SELECT namespace, id FROM claims WHERE statement=''").all() as Array<{namespace: string; id: string}>;
    if (erased().length === 0 || readKeyring().status !== 'ok') return;
    this.transaction(() => {
      this.unsaid = erased();
      if (this.unsaid.length > 0) this.db.exec("INSERT INTO cortex_meta VALUES('statements_keyed', '1')");
    });
  }

  // Rule 5 at recomputation: whatever still derives from a withdrawn source, past the bound of the
  // withdrawal itself or through a plain revoke, is withdrawn now. Runs inside the caller's transaction.
  // The notes that an undone union had joined come back here, and one that cannot is withdrawn, with what derives from it.
  private settleDerived(namespace: string, why = leaving()) {
    do {
      // What derives from a note that was asked for goes first: it undoes a union of this transaction as it would in the next one.
      for (let size = -1; this.made.size > 0 && size !== this.asked.size;) {
        size = this.asked.size;
        for (const id of this.derivedFrom(namespace, [...this.asked])) {
          if (this.erasable(namespace, id)) this.withdrawRecord(namespace, id, why, true);
        }
      }
      for (const id of claims.hasClaims(this.db) ? claims.derivedFromWithdrawn(this.db, namespace) : []) {
        if (this.erasable(namespace, id)) this.withdrawRecord(namespace, id, why, false);
      }
      // SC-017: a database restored from a copy keeps no claim; what it holds as derived from a note set aside goes with it.
      for (const row of this.db.prepare(`SELECT s.id FROM set_aside s JOIN records o ON o.namespace=s.namespace AND o.id=s.root
        WHERE s.namespace=? AND s.id<>s.root AND o.version<>1`).all(namespace)) {
        if (this.erasable(namespace, String(row.id))) this.withdrawRecord(namespace, String(row.id), why, false);
      }
    } while (this.returnJoined(namespace, why));
  }

  // Size of the export without writing it, so it can be asked after every save. Reads only.
  backupStatus(scope: Scope): BackupStatus {
    return backupStatus(this.db, this.ledger, scope.namespace, this.hidden(scope.namespace));
  }

  private recompute(namespace: string): number {
    return this.transaction(() => this.maintaining(namespace, () => {
      this.settleDerived(namespace);
      return claims.recomputePending(this.db, namespace);
    }));
  }

  private claimRefs(namespace: string, value: unknown, kind: claims.Ref['kind']): claims.Ref[] {
    if (value === undefined) return [];
    if (!Array.isArray(value) || value.length > claims.MAX_REFS) throw new CortexError('INVALID_INPUT');
    return value.map(item => {
      const ref = object(item);
      const record_id = bounded(ref.record_id, 128);
      const row = this.db.prepare('SELECT version FROM records WHERE namespace=? AND id=?').get(namespace, record_id);
      if (!row) throw new CortexError('NOT_FOUND');
      if (row.version !== 1 || this.hiddenByLedger(namespace).has(record_id)) throw new CortexError('ALREADY_REVOKED');
      this.refuseAside(claims.setAsideIds(this.db, namespace), record_id);
      if (agenda.isIntention(this.db, namespace, record_id)) throw new CortexError('INVALID_INPUT', 'an intention of the agenda is not evidence');
      return {
        record_id, kind,
        group_id: ref.group === undefined ? null : bounded(ref.group, 128),
        derived_from: ref.derived_from === undefined ? null : bounded(ref.derived_from, 128),
      };
    });
  }

  private claimRow(namespace: string, id: string) {
    const row = this.db.prepare('SELECT threshold FROM claims WHERE namespace=? AND id=?').get(namespace, id);
    if (!row) throw new CortexError('NOT_FOUND');
    return Number(row.threshold);
  }

  private claimCommand(scope: Scope, operation: Command, data: Dict) {
    const namespace = scope.namespace;
    // A base written before the slice has no claim tables: reads see no claims, nothing is created.
    if (this.readOnly && operation !== 'claim_view') throw new CortexError('UNAVAILABLE');
    switch (operation) {
      case 'claim_view': {
        const id = bounded(data.claim_id, 128);
        const which = bounded(data.view, 32);
        if (!['status', 'context', 'explanation', 'citations'].includes(which)) throw new CortexError('INVALID_INPUT');
        const served = claims.hasClaims(this.db) ? claims.view(this.db, namespace, id, which, this.hiddenByLedger(namespace)) : undefined;
        if (!served) throw new CortexError('NOT_FOUND');
        return served;
      }
      case 'claim_add': {
        const statement = bounded(data.statement, 4096);
        const threshold = data.threshold === undefined ? 1 : integer(data.threshold, 1, claims.MAX_THRESHOLD);
        const key = bounded(data.idempotency_key, 256);
        const from = data.statement_from === undefined ? [] : data.statement_from;
        if (!Array.isArray(from) || from.length > claims.MAX_REFS) throw new CortexError('INVALID_INPUT');
        const sources = from.map(value => bounded(value, 128));
        const payload = [statement, threshold, data.support ?? null, data.contradiction ?? null, sources];
        return this.write(scope, operation, key, payload, () => {
          const refs = [...this.claimRefs(namespace, data.support, 'support'),
            ...this.claimRefs(namespace, data.contradiction, 'contradiction')];
          const names = new Set(refs.map(ref => ref.record_id));
          // One role per source, and a declared origin must be a source of the same claim.
          if (names.size !== refs.length ||
              refs.some(ref => ref.derived_from !== null && (ref.derived_from === ref.record_id || !names.has(ref.derived_from)))) {
            throw new CortexError('INVALID_INPUT');
          }
          // The conclusion text is derived from a source when the operator says so, or when it is that
          // source's text (exact comparison; nothing is inferred). Recorded now: a withdrawal erases the text.
          const derived = new Set(sources);
          const withdrawn = this.withdrawnInLedger(namespace);
          for (const record of derived) {
            if (!this.db.prepare('SELECT 1 FROM records WHERE namespace=? AND id=?').get(namespace, record)) throw new CortexError('NOT_FOUND');
            // Withdrawn already, no withdrawal to come would erase the sentence. One that was only corrected still can be.
            if (!this.erasable(namespace, record) || withdrawn.has(record)) throw new CortexError('ALREADY_REVOKED');
          }
          // Compared in JS: SQLite folds only ASCII case and trims only ASCII blanks. Sources already
          // derived from a withdrawn one are not valid sources.
          const fold = (value: string) => value.normalize('NFC').trim().toLowerCase();
          const wanted = fold(statement);
          const hidden = claims.hasClaims(this.db) ? claims.derivedFromWithdrawn(this.db, namespace) : new Set<string>();
          // A record the ledger alone hides still counts: a statement that repeats it is withheld.
          for (const row of this.db.prepare('SELECT id, text FROM records WHERE namespace=? AND version=1').iterate(namespace)) {
            if (!hidden.has(String(row.id)) && fold(String(row.text)) === wanted) derived.add(String(row.id));
          }
          const count = this.db.prepare('SELECT COUNT(*) AS n FROM claims WHERE namespace=?').get(namespace)!;
          if (Number(count.n) >= claims.MAX_CLAIMS) throw new CortexError('LIMIT_EXCEEDED');
          const id = randomUUID();
          this.db.prepare('INSERT INTO claims VALUES(?,?,?,?,?,0)').run(namespace, id, statement, threshold, 'abstain');
          const insert = this.db.prepare('INSERT INTO claim_refs VALUES(?,?,?,?,?,?)');
          for (const ref of refs) insert.run(namespace, id, ref.record_id, ref.kind, ref.group_id, ref.derived_from);
          for (const record of derived) this.db.prepare('INSERT INTO statement_sources VALUES(?,?,?)').run(namespace, id, record);
          claims.recomputeClaim(this.db, namespace, id, threshold);
          this.noteHidden(namespace);
          return {record_id: id, claim_id: id, version: 1, receipt: randomUUID()} as Receipt & {claim_id: string};
        });
      }
      case 'claim_group': {
        // The operator states the group of a source whose independence was unknown (rule 2).
        const id = bounded(data.claim_id, 128);
        const record = bounded(data.record_id, 128);
        const group = bounded(data.group, 128);
        return this.write(scope, operation, bounded(data.idempotency_key, 256), [id, record, group], () => {
          const threshold = this.claimRow(namespace, id);
          const done = this.db.prepare('UPDATE claim_refs SET group_id=? WHERE namespace=? AND claim_id=? AND record_id=?')
            .run(group, namespace, id, record);
          if (done.changes === 0) throw new CortexError('NOT_FOUND');
          claims.recomputeClaim(this.db, namespace, id, threshold);
          return {record_id: id, version: 1, receipt: randomUUID()};
        });
      }
      case 'withdraw': {
        const reason = bounded(data.reason_record_id, 128);
        const key = bounded(data.idempotency_key, 256);
        const code = reasonCode(data);
        const named = data.record_ids;
        const group = data.group === undefined ? undefined : bounded(data.group, 128);
        if ((named === undefined) === (group === undefined)) throw new CortexError('INVALID_INPUT');
        const ids = named === undefined ? [] : (Array.isArray(named) && named.length >= 1 && named.length <= claims.MAX_REFS ?
          named.map(value => bounded(value, 128)) : (() => { throw new CortexError('INVALID_INPUT'); })());
        if (new Set(ids).size !== ids.length) throw new CortexError('INVALID_INPUT');
        const bound = this.traversalBound;
        // Record first: the sources are disabled and every dependent claim is marked stale and
        // pending in one transaction, before any other result can be served (rule 4).
        let watermark = '';
        const gone: string[] = [];
        const receipt = this.write(scope, operation, key, [ids, group ?? null, reason, ...(code === undefined ? [] : [code])], () => this.telling(namespace, gone, () => {
          const cited = this.db.prepare('SELECT version FROM records WHERE namespace=? AND id=?').get(namespace, reason);
          if (!cited) throw new CortexError('NOT_FOUND');
          if (cited.version !== 1) throw new CortexError('ALREADY_REVOKED');
          this.refuseAside(claims.setAsideIds(this.db, namespace), reason);
          const named = group === undefined ? ids : claims.groupMembers(this.db, namespace, group, bound);
          if (named === undefined) throw new CortexError('LIMIT_EXCEEDED');
          if (named.length === 0) throw new CortexError('NOT_FOUND');
          // Rule 5: what is derived from a withdrawn source is withdrawn with it, at any depth. If the
          // traversal passes its bound the derived set is unknown: every claim is denied (rule 4) and
          // reads hide what derives from a withdrawn source until recomputation.
          const below = claims.descendants(this.db, namespace, named, bound);
          const targets = [...named, ...(below ?? [])];
          // The cited record is a reason, never support, contradiction or a withdrawn source.
          const asEvidence = this.db.prepare('SELECT 1 FROM claim_refs WHERE namespace=? AND record_id=?').get(namespace, reason);
          if (targets.includes(reason) || asEvidence) throw new CortexError('INVALID_INPUT');
          gone.push(...named);
          const live: string[] = [];
          for (const id of targets) {
            if (!this.db.prepare('SELECT 1 FROM records WHERE namespace=? AND id=?').get(namespace, id)) throw new CortexError('NOT_FOUND');
            // Named itself, a union that one of the others undid goes whole, as when it is named alone.
            if (this.erasable(namespace, id) || this.undone.unions.has(id)) { this.withdrawRecord(namespace, id, leaving(code), true); live.push(id); }
          }
          this.returnJoined(namespace, leaving(code));
          const withdrawal = randomUUID();
          this.db.prepare('INSERT INTO withdrawals VALUES(?,?,?,?)').run(namespace, withdrawal, reason, new Date().toISOString());
          for (const id of targets) this.db.prepare('INSERT INTO withdrawal_sources VALUES(?,?,?)').run(namespace, withdrawal, id);
          this.noteHidden(namespace);
          const marked = claims.markDependents(this.db, namespace, live, bound, below === undefined);
          return {record_id: withdrawal, withdrawal_id: withdrawal, version: 2, withdrawn: live.length,
            claims_marked: marked, receipt: randomUUID()} as Receipt;
        }), stored => { watermark = this.currentWatermark(namespace); return stored; });
        this.options.afterWithdrawalRecorded?.();
        this.recompute(namespace);
        return {...receipt, watermark};
      }
      case 'recompute':
        return {recomputed: this.recompute(namespace)};
      default:
        throw new CortexError('INVALID_INPUT');
    }
  }

  execute(scope: Scope, operation: Command, input: unknown, budget?: Budget) {
    // The reads of src/reads.ts check the input and the ledger themselves, in this same order.
    if (operation === 'search' || operation === 'find') return this.reader(scope)[operation](input, budget);
    const data = object(input);
    if (data.namespace !== undefined && data.namespace !== scope.namespace) {
      throw new CortexError('UNAUTHORIZED');
    }
    const namespace = scope.namespace;
    // A command on a database older than its ledger says so, whatever it does.
    if (operation !== 'restore' && operation !== 'restore-set') this.hiddenByLedger(namespace);
    switch (operation) {
      case 'observe':
        return this.write(...this.observeItem(scope, observeFields(data)));
      case 'get': {
        // The ACL is the query: the row is selected by (namespace, id), so a row of another namespace is never read
        // and an absent id and a foreign id are the same empty result and the same error.
        const id = bounded(data.record_id, 128);
        const rule = claims.hiddenRow(this.db, this.hiddenByLedger(namespace), true);
        const row = this.db.prepare(`
          SELECT id,version,source_ref,observed_at,recorded_at,text,withdrawn_at,${rule.sql} AS hidden
          FROM records WHERE namespace=? AND id=?
        `).get(...rule.bind(namespace), namespace, id) as (RecordRow & {hidden: number}) | undefined;
        if (!row) throw new CortexError('NOT_FOUND');
        // This reply has no way to say that a note is set aside (SC-017) or that its condition is not met (SC-007 annex A7),
        // so it gives no text. Asked after the row was read: a condition that falls in between is seen.
        const lapsed = !row.hidden && claims.conditions(this.db, namespace, this.hiddenByLedger(namespace)).lapsed.has(id);
        return shown(lapsed ? {...row, text: null} : {...row, aside: claims.setAsideIds(this.db, namespace).has(id) ? 1 : 0});
      }
      case 'revoke': {
        const [, , key, payload, apply] = this.revokeItem(scope, revokeFields(data), why => this.settleDerived(namespace, why));
        return this.write(scope, 'revoke', key, payload, () => this.telling(namespace, [bounded(data.record_id, 128)], apply),
          receipt => ({...receipt, watermark: this.currentWatermark(namespace)}));
      }
      case 'claim_add': case 'claim_group': case 'claim_view': case 'withdraw': case 'recompute':
        return this.claimCommand(scope, operation, data);
      case 'export':
        // SC-036: one file does not carry where a note holds, and a note without it would be used where it must not.
        if (validity.any(this.db, namespace)) {
          throw new CortexError('UNAVAILABLE', 'VALIDITY_NOT_CARRIED: some notes say where they hold or what they may be used ' +
            'for, and this copy would leave that out. Nothing was copied. Use cortex export-set');
        }
        // SC-008 annex A5: the replaced texts go only when asked for by name.
        if (data.history !== undefined && typeof data.history !== 'boolean') throw new CortexError('INVALID_INPUT');
        return exportBundle(this.db, this.ledger, namespace, this.readOnly, this.hidden(namespace), data.history === true);
      case 'export-set':
        return exportSet({db: this.db, ledger: this.ledger, path: this.path, namespace, hidden: this.hidden(namespace),
          told: this.teller(namespace, false),
          transaction: apply => this.transaction(apply)}, data);
      case 'restore': {
        const bundle = readBundle(namespace, data);
        return this.locked(() => {
          return this.restoreLocked(namespace, bundle, bundle.version === 1 ? undefined : data.watermark as string);
        });
      }
      case 'restore-set': {
        const set = openSet(scope, data);
        return this.locked(() => this.spilling(() => this.restoreSetLocked(namespace, set)));
      }
      case 'status':
        return {backup: this.backupStatus(scope)};
      default:
        throw new CortexError('INVALID_INPUT');
    }
  }

  // Restore owns the lock for as long as it runs; a store opened without it takes it now and gives it back whatever the
  // outcome.
  private locked<T>(apply: () => T): T {
    const own = this.lock ? undefined : acquireRestoreLock(this.path, this.waitMs);
    this.restoring = true;
    try { return apply(); } finally {
      this.restoring = false;
      own?.release();
    }
  }

  // A copy in parts has no limit, so its changed pages go to the file as they come and memory does not grow with it. The
  // readers that `cache_spill=OFF` spares would have nothing to read yet.
  private spilling<T>(apply: () => T): T {
    const usual = Number(this.db.prepare('PRAGMA cache_size').get()!.cache_size);
    this.db.exec('PRAGMA cache_spill=ON; PRAGMA cache_size=-65536');
    try { return apply(); } finally { this.db.exec(`PRAGMA cache_spill=OFF; PRAGMA cache_size=${usual}`); }
  }

  // How every restore begins: over an empty target and past the gate. Gives what the ledgers say of each note.
  private beginRestore(namespace: string, carried: string | undefined): ledgers.Named {
    if (['records', 'receipts', 'claims', 'sources', 'criteria', 'control_questions'].some(table => this.db.prepare(`SELECT 1 FROM ${table} LIMIT 1`).get())) {
      throw new CortexError('TARGET_NOT_EMPTY');
    }
    // SC-032
    if (this.db.prepare('SELECT 1 FROM entities LIMIT 1').get()) throw new CortexError('TARGET_NOT_EMPTY');
    return this.gate(namespace, carried);
  }

  private endRestore() {
    // SC-008 A1 (G7): in the same transaction as the records, so no proposal store can miss the restore.
    this.db.prepare("INSERT OR REPLACE INTO cortex_meta VALUES('restore_mark', ?)").run(randomUUID());
  }

  private restoreSetLocked(namespace: string, set: ReturnType<typeof openSet>) {
    return this.transaction(() => {
      const named = this.beginRestore(namespace, set.manifest.watermark);
      const reply = restoreSet({db: this.db, ledger: this.ledger, namespace, named, insert: (row, place) => { this.insert(namespace, row, place); },
        answers: this.options}, set);
      this.syncLedgers();
      this.endRestore();
      return reply;
    });
  }

  private restoreLocked(namespace: string, bundle: ReturnType<typeof readBundle>, carried: string | undefined) {
    return this.transaction(() => {
      const {rows, left, texts, set, unions, unchecked, waiting} = planRestore(bundle, this.beginRestore(namespace, carried), new Date().toISOString());
      checkRestored(this.db, this.ledger, namespace, rows.filter(row => row.version === 1), this.options);
      for (const row of rows) this.insert(namespace, row);
      // An old version is written as the note it was and leaves the current ones here, before anything is indexed.
      for (const {record_id: id, replaced_by, at} of left) {
        if (replaced_by === null) continue;
        history.link(this.db, namespace, id, replaced_by, at!);
        const text = texts.get(id);
        if (text !== undefined) history.keep(this.db, namespace, id, text);
      }
      for (const {record_id, ...way} of left) history.depart(this.db, namespace, record_id, way);
      for (const entry of set) {
        this.db.prepare('INSERT INTO set_aside VALUES(?,?,?,?,?)').run(namespace, entry.record_id, entry.with, entry.via, entry.at);
      }
      const copied = this.db.prepare('INSERT INTO union_sentences VALUES(?,?,?,?,?,?)');
      for (const {record_id, sentences} of unions) sentences.forEach((row, i) => copied.run(namespace, record_id, i + 1, row.record_id, row.version, row.sentence));
      for (const id of waiting) markUnchecked(this.db, namespace, id);
      sayUnchecked(this.ledger, unchecked, waiting);
      // SC-029: what each one did stays in the database it was made from, and so does the count of what was undone.
      for (const one of bundle.rules) {
        if (criteria.wordsOf(one.rule).every(name => ledgers.within(this.ledger, namespace, name).length === 0)) criteria.insert(this.db, namespace, one);
      }
      fts.rebuild(this.db, namespace);
      relevance.rebuild(this.db, namespace);
      this.syncLedgers();
      this.endRestore();
      return {restored: rows.length, ...(bundle.old.length > 0 && {history: texts.size})};
    });
  }
}

// A busy or damaged database is said as such by every method, whichever statement met it (SC-006 A3).
saying(Store.prototype);
