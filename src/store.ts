import { createHash, randomUUID } from 'node:crypto';
import { appendFileSync, closeSync, constants, existsSync, fstatSync, mkdirSync, openSync, readFileSync, realpathSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import * as claims from './claims.ts';
import * as fts from './fts.ts';
import { createKeyring, keyedHash, MARK, markOf, normalise, readKeyring, stateDir } from './marks.ts';
import * as relevance from './relevance.ts';
import { CortexError, SimilarExists, WithdrawnBefore } from './errors.ts';
import { acquireRestoreLock, READ_RESTORE_WAIT_MS, RESTORE_WAIT_MS, type RestoreLock, waitForRestore } from './restore_lock.ts';
import { fts5Problem } from './runtime.ts';

export { CortexError, SimilarExists, WithdrawnBefore };
import type { Budget } from './mcp_budget.ts';

// Says which write is putting lines into the ledgers and how long they were before it (SC-014 rule 8).
const IN_FLIGHT = '.withdrawing';
// A new file each time: whatever was at that path, a link included, is left as it was.
const CREATE_NEW = constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW;
// The start of a ledger line cut before it got to name a record.
const CUT_BEFORE_ID = /^\{"namespace":"(?:[^"\\]|\\.)*(?:",?"?i?d?"?:?"?)?$/;
const namesNothing = (line: string) => '{"namespace":"'.startsWith(line) || CUT_BEFORE_ID.test(line);
// A ledger line cut short that still reaches the end of its record id.
const CUT_AFTER_ID = /^\{"namespace":"(?:[^"\\]|\\.)*","id":"(?:[^"\\]|\\.)*"/;
const APPEND_NO_FOLLOW = constants.O_WRONLY | constants.O_APPEND | constants.O_CREAT | constants.O_NOFOLLOW;

type Dict = Record<string, unknown>;
type Scope = { principal: string; namespace: string };
type RecordRow = {
  id: string; version: number; source_ref: string; observed_at: string;
  recorded_at: string; text: string | null; withdrawn_at: string | null;
};
// `existing`: the text was already kept, so no note was created and `record_id` is the one that holds it.
type Receipt = { record_id: string; version: number; receipt: string; existing?: true };
// SC-008 annex A2: which note replaced which, and why. It never holds the text of either.
export type Supersession = {old_id: string; new_id: string; reason: string | null; recorded_at: string};
export type SameText = {identical: string[]; similar: string[]};
// One line of the withdrawal ledger. `mark` (SC-014) recognises the erased text; older lines have none.
type Entry = {namespace: string; id: string; mark?: string};
export type StoreWarning = {warning: string; detail?: string; record_ids?: string[]};

const MAX_WARNED_IDS = 100;

// Which process a number stands for: the system gives the numbers out again. The boot and the tick it
// started in; undefined when it is gone, dead and not reaped yet, or this system does not say (no /proc).
function processBirth(pid: number): string | undefined {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
    // The name, in parentheses, may hold anything; the fields after it do not.
    const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
    if (fields[0] === 'Z' || fields[0] === 'X') return undefined;
    return `${readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim()}:${fields[19]}`;
  } catch {
    return undefined;
  }
}
const entryKey = (entry: Entry) => JSON.stringify([entry.namespace, entry.id]);
type Command = 'observe' | 'search' | 'find' | 'get' | 'revoke' | 'export' | 'restore' |
  'claim_add' | 'claim_group' | 'claim_view' | 'withdraw' | 'recompute' | 'status';
const MAX_BUNDLE_RECORDS = 4096;
export const MAX_BUNDLE_BYTES = 8 * 1024 * 1024;
// Saving is not stopped by the export limit, so the operator is warned from this share of either
// limit. The largest note (64 KiB, 6 bytes per byte once escaped) is under 5% of the byte limit,
// so no single note goes from unwarned to over it.
const BACKUP_WARN_SHARE = 0.8;

export type BackupStatus = {
  state: 'ok' | 'near_limit' | 'over_limit';
  records: number; max_records: number;
  // Size of the bundle an export would write now; null when it no longer fits.
  bytes: number | null; max_bytes: number;
  // How many more notes fit: exact for the record limit, an estimate from the average note for bytes.
  notes_left: number;
};

// What the warning after a save says; undefined while there is room.
export function backupWarning(status: BackupStatus, saved = 'the note was saved') {
  if (status.state === 'ok') return undefined;
  const over = status.state === 'over_limit';
  return {
    warning: over ? 'BACKUP_OVER_LIMIT' : 'BACKUP_NEAR_LIMIT',
    detail: over ?
      `${saved}, but this namespace no longer fits in a backup: export fails. Nothing was lost. ` +
      'Run export to read what to do' :
      `${saved}. About ${status.notes_left} more notes fit in a backup (limit: ${MAX_BUNDLE_RECORDS} ` +
      'records and 8 MiB). Past that, saving still works but export fails',
    records: status.records, notes_left: status.notes_left,
  };
}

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

export function object(value: unknown): Dict {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new CortexError('INVALID_INPUT');
  }
  return value as Dict;
}

export function bounded(value: unknown, size: number): string {
  if (typeof value !== 'string' || !value.trim() || !value.isWellFormed() || value.includes('\0') ||
      Buffer.byteLength(value, 'utf8') > size) throw new CortexError('INVALID_INPUT');
  return value;
}

export function integer(value: unknown, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) ||
      value < min || value > max) throw new CortexError('INVALID_INPUT');
  return value;
}

export function timestamp(value: unknown): string {
  const text = bounded(value, 32);
  const m = /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)(?:\.(\d{1,3}))?Z$/.exec(text);
  if (!m) throw new CortexError('INVALID_INPUT');
  const canonical = m[1] + '.' + (m[2] ?? '').padEnd(3, '0') + 'Z';
  const time = new Date(canonical);
  if (!Number.isFinite(time.getTime()) || time.toISOString() !== canonical) {
    throw new CortexError('INVALID_INPUT');
  }
  return canonical;
}

