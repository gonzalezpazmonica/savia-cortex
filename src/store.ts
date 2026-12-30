import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import * as agenda from './agenda.ts';
import { backupStatus, type BackupStatus, checkRestored, exportBundle, planRestore, readBundle } from './bundle.ts';
import { exportSet, openSet, restoreSet, type SetStep } from './bundle_set.ts';
import type { BatchNote, Replacing } from './batch.ts';
import * as claims from './claims.ts';
import { rested, type Rested } from './dependencies.ts';
import { CortexError, saying, SimilarExists, WithdrawnBefore } from './errors.ts';
import * as fts from './fts.ts';
import * as history from './history.ts';
import * as ledgers from './ledger.ts';
import { gateError, keyError, type Ledger, reaches, WATERMARK } from './ledger.ts';
import { keyedHash, normalise, readKeyring } from './marks.ts';
import type { Budget } from './mcp_budget.ts';
import { afterOpen, beforeOpen, checkRuntime, type Opening } from './open.ts';
import { type Compared, currentNotes, keptNotes, reader, type Reader, shown, type ShownVersion } from './reads.ts';
import * as relevance from './relevance.ts';
import * as research from './research.ts';
import { acquireRestoreLock, READ_RESTORE_WAIT_MS, RESTORE_WAIT_MS, type RestoreLock, waitForRestore } from './restore_lock.ts';
import { fts5Problem } from './runtime.ts';
import * as uses from './uses.ts';
import { bounded, correctedLabels, createTables, type Dict, type Door, ensureRestoreMark, fieldColumns, integer, type LabelFilter, type Labels, labelsFrom, NO_FIELDS, type NoteFields, object, OBSERVE_KEYS, reasonCode, type RecordRow, restoreMark, type Scope, sha, sharedLabels, type Target, targetsFrom, timestamp, updateIndexes } from './schema.ts';
import { forgetWithdrawnSources, type SourceWrite } from './sources.ts';

// What the other files of the store give is imported from here.
export { CortexError, SimilarExists, WithdrawnBefore };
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

// Two texts are the same note when they differ only in how the characters are encoded; they are similar when
// they differ only in spaces, capitals or accents. The tilde of «ñ» is a letter and is kept.
export const loose = (text: string) => normalise(text).normalize('NFD').replace(/(?<!n)\u0303|(?!\u0303)\p{M}/gu, '').normalize('NFC');

// The fields of one `observe` and one `revoke`, checked in this order. A batch item (SC-010) takes the same.
export function observeFields(data: Dict) {
  if (Object.keys(data).some(key => key !== 'namespace' && !OBSERVE_KEYS.includes(key))) throw new CortexError('INVALID_INPUT');
  return {source_ref: bounded(data.source_ref, 1024), observed_at: timestamp(data.observed_at),
    text: bounded(data.text, 65536), idempotency_key: bounded(data.idempotency_key, 256), labels: bothLabels(labelsFrom(data)),
    despite: despiteFrom(data.despite_withdrawal)};
}

const bothLabels = ({kind = null, project = null}: LabelFilter): Labels => ({kind, project});

// SC-014 rule 4: the express answer, the identifiers of the withdrawn records that held the same text. It
// is not part of the payload: a replay is the same write with or without it.
export const MAX_DESPITE = 1024;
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

// The write steps of `observe` and `revoke` inside one transaction, for src/batch.ts (SC-010).
export type BatchSteps = {
  // Also the replacement of the notes it names.
  observe(item: BatchNote): {receipt: Receipt; replayed: boolean};
  // Without the settlement of derived records: `settle` runs it once, after all items.
  retire(item: ReturnType<typeof revokeFields>): {receipt: Receipt; replayed: boolean};
  // How many records the transaction erases if `settle` runs now: those retired and those still derived.
  withdrawnCount(): number;
  settle(code?: history.ReasonCode): void;
  // The ids among these that no reader is served any more.
  hidden(ids: string[]): Set<string>;
  // Appends the ledger and reports the watermark in force, as `revoke` does.
  watermark(): string;
  // SC-025 annex A1: writes of the registry of sources in this same transaction.
  sources(apply: (db: DatabaseSync, namespace: string) => void): void;
};

