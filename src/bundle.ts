// The bundle: how much of it is used, writing one (`export`) and checking one before `restore` writes anything. The
// transaction of `restore` and its gate are in src/store.ts. At the end, what joining two databases would do.
import { resolve } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import * as claims from './claims.ts';
import * as control from './control.ts';
import * as criteria from './criteria.ts';
import { CortexError, WithdrawnBefore } from './errors.ts';
import * as history from './history.ts';
import { allMarks, correctedIds, currentWatermark, type Entry, type Ledger, type Mark, matching, type Named, recognise, RECOVERY, recordAnswer, skippedCheck, syncLedgers, WATERMARK, within } from './ledger.ts';
import { loose, normalise, unlabelled } from './marks.ts';
import { redact } from './reads.ts';
import { bounded, type Dict, DOORS, fieldColumns, fieldsFrom, integer, NO_FIELDS, object, reasonCode, type RecordRow, sha, timestamp, uncheckedUnions } from './schema.ts';
import { fits, type Pick as Sentence } from './tidy_union.ts';

export const MAX_BUNDLE_RECORDS = 4096;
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
      'export-set copies it, in parts and without that limit' :
      `${saved}. About ${status.notes_left} more notes fit in a backup (limit: ${MAX_BUNDLE_RECORDS} ` +
      'records and 8 MiB). Past that, saving still works but export fails, and the copy is made with export-set',
    records: status.records, notes_left: status.notes_left,
  };
}