function sha(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

export function scopeFrom(value: unknown): Scope {
  const config = object(value);
  return {principal: bounded(config.principal, 128), namespace: bounded(config.namespace, 128)};
}

// Two texts are the same note when they differ only in how the characters are encoded; they are similar when
// they differ only in spaces, capitals or accents. The tilde of «ñ» is a letter and is kept.
export const loose = (text: string) => normalise(text).normalize('NFD').replace(/(?<!n)\u0303|(?!\u0303)\p{M}/gu, '').normalize('NFC');

// How a record is shown to any reader: a row the visibility rule hides (claims.hiddenRow, selected as
// `hidden`) is shown as withdrawn, without its text, whether or not the withdrawal has been settled.
// A row already stored as withdrawn is left as stored: export re-validates it and fails closed if its
// text survived, while `get` never serves text of a hidden row.
function redact(row: RecordRow & {hidden: number}, keepStored = false): RecordRow {
  const {hidden, ...record} = row;
  if (hidden && record.version === 1) return {...record, version: 2, text: null, withdrawn_at: new Date().toISOString()};
  return hidden && !keepStored ? {...record, text: null} : record;
}

// SC-007 A5 rule 9: `<n>:<sha256>` over the first n distinct withdrawn ids, in ledger order.
const WATERMARK = /^(0|[1-9]\d{0,8}):[0-9a-f]{64}$/;

function watermarkOf(ids: string[]): string {
  return `${ids.length}:${createHash('sha256').update(ids.map(id => id + '\n').join('')).digest('hex')}`;
}

function reaches(ids: string[], mark: string): boolean {
  const count = Number(mark.split(':')[0]);
  return ids.length >= count && watermarkOf(ids.slice(0, count)) === mark;
}

// Why the gate of rule 11 (and the replies of rule 9) fail, and what the operator does about it.
const RECOVERY = {
  WITHDRAWAL_LEDGER_MISSING: 'there is no withdrawal ledger for this target. Copy the current ledger of the source ' +
    'instance to <database>.withdrawn and run restore again',
  WITHDRAWAL_LEDGER_UNREADABLE: 'the withdrawal ledger or its mirror cannot be read or has a malformed line. ' +
    'Replace the file with a good copy of the current ledger of the source instance. Do not delete the malformed ' +
    'line if the database may be an older copy (one put back from before a withdrawal): it does not know what ' +
    'was withdrawn since, so that text would be served again. Without a good copy of the ledger: if the line still ' +
    'shows a whole record id, note it, delete the line and run revoke on that id before any other command; if it ' +
    'shows none, keep the line and do not use that database. Only on a database known to be current, delete the ' +
    'line from <database>.withdrawn (or from the mirror) and run the command again: opening the database adds ' +
    'back what it knows. A line added back from the database carries no mark, so its text is not recognised if ' +
    'it is saved again',
  WITHDRAWAL_WATERMARK_MISSING: 'set CORTEX_WITHDRAWAL_WATERMARK to the latest watermark you retained, ' +
    'as reported by revoke, withdraw or export',
  WITHDRAWAL_WATERMARK_INVALID: 'CORTEX_WITHDRAWAL_WATERMARK is not of the form <count>:<64 lowercase hex digits>. ' +
    'Copy the watermark exactly as revoke, withdraw or export reported it',
  WITHDRAWAL_LEDGER_STALE: 'the ledger does not match the required watermark, or the one this bundle carries: ' +
    'it is older, names other ids or holds the same ids in another order. Copy the current ledger of the source ' +
    'to <database>.withdrawn. For a new watermark, run export on the instance that holds the database and that ' +
    'ledger, retain the watermark it reports and carry that same ledger file to the target. Do not use an older watermark',
} as const;

function gateError(code: keyof typeof RECOVERY): CortexError {
  return new CortexError('UNAVAILABLE', `${code}: ${RECOVERY[code]}`);
}

// SC-014 rule 6: what happened to the key, that nothing was lost, and what to do. No path, no text.
const WHERE = 'withdrawal.key in the state directory (CORTEX_STATE_DIR, else ~/.local/state/savia-cortex)';
const SKIP = ' To write without the check, only for one command, add --skip-withdrawal-check';
const KEY_PROBLEMS = {
  WITHDRAWAL_KEY_MISSING: `the withdrawal ledger holds marks of withdrawn text and there is no ${WHERE}. ` +
    'Nothing was written and nothing was lost: notes and withdrawals are as they were. Copy the key file of the ' +
    'instance that withdrew them to that place (owner only, chmod 600) and run the command again.' + SKIP,
  WITHDRAWAL_KEY_UNREADABLE: `${WHERE} cannot be used: it is open to others, is not a file of 64 hex digits per ` +
    'line or cannot be read. Nothing was written and nothing was lost. Repair it (chmod 600, or put back a good ' +
    'copy) and run the command again.' + SKIP,
  WITHDRAWAL_KEY_CHANGED: `${WHERE} did not make some marks of this ledger: it was replaced, or the ledger comes ` +
    'from another instance. Nothing was written and nothing was lost. Append the line of the other key to that ' +
    'file, keeping the lines it has, and run the command again.' + SKIP,
} as const;

function keyError(code: keyof typeof KEY_PROBLEMS): CortexError {
  return new CortexError('UNAVAILABLE', `${code}: ${KEY_PROBLEMS[code]}`);
}

// The export refusal. It names counts only, never note text or paths.
function exportLimit(records: number): CortexError {
  const cause = records > MAX_BUNDLE_RECORDS ?
    `this namespace holds ${records} records and a backup takes at most ${MAX_BUNDLE_RECORDS}` :
    `the backup of this namespace (${records} records) would be larger than 8 MiB`;
  return new CortexError('LIMIT_EXCEEDED', `export refused: ${cause}. Nothing was lost or changed: every note ` +
    'is still in the database and can be read and saved as before. Do not delete the database. This version ' +
    'cannot export a namespace over the limit, and withdrawn notes still count. What to do: keep your last ' +
    'export. To copy what is there now, stop every cortex command that writes and copy the database file ' +
    'together with <database>.withdrawn. That file copy is not a checked backup: using an old one brings back ' +
    'notes withdrawn after it was made, so withdraw them again. To keep exports of new notes, save them in ' +
    'a new database');
}

// Rules 1 to 3: the manifest of a v2 bundle. Returns the ids it names; a bundle whose manifest or
// embedded watermark does not fit its records is INVALID_BUNDLE.
function manifestIds(data: Dict, records: RecordRow[]): Set<string> {
  const entries = data.withdrawals;
  const hashes = data.withdrawal_hashes;
  if (!Array.isArray(entries) || entries.length > records.length || !Array.isArray(hashes) ||
      hashes.length !== entries.length || typeof data.watermark !== 'string' || !WATERMARK.test(data.watermark)) {
    throw new CortexError('INVALID_BUNDLE');
  }
  const versions = new Map(records.map(row => [row.id, row.version]));
  const named = new Set<string>();
  entries.forEach((value, index) => {
    const entry = value as {record_id?: unknown; version?: unknown} | null;
    const id = entry?.record_id;
    const version = entry?.version;
    const held = typeof id === 'string' ? versions.get(id) : undefined;
    if (held === undefined || (version !== 1 && version !== 2) || version > held || named.has(id as string) ||
        sha(value) !== hashes[index]) throw new CortexError('INVALID_BUNDLE');
    named.add(id as string);
  });
  return named;
}

function validateRecord(value: unknown): RecordRow {
  const row = object(value);
  const record = {
    id: bounded(row.id, 128),
    version: integer(row.version, 1, 2),
    source_ref: bounded(row.source_ref, 1024),
    observed_at: timestamp(row.observed_at),
    recorded_at: timestamp(row.recorded_at),
    text: row.text === null ? null : bounded(row.text, 65536),
    withdrawn_at: row.withdrawn_at === null ? null : timestamp(row.withdrawn_at),
  };
  const withdrawn = record.version === 2;
  if (withdrawn !== (record.withdrawn_at !== null) || withdrawn !== (record.text === null)) {
    throw new CortexError('INVALID_BUNDLE');
  }
  return record;
}

// The fields of one `observe` and one `revoke`, checked in this order. A batch item (SC-010) takes the same.
export function observeFields(data: Dict) {
  return {source_ref: bounded(data.source_ref, 1024), observed_at: timestamp(data.observed_at),
    text: bounded(data.text, 65536), idempotency_key: bounded(data.idempotency_key, 256),
    despite: despiteFrom(data.despite_withdrawal)};
}

// SC-014 rule 4: the express answer, the identifiers of the withdrawn records that held the same text. It
// is not part of the payload: a replay is the same write with or without it.
export const MAX_DESPITE = 1024;
export function despiteFrom(value: unknown): string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length < 1 || value.length > MAX_DESPITE) throw new CortexError('INVALID_INPUT');
  return value.map(id => bounded(id, 128));
}

export function revokeFields(data: Dict) {
  return {record_id: bounded(data.record_id, 128),
    expected_version: integer(data.expected_version, 1, Number.MAX_SAFE_INTEGER),
    reason: bounded(data.reason, 1024), idempotency_key: bounded(data.idempotency_key, 256)};
}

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
  }
}

// The write steps of `observe` and `revoke` inside one transaction, for src/batch.ts (SC-010).
export type BatchSteps = {
  observe(item: ReturnType<typeof observeFields>): {receipt: Receipt; replayed: boolean};
  // Without the settlement of derived records: `settle` runs it once, after all items.
  retire(item: ReturnType<typeof revokeFields>): {receipt: Receipt; replayed: boolean};
  // How many records the transaction erases if `settle` runs now: those retired and those still derived.
  withdrawnCount(): number;
  settle(): void;
  // The ids among these that no reader is served any more.
  hidden(ids: string[]): Set<string>;
  // Appends the ledger and reports the watermark in force, as `revoke` does.
  watermark(): string;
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
  traversalBound?: number;
};

export class Store {
  private readonly db: DatabaseSync;
  private readonly readOnly: boolean;
  // Per namespace, how far its relevance index has been compared with the records, and at which
  // data_version.
  private readonly compared = new Map<string, {version: number; after: bigint | null; done: boolean}>();
  private readonly path: string;
  private readonly waitMs: number;
  private readonly pause?: () => void;
  private lock?: RestoreLock;
  private restoring = false;
  // Set when a write to the mirror was refused because the mirror is a link.
  mirrorLinked = false;
  // Ids withdrawn inside the open transaction; written to the side ledger just before COMMIT.
  private pendingWithdrawn: Entry[] = [];
  private warnedByLedger = false;
  private announced = false;
  private warnedDamaged = false;
  // Records whose text the open transaction erased, for their receipts (SC-014 rule 7).
  private erased: Array<{namespace: string; id: string}> = [];
  // What the command has to tell the operator besides its reply.
  readonly warnings: StoreWarning[] = [];
  // Parsed ledger files, kept while the file does not change: a command parses each one once.
  private readonly parsed = new Map<string, {stamp: string; entries: Entry[]; broken: string[]}>();
  // The marks of one namespace in both ledgers, for the open transaction.
  private marks?: {namespace: string; byMark: Map<string, Set<string>>; keyIds: Set<string>};
  private readonly options: StoreOptions;
  // The ledger files that were on disk before this store opened the database (SC-007 A5 rule 10).
  private readonly ledgersBefore: string[];
  // Held for the life of the store as defence in depth: before the engines floor
  // (22.16.0) node:sqlite finalized a statement that only its iterator references
  // if the GC ran mid-export.