export type StoreOptions = {
  // Take the exclusive restore lock before the database is opened and keep it until close().
  // The CLI sets it for `restore`, so even the schema statements of the open are covered.
  exclusive?: boolean;
  // Longest wait for a restore that holds the lock; default RESTORE_WAIT_MS (READ_ for a
  // read-only store). Past it the open fails with RESTORE_IN_PROGRESS.
  restoreWaitMs?: number;
  // Test seam: called inside a restore while the lock is held and its transaction is open.
  pauseWhileLocked?: () => void;
  // SC-014 rule 6: the operator states by name that this command does not check for withdrawn text.
  skipWithdrawalCheck?: boolean;
  // SC-014: the records a `restore` keeps although their text was withdrawn under another identifier.
  keep?: string[];
  // Test seam (SC-014 criterion 10): a ledger file is being parsed.
  onLedgerParse?: (file: string) => void;
  // Test seam: called by an open between its wait for a restore and its look at the database file.
  beforeFileCheck?: () => void;
  // Test seams of the SC-007 A1 slice. `afterWithdrawalRecorded` runs between the committed
  // withdrawal and its recomputation: a throw there is a deterministic interruption.
  afterWithdrawalRecorded?: () => void;
  // Test seam (SC-013): how far `export-set` or `restore-set` has got.
  onSetStep?: (step: SetStep) => void;
  // Test seam: how long `export-set` may keep the others from saving before it gives way.
  setLockMs?: number;
  traversalBound?: number;
  // SC-027: the clock that the agenda is compared with, in milliseconds since the epoch. SC-029 takes the day from it.
  clock?: () => number;
  // SC-029: order as if no note had been delivered (`--no-uses`).
  noUses?: boolean;
};

export class Store {
  private readonly db: DatabaseSync;
  private readonly readOnly: boolean;
  // How far the relevance index of each namespace has been compared with the records.
  private readonly compared: Compared = new Map();
  private readonly path: string;
  private readonly waitMs: number;
  private readonly pause?: () => void;
  private lock?: RestoreLock;
  private restoring = false;
  // What this store knows of its withdrawal ledger, its pending lines included.
  private readonly ledger: Ledger;
  // Records whose text the open transaction erased, for their receipts (SC-014 rule 7).
  private erased: Array<{namespace: string; id: string}> = [];
  // The claims whose sentence went with it (SC-007 annex A7).
  private unsaid: Array<{namespace: string; id: string}> = [];
  private readonly options: StoreOptions;
  // Held for the life of the store as defence in depth: before the engines floor
  // (22.16.0) node:sqlite finalized a statement that only its iterator references
  // if the GC ran mid-export.