// The export refusal. It names counts only, never note text or paths.
function exportLimit(records: number): CortexError {
  const cause = records > MAX_BUNDLE_RECORDS ?
    `this namespace holds ${records} records and a backup takes at most ${MAX_BUNDLE_RECORDS}` :
    `the backup of this namespace (${records} records) would be larger than 8 MiB`;
  return new CortexError('LIMIT_EXCEEDED', `export refused: ${cause}. Nothing was lost or changed: every note ` +
    'is still in the database and can be read and saved as before. Do not delete the database. One bundle ' +
    'does not take more, and withdrawn notes still count. What to do: run export-set, which copies all of it in ' +
    'parts, and check-set, which says whether that copy is whole. restore-set puts it back. ' +
    'If export-set cannot run, stop every cortex command that writes and copy the ' +
    'database file together with <database>.withdrawn. That file copy is not a checked backup: using an old one brings ' +
    'back notes withdrawn after it was made, so withdraw them again');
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

// SC-017: that a note of the copy is set aside, or derives from one (`with`) that is. Version 5 is a copy that has any: a
// version of Cortex that does not know of them refuses it, instead of serving those notes.
export type SetAside = {record_id: string; with: string; via: typeof DOORS[number]; at: string};

// Those of these records, both ends in force in the copy.
function asideIn(db: DatabaseSync, namespace: string, inForce: (id: string) => boolean): SetAside[] {
  const seen = new Set<string>();
  return claims.setAside(db, namespace).filter(({id, root}) => {
    const key = JSON.stringify([id, root]);
    if (seen.has(key) || !inForce(id) || !inForce(root)) return false;
    seen.add(key);
    return true;
  }).map(({id, root, via, at}) => ({record_id: id, with: root, via: via as SetAside['via'], at}));
}

// SC-029: the criteria of the namespace. Version 6 is a copy that has any, for the same reason. One that names a text that was
// withdrawn stays out: the copy would give that text.
export function criteriaIn(db: DatabaseSync, ledger: Ledger, namespace: string): criteria.Criterion[] {
  return criteria.stored(db, namespace).filter(({rule}) => criteria.wordsOf(rule).every(name => within(ledger, namespace, name).length === 0));
}

export function readAside(value: unknown): SetAside {
  const data = object(value);
  const via = DOORS.find(door => door === data.via);
  if (via === undefined) throw new CortexError('INVALID_BUNDLE');
  return {record_id: bounded(data.record_id, 128), with: bounded(data.with, 128), via, at: timestamp(data.at)};
}

function asideFits(records: Core[], aside: SetAside[]): boolean {
  const versions = new Map(records.map(row => [row.id, row.version]));
  const own = new Set(aside.filter(entry => entry.record_id === entry.with).map(entry => entry.record_id));
  return aside.length > 0 && new Set(aside.map(entry => JSON.stringify([entry.record_id, entry.with]))).size === aside.length &&
    aside.every(entry => versions.get(entry.record_id) === 1 && own.has(entry.with));
}

// SC-024: a union of the copy, a note that replaced two or more. `sentences` says which one of which note each of its sentences is, null
// for one written by hand. Version 7 is a copy with any made of sentences or with criteria (SC-029): it always has the list of the
// criteria, also empty, and names every union it has, so that one whose sentences are missing is told apart. Version 6 was given
// by two changes made at the same time, each with its own list: both are read.
export type Union = {record_id: string; sentences: Array<Sentence & {version: number}> | null};

// Each note of these that replaced two or more, with them.
function joinedBy(left: Array<Pick<Left, 'record_id' | 'how' | 'replaced_by'>>): Map<string, Set<string>> {
  const found = new Map<string, Set<string>>();
  for (const {record_id, how, replaced_by} of left) {
    if (how === 'replaced' && replaced_by !== null) found.set(replaced_by, (found.get(replaced_by) ?? new Set()).add(record_id));
  }
  return new Map([...found].filter(([, notes]) => notes.size > 1));
}

// The unions that have to say where their sentences come from: those made of sentences, and one that no copy said rightly, which goes on
// being so in the next copy until somebody looks at it.
export function unionsOwed(db: DatabaseSync, namespace: string): Set<string> {
  return new Set([...uncheckedUnions(db, namespace), ...db.prepare(`SELECT json_extract(response,'$.record_id') AS id FROM receipts
    WHERE namespace=? AND operation='tidy' AND json_extract(response,'$.answer')='join'`).all(namespace).map(row => String(row.id))]);
}

function unionsIn(db: DatabaseSync, namespace: string, left: Left[], withdrawn: (id: string) => boolean, all: boolean): Union[] {
  const joined = [...joinedBy(left).keys()].filter(id => !withdrawn(id)).sort();
  if (joined.length === 0 || !db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='union_sentences'").get()) return [];
  const rows = db.prepare(`SELECT source_id AS record_id, source_version AS version, sentence FROM union_sentences
    WHERE namespace=? AND union_id=? ORDER BY position`);
  const owed = unionsOwed(db, namespace);
  const unions = joined.map((record_id): Union => {
    const sentences = rows.all(namespace, record_id).map(row => ({...row})) as NonNullable<Union['sentences']>;
    return {record_id, sentences: sentences.length > 0 || owed.has(record_id) ? sentences : null};
  });
  return all || unions.some(union => union.sentences !== null) ? unions : [];
}

// What a copy carries besides its notes, only when there is any.
function moreOf(db: DatabaseSync, ledger: Ledger, namespace: string, left: Left[], aside: SetAside[]) {
  const rules = criteriaIn(db, ledger, namespace);
  const unions = unionsIn(db, namespace, left, isWithdrawn(left), rules.length > 0);
  if (aside.length + rules.length + unions.length === 0) return undefined;
  return {set_aside: aside, ...(unions.length + rules.length > 0 && {unions, criteria: rules})};
}

export function readUnion(value: unknown): Union {
  const data = object(value);
  if (data.sentences !== null && !Array.isArray(data.sentences)) throw new CortexError('INVALID_BUNDLE');
  return {record_id: bounded(data.record_id, 128), sentences: data.sentences === null ? null : (data.sentences as unknown[]).map(item => {
    const row = object(item);
    return {record_id: bounded(row.record_id, 128), version: integer(row.version, 1, Number.MAX_SAFE_INTEGER), sentence: integer(row.sentence, 1, Number.MAX_SAFE_INTEGER)};
  })};
}

// The unions of a copy that say rightly where their sentences come from, and those that do not or that it does not name.
function checkUnions(records: Core[], departures: Left[], old: Array<{record_id: string; text: string}>, unions: Union[]) {
  const texts = new Map([...old.map(row => [row.record_id, row.text] as const),
    ...records.filter(row => row.text !== null).map(row => [row.id, row.text!] as const)]);
  return unionsRight(joinedBy(departures), id => texts.get(id), unions);
}

// The unions of a database that do not say rightly where their sentences come from, for `cortex check`. Those still waiting for
// somebody to look at them are said apart, and are not among these.
export function wrongUnions(db: DatabaseSync, namespace: string): string[] {
  const rows = db.prepare(`SELECT union_id AS id, json_group_array(json_object('record_id', source_id, 'version', source_version, 'sentence', sentence) ORDER BY position) AS sentences
    FROM union_sentences WHERE namespace=? GROUP BY union_id`).all(namespace);
  const text = db.prepare('SELECT text FROM records WHERE namespace=? AND id=?');
  const textOf = (id: string) => (text.get(namespace, id)?.text ?? history.textOf(db, namespace, id) ?? undefined) as string | undefined;
  // One that was withdrawn has no text to say anything about.
  const unions = rows.map((row): Union => ({record_id: String(row.id), sentences: JSON.parse(String(row.sentences))})).filter(({record_id}) => textOf(record_id) !== undefined);
  const joined = new Map(unions.map(({record_id}) => [record_id, new Set(history.replacedDirectly(db, namespace, record_id))]));
  return unionsRight(joined, textOf, unions).wrong;
}

export function unionsRight(joined: Map<string, Set<string>>, text: (id: string) => string | undefined, unions: Union[]) {
  const named = new Map(unions.map(union => [union.record_id, union]));
  const right: Array<{record_id: string; sentences: NonNullable<Union['sentences']>}> = [];
  const wrong: string[] = [];
  for (const [record_id, notes] of joined) {
    const sentences = named.get(record_id)?.sentences;
    if (sentences === null) continue;
    if (sentences && new Set(sentences.map(row => row.record_id)).size > 1 && sentences.every(row => row.version === 1 && notes.has(row.record_id)) &&
        fits(text(record_id), sentences, text)) right.push({record_id, sentences});
    else wrong.push(record_id);
  }
  return {right, wrong};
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
export function validateNote(value: unknown): RecordRow {
  return {...validateRecord(value), ...fieldsFrom(object(value))};
}

// SC-008 annex A5: how one note of the copy left, as the copy says it.
type Left = {record_id: string} & history.Departure;
// What the reader of a copy, or of its size, has to leave out: what the ledger hides, and what is known as withdrawn.
export type Hidden = {hiddenByLedger: () => Set<string>; gone: () => Set<string>};

export function leaving(db: DatabaseSync, namespace: string, named: Set<string>, {gone}: Hidden) {
  const left = history.departures(db, namespace, gone(), named);
  return (row: Pick<RecordRow, 'id' | 'version' | 'withdrawn_at'>): Left[] =>
    left(row).map(({how, reason_code, via, at, replaced_by}) => ({record_id: row.id, how, reason_code, via, at, replaced_by}));
}

function isWithdrawn(left: Left[]) {
  const gone = new Set(left.filter(way => way.how === 'withdrawn').map(way => way.record_id));
  return (id: string) => gone.has(id);
}

// Size of the plain export without writing it, so it can be asked after every save. Reads only.
export function backupStatus(db: DatabaseSync, ledger: Ledger, namespace: string, hidden: Hidden): BackupStatus {
  const records = Number(db.prepare('SELECT COUNT(*) AS n FROM records WHERE namespace=?').get(namespace)!.n);
  const limits = {records, max_records: MAX_BUNDLE_RECORDS, max_bytes: MAX_BUNDLE_BYTES};
  const over: BackupStatus = {state: 'over_limit', ...limits, bytes: null, notes_left: 0};
  if (records > MAX_BUNDLE_RECORDS) return over;
  const named = hidden.hiddenByLedger();
  const rule = claims.hiddenRow(db, named, true);
  const left = leaving(db, namespace, named, hidden);
  const rows = db.prepare(`
    SELECT id,version,source_ref,observed_at,recorded_at,text,withdrawn_at,${fieldColumns(db).all},${rule.sql} AS hidden
    FROM records WHERE namespace=?
  `).iterate(...rule.bind(namespace), namespace) as Iterable<RecordRow & {hidden: number}>;
  const HASH = 66; // a quoted sha256 in record_hashes or withdrawal_hashes
  let notes = 0;
  let manifest = 0;
  let withdrawn = 0;
  let departures = 0;
  let replaced = 0;
  const all: Left[] = [];
  const inForce = new Set<string>();
  for (const row of rows) {
    const record = redact(row, true);
    if (record.version === 1) inForce.add(record.id);
    notes += Buffer.byteLength(JSON.stringify(record), 'utf8') + HASH + 2; // two array commas
    if (record.version === 2) {
      withdrawn++;
      manifest += Buffer.byteLength(JSON.stringify({record_id: record.id, version: 2}), 'utf8') + HASH + 2;
      const ways = left(row);
      departures += ways.length;
      all.push(...ways);
      if (ways.at(-1)?.how === 'replaced') replaced++;
      for (const way of ways) manifest += Buffer.byteLength(JSON.stringify(way), 'utf8') + 1;
    }
    if (notes + manifest >= MAX_BUNDLE_BYTES) return over;
  }
  const blank = '0'.repeat(64);
  const empty = Buffer.byteLength(JSON.stringify({schema_version: 4, namespace, records: [], record_hashes: [],
    withdrawals: [], withdrawal_hashes: [], departures: [], history: [], history_left_out: replaced, watermark: `${withdrawn}:${blank}`, sha256: blank}), 'utf8');
  // A list of n entries has n-1 commas, not n.
  const aside = asideIn(db, namespace, id => inForce.has(id));
  const more = moreOf(db, ledger, namespace, all, aside);
  const set = more === undefined ? 0 : Buffer.byteLength(JSON.stringify(more), 'utf8') - 1;
  const bytes = empty + notes - (records ? 2 : 0) + manifest - (withdrawn ? 2 : 0) - (departures ? 1 : 0) + set;
  if (bytes >= MAX_BUNDLE_BYTES) return over;
  const slots = MAX_BUNDLE_RECORDS - records;
  const fitting = records ? Math.floor((MAX_BUNDLE_BYTES - 1 - bytes) / ((notes + manifest) / records)) : slots;
  const near = records >= BACKUP_WARN_SHARE * MAX_BUNDLE_RECORDS || bytes >= BACKUP_WARN_SHARE * MAX_BUNDLE_BYTES;
  return {state: near ? 'near_limit' : 'ok', ...limits, bytes, notes_left: Math.min(slots, fitting)};
}

// `withHistory`: asked by name, the replaced texts go too. Without it, how many stay out is said.
export function exportBundle(db: DatabaseSync, ledger: Ledger, namespace: string, readOnly: boolean, hidden: Hidden,
    withHistory: boolean) {
  const records: RecordRow[] = [];
  let bytes = 0;
  const named = hidden.hiddenByLedger();
  const rule = claims.hiddenRow(db, named, true);
  const left = leaving(db, namespace, named, hidden);
  // By the place of their link: a restore writes them in this order, which is the order of the versions.
  const place = new Map(history.supersessions(db, namespace).map((row, index) => [row.old_id, index]));
  const replaced: Left[] = [];
  const withdrawn: Left[] = [];
  const old: Array<{record_id: string; text: string}> = [];
  let versions = 0;
  const rows = db.prepare(`
    SELECT id,version,source_ref,observed_at,recorded_at,text,withdrawn_at,${fieldColumns(db).all},${rule.sql} AS hidden
    FROM records WHERE namespace=? ORDER BY id LIMIT ?
  `).iterate(...rule.bind(namespace), namespace, MAX_BUNDLE_RECORDS + 1) as Iterable<RecordRow & {hidden: number}>;
  for (const row of rows) {
    const record = validateNote(redact(row, true));
    bytes += Buffer.byteLength(JSON.stringify(record), 'utf8');
    if (records.length === MAX_BUNDLE_RECORDS || bytes > MAX_BUNDLE_BYTES) throw exportRefusal(db, namespace);
    records.push(record);
    if (record.version === 1) continue;
    const ways = left(row);
    for (const way of ways) (way.how === 'replaced' ? replaced : withdrawn).push(way);
    if (ways.at(-1)?.how !== 'replaced') continue;
    versions++;
    const text = withHistory && ways[0].replaced_by !== null ? history.textOf(db, namespace, record.id) : undefined;
    if (text !== undefined) old.push({record_id: record.id, text});
  }
  replaced.sort((a, b) => (place.get(a.record_id) ?? Infinity) - (place.get(b.record_id) ?? Infinity) || 0);
  // Rule 1: the manifest names what this bundle carries withdrawn, derived sources included.
  const withdrawals = records.filter(record => record.version === 2)
    .map(record => ({record_id: record.id, version: record.version}));
  // Rule 12: the ledger is completed before a watermark is read from it.
  if (!readOnly) completeLedger(db, ledger);
  const inForce = new Set(records.filter(record => record.version === 1).map(record => record.id));
  const aside = asideIn(db, namespace, id => inForce.has(id));
  const ways = [...replaced, ...withdrawn];
  const more = moreOf(db, ledger, namespace, ways, aside);
  const bundle = {schema_version: more === undefined ? 4 : more.criteria ? 7 : 5, namespace, records, record_hashes: records.map(sha),
    withdrawals, withdrawal_hashes: withdrawals.map(sha), departures: ways, history: old,
    history_left_out: versions - old.length, ...more, watermark: currentWatermark(db, ledger, namespace)};
  const result = {...bundle, sha256: sha(bundle)};
  const size = Buffer.byteLength(JSON.stringify(result), 'utf8');
  if (size < MAX_BUNDLE_BYTES) return result;
  if (size - Buffer.byteLength(JSON.stringify(old), 'utf8') < MAX_BUNDLE_BYTES) {
    throw new CortexError('LIMIT_EXCEEDED', 'export refused: with its history the backup of this namespace would be larger ' +
      'than 8 MiB. Nothing was lost or changed. Without the history it fits: run export without asking for it');
  }
  throw exportRefusal(db, namespace);
}

export function completeLedger(db: DatabaseSync, ledger: Ledger) {
  try { syncLedgers(db, ledger); } catch (error) {
    // Only file system errors are about the ledger; a busy database keeps its own error.
    if ((error as NodeJS.ErrnoException).syscall === undefined) throw error;
    throw new CortexError('UNAVAILABLE', `WITHDRAWAL_LEDGER_UNREADABLE: ${RECOVERY.WITHDRAWAL_LEDGER_UNREADABLE}`, error);
  }
}

function exportRefusal(db: DatabaseSync, namespace: string): CortexError {
  const row = db.prepare('SELECT COUNT(*) AS n FROM records WHERE namespace=?').get(namespace)!;
  return exportLimit(Number(row.n));
}

// How the notes of a version 4 bundle left, and the replaced texts it carries.
export function readLeft(value: unknown): Left {
  const data = object(value);
  if ((data.how !== 'replaced' && data.how !== 'withdrawn') || data.reason_code === undefined) throw new CortexError('INVALID_BUNDLE');
  const via = DOORS.find(door => door === data.via);
  if (via === undefined) throw new CortexError('INVALID_BUNDLE');
  return {record_id: bounded(data.record_id, 128), how: data.how,
    reason_code: data.reason_code === null ? null : reasonCode(data)!, via, at: data.at === null ? null : timestamp(data.at),
    replaced_by: data.replaced_by === null ? null : bounded(data.replaced_by, 128)};
}

export function readText(value: unknown) {
  const data = object(value);
  return {record_id: bounded(data.record_id, 128), text: bounded(data.text, 65536)};
}

// Whether they fit the records and each other: every note that is not current says how it left, what replaced it is in the
// bundle and is not itself or one before it, and only a note that was replaced and not withdrawn since has an old text.
function leftFits(records: Core[], departures: Left[], old: Array<{record_id: string}>, leftOut: unknown): boolean {
  const versions = new Map(records.map(row => [row.id, row.version]));
  const ways = new Map<string, Map<string, Left>>();
  for (const way of departures) {
    const known = ways.get(way.record_id) ?? new Map<string, Left>();
    if (versions.get(way.record_id) !== 2 || known.has(way.how) || (way.replaced_by !== null &&
        (way.how !== 'replaced' || way.at === null || !versions.has(way.replaced_by)))) return false;
    ways.set(way.record_id, known.set(way.how, way));
  }
  if (records.some(row => row.version === 2 && !ways.has(row.id))) return false;
  const next = (id: string) => ways.get(id)?.get('replaced')?.replaced_by ?? null;
  // Each note is walked once: `clear` are those whose replacements are known to end.
  const clear = new Set<string>();
  for (const id of ways.keys()) {
    const path = new Set<string>();
    for (let at: string | null = id; at !== null && !clear.has(at); at = next(at)) {
      if (path.has(at)) return false;
      path.add(at);
    }
    for (const seen of path) clear.add(seen);
  }
  const replaced = [...ways].filter(([, known]) => !known.has('withdrawn')).map(([id]) => id);
  const held = new Set(old.map(row => row.record_id));
  return held.size === old.length && [...held].every(id => next(id) !== null && !ways.get(id)!.has('withdrawn')) &&
    leftOut === replaced.length - held.size;
}

// The records of a bundle whose seal, records and manifest are right, the ids the manifest names, and how its notes left.
// What versions 1 to 3 do not say of their notes is not known.
export function readBundle(namespace: string, data: Dict) {
  const version = data.schema_version;
  if ((version !== 1 && version !== 2 && version !== 3 && version !== 4 && version !== 5 && version !== 6 && version !== 7) || data.namespace !== namespace ||
      !Array.isArray(data.records) || data.records.length > MAX_BUNDLE_RECORDS) {
    throw new CortexError('INVALID_BUNDLE');
  }
  let records: Core[];
  let departures: Left[] = [];
  let old: Array<{record_id: string; text: string}> = [];
  let aside: SetAside[] = [];
  let unions: Union[] | undefined;
  let rules: criteria.Criterion[] | undefined;
  try {
    records = data.records.map(version >= 3 ? validateNote : validateRecord);
    if (data.criteria !== undefined) {
      if (version < 6) throw new CortexError('INVALID_BUNDLE');
      rules = criteria.fromCopy(data.criteria);
    } else if (version === 7) throw new CortexError('INVALID_BUNDLE');
    if (version >= 5) {
      if (!Array.isArray(data.set_aside)) throw new CortexError('INVALID_BUNDLE');
      aside = data.set_aside.map(readAside);
    } else if (data.set_aside !== undefined) throw new CortexError('INVALID_BUNDLE');
    // A copy without the list is read: its unions stay unused until somebody looks at them.
    if (data.unions !== undefined) {
      if (version < 6 || !Array.isArray(data.unions)) throw new CortexError('INVALID_BUNDLE');
      unions = data.unions.map(readUnion);
    }
    if (version >= 4) {
      if (!Array.isArray(data.departures) || !Array.isArray(data.history)) throw new CortexError('INVALID_BUNDLE');
      departures = data.departures.map(readLeft);
      old = data.history.map(readText);
    }
  } catch (error) {
    if (!(error instanceof CortexError)) throw error;
    throw new CortexError('INVALID_BUNDLE');
  }
  const record_hashes = records.map(sha);
  const sealed = version === 1 ? {schema_version: 1, namespace, records, record_hashes} :
    {schema_version: version, namespace, records, record_hashes, withdrawals: data.withdrawals,
      withdrawal_hashes: data.withdrawal_hashes,
      ...(version >= 4 && {departures, history: old, history_left_out: data.history_left_out}),
      ...(version >= 5 && {set_aside: aside}), ...(unions && {unions}), ...(rules && {criteria: rules}), watermark: data.watermark};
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
  if (version >= 4 && !leftFits(records, departures, old, data.history_left_out)) throw new CortexError('INVALID_BUNDLE');
  // One of these versions is only made when there is a criterion or a union.
  if (version >= 6 && !rules?.length && joinedBy(departures).size === 0) throw new CortexError('INVALID_BUNDLE');
  if ((version === 5 || aside.length > 0) && !asideFits(records, aside)) throw new CortexError('INVALID_BUNDLE');
  return {version, records: records.map((record): RecordRow => ({...NO_FIELDS, ...record})), named, departures, old, aside, rules: rules ?? [],
    unions: version < 6 ? {right: [], wrong: []} : checkUnions(records, departures, old, unions ?? [])};
}

// What a restore writes. `old` are the notes that come back with their text as history: written as current ones, and moved
// to the history once what replaced them is there. `withdrawn` and `replaced` are what the ledgers say.
export function planRestore({version, records, named, departures, old, aside, unions: said}: ReturnType<typeof readBundle>, {withdrawn, replaced, reinstated}: Named, now: string) {
  const held = new Set(records.map(row => row.id));
  const says = (how: Left['how']) => new Map(departures.filter(way => way.how === how).map(way => [way.record_id, way]));
  const [replacedHere, withdrawnHere] = [says('replaced'), says('withdrawn')];
  // An older copy lists a replaced note among the withdrawn: the ledger may still tell them apart, and by what.
  if (version < 4) {
    // In the order they left, which is the one the versions are given in.
    const when = (row: RecordRow) => row.withdrawn_at ?? '';
    for (const {id, version: at, withdrawn_at} of records.toSorted((a, b) => when(a) < when(b) ? -1 : when(a) > when(b) ? 1 : 0)) {
      const by = at === 2 ? replaced.get(id) ?? reinstated.get(id) : undefined;
      if (by === undefined) continue;
      replacedHere.set(id, {record_id: id, how: 'replaced', reason_code: null, via: 'unknown', at: withdrawn_at,
        replaced_by: held.has(by) && by !== id ? by : null});
    }
  }
  const gone = new Set([...withdrawn, ...withdrawnHere.keys(), ...[...named].filter(id => !replacedHere.has(id))]);
  // SC-017: what derives from a note set aside goes when that one was withdrawn since.
  for (const entry of aside) if (gone.has(entry.with)) gone.add(entry.record_id);
  // SC-008 annex A6: a union that was undone after the copy was made. What came back from it is in force again, if the copy
  // has its text.
  const back = new Set([...replacedHere.values()].filter(({record_id, replaced_by}) =>
    replaced_by !== null && reinstated.get(record_id) === replaced_by && !gone.has(record_id)).map(way => way.record_id));
  // What a withdrawn note replaced was withdrawn with it, also when the ledger does not name it.
  const before = new Map<string, string[]>();
  for (const {record_id, replaced_by} of replacedHere.values()) {
    if (replaced_by !== null && !back.has(record_id)) before.set(replaced_by, [...before.get(replaced_by) ?? [], record_id]);
  }
  for (const next = [...gone]; next.length > 0;) {
    for (const id of before.get(next.pop()!) ?? []) if (!gone.has(id)) { gone.add(id); next.push(id); }
  }
  const texts = new Map(old.filter(row => !gone.has(row.record_id)).map(row => [row.record_id, row.text]));
  const current = new Map([...back].filter(id => !gone.has(id) && texts.has(id)).map(id => [id, texts.get(id)!]));
  // SC-017: what comes back from a union that was set aside is set aside too.
  const own = new Map(aside.filter(entry => entry.record_id === entry.with).map(entry => [entry.record_id, entry]));
  const joined = [...current.keys()].flatMap(id => {
    for (let by = replacedHere.get(id)?.replaced_by; by; by = replacedHere.get(by)?.replaced_by) {
      const entry = own.get(by);
      if (entry) return [{...entry, record_id: id, with: id}];
    }
    return [];
  });
  for (const id of current.keys()) { texts.delete(id); replacedHere.delete(id); }
  const unknown = {reason_code: null, via: 'unknown', at: null, replaced_by: null} as const;
  const left: Left[] = [...replacedHere.values()];
  const rows = records.map((record): RecordRow => {
    const {id} = record;
    const text = texts.get(id) ?? current.get(id);
    if (text !== undefined) return {...record, version: 1, text, withdrawn_at: null};
    // Current in the copy and only replaced since, by a note that the copy does not have.
    const since = record.version === 1 && !gone.has(id) && replaced.has(id);
    if (since) left.push({record_id: id, how: 'replaced', ...unknown});
    if (gone.has(id)) {
      const why = withdrawnHere.get(id);
      if (why) left.push(why);
      else if (record.version === 1 || replacedHere.has(id)) left.push({record_id: id, how: 'withdrawn', ...unknown});
    }
    return record.version === 1 && (since || gone.has(id)) ? {...record, version: 2, text: null, withdrawn_at: now} : record;
  });
  const set = [...aside.filter(entry => !gone.has(entry.record_id) && !gone.has(entry.with)), ...joined];
  // SC-024: a union that is there without its sentences is not served. One that was set aside stays as it was.
  const links = new Map(left.filter(way => way.how === 'replaced').map(way => [way.record_id, way.replaced_by]));
  const unions = said.right.filter(({record_id, sentences}) => !gone.has(record_id) && sentences.every(row => links.get(row.record_id) === record_id));
  const inForce = new Set(rows.filter(row => row.version === 1 && !texts.has(row.id)).map(row => row.id));
  const unchecked = said.wrong.filter(id => inForce.has(id));
  // One that was joined again or corrected is history: it is said too, and set aside if it comes back.
  const waiting = said.wrong.filter(id => !inForce.has(id) && !gone.has(id));
  const already = new Set(set.map(entry => entry.record_id));
  for (const id of unchecked) if (!already.has(id)) set.push({record_id: id, with: id, via: 'unknown', at: now});
  return {rows, left, texts, set, unions, unchecked, waiting};
}

// What the person is told of the unions of a copy that are there without their sentences: `unchecked` in force, `waiting` as history.
export function sayUnchecked(ledger: Ledger, unchecked: string[], waiting: string[]) {
  const wrong = [...unchecked, ...waiting];
  if (wrong.length === 0) return;
  ledger.warnings.push({warning: 'UNION_NOT_CHECKED', record_ids: wrong, detail: `${wrong.length} note(s) of this copy join others, and ` +
    'the copy does not say, or says wrongly, which note each sentence comes from. ' + (unchecked.length === 0 ? '' :
    (waiting.length === 0 ? 'They are' : `${unchecked.length} are`) + ' set aside: not used, not lost. Read each one and, if it is right, ' +
    'run cortex recover <scope.json> <database> <record_id> --version 1') + (unchecked.length === 0 || waiting.length === 0 ? '' : '. ') +
    (waiting.length === 0 ? '' : `${waiting.length} were replaced by a later note (${waiting.join(', ')}): not used now, and set aside if they come back`)});
}

// SC-014 on `restore`: a record that would come back with a text withdrawn under another identifier, one
// that neither the ledger nor the manifest names, stops the restore unless the operator keeps it by name.
// A replaced text that comes back as history is checked as one that comes back current.
// `look` takes them one by one and `finish` says of all of them at once.
export type Answers = {keep?: string[]; skipWithdrawalCheck?: boolean};
export function restoredCheck(db: DatabaseSync, ledger: Ledger, namespace: string, options: Answers) {
  const keep = new Set(options.keep);
  const stopped: string[] = [];
  let skipped = false;
  return {
    look(id: string, text: string) {
      if (options.skipWithdrawalCheck) {
        skipped ||= skippedCheck(ledger, namespace).length > 0;
        return;
      }
      const found = matching(ledger, namespace, text);
      if (found.length === 0) return;
      if (!keep.has(id)) stopped.push(id);
      else recordAnswer(db, namespace, id, 'restore', found.map(name => [name, 'kept']));
    },
    finish() {
      if (skipped) recordAnswer(db, namespace, '', 'restore', [['', 'check_skipped']]);
      if (stopped.length > 0) {
        throw new WithdrawnBefore(stopped, 'records of this bundle hold a text that was withdrawn under another ' +
          'identifier. Nothing was restored and nothing was deleted. To keep them, run restore again adding ' +
          '--keep <record_id> for each one in record_ids');
      }
    },
  };
}

export function checkRestored(db: DatabaseSync, ledger: Ledger, namespace: string, records: RecordRow[], options: Answers) {
  const check = restoredCheck(db, ledger, namespace, options);
  for (const record of records) check.look(record.id, record.text!);
  check.finish();
}

// SC-006 annex A6: joining another database to this one. `readSide` says what one of them holds, `planJoin` decides from
// both, without writing, what would be done, and src/store.ts does it. It is not a restore and shares none of its checks.
export type JoinNote = RecordRow & {
  state: 'current' | 'replaced' | 'withdrawn';
  // What replaced it, when that is known, and how it left.
  replaced_by: string | null; left: Pick<Left, 'reason_code' | 'via' | 'at'> | null;
};
export type JoinSide = {
  namespace: string; path: string;
  // Every note of the namespace, as its readers see it. `links` are the replaced ones in the order they were replaced.
  notes: JoinNote[]; links: string[];
  // What is known as withdrawn, also by the ledger alone, and the marks of the texts.
  withdrawn: string[]; marks: Mark[]; find: (text: string) => Mark[]; keys: Map<string, Buffer>;
  // What only the ledger knows as replaced: a note corrected after the copy that this database was put back from.
  corrected: string[];
  // The notes that only the ledger says were withdrawn, as the database still holds them: a withdrawal that was cut.
  unfinished: JoinNote[];
  // Which note derives from which, and what a person answered in earlier joins.
  derived: Array<{id: string; from: string}>; answers: Map<string, string>;
  // What a join leaves where it is: claims, and the notes of other namespaces.
  claims: number; elsewhere: number;
  // What a join cannot take yet, by its name in `NOT_JOINED`.
  notYet: Partial<Record<keyof typeof NOT_JOINED, number>>;
  // The notes that this database keeps and no read would give as in use once those of `leaving` have left: set aside, of the agenda,
  // or resting on a condition that is not met (`currentNotes` in src/reads.ts).
  idle: (leaving: Iterable<string>) => Set<string>;
  // SC-036: the notes that say where they hold or what they may be used for.
  scoped: Set<string>;
  // SC-035: the control questions, and those whose text holds a withdrawn one, which no join takes.
  questions: control.Question[]; quoting: Set<string>;
};

// The tables of the namespace that a join does not take yet, each by the one that has a row for each thing. A source with any is
// not joined: without them it would lose what the person tidied, wrote down or was waiting for, and nothing would say so.
export const NOT_JOINED = {set_aside: 'set_aside', unions: 'union_sentences', criteria: 'criteria', conditions: 'dependencies', sources: 'sources',
  agenda: 'agenda', inquiries: 'research', names: 'entities', reviews: 'note_reviews', validity: 'note_validity'} as const;
const EACH: Partial<Record<keyof typeof NOT_JOINED, string>> = {set_aside: 'DISTINCT root', unions: 'DISTINCT union_id',
  reviews: 'DISTINCT record_id'};

export function readSide(db: DatabaseSync, ledger: Ledger, namespace: string, hidden: Hidden): JoinSide {
  const named = hidden.hiddenByLedger();
  const gone = hidden.gone();
  const left = history.departures(db, namespace, gone, named);
  const own = history.departures(db, namespace, new Set(), new Set());
  const rows = db.prepare(`SELECT id,version,source_ref,observed_at,recorded_at,text,withdrawn_at,${fieldColumns(db).all}
    FROM records WHERE namespace=? ORDER BY id`).all(namespace) as RecordRow[];
  const unfinished: JoinSide['unfinished'] = [];
  const notes = rows.map((row): JoinNote => {
    const why = left(row).at(-1);
    const held = row.text ?? history.textOf(db, namespace, row.id) ?? null;
    const as = (why: history.Departure | undefined): JoinNote => ({...row, text: why?.how === 'withdrawn' ? null : held, state: why?.how ?? 'current',
      replaced_by: why?.replaced_by ?? null, left: why ? {reason_code: why.reason_code, via: why.via, at: why.at} : null});
    if (why?.how === 'withdrawn') {
      const before = as(own(row).at(-1));
      if (before.state !== 'withdrawn') unfinished.push(before);
    }
    return as(why);
  });
  const marks = allMarks(ledger, namespace);
  const held = new Set(notes.map(note => note.id));
  const has = (table: string) => db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?").get(table) !== undefined;
  const count = (sql: string) => Number(db.prepare(sql).get(namespace)!.n);
  const away = [...claims.setAsideIds(db, namespace), ...has('agenda') ? db.prepare('SELECT record_id AS id FROM agenda WHERE namespace=?').all(namespace)
    .map(row => String(row.id)) : []];
  const questions = control.stored(db, namespace);
  return {
    questions, quoting: new Set(questions.filter(held => within(ledger, namespace, held.question).length > 0).map(held => held.id)),
    namespace, path: ledger.path, notes, links: history.supersessions(db, namespace).map(row => row.old_id),
    withdrawn: [...new Set([...notes.filter(note => note.state === 'withdrawn').map(note => note.id), ...gone])].sort(),
    marks, ...recognise(marks), unfinished,
    corrected: [...correctedIds(ledger, namespace)].filter(id => !held.has(id)).sort(),
    derived: claims.hasClaims(db) ? db.prepare(`SELECT DISTINCT record_id AS id, derived_from AS "from" FROM claim_refs
      WHERE namespace=? AND derived_from IS NOT NULL ORDER BY 1, 2`).all(namespace).map(row => ({...row})) as JoinSide['derived'] : [],
    answers: new Map(has('cortex_meta') ? db.prepare("SELECT key, value FROM cortex_meta WHERE key LIKE 'join:%' ORDER BY key").all()
      .map(row => [String(row.key).slice('join:'.length), String(row.value)]) : []),
    claims: has('claims') ? count('SELECT COUNT(*) AS n FROM claims WHERE namespace=?') : 0,
    elsewhere: count('SELECT COUNT(*) AS n FROM records WHERE namespace<>?'),
    notYet: Object.fromEntries((Object.keys(NOT_JOINED) as Array<keyof typeof NOT_JOINED>).filter(name => has(NOT_JOINED[name]))
      .map(name => [name, count(`SELECT COUNT(${EACH[name] ?? '*'}) AS n FROM ${NOT_JOINED[name]} WHERE namespace=?`)]).filter(([, n]) => n !== 0)),
    scoped: new Set(has('note_validity') ? db.prepare('SELECT id FROM note_validity WHERE namespace=?').all(namespace).map(row => String(row.id)) : []),
    idle: leaving => new Set([...away, ...claims.conditions(db, namespace, new Set([...named, ...leaving])).lapsed.keys()]),
  };
}

const JOIN_CHOICES = {
  // One identifier, two texts. Never settled alone.
  same_id_other_text: ['destination', 'both'],
  // A note of the destination that the source withdrew, by identifier or by text.
  withdrawn_in_source: ['keep', 'withdraw'],
  // A current note of the source whose text the source itself withdrew under another identifier.
  withdrawn_and_saved_again: ['leave_out', 'enter'],
  // Current in the destination, and replaced by another note in the source.
  replaced_in_source: ['keep', 'replace'],
  // The same text with other fields or dates: the destination stands unless the person says otherwise.
  other_fields: ['destination', 'source'],
} as const;
type JoinKind = keyof typeof JOIN_CHOICES;
export type JoinChoice = {
  choice: string; kind: JoinKind; source_id: string | null; destination_id: string | null; options: readonly string[];
  // What was answered; null while a person has to. Only `other_fields` has a default.
  answer: string | null;
  fields?: Record<string, {source: unknown; destination: unknown}>; withdrawn_ids?: string[]; replaced_by?: string;
  // The destination has the text as withdrawn too, because a join told it so and not because it withdrew it.
  known_in_destination?: true;
  // How many other notes of the destination would be withdrawn with it.
  also_withdraws?: number;
};
const COMPARED = ['source_ref', 'observed_at', 'recorded_at', 'kind', 'project', 'entered_via', 'principal'] as const;
export type JoinAnswers = Record<string, string>;
type OldVersion = {note: JoinNote; id: string; by: string; there: boolean};

const nfc = (text: string) => text.normalize('NFC');
const alike = (text: string) => loose(unlabelled(text));

const linked = (notes: Array<[string, string]>) => {
  const map = new Map<string, string[]>();
  for (const [key, id] of notes) map.set(key, [...map.get(key) ?? [], id]);
  return map;
};

// Withdrawing a note takes with it what it replaced and what derives from it.
function taking({notes, derived}: Pick<JoinSide, 'notes' | 'derived'>) {
  const state = new Map(notes.map(note => [note.id, note.state]));
  const before = linked(notes.filter(note => note.replaced_by !== null).map(note => [note.replaced_by!, note.id]));
  const below = linked(derived.map(({id, from: origin}) => [origin, id]));
  const withThem = (ids: string[]) => {
    const all = new Set(ids);
    for (const id of all) for (const next of [...before.get(id) ?? [], ...below.get(id) ?? []]) {
      if (state.get(next) !== 'withdrawn') all.add(next);
    }
    return all;
  };
  // Replacing a note takes only what derives from it: what it had replaced is still its history.
  return {withThem, belowThem: (ids: string[]) =>
    withThem(ids.flatMap(id => below.get(id) ?? []).filter(id => state.get(id) !== 'withdrawn'))};
}

// The withdrawn notes of the source that a text or a note of the destination is of.
const idsOf = (from: JoinSide, text: string) => [...new Set(from.find(text).map(mark => mark.id))].sort();
const withdrawnAs = (from: JoinSide, {id, text}: JoinNote) => [...new Set([...from.withdrawn.includes(id) ? [id] : [], ...idsOf(from, text!)])].sort();

// The name of a question, the same in a later join while the notes it is about say the same, whatever else is answered.
function nameOf(from: JoinSide, to: JoinSide, kind: JoinKind, source: JoinNote | null, destination: JoinNote | null, withdrawn_ids: string[] = []) {
  const said = (note: JoinNote | null) => note && [note.id, note.text];
  return sha([kind, from.namespace, to.namespace, said(source), said(destination), withdrawn_ids,
    kind === 'replaced_in_source' ? source!.replaced_by : null,
    kind === 'other_fields' ? COMPARED.map(name => source![name]) : null]).slice(0, 16);
}

// The identifier that a note of the source gets when the destination has another text under its own.
function apart(from: JoinSide, {id, text}: JoinNote): string {
  const hash = sha([from.namespace, id, nfc(text!)]);
  return `${hash.slice(0, 8)}-${hash.slice(8, 12)}-8${hash.slice(13, 16)}-a${hash.slice(17, 20)}-${hash.slice(20, 32)}`;
}

// The destination as it was before a join that was cut while it withdrew what these answers take: the notes to withdraw,
// and what derives from those to replace. The ledger already names them and the database still holds them: the same
// question is asked, and the same command finishes. `except` are those that would not leave after all.
function uncut(from: JoinSide, to: JoinSide, given: JoinAnswers, except: ReadonlySet<string>): {side: JoinSide; back: string[]} {
  if (to.unfinished.length === 0) return {side: to, back: []};
  const held = new Map(to.unfinished.map(note => [note.id, note]));
  const notes = to.notes.map(note => held.get(note.id) ?? note);
  const there = new Map(notes.map(note => [note.id, note]));
  const says = (answer: string, name: string) => given[name] === answer;
  const withdrawn = to.unfinished.filter(note => note.text !== null &&
    says('withdraw', nameOf(from, to, 'withdrawn_in_source', null, note, withdrawnAs(from, note)))).map(note => note.id);
  const replaced = from.notes.filter(note => note.state === 'replaced')
    .flatMap(note => [note.id, ...note.text === null ? [] : [apart(from, note)]].filter(id => there.get(id)?.state === 'current' &&
      says('replace', nameOf(from, to, 'replaced_in_source', note, there.get(id)!))));
  const {withThem, belowThem} = taking({notes, derived: to.derived});
  const back = new Set([...withThem(withdrawn), ...belowThem(replaced)].filter(id => held.has(id) && !except.has(id)));
  return {back: [...back], side: {...to, notes: to.notes.map(note => back.has(note.id) ? held.get(note.id)! : note),
    withdrawn: to.withdrawn.filter(id => !back.has(id)), marks: to.marks.filter(({id}) => !back.has(id)),
    find: text => to.find(text).filter(({id}) => !back.has(id)),
    unfinished: to.unfinished.filter(({id}) => !back.has(id))}};
}

export function planJoin(from: JoinSide, known: JoinSide, given: JoinAnswers) {
  // A note that was withdrawn before, and that this join does not take, stays withdrawn: it is decided again without it.
  const except = new Set<string>();
  for (;;) {
    const {side, back} = uncut(from, known, given, except);
    const {leaving, ...plan} = planFrom(from, side, known, given);
    const stay = back.filter(id => !leaving.has(id));
    if (stay.length === 0) return plan;
    for (const id of stay) except.add(id);
  }
}

// `to` is the destination as it is decided from, and `known` as it is now.
function planFrom(from: JoinSide, to: JoinSide, known: JoinSide, given: JoinAnswers) {
  // Which notes of the destination are replaced depends on what each note of the source is there, and the other way
  // round. So it is decided again without the ones to be replaced, until nothing changes. One that cannot be replaced
  // after all stays (`barred`), which makes this end.
  const settle = (answers: JoinAnswers, asked: Set<string>) => {
    const replacing = new Set<string>();
    const barred = new Set<string>();
    for (;;) {
      const plan = decide(from, to, answers, replacing, barred, asked);
      const replaced = new Set(plan.versions.filter(version => version.there).map(version => version.id));
      const failed = [...replacing].filter(id => !replaced.has(id));
      if (failed.length === 0 && replaced.size === replacing.size) return {...plan, barred};
      for (const id of failed) { replacing.delete(id); barred.add(id); }
      if (failed.length === 0) for (const id of replaced) replacing.add(id);
    }
  };
  const asked = new Set<string>();
  const {answered, summary, barred, leaving, goneThere, marksThere, ...work} = settle(given, asked);
  // An answer may leave another without its question. The questions are asked again as a person saw them: first with no
  // answer, then with the answers to those.
  const spare = Object.keys(given).filter(key => !answered.has(key) && !to.answers.has(key));
  if (spare.some(key => !asked.has(key))) {
    const shown = new Set<string>();
    for (let count = -1; shown.size > count;) {
      count = shown.size;
      settle(Object.fromEntries(Object.entries(given).filter(([key]) => shown.has(key))), shown);
    }
    for (const key of shown) asked.add(key);
  }
  const missing = spare.filter(key => !asked.has(key));
  if (missing.length > 0) {
    throw new CortexError('INVALID_INPUT', `JOIN_ANSWER: nothing asks for ${missing.map(key => JSON.stringify(key.slice(0, 32))).join(', ')}. ` +
      'Take it out of the answers file and ask for the summary again');
  }
  // They are kept too, so that the same command can be repeated.
  for (const key of spare) answered.set(key, given[key]);

  // What the ledger of the destination has to learn, also after a cut. Both names of a mark count as held.
  const heldMarks = new Set(known.marks.map(({id, mark}) => `${mark} ${id}`));
  const heldIds = new Set(known.withdrawn);
  const marked = new Set(from.marks.map(({id}) => id));
  const {stays, ...written} = work;
  const lines: Entry[] = [
    ...from.marks.filter(({id, mark}) => !heldMarks.has(`${mark} ${id}`) && !heldMarks.has(`${mark} ${asideOf(from, id)}`))
      .map(({id, mark, namespace}) => ({namespace: to.namespace, id: stays(id) ? asideOf(from, id) : id, mark, mark_namespace: namespace})),
    ...from.withdrawn.filter(id => !marked.has(id) && !heldIds.has(id) && !stays(id)).map(id => ({namespace: to.namespace, id})),
  ];
  const seen = ({namespace, path, notes, links, unfinished, derived}: JoinSide) => ({namespace, path: resolve(path), notes, links, unfinished, derived});
  const fingerprint = sha([
    {...seen(from), withdrawn: from.withdrawn, marks: from.marks.map(mark => JSON.stringify(mark)).sort(),
      ...(from.questions.length > 0 && {questions: from.questions})},
    {...seen(to), withdrawn: [...goneThere], marks: marksThere.map(mark => JSON.stringify(mark)).sort(), answers: [...to.answers]},
    [...answered].sort(([a], [b]) => a < b ? -1 : 1),
  ]);
  const {enter, versions, update, withdraw, finish, questions} = written;
  return {
    leaving,
    // What is written, for src/store.ts.
    work: {...written, lines, answered, keys: from.keys},
    summary: {
      fingerprint, changes: enter.length + versions.length + update.length + withdraw.length + finish.length + lines.length + answered.size + questions.length,
      ...summary, not_replaced: [...barred], answers_not_needed: spare,
    },
  };
}

// The mark of a note that stays in the destination goes under another name: its own would hide it.
const asideOf = (from: JoinSide, id: string) => 'joined-' + sha([from.namespace, id]).slice(0, 32);

// What would be done with these answers when the notes of `replacing` are replaced and those of `barred` are not.
function decide(from: JoinSide, to: JoinSide, given: JoinAnswers, replacing: ReadonlySet<string>, barred: ReadonlySet<string>, asked: Set<string>) {
  const there = new Map(to.notes.map(note => [note.id, note]));
  const here = new Map(from.notes.map(note => [note.id, note]));
  const aside = (id: string) => asideOf(from, id);
  const goneHere = new Set(from.withdrawn);
  // What the destination withdrew itself: it made the mark, or it holds the note as withdrawn. With a shared key and
  // identifier the source may say exactly the same, so that is looked at first. What the destination knows only from
  // this source, after a cut or an earlier join, is told apart, so that the same summary holds before and after them.
  const markedThere = new Set(to.marks.filter(({own}) => own).map(({id}) => id));
  const heldAsGone = new Set(to.notes.filter(note => note.state === 'withdrawn').map(note => note.id));
  const fromHere = new Set(from.withdrawn.flatMap(id => [id, aside(id)]));
  const marksHere = new Set(from.marks.flatMap(({id, mark}) => [`${mark} ${id}`, `${mark} ${aside(id)}`]));
  const goneThere = new Set(to.withdrawn.filter(id => !fromHere.has(id) || markedThere.has(id) || heldAsGone.has(id)));
  const ofThere = ({id, mark, own}: Mark) => own || !marksHere.has(`${mark} ${id}`);
  const marksThere = to.marks.filter(ofThere);
  // A withdrawal without a mark is recognised by its text while the other database still holds it.
  const textsOf = (notes: JoinNote[], gone: Set<string>) =>
    new Set(notes.filter(note => note.text !== null && gone.has(note.id)).map(note => normalise(note.text!)));
  const textsHere = textsOf(to.notes, goneHere);
  const textsThere = textsOf(from.notes, goneThere);
  const idsHere = (text: string) => idsOf(from, text);
  const withdrawnHere = (text: string) => idsHere(text).length > 0 || textsHere.has(normalise(text));
  // The last one is a note that both withdrew and that only the source has a mark of.
  const withdrawnThere = (text: string) => textsThere.has(normalise(text)) || to.find(text).some(ofThere) ||
    idsHere(text).some(id => heldAsGone.has(id) && !markedThere.has(id));

  const choices: JoinChoice[] = [];
  const answered = new Map<string, string>();
  const named = (kind: JoinKind, source: JoinNote | null, destination: JoinNote | null, {withdrawn_ids}: Partial<JoinChoice> = {}) =>
    nameOf(from, to, kind, source, destination, withdrawn_ids);
  const ask = (kind: JoinKind, source: JoinNote | null, destination: JoinNote | null, more: Partial<JoinChoice> = {}): string | undefined => {
    const choice = named(kind, source, destination, more);
    const before = to.answers.get(choice);
    if (before !== undefined) return before;
    asked.add(choice);
    const options: readonly string[] = JOIN_CHOICES[kind];
    const answer = Object.hasOwn(given, choice) ? given[choice] : kind === 'other_fields' ? 'destination' : null;
    if (answer !== null && !options.includes(answer)) throw new CortexError('INVALID_INPUT', `JOIN_ANSWER: ${choice} takes ${options.join(' or ')}`);
    if (!answered.has(choice)) choices.push({choice, kind, source_id: source?.id ?? null, destination_id: destination?.id ?? null, options, answer, ...more});
    if (answer !== null) answered.set(choice, answer);
    return answer ?? undefined;
  };

  // First the destination alone: which of its notes leave.
  const {withThem, belowThem} = taking(to);
  const kept: Array<{id: string; withdrawn: string[]}> = [];
  const withdraw: string[] = [];
  for (const note of to.notes) {
    if (note.text === null || !(goneHere.has(note.id) || withdrawnHere(note.text))) continue;
    const ids = withdrawnAs(from, note);
    const answer = ask('withdrawn_in_source', null, note, {withdrawn_ids: ids, also_withdraws: withThem([note.id]).size - 1});
    if (answer === 'withdraw') withdraw.push(note.id);
    if (answer === 'keep') kept.push({id: note.id, withdrawn: ids});
  }
  const finish = to.unfinished.filter(({id, text}) => text !== null && (goneHere.has(id) || withdrawnHere(text))).map(({id}) => id);
  const leaving = new Set([...withThem([...withdraw, ...finish]), ...belowThem([...replacing])]);
  for (const id of leaving) {
    const text = there.get(id)?.text;
    if (typeof text === 'string') textsThere.add(normalise(text));
  }

  // Then each current note of the source, and after it what it replaced.
  const live = to.notes.filter(note => note.state === 'current' && !leaving.has(note.id) && !replacing.has(note.id))
    .sort((a, b) => a.recorded_at < b.recorded_at ? -1 : a.recorded_at > b.recorded_at ? 1 : 0);
  const byText = new Map<string, JoinNote[]>();
  for (const note of live) byText.set(nfc(note.text!), [...byText.get(nfc(note.text!)) ?? [], note]);
  const place = new Map<string, string>();
  const enter: JoinNote[] = [];
  const update: Array<{id: string; note: JoinNote}> = [];
  const already: string[] = [];
  const replacedThere: string[] = [];
  // Those of the destination that this would take for a note in use, and are not, or would not be after it.
  const idle = new Set<string>();
  const out = [...leaving, ...replacing];
  const unused = to.idle(out);
  const leftOut: string[] = [];
  const leftOutVersions: string[] = [];
  const setAside: string[] = [];
  const correctedSince: string[] = [];
  const correctedThere = new Set(to.corrected);
  const undecided: string[] = [];
  const isGone = (id: string) => goneThere.has(id) || leaving.has(id);
  // The identifier a note has in the destination, and the note that is there under it; undefined when it does not enter.
  const placed = (note: JoinNote): {id: string; held?: JoinNote} | undefined => {
    const held = there.get(note.id);
    if (!held || held.text === null || note.text === null || nfc(held.text) === nfc(note.text)) return {id: note.id, held};
    const answer = ask('same_id_other_text', note, held);
    if (answer !== 'both') {
      (answer === undefined ? undecided : setAside).push(note.id);
      return undefined;
    }
    const id = apart(from, note);
    return {id, held: there.get(id)};
  };
  // The notes of the source that are one of the destination.
  const equals = new Map<string, JoinNote[]>();
  const compare = (note: JoinNote, held: JoinNote) => {
    equals.set(held.id, [...equals.get(held.id) ?? [], note]);
    const fields = Object.fromEntries(COMPARED.filter(name => note[name] !== held[name])
      .map(name => [name, {source: note[name], destination: held[name]}]));
    if (Object.keys(fields).length > 0 && ask('other_fields', note, held, {fields}) === 'source') update.push({id: held.id, note});
  };
  const current = from.notes.filter(note => note.state === 'current');
  for (const note of current) {
    if (isGone(note.id)) { leftOut.push(note.id); continue; }
    const spot = placed(note);
    if (!spot) continue;
    // Left out in an earlier join, and an equal one entered: it is not that one, nor asked about again.
    if (!spot.held && withdrawnHere(note.text!) &&
      to.answers.get(named('withdrawn_and_saved_again', note, null, {withdrawn_ids: idsHere(note.text!)})) === 'leave_out') {
      leftOut.push(note.id);
      continue;
    }
    const same = byText.get(nfc(note.text!)) ?? [];
    // The one it was compared with in an earlier join, which may have other labels since; else the most alike.
    const held = spot.held ?? (same.length > 1 ? same.find(other => to.answers.has(named('other_fields', note, other))) ??
      same.find(other => COMPARED.every(name => other[name] === note[name])) : undefined)
      ?? same.find(other => other.kind === note.kind && other.project === note.project) ?? same[0];
    if (held) {
      place.set(note.id, held.id);
      already.push(note.id);
      if (unused.has(held.id)) idle.add(held.id);
      if (held.state === 'current') compare(note, held);
      else replacedThere.push(note.id);
      continue;
    }
    if (withdrawnThere(note.text!)) {
      leftOut.push(note.id);
      continue;
    }
    // The ledger of the destination would hide it, and rightly: a person corrected it there.
    if (correctedThere.has(spot.id)) { correctedSince.push(note.id); continue; }
    if (withdrawnHere(note.text!)) {
      const ids = idsHere(note.text!);
      const answer = ask('withdrawn_and_saved_again', note, null, {withdrawn_ids: ids, ...(to.find(note.text!).length > 0 && {known_in_destination: true})});
      if (answer !== 'enter') {
        (answer === undefined ? undecided : leftOut).push(note.id);
        continue;
      }
      kept.push({id: spot.id, withdrawn: ids});
      // The next join finds it in the destination with a text that the source withdrew: that is answered here too.
      answered.set(named('withdrawn_in_source', null, {...note, id: spot.id}, {withdrawn_ids: ids}), 'keep');
    }
    place.set(note.id, spot.id);
    enter.push({...note, id: spot.id});
  }

  // Only one of those gives its fields, the last one that was asked to. The others now differ from it, and that is
  // answered here too: a later join would ask again, or change the fields each time.
  const giver = new Map(update.map(({id, note}) => [id, note]));
  for (const [id, note] of giver) for (const other of equals.get(id)!) {
    if (other === note) continue;
    const name = named('other_fields', other, there.get(id)!);
    const choice = choices.find(({choice}) => choice === name);
    if (choice) choice.answer = 'destination';
    answered.set(name, 'destination');
  }
  update.splice(0, update.length, ...[...giver].map(([id, note]) => ({id, note})));

  const beforeHere = linked(from.notes.filter(note => note.replaced_by !== null).map(note => [note.replaced_by!, note.id]));
  const old = new Map<string, OldVersion>();
  const notFilled: string[] = [];
  const visited = new Set<string>();
  const leadsTo = (start: string, end: string) => {
    const seen = new Set<string>();
    for (let at: string | null = start; at !== null && !seen.has(at); at = there.get(at)?.replaced_by ?? null) {
      if (at === end) return true;
      seen.add(at);
    }
    return false;
  };
  for (const next = current.map(note => note.id); next.length > 0;) {
    const parent = next.pop()!;
    for (const id of beforeHere.get(parent) ?? []) {
      const note = here.get(id)!;
      if (note.state !== 'replaced' || visited.has(id)) continue;
      visited.add(id);
      next.push(id);
      if (isGone(id)) { leftOutVersions.push(id); continue; }
      const spot = placed(note);
      if (!spot) continue;
      const by = place.get(parent);
      if (spot.held) {
        place.set(id, spot.id);
        if (spot.held.state === 'replaced' && spot.held.text === null && note.text !== null) notFilled.push(id);
        if (spot.held.state !== 'current' || by === undefined || leadsTo(by, spot.id)) continue;
        if (ask('replaced_in_source', note, spot.held, {replaced_by: by, also_withdraws: belowThem([spot.id]).size}) === 'replace') {
          if (!barred.has(spot.id)) old.set(id, {note, id: spot.id, by, there: true});
          // It stays, also in a later join, where the rest of this one would have made room for it unseen.
          else answered.set(named('replaced_in_source', note, spot.held), 'keep');
        }
        continue;
      }
      // What a note that stays out replaced stays out with it, as a withdrawal takes the whole history.
      if (by === undefined || (note.text !== null && (withdrawnThere(note.text) || withdrawnHere(note.text)))) {
        leftOutVersions.push(id);
        continue;
      }
      place.set(id, spot.id);
      old.set(id, {note, id: spot.id, by, there: false});
    }
  }
  // An old version that nothing leads to: the source does not know what replaced it, so it has no place in any history.
  const loose_ends = from.notes.filter(note => note.state === 'replaced' && !visited.has(note.id)).map(note => note.id);

  const looks = new Map<string, string[]>();
  for (const {id, text} of [...live, ...enter]) looks.set(alike(text!), [...looks.get(alike(text!)) ?? [], id]);
  const similar = enter.flatMap(({id, text}) => {
    const like = looks.get(alike(text!))!.filter(other => other !== id);
    const bare = unlabelled(text!);
    const like_withdrawn = bare !== text && (withdrawnThere(bare) || withdrawnHere(bare));
    return like.length > 0 || like_withdrawn ? [{record_id: id, like, like_withdrawn}] : [];
  });

  // A text that the destination replaced by another one, and that comes back as a note.
  const replacedTexts = linked(to.notes.filter(note => note.state === 'replaced' && note.text !== null).map(note => [nfc(note.text!), note.id]));
  const old_in_destination = enter.flatMap(({id, text}) => replacedTexts.has(nfc(text!)) ? [{record_id: id, replaced: replacedTexts.get(nfc(text!))!}] : []);

  const versions = from.links.filter(id => old.has(id)).map(id => old.get(id)!);
  // What replaces a note inherits its conditions, so that note is looked at as if it stayed.
  // SC-036: nor is a note of the destination replaced by one of the source, which says nothing of where it holds.
  for (const {id, there} of versions) if (there && (to.scoped.has(id) || to.idle(out.filter(other => other !== id)).has(id))) idle.add(id);
  const marked = new Set(from.marks.map(({id}) => id));
  // SC-035: the control questions that the destination does not ask, with the identifiers their notes have there. A note
  // of the source that stayed out for having the identifier of another one is not that other one.
  const referred = (id: string) => {
    const [mine, held] = [here.get(id)?.text, there.get(id)?.text];
    return place.get(id) ?? (mine && held && nfc(mine) !== nfc(held) ? apart(from, here.get(id)!) : id);
  };
  const asks = new Map(to.questions.map(held => [control.keyOf(held), held]));
  const taken = new Set(to.questions.map(held => held.id));
  const questions: control.Question[] = [];
  // Each one that does not enter is named, unless the destination asks the same and expects the same: nothing is lost.
  const questionsLeft: Array<{id: string; why: 'asked_with_other_notes' | 'says_withdrawn'; kept?: string}> = [];
  const listed = (ids: string[]) => JSON.stringify([...ids].sort());
  for (const held of from.questions) {
    const expected = [...new Set(held.expected.map(referred))], absent = [...new Set(held.absent.map(referred))];
    const mine = asks.get(control.keyOf(held));
    if (mine) {
      if (listed(mine.expected) !== listed(expected) || listed(mine.absent) !== listed(absent)) {
        questionsLeft.push({id: held.id, why: 'asked_with_other_notes', kept: mine.id});
      }
    } else if (from.quoting.has(held.id) || withdrawnThere(held.question)) questionsLeft.push({id: held.id, why: 'says_withdrawn'});
    else questions.push({...held, id: taken.has(held.id) ? asideOf(from, held.id) : held.id, expected, absent});
  }
  return {
    enter, versions, update, withdraw, finish, questions, kept, answered, goneThere, marksThere, leaving,
    stays: (id: string) => there.has(id) && there.get(id)!.state !== 'withdrawn' && !leaving.has(id),
    summary: {
      needs_choice: choices.filter(choice => choice.answer === null).length,
      source: {current: current.length, old_versions: from.links.length, withdrawn: from.withdrawn.length},
      enter: enter.map(note => note.id), enter_old_versions: versions.filter(version => !version.there).map(version => version.id),
      already, already_replaced: replacedThere,
      left_out: {withdrawn_in_source: from.withdrawn, withdrawn_text_or_id: leftOut, old_versions: leftOutVersions, by_choice: setAside, corrected_since: correctedSince},
      choices, similar, old_in_destination, finish_withdrawals: finish,
      ...(questions.length > 0 && {control_questions: questions.length}),
      ...(questionsLeft.length > 0 && {control_questions_left_out: questionsLeft}),
      cannot_join_yet: {source: from.notYet, destination: [...idle].sort()},
      not_joined: {claims: from.claims, notes_of_other_namespaces: from.elsewhere, old_versions_without_replacement: loose_ends,
        old_texts_missing_in_destination: notFilled, withdrawn_without_mark: from.withdrawn.filter(id => !marked.has(id)).length},
      destination_after: to.notes.length + enter.length + versions.filter(version => !version.there).length,
      export_limit: MAX_BUNDLE_RECORDS,
    },
  };
}
export type JoinPlan = ReturnType<typeof planJoin>;
export const canJoin = ({cannot_join_yet: {source, destination}}: JoinPlan['summary']) => Object.keys(source).length + destination.length === 0;
export const JOIN_NOT_YET = 'one of the two memories has something that a join does not take yet, or a note that is there and is not in use, or would not be after it. Nothing was ' +
  'joined and no copy was made. The summary names it in `cannot_join_yet`';
