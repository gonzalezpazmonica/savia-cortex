// The tables of the store, what a row and a value of them may be, and how a database is created or brought up
// to date when it is opened for writing. A new table is one more entry of TABLES.
import { createHash, randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import * as claims from './claims.ts';
import { CortexError, databaseError } from './errors.ts';
import * as fts from './fts.ts';
import * as relevance from './relevance.ts';

export type Dict = Record<string, unknown>;
export type Scope = { principal: string; namespace: string };
export type RecordRow = {
  id: string; version: number; source_ref: string; observed_at: string;
  recorded_at: string; text: string | null; withdrawn_at: string | null;
};

// Run in this order, in one go, at every open for writing.
export const TABLES = [
  `
      CREATE TABLE IF NOT EXISTS records (
        namespace TEXT NOT NULL, id TEXT NOT NULL, version INTEGER NOT NULL,
        source_ref TEXT NOT NULL, observed_at TEXT NOT NULL, recorded_at TEXT NOT NULL,
        text TEXT, withdrawn_at TEXT, PRIMARY KEY(namespace, id)
      ) STRICT;
      -- Only the withdrawn rows: every open and every revoke reads them without walking the rest.
      CREATE INDEX IF NOT EXISTS records_withdrawn ON records(namespace, id) WHERE ${claims.WITHDRAWN_ROW};
  `,
  `
      CREATE TABLE IF NOT EXISTS receipts (
        principal TEXT NOT NULL, namespace TEXT NOT NULL,
        operation TEXT NOT NULL, request_key TEXT NOT NULL,
        payload_hash TEXT NOT NULL, response TEXT NOT NULL,
        PRIMARY KEY(principal, namespace, operation, request_key)
      ) STRICT;
      -- SC-014: the receipts that hold a hash of the text of one record, found when it is withdrawn.
      CREATE INDEX IF NOT EXISTS receipts_record ON receipts(namespace, json_extract(response,'$.record_id'))
        WHERE operation IN ('observe','accept');
  `,
  `
      -- SC-014 rule 9: how each proposal ended, so that an older proposal store cannot offer it again. It holds
      -- no text and no hash of it.
      CREATE TABLE IF NOT EXISTS proposal_outcomes (
        principal TEXT NOT NULL, namespace TEXT NOT NULL, proposal_id TEXT NOT NULL,
        state TEXT NOT NULL CHECK (state IN ('REJECTED','FAILED')), failure_code TEXT, recorded_at TEXT NOT NULL,
        PRIMARY KEY(principal, namespace, proposal_id)
      ) STRICT;
  `,
  `
      -- SC-008 annex A2: each note that a correction replaced. Not exported: a restore starts it empty.
      CREATE TABLE IF NOT EXISTS supersessions (
        namespace TEXT NOT NULL, old_id TEXT NOT NULL, new_id TEXT NOT NULL, reason TEXT, recorded_at TEXT NOT NULL,
        PRIMARY KEY(namespace, old_id)
      ) STRICT;
  `,
  `
      CREATE TABLE IF NOT EXISTS cortex_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;
  `,
  `
      -- SC-014: every express answer to "this text was withdrawn", and every check skipped by name.
      CREATE TABLE IF NOT EXISTS withdrawal_overrides (
        namespace TEXT NOT NULL, record_id TEXT NOT NULL, withdrawn_id TEXT NOT NULL,
        operation TEXT NOT NULL, answer TEXT NOT NULL, recorded_at TEXT NOT NULL,
        PRIMARY KEY(namespace, record_id, withdrawn_id)
      ) STRICT;
  `,
  claims.SCHEMA,
];

// SC-006 A3: the number a database carries (`user_version`). It goes up when an older program must not open the
// database any more; a table that an older program can ignore does not need it. 0 is a database without a number.
export const SCHEMA_VERSION = 1;
const SQLITE_READONLY = 8;

// Refuses a database of a later version, and answers whether this one still lacks the current number.
export function checkVersion(db: DatabaseSync): boolean {
  const version = Number(db.prepare('PRAGMA user_version').get()!.user_version);
  if (version > SCHEMA_VERSION) {
    throw new CortexError('UNAVAILABLE', 'DATABASE_NEWER: the database was written by a later version of Cortex, or ' +
      'is not a main database of Cortex. It was not changed. Update this Cortex and run the command again');
  }
  return version < SCHEMA_VERSION;
}

export function createTables(db: DatabaseSync) {
  const tables = TABLES.join('\n');
  try {
    if (checkVersion(db)) numberTables(db, tables);
    else db.exec(tables);
  } catch (error) {
    throw databaseError(error);
  }
}

// The tables and the number in one transaction. The number is looked at again under the write lock: a later
// version may have brought the database up to date in between.
function numberTables(db: DatabaseSync, tables: string) {
  db.exec('BEGIN IMMEDIATE');
  try {
    checkVersion(db);
    db.exec(`${tables}\nPRAGMA user_version = ${SCHEMA_VERSION};\nCOMMIT`);
  } catch (error) {
    try { db.exec('ROLLBACK'); } catch { /* the original error is the one to report */ }
    if (((error as {errcode?: number}).errcode ?? 0) % 256 !== SQLITE_READONLY) throw error;
    // A file that cannot be written goes without the number, and serves if it has the tables.
    db.exec(tables);
  }
}

// SC-008 A1: the random value that says which restore of the database this is. It is never exported.
export function restoreMark(db: DatabaseSync): string | undefined {
  if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='cortex_meta'").get()) return undefined;
  const row = db.prepare("SELECT value FROM cortex_meta WHERE key='restore_mark'").get();
  return row === undefined ? undefined : String(row.value);
}

// SC-008 A1 (G6): the restore mark, created by the first open for writing and replaced by every restore.
// Read first: an open that finds one writes nothing.
export function ensureRestoreMark(db: DatabaseSync) {
  if (restoreMark(db) === undefined) {
    db.prepare("INSERT OR IGNORE INTO cortex_meta VALUES('restore_mark', ?)").run(randomUUID());
  }
}

// The two search indexes of every namespace, created or built again where they are missing or out of step.
export function updateIndexes(db: DatabaseSync, transaction: (apply: () => void) => void) {
  fts.createSchema(db);
  // A base written without indexes (the preview schema, or an index dropped by hand)
  // gets them rebuilt from records before any command runs. Nothing is written otherwise.
  const missing = fts.missingIndexes(db);
  if (missing.length > 0) {
    transaction(() => {
      for (const namespace of missing) fts.rebuild(db, namespace);
    });
  }
  // The relevance index (SC-009): created, and rebuilt where it is not in step with records.
  if (!relevance.schemaReady(db) || relevance.outOfStep(db).length > 0) {
    transaction(() => {
      relevance.createSchema(db);
      for (const namespace of relevance.outOfStep(db)) relevance.rebuild(db, namespace);
    });
  }
}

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

export function sha(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

export function scopeFrom(value: unknown): Scope {
  const config = object(value);
  return {principal: bounded(config.principal, 128), namespace: bounded(config.namespace, 128)};
}
