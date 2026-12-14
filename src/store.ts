import { createHash, randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import * as claims from './claims.ts';
import * as fts from './fts.ts';
import { CortexError } from './errors.ts';
import { acquireRestoreLock, READ_RESTORE_WAIT_MS, RESTORE_WAIT_MS, type RestoreLock, waitForRestore } from './restore_lock.ts';
import { fts5Problem } from './runtime.ts';

export { CortexError };
import type { Budget } from './mcp_budget.ts';

type Dict = Record<string, unknown>;
type Scope = { principal: string; namespace: string };
type RecordRow = {
  id: string; version: number; source_ref: string; observed_at: string;
  recorded_at: string; text: string | null; withdrawn_at: string | null;
};
type Receipt = { record_id: string; version: number; receipt: string };
type Command = 'observe' | 'search' | 'get' | 'revoke' | 'export' | 'restore' |
  'claim_add' | 'claim_group' | 'claim_view' | 'withdraw' | 'recompute';
const MAX_BUNDLE_RECORDS = 4096;
export const MAX_BUNDLE_BYTES = 8 * 1024 * 1024;

// How long a connection waits for another process's write lock before failing with
// UNAVAILABLE (cause SQLITE_BUSY). A restore holds the lock for several back-to-back commits
// (schema, then data) and each commit is bound by fsync, so on a slow or shared disk the sum
// outlasted the old 3 s and a racing observe failed (CI run 48041144262). The wait stays
// bounded: it never retries forever and never turns the failure into a success.
export const BUSY_TIMEOUT_MS = 10_000;
// A read-only store belongs to the MCP server, whose single thread cannot answer anything
// else while it waits, so it keeps the shorter wait (tests/mcp_live_visibility.test.ts).
export const READ_BUSY_TIMEOUT_MS = 3_000;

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

// Unicode White_Space at the ends of a text (JS `\s` lacks U+0085).
const OUTER_SPACE = /^[\s\u0085]+|[\s\u0085]+$/gu;

// The statement/source comparison key: NFC, outer Unicode whitespace removed, then full case
// folding. JS has no fold primitive; upper-then-lower expands what folding expands (ß to ss,
// final sigma) and is normalised again because case mapping can denormalise. It can only match
// more texts than folding does, which for a withdrawal rule means withholding more, never less.
export function foldStatement(value: string): string {
  return value.normalize('NFC').replace(OUTER_SPACE, '').toUpperCase().toLowerCase().normalize('NFC');
}

function sha(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

export function scopeFrom(value: unknown): Scope {
  const config = object(value);
  return {principal: bounded(config.principal, 128), namespace: bounded(config.namespace, 128)};
}

// How a record is shown to any reader: a row the visibility rule hides (claims.hiddenRow, selected as
// `hidden`) is shown as withdrawn, without its text, whether or not the withdrawal has been settled.
// A row already stored as withdrawn is left as stored: export re-validates it and fails closed if its
// text survived, while `get` never serves text of a hidden row.
// The withdrawal date of a hidden live row is the persisted one of the withdrawal that caused it
// (`since`), so two reads with no write in between return the same bytes.
function redact(row: RecordRow & {hidden: number}, keepStored = false,
  since: (id: string) => string | undefined = () => undefined): RecordRow {
  const {hidden, ...record} = row;
  if (hidden && record.version === 1) {
    return {...record, version: 2, text: null, withdrawn_at: since(record.id) || record.recorded_at};
  }
  return hidden && !keepStored ? {...record, text: null} : record;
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

export type StoreOptions = {
  // Take the exclusive restore lock before the database is opened and keep it until close().
  // The CLI sets it for `restore`, so even the schema statements of the open are covered.
  exclusive?: boolean;
  // Longest wait for a restore that holds the lock; default RESTORE_WAIT_MS (READ_ for a
  // read-only store). Past it the open fails with RESTORE_IN_PROGRESS.
  restoreWaitMs?: number;
  // Test seam: called inside a restore while the lock is held and its transaction is open.
  pauseWhileLocked?: () => void;
  // Test seams of the SC-007 A1 slice. `afterWithdrawalRecorded` runs between the committed
  // withdrawal and its recomputation: a throw there is a deterministic interruption.
  afterWithdrawalRecorded?: () => void;
  traversalBound?: number;
  // Test seam: called by a claim view between evaluating its support and reading its sources.
  betweenViewReads?: () => void;
};

export class Store {
  private readonly db: DatabaseSync;
  private readonly readOnly: boolean;
  private readonly path: string;
  private readonly waitMs: number;
  private readonly pause?: () => void;
  private lock?: RestoreLock;
  private restoring = false;
  private readonly options: StoreOptions;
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
    // Before the file is opened: wait for a running restore, or become the one.
    if (options.exclusive && !readOnly) this.lock = acquireRestoreLock(path, this.waitMs);
    else waitForRestore(path, this.waitMs);
    try {
      this.db = new DatabaseSync(path, {readOnly});
    } catch (error) {
      this.lock?.release();
      throw error;
    }
    this.db.exec(`PRAGMA busy_timeout = ${Math.trunc(busyTimeoutMs)}`);
    try {
      fts.assertFts5(this.db, cause => new CortexError('UNAVAILABLE', undefined, cause));
      if (readOnly) {
        // Before anything is served: an SC-007 install that lost a table is refused, never read as "no claims".
        const broken = claims.schemaProblem(this.db);
        if (broken !== undefined) throw new CortexError('UNAVAILABLE', broken);
        this.db.prepare('SELECT namespace,id,version,source_ref,observed_at,recorded_at,text,withdrawn_at FROM records LIMIT 0');
        return;
      }
    } catch (error) {
      this.db.close();
      this.lock?.release();
      throw error;
    }
    // One transaction for the check and the creation: a process that opens the same new base meanwhile
    // waits for the write lock and then sees the whole schema, never half of it. An install that lost a
    // claim table is refused here, before any table is created, so it is never repaired with an empty
    // one (rule 5 would stop applying).
    try {
      this.db.exec('BEGIN IMMEDIATE');
      const broken = claims.schemaProblem(this.db);
      if (broken !== undefined) throw new CortexError('UNAVAILABLE', broken);
      this.createSchema();
      this.db.exec('COMMIT');
    } catch (error) {
      try { this.db.exec('ROLLBACK'); } catch { /* no transaction was open */ }
      this.db.close();
      this.lock?.release();
      throw error; // raw, as the unwrapped CREATE statements threw it (the CLI names its cause)
    }
    try {
      fts.createSchema(this.db);
      // A base written without indexes (the preview schema, or an index dropped by hand)
      // gets them rebuilt from records before any command runs. Nothing is written otherwise.
      const missing = fts.missingIndexes(this.db);
      if (missing.length > 0) {
        this.transaction(() => {
          for (const namespace of missing) fts.rebuild(this.db, namespace);
        });
      }
    } catch (error) {
      this.db.close();
      this.lock?.release();
      throw error instanceof CortexError ? error : new CortexError('UNAVAILABLE', undefined, error);
    }
  }

  private createSchema() {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS records (
        namespace TEXT NOT NULL, id TEXT NOT NULL, version INTEGER NOT NULL,
        source_ref TEXT NOT NULL, observed_at TEXT NOT NULL, recorded_at TEXT NOT NULL,
        text TEXT, withdrawn_at TEXT, PRIMARY KEY(namespace, id)
      ) STRICT;
      CREATE TABLE IF NOT EXISTS receipts (
        principal TEXT NOT NULL, namespace TEXT NOT NULL,
        operation TEXT NOT NULL, request_key TEXT NOT NULL,
        payload_hash TEXT NOT NULL, response TEXT NOT NULL,
        PRIMARY KEY(principal, namespace, operation, request_key)
      ) STRICT;
      ${claims.SCHEMA}
    `);
    if (Number(this.db.prepare('PRAGMA user_version').get()!.user_version) < claims.SCHEMA_VERSION) {
      this.db.exec(`PRAGMA user_version = ${claims.SCHEMA_VERSION}`);
    }
  }

  // Rebuild one namespace index from the canonical records table; returns the indexed count.
  rebuildIndex(namespace: string): number {
    if (this.readOnly) throw new CortexError('UNAVAILABLE');
    const name = bounded(namespace, 128);
    return this.transaction(() => fts.rebuild(this.db, name));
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
    try {
      const value = apply();
      this.db.exec('COMMIT');
      return value;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  private write(scope: Scope, operation: string, key: string, payload: unknown, apply: () => Receipt) {
    return this.transaction(() => {
      const identity = [scope.principal, scope.namespace, operation, key];
      const hash = sha(payload);
      const existing = this.db.prepare(
        'SELECT payload_hash, response FROM receipts WHERE principal=? AND namespace=? AND operation=? AND request_key=?'
      ).get(...identity);
      if (existing) {
        if (existing.payload_hash !== hash) throw new CortexError('CONFLICT');
        return JSON.parse(String(existing.response)) as Receipt;
      }
      const result = apply();
      this.db.prepare('INSERT INTO receipts VALUES(?, ?, ?, ?, ?, ?)').run(
        ...identity, hash, JSON.stringify(result)
      );
      return result;
    });
  }

  private insert(namespace: string, row: RecordRow) {
    return this.db.prepare(`
      INSERT INTO records(namespace,id,version,source_ref,observed_at,recorded_at,text,withdrawn_at)
      VALUES(?,?,?,?,?,?,?,?)
    `).run(namespace, row.id, row.version, row.source_ref, row.observed_at,
      row.recorded_at, row.text, row.withdrawn_at).lastInsertRowid;
  }

  // SC-006 revocation: the text is erased and unindexed in the caller's transaction.
  private withdrawRecord(namespace: string, id: string, rowid: number) {
    fts.unindexRecord(this.db, fts.ensureIndex(this.db, namespace), rowid);
    this.db.prepare(`
      UPDATE records SET version=2, text=NULL, withdrawn_at=? WHERE namespace=? AND id=?
    `).run(new Date().toISOString(), namespace, id);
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

  private recompute(namespace: string): number {
    return this.transaction(() => { this.settleDerived(namespace); return claims.recomputePending(this.db, namespace); });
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
    const rule = claims.hiddenRow(this.db);
    if (budget) {
      // Rows the search would examine, counted up to cap+1 so the count itself is bounded.
      // Candidates the visibility rule hides are not counted: otherwise a term shared by hidden
      // records would answer WORK_CAP_EXCEEDED where an absent term answers nothing, and the
      // difference would tell the reader that hidden text contains the term.
      const indexed = table && fts.indexable(query);
      const examined = this.db.prepare(indexed ?
        `SELECT count(*) AS n FROM (SELECT rowid FROM records
          WHERE rowid IN (SELECT rowid FROM ${table} WHERE ${table} MATCH ?) AND namespace=? AND NOT ${rule.sql} LIMIT ?)` :
        'SELECT count(*) AS n FROM (SELECT 1 FROM records WHERE namespace=? LIMIT ?)')
        .get(...(indexed ? [...params, namespace, ...rule.bind(namespace)] : [namespace]), budget.workCap + 1);
      if (Number(examined?.n) > budget.workCap) throw new CortexError('WORK_CAP_EXCEEDED');
    }
    const rows = this.db.prepare(`
      SELECT id AS record_id, version, source_ref, observed_at FROM records
      WHERE ${candidates} namespace=? AND text IS NOT NULL AND instr(lower(text),lower(?))>0 AND NOT ${rule.sql}
      ORDER BY recorded_at DESC, id ASC LIMIT ?
    `).all(...params, namespace, query, ...rule.bind(namespace), limit + 1);
    // A running statement cannot be interrupted, so a late answer is dropped whole, never returned.
    if (budget && performance.now() - started > budget.deadlineMs) throw new CortexError('DEADLINE_EXCEEDED');
    return rows;
  }

  private claimRefs(namespace: string, value: unknown, kind: claims.Ref['kind']): claims.Ref[] {
    if (value === undefined) return [];
    if (!Array.isArray(value) || value.length > claims.MAX_REFS) throw new CortexError('INVALID_INPUT');
    return value.map(item => {
      const ref = object(item);
      const record_id = bounded(ref.record_id, 128);
      const row = this.db.prepare('SELECT version FROM records WHERE namespace=? AND id=?').get(namespace, record_id);
      if (!row) throw new CortexError('NOT_FOUND');
      if (row.version !== 1) throw new CortexError('ALREADY_REVOKED');
      // The record cited as the reason of a withdrawal is not evidence: it cannot become support or
      // contradiction afterwards (the explanation would then name a record the rules may hide).
      if (this.db.prepare('SELECT 1 FROM withdrawals WHERE namespace=? AND reason_record_id=?').get(namespace, record_id)) {
        throw new CortexError('INVALID_INPUT');
      }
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
        // One read transaction: the view reads support, sources and reasons from the same snapshot, so a
        // withdrawal committed by another connection cannot land between its reads.
        this.db.exec('BEGIN');
        let served;
        try {
          served = claims.hasClaims(this.db) ? claims.view(this.db, namespace, id, which, this.options.betweenViewReads) : undefined;
        } finally {
          this.db.exec('COMMIT');
        }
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
          if (names.size !== refs.length || claims.groupConflict(refs) ||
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
          const wanted = foldStatement(statement);
          const hidden = claims.hasClaims(this.db) ? claims.derivedFromWithdrawn(this.db, namespace) : new Set<string>();
          for (const row of this.db.prepare('SELECT id, text FROM records WHERE namespace=? AND version=1').iterate(namespace)) {
            if (!hidden.has(String(row.id)) && foldStatement(String(row.text)) === wanted) derived.add(String(row.id));
          }
          const count = this.db.prepare('SELECT COUNT(*) AS n FROM claims WHERE namespace=?').get(namespace)!;
          if (Number(count.n) >= claims.MAX_CLAIMS) throw new CortexError('LIMIT_EXCEEDED');
          const id = randomUUID();
          this.db.prepare('INSERT INTO claims VALUES(?,?,?,?,?,0)').run(namespace, id, statement, threshold, 'abstain');
          const insert = this.db.prepare('INSERT INTO claim_refs VALUES(?,?,?,?,?,?)');
          for (const ref of refs) insert.run(namespace, id, ref.record_id, ref.kind, ref.group_id, ref.derived_from);
          for (const record of derived) this.db.prepare('INSERT INTO statement_sources VALUES(?,?,?)').run(namespace, id, record);
          claims.recomputeClaim(this.db, namespace, id, threshold);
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
          // A copy counts in its origin's group: a label that disagrees with it (either way) is refused.
          if (claims.groupConflict(claims.refsOf(this.db, namespace, id))) throw new CortexError('INVALID_INPUT');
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
          const marked = claims.markDependents(this.db, namespace, live, bound, below === undefined);
          return {record_id: withdrawal, withdrawal_id: withdrawal, version: 2, withdrawn: live.length,
            claims_marked: marked, receipt: randomUUID()} as Receipt;
        });
        this.options.afterWithdrawalRecorded?.();
        this.recompute(namespace);
        return receipt;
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
    switch (operation) {
      case 'observe': {
        const source_ref = bounded(data.source_ref, 1024);
        const observed_at = timestamp(data.observed_at);
        const text = bounded(data.text, 65536);
        return this.write(scope, operation, bounded(data.idempotency_key, 256),
          [source_ref, observed_at, text], () => {
            const id = randomUUID();
            const table = fts.ensureIndex(this.db, namespace);
            const rowid = this.insert(namespace, {
              id, version: 1, source_ref, observed_at, text,
              recorded_at: new Date().toISOString(), withdrawn_at: null
            });
            fts.indexRecord(this.db, table, rowid, text);
            return {record_id: id, version: 1, receipt: randomUUID()};
          });
      }
      case 'search': {
        const query = bounded(data.query, 1024);
        const limit = integer(data.limit, 1, 50);
        const rows = this.search(namespace, query, limit, budget);
        return {hits: rows.slice(0, limit), truncated: rows.length > limit};
      }
      case 'get': {
        // The ACL is the query: the row is selected by (namespace, id), so a row of another namespace is never read
        // and an absent id and a foreign id are the same empty result and the same error.
        const id = bounded(data.record_id, 128);
        const rule = claims.hiddenRow(this.db);
        const row = this.db.prepare(`
          SELECT id,version,source_ref,observed_at,recorded_at,text,withdrawn_at,${rule.sql} AS hidden
          FROM records WHERE namespace=? AND id=?
        `).get(...rule.bind(namespace), namespace, id) as (RecordRow & {hidden: number}) | undefined;
        if (!row) throw new CortexError('NOT_FOUND');
        const since = row.hidden && row.version === 1 ? claims.hiddenSince(this.db, namespace) : new Map<string, string>();
        const shown = redact(row, false, id => since.get(id));
        return {record_id: shown.id, version: shown.version, source_ref: shown.source_ref, observed_at: shown.observed_at,
          recorded_at: shown.recorded_at, text: shown.text, withdrawn_at: shown.withdrawn_at};
      }
      case 'revoke': {
        const id = bounded(data.record_id, 128);
        const version = integer(data.expected_version, 1, Number.MAX_SAFE_INTEGER);
        const reason = bounded(data.reason, 1024);
        return this.write(scope, operation, bounded(data.idempotency_key, 256), [id, version, reason], () => {
          const current = this.db.prepare('SELECT rowid, version FROM records WHERE namespace=? AND id=?').get(namespace, id);
          if (!current) throw new CortexError('NOT_FOUND');
          if (current.version !== version) throw new CortexError('STALE_VERSION');
          if (version !== 1) throw new CortexError('ALREADY_REVOKED');
          this.withdrawRecord(namespace, id, current.rowid as number);
          this.settleDerived(namespace);
          return {record_id: id, version: 2, receipt: randomUUID()};
        });
      }
      case 'claim_add': case 'claim_group': case 'claim_view': case 'withdraw': case 'recompute':
        return this.claimCommand(scope, operation, data);
      case 'export': {
        const records: RecordRow[] = [];
        let bytes = 0;
        const rule = claims.hiddenRow(this.db);
        const since = claims.hasClaims(this.db) ? claims.hiddenSince(this.db, namespace) : new Map<string, string>();
        const rows = this.db.prepare(`
          SELECT id,version,source_ref,observed_at,recorded_at,text,withdrawn_at,${rule.sql} AS hidden
          FROM records WHERE namespace=? ORDER BY id LIMIT ?
        `).iterate(...rule.bind(namespace), namespace, MAX_BUNDLE_RECORDS + 1) as Iterable<RecordRow & {hidden: number}>;
        for (const row of rows) {
          const record = validateRecord(redact(row, true, id => since.get(id)));
          bytes += Buffer.byteLength(JSON.stringify(record), 'utf8');
          if (records.length === MAX_BUNDLE_RECORDS || bytes > MAX_BUNDLE_BYTES) {
            throw new CortexError('LIMIT_EXCEEDED');
          }
          records.push(record);
        }
        const bundle = {schema_version: 1, namespace, records, record_hashes: records.map(sha)};
        const result = {...bundle, sha256: sha(bundle)};
        if (Buffer.byteLength(JSON.stringify(result), 'utf8') >= MAX_BUNDLE_BYTES) {
          throw new CortexError('LIMIT_EXCEEDED');
        }
        return result;
      }
      case 'restore': {
        if (data.schema_version !== 1 || data.namespace !== namespace ||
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
        if (!Array.isArray(data.record_hashes) ||
            data.record_hashes.length !== record_hashes.length ||
            record_hashes.some((hash, index) => hash !== (data.record_hashes as unknown[])[index]) ||
            data.sha256 !== sha({schema_version: 1, namespace, records, record_hashes}) ||
            new Set(records.map(row => row.id)).size !== records.length) {
          throw new CortexError('INVALID_BUNDLE');
        }
        // Restore owns the lock for as long as it runs; a store opened without it takes it now
        // and gives it back whatever the outcome.
        const own = this.lock ? undefined : acquireRestoreLock(this.path, this.waitMs);
        this.restoring = true;
        try {
          return this.restoreLocked(namespace, records);
        } finally {
          this.restoring = false;
          own?.release();
        }
      }
      default:
        throw new CortexError('INVALID_INPUT');
    }
  }

  private restoreLocked(namespace: string, records: RecordRow[]) {
    return this.transaction(() => {
      if (this.db.prepare('SELECT 1 FROM records LIMIT 1').get() ||
          this.db.prepare('SELECT 1 FROM receipts LIMIT 1').get()) {
        throw new CortexError('TARGET_NOT_EMPTY');
      }
      for (const record of records) this.insert(namespace, record);
      fts.rebuild(this.db, namespace);
      this.pause?.();
      return {restored: records.length};
    });
  }
}
