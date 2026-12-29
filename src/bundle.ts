// The bundle: how much of it is used, writing one (`export`) and checking one before `restore` writes anything. The
// transaction of `restore` and its gate are in src/store.ts.
import type { DatabaseSync } from 'node:sqlite';
import * as claims from './claims.ts';
import { CortexError, WithdrawnBefore } from './errors.ts';
import * as history from './history.ts';
import { currentWatermark, type Ledger, matching, type Named, RECOVERY, recordAnswer, skippedCheck, syncLedgers, WATERMARK } from './ledger.ts';
import { redact } from './reads.ts';
import { bounded, type Dict, DOORS, fieldColumns, fieldsFrom, integer, NO_FIELDS, object, reasonCode, type RecordRow, sha, timestamp, uncheckedUnions } from './schema.ts';
import { fits, type Pick as Sentence } from './tidy_union.ts';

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

// SC-017: that a note of the copy is set aside, or derives from one (`with`) that is. Version 5 is a copy that has any: a
// version of Cortex that does not know of them refuses it, instead of serving those notes.
type SetAside = {record_id: string; with: string; via: typeof DOORS[number]; at: string};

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

function readAside(value: unknown): SetAside {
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
// for one written by hand. Version 6 is a copy with any made of sentences, and it names every union it has, so that one whose
// sentences are missing is told apart.
type Union = {record_id: string; sentences: Array<Sentence & {version: number}> | null};

// Each note of these that replaced two or more, with them.
function joinedBy(left: Array<Pick<Left, 'record_id' | 'how' | 'replaced_by'>>): Map<string, Set<string>> {
  const found = new Map<string, Set<string>>();
  for (const {record_id, how, replaced_by} of left) {
    if (how === 'replaced' && replaced_by !== null) found.set(replaced_by, (found.get(replaced_by) ?? new Set()).add(record_id));
  }
  return new Map([...found].filter(([, notes]) => notes.size > 1));
}

function unionsIn(db: DatabaseSync, namespace: string, left: Left[], withdrawn: (id: string) => boolean): Union[] {
  const joined = [...joinedBy(left).keys()].filter(id => !withdrawn(id)).sort();
  if (joined.length === 0 || !db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='union_sentences'").get()) return [];
  const rows = db.prepare(`SELECT source_id AS record_id, source_version AS version, sentence FROM union_sentences
    WHERE namespace=? AND union_id=? ORDER BY position`);
  const made = db.prepare(`SELECT 1 FROM receipts WHERE namespace=? AND operation='tidy' AND json_extract(response,'$.answer')='join'
    AND json_extract(response,'$.record_id')=?`);
  // One that no copy said rightly goes on being so in the next copy, until somebody looks at it.
  const unchecked = uncheckedUnions(db, namespace);
  const unions = joined.map((record_id): Union => {
    const sentences = rows.all(namespace, record_id).map(row => ({...row})) as NonNullable<Union['sentences']>;
    return {record_id, sentences: sentences.length > 0 || unchecked.has(record_id) || made.get(namespace, record_id) ? sentences : null};
  });
  return unions.some(union => union.sentences !== null) ? unions : [];
}

function readUnion(value: unknown): Union {
  const data = object(value);
  if (data.sentences !== null && !Array.isArray(data.sentences)) throw new CortexError('INVALID_BUNDLE');
  return {record_id: bounded(data.record_id, 128), sentences: data.sentences === null ? null : (data.sentences as unknown[]).map(item => {
    const row = object(item);
    return {record_id: bounded(row.record_id, 128), version: integer(row.version, 1, Number.MAX_SAFE_INTEGER), sentence: integer(row.sentence, 1, Number.MAX_SAFE_INTEGER)};
  })};
}

// The unions of a copy that say rightly where their sentences come from, and those that do not or that it does not name.
function checkUnions(records: Core[], departures: Left[], old: Array<{record_id: string; text: string}>, unions: Union[]) {
  const joined = joinedBy(departures);
  const texts = new Map([...old.map(row => [row.record_id, row.text] as const),
    ...records.filter(row => row.text !== null).map(row => [row.id, row.text!] as const)]);
  const named = new Map(unions.map(union => [union.record_id, union]));
  const right: Array<{record_id: string; sentences: NonNullable<Union['sentences']>}> = [];
  const wrong: string[] = [];
  for (const [record_id, notes] of joined) {
    const sentences = named.get(record_id)?.sentences;
    if (sentences === null) continue;
    if (sentences && new Set(sentences.map(row => row.record_id)).size > 1 && sentences.every(row => row.version === 1 && notes.has(row.record_id)) &&
        fits(texts.get(record_id), sentences, id => texts.get(id))) right.push({record_id, sentences});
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
function validateNote(value: unknown): RecordRow {
  return {...validateRecord(value), ...fieldsFrom(object(value))};
}

// SC-008 annex A5: how one note of the copy left, as the copy says it.
type Left = {record_id: string} & history.Departure;
// What the reader of a copy, or of its size, has to leave out: what the ledger hides, and what is known as withdrawn.
export type Hidden = {hiddenByLedger: () => Set<string>; gone: () => Set<string>};

function leaving(db: DatabaseSync, namespace: string, named: Set<string>, {gone}: Hidden) {
  const left = history.departures(db, namespace, gone(), named);
  return (row: Pick<RecordRow, 'id' | 'version' | 'withdrawn_at'>): Left[] =>
    left(row).map(({how, reason_code, via, at, replaced_by}) => ({record_id: row.id, how, reason_code, via, at, replaced_by}));
}

function isWithdrawn(left: Left[]) {
  const gone = new Set(left.filter(way => way.how === 'withdrawn').map(way => way.record_id));
  return (id: string) => gone.has(id);
}

// Size of the plain export without writing it, so it can be asked after every save. Reads only.
export function backupStatus(db: DatabaseSync, namespace: string, hidden: Hidden): BackupStatus {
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
  const unions = unionsIn(db, namespace, all, isWithdrawn(all));
  const set = aside.length + unions.length === 0 ? 0 : Buffer.byteLength(`,"set_aside":${JSON.stringify(aside)}` +
    (unions.length === 0 ? '' : `,"unions":${JSON.stringify(unions)}`), 'utf8');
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
  if (!readOnly) {
    try { syncLedgers(db, ledger); } catch (error) {
      // Only file system errors are about the ledger; a busy database keeps its own error.
      if ((error as NodeJS.ErrnoException).syscall === undefined) throw error;
      throw new CortexError('UNAVAILABLE', `WITHDRAWAL_LEDGER_UNREADABLE: ${RECOVERY.WITHDRAWAL_LEDGER_UNREADABLE}`, error);
    }
  }
  const inForce = new Set(records.filter(record => record.version === 1).map(record => record.id));
  const aside = asideIn(db, namespace, id => inForce.has(id));
  const ways = [...replaced, ...withdrawn];
  const unions = unionsIn(db, namespace, ways, isWithdrawn(ways));
  const bundle = {schema_version: unions.length > 0 ? 6 : aside.length === 0 ? 4 : 5, namespace, records, record_hashes: records.map(sha),
    withdrawals, withdrawal_hashes: withdrawals.map(sha), departures: ways, history: old,
    history_left_out: versions - old.length, ...(aside.length + unions.length > 0 && {set_aside: aside}),
    ...(unions.length > 0 && {unions}), watermark: currentWatermark(db, ledger, namespace)};
  const result = {...bundle, sha256: sha(bundle)};
  const size = Buffer.byteLength(JSON.stringify(result), 'utf8');
  if (size < MAX_BUNDLE_BYTES) return result;
  if (size - Buffer.byteLength(JSON.stringify(old), 'utf8') < MAX_BUNDLE_BYTES) {
    throw new CortexError('LIMIT_EXCEEDED', 'export refused: with its history the backup of this namespace would be larger ' +
      'than 8 MiB. Nothing was lost or changed. Without the history it fits: run export without asking for it');
  }
  throw exportRefusal(db, namespace);
}

function exportRefusal(db: DatabaseSync, namespace: string): CortexError {
  const row = db.prepare('SELECT COUNT(*) AS n FROM records WHERE namespace=?').get(namespace)!;
  return exportLimit(Number(row.n));
}

// How the notes of a version 4 bundle left, and the replaced texts it carries.
function readLeft(value: unknown): Left {
  const data = object(value);
  if ((data.how !== 'replaced' && data.how !== 'withdrawn') || data.reason_code === undefined) throw new CortexError('INVALID_BUNDLE');
  const via = DOORS.find(door => door === data.via);
  if (via === undefined) throw new CortexError('INVALID_BUNDLE');
  return {record_id: bounded(data.record_id, 128), how: data.how,
    reason_code: data.reason_code === null ? null : reasonCode(data)!, via, at: data.at === null ? null : timestamp(data.at),
    replaced_by: data.replaced_by === null ? null : bounded(data.replaced_by, 128)};
}

function readText(value: unknown) {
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
  if ((version !== 1 && version !== 2 && version !== 3 && version !== 4 && version !== 5 && version !== 6) || data.namespace !== namespace ||
      !Array.isArray(data.records) || data.records.length > MAX_BUNDLE_RECORDS) {
    throw new CortexError('INVALID_BUNDLE');
  }
  let records: Core[];
  let departures: Left[] = [];
  let old: Array<{record_id: string; text: string}> = [];
  let aside: SetAside[] = [];
  let unions: Union[] | undefined;
  try {
    records = data.records.map(version >= 3 ? validateNote : validateRecord);
    if (version >= 5) {
      if (!Array.isArray(data.set_aside)) throw new CortexError('INVALID_BUNDLE');
      aside = data.set_aside.map(readAside);
    } else if (data.set_aside !== undefined) throw new CortexError('INVALID_BUNDLE');
    // A copy of version 6 without the list is read: its unions stay unused until somebody looks at them.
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
      ...(version >= 5 && {set_aside: aside}), ...(unions && {unions}), watermark: data.watermark};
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
  if ((version === 5 || aside.length > 0) && !asideFits(records, aside)) throw new CortexError('INVALID_BUNDLE');
  return {version, records: records.map((record): RecordRow => ({...NO_FIELDS, ...record})), named, departures, old, aside,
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

// SC-014 on `restore`: a record that would come back with a text withdrawn under another identifier, one
// that neither the ledger nor the manifest names, stops the restore unless the operator keeps it by name.
// A replaced text that comes back as history is checked as one that comes back current.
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