  constructor(path: string, readOnly = false, runtimeProblem: () => string | undefined = fts5Problem,
              busyTimeoutMs = readOnly ? READ_BUSY_TIMEOUT_MS : BUSY_TIMEOUT_MS,
              options: StoreOptions = {}) {
    checkRuntime(runtimeProblem);
    this.readOnly = readOnly;
    this.options = options;
    this.path = path;
    this.waitMs = options.restoreWaitMs ?? (readOnly ? READ_RESTORE_WAIT_MS : RESTORE_WAIT_MS);
    this.pause = options.pauseWhileLocked;
    this.ledger = ledgers.openLedger(path, options.onLedgerParse);
    const opening: Opening = {path, readOnly, exclusive: options.exclusive === true,
      ledgersBefore: this.ledger.before, waitMs: this.waitMs};
    // Before the file is opened: wait for a running restore, or become the one.
    if (options.exclusive && !readOnly) this.lock = acquireRestoreLock(path, this.waitMs);
    else waitForRestore(path, this.waitMs);
    try {
      options.beforeFileCheck?.();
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
    try {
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
    } catch (error) {
      this.db.close();
      this.lock?.release();
      throw error instanceof CortexError ? error : new CortexError('UNAVAILABLE', undefined, error);
    }
  }

  // Set when a write to the mirror was refused because the mirror is a link.
  get mirrorLinked(): boolean { return this.ledger.mirrorLinked; }

  // What the command has to tell the operator besides its reply.
  get warnings(): ledgers.StoreWarning[] { return this.ledger.warnings; }

  // Every read that src/reads.ts publishes, for this scope.
  reader(scope: Scope): Reader {
    const namespace = scope.namespace;
    return saying(reader({db: this.db, namespace, readOnly: this.readOnly, compared: this.compared,
      ...this.hidden(namespace), repeats: this.repeats(namespace), warnWithheld: ids => ledgers.warnWithheld(this.ledger, ids), transaction: apply => this.transaction(apply),
      clock: this.clock, ...(!this.options.noUses && {uses: () => uses.read(this.path, namespace)})}));
  }

  // SC-029: what was just given to who asked counts once per note. Called where a reply leaves Cortex, never by a read
  // that another command makes for itself. It never fails.
  delivered(scope: Scope, reply: unknown): void {
    try {
      uses.count(this.path, scope.namespace, uses.delivered(reply), new Date(this.clock()).toISOString().slice(0, 10));
    } catch { /* nor is a reply or a clock that counting cannot take */ }
  }

  private clock = () => (this.options.clock ?? Date.now)();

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

  // SC-029: every note saved under a project, in force or not: identifiers only.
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
  withdrawnBefore(namespace: string, text: string): Array<{record_id: string; withdrawn_at: string | null}> {
    this.ledger.marks = undefined;
    const when = this.db.prepare('SELECT withdrawn_at FROM records WHERE namespace=? AND id=?');
    return ledgers.matching(this.ledger, namespace, text).map(id => {
      const at = when.get(namespace, id)?.withdrawn_at;
      return {record_id: id, withdrawn_at: typeof at === 'string' ? at : null};
    });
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
    const provenance = object(payload.provenance);
    // A note that already holds this very text, kind and project is pointed to, and no other one is created.
    // `replaced` are the notes that a correction is about to replace.
    const save = (labels: Labels, replaced: string[] = []): Receipt => {
      const item = {...observeFields({...provenance, text: payload.text, idempotency_key: proposalId,
        ...(despite.length > 0 ? {despite_withdrawal: despite} : {})}), labels};
      const {identical, similar} = this.sameText(scope.namespace, item.text, replaced, labels);
      if (identical.length > 0) return {record_id: identical[0], version: 1, receipt: randomUUID(), existing: true};
      if (similar.length > 0 && !keepBoth) {
        throw new SimilarExists(similar, 'a note differs from this one only in spaces, capitals, accents, kind or ' +
          'project. Nothing was written. To keep both, repeat the command adding --keep-both');
      }
      return this.observeItem(scope, item, 'accept', door)[4]();
    };
    const change = payload.operation === 'observe' ? () => save(bothLabels(labelsFrom(payload))) :
      payload.operation === 'correct' ? () => this.telling(scope.namespace,
        targetsFrom(payload.replaces ?? [{record_id: payload.record_id, expected_version: payload.expected_version}]).map(old => old.record_id),
        () => this.correct(scope, proposalId, payload, door, save)) :
      () => this.telling(scope.namespace, [String(payload.record_id)],
        this.revokeItem(scope, revokeFields({...payload, idempotency_key: proposalId}),
          why => this.settleDerived(scope.namespace, why), door)[4]);
    return this.write(scope, 'accept', proposalId, payload, () => { check(this.restoreMark()); return change(); });
  }

  // SC-008 annex A3: replaces notes by a new one, inside the caller's transaction, so that all of it happens or nothing.
  // The reason is not called `reason` in the payload on purpose: a version that does not know corrections reads every
  // unknown proposal as a withdrawal, and refuses one without it.
  private correct(scope: Scope, proposalId: string, payload: Record<string, unknown>, door: Door,
                  save: (labels: Labels, replaced: string[]) => Receipt): Receipt {
    const namespace = scope.namespace;
    bounded(payload.change_reason, 1024);
    const targets = targetsFrom(payload.replaces ?? [{record_id: payload.record_id, expected_version: payload.expected_version}]);
    const text = bounded(payload.text, 65536);
    const olds = this.replaceable(namespace, targets);
    const before = sharedLabels(targets.map(target => this.fieldsOf(namespace, target.record_id)));
    const labels = correctedLabels(payload, before);
    if (olds.length === 1 && olds[0].text.normalize('NFC') === text.normalize('NFC') &&
        labels.kind === before.kind && labels.project === before.project) throw new CortexError('SAME_TEXT');
    const why = leaving(reasonCode(payload), door);
    const receipt = this.replace(namespace, olds, why, () => save(labels, olds.map(old => old.id)));
    this.settleDerived(namespace, why);
    return receipt;
  }

  // The notes that are to be replaced, each current and at the version its author saw. Checked before anything is written.
  private replaceable(namespace: string, targets: Target[]): Array<{id: string; text: string}> {
    const read = this.db.prepare('SELECT version, text FROM records WHERE namespace=? AND id=?');
    return targets.map(({record_id: id, expected_version}) => {
      const current = read.get(namespace, id);
      if (!current) throw new CortexError('NOT_FOUND');
      if (current.version !== expected_version) throw new CortexError('STALE_VERSION');
      if (current.version !== 1) throw new CortexError('ALREADY_REVOKED');
      return {id, text: String(current.text)};
    });
  }

  // Annexes A3 and A5: `save` writes the new note and these become its history. It is not a withdrawal: an old text gets
  // no mark, and its ledger line is written after COMMIT. What derives from an old note is for the caller to settle.
  private replace(namespace: string, olds: Array<{id: string; text: string}>, why: Leaving, save: () => Receipt): Receipt {
    agenda.checkReplaced(this.db, namespace, olds.map(old => old.id));
    const unkept = new Set(this.unkept(namespace, olds.map(old => old.id)));
    for (const {id} of olds) if (unkept.has(id)) this.withdrawRecord(namespace, id, why);
    const receipt = save();
    if (olds.length === 1) agenda.follow(this.db, namespace, olds[0].id, receipt);
    const at = new Date().toISOString();
    // The old notes leave once the new one and what links them are written: the database takes them in no other order.
    for (const {id, text} of olds) {
      history.link(this.db, namespace, id, receipt.record_id, at);
      if (!unkept.has(id)) {
        this.unindex(namespace, id, text);
        history.keep(this.db, namespace, id, text);
        this.ledger.superseded.push({namespace, id, superseded_by: receipt.record_id});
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
  sameText(namespace: string, text: string, except: string | string[] = [], labels: Labels = {kind: null, project: null}): SameText {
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
      if (String(row.text).normalize('NFC') === exact && row.kind === labels.kind && row.project === labels.project) found.identical.push(String(row.id));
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
    const ids = history.withheld(this.db, namespace, this.withheldTexts(namespace));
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
      gone: () => history.withThoseBefore(this.db, namespace, this.withheldTexts(namespace))};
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
    const own = new Set(held(history.replacedBy(this.db, namespace, ids)));
    const below = this.derivedFrom(namespace, ids);
    const derived = held([...new Set([...below, ...history.replacedBy(this.db, namespace, below)])]);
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
    const below = claims.descendants(this.db, namespace, [notes].flat(), this.options.traversalBound ?? claims.DEFAULT_TRAVERSAL_BOUND);
    const version = this.db.prepare('SELECT version FROM records WHERE namespace=? AND id=?');
    return below?.filter(child => version.get(namespace, child)?.version === 1).length;
  }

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
      // SC-029: their counts leave in the same cut.
      uses.forgetGone(this.path, erased);
      this.db.exec('COMMIT');
      ledgers.recordSuperseded(this.ledger);
      return value;
    } catch (error) {
      try { this.db.exec('ROLLBACK'); } catch { /* the original error is the one to report */ }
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

  private observeItem(scope: Scope, item: BatchNote, operation = 'observe', door: Door = 'direct') {
    const {source_ref, observed_at, text, idempotency_key, despite, labels, replacing} = item;
    // Without kind and project the payload is the one it always was, so that keys used before them still answer.
    const labelled = labels.kind === null && labels.project === null ? [] : [labels.kind, labels.project];
    const create = (): Receipt => {
      const answer = this.checkWithdrawn(scope.namespace, text, despite);
      const id = randomUUID();
      const table = fts.ensureIndex(this.db, scope.namespace);
      const rowid = this.insert(scope.namespace, {
        id, version: 1, source_ref, observed_at, text,
        recorded_at: new Date().toISOString(), withdrawn_at: null,
        ...labels, entered_via: door, principal: scope.principal
      });
      fts.indexRecord(this.db, table, rowid, text);
      relevance.add(this.db, relevance.indexTable(this.db, scope.namespace)!, rowid, id, source_ref, text);
      ledgers.recordAnswer(this.db, scope.namespace, id, operation, answer);
      return {record_id: id, version: 1, receipt: randomUUID()};
    };
    return [scope, 'observe', idempotency_key, [source_ref, observed_at, text, ...labelled, ...(replacing ? [replacing] : [])],
      replacing ? () => this.replaceItem(scope.namespace, replacing, door, create) : create] as const;
  }

  // The item of a batch that replaces notes. What derives from them is settled with the rest of the batch.
  private replaceItem(namespace: string, {targets, reason_code}: Replacing, door: Door, create: () => Receipt): Receipt {
    return this.replace(namespace, this.replaceable(namespace, targets), leaving(reason_code, door), create);
  }

  // `after` runs only when this call retires the record, not on a replay.
  private revokeItem(scope: Scope, item: ReturnType<typeof revokeFields>, after: (why: Leaving) => void, door: Door = 'direct') {
    const {record_id: id, expected_version: version, reason, idempotency_key, reason_code} = item;
    const why = leaving(reason_code, door);
    return [scope, 'revoke', idempotency_key, [id, version, reason, ...(reason_code === undefined ? [] : [reason_code])], () => {
      const current = this.db.prepare('SELECT rowid, version FROM records WHERE namespace=? AND id=?').get(scope.namespace, id);
      if (!current) throw new CortexError('NOT_FOUND');
      if (current.version !== version) throw new CortexError('STALE_VERSION');
      // A corrected note is at version 2, and its replaced text can still be withdrawn.
      if (!this.erasable(scope.namespace, id)) throw new CortexError('ALREADY_REVOKED');
      this.withdrawRecord(scope.namespace, id, why);
      after(why);
      return {record_id: id, version: 2, receipt: randomUUID()};
    }] as const;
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
        const all = new Set([...derived, ...history.replacedBy(this.db, namespace, derived)]);
        return this.ledger.pending.length + [...all].filter(id => this.erasable(namespace, id)).length;
      },
      settle: code => this.settleDerived(namespace, leaving(code)),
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
    ledgers.checkDamage(this.ledger, false);
    return ledgers.withdrawnIds(this.ledger, namespace, () => this.writeInProgress());
  }

  // SC-014 rules 4 and 6, before a text is stored: stops at a withdrawn one unless every record that held
  // it was named, or the check was skipped by name. Returns what there is to record about the answer.
  private checkWithdrawn(namespace: string, text: string, despite: string[]): Array<[string, string]> {
    if (this.options.skipWithdrawalCheck) return ledgers.skippedCheck(this.ledger, namespace);
    const found = ledgers.matching(this.ledger, namespace, text);
    const named = new Set(despite);
    if (found.some(id => !named.has(id))) {
      throw new WithdrawnBefore(found, 'this text was withdrawn before. Nothing was written and nothing was ' +
        'deleted. To store it anyway, repeat the command naming every record in record_ids: ' +
        'despite_withdrawal in the input, or --despite-withdrawal <record_id> when accepting a proposal');
    }
    return found.map(id => [id, 'despite_withdrawal']);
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
  private withdrawRecord(namespace: string, id: string, why = leaving()) {
    for (const name of [id, ...history.replacedBy(this.db, namespace, [id])]) {
      if (!this.erasable(namespace, name)) continue;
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
  // text is erased, by the marks of the ledger; without a key to compare with, the next open tries again.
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
      const known = compared.get(key) ?? ledgers.repeatsWithdrawn(this.ledger, namespace, reason);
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
  private settleDerived(namespace: string, why = leaving()) {
    if (!claims.hasClaims(this.db)) return;
    for (const id of claims.derivedFromWithdrawn(this.db, namespace)) {
      if (this.erasable(namespace, id)) this.withdrawRecord(namespace, id, why);
    }
  }

  // Size of the export without writing it, so it can be asked after every save. Reads only.
  backupStatus(scope: Scope): BackupStatus {
    return backupStatus(this.db, scope.namespace, this.hidden(scope.namespace));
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
        const bound = this.options.traversalBound ?? claims.DEFAULT_TRAVERSAL_BOUND;
        // Record first: the sources are disabled and every dependent claim is marked stale and
        // pending in one transaction, before any other result can be served (rule 4).
        let watermark = '';
        const gone: string[] = [];
        const receipt = this.write(scope, operation, key, [ids, group ?? null, reason, ...(code === undefined ? [] : [code])], () => this.telling(namespace, gone, () => {
          const cited = this.db.prepare('SELECT version FROM records WHERE namespace=? AND id=?').get(namespace, reason);
          if (!cited) throw new CortexError('NOT_FOUND');
          if (cited.version !== 1) throw new CortexError('ALREADY_REVOKED');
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
            if (this.erasable(namespace, id)) { this.withdrawRecord(namespace, id, leaving(code)); live.push(id); }
          }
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
        const rule = claims.hiddenRow(this.db, this.hiddenByLedger(namespace));
        const row = this.db.prepare(`
          SELECT id,version,source_ref,observed_at,recorded_at,text,withdrawn_at,${rule.sql} AS hidden
          FROM records WHERE namespace=? AND id=?
        `).get(...rule.bind(namespace), namespace, id) as (RecordRow & {hidden: number}) | undefined;
        if (!row) throw new CortexError('NOT_FOUND');
        // SC-007 annex A7: this reply has no way to say that a condition is not met, so it gives no text. Asked after the
        // row was read: a condition that falls in between is seen.
        const lapsed = !row.hidden && claims.conditions(this.db, namespace, this.hiddenByLedger(namespace)).lapsed.has(id);
        return shown(lapsed ? {...row, text: null} : row);
      }
      case 'revoke': {
        const [, , key, payload, apply] = this.revokeItem(scope, revokeFields(data), why => this.settleDerived(namespace, why));
        return this.write(scope, 'revoke', key, payload, () => this.telling(namespace, [bounded(data.record_id, 128)], apply),
          receipt => ({...receipt, watermark: this.currentWatermark(namespace)}));
      }
      case 'claim_add': case 'claim_group': case 'claim_view': case 'withdraw': case 'recompute':
        return this.claimCommand(scope, operation, data);
      case 'export':
        // SC-008 annex A5: the replaced texts go only when asked for by name.
        if (data.history !== undefined && typeof data.history !== 'boolean') throw new CortexError('INVALID_INPUT');
        return exportBundle(this.db, this.ledger, namespace, this.readOnly, this.hidden(namespace), data.history === true);
      case 'export-set':
        return exportSet({db: this.db, ledger: this.ledger, path: this.path, namespace, hidden: this.hidden(namespace),
          transaction: apply => this.transaction(apply), lockMs: this.options.setLockMs, onStep: this.options.onSetStep}, data);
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
    if (['records', 'receipts', 'claims', 'sources'].some(table => this.db.prepare(`SELECT 1 FROM ${table} LIMIT 1`).get())) {
      throw new CortexError('TARGET_NOT_EMPTY');
    }
    return this.gate(namespace, carried);
  }

  private endRestore() {
    // SC-008 A1 (G7): in the same transaction as the records, so no proposal store can miss the restore.
    this.db.prepare("INSERT OR REPLACE INTO cortex_meta VALUES('restore_mark', ?)").run(randomUUID());
    this.pause?.();
  }

  private restoreSetLocked(namespace: string, set: ReturnType<typeof openSet>) {
    return this.transaction(() => {
      const named = this.beginRestore(namespace, set.manifest.watermark);
      const reply = restoreSet({db: this.db, ledger: this.ledger, namespace, named, insert: (row, place) => { this.insert(namespace, row, place); },
        answers: this.options, onStep: this.options.onSetStep}, set);
      this.syncLedgers();
      this.endRestore();
      return reply;
    });
  }

  private restoreLocked(namespace: string, bundle: ReturnType<typeof readBundle>, carried: string | undefined) {
    return this.transaction(() => {
      const {rows, left, texts} = planRestore(bundle, this.beginRestore(namespace, carried), new Date().toISOString());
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
