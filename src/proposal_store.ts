import { endWithdrawn } from './perceived.ts';
import { createHash, randomUUID } from 'node:crypto';
import { closeSync, constants, existsSync, fchmodSync, fstatSync, lstatSync, openSync, readlinkSync, realpathSync, statSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { CortexError } from './errors.ts';
import { payloadFrom as namePayload } from './names.ts';
import { answerFrom, datesFrom } from './review.ts';
import { type Door, labelsFrom, reasonCode, targetsFrom } from './schema.ts';
import { bounded, integer, object, scopeFrom, Store, timestamp } from './store.ts';
import { saidFrom } from './validity.ts';

// SC-008 decision 1 (option A): proposals live in a database of their own, so the process that
// writes them never needs a write handle on the main database. This module writes only its own
// file: the main one is opened read-only, to see the restore mark and the apply receipts (SC-008
// A1), and the one write to it, at acceptance, is made by the caller's writable Store. The MCP
// tools create and read through it (src/mcp_propose.ts); src/proposals_cli.ts accepts and rejects.

type Scope = {principal: string; namespace: string};
type Tool = 'observe' | 'revoke' | 'correct' | 'link' | 'entity' | 'review';
export type ProposalState = 'PENDING' | 'ACCEPTED' | 'REJECTED' | 'EXPIRED' | 'FAILED';

// Ceilings fixed by SC-008 "Limits". Configuration may lower them, never raise them.
export const MAX_PENDING_PER_PRINCIPAL = 256;
export const MAX_STORE_BYTES = 64 * 1024 * 1024;
// SC-008 decision 3 (option B): a TTL the operator configures, 7 days by default.
export const DEFAULT_TTL_MS = 7 * 86_400_000;
const MAX_TTL_MS = 366 * 86_400_000;
const MIN_ENV_TTL_MS = 60_000;
const ROW_OVERHEAD_BYTES = 4096;
const SQLITE_FULL = 13;
const BUSY_MS = 3000;

export type ProposalOptions = {
  mainPath: string;
  ttlMs?: number;
  maxPending?: number;
  maxBytes?: number;
  // Longest wait for another process's lock on the proposal file; BUSY_MS by default.
  busyMs?: number;
  // Environment the TTL is read from; the process environment by default.
  env?: Record<string, string | undefined>;
  // Test seam: runs between the checks on the path and the open of the database.
  beforeOpen?: () => void;
  // Set by `restore`, which is never refused over the binding: it may target another database (SC-008 A1).
  forRestore?: boolean;
};

export type ApplyReceipt = {record_id: string; version: number; receipt: string; existing?: true};
export type AcceptOutcome = {
  proposal: ProposalView; state: ProposalState; failure_code: string | null;
  applied: ApplyReceipt | null; repeated: boolean;
  // The text was already kept: no note was created (SC-008 annex A3).
  alreadySaved: boolean;
};
export type ProposalStatus = {
  proposal_id: string; state: ProposalState; record_id?: string; version?: number; error?: string;
};

// Refusals of the recheck at acceptance that end the proposal. Anything else (a busy or unreadable
// database) says nothing about the proposal, which stays PENDING.
const FINAL_REFUSALS = ['NOT_FOUND', 'STALE_VERSION', 'ALREADY_REVOKED', 'SAME_TEXT', 'IDENTITY_EXPIRED', 'NAMESPACE_RESTORED'];

export type ProposalMeta = {clientName?: string; clientVersion?: string};

export type ProposalReceipt = {
  schema_version: 1; proposal_id: string; operation: Tool; state: 'PENDING';
  payload_hash: string; proposed_at: string; expires_at: string; receipt: string;
};

export type ProposalSummary = {
  proposal_id: string; principal: string; namespace: string; operation: Tool; state: ProposalState;
  payload_hash: string; proposed_at: string; expires_at: string; decided_at: string | null;
  failure_code: string | null; client: {name: string | null; version: string | null} | null;
};
export type ProposalView = ProposalSummary & {payload: Record<string, unknown> | null};

// The operator's TTL, in milliseconds, from the environment of the process that owns the store.
// Never read from a tool call.
export function proposalTtlFromEnv(env: Record<string, string | undefined> = process.env): number {
  const raw = env.CORTEX_PROPOSAL_TTL_MS;
  if (raw === undefined) return DEFAULT_TTL_MS;
  if (!/^[1-9]\d{0,12}$/.test(raw)) throw new CortexError('INVALID_INPUT');
  const value = Number(raw);
  if (value < MIN_ENV_TTL_MS || value > MAX_TTL_MS) throw new CortexError('INVALID_INPUT');
  return value;
}

// Where `path` ends up, following links even when the last one dangles, without creating anything.
function finalTarget(path: string): string {
  let current = resolve(path);
  for (let hops = 0; hops < 40; hops++) {
    let dir: string;
    try { dir = realpathSync(dirname(current)); } catch { return current; }
    const candidate = join(dir, basename(current));
    let link: string;
    try { link = readlinkSync(candidate); } catch { return candidate; }
    current = resolve(dir, link);
  }
  throw new CortexError('INVALID_INPUT', 'proposal store path has too many links');
}

export function refuseMainDatabase(proposals: string, main: string) {
  const target = finalTarget(proposals);
  const mainTarget = finalTarget(main);
  const refuse = () => new CortexError('INVALID_INPUT', 'proposal store path is the main database or one of its files');
  if (target === mainTarget) throw refuse();
  for (const suffix of ['-wal', '-shm', '-journal', '.restore-lock', '.withdrawn', '.withdrawing']) if (target === mainTarget + suffix) throw refuse();
  // A hard link has another name but the same file.
  try {
    const a = statSync(target, {bigint: true});
    const b = statSync(mainTarget, {bigint: true});
    if (a.dev === b.dev && a.ino === b.ino) throw refuse();
  } catch (error) {
    if (error instanceof CortexError) throw error;
  }
}

// Open the file for its owner only (creating it if absent) and decide on the descriptor, not on
// the name: O_NOFOLLOW refuses a link as the last component, and fstat looks at the object that
// was actually opened. A file open to the group or to others is refused rather than tightened:
// the operator decides what happened to it. The caller closes the descriptor.
function openChecked(path: string, main: string): number {
  let fd: number;
  try {
    fd = openSync(path, constants.O_RDWR | constants.O_CREAT | constants.O_NOFOLLOW, 0o600);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ELOOP') {
      throw new CortexError('INVALID_INPUT', 'proposal store path is a symbolic link');
    }
    throw new CortexError('UNAVAILABLE', undefined, error);
  }
  try {
    const own = fstatSync(fd, {bigint: true});
    if (!own.isFile() || (Number(own.mode) & 0o077) !== 0) {
      throw new CortexError('UNAVAILABLE', 'proposal store is not a regular file reserved to its owner');
    }
    refuseSameFile(own, main);
    return fd;
  } catch (error) {
    closeSync(fd);
    throw error;
  }
}

