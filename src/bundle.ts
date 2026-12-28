// The bundle: how much of it is used, writing one (`export`) and checking one before `restore` writes anything. The
// transaction of `restore` and its gate are in src/store.ts.
import type { DatabaseSync } from 'node:sqlite';
import * as claims from './claims.ts';
import { CortexError, WithdrawnBefore } from './errors.ts';
import { currentWatermark, type Ledger, matching, RECOVERY, recordAnswer, skippedCheck, syncLedgers, WATERMARK } from './ledger.ts';
import { redact } from './reads.ts';
import { bounded, type Dict, fieldColumns, fieldsFrom, integer, NO_FIELDS, object, type RecordRow, sha, timestamp } from './schema.ts';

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

// Rules 1 to 3: the manifest of a bundle, from version 2 on. Returns the ids it names; a bundle whose manifest or
// embedded watermark does not fit its records is INVALID_BUNDLE.
function manifestIds(data: Dict, records: Core[]): Set<string> {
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

// The part of a record that every version of the bundle has.
type Core = Omit<RecordRow, keyof typeof NO_FIELDS>;

function validateRecord(value: unknown): Core {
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

// SC-006 annex A4: a record of version 3 carries its fields too, in this order, which its hash covers.
function validateNote(value: unknown): RecordRow {
  return {...validateRecord(value), ...fieldsFrom(object(value))};
}

// Size of the export without writing it, so it can be asked after every save. Reads only.
export function backupStatus(db: DatabaseSync, namespace: string, hiddenByLedger: () => Set<string>): BackupStatus {
  const records = Number(db.prepare('SELECT COUNT(*) AS n FROM records WHERE namespace=?').get(namespace)!.n);
  const limits = {records, max_records: MAX_BUNDLE_RECORDS, max_bytes: MAX_BUNDLE_BYTES};
  const over: BackupStatus = {state: 'over_limit', ...limits, bytes: null, notes_left: 0};
  if (records > MAX_BUNDLE_RECORDS) return over;
  const rule = claims.hiddenRow(db, hiddenByLedger());
  const rows = db.prepare(`
    SELECT id,version,source_ref,observed_at,recorded_at,text,withdrawn_at,${fieldColumns(db).all},${rule.sql} AS hidden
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
  const empty = Buffer.byteLength(JSON.stringify({schema_version: 3, namespace, records: [], record_hashes: [],
    withdrawals: [], withdrawal_hashes: [], watermark: `${withdrawn}:${blank}`, sha256: blank}), 'utf8');
  // A list of n entries has n-1 commas, not n.
  const bytes = empty + notes - (records ? 2 : 0) + manifest - (withdrawn ? 2 : 0);
  if (bytes >= MAX_BUNDLE_BYTES) return over;
  const slots = MAX_BUNDLE_RECORDS - records;
  const fitting = records ? Math.floor((MAX_BUNDLE_BYTES - 1 - bytes) / ((notes + manifest) / records)) : slots;
  const near = records >= BACKUP_WARN_SHARE * MAX_BUNDLE_RECORDS || bytes >= BACKUP_WARN_SHARE * MAX_BUNDLE_BYTES;
  return {state: near ? 'near_limit' : 'ok', ...limits, bytes, notes_left: Math.min(slots, fitting)};
}

export function exportBundle(db: DatabaseSync, ledger: Ledger, namespace: string, readOnly: boolean,
    hiddenByLedger: () => Set<string>) {
  const records: RecordRow[] = [];
  let bytes = 0;
  const rule = claims.hiddenRow(db, hiddenByLedger());
  const rows = db.prepare(`
    SELECT id,version,source_ref,observed_at,recorded_at,text,withdrawn_at,${fieldColumns(db).all},${rule.sql} AS hidden
    FROM records WHERE namespace=? ORDER BY id LIMIT ?
  `).iterate(...rule.bind(namespace), namespace, MAX_BUNDLE_RECORDS + 1) as Iterable<RecordRow & {hidden: number}>;
  for (const row of rows) {
    const record = validateNote(redact(row, true));
    bytes += Buffer.byteLength(JSON.stringify(record), 'utf8');
    if (records.length === MAX_BUNDLE_RECORDS || bytes > MAX_BUNDLE_BYTES) throw exportRefusal(db, namespace);
    records.push(record);
  }
  // Rule 1: the manifest names what this bundle carries withdrawn, derived sources included.
  const withdrawals = records.filter(record => record.version === 2)
    .map(record => ({record_id: record.id, version: record.version}));
  // Rule 12: the ledger is completed before a watermark is read from it.
  if (!readOnly) {
    try { syncLedgers(db, ledger); } catch (error) {
      // Only file system errors are about the ledger; a busy database keeps its own error.
      if ((error as NodeJS.ErrnoException).syscall === undefined) throw error;
      throw new CortexError('UNAVAILABLE', `WITHDRAWAL_LEDGER_UNREADABLE: ${RECOVERY.WITHDRAWAL_LEDGER_UNREADABLE}`, error);
    }
  }
  const bundle = {schema_version: 3, namespace, records, record_hashes: records.map(sha),
    withdrawals, withdrawal_hashes: withdrawals.map(sha), watermark: currentWatermark(db, ledger, namespace)};
  const result = {...bundle, sha256: sha(bundle)};
  if (Buffer.byteLength(JSON.stringify(result), 'utf8') >= MAX_BUNDLE_BYTES) throw exportRefusal(db, namespace);
  return result;
}

function exportRefusal(db: DatabaseSync, namespace: string): CortexError {
  const row = db.prepare('SELECT COUNT(*) AS n FROM records WHERE namespace=?').get(namespace)!;
  return exportLimit(Number(row.n));
}

// The records of a bundle whose seal, records and manifest are right, and the ids the manifest names withdrawn. The
// fields of the notes of versions 1 and 2, which do not say them, are not known.
export function readBundle(namespace: string, data: Dict) {
  const version = data.schema_version;
  if ((version !== 1 && version !== 2 && version !== 3) || data.namespace !== namespace ||
      !Array.isArray(data.records) || data.records.length > MAX_BUNDLE_RECORDS) {
    throw new CortexError('INVALID_BUNDLE');
  }
  let records: Core[];
  try {
    records = data.records.map(version === 3 ? validateNote : validateRecord);
  } catch (error) {
    if (!(error instanceof CortexError)) throw error;
    throw new CortexError('INVALID_BUNDLE');
  }
  const record_hashes = records.map(sha);
  const sealed = version === 1 ? {schema_version: 1, namespace, records, record_hashes} :
    {schema_version: version, namespace, records, record_hashes, withdrawals: data.withdrawals,
      withdrawal_hashes: data.withdrawal_hashes, watermark: data.watermark};
  if (!Array.isArray(data.record_hashes) ||
      data.record_hashes.length !== record_hashes.length ||
      record_hashes.some((hash, index) => hash !== (data.record_hashes as unknown[])[index]) ||
      data.sha256 !== sha(sealed) ||
      new Set(records.map(row => row.id)).size !== records.length ||
      // A bundle with a manifest is v2 or later; a v1 one that carries a manifest would have it ignored.
      (version === 1 && data.withdrawals !== undefined)) {
    throw new CortexError('INVALID_BUNDLE');
  }
  const named = version !== 1 ? manifestIds(data, records) : new Set<string>();
  return {version, records: records.map((record): RecordRow => ({...NO_FIELDS, ...record})), named};
}

// SC-014 on `restore`: a record that would come back with a text withdrawn under another identifier, one
// that neither the ledger nor the manifest names, stops the restore unless the operator keeps it by name.
export function checkRestored(db: DatabaseSync, ledger: Ledger, namespace: string, records: RecordRow[],
    options: {keep?: string[]; skipWithdrawalCheck?: boolean}) {
  const keep = new Set(options.keep);
  const stopped: string[] = [];
  let skipped = false;
  for (const record of records) {
    if (options.skipWithdrawalCheck) {
      skipped ||= skippedCheck(ledger, namespace).length > 0;
      continue;
    }
    const found = matching(ledger, namespace, record.text!);
    if (found.length === 0) continue;
    if (!keep.has(record.id)) stopped.push(record.id);
    else recordAnswer(db, namespace, record.id, 'restore', found.map(id => [id, 'kept']));
  }
  if (skipped) recordAnswer(db, namespace, '', 'restore', [['', 'check_skipped']]);
  if (stopped.length > 0) {
    throw new WithdrawnBefore(stopped, 'records of this bundle hold a text that was withdrawn under another ' +
      'identifier. Nothing was restored and nothing was deleted. To keep them, run restore again adding ' +
      '--keep <record_id> for each one in record_ids');
  }
}