  constructor(path: string, readOnly = false, runtimeProblem: () => string | undefined = fts5Problem,
              busyTimeoutMs = readOnly ? READ_BUSY_TIMEOUT_MS : BUSY_TIMEOUT_MS,
              options: StoreOptions = {}) {
    // Fail closed before the caller's database file is opened or created.
    const problem = runtimeProblem();
    if (problem !== undefined) throw new CortexError('UNAVAILABLE', problem);
    this.readOnly = readOnly;
    this.options = options;
    this.path = path;
    this.waitMs = options.restoreWaitMs ?? (readOnly ? READ_RESTORE_WAIT_MS : RESTORE_WAIT_MS);
    this.pause = options.pauseWhileLocked;
    this.ledgersBefore = this.ledgerPaths().filter(file => this.onDisk(file));
    // Before the file is opened: wait for a running restore, or become the one.
    if (options.exclusive && !readOnly) this.lock = acquireRestoreLock(path, this.waitMs);
    else waitForRestore(path, this.waitMs);
    try {
      options.beforeFileCheck?.();
      this.checkDatabaseFile();
      this.db = new DatabaseSync(path, {readOnly});
    } catch (error) {
      this.lock?.release();
      throw error;
    }
    this.db.exec(`PRAGMA busy_timeout = ${Math.trunc(busyTimeoutMs)}`);
    try {
      fts.assertFts5(this.db, cause => new CortexError('UNAVAILABLE', undefined, cause));
      if (readOnly) {
        this.db.prepare('SELECT namespace,id,version,source_ref,observed_at,recorded_at,text,withdrawn_at FROM records LIMIT 0');
        return;
      }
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
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS records (
        namespace TEXT NOT NULL, id TEXT NOT NULL, version INTEGER NOT NULL,
        source_ref TEXT NOT NULL, observed_at TEXT NOT NULL, recorded_at TEXT NOT NULL,
        text TEXT, withdrawn_at TEXT, PRIMARY KEY(namespace, id)
      ) STRICT;
      -- Only the withdrawn rows: every open and every revoke reads them without walking the rest.
      CREATE INDEX IF NOT EXISTS records_withdrawn ON records(namespace, id) WHERE ${claims.WITHDRAWN_ROW};
      CREATE TABLE IF NOT EXISTS receipts (
        principal TEXT NOT NULL, namespace TEXT NOT NULL,
        operation TEXT NOT NULL, request_key TEXT NOT NULL,
        payload_hash TEXT NOT NULL, response TEXT NOT NULL,
        PRIMARY KEY(principal, namespace, operation, request_key)
      ) STRICT;
      -- SC-014: the receipts that hold a hash of the text of one record, found when it is withdrawn.
      CREATE INDEX IF NOT EXISTS receipts_record ON receipts(namespace, json_extract(response,'$.record_id'))
        WHERE operation IN ('observe','accept');
      -- SC-014 rule 9: how each proposal ended, so that an older proposal store cannot offer it again. It holds
      -- no text and no hash of it.
      CREATE TABLE IF NOT EXISTS proposal_outcomes (
        principal TEXT NOT NULL, namespace TEXT NOT NULL, proposal_id TEXT NOT NULL,
        state TEXT NOT NULL CHECK (state IN ('REJECTED','FAILED')), failure_code TEXT, recorded_at TEXT NOT NULL,
        PRIMARY KEY(principal, namespace, proposal_id)
      ) STRICT;
      -- SC-008 annex A2: each note that a correction replaced. Not exported: a restore starts it empty.
      CREATE TABLE IF NOT EXISTS supersessions (
        namespace TEXT NOT NULL, old_id TEXT NOT NULL, new_id TEXT NOT NULL, reason TEXT, recorded_at TEXT NOT NULL,
        PRIMARY KEY(namespace, old_id)
      ) STRICT;
      CREATE TABLE IF NOT EXISTS cortex_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;
      -- SC-014: every express answer to "this text was withdrawn", and every check skipped by name.
      CREATE TABLE IF NOT EXISTS withdrawal_overrides (
        namespace TEXT NOT NULL, record_id TEXT NOT NULL, withdrawn_id TEXT NOT NULL,
        operation TEXT NOT NULL, answer TEXT NOT NULL, recorded_at TEXT NOT NULL,
        PRIMARY KEY(namespace, record_id, withdrawn_id)
      ) STRICT;
      ${claims.SCHEMA}
    `);
    try {
      // SC-008 A1 (G6): the restore mark, created by the first open for writing and replaced by every restore.
      // Read first: an open that finds one writes nothing.
      if (this.restoreMark() === undefined) {
        this.db.prepare("INSERT OR IGNORE INTO cortex_meta VALUES('restore_mark', ?)").run(randomUUID());
      }
      // Every withdrawal the base, its ledger or the state-dir mirror knows is written to all of
      // them: while any of them survives no earlier withdrawal is silently left out (a base lost
      // together with its ledger is rebuilt from the mirror, which lives outside the database glob).
      // A store opened to restore writes no ledger before the gate has passed (SC-007 A5 rule 10).
      if (!options.exclusive) this.syncLedgers();
      fts.createSchema(this.db);
      // A base written without indexes (the preview schema, or an index dropped by hand)
      // gets them rebuilt from records before any command runs. Nothing is written otherwise.
      const missing = fts.missingIndexes(this.db);
      if (missing.length > 0) {
        this.transaction(() => {
          for (const namespace of missing) fts.rebuild(this.db, namespace);
        });
      }
      // The relevance index (SC-009): created, and rebuilt where it is not in step with records.
      if (!relevance.schemaReady(this.db) || relevance.outOfStep(this.db).length > 0) {
        this.transaction(() => {
          relevance.createSchema(this.db);
          for (const namespace of relevance.outOfStep(this.db)) relevance.rebuild(this.db, namespace);
        });
      }
    } catch (error) {
      this.db.close();
      this.lock?.release();
      throw error instanceof CortexError ? error : new CortexError('UNAVAILABLE', undefined, error);
    }
  }

  // SC-008 A1: the random value that says which restore of the database this is. It is never exported.
  restoreMark(): string | undefined {
    if (!this.db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='cortex_meta'").get()) return undefined;
    const row = this.db.prepare("SELECT value FROM cortex_meta WHERE key='restore_mark'").get();
    return row === undefined ? undefined : String(row.value);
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
    this.marks = undefined;
    const when = this.db.prepare('SELECT withdrawn_at FROM records WHERE namespace=? AND id=?');
    return this.matching(namespace, text).map(id => {
      const at = when.get(namespace, id)?.withdrawn_at;
      return {record_id: id, withdrawn_at: typeof at === 'string' ? at : null};
    });
  }

  // For a command that reads no record itself: says that the database is older than its ledger (rule 8).
  checkLedger(namespace: string): void {
    this.hiddenByLedger(namespace);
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
  // answer to "there is a note that differs only in spaces, capitals or accents".
  acceptProposal(scope: Scope, proposalId: string, payload: Record<string, unknown>, check: (mark: string | undefined) => void,
                 despite: string[] = [], keepBoth = false) {
    const provenance = object(payload.provenance);
    // A note that already holds this very text is pointed to, and no other one is created.
    const save = (): Receipt => {
      const item = observeFields({...provenance, text: payload.text, idempotency_key: proposalId,
        ...(despite.length > 0 ? {despite_withdrawal: despite} : {})});
      const {identical, similar} = this.sameText(scope.namespace, item.text);
      if (identical.length > 0) return {record_id: identical[0], version: 1, receipt: randomUUID(), existing: true};
      if (similar.length > 0 && !keepBoth) {
        throw new SimilarExists(similar, 'a note differs from this text only in spaces, capitals or accents. Nothing ' +
          'was written. To keep both, repeat the command adding --keep-both');
      }
      return this.observeItem(scope, item, 'accept')[4]();
    };
    const change = payload.operation === 'observe' ? save :
      payload.operation === 'correct' ? () => this.correct(scope, proposalId, payload, save) :
      this.revokeItem(scope, revokeFields({...payload, idempotency_key: proposalId}),
        () => this.settleDerived(scope.namespace))[4];
    return this.write(scope, 'accept', proposalId, payload, () => { check(this.restoreMark()); return change(); });
  }

  // SC-008 annex A2: retires one note and saves its replacement, inside the caller's transaction, so that
  // both happen or neither does. The reason is not called `reason` in the payload on purpose: a version that
  // does not know corrections reads every unknown proposal as a withdrawal, and refuses one without it.
  private correct(scope: Scope, proposalId: string, payload: Record<string, unknown>, save: () => Receipt): Receipt {
    const namespace = scope.namespace;
    const {record_id: id, expected_version: version, reason} = revokeFields(
      {...payload, reason: payload.change_reason, idempotency_key: proposalId});
    const text = bounded(payload.text, 65536);
    const current = this.db.prepare('SELECT rowid, version, text FROM records WHERE namespace=? AND id=?').get(namespace, id);
    if (!current) throw new CortexError('NOT_FOUND');
    if (current.version !== version) throw new CortexError('STALE_VERSION');
    if (version !== 1) throw new CortexError('ALREADY_REVOKED');
    const old = String(current.text);
    if (old.normalize('NFC') === text.normalize('NFC')) throw new CortexError('SAME_TEXT');
    // Where the new text has the mark of the old one (capitals, spaces), a mark would withdraw the new note too.
    this.withdrawRecord(namespace, id, current.rowid as number, normalise(old) !== normalise(text));
    this.settleDerived(namespace);
    const receipt = save();
    const kept = loose(reason).includes(loose(old)) ? null : reason;
    this.db.prepare('INSERT INTO supersessions VALUES(?,?,?,?,?)')
      .run(namespace, id, receipt.record_id, kept, new Date().toISOString());
    return receipt;
  }

  // The notes a reader is served that hold this text, oldest first. Reads only.
  sameText(namespace: string, text: string, except?: string): SameText {
    const rule = claims.hiddenRow(this.db, this.hiddenByLedger(namespace));
    const exact = text.normalize('NFC');
    const near = loose(text);
    const found: SameText = {identical: [], similar: []};
    for (const row of this.db.prepare(`SELECT id, text FROM records WHERE namespace=? AND version=1 AND text IS NOT NULL
      AND NOT ${rule.sql} ORDER BY recorded_at, id`).iterate(namespace, ...rule.bind(namespace))) {
      if (row.id === except) continue;
      if (String(row.text).normalize('NFC') === exact) found.identical.push(String(row.id));
      else if (loose(String(row.text)) === near) found.similar.push(String(row.id));
    }
    return found;
  }

  // What replaced what, oldest first; with `id`, only the chain of corrections that note belongs to.
  supersessions(namespace: string, id?: string): Supersession[] {
    if (!this.db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='supersessions'").get()) return [];
    const all = this.db.prepare('SELECT old_id, new_id, reason, recorded_at FROM supersessions WHERE namespace=? ORDER BY rowid')
      .all(namespace).map(row => ({...row})) as Supersession[];
    if (id === undefined) return all;
    const chain = new Set([id]);
    for (let size = 0; size !== chain.size;) {
      size = chain.size;
      for (const {old_id, new_id} of all) if (chain.has(old_id) || chain.has(new_id)) chain.add(old_id).add(new_id);
    }
    return all.filter(row => chain.has(row.old_id));
  }

  // The watermark in force, for a reply that repeats a revocation.
  watermark(namespace: string): string {
    return this.transaction(() => this.currentWatermark(namespace));
  }

  // How many other records a revocation of this one would withdraw with it; undefined past the traversal bound.
  dependents(namespace: string, id: string): number | undefined {
    if (!claims.hasClaims(this.db)) return 0;
    const below = claims.descendants(this.db, namespace, [id], this.options.traversalBound ?? claims.DEFAULT_TRAVERSAL_BOUND);
    const version = this.db.prepare('SELECT version FROM records WHERE namespace=? AND id=?');
    return below?.filter(child => version.get(namespace, child)?.version === 1).length;
  }

  // Refuses, before opening it, a database file that someone else can write, or one that was emptied:
  // its sibling ledger is only created once the base has a schema, so zero bytes beside it is a loss.
  // The ledger is looked for before the size is read, so the very first open of a base, running
  // elsewhere, cannot trip this. A restore is exempt: it recovers an empty target and has its own gate.
  // A restore running elsewhere can create the file after this open has waited for it, so an empty
  // file is refused only if it is still empty once no restore holds the lock.
  private checkDatabaseFile() {
    let file;
    try { file = statSync(this.path); } catch { return; } // absent, or SQLite reports why
    if (!file.isFile()) return;
    // Group write is normal under umask 002 for the owner's own group, so only another group counts.
    const othersWrite = (file.mode & 0o002) !== 0 || ((file.mode & 0o020) !== 0 && file.gid !== process.getgid?.());
    if (othersWrite) {
      throw new CortexError('UNAVAILABLE', 'DATABASE_OPEN_TO_OTHERS: the database file can be written by ' +
        'others or by another group. Check its content, reserve it to its owner (chmod 600) and run the command again');
    }
    if (file.size === 0 && !this.options.exclusive && this.ledgersBefore.includes(this.path + '.withdrawn')) {
      waitForRestore(this.path, this.waitMs);
      if (statSync(this.path, {throwIfNoEntry: false})?.size !== 0) return;
      throw new CortexError('UNAVAILABLE', 'DATABASE_EMPTIED: the database file is empty but its withdrawal ' +
        'ledger exists. Recover the database from a copy, or delete the empty file to start a new one');
    }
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
    this.pendingWithdrawn = [];
    this.marks = undefined;
    this.erased = [];
    try {
      const value = apply();
      this.keyReceipts();
      this.recordWithdrawn();
      this.pendingWithdrawn = [];
      this.db.exec('COMMIT');
      return value;
    } catch (error) {
      try { this.db.exec('ROLLBACK'); } catch { /* the original error is the one to report */ }
      throw error;
    } finally {
      this.pendingWithdrawn = [];
      this.settleAnnounced();
    }
  }

  // A reader must not take the lines of a write that has not committed yet for those of a database older
  // than its ledger. Best effort: without this note a reader hides those records a moment early.
  private announceWrite() {
    if (this.announced || this.ledgerPaths().length === 0) return;
    const sizes = this.ledgerPaths().map(file => { try { return statSync(file).size; } catch { return 0; } });
    try {
      try { unlinkSync(this.path + IN_FLIGHT); } catch { /* none left over */ }
      const fd = openSync(this.path + IN_FLIGHT, CREATE_NEW, 0o600);
      const note = {pid: process.pid, born: processBirth(process.pid), sizes};
      try { writeFileSync(fd, JSON.stringify(note)); } finally { closeSync(fd); }
      this.announced = true;
    } catch { /* see above */ }
  }

  private settleAnnounced() {
    if (!this.announced) return;
    this.announced = false;
    try { unlinkSync(this.path + IN_FLIGHT); } catch { /* a note of a dead or finished write is ignored */ }
  }

  // The sizes the ledgers had before the write in progress, if the process that noted it is still that
  // process and alive. A note that cannot be shown to be of a live write is a leftover of one that failed:
  // its lines count, so a doubt hides and never shows.
  private writeInProgress(): number[] | undefined {
    try {
      const {pid, born, sizes} = object(JSON.parse(readFileSync(this.path + IN_FLIGHT, 'utf8')));
      if (!Number.isSafeInteger(pid) || (pid as number) <= 0 || !Array.isArray(sizes)) return undefined;
      // A note with the number of this process that this store did not write is a leftover.
      if (pid === process.pid && !this.announced) return undefined;
      if (typeof born !== 'string' || processBirth(pid as number) !== born) return undefined;
      return sizes.map(Number);
    } catch {
      return undefined;
    }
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
    if (this.erased.length === 0) return;
    const ring = readKeyring();
    if (ring.status !== 'ok') return;
    const key = ring.keys.get(ring.current)!;
    const find = this.db.prepare(`SELECT rowid, payload_hash FROM receipts WHERE operation IN ('observe','accept')
      AND namespace=? AND json_extract(response,'$.record_id') IN (SELECT value FROM json_each(?))
      AND json_extract(response,'$.version')=1`);
    const update = this.db.prepare('UPDATE receipts SET payload_hash=? WHERE rowid=?');
    for (const namespace of new Set(this.erased.map(entry => entry.namespace))) {
      const ids = this.erased.filter(entry => entry.namespace === namespace).map(entry => entry.id);
      for (const row of find.all(namespace, JSON.stringify(ids))) {
        const stored = String(row.payload_hash);
        if (!stored.startsWith('h:')) update.run(keyedHash(ring.current, key, stored), row.rowid as number);
      }
    }
    this.erased = [];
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

  private flushWithdrawn() {
    this.recordWithdrawn();
    this.pendingWithdrawn = [];
  }

  private observeItem(scope: Scope, item: ReturnType<typeof observeFields>, operation = 'observe') {
    const {source_ref, observed_at, text, idempotency_key, despite} = item;
    return [scope, 'observe', idempotency_key, [source_ref, observed_at, text], () => {
      const answer = this.checkWithdrawn(scope.namespace, text, despite);
      const id = randomUUID();
      const table = fts.ensureIndex(this.db, scope.namespace);
      const rowid = this.insert(scope.namespace, {
        id, version: 1, source_ref, observed_at, text,
        recorded_at: new Date().toISOString(), withdrawn_at: null
      });
      fts.indexRecord(this.db, table, rowid, text);
      relevance.add(this.db, relevance.indexTable(this.db, scope.namespace)!, rowid, id, source_ref, text);
      this.recordAnswer(scope.namespace, id, operation, answer);
      return {record_id: id, version: 1, receipt: randomUUID()};
    }] as const;
  }

  // `after` runs only when this call retires the record, not on a replay.
  private revokeItem(scope: Scope, item: ReturnType<typeof revokeFields>, after: () => void) {
    const {record_id: id, expected_version: version, reason, idempotency_key} = item;
    return [scope, 'revoke', idempotency_key, [id, version, reason], () => {
      const current = this.db.prepare('SELECT rowid, version FROM records WHERE namespace=? AND id=?').get(scope.namespace, id);
      if (!current) throw new CortexError('NOT_FOUND');
      if (current.version !== version) throw new CortexError('STALE_VERSION');
      if (version !== 1) throw new CortexError('ALREADY_REVOKED');
      this.withdrawRecord(scope.namespace, id, current.rowid as number);
      after();
      return {record_id: id, version: 2, receipt: randomUUID()};
    }] as const;
  }

  // SC-010: one BEGIN IMMEDIATE transaction over the steps above. Readers go on answering while it is
  // applied: the connection was opened with cache_spill=OFF.
  inBatch<T>(scope: Scope, apply: (steps: BatchSteps) => T): T {
    const namespace = scope.namespace;
    this.hiddenByLedger(namespace);
    // The relevance index is brought into step once around the whole batch, not once per item.
    return this.transaction(() => this.maintaining(namespace, () => apply({
      observe: item => this.keyed(...this.observeItem(scope, item)),
      retire: item => this.keyed(...this.revokeItem(scope, item, () => {})),
      withdrawnCount: () => {
        const derived = claims.hasClaims(this.db) ? claims.derivedFromWithdrawn(this.db, namespace) : new Set<string>();
        const version = this.db.prepare('SELECT version FROM records WHERE namespace=? AND id=?');
        return this.pendingWithdrawn.length + [...derived].filter(id => version.get(namespace, id)?.version === 1).length;
      },
      settle: () => this.settleDerived(namespace),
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
    }), false));
  }

  private insert(namespace: string, row: RecordRow) {
    return this.db.prepare(`
      INSERT INTO records(namespace,id,version,source_ref,observed_at,recorded_at,text,withdrawn_at)
      VALUES(?,?,?,?,?,?,?,?)
    `).run(namespace, row.id, row.version, row.source_ref, row.observed_at,
      row.recorded_at, row.text, row.withdrawn_at).lastInsertRowid;
  }

  // Durable withdrawal ledger: append-only JSON lines {namespace,id}, kept in two places: next to the
  // database (<database>.withdrawn) and mirrored under a state directory outside the database's own
  // directory (CORTEX_STATE_DIR, else $XDG_STATE_HOME or ~/.local/state, then savia-cortex/withdrawn/
  // <sha256 of the absolute path>.jsonl). A bundle exported before a withdrawal still carries the text;
  // restore consults both so the text does not come back (rule 5). Both are written before COMMIT, so a
  // failed write rolls the withdrawal back; the only residue of a failed COMMIT is a tombstone that
  // over-redacts. On open each file is completed from the others and from the base, so losing the base
  // together with its sibling ledger (rm a.db*) is covered by the mirror. On another machine the operator
  // carries the ledger, and restore fails closed without it (SC-007 A5, see `gate`). An in-memory base has
  // no location, so no ledger, and cannot be a restore target.
  private ledgerPaths(): string[] {
    if (this.path === '' || this.path === ':memory:') return [];
    let real = resolve(this.path);
    try { real = realpathSync(real); } catch {
      try { real = join(realpathSync(dirname(real)), basename(real)); } catch { /* keep the resolved path */ }
    }
    const key = createHash('sha256').update(real).digest('hex');
    return [this.path + '.withdrawn', join(stateDir(), 'withdrawn', key + '.jsonl')];
  }

  // The sibling ledger (first) is required; the state-dir mirror (second) is best effort: without a
  // writable state directory the Store still opens and withdraws, and only the protection against
  // losing the base and its sibling ledger together is absent.
  private isMirror(file: string) { return file !== this.path + '.withdrawn'; }

  private cachedLedger(file: string) {
    const {ino, size, mtimeNs, ctimeNs} = statSync(file, {bigint: true});
    const stamp = `${ino}:${size}:${mtimeNs}:${ctimeNs}`;
    let cached = this.parsed.get(file);
    if (cached?.stamp !== stamp) {
      this.options.onLedgerParse?.(file);
      cached = {stamp, ...this.parseLedger(readFileSync(file, 'utf8'))};
      this.parsed.set(file, cached);
    }
    return cached;
  }

  private readLedger(file: string, strict: boolean): Entry[] {
    let cached;
    try {
      cached = this.cachedLedger(file);
    } catch (error) {
      // Strict readers (restore) fail closed with the contract's error, not a raw EACCES/EISDIR.
      if (strict) throw new CortexError('UNAVAILABLE');
      throw error;
    }
    if (strict && cached.broken.length > 0) throw new CortexError('UNAVAILABLE');
    return cached.entries;
  }

  // The lines that can be read, and those that could not be read whole.
  private parseLedger(content: string): {entries: Entry[]; broken: string[]} {
    const entries: Entry[] = [];
    const broken: string[] = [];
    for (const line of content.split('\n')) {
      if (!line) continue;
      try {
        const {namespace, id, mark} = object(JSON.parse(line));
        const marked = typeof mark === 'string' && MARK.test(mark);
        const named = typeof namespace === 'string' && typeof id === 'string';
        if (named) entries.push({namespace, id, ...(marked ? {mark} : {})});
        if (!named || (mark !== undefined && !marked)) broken.push(line);
      } catch {
        broken.push(line);
      }
    }
    return {entries, broken};
  }

  // SC-014 (review r1): a line that cannot be read whole is not passed over in silence. It is tolerated, and
  // said, only when a whole marked line of either file says the same: the same record, or for a line cut
  // short past its id, one that starts with it. Otherwise what it withdrew cannot be known: reads and
  // writes of text stop. One exception lets reads go on, and be told: the start of a line that had not got to
  // name a record, what a write leaves when it dies early (SC-007 A5).
  private checkDamage(writing: boolean): void {
    const files = this.ledgerPaths().flatMap(file => {
      try { return existsSync(file) ? [this.cachedLedger(file)] : []; } catch {
        if (!this.isMirror(file)) throw gateError('WITHDRAWAL_LEDGER_UNREADABLE');
        return [];
      }
    });
    const broken = files.flatMap(file => file.broken);
    if (broken.length === 0) return;
    const whole = files.flatMap(file => file.entries).filter(entry => entry.mark !== undefined);
    const keys = new Set(whole.map(entryKey));
    const lines = whole.map(entry => JSON.stringify(entry));
    const held = (line: string) => {
      try {
        const {namespace, id} = object(JSON.parse(line));
        return typeof namespace === 'string' && typeof id === 'string' && keys.has(entryKey({namespace, id}));
      } catch {
        return CUT_AFTER_ID.test(line) && lines.some(full => full.startsWith(line));
      }
    };
    const unheld = broken.filter(line => !held(line));
    if (unheld.some(line => writing || !namesNothing(line))) throw gateError('WITHDRAWAL_LEDGER_UNREADABLE');
    if (this.warnedDamaged) return;
    this.warnedDamaged = true;
    this.warnings.push({warning: 'WITHDRAWAL_LEDGER_DAMAGED', detail: 'the withdrawal ledger or its mirror has a ' +
      'malformed line. ' + (unheld.length === 0 ? 'Another whole line says the same. Until it is deleted nothing ' +
      'can be withdrawn or restored' : 'It does not say which record it was about, so a withdrawn record of an ' +
      'older database may be shown. Until it is repaired nothing can be saved, withdrawn or restored') +
      '. ' + RECOVERY.WITHDRAWAL_LEDGER_UNREADABLE});
  }

  private appendLedger(file: string, entries: Entry[]) {
    mkdirSync(join(file, '..'), {recursive: true, mode: 0o700});
    const text = entries.map(entry => JSON.stringify(entry) + '\n').join('');
    // A last line that lost its line feed would swallow the first entry appended to it.
    const open = text !== '' && existsSync(file) && /[^\n]$/.test(readFileSync(file, 'utf8'));
    // O_NOFOLLOW and the link count: a ledger replaced by a link, symbolic or hard, must not make the
    // store write into the other file. The count is read from the descriptor that would be written.
    const fd = openSync(file, APPEND_NO_FOLLOW, 0o600);
    try {
      if (fstatSync(fd).nlink !== 1) {
        throw new CortexError('UNAVAILABLE', 'WITHDRAWAL_LEDGER_LINKED: the withdrawal ledger has another ' +
          'hard link. Replace <database>.withdrawn with a plain copy of itself and run the command again');
      }
      appendFileSync(fd, (open ? '\n' : '') + text);
    } finally {
      closeSync(fd);
    }
  }

  // The mirror is best effort, so a failed write is not an error. A link there is reported: whoever
  // set it up would otherwise believe there is still a second copy.
  private mirrorFailed(error: unknown) {
    const {code, detail} = error as {code?: string; detail?: string};
    if (code === 'ELOOP' || detail?.startsWith('WITHDRAWAL_LEDGER_LINKED:')) this.mirrorLinked = true;
  }

  private syncLedgers() {
    const files = this.ledgerPaths();
    if (files.length === 0) return;
    // Each id once, with its mark if any file has it.
    const known = new Map<string, Entry>();
    const learn = (entry: Entry) => {
      if (entry.mark !== undefined || !known.has(entryKey(entry))) known.set(entryKey(entry), entry);
    };
    // Per file: the ids it holds, and whether it holds their mark.
    const per = files.map(file => {
      const have = new Map<string, boolean>();
      try {
        if (existsSync(file)) {
          for (const entry of this.readLedger(file, false)) {
            have.set(entryKey(entry), have.get(entryKey(entry)) === true || entry.mark !== undefined);
            learn(entry);
          }
        }
      } catch (error) { if (!this.isMirror(file)) throw error; }
      return have;
    });
    // SC-007 A5 rule 12: every record reads hide, also what derives from a withdrawn source and
    // has not been settled yet.
    for (const r of this.db.prepare(`SELECT namespace, id FROM records WHERE ${claims.WITHDRAWN_ROW}`).all()) {
      learn({namespace: String(r.namespace), id: String(r.id)});
    }
    for (const r of this.db.prepare('SELECT DISTINCT namespace FROM claim_refs WHERE derived_from IS NOT NULL').all()) {
      const namespace = String(r.namespace);
      for (const id of claims.derivedFromWithdrawn(this.db, namespace)) learn({namespace, id});
    }
    files.forEach((file, i) => {
      const missing = [...known].filter(([key, entry]) =>
        !per[i].has(key) || (entry.mark !== undefined && !per[i].get(key))).map(([, entry]) => entry);
      // The mirror is only created once something was withdrawn; the sibling ledger always exists.
      if (missing.length === 0 && (existsSync(file) || this.isMirror(file))) return;
      try { this.appendLedger(file, missing); } catch (error) {
        if (!this.isMirror(file)) throw error;
        this.mirrorFailed(error);
      }
    });
  }

  private recordWithdrawn() {
    if (this.pendingWithdrawn.length === 0) return;
    // A ledger restore would refuse takes nothing: the write fails before any file records it.
    const [sibling] = this.ledgerPaths();
    if (sibling !== undefined && existsSync(sibling)) this.strictLedger(sibling);
    this.announceWrite();
    for (const file of this.ledgerPaths()) {
      try { this.appendLedger(file, this.pendingWithdrawn); } catch (error) {
        if (!this.isMirror(file)) throw error;
        this.mirrorFailed(error);
      }
    }
  }

  private onDisk(file: string): boolean {
    try {
      statSync(file);
      return true;
    } catch (error) {
      const {code} = error as NodeJS.ErrnoException;
      return code !== 'ENOENT' && code !== 'ENOTDIR';
    }
  }

  // The entries of one ledger file; a file that cannot be read whole fails.
  private strictLedger(file: string): Entry[] {
    try {
      return this.readLedger(file, true);
    } catch {
      throw gateError('WITHDRAWAL_LEDGER_UNREADABLE');
    }
  }

  // Distinct ids of the namespace in one ledger file, in ledger order; a file that cannot be read whole fails.
  private ledgerIds(file: string, namespace: string): string[] {
    return [...new Set(this.strictLedger(file).filter(entry => entry.namespace === namespace).map(entry => entry.id))];
  }

  // Rule 9: the watermark a reply reports, from the sibling ledger (the file the operator carries). It is
  // only reported when that ledger holds everything reads hide (rule 12). A base without a location
  // has no ledger and no watermark in force: it reports the mark of what it hides, which no restore
  // accepts without a ledger that reaches it.
  private currentWatermark(namespace: string): string {
    const hidden = claims.hiddenIds(this.db, namespace);
    const [sibling] = this.ledgerPaths();
    if (sibling === undefined) return watermarkOf(hidden);
    // Read as the gate reads it, also for a namespace without records: skipping a malformed line would
    // report a shorter watermark than the one due.
    const entries = this.strictLedger(sibling);
    const ids = [...new Set(entries.filter(entry => entry.namespace === namespace).map(entry => entry.id))];
    const held = new Set(ids);
    if (hidden.some(id => !held.has(id))) throw gateError('WITHDRAWAL_LEDGER_UNREADABLE');
    return watermarkOf(ids);
  }

  // Rule 12 inside a transaction: what is derived from a withdrawn source is hidden from now on, so it
  // goes to the ledger before COMMIT even when the traversal bound leaves it to a later recomputation.
  private noteHidden(namespace: string) {
    const [sibling] = this.ledgerPaths();
    if (sibling === undefined) return;
    const hidden = claims.derivedFromWithdrawn(this.db, namespace);
    if (hidden.size === 0) return;
    const held = new Set(existsSync(sibling) ?
      this.readLedger(sibling, false).filter(entry => entry.namespace === namespace).map(entry => entry.id) : []);
    for (const entry of this.pendingWithdrawn) if (entry.namespace === namespace) held.add(entry.id);
    for (const id of hidden) if (!held.has(id)) this.pendingWithdrawn.push(this.entry(namespace, id));
  }

  // Whether any line of either ledger carries a mark: then a key has existed and is not made anew.
  private ledgersHoldMarks(): boolean {
    return this.ledgerPaths().some(file => {
      try { return existsSync(file) && this.readLedger(file, false).some(entry => entry.mark !== undefined); }
      catch { return false; }
    });
  }

  // SC-014 rule 8: ids the ledger or its mirror names that this database still holds as live: a database put
  // back from before the withdrawal, or a withdrawal that failed to commit. Reads hide them and nothing is
  // erased. What the claim rule already hides is left to that rule.
  private hiddenByLedger(namespace: string): Set<string> {
    this.checkDamage(false);
    const ids = (entries: Entry[]) => entries.filter(entry => entry.namespace === namespace).map(entry => entry.id);
    // The ledgers first, the note after: a line of a write still unfinished is then covered by it. A write
    // that finished in between is seen by asking for the live records again once the note has been read.
    const read = this.ledgerPaths().map(file => {
      try {
        return existsSync(file) ? this.readLedger(file, false) : [];
      } catch {
        if (!this.isMirror(file)) throw gateError('WITHDRAWAL_LEDGER_UNREADABLE');
        return [];
      }
    });
    let named = new Set(read.flatMap(ids));
    if (named.size === 0) return named;
    const liveAmong = (wanted: Set<string>) => this.db.prepare(`SELECT id FROM records WHERE namespace=?
      AND id IN (SELECT value FROM json_each(?)) AND NOT (${claims.WITHDRAWN_ROW})`)
      .all(namespace, JSON.stringify([...wanted])).map(row => String(row.id));
    let live = liveAmong(named);
    if (live.length === 0) return new Set();
    const sizes = this.writeInProgress();
    if (sizes !== undefined) {
      named = new Set(this.ledgerPaths().flatMap((file, index) => {
        try { return ids(this.parseLedger(readFileSync(file).subarray(0, sizes[index]).toString('utf8')).entries); }
        catch { return []; }
      }));
      live = live.filter(id => named.has(id));
    }
    // Inside a transaction no other write can commit, so this answers as before.
    live = liveAmong(new Set(live));
    if (live.length === 0) return new Set();
    const derived = claims.hasClaims(this.db) ? claims.derivedFromWithdrawn(this.db, namespace) : new Set<string>();
    const hidden = new Set(live.filter(id => !derived.has(id)));
    if (hidden.size > 0 && !this.warnedByLedger) {
      this.warnedByLedger = true;
      this.warnings.push({warning: 'WITHDRAWN_BY_LEDGER', record_ids: [...hidden].slice(0, MAX_WARNED_IDS),
        detail: `the withdrawal ledger names ${hidden.size} record(s) that this database still holds, so it is ` +
          'probably an older copy. They are not shown and nothing was erased. To erase each one, revoke it with ' +
          'expected_version 1'});
    }
    return hidden;
  }

  private marksOf(namespace: string) {
    if (this.marks?.namespace === namespace) return this.marks;
    this.checkDamage(true);
    const byMark = new Map<string, Set<string>>();
    const keyIds = new Set<string>();
    for (const file of this.ledgerPaths()) {
      let entries: Entry[];
      try { entries = existsSync(file) ? this.readLedger(file, false) : []; } catch (error) {
        if (!this.isMirror(file)) throw gateError('WITHDRAWAL_LEDGER_UNREADABLE');
        continue;
      }
      for (const {namespace: held, id, mark} of entries) {
        if (held !== namespace || mark === undefined) continue;
        keyIds.add(mark.slice(0, mark.indexOf(':')));
        byMark.set(mark, (byMark.get(mark) ?? new Set()).add(id));
      }
    }
    return this.marks = {namespace, byMark, keyIds};
  }

  // The withdrawn records of the namespace that held this text, by their marks. Fails closed when there
  // are marks and no key to compare with.
  private matching(namespace: string, text: string): string[] {
    const {byMark, keyIds} = this.marksOf(namespace);
    if (byMark.size === 0) return [];
    const ring = readKeyring();
    if (ring.status === 'absent') throw keyError('WITHDRAWAL_KEY_MISSING');
    if (ring.status === 'unreadable') throw keyError('WITHDRAWAL_KEY_UNREADABLE');
    if ([...keyIds].some(id => !ring.keys.has(id))) throw keyError('WITHDRAWAL_KEY_CHANGED');
    const found = new Set<string>();
    for (const keyId of keyIds) {
      for (const id of byMark.get(markOf(keyId, ring.keys.get(keyId)!, namespace, text)) ?? []) found.add(id);
    }
    return [...found];
  }

  // SC-014 rules 4 and 6, before a text is stored: stops at a withdrawn one unless every record that held
  // it was named, or the check was skipped by name. Returns what there is to record about the answer.
  private checkWithdrawn(namespace: string, text: string, despite: string[]): Array<[string, string]> {
    if (this.options.skipWithdrawalCheck) {
      if (this.marksOf(namespace).byMark.size === 0) return [];
      if (!this.warnings.some(warning => warning.warning === 'WITHDRAWAL_CHECK_SKIPPED')) {
        this.warnings.push({warning: 'WITHDRAWAL_CHECK_SKIPPED',
          detail: 'this command did not check for withdrawn text, as asked; the database records it'});
      }
      return [['', 'check_skipped']];
    }
    const found = this.matching(namespace, text);
    const named = new Set(despite);
    if (found.some(id => !named.has(id))) {
      throw new WithdrawnBefore(found, 'this text was withdrawn before. Nothing was written and nothing was ' +
        'deleted. To store it anyway, repeat the command naming every record in record_ids: ' +
        'despite_withdrawal in the input, or --despite-withdrawal <record_id> when accepting a proposal');
    }
    return found.map(id => [id, 'despite_withdrawal']);
  }

  private recordAnswer(namespace: string, id: string, operation: string, answer: Array<[string, string]>) {
    if (answer.length === 0) return;
    const insert = this.db.prepare('INSERT OR IGNORE INTO withdrawal_overrides VALUES(?,?,?,?,?,?)');
    const at = new Date().toISOString();
    for (const [withdrawn, how] of answer) insert.run(namespace, id, withdrawn, operation, how, at);
  }

  // SC-014 rule 1: the ledger line of a record that is being withdrawn, with the mark of its text, computed
  // while the text is still there. A withdrawal is never held back for want of a key: it applies unmarked
  // and the operator is told.
  private entry(namespace: string, id: string): Entry {
    if (this.ledgerPaths().length === 0) return {namespace, id};
    const text = this.db.prepare('SELECT text FROM records WHERE namespace=? AND id=?').get(namespace, id)?.text;
    if (typeof text !== 'string') return {namespace, id};
    let ring = readKeyring();
    if (ring.status === 'absent' && !this.ledgersHoldMarks()) ring = createKeyring();
    if (ring.status !== 'ok') {
      if (!this.warnings.some(warning => warning.warning === 'WITHDRAWAL_NOT_MARKED')) {
        this.warnings.push({warning: 'WITHDRAWAL_NOT_MARKED', detail: 'the records are withdrawn, but the withdrawal ' +
          `key is ${ring.status}: no mark was left, so this text will not be recognised if it is saved again. ` +
          'Recover withdrawal.key in the state directory (CORTEX_STATE_DIR, else ~/.local/state/savia-cortex)'});
      }
      return {namespace, id};
    }
    return {namespace, id, mark: markOf(ring.current, ring.keys.get(ring.current)!, namespace, text)};
  }

  // SC-007 A5 rules 10 and 11. Before anything is written: a ledger that was there before this restore
  // opened the database, read whole, that reaches the watermark of the operator and the one the bundle
  // carries. Returns every id any ledger file names. There is no way to skip it.
  private gate(namespace: string, carried: string | undefined): Set<string> {
    const present = this.ledgersBefore.filter(file => this.onDisk(file));
    if (present.length === 0) throw gateError('WITHDRAWAL_LEDGER_MISSING');
    const all = this.ledgerPaths().filter(file => this.onDisk(file));
    const read = new Map([...new Set([...present, ...all])].map(file => [file, this.ledgerIds(file, namespace)]));
    const required = process.env.CORTEX_WITHDRAWAL_WATERMARK;
    if (!required) throw gateError('WITHDRAWAL_WATERMARK_MISSING');
    if (!WATERMARK.test(required)) throw gateError('WITHDRAWAL_WATERMARK_INVALID');
    const marks = carried === undefined ? [required] : [required, carried];
    if (!present.some(file => marks.every(mark => reaches(read.get(file)!, mark)))) {
      throw gateError('WITHDRAWAL_LEDGER_STALE');
    }
    return new Set([...read.values()].flat());
  }

  // SC-006 revocation: the text is erased and unindexed in the caller's transaction.
  private withdrawRecord(namespace: string, id: string, rowid: number, marked = true) {
    const entry = marked ? this.entry(namespace, id) : {namespace, id};
    this.forgetInReasons(namespace, id);
    fts.unindexRecord(this.db, fts.ensureIndex(this.db, namespace), rowid);
    this.db.prepare(`
      UPDATE records SET version=2, text=NULL, withdrawn_at=? WHERE namespace=? AND id=?
    `).run(new Date().toISOString(), namespace, id);
    this.pendingWithdrawn.push(entry);
    this.erased.push({namespace, id});
  }

  // No reason of a correction keeps a copy of a text that is being withdrawn.
  private forgetInReasons(namespace: string, id: string) {
    const reasons = this.db.prepare('SELECT old_id, reason FROM supersessions WHERE namespace=? AND reason IS NOT NULL').all(namespace);
    if (reasons.length === 0) return;
    const text = this.db.prepare('SELECT text FROM records WHERE namespace=? AND id=?').get(namespace, id)?.text;
    if (typeof text !== 'string') return;
    const gone = loose(text);
    const forget = this.db.prepare('UPDATE supersessions SET reason=NULL WHERE namespace=? AND old_id=?');
    for (const row of reasons) if (loose(String(row.reason)).includes(gone)) forget.run(namespace, String(row.old_id));
  }

  // Rule 5 at recomputation: whatever still derives from a withdrawn source, past the bound of the
  // withdrawal itself or through a plain revoke, is withdrawn now. Runs inside the caller's transaction.
  private settleDerived(namespace: string) {
    if (!claims.hasClaims(this.db)) return;
    const row = this.db.prepare('SELECT rowid, version FROM records WHERE namespace=? AND id=?');
    for (const id of claims.derivedFromWithdrawn(this.db, namespace)) {
      const record = row.get(namespace, id);
      if (record?.version === 1) this.withdrawRecord(namespace, id, record.rowid as number);
    }
  }

  // Size of the export without writing it, so it can be asked after every save. Reads only.
  backupStatus(scope: Scope): BackupStatus {
    const namespace = scope.namespace;
    const records = Number(this.db.prepare('SELECT COUNT(*) AS n FROM records WHERE namespace=?').get(namespace)!.n);
    const limits = {records, max_records: MAX_BUNDLE_RECORDS, max_bytes: MAX_BUNDLE_BYTES};
    const over: BackupStatus = {state: 'over_limit', ...limits, bytes: null, notes_left: 0};
    if (records > MAX_BUNDLE_RECORDS) return over;
    const rule = claims.hiddenRow(this.db, this.hiddenByLedger(namespace));
    const rows = this.db.prepare(`
      SELECT id,version,source_ref,observed_at,recorded_at,text,withdrawn_at,${rule.sql} AS hidden
      FROM records WHERE namespace=?
    `).iterate(...rule.bind(namespace), namespace) as Iterable<RecordRow & {hidden: number}>;
    const HASH = 66; // a quoted sha256 in record_hashes or withdrawal_hashes
    let notes = 0;
    let manifest = 0;
    let withdrawn = 0;
    for (const row of rows) {
      const record = redact(row, true);
      notes += Buffer.byteLength(JSON.stringify(record), 'utf8') + HASH + 2; // two array commas
      if (record.version === 2) {
        withdrawn++;
        manifest += Buffer.byteLength(JSON.stringify({record_id: record.id, version: 2}), 'utf8') + HASH + 2;
      }
      if (notes + manifest >= MAX_BUNDLE_BYTES) return over;
    }
    const blank = '0'.repeat(64);
    const empty = Buffer.byteLength(JSON.stringify({schema_version: 2, namespace, records: [], record_hashes: [],
      withdrawals: [], withdrawal_hashes: [], watermark: `${withdrawn}:${blank}`, sha256: blank}), 'utf8');
    // A list of n entries has n-1 commas, not n.
    const bytes = empty + notes - (records ? 2 : 0) + manifest - (withdrawn ? 2 : 0);
    if (bytes >= MAX_BUNDLE_BYTES) return over;
    const slots = MAX_BUNDLE_RECORDS - records;
    const fitting = records ? Math.floor((MAX_BUNDLE_BYTES - 1 - bytes) / ((notes + manifest) / records)) : slots;
    const near = records >= BACKUP_WARN_SHARE * MAX_BUNDLE_RECORDS || bytes >= BACKUP_WARN_SHARE * MAX_BUNDLE_BYTES;
    return {state: near ? 'near_limit' : 'ok', ...limits, bytes, notes_left: Math.min(slots, fitting)};
  }

  private recompute(namespace: string): number {
    return this.transaction(() => this.maintaining(namespace, () => {
      this.settleDerived(namespace);
      return claims.recomputePending(this.db, namespace);
    }));
  }

  private search(namespace: string, query: string, limit: number, budget?: Budget) {
    // Without an index (a read-only base written before indexes) the namespace is scanned
    // with main's rule: a complete answer, the same path as queries under 3 characters.
    const table = fts.indexTable(this.db, namespace);
    // The index proposes candidates only; main's rule decides on the canonical row.
    const candidates = table && fts.indexable(query) ?
      `rowid IN (SELECT rowid FROM ${table} WHERE ${table} MATCH ?) AND` : '';
    const params = table && fts.indexable(query) ? [fts.phrase(query)] : [];
    const started = performance.now();
    if (budget) {
      // Rows the search would examine, counted up to cap+1 so the count itself is bounded.
      const examined = this.db.prepare(table && fts.indexable(query) ?
        `SELECT count(*) AS n FROM (SELECT rowid FROM ${table} WHERE ${table} MATCH ? LIMIT ?)` :
        'SELECT count(*) AS n FROM (SELECT 1 FROM records WHERE namespace=? LIMIT ?)')
        .get(...(table && fts.indexable(query) ? params : [namespace]), budget.workCap + 1);
      if (Number(examined?.n) > budget.workCap) throw new CortexError('WORK_CAP_EXCEEDED');
    }
    const rule = claims.hiddenRow(this.db, this.hiddenByLedger(namespace));
    // With candidates the rows are reached by rowid: `+` keeps SQLite from walking the whole
    // namespace through the primary key and testing each row against the candidates.
    const rows = this.db.prepare(`
      SELECT id AS record_id, version, source_ref, observed_at FROM records
      WHERE ${candidates} ${candidates ? '+' : ''}namespace=? AND text IS NOT NULL AND instr(lower(text),lower(?))>0 AND NOT ${rule.sql}
      ORDER BY recorded_at DESC, id ASC LIMIT ?
    `).all(...params, namespace, query, ...rule.bind(namespace), limit + 1);
    // A running statement cannot be interrupted, so a late answer is dropped whole, never returned.
    if (budget && performance.now() - started > budget.deadlineMs) throw new CortexError('DEADLINE_EXCEEDED');
    return rows;
  }

  // SC-009: relevance search. It answers only from an index in step with the canonical tables,
  // read in one snapshot; it never falls back to literal matching.
  // The deadline covers the whole call and the work cap counts every record matching any term,
  // before the floor. Past either one the call fails: never a partial list.
  private find(namespace: string, query: string, limit: number, budget?: Budget) {
    const started = performance.now();
    const inTime = () => {
      if (budget && performance.now() - started > budget.deadlineMs) throw new CortexError('DEADLINE_EXCEEDED');
    };
    // Terms are checked first: a bad query is refused before any store read.
    const words = relevance.queryTerms(query);
    if (words.searched.length > relevance.RULES.maxTerms) throw new CortexError('INVALID_INPUT');
    if (!this.readOnly && !relevance.syncedTable(this.db, namespace)) {
      this.transaction(() => relevance.ensure(this.db, namespace));
    }
    let answer = this.findInReadSnapshot(namespace, words, limit, inTime, budget?.workCap);
    // The index does not match the records: a writable store rebuilds it, a reader cannot answer.
    if (answer === undefined && !this.readOnly) {
      this.transaction(() => relevance.rebuild(this.db, namespace));
      answer = this.findInReadSnapshot(namespace, words, limit, inTime, budget?.workCap);
    }
    if (answer === undefined) throw new CortexError('UNAVAILABLE');
    inTime();
    return answer;
  }

  private findInReadSnapshot(namespace: string, words: {searched: string[]; ignored: string[]}, limit: number,
    inTime: () => void, workCap?: number) {
    this.db.exec('BEGIN');
    try {
      return this.findInSnapshot(namespace, words, limit, inTime, workCap);
    } finally {
      this.db.exec('COMMIT');
    }
  }

  // Compared once per state of the file: `data_version` moves with every commit of another
  // connection, and this connection writes the index only together with the records.
  private indexMatches(table: string, namespace: string, inTime: () => void): boolean {
    const version = Number(this.db.prepare('PRAGMA data_version').get()!.data_version);
    let progress = this.compared.get(namespace);
    if (progress?.version !== version) {
      progress = {version, after: null, done: false};
      this.compared.set(namespace, progress);
    }
    if (progress.done) return true;
    if (!relevance.faithful(this.db, table, namespace, inTime, progress)) {
      this.compared.delete(namespace);
      return false;
    }
    progress.done = true;
    return true;
  }

  // Undefined when the index does not match the records.
  private findInSnapshot(namespace: string, words: {searched: string[]; ignored: string[]}, limit: number,
    inTime: () => void, workCap?: number) {
    const table = relevance.syncedTable(this.db, namespace);
    if (!table && this.db.prepare('SELECT 1 FROM records WHERE namespace=? LIMIT 1').get(namespace)) {
      throw new CortexError('UNAVAILABLE');
    }
    if (table && !this.indexMatches(table, namespace, inTime)) return undefined;
    const required = relevance.requiredMatches(words.searched.length);
    const answer = (hits: Array<Record<string, unknown>>) => ({
      outcome: words.searched.length === 0 ? 'no_searchable_terms' : hits.length > 0 ? 'matches' : 'nothing_relevant',
      terms: words.searched, ignored_terms: words.ignored, required_matches: required,
      hits: hits.slice(0, limit), truncated: hits.length > limit,
    });
    if (!table || words.searched.length === 0) return answer([]);
    const anyTerm = words.searched.map(relevance.expression).join(' OR ');
    if (workCap !== undefined) {
      // Counted up to cap+1, so the count itself is bounded.
      const examined = this.db.prepare(`SELECT count(*) AS n FROM (SELECT rowid FROM ${table} WHERE ${table} MATCH ? LIMIT ?)`)
        .get(anyTerm, workCap + 1);
      if (Number(examined?.n) > workCap) throw new CortexError('WORK_CAP_EXCEEDED');
      inTime();
    }
    const matched = relevance.matches(this.db, table, words.searched, inTime);
    inTime();
    // SC-014 rule 8: the index of a database older than its ledger still holds what was withdrawn. It is
    // taken out before the floor, so that it does not count for its document either.
    const named = this.hiddenByLedger(namespace);
    if (named.size > 0) {
      for (const row of this.db.prepare(`SELECT rowid AS key FROM records WHERE namespace=?
        AND id IN (SELECT value FROM json_each(?))`).all(namespace, JSON.stringify([...named]))) {
        matched.delete(Number(row.key));
      }
      inTime();
    }
    const documents = new Map(this.db.prepare(`SELECT rowid AS key, source_ref FROM records
      WHERE rowid IN (SELECT rowid FROM ${table} WHERE ${table} MATCH ?)`).all(anyTerm)
      .map(row => [Number(row.key), String(row.source_ref)]));
    const relevant = relevance.aboveFloor(matched, documents, required);
    inTime();
    if (relevant.size === 0) return answer([]);
    const rule = claims.hiddenRow(this.db);
    const {titleWeight, bodyWeight} = relevance.RULES;
    const ranked = this.db.prepare(`
      WITH matched AS MATERIALIZED (
        SELECT rowid AS key, record_id, bm25(${table}, ${titleWeight}, ${bodyWeight}) AS score
        FROM ${table} WHERE ${table} MATCH ?
      )
      SELECT m.key, m.record_id AS indexed_id, id AS record_id, version, source_ref, observed_at, ${rule.sql} AS hidden
      FROM matched m LEFT JOIN records ON records.rowid=m.key AND namespace=?
      ORDER BY m.score, recorded_at DESC, id ASC
    `).iterate(anyTerm, ...rule.bind(namespace), namespace);
    const hits: Array<Record<string, unknown>> = [];
    for (const {key, indexed_id, hidden, ...hit} of ranked) {
      inTime();
      const terms = relevant.get(Number(key));
      if (!terms) continue;
      // Every hit is the canonical row of what was indexed, and visible: otherwise the index diverged.
      if (hit.record_id !== indexed_id || hidden) throw new CortexError('UNAVAILABLE');
      hits.push({...hit, matched_terms: terms});
      if (hits.length > limit) break;
    }
    return answer(hits);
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
          for (const record of derived) {
            if (!this.db.prepare('SELECT 1 FROM records WHERE namespace=? AND id=?').get(namespace, record)) throw new CortexError('NOT_FOUND');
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
        const receipt = this.write(scope, operation, key, [ids, group ?? null, reason], () => {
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
          const live: string[] = [];
          for (const id of targets) {
            const row = this.db.prepare('SELECT rowid, version FROM records WHERE namespace=? AND id=?').get(namespace, id);
            if (!row) throw new CortexError('NOT_FOUND');
            if (row.version === 1) { this.withdrawRecord(namespace, id, row.rowid as number); live.push(id); }
          }
          const withdrawal = randomUUID();
          this.db.prepare('INSERT INTO withdrawals VALUES(?,?,?,?)').run(namespace, withdrawal, reason, new Date().toISOString());
          for (const id of targets) this.db.prepare('INSERT INTO withdrawal_sources VALUES(?,?,?)').run(namespace, withdrawal, id);
          this.noteHidden(namespace);
          const marked = claims.markDependents(this.db, namespace, live, bound, below === undefined);
          return {record_id: withdrawal, withdrawal_id: withdrawal, version: 2, withdrawn: live.length,
            claims_marked: marked, receipt: randomUUID()} as Receipt;
        }, stored => { watermark = this.currentWatermark(namespace); return stored; });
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
    const data = object(input);
    if (data.namespace !== undefined && data.namespace !== scope.namespace) {
      throw new CortexError('UNAUTHORIZED');
    }
    const namespace = scope.namespace;
    // A command on a database older than its ledger says so, whatever it does.
    if (operation !== 'restore') this.hiddenByLedger(namespace);
    switch (operation) {
      case 'observe':
        return this.write(...this.observeItem(scope, observeFields(data)));
      case 'search': {
        const query = bounded(data.query, 1024);
        const limit = integer(data.limit, 1, 50);
        const rows = this.search(namespace, query, limit, budget);
        return {hits: rows.slice(0, limit), truncated: rows.length > limit};
      }
      case 'find':
        return this.find(namespace, bounded(data.query, 1024), integer(data.limit, 1, 50), budget);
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
        const shown = redact(row);
        return {record_id: shown.id, version: shown.version, source_ref: shown.source_ref, observed_at: shown.observed_at,
          recorded_at: shown.recorded_at, text: shown.text, withdrawn_at: shown.withdrawn_at};
      }
      case 'revoke':
        return this.write(...this.revokeItem(scope, revokeFields(data), () => this.settleDerived(namespace)),
          receipt => ({...receipt, watermark: this.currentWatermark(namespace)}));
      case 'claim_add': case 'claim_group': case 'claim_view': case 'withdraw': case 'recompute':
        return this.claimCommand(scope, operation, data);
      case 'export': {
        const records: RecordRow[] = [];
        let bytes = 0;
        const rule = claims.hiddenRow(this.db, this.hiddenByLedger(namespace));
        const rows = this.db.prepare(`
          SELECT id,version,source_ref,observed_at,recorded_at,text,withdrawn_at,${rule.sql} AS hidden
          FROM records WHERE namespace=? ORDER BY id LIMIT ?
        `).iterate(...rule.bind(namespace), namespace, MAX_BUNDLE_RECORDS + 1) as Iterable<RecordRow & {hidden: number}>;
        for (const row of rows) {
          const record = validateRecord(redact(row, true));
          bytes += Buffer.byteLength(JSON.stringify(record), 'utf8');
          if (records.length === MAX_BUNDLE_RECORDS || bytes > MAX_BUNDLE_BYTES) throw this.exportRefusal(namespace);
          records.push(record);
        }
        // Rule 1: the manifest names what this bundle carries withdrawn, derived sources included.
        const withdrawals = records.filter(record => record.version === 2)
          .map(record => ({record_id: record.id, version: record.version}));
        // Rule 12: the ledger is completed before a watermark is read from it.
        if (!this.readOnly) {
          try { this.syncLedgers(); } catch (error) {
            // Only file system errors are about the ledger; a busy database keeps its own error.
            if ((error as NodeJS.ErrnoException).syscall === undefined) throw error;
            throw new CortexError('UNAVAILABLE', `WITHDRAWAL_LEDGER_UNREADABLE: ${RECOVERY.WITHDRAWAL_LEDGER_UNREADABLE}`, error);
          }
        }
        const bundle = {schema_version: 2, namespace, records, record_hashes: records.map(sha),
          withdrawals, withdrawal_hashes: withdrawals.map(sha), watermark: this.currentWatermark(namespace)};
        const result = {...bundle, sha256: sha(bundle)};
        if (Buffer.byteLength(JSON.stringify(result), 'utf8') >= MAX_BUNDLE_BYTES) throw this.exportRefusal(namespace);
        return result;
      }
      case 'restore': {
        const version = data.schema_version;
        if ((version !== 1 && version !== 2) || data.namespace !== namespace ||
            !Array.isArray(data.records) || data.records.length > MAX_BUNDLE_RECORDS) {
          throw new CortexError('INVALID_BUNDLE');
        }
        let records: RecordRow[];
        try {
          records = data.records.map(validateRecord);
        } catch (error) {
          if (!(error instanceof CortexError)) throw error;
          throw new CortexError('INVALID_BUNDLE');
        }
        const record_hashes = records.map(sha);
        const sealed = version === 1 ? {schema_version: 1, namespace, records, record_hashes} :
          {schema_version: 2, namespace, records, record_hashes, withdrawals: data.withdrawals,
            withdrawal_hashes: data.withdrawal_hashes, watermark: data.watermark};
        if (!Array.isArray(data.record_hashes) ||
            data.record_hashes.length !== record_hashes.length ||
            record_hashes.some((hash, index) => hash !== (data.record_hashes as unknown[])[index]) ||
            data.sha256 !== sha(sealed) ||
            new Set(records.map(row => row.id)).size !== records.length ||
            // A bundle with a manifest is v2; a v1 one that carries a manifest would have it ignored.
            (version === 1 && data.withdrawals !== undefined)) {
          throw new CortexError('INVALID_BUNDLE');
        }
        const named = version === 2 ? manifestIds(data, records) : new Set<string>();
        // Restore owns the lock for as long as it runs; a store opened without it takes it now
        // and gives it back whatever the outcome.
        const own = this.lock ? undefined : acquireRestoreLock(this.path, this.waitMs);
        this.restoring = true;
        try {
          return this.restoreLocked(namespace, records, named, version === 2 ? data.watermark as string : undefined);
        } finally {
          this.restoring = false;
          own?.release();
        }
      }
      case 'status':
        return {backup: this.backupStatus(scope)};
      default:
        throw new CortexError('INVALID_INPUT');
    }
  }

  private exportRefusal(namespace: string): CortexError {
    const row = this.db.prepare('SELECT COUNT(*) AS n FROM records WHERE namespace=?').get(namespace)!;
    return exportLimit(Number(row.n));
  }

  // SC-014 on `restore`: a record that would come back with a text withdrawn under another identifier, one
  // that neither the ledger nor the manifest names, stops the restore unless the operator keeps it by name.
  private checkRestored(namespace: string, records: RecordRow[]) {
    const keep = new Set(this.options.keep);
    const stopped: string[] = [];
    let skipped = false;
    for (const record of records) {
      if (this.options.skipWithdrawalCheck) {
        skipped ||= this.checkWithdrawn(namespace, record.text!, []).length > 0;
        continue;
      }
      const found = this.matching(namespace, record.text!);
      if (found.length === 0) continue;
      if (!keep.has(record.id)) stopped.push(record.id);
      else this.recordAnswer(namespace, record.id, 'restore', found.map(id => [id, 'kept']));
    }
    if (skipped) this.recordAnswer(namespace, '', 'restore', [['', 'check_skipped']]);
    if (stopped.length > 0) {
      throw new WithdrawnBefore(stopped, 'records of this bundle hold a text that was withdrawn under another ' +
        'identifier. Nothing was restored and nothing was deleted. To keep them, run restore again adding ' +
        '--keep <record_id> for each one in record_ids');
    }
  }

  private restoreLocked(namespace: string, records: RecordRow[], named: Set<string>, carried: string | undefined) {
    return this.transaction(() => {
      if (this.db.prepare('SELECT 1 FROM records LIMIT 1').get() ||
          this.db.prepare('SELECT 1 FROM receipts LIMIT 1').get()) {
        throw new CortexError('TARGET_NOT_EMPTY');
      }
      const withdrawn = this.gate(namespace, carried);
      for (const id of named) withdrawn.add(id);
      this.checkRestored(namespace, records.filter(record => record.version === 1 && !withdrawn.has(record.id)));
      const now = new Date().toISOString();
      for (const record of records) {
        this.insert(namespace, record.version === 1 && withdrawn.has(record.id) ?
          {...record, version: 2, text: null, withdrawn_at: now} : record);
      }
      fts.rebuild(this.db, namespace);
      relevance.rebuild(this.db, namespace);
      this.syncLedgers();
      // SC-008 A1 (G7): in the same transaction as the records, so no proposal store can miss the restore.
      this.db.prepare("INSERT OR REPLACE INTO cortex_meta VALUES('restore_mark', ?)").run(randomUUID());
      this.pause?.();
      return {restored: records.length};
    });
  }
}
