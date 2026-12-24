import { createHash, randomUUID } from 'node:crypto';
import { closeSync, constants, fchmodSync, fstatSync, lstatSync, openSync, readFileSync, readlinkSync, realpathSync, statSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { CortexError } from './errors.ts';
import { appendLines, mirrorPath } from './ledger.ts';
import { bounded, integer, object, scopeFrom, timestamp } from './store.ts';

// SC-008 decision 1 (option A): proposals live in a database of their own, so the process that
// writes them never needs a write handle on the main database. This module opens only its own
// file and never opens the main one; the main path is used to refuse a proposal path that is,
// or resolves to, the same file. The MCP proposal tools create through it (src/mcp_propose.ts);
// no acceptance command is built on it yet.

type Scope = {principal: string; namespace: string};
type Tool = 'observe' | 'revoke';
// CLOCK_BEHIND is never stored: a PENDING proposal dated after the clock is shown as held, not offered.
export type ProposalState = 'PENDING' | 'ACCEPTED' | 'REJECTED' | 'EXPIRED' | 'FAILED' | 'CLOCK_BEHIND';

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
// How far before its creation the clock may read, for a clock that is being corrected.
const CLOCK_TOLERANCE_MS = 60_000;
// Beside the store: which proposals have ended, so that an older copy of it cannot offer them again.
const DECIDED = '.decided';
type Decision = {id: string; state: string; decided_at: string; failure_code: string | null};

export type ProposalOptions = {
  mainPath: string;
  now?: () => number;
  ttlMs?: number;
  maxPending?: number;
  maxBytes?: number;
  // Longest wait for another process's lock on the proposal file; BUSY_MS by default.
  busyMs?: number;
  // Environment the TTL is read from; the process environment by default.
  env?: Record<string, string | undefined>;
  // Test seam: runs between the checks on the path and the open of the database.
  beforeOpen?: () => void;
};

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

function refuseMainDatabase(proposals: string, main: string) {
  const target = finalTarget(proposals);
  const mainTarget = finalTarget(main);
  const refuse = () => new CortexError('INVALID_INPUT', 'proposal store path is the main database or one of its files');
  if (target === mainTarget) throw refuse();
  for (const suffix of ['-wal', '-shm', '-journal', '.restore-lock', '.withdrawn', '.withdrawn-committed']) if (target === mainTarget + suffix) throw refuse();
  if (finalTarget(proposals + DECIDED) === mainTarget) throw refuse();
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

// The canonical payload is every input field except the key; its hash is what acceptance binds to.
// Exported so that a caller can refuse a bad shape or size before any storage access.
export function checkProposal(tool: unknown, input: unknown): {payload: Record<string, unknown>; key: string} {
  const data = object(input);
  if (tool === 'observe') {
    only(data, ['text', 'provenance', 'idempotency_key', 'expected_version']);
    const payload = {operation: 'observe', text: bounded(data.text, 65536), provenance: provenance(data.provenance),
      expected_version: integer(data.expected_version, 0, 0)};
    return {payload, key: bounded(data.idempotency_key, 256)};
  }
  if (tool === 'revoke') {
    only(data, ['record_id', 'expected_version', 'reason', 'provenance', 'idempotency_key']);
    const payload = {operation: 'revoke', record_id: bounded(data.record_id, 128),
      expected_version: integer(data.expected_version, 1, Number.MAX_SAFE_INTEGER),
      reason: bounded(data.reason, 1024), provenance: provenance(data.provenance)};
    return {payload, key: bounded(data.idempotency_key, 256)};
  }
  throw new CortexError('INVALID_INPUT');
}

const COLUMNS = `id, principal, namespace, operation, state, payload_hash, payload, proposed_at, expires_at,
  decided_at, failure_code, client_name, client_version`;

type Row = Record<string, unknown>;

function summary(row: Row, now: number): ProposalSummary {
  const held = row.state === 'PENDING' && Date.parse(String(row.proposed_at)) > now + CLOCK_TOLERANCE_MS;
  const named = row.client_name !== null || row.client_version !== null;
  return {
    proposal_id: String(row.id), principal: String(row.principal), namespace: String(row.namespace),
    operation: row.operation as Tool, state: (held ? 'CLOCK_BEHIND' : row.state) as ProposalState, payload_hash: String(row.payload_hash),
    proposed_at: String(row.proposed_at), expires_at: String(row.expires_at),
    decided_at: row.decided_at === null ? null : String(row.decided_at),
    failure_code: row.failure_code === null ? null : String(row.failure_code),
    client: named ? {name: row.client_name === null ? null : String(row.client_name),
      version: row.client_version === null ? null : String(row.client_version)} : null,
  };
}

export class ProposalStore {
  private readonly db: DatabaseSync;
  private readonly now: () => number;
  private readonly ttlMs: number;
  private readonly maxPending: number;
  private readonly maxBytes: number;
  // The record of decisions: beside the store (required) and its mirror (best effort).
  private readonly records: string[];

  constructor(path: string, options: ProposalOptions) {
    this.now = options.now ?? Date.now;
    this.ttlMs = options.ttlMs === undefined ? proposalTtlFromEnv(options.env ?? process.env) : integer(options.ttlMs, 1, MAX_TTL_MS);
    this.maxPending = options.maxPending === undefined ? MAX_PENDING_PER_PRINCIPAL :
      integer(options.maxPending, 1, MAX_PENDING_PER_PRINCIPAL);
    this.maxBytes = options.maxBytes === undefined ? MAX_STORE_BYTES : integer(options.maxBytes, 1, MAX_STORE_BYTES);
    if (typeof path !== 'string' || !path || typeof options.mainPath !== 'string' || !options.mainPath) {
      throw new CortexError('INVALID_INPUT');
    }
    // Everything above this line runs before the proposal file exists.
    refuseMainDatabase(path, options.mainPath);
    this.records = [path + DECIDED, mirrorPath('decided', path)];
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
      const busyMs = options.busyMs === undefined ? BUSY_MS : integer(options.busyMs, 0, BUSY_MS);
      this.db.exec(`PRAGMA busy_timeout = ${busyMs}`);
      // Erased text must not linger in freed pages of the file.
      this.db.exec('PRAGMA secure_delete = ON');
      this.db.exec(SCHEMA);
      const pageSize = Number(this.db.prepare('PRAGMA page_size').get()?.page_size);
      this.db.exec(`PRAGMA max_page_count = ${Math.max(1, Math.floor(this.maxBytes / pageSize))}`);
    } catch (error) {
      this.db.close();
      throw new CortexError('UNAVAILABLE', undefined, error);
    }
  }

  close() {
    this.db.close();
  }

  private iso(): string {
    return new Date(this.now()).toISOString();
  }

  private transaction<T>(apply: () => T): T {
    try {
      this.db.exec('BEGIN IMMEDIATE');
    } catch (error) {
      throw new CortexError('UNAVAILABLE', undefined, error);
    }
    try {
      const recorded = this.obeyDecisions();
      this.sweep();
      const value = apply();
      this.recordDecisions(recorded);
      this.db.exec('COMMIT');
      return value;
    } catch (error) {
      try { this.db.exec('ROLLBACK'); } catch { /* the original error is the one to report */ }
      if (error instanceof CortexError) throw error;
      const full = (error as {errcode?: unknown}).errcode === SQLITE_FULL;
      throw new CortexError(full ? 'LIMIT_EXCEEDED' : 'UNAVAILABLE', undefined, error);
    }
  }

  // Ends what a record of decisions already ended: the store may be an older copy. Returns what each
  // record holds. A malformed line is skipped; the other copy covers it.
  private obeyDecisions(): Set<string>[] {
    const decisions = new Map<string, Decision>();
    const held = this.records.map((file, i) => {
      const ids = new Set<string>();
      let content = '';
      try { content = readFileSync(file, 'utf8'); } catch (error) {
        if (i === 0 && (error as NodeJS.ErrnoException).code !== 'ENOENT') throw new CortexError('UNAVAILABLE', undefined, error);
      }
      for (const line of content.split('\n')) {
        try {
          const entry = JSON.parse(line) as Decision;
          if (typeof entry.id !== 'string' || !['ACCEPTED', 'REJECTED', 'EXPIRED', 'FAILED'].includes(entry.state)) continue;
          ids.add(entry.id);
          decisions.set(entry.id, entry);
        } catch { /* an empty or cut line */ }
      }
      return ids;
    });
    const end = this.db.prepare(`UPDATE proposals SET state=?, decided_at=?, failure_code=?,
      payload=CASE WHEN ? IN ('REJECTED','EXPIRED') THEN NULL ELSE payload END WHERE id=? AND state='PENDING'`);
    for (const row of this.db.prepare(`SELECT id FROM proposals WHERE state='PENDING'`).all()) {
      const entry = decisions.get(String(row.id));
      if (entry) end.run(entry.state, String(entry.decided_at), entry.failure_code ?? null, entry.state, entry.id);
    }
    return held;
  }

  // Writes, before COMMIT, the ended proposals a record lacks: ids, states and times, never text.
  private recordDecisions(held: Set<string>[]) {
    const ended = this.db.prepare(`SELECT id, state, decided_at, failure_code FROM proposals
      WHERE state<>'PENDING'`).all() as Decision[];
    this.records.forEach((file, i) => {
      const missing = ended.filter(entry => !held[i].has(entry.id));
      if (missing.length === 0) return;
      try {
        appendLines(file, missing, 'PROPOSAL_DECISIONS_LINKED: the record of proposal decisions has another hard link');
      } catch (error) {
        if (i === 0) throw error instanceof CortexError ? error : new CortexError('UNAVAILABLE', undefined, error);
      }
    });
  }

  // Lazy expiry (decision 3): runs inside every operation, never in the background. The text is
  // erased at the moment of expiry; only the hash and the metadata stay.
  private sweep() {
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
      // One reading of the clock, so the lifetime is exactly the configured one.
      const at = this.now();
      const proposedAt = new Date(at).toISOString();
      const receipt: ProposalReceipt = {
        schema_version: 1, proposal_id: randomUUID(), operation, state: 'PENDING', payload_hash: hash,
        proposed_at: proposedAt, expires_at: new Date(at + this.ttlMs).toISOString(), receipt: randomUUID(),
      };
      this.db.prepare(`INSERT INTO proposals(id, principal, namespace, operation, idempotency_key, state,
        payload_hash, payload, proposed_at, expires_at, decided_at, failure_code, client_name, client_version, receipt)
        VALUES(?,?,?,?,?,'PENDING',?,?,?,?,NULL,NULL,?,?,?)`).run(
        receipt.proposal_id, principal, namespace, operation, key, hash, payloadJson, proposedAt,
        receipt.expires_at, clientName, clientVersion, JSON.stringify(receipt));
      return receipt;
    });
  }

  list(filter: {namespace?: string; state?: ProposalState} = {}): ProposalSummary[] {
    return this.transaction(() => {
      // Anonymous parameters only: numbered ones are not bound the same way on every supported Node.js.
      const where: string[] = [];
      const params: string[] = [];
      if (filter.namespace !== undefined) { where.push('namespace=?'); params.push(filter.namespace); }
      const rows = this.db.prepare(`SELECT ${COLUMNS} FROM proposals
        ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY proposed_at, rowid`).all(...params);
      // Filtered on the state shown, which a clock set back changes.
      const now = this.now();
      return rows.map(row => summary(row, now)).filter(entry => filter.state === undefined || entry.state === filter.state);
    });
  }

  show(id: string): ProposalView {
    const wanted = bounded(id, 128);
    return this.transaction(() => {
      const row = this.db.prepare(`SELECT ${COLUMNS} FROM proposals WHERE id=?`).get(wanted);
      if (!row) throw new CortexError('NOT_FOUND');
      // Acceptance binds to the hash (SC-008): a text that no longer matches it is not shown under it.
      const payload = row.payload === null ? null : JSON.parse(String(row.payload));
      if (payload !== null && sha(payload) !== row.payload_hash) throw new CortexError('UNAVAILABLE');
      return {...summary(row, this.now()), payload};
    });
  }

  // The operator turns a proposal down. The text goes; the hash and the metadata stay (SC-008).
  reject(id: string): void {
    const wanted = bounded(id, 128);
    this.transaction(() => {
      const row = this.db.prepare('SELECT state FROM proposals WHERE id=?').get(wanted);
      if (!row) throw new CortexError('NOT_FOUND');
      if (row.state !== 'PENDING') throw new CortexError('NOT_PENDING');
      this.db.prepare(`UPDATE proposals SET state='REJECTED', payload=NULL, decided_at=? WHERE id=?`).run(this.iso(), wanted);
    });
  }

  // A restore or import of a namespace ends its pending proposals: they may target versions that
  // no longer exist. Returns how many were ended.
  invalidateNamespace(namespace: string): number {
    const name = bounded(namespace, 128);
    return this.transaction(() => Number(this.db.prepare(`UPDATE proposals SET state='FAILED',
      failure_code='NAMESPACE_RESTORED', decided_at=? WHERE namespace=? AND state='PENDING'`).run(this.iso(), name).changes));
  }
}

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS proposals (
    id TEXT PRIMARY KEY, principal TEXT NOT NULL, namespace TEXT NOT NULL,
    operation TEXT NOT NULL CHECK (operation IN ('observe','revoke')),
    idempotency_key TEXT NOT NULL,
    state TEXT NOT NULL CHECK (state IN ('PENDING','ACCEPTED','REJECTED','EXPIRED','FAILED')),
    payload_hash TEXT NOT NULL, payload TEXT,
    proposed_at TEXT NOT NULL, expires_at TEXT NOT NULL, decided_at TEXT, failure_code TEXT,
    client_name TEXT, client_version TEXT, receipt TEXT NOT NULL,
    UNIQUE(principal, namespace, operation, idempotency_key)
  ) STRICT;
  CREATE INDEX IF NOT EXISTS proposals_pending ON proposals(principal, namespace, state);
  CREATE TRIGGER IF NOT EXISTS proposals_immutable BEFORE UPDATE ON proposals
  BEGIN
    SELECT RAISE(ABORT, 'proposal is immutable') WHERE OLD.state <> 'PENDING'
      OR NEW.id IS NOT OLD.id OR NEW.principal IS NOT OLD.principal OR NEW.namespace IS NOT OLD.namespace
      OR NEW.operation IS NOT OLD.operation OR NEW.idempotency_key IS NOT OLD.idempotency_key
      OR NEW.payload_hash IS NOT OLD.payload_hash OR NEW.proposed_at IS NOT OLD.proposed_at
      OR NEW.expires_at IS NOT OLD.expires_at OR NEW.receipt IS NOT OLD.receipt
      OR NEW.client_name IS NOT OLD.client_name OR NEW.client_version IS NOT OLD.client_version
      OR (NEW.payload IS NOT OLD.payload AND NOT (NEW.payload IS NULL AND NEW.state IN ('REJECTED','EXPIRED')))
      OR (NEW.state = 'PENDING' AND (NEW.decided_at IS NOT NULL OR NEW.failure_code IS NOT NULL));
  END;
`;