function refuseSameFile(own: {dev: bigint; ino: bigint}, main: string) {
  let other;
  try { other = statSync(main, {bigint: true}); } catch { return; }
  if (own.dev === other.dev && own.ino === other.ino) {
    throw new CortexError('INVALID_INPUT', 'proposal store path is the main database or one of its files');
  }
}

// After SQLite has opened the name: it must still be the very file the descriptor holds.
function confirmStillSame(fd: number, path: string, main: string) {
  const own = fstatSync(fd, {bigint: true});
  let now;
  try { now = lstatSync(path, {bigint: true}); } catch (error) { throw new CortexError('UNAVAILABLE', undefined, error); }
  if (now.isSymbolicLink()) throw new CortexError('INVALID_INPUT', 'proposal store path is a symbolic link');
  if (now.dev !== own.dev || now.ino !== own.ino) throw new CortexError('INVALID_INPUT', 'proposal store path changed while it was opened');
  refuseSameFile(own, main);
}

function sha(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

function only(data: Record<string, unknown>, keys: string[]) {
  for (const key of Object.keys(data)) if (!keys.includes(key)) throw new CortexError('INVALID_INPUT');
}

function provenance(value: unknown) {
  const data = object(value);
  only(data, ['source_ref', 'observed_at']);
  return {source_ref: bounded(data.source_ref, 1024), observed_at: timestamp(data.observed_at)};
}

// Only when it is given, so that a proposal without it keeps the hash it always had.
function closedReason(data: Record<string, unknown>) {
  const reason_code = reasonCode(data);
  return reason_code === undefined ? {} : {reason_code};
}

// The canonical payload is every input field except the key; its hash is what acceptance binds to.
// Exported so that a caller can refuse a bad shape or size before any storage access.
export function checkProposal(tool: unknown, input: unknown): {payload: Record<string, unknown>; key: string} {
  const data = object(input);
  if (tool === 'observe') {
    only(data, ['text', 'kind', 'project', 'provenance', 'idempotency_key', 'expected_version', 'scope', 'use', 'valid_until', 'review_on']);
    const payload = {operation: 'observe', text: bounded(data.text, 65536), provenance: provenance(data.provenance),
      expected_version: integer(data.expected_version, 0, 0), ...labelsFrom(data), ...saidFrom(data), ...datesFrom(data)};
    return {payload, key: bounded(data.idempotency_key, 256)};
  }
  if (tool === 'revoke') {
    only(data, ['record_id', 'expected_version', 'reason', 'reason_code', 'provenance', 'idempotency_key']);
    const payload = {operation: 'revoke', record_id: bounded(data.record_id, 128),
      expected_version: integer(data.expected_version, 1, Number.MAX_SAFE_INTEGER),
      reason: bounded(data.reason, 1024), provenance: provenance(data.provenance), ...closedReason(data)};
    return {payload, key: bounded(data.idempotency_key, 256)};
  }
  // SC-008 annex A3: the note, the version the person saw, its new text and why. SC-006 annex A4: the new note keeps the
  // kind and the project of the old one; a value gives it another and null takes it away. SC-008 annex A5: `replaces`
  // names from 1 to 20 notes instead of one; a list of one is the same request as naming it.
  if (tool === 'correct') {
    only(data, ['record_id', 'expected_version', 'replaces', 'reason_code', 'text', 'kind', 'project', 'reason', 'provenance', 'idempotency_key',
      'scope', 'use', 'valid_until', 'review_on']);
    const without = (['kind', 'project'] as const).filter(name => data[name] === null);
    if (data.replaces !== undefined && (data.record_id !== undefined || data.expected_version !== undefined)) {
      throw new CortexError('INVALID_INPUT');
    }
    const targets = targetsFrom(data.replaces ?? [{record_id: data.record_id, expected_version: data.expected_version}]);
    const payload = {operation: 'correct', ...(targets.length === 1 ? targets[0] : {replaces: targets}), text: bounded(data.text, 65536),
      change_reason: bounded(data.reason, 1024), provenance: provenance(data.provenance),
      ...labelsFrom({...data, ...Object.fromEntries(without.map(name => [name, undefined]))}),
      ...Object.fromEntries(without.map(name => [name, null])), ...closedReason(data), ...saidFrom(data, true), ...datesFrom(data)};
    return {payload, key: bounded(data.idempotency_key, 256)};
  }
  // SC-036: «this note holds only while that one does», each at the version its author saw. No text of either. It has no
  // field called `reason`: a version that does not know it reads an unknown proposal as a withdrawal, and refuses one without.
  if (tool === 'link') {
    only(data, ['record_id', 'expected_version', 'condition_id', 'condition_version', 'provenance', 'idempotency_key']);
    const payload = {operation: 'link', record_id: bounded(data.record_id, 128),
      expected_version: integer(data.expected_version, 1, Number.MAX_SAFE_INTEGER), condition_id: bounded(data.condition_id, 128),
      condition_version: integer(data.condition_version, 1, Number.MAX_SAFE_INTEGER), provenance: provenance(data.provenance)};
    if (payload.record_id === payload.condition_id) throw new CortexError('INVALID_INPUT');
    return {payload, key: bounded(data.idempotency_key, 256)};
  }
  // SC-034: what a person answers about the date of one note. It has no field called `reason`: a version that does not know
  // it reads an unknown proposal as a withdrawal, and refuses one without that.
  if (tool === 'review') {
    only(data, ['record_id', 'expected_version', 'valid_until', 'review_on', 'still_valid', 'set_aside', 'no_date', 'provenance', 'idempotency_key']);
    const payload = {operation: 'review', record_id: bounded(data.record_id, 128),
      expected_version: integer(data.expected_version, 1, Number.MAX_SAFE_INTEGER), ...answerFrom(data), provenance: provenance(data.provenance)};
    return {payload, key: bounded(data.idempotency_key, 256)};
  }
  // SC-032: a thing with a name, another name of one, or two that are one.
  if (tool === 'entity') {
    return {payload: namePayload(data), key: bounded(data.idempotency_key, 256)};
  }
  throw new CortexError('INVALID_INPUT');
}

const COLUMNS = `id, principal, namespace, operation, state, payload_hash, payload, proposed_at, expires_at,
  decided_at, failure_code, client_name, client_version, record_id, record_version, apply_receipt`;

// The main database, read-only, for as long as one operation needs it.
function readMain<T>(path: string, busyMs: number, read: (main: Store) => T): T {
  let main: Store | undefined;
  try {
    main = new Store(path, true, undefined, busyMs, {restoreWaitMs: busyMs});
    return read(main);
  } catch (error) {
    if (error instanceof CortexError) throw error;
    throw new CortexError('UNAVAILABLE', 'the main database of this proposal store cannot be read', error);
  } finally {
    main?.close();
  }
}

// SQLite opens whatever it is given: a file with records is a main database, not a proposal store.
function refuseRecords(db: DatabaseSync) {
  if (db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='records'").get()) {
    throw new CortexError('INVALID_INPUT', 'proposal store path is a main database');
  }
}

function view(row: Row): ProposalView {
  return {...summary(row), payload: row.payload === null ? null : JSON.parse(String(row.payload))};
}

// Acceptance binds to the hash (SC-008): a text that no longer matches it is not shown under it.
function intact(row: Row): ProposalView {
  const shown = view(row);
  if (shown.payload !== null && sha(shown.payload) !== shown.payload_hash) throw new CortexError('UNAVAILABLE');
  return shown;
}

function applied(row: Row): ApplyReceipt | null {
  return row.state !== 'ACCEPTED' ? null :
    {record_id: String(row.record_id), version: Number(row.record_version), receipt: String(row.apply_receipt)};
}

type Row = Record<string, unknown>;

function summary(row: Row): ProposalSummary {
  const named = row.client_name !== null || row.client_version !== null;
  return {
    proposal_id: String(row.id), principal: String(row.principal), namespace: String(row.namespace),
    operation: row.operation as Tool, state: row.state as ProposalState, payload_hash: String(row.payload_hash),
    proposed_at: String(row.proposed_at), expires_at: String(row.expires_at),
    decided_at: row.decided_at === null ? null : String(row.decided_at),
    failure_code: row.failure_code === null ? null : String(row.failure_code),
    client: named ? {name: row.client_name === null ? null : String(row.client_name),
      version: row.client_version === null ? null : String(row.client_version)} : null,
  };
}

export class ProposalStore {
  private readonly db: DatabaseSync;
  // Set while `stamped` runs: the clock of the store is stopped then.
  private held?: number;
  private readonly ttlMs: number;
  private readonly maxPending: number;
  private readonly maxBytes: number;
  private readonly busyMs: number;
  private pageLimit = 1;

  private mainPath: string;

  constructor(path: string, options: ProposalOptions) {
    this.ttlMs = options.ttlMs === undefined ? proposalTtlFromEnv(options.env ?? process.env) : integer(options.ttlMs, 1, MAX_TTL_MS);
    this.maxPending = options.maxPending === undefined ? MAX_PENDING_PER_PRINCIPAL :
      integer(options.maxPending, 1, MAX_PENDING_PER_PRINCIPAL);
    this.maxBytes = options.maxBytes === undefined ? MAX_STORE_BYTES : integer(options.maxBytes, 1, MAX_STORE_BYTES);
    this.mainPath = options.mainPath;
    if (typeof path !== 'string' || !path || typeof options.mainPath !== 'string' || !options.mainPath) {
      throw new CortexError('INVALID_INPUT');
    }
    // Everything above this line runs before the proposal file exists.
    refuseMainDatabase(path, options.mainPath);
    this.busyMs = options.busyMs === undefined ? BUSY_MS : integer(options.busyMs, 0, BUSY_MS);
    // SC-008 A1 (G6): a store is only created for a database that already has a restore mark, so the
    // first mark a store sees is never read as a restore.
    if (!options.forRestore && !existsSync(path)) this.requireMark(options.mainPath);
    const fd = openChecked(path, options.mainPath);
    try {
      options.beforeOpen?.();
      try {
        this.db = new DatabaseSync(path);
      } catch (error) {
        throw new CortexError('UNAVAILABLE', undefined, error);
      }
      try {
        // Nothing has been written through the handle yet.
        confirmStillSame(fd, path, options.mainPath);
      } catch (error) {
        this.db.close();
        throw error;
      }
    } finally {
      closeSync(fd);
    }
    try {
      this.db.exec(`PRAGMA busy_timeout = ${this.busyMs}`);
      // Erased text must not linger in freed pages of the file.
      this.db.exec('PRAGMA secure_delete = ON');
      refuseRecords(this.db);
      this.db.exec(SCHEMA);
      this.migrate();
      this.bind(options.mainPath, options.forRestore === true);
      const pageSize = Number(this.db.prepare('PRAGMA page_size').get()?.page_size);
      this.pageLimit = Math.max(1, Math.floor(this.maxBytes / pageSize));
    } catch (error) {
      this.db.close();
      throw error instanceof CortexError ? error : new CortexError('UNAVAILABLE', undefined, error);
    }
  }

  // SC-019: the same file, opened with every check of the constructor, for the tidy tray (src/tidy_store.ts). The caller closes it.
  static open(path: string, options: ProposalOptions): DatabaseSync {
    return new ProposalStore(path, options).db;
  }

  private requireMark(mainPath: string): string {
    const mark = existsSync(mainPath) ? readMain(mainPath, this.busyMs, main => main.restoreMark()) : undefined;
    if (mark === undefined) {
      throw new CortexError('UNAVAILABLE', 'NO_RESTORE_MARK: run a cortex command on the database, then try again');
    }
    return mark;
  }

  // A transaction without the settlement of `transaction`, for the steps that come before it.
  private atomically(apply: () => void) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      apply();
      this.db.exec('COMMIT');
    } catch (error) {
      try { this.db.exec('ROLLBACK'); } catch { /* the original error is the one to report */ }
      throw error;
    }
  }

  // G1, G2 and G3: a store written by S5 gets the result columns and the new trigger, and loses the
  // text it kept in proposals that had already ended.
  // Annex A3: the table is rebuilt so that it admits corrections; SQLite cannot change a CHECK in place.
  private migrate() {
    const version = () => Number(this.db.prepare('PRAGMA user_version').get()?.user_version);
    if (version() >= SCHEMA_VERSION) return;
    this.atomically(() => {
      const from = version();
      if (from >= SCHEMA_VERSION) return;
      this.db.exec('DROP TRIGGER IF EXISTS proposals_immutable');
      if (from < 1) {
        this.db.exec(`
          UPDATE proposals SET payload=NULL WHERE state<>'PENDING';
          ALTER TABLE proposals ADD COLUMN record_id TEXT;
          ALTER TABLE proposals ADD COLUMN record_version INTEGER;
          ALTER TABLE proposals ADD COLUMN apply_receipt TEXT;
        `);
      }
      this.db.exec(`
        DROP INDEX proposals_pending;
        ALTER TABLE proposals RENAME TO proposals_before;
        ${table(', record_id TEXT, record_version INTEGER, apply_receipt TEXT')}
        INSERT INTO proposals(rowid, ${COLUMNS}, idempotency_key, receipt)
          SELECT rowid, ${COLUMNS}, idempotency_key, receipt FROM proposals_before;
        DROP TABLE proposals_before;
        ${INDEX}
        ${TRIGGER}
        PRAGMA user_version = ${SCHEMA_VERSION};
      `);
    });
  }

  // G6: one store serves one main database. It records the real path and the mark when it first meets it.
  private bind(mainPath: string, forRestore: boolean) {
    const bound = () => this.db.prepare('SELECT main_path FROM binding').get();
    if (!bound()) {
      // A restore may run before any command has given its target a mark: nothing to bind to yet.
      if (forRestore) return;
      const mark = this.requireMark(mainPath);
      this.atomically(() => {
        if (!bound()) this.db.prepare('INSERT INTO binding VALUES(1, ?, ?)').run(finalTarget(mainPath), mark);
      });
    }
    if (!forRestore && bound()?.main_path !== finalTarget(mainPath)) {
      throw new CortexError('UNAVAILABLE', 'PROPOSAL_STORE_MISMATCH: this proposal store belongs to another database');
    }
  }

  close() {
    this.db.close();
  }

  private now(): number {
    return this.held ?? Date.now();
  }

  // Runs a creation with the clock of the store stopped, and tells it the time it is dated with. No caller chooses it.
  stamped<T>(run: (time: string) => T): T {
    this.held = Date.now();
    try { return run(new Date(this.held).toISOString()); } finally { this.held = undefined; }
  }

  private iso(): string {
    return new Date(this.now()).toISOString();
  }

  private transaction<T>(apply: () => T, after?: () => void): T {
    try {
      this.db.exec('BEGIN IMMEDIATE');
    } catch (error) {
      throw new CortexError('UNAVAILABLE', undefined, error);
    }
    try {
      this.settle();
      const value = apply();
      this.db.exec('COMMIT');
      return value;
    } catch (error) {
      try { this.db.exec('ROLLBACK'); } catch { /* the original error is the one to report */ }
      if (error instanceof CortexError) throw error;
      const full = (error as {errcode?: unknown}).errcode === SQLITE_FULL;
      throw new CortexError(full ? 'LIMIT_EXCEEDED' : 'UNAVAILABLE', undefined, error);
    } finally {
      after?.();
    }
  }

  // Runs inside every operation, before it: what is already a fact about a PENDING proposal is recorded.
  // In this order (SC-008 A1, G15): an apply receipt means accepted; a new restore mark ends the whole
  // queue (G6, G7); then lazy expiry.
  private settle() {
    const binding = this.db.prepare('SELECT main_path, restore_mark FROM binding').get();
    if (binding) {
      readMain(String(binding.main_path), this.busyMs, main => {
        const pending = this.db.prepare("SELECT id, principal, namespace FROM proposals WHERE state='PENDING'").all();
        const asked = pending.map(row => ({id: String(row.id), principal: String(row.principal), namespace: String(row.namespace)}));
        for (const [id, receipt] of main.acceptances(asked)) this.accepted(id, receipt);
        // SC-014 rule 9: a proposal the database knows as ended takes that end, whatever an older store says.
        for (const {id, state, failure_code} of main.outcomes(asked)) {
          this.db.prepare(`UPDATE proposals SET state=?, failure_code=?, payload=NULL, decided_at=?
            WHERE id=? AND state='PENDING'`).run(state, failure_code, this.iso(), id);
        }
        // A missing mark is as much a replaced database as a different one.
        const mark = main.restoreMark() ?? '';
        if (mark !== binding.restore_mark) {
          this.db.prepare(`UPDATE proposals SET state='FAILED', failure_code='NAMESPACE_RESTORED', payload=NULL,
            decided_at=? WHERE state='PENDING'`).run(this.iso());
          this.db.prepare('UPDATE binding SET restore_mark=?').run(mark);
        }
        // Last: it looks only at what still waits.
        this.dropSuggestions(main);
      });
    }
    this.expire();
    // SC-030: those that say what was withdrawn since.
    endWithdrawn(this.db, this.mainPath, this.iso());
  }

  // SC-032: a name that Cortex proposed from the notes goes, with its count, once fewer notes in use hold it: neither
  // tells that there were more.
  private dropSuggestions(main: Store) {
    const rows = this.db.prepare(`SELECT id, principal, namespace, payload FROM proposals WHERE state='PENDING' AND operation='entity'
      AND json_extract(payload,'$.suggested_from') IS NOT NULL`).all();
    const owners = Map.groupBy(rows, row => JSON.stringify([row.principal, row.namespace]));
    for (const own of owners.values()) {
      const asked = own.map(row => JSON.parse(String(row.payload)));
      const {counts} = main.reader({principal: String(own[0].principal), namespace: String(own[0].namespace)})
        .name_count({names: asked.map(one => one.name)}) as {counts: number[]};
      own.forEach((row, i) => { if (counts[i] < asked[i].suggested_from) this.failed(String(row.id), 'NOTES_CHANGED'); });
    }
  }

  private accepted(id: string, receipt: ApplyReceipt) {
    this.db.prepare(`UPDATE proposals SET state='ACCEPTED', payload=NULL, decided_at=?, record_id=?, record_version=?,
      apply_receipt=? WHERE id=?`).run(this.iso(), receipt.record_id, receipt.version, receipt.receipt, id);
  }

  private failed(id: string, code: string) {
    this.db.prepare(`UPDATE proposals SET state='FAILED', failure_code=?, payload=NULL, decided_at=? WHERE id=?`)
      .run(code, this.iso(), id);
  }

  // Lazy expiry (decision 3): never in the background. The text is erased at the moment of expiry.
  private expire() {
    this.db.prepare(`UPDATE proposals SET state='EXPIRED', payload=NULL, decided_at=expires_at
      WHERE state='PENDING' AND expires_at <= ?`).run(this.iso());
  }

  // `admit` is the caller's own refusal of a new proposal (SC-008 order of checks, step 5): it runs
  // after the idempotency lookup and the limits, so a replay is never re-judged, and inside the
  // transaction that inserts. What it throws is the answer and nothing is stored.
  create(scope: Scope, tool: Tool | string, input: unknown, meta: ProposalMeta = {}, admit?: () => void): ProposalReceipt {
    const {principal, namespace} = scopeFrom(scope);
    const {payload, key} = checkProposal(tool, input);
    const operation = payload.operation as Tool;
    const clientName = meta.clientName === undefined ? null : bounded(meta.clientName, 256);
    const clientVersion = meta.clientVersion === undefined ? null : bounded(meta.clientVersion, 256);
    const payloadJson = JSON.stringify(payload);
    const hash = sha(payload);
    return this.transaction(() => {
      const existing = this.db.prepare(`SELECT payload_hash, receipt FROM proposals
        WHERE principal=? AND namespace=? AND operation=? AND idempotency_key=?`).get(principal, namespace, operation, key);
      if (existing) {
        if (existing.payload_hash !== hash) throw new CortexError('CONFLICT');
        return JSON.parse(String(existing.receipt)) as ProposalReceipt;
      }
      const pending = this.db.prepare(`SELECT count(*) AS n FROM proposals WHERE principal=? AND namespace=? AND state='PENDING'`)
        .get(principal, namespace);
      if (Number(pending?.n) >= this.maxPending) throw new CortexError('LIMIT_EXCEEDED');
      // Pages freed by erased text are reused, so they do not count against the ceiling.
      const pages = Number(this.db.prepare('PRAGMA page_count').get()?.page_count) -
        Number(this.db.prepare('PRAGMA freelist_count').get()?.freelist_count);
      const size = pages * Number(this.db.prepare('PRAGMA page_size').get()?.page_size);
      if (size + Buffer.byteLength(payloadJson, 'utf8') + ROW_OVERHEAD_BYTES > this.maxBytes) {
        throw new CortexError('LIMIT_EXCEEDED');
      }
      admit?.();
      if (this.db.prepare('SELECT restore_mark FROM binding').get()?.restore_mark === '') {
        throw new CortexError('UNAVAILABLE', 'NO_RESTORE_MARK');
      }
      // One reading of the clock, so the lifetime is exactly the configured one.
      const at = this.now();
      const proposedAt = new Date(at).toISOString();
      const receipt: ProposalReceipt = {
        schema_version: 1, proposal_id: randomUUID(), operation, state: 'PENDING', payload_hash: hash,
        proposed_at: proposedAt, expires_at: new Date(at + this.ttlMs).toISOString(), receipt: randomUUID(),
      };
      // The hard ceiling guards the insert alone: recording an outcome must never fail for lack of room.
      this.db.exec(`PRAGMA max_page_count = ${this.pageLimit}`);
      this.db.prepare(`INSERT INTO proposals(id, principal, namespace, operation, idempotency_key, state,
        payload_hash, payload, proposed_at, expires_at, decided_at, failure_code, client_name, client_version, receipt)
        VALUES(?,?,?,?,?,'PENDING',?,?,?,?,NULL,NULL,?,?,?)`).run(
        receipt.proposal_id, principal, namespace, operation, key, hash, payloadJson, proposedAt,
        receipt.expires_at, clientName, clientVersion, JSON.stringify(receipt));
      return receipt;
    }, () => this.db.exec('PRAGMA max_page_count = 4294967294'));
  }

  list(filter: {namespace?: string; state?: ProposalState} = {}, owner?: Scope): ProposalSummary[] {
    return this.transaction(() => {
      // Anonymous parameters only: numbered ones are not bound the same way on every supported Node.js.
      const where: string[] = [];
      const params: string[] = [];
      if (filter.namespace !== undefined) { where.push('namespace=?'); params.push(filter.namespace); }
      if (filter.state !== undefined) { where.push('state=?'); params.push(filter.state); }
      if (owner) { where.push('principal=? AND namespace=?'); params.push(owner.principal, owner.namespace); }
      const rows = this.db.prepare(`SELECT ${COLUMNS} FROM proposals
        ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY proposed_at, rowid`).all(...params);
      return rows.map(summary);
    });
  }

  // The proposals of an owner whose idempotency_key starts with `prefix`, by key, read in one transaction.
  keyed(owner: Scope, tool: Tool, prefix: string): Map<string, {proposal_id: string; state: ProposalState; proposed_at: string}> {
    const {principal, namespace} = scopeFrom(owner);
    return this.transaction(() => new Map(this.db.prepare(`SELECT idempotency_key, id, state, proposed_at FROM proposals
      WHERE principal=? AND namespace=? AND operation=? AND substr(idempotency_key, 1, ?)=?`)
      .all(principal, namespace, tool, prefix.length, prefix)
      .map(row => [String(row.idempotency_key), {proposal_id: String(row.id), state: String(row.state) as ProposalState,
        proposed_at: String(row.proposed_at)}])));
  }

  // SC-030: every proposal of this owner that brings a text, new or corrected, with the key it was proposed with and, while
  // it waits, that text.
  proposed(owner: Scope): Array<{operation: Tool; key: string; state: ProposalState; text: string | null}> {
    return this.transaction(() => this.db.prepare(`SELECT operation, idempotency_key, state, payload FROM proposals
      WHERE principal=? AND namespace=? AND operation IN ('observe','correct')`).all(owner.principal, owner.namespace).map(row => ({
      operation: row.operation as Tool, key: String(row.idempotency_key), state: row.state as ProposalState,
      text: row.payload === null ? null : String((JSON.parse(String(row.payload)) as {text: unknown}).text)})));
  }

  // SC-030: a file that had its pass is not read again, unless all that it gave ran out without an answer.
  hadPass(owner: Scope, fileHash: string): boolean {
    return this.transaction(() => {
      const row = this.db.prepare('SELECT proposals FROM perceived WHERE principal=? AND namespace=? AND file_hash=?')
        .get(owner.principal, owner.namespace, fileHash);
      if (!row) return false;
      const ids = JSON.parse(String(row.proposals)) as string[];
      return ids.length === 0 || ids.some(id => !['EXPIRED', 'FAILED'].includes(String(this.find(id)?.state)));
    });
  }

  recordPass(owner: Scope, fileHash: string, ids: string[]): void {
    this.transaction(() => {
      this.db.prepare(`INSERT INTO perceived(principal, namespace, file_hash, proposals) VALUES(?,?,?,?)
        ON CONFLICT(principal, namespace, file_hash) DO UPDATE SET proposals=excluded.proposals`)
        .run(owner.principal, owner.namespace, fileHash, JSON.stringify(ids));
    });
  }

  // With an owner, a proposal of another principal or namespace is the same as an absent one: the filter
  // is in the query (G10).
  private find(id: string, owner?: Scope): Row | undefined {
    return this.db.prepare(`SELECT ${COLUMNS} FROM proposals WHERE id=?${owner ? ' AND principal=? AND namespace=?' : ''}`)
      .get(id, ...(owner ? [owner.principal, owner.namespace] : [])) as Row | undefined;
  }

  show(id: string, owner?: Scope): ProposalView {
    const wanted = bounded(id, 128);
    // Refusals come after the commit, so that what settling recorded stays recorded.
    const row = this.transaction(() => this.find(wanted, owner));
    if (!row) throw new CortexError('NOT_FOUND');
    const behind = this.clockBehind(row);
    if (behind) throw behind;
    return this.verified(row);
  }

  // A clock earlier than the creation cannot say whether the proposal has expired. Its text is withheld,
  // it cannot be accepted and nothing is written. Only that much is seen: a clock set back to after the
  // creation is not.
  private clockBehind(row: Row): CortexError | undefined {
    if (row.state !== 'PENDING' || this.iso() >= String(row.proposed_at)) return undefined;
    return new CortexError('UNAVAILABLE', 'CLOCK_BEHIND_PROPOSAL: the clock of this computer is earlier than the ' +
      `creation of proposal ${String(row.id)}. Set the clock right and try again, or reject that proposal`);
  }

  private verified(row: Row): ProposalView {
    const shown = view(row);
    // Acceptance binds to the hash (SC-008): a text that no longer matches it is not shown under it.
    if (shown.payload !== null && sha(shown.payload) !== shown.payload_hash) throw new CortexError('UNAVAILABLE');
    return shown;
  }

  // What the proposer may learn (SC-008 decision 4): never the text.
  // It answers whatever the clock says: there is no text to withhold.
  status(id: string, owner: Scope): ProposalStatus {
    const wanted = bounded(id, 128);
    const found = this.transaction(() => this.find(wanted, owner));
    if (!found) throw new CortexError('NOT_FOUND');
    const shown = this.verified(found);
    const row = this.db.prepare('SELECT record_id, record_version FROM proposals WHERE id=?').get(shown.proposal_id)!;
    return {
      proposal_id: shown.proposal_id, state: shown.state,
      ...(shown.state === 'ACCEPTED' ? {record_id: String(row.record_id), version: Number(row.record_version)} : {}),
      ...(shown.state === 'FAILED' ? {error: String(shown.failure_code)} : {}),
    };
  }

  // The operator turns a proposal down. The text goes; the hash and the metadata stay (SC-008). With `main`,
  // the outcome is recorded there first (SC-014 rule 9): after a cut between the two, settling finishes it.
  reject(id: string, owner?: Scope, main?: Store): void {
    const wanted = bounded(id, 128);
    // Refused after the commit, so that what settling recorded stays recorded.
    const refusal = this.transaction(() => {
      const row = this.find(wanted, owner);
      if (!row) return 'NOT_FOUND';
      if (row.state !== 'PENDING') return 'NOT_PENDING';
      main?.recordOutcome({principal: String(row.principal), namespace: String(row.namespace)}, wanted, 'REJECTED', null);
      this.db.prepare(`UPDATE proposals SET state='REJECTED', payload=NULL, decided_at=? WHERE id=?`).run(this.iso(), wanted);
    });
    if (refusal) throw new CortexError(refusal);
  }

  // The local acceptance (SC-008 decision 2), bound to the hash the operator saw. The write transaction of
  // this store is held from the receipt lookup to the final state, the write to the main database
  // included, so nothing else can end the proposal in between (G15). The change is applied with the
  // principal and namespace of the proposal (G5), which `owner` must equal (G4).
  accept(id: string, hash: string, owner: Scope,
         options: {main: Store; identityExpired: () => boolean; despite?: string[]; keepBoth?: boolean;
           // SC-006 annex A4: where the person was asked. Kept with the note as `unknown` when the caller does not say.
           door?: Exclude<Door, 'direct' | 'unknown'>}): AcceptOutcome {
    if (options.door !== undefined && !['form', 'terminal'].includes(options.door)) throw new CortexError('INVALID_INPUT');
    const wanted = bounded(id, 128);
    const seen = bounded(hash, 128);
    const scope = scopeFrom(owner);
    const outcome = this.transaction((): AcceptOutcome | CortexError | string => {
      const before = this.find(wanted, scope);
      if (!before) return 'NOT_FOUND';
      if (before.payload_hash !== seen) return 'HASH_MISMATCH';
      const done = (repeated: boolean, shown: Row = before, alreadySaved = false): AcceptOutcome => {
        const after = this.find(wanted)!;
        return {proposal: view(shown), state: after.state as ProposalState,
          failure_code: after.failure_code === null ? null : String(after.failure_code), applied: applied(after), repeated,
          alreadySaved};
      };
      if (before.state !== 'PENDING') return done(true);
      // The trigger keeps the payload from changing; this catches a file edited around it.
      const payload = JSON.parse(String(before.payload)) as Record<string, unknown>;
      if (sha(payload) !== seen) return 'HASH_MISMATCH';
      const behind = this.clockBehind(before);
      if (behind) return behind;
      // SC-014 rule 9: a refusal that ends the proposal is recorded in the database too.
      const end = (code: string) => {
        options.main.recordOutcome(scope, wanted, 'FAILED', code);
        this.failed(wanted, code);
      };
      if (options.identityExpired()) {
        end('IDENTITY_EXPIRED');
        return done(false);
      }
      const mark = this.db.prepare('SELECT restore_mark FROM binding').get()?.restore_mark;
      let receipt: ApplyReceipt;
      try {
        receipt = options.main.acceptProposal(scope, wanted, payload, current => {
          // Rechecked inside the transaction that applies: a restore, the clock and the identity
          // may have moved while this command waited for the lock.
          if (current !== mark) throw new CortexError('NAMESPACE_RESTORED');
          if (options.identityExpired()) throw new CortexError('IDENTITY_EXPIRED');
          const late = this.clockBehind(before);
          if (late) throw late;
          if (String(before.expires_at) <= this.iso()) throw new CortexError('PROPOSAL_EXPIRED');
          // SC-030: a withdrawal made while this yes waited for the database could not write in this store.
          endWithdrawn(this.db, this.mainPath, this.iso());
          if (this.find(wanted)!.state !== 'PENDING') throw new CortexError('SOURCE_WITHDRAWN');
        }, options.despite, options.keepBoth, options.door);
      } catch (error) {
        if (!(error instanceof CortexError)) throw error;
        if (error.code === 'PROPOSAL_EXPIRED') this.expire();
        // It has ended already; the database takes note, as of any refusal that ends one.
        else if (error.code === 'SOURCE_WITHDRAWN') options.main.recordOutcome(scope, wanted, 'FAILED', error.code);
        // A link that would close a circle is refused by what the two notes already rest on: it ends too (SC-036).
        else if (FINAL_REFUSALS.includes(error.code) || (payload.operation === 'link' && error.detail?.startsWith('CIRCLE'))) end(error.code);
        else throw error;
        return done(false);
      }
      this.accepted(wanted, receipt);
      return done(false, before, receipt.existing === true);
    });
    if (typeof outcome === 'string') throw new CortexError(outcome);
    if (outcome instanceof CortexError) throw outcome;
    // SC-030: a withdrawal applied here could not write in this store while it held it: what says what left goes now.
    if (outcome.applied) this.transaction(() => {});
    return outcome;
  }

  // A restore or import of a namespace ends its pending proposals: they may target versions that
  // no longer exist. Returns how many were ended.
  invalidateNamespace(namespace: string): number {
    const name = bounded(namespace, 128);
    return this.transaction(() => Number(this.db.prepare(`UPDATE proposals SET state='FAILED',
      failure_code='NAMESPACE_RESTORED', payload=NULL, decided_at=? WHERE namespace=? AND state='PENDING'`)
      .run(this.iso(), name).changes));
  }
}

