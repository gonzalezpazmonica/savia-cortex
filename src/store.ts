import { createHash, randomUUID } from 'node:crypto';
import { DatabaseSync, type StatementSync } from 'node:sqlite';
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
type Command = 'observe' | 'search' | 'get' | 'revoke' | 'export' | 'restore';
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

function sha(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

export function scopeFrom(value: unknown): Scope {
  const config = object(value);
  return {principal: bounded(config.principal, 128), namespace: bounded(config.namespace, 128)};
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
};

export class Store {
  private readonly db: DatabaseSync;
  private readonly readOnly: boolean;
  private readonly path: string;
  private readonly waitMs: number;
  private readonly pause?: () => void;
  private lock?: RestoreLock;
  private restoring = false;
  // Held for the life of the store as defence in depth: before the engines floor
  // (22.16.0) node:sqlite finalized a statement that only its iterator references
  // if the GC ran mid-export.
  private exportRows?: StatementSync;

  constructor(path: string, readOnly = false, runtimeProblem: () => string | undefined = fts5Problem,
              busyTimeoutMs = readOnly ? READ_BUSY_TIMEOUT_MS : BUSY_TIMEOUT_MS,
              options: StoreOptions = {}) {
    // Fail closed before the caller's database file is opened or created.
    const problem = runtimeProblem();
    if (problem !== undefined) throw new CortexError('UNAVAILABLE', problem);
    this.readOnly = readOnly;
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
        this.db.prepare('SELECT namespace,id,version,source_ref,observed_at,recorded_at,text,withdrawn_at FROM records LIMIT 0');
        return;
      }
    } catch (error) {
      this.db.close();
      this.lock?.release();
      throw error;
    }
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
    `);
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
    const rows = this.db.prepare(`
      SELECT id AS record_id, version, source_ref, observed_at FROM records
      WHERE ${candidates} namespace=? AND withdrawn_at IS NULL AND instr(lower(text),lower(?))>0
      ORDER BY recorded_at DESC, id ASC LIMIT ?
    `).all(...params, namespace, query, limit + 1);
    // A running statement cannot be interrupted, so a late answer is dropped whole, never returned.
    if (budget && performance.now() - started > budget.deadlineMs) throw new CortexError('DEADLINE_EXCEEDED');
    return rows;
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
        const row = this.db.prepare(`
          SELECT id,version,source_ref,observed_at,recorded_at,text,withdrawn_at
          FROM records WHERE namespace=? AND id=?
        `).get(namespace, id) as Omit<RecordRow, 'text'> & {text: string | null} | undefined;
        if (!row) throw new CortexError('NOT_FOUND');
        // A withdrawn record is redacted as in export: its text is null (revoke clears it, and this keeps it so).
        return {record_id: row.id, version: row.version, source_ref: row.source_ref, observed_at: row.observed_at,
          recorded_at: row.recorded_at, text: row.withdrawn_at === null ? row.text : null, withdrawn_at: row.withdrawn_at};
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
          fts.unindexRecord(this.db, fts.ensureIndex(this.db, namespace), current.rowid as number);
          this.db.prepare(`
            UPDATE records SET version=2, text=NULL, withdrawn_at=? WHERE namespace=? AND id=?
          `).run(new Date().toISOString(), namespace, id);
          return {record_id: id, version: 2, receipt: randomUUID()};
        });
      }
      case 'export': {
        const records: RecordRow[] = [];
        let bytes = 0;
        this.exportRows ??= this.db.prepare(`
          SELECT id,version,source_ref,observed_at,recorded_at,text,withdrawn_at
          FROM records WHERE namespace=? ORDER BY id LIMIT ?
        `);
        const rows = this.exportRows.iterate(namespace, MAX_BUNDLE_RECORDS + 1);
        for (const row of rows) {
          const record = validateRecord(row);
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