const table = (results: string) => `
  CREATE TABLE IF NOT EXISTS proposals (
    id TEXT PRIMARY KEY, principal TEXT NOT NULL, namespace TEXT NOT NULL,
    operation TEXT NOT NULL CHECK (operation IN ('observe','revoke','correct','link','entity','review')),
    idempotency_key TEXT NOT NULL,
    state TEXT NOT NULL CHECK (state IN ('PENDING','ACCEPTED','REJECTED','EXPIRED','FAILED')),
    payload_hash TEXT NOT NULL, payload TEXT,
    proposed_at TEXT NOT NULL, expires_at TEXT NOT NULL, decided_at TEXT, failure_code TEXT,
    client_name TEXT, client_version TEXT, receipt TEXT NOT NULL${results},
    UNIQUE(principal, namespace, operation, idempotency_key)
  ) STRICT;`;

const INDEX = 'CREATE INDEX IF NOT EXISTS proposals_pending ON proposals(principal, namespace, state);';

// The result columns are added by the migration, to a new store as to an old one.
const SCHEMA = `
  ${table('')}
  ${INDEX}
  CREATE TABLE IF NOT EXISTS binding (
    one INTEGER PRIMARY KEY CHECK (one = 1), main_path TEXT NOT NULL, restore_mark TEXT NOT NULL
  ) STRICT;
  CREATE TABLE IF NOT EXISTS perceived (
    principal TEXT NOT NULL, namespace TEXT NOT NULL, file_hash TEXT NOT NULL, proposals TEXT NOT NULL,
    PRIMARY KEY(principal, namespace, file_hash)
  ) STRICT;
`;

// Raised by the first write of a new store and by the migration of an older one: 1 is S7, 2 annex A3, 4 SC-032 and SC-034
// together: each of them alone was 3, with a table that does not admit the other. 5 adds the links of SC-036.
const SCHEMA_VERSION = 5;

// A proposal changes only on its way out of PENDING, and no final state keeps the text.
const TRIGGER = `
  CREATE TRIGGER proposals_immutable BEFORE UPDATE ON proposals
  BEGIN
    SELECT RAISE(ABORT, 'proposal is immutable') WHERE OLD.state <> 'PENDING'
      OR NEW.id IS NOT OLD.id OR NEW.principal IS NOT OLD.principal OR NEW.namespace IS NOT OLD.namespace
      OR NEW.operation IS NOT OLD.operation OR NEW.idempotency_key IS NOT OLD.idempotency_key
      OR NEW.payload_hash IS NOT OLD.payload_hash OR NEW.proposed_at IS NOT OLD.proposed_at
      OR NEW.expires_at IS NOT OLD.expires_at OR NEW.receipt IS NOT OLD.receipt
      OR NEW.client_name IS NOT OLD.client_name OR NEW.client_version IS NOT OLD.client_version
      OR (NEW.state = 'PENDING' AND (NEW.payload IS NOT OLD.payload OR NEW.decided_at IS NOT NULL
        OR NEW.failure_code IS NOT NULL))
      OR (NEW.state <> 'PENDING' AND NEW.payload IS NOT NULL);
  END;
`;
