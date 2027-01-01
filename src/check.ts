// SC-006 annex A5: `cortex check` says whether the memory of one namespace is sound and which note gives trouble,
// and `--repair-index` builds its two search indexes again from the notes. Only the command `check` loads this.
//
// Its answer holds codes, identifiers and what to do: never the text of a note, a reason or a path.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { readBundle, wrongUnions } from './bundle.ts';
import { lostLinks } from './bundle_set.ts';
import * as claims from './claims.ts';
import * as validity from './validity.ts';
import * as control from './control.ts';
import { criterionFrom } from './criteria.ts';
import { isDay } from './review.ts';
import { CortexError, databaseError, RECOVER } from './errors.ts';
import * as fts from './fts.ts';
import { isExpired, loadIdentity } from './identity.ts';
import * as ledgers from './ledger.ts';
import { afterOpen, beforeOpen, checkRuntime, type Opening } from './open.ts';
import { redact } from './reads.ts';
import * as relevance from './relevance.ts';
import { READ_RESTORE_WAIT_MS, RESTORE_WAIT_MS, waitForRestore } from './restore_lock.ts';
import { fts5Problem } from './runtime.ts';
import { bounded, type RecordRow, sha, timestamp } from './schema.ts';
import { BUSY_TIMEOUT_MS } from './store.ts';

// Past this many the list is cut; `problem_count` says how many there are. Notes come first.
const MAX_LISTED = 1000;
const SQLITE_READONLY = 8;

const NOT_REPAIRED = 'Cortex does not repair a note and has not deleted it. The copy (export) of the whole namespace ' +
  'is refused while it is there. ';
const RECOVERY = `To recover it, keep the database file apart under another name and ${RECOVER}`;
const REPAIR = 'run `cortex check <scope.json> <database> --repair-index`: it builds the indexes again from the notes';

const ACTIONS = {
  DATABASE_DAMAGED: 'the database file is incomplete, damaged or not a database. Cortex does not repair it and has ' +
    `deleted nothing. Check that the path is the right one. If it is, keep the file apart under another name and ${RECOVER}`,
  INTERRUPTED_WRITE: 'a write was cut and is not undone yet. Run the same check with --repair-index, or any command ' +
    'that writes: opening the database undoes it',
  LIVE_NOTE_WITHOUT_TEXT: NOT_REPAIRED + 'Its text is already gone: you can retire it with `cortex revoke` ' +
    '(expected_version 1) and save the note again',
  RETIRED_NOTE_WITH_TEXT: NOT_REPAIRED + 'It is retired and is not served, but its text is still in the file. ' + RECOVERY,
  NOTE_VERSION_IMPOSSIBLE: NOT_REPAIRED + RECOVERY,
  NOTE_DATE_INVALID: NOT_REPAIRED + RECOVERY,
  NOTE_INVALID: NOT_REPAIRED + RECOVERY,
  RECEIPT_UNREADABLE: 'a stored receipt is not JSON, so retiring a note can fail. Cortex does not repair it. ' + RECOVERY,
  LINK_MISSING: 'a table beside the notes speaks of this and it is not in the database: what was tied to it can be left out of what is read, ' +
    'and a copy in parts (export-set) of it cannot be brought back. Cortex does not repair it and has deleted nothing. ' + RECOVERY,
  UNION_SENTENCES_WRONG: 'this note joined others and does not say rightly which sentence came from which one, so withdrawing one of them may ' +
    'leave its words here. Read it, and withdraw it if it holds what you withdrew. ' + RECOVERY,
  VALIDITY_INVALID: 'the scope or the use of this note is not well formed, so it cannot be read and a copy in parts (export-set) stops ' +
    'at it. Cortex does not repair it and has deleted nothing. If you have its text, retire it with `cortex revoke` (expected_version 1, ' +
    'which erases the text) and save it again. ' + RECOVERY,
  REVIEW_DATE_INVALID: 'the review date of this note is not a day, so its notice can be wrong and a copy in parts (export-set) stops at it. ' +
    'Cortex does not repair it and has deleted nothing. ' + RECOVERY,
  CONTROL_QUESTION_INVALID: 'a control question is not well formed, so it is not asked and a copy in parts (export-set) stops at it. ' +
    'Cortex does not repair it and has deleted nothing. ' + RECOVERY,
  CRITERION_INVALID: 'a criterion is not as it was approved, so it does not act. Cortex does not repair it: approve it again',
  LITERAL_INDEX_ENTRY_MISSING: `search can leave this note out: ${REPAIR}`,
  LITERAL_INDEX_ENTRY_EXTRA: `the literal index lists something that is not a note with text: ${REPAIR}`,
  RELEVANCE_INDEX_ENTRY_MISSING: `find can leave this note out: ${REPAIR}`,
  RELEVANCE_INDEX_ENTRY_EXTRA: `the relevance index lists something that find must not hold: ${REPAIR}`,
  RELEVANCE_INDEX_ENTRY_DIFFERENT: `the words find holds are not those of the note: ${REPAIR}. If nobody rebuilt ` +
    'or restored anything, read the note first: its text may have been changed outside Cortex',
  RELEVANCE_INDEX_OUT_OF_DATE: `find cannot answer a read-only caller: ${REPAIR}`,
  INDEX_DAMAGED: `a search index cannot be read: ${REPAIR}. If it stays, keep the file apart and ${RECOVER}`,
  NAMESPACE_NUMBER_IMPOSSIBLE: 'the number the database gives this namespace is not one Cortex takes, so its two search ' +
    'indexes can be neither compared nor built. Cortex does not repair it and has deleted nothing. ' + RECOVERY,
};
export type Code = keyof typeof ACTIONS;
export type Problem = {code: Code; record_id: string | null; action: string};

const problem = (code: Code, record_id: string | null = null, action: string = ACTIONS[code]): Problem =>
  ({code, record_id, action});

// A note marked retired that kept version 1 is left out of the copy as any retired note: the copy is not refused.
const RETIRED_UNDER_VERSION_1 = 'Cortex does not repair a note and has not deleted it. It is retired and is not ' +
  'served, and the copy (export) does not carry its text, but the text is still in the file. ' + RECOVERY;

// An identifier is repeated only if it is one Cortex would take.
function identifier(value: unknown): string | null {
  try { return bounded(value, 128); } catch { return null; }
}

const passes = (check: () => unknown) => { try { check(); return true; } catch { return false; } };

type Row = RecordRow & {hidden: number};

// What is wrong with a note: a text left under a withdrawal, else the first rule of the copy (export, restore)
// that it breaks.
function fault(namespace: string, row: Row): Code | undefined {
  // Asked of the row as stored: `redact` shows a hidden note of version 1 as one that no longer holds its text.
  if (row.version === 1 && row.withdrawn_at !== null && row.text !== null) return 'RETIRED_NOTE_WITH_TEXT';
  const record = redact(row, true);
  if (record.version !== 1 && record.version !== 2) return 'NOTE_VERSION_IMPOSSIBLE';
  // The copy takes a date without milliseconds and writes it in full, so the seal is made over that form.
  let dated: typeof record;
  try {
    dated = {...record, observed_at: timestamp(record.observed_at), recorded_at: timestamp(record.recorded_at),
      withdrawn_at: record.withdrawn_at === null ? null : timestamp(record.withdrawn_at)};
  } catch { return 'NOTE_DATE_INVALID'; }
  if (record.version === 1 && record.text === null) return 'LIVE_NOTE_WITHOUT_TEXT';
  if (record.version === 2 && record.text !== null) return 'RETIRED_NOTE_WITH_TEXT';
  // The rules themselves have the last word: a bundle of this one record, sealed as `export` seals it.
  const bundle = {schema_version: 1, namespace, records: [dated], record_hashes: [sha(dated)]};
  return passes(() => readBundle(namespace, {...bundle, sha256: sha(bundle)})) ? undefined : 'NOTE_INVALID';
}

function noteProblems(db: DatabaseSync, namespace: string, named: Set<string>): {notes: number; problems: Problem[]} {
  const rule = claims.hiddenRow(db, named);
  // The rowid orders the notes and is not read: one past the safe integers of JavaScript would stop the read.
  // A version other than 1 or 2 is read as 0, which is as impossible: it may be past those integers too.
  const rows = db.prepare(`SELECT id, CASE WHEN version IN (1, 2) THEN version ELSE 0 END AS version,
    source_ref, observed_at, recorded_at, text, withdrawn_at,
    ${rule.sql} AS hidden FROM records WHERE namespace=? ORDER BY rowid`);
  const problems: Problem[] = [];
  let notes = 0;
  for (const row of rows.iterate(...rule.bind(namespace), namespace) as Iterable<Row>) {
    notes++;
    const code = fault(namespace, row);
    if (!code) continue;
    const kept = code === 'RETIRED_NOTE_WITH_TEXT' && row.version === 1;
    problems.push(problem(code, identifier(row.id), kept ? RETIRED_UNDER_VERSION_1 : undefined));
  }
  return {notes, problems};
}

// The literal index holds the notes that are not withdrawn and have text (fts.rebuild). It keeps no words that
// can be read back, so what is compared is which notes it lists.
function literalProblems(db: DatabaseSync, namespace: string): Problem[] {
  const table = fts.indexTable(db, namespace);
  const listed = new Set<bigint>();
  if (table) {
    const rows = db.prepare(`SELECT rowid AS key FROM ${table}`);
    rows.setReadBigInts(true);
    for (const row of rows.iterate()) listed.add(row.key as bigint);
  }
  const problems: Problem[] = [];
  const notes = db.prepare(`SELECT rowid AS key, id FROM records
    WHERE namespace=? AND withdrawn_at IS NULL AND text IS NOT NULL ORDER BY rowid`);
  notes.setReadBigInts(true);
  for (const row of notes.iterate(namespace)) {
    if (!listed.delete(row.key as bigint)) problems.push(problem('LITERAL_INDEX_ENTRY_MISSING', identifier(row.id)));
  }
  const owner = db.prepare('SELECT id FROM records WHERE rowid=? AND namespace=?');
  for (const key of listed) problems.push(problem('LITERAL_INDEX_ENTRY_EXTRA', identifier(owner.get(key, namespace)?.id)));
  return problems;
}

// The relevance index holds the visible notes with text, each with the words derived from it (relevance.rebuild).
function relevanceProblems(db: DatabaseSync, namespace: string): Problem[] {
  const table = relevance.indexTable(db, namespace);
  const listed = new Set<bigint>();
  if (table) {
    const rows = db.prepare(`SELECT rowid AS key FROM ${table}`);
    rows.setReadBigInts(true);
    for (const row of rows.iterate()) listed.add(row.key as bigint);
  }
  const entry = table ? db.prepare(`SELECT title, body, record_id FROM ${table} WHERE rowid=?`) : undefined;
  const problems: Problem[] = [];
  const rule = claims.hiddenRow(db);
  const notes = db.prepare(`SELECT rowid AS key, id, source_ref, text FROM records
    WHERE namespace=? AND text IS NOT NULL AND NOT ${rule.sql} ORDER BY rowid`);
  notes.setReadBigInts(true);
  for (const row of notes.iterate(namespace, ...rule.bind(namespace))) {
    const key = row.key as bigint;
    if (!listed.delete(key)) {
      problems.push(problem('RELEVANCE_INDEX_ENTRY_MISSING', identifier(row.id)));
      continue;
    }
    const held = entry!.get(key)!;
    const {title, body} = relevance.fields(String(row.source_ref), String(row.text));
    if (held.record_id !== row.id || held.title !== title || held.body !== body) {
      problems.push(problem('RELEVANCE_INDEX_ENTRY_DIFFERENT', identifier(row.id)));
    }
  }
  for (const key of listed) {
    problems.push(problem('RELEVANCE_INDEX_ENTRY_EXTRA', identifier(entry!.get(key)!.record_id)));
  }
  if (db.prepare('SELECT 1 FROM records WHERE namespace=? LIMIT 1').get(namespace) &&
      !relevance.syncedTable(db, namespace)) problems.push(problem('RELEVANCE_INDEX_OUT_OF_DATE'));
  return problems;
}

// The repair builds the indexes of one namespace only. No namespace is named in the answer.
const OTHER_INDEX_DAMAGED = 'a search index of another namespace cannot be read, and the repair only builds those of ' +
  'the namespace of the scope: run `cortex check <scope.json> <database> --repair-index` with the scope of each ' +
  'namespace of this database. If it stays, keep the file apart and ' + RECOVER;

// The number of a namespace names its two index tables. One below 1 or past the safe integers of JavaScript stops
// every read of them (fts.ts), so it is asked in SQL, without reading it.
function impossibleNumber(db: DatabaseSync, namespace: string): boolean {
  return fts.tableExists(db, 'namespaces') && db.prepare('SELECT 1 FROM namespaces WHERE name=? AND id NOT BETWEEN 1 AND ?')
    .get(namespace, Number.MAX_SAFE_INTEGER) !== undefined;
}

// The ways in which SQLite says that a full-text index is broken: they change with its version and with the fault.
const INDEX_FAULTS = [
  /^malformed inverted index for FTS5 table main\.(?:fts|rel)_ns_(\d+)$/,
  /^fts5: corruption [^\n]*"(?:fts|rel)_ns_(\d+)"$/,
  /^fts5: checksum mismatch for table "(?:fts|rel)_ns_(\d+)"$/,
];

// The number of the namespace whose index a line of the quick check says is broken. A line that is not known to
// speak of an index of Cortex has none: it is damage of the file.
export function damagedIndex(line: string): number | undefined {
  for (const fault of INDEX_FAULTS) {
    const number = fault.exec(line)?.[1];
    if (number !== undefined) return Number(number);
  }
  return undefined;
}

// The quick check of SQLite, over the whole file. What it says of a search index can be repaired; anything else
// is damage. Its messages are read and never repeated.
function fileProblems(db: DatabaseSync, path: string, namespace: string): Problem[] {
  // A file shorter than it says it is was cut, whatever part the cut fell on.
  const size = Number(db.prepare('PRAGMA page_count').get()!.page_count) *
    Number(db.prepare('PRAGMA page_size').get()!.page_size);
  if (statSync(path).size < size) return [problem('DATABASE_DAMAGED')];
  const said = db.prepare('PRAGMA quick_check').all().map(row => String(row.quick_check)).filter(line => line !== 'ok');
  if (said.length === 0) return [];
  const indexes = said.map(damagedIndex);
  if (indexes.includes(undefined)) return [problem('DATABASE_DAMAGED')];
  const own = impossibleNumber(db, namespace) ? undefined : fts.namespaceId(db, namespace);
  const other = indexes.some(id => id !== own);
  return [problem('INDEX_DAMAGED', null, other ? OTHER_INDEX_DAMAGED : undefined)];
}

function receiptProblems(db: DatabaseSync, namespace: string): Problem[] {
  return db.prepare('SELECT 1 FROM receipts NOT INDEXED WHERE namespace=? AND NOT json_valid(response) LIMIT 1')
    .get(namespace) ? [problem('RECEIPT_UNREADABLE')] : [];
}

// What the tables beside the notes say (SC-013 annex A2). A database may have been made before any of them.
function tableProblems(db: DatabaseSync, namespace: string): Problem[] {
  const problems = [...new Set(lostLinks(db, namespace).map(({id}) => id))].map(id => problem('LINK_MISSING', identifier(id)));
  if (fts.tableExists(db, 'union_sentences')) problems.push(...wrongUnions(db, namespace).map(id => problem('UNION_SENTENCES_WRONG', identifier(id))));
  if (validity.ready(db)) {
    for (const {id} of db.prepare('SELECT id FROM note_validity WHERE namespace=? ORDER BY rowid').all(namespace)) {
      try { validity.read(db, namespace, String(id)); } catch (error) {
        if (!(error instanceof CortexError)) throw error;
        problems.push(problem('VALIDITY_INVALID', identifier(String(id))));
      }
    }
  }
  if (fts.tableExists(db, 'note_reviews')) {
    const wrong = db.prepare('SELECT record_id, date FROM note_reviews WHERE namespace=? AND date IS NOT NULL ORDER BY rowid').all(namespace)
      .filter(row => !isDay(row.date));
    problems.push(...new Set(wrong.map(row => String(row.record_id))).values().map(id => problem('REVIEW_DATE_INVALID', identifier(id))));
  }
  problems.push(...control.rows(db, namespace).filter(row => !row.question).map(({id}) => problem('CONTROL_QUESTION_INVALID', identifier(id))));
  if (!fts.tableExists(db, 'criteria')) return problems;
  const rows = db.prepare(`SELECT id AS criterion_id, principal, text, rule, hash, state, via, approved_at, changed_at FROM criteria WHERE namespace=? ORDER BY rowid`);
  for (const row of rows.all(namespace)) {
    if (!passes(() => criterionFrom({...row, rule: JSON.parse(String(row.rule))}))) problems.push(problem('CRITERION_INVALID', identifier(row.criterion_id)));
  }
  return problems;
}

// Everything, read from one snapshot: the caller holds the transaction.
function inspect(db: DatabaseSync, path: string, namespace: string, named: Set<string>) {
  const file = fileProblems(db, path, namespace);
  // Past damage that is not of an index, nothing read from the file can be trusted to be whole.
  if (file.some(found => found.code === 'DATABASE_DAMAGED')) return {notes: null, problems: file};
  const {notes, problems} = noteProblems(db, namespace, named);
  problems.push(...tableProblems(db, namespace), ...receiptProblems(db, namespace), ...file);
  const unnamed = impossibleNumber(db, namespace);
  if (unnamed) problems.push(problem('NAMESPACE_NUMBER_IMPOSSIBLE'));
  for (const compare of unnamed ? [] : [literalProblems, relevanceProblems]) {
    try {
      for (const found of compare(db, namespace)) problems.push(found);
    } catch (error) {
      if (!(databaseError(error) instanceof CortexError)) throw error;
      if (!problems.some(found => found.code === 'INDEX_DAMAGED')) problems.push(problem('INDEX_DAMAGED'));
    }
  }
  return {notes, problems};
}

// COND C3: one digest of every table that is not an index, and of the withdrawal ledger and its mirror.
function digest(db: DatabaseSync, path: string): string {
  const hash = createHash('sha256');
  const tables = db.prepare("SELECT name FROM sqlite_schema WHERE type='table' ORDER BY name").all()
    .map(row => String(row.name))
    .filter(name => !/^((fts|rel)_ns_\d+(_\w+)?|namespaces|relevance_synced|sqlite_\w+)$/.test(name));
  for (const table of tables) {
    const rows = db.prepare(`SELECT rowid AS _key, * FROM "${table.replaceAll('"', '""')}" ORDER BY rowid`);
    rows.setReadBigInts(true);
    hash.update(JSON.stringify(table));
    for (const row of rows.iterate()) hash.update(JSON.stringify(row, (_, value) =>
      typeof value === 'bigint' ? String(value) : value));
  }
  for (const file of ledgers.ledgerPaths(path)) {
    hash.update(existsSync(file) ? createHash('sha256').update(readFileSync(file)).digest() : 'absent');
  }
  return hash.digest('hex');
}

export type Repair = {done: boolean; notes_receipts_and_ledger_unchanged?: true; reason?: string};

// The same connection, reading integers as BigInt. relevance.rebuild copies the rowid of each note into the index,
// and one past the safe integers of JavaScript cannot be read as a number.
const wholeIntegers = (db: DatabaseSync) => ({
  exec: (sql: string) => db.exec(sql),
  prepare: (sql: string) => {
    const statement = db.prepare(sql);
    statement.setReadBigInts(true);
    return statement;
  },
}) as unknown as DatabaseSync;

// Builds the two indexes of the namespace again, in one transaction that is kept only if nothing else moved.
function repair(db: DatabaseSync, path: string, namespace: string, waitMs: number): Repair {
  waitForRestore(path, waitMs);
  // What is dropped with the old index may be words of a retired note: freed pages are zeroed.
  db.exec('PRAGMA secure_delete = ON; PRAGMA cache_spill=OFF');
  db.exec('BEGIN IMMEDIATE');
  try {
    if (fileProblems(db, path, namespace).some(found => found.code === 'DATABASE_DAMAGED')) {
      db.exec('ROLLBACK');
      return {done: false, reason: 'the database file is damaged: writing on it could lose more. Nothing was written'};
    }
    if (impossibleNumber(db, namespace)) {
      db.exec('ROLLBACK');
      return {done: false, reason: 'the number of the namespace names no index that can be built. Nothing was written'};
    }
    // The marks of the relevance index watch the claim tables. A database that no command that writes has opened
    // since claims exist lacks them: they are created empty, as any of those commands does.
    db.exec(claims.SCHEMA);
    const before = digest(db, path);
    fts.createSchema(db);
    relevance.rebuild(wholeIntegers(db), namespace);
    fts.rebuild(db, namespace);
    if (digest(db, path) !== before) throw new Error('a rebuild of the indexes moved something else');
    db.exec('COMMIT');
    return {done: true, notes_receipts_and_ledger_unchanged: true};
  } catch (error) {
    try { db.exec('ROLLBACK'); } catch { /* the original error is the one to report */ }
    const known = databaseError(error);
    if (!(known instanceof CortexError) || !known.detail?.startsWith('DATABASE_DAMAGED')) throw known;
    return {done: false, reason: 'an index could not be built again: the database file is damaged. Nothing was changed'};
  }
}

// Opens the database with the checks of every command (src/open.ts) and nothing of what an open for writing
// does besides: no table, ledger line or mark is written.
function connect(path: string, write: boolean): DatabaseSync {
  const ledger = ledgers.openLedger(path);
  const waitMs = write ? RESTORE_WAIT_MS : READ_RESTORE_WAIT_MS;
  const opening: Opening = {path, readOnly: true, exclusive: false, ledgersBefore: ledger.before, waitMs};
  waitForRestore(path, waitMs);
  beforeOpen(opening);
  // Opening for writing would create it.
  if (!existsSync(path)) throw new CortexError('UNAVAILABLE');
  const db = new DatabaseSync(path, {readOnly: !write});
  try {
    db.exec(`PRAGMA busy_timeout = ${BUSY_TIMEOUT_MS}`);
    afterOpen(db, opening);
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

// What the ledger hides in a database older than it, and the warning every command gives about it.
function hiddenByLedger(db: DatabaseSync, path: string, namespace: string): Set<string> {
  const ledger = ledgers.openLedger(path);
  ledgers.checkDamage(ledger, false);
  const named = ledgers.hiddenByLedger(db, ledger, namespace, () => ledgers.writeInProgress(ledger));
  for (const warning of ledger.warnings) process.stderr.write(JSON.stringify(warning) + '\n');
  return named;
}

export function checkDatabase(path: string, namespace: string, repairIndex: boolean) {
  checkRuntime(fts5Problem);
  let db: DatabaseSync | undefined;
  let repaired: Repair | undefined;
  let found: {notes: number | null; problems: Problem[]};
  try {
    db = connect(path, repairIndex);
    const named = hiddenByLedger(db, path, namespace);
    if (repairIndex) repaired = repair(db, path, namespace, RESTORE_WAIT_MS);
    db.exec('BEGIN');
    found = inspect(db, path, namespace, named);
    db.exec('COMMIT');
  } catch (error) {
    const known = databaseError(error);
    const {errcode} = (error ?? {}) as {errcode?: number};
    let code: Code;
    if (known instanceof CortexError && known.detail?.startsWith('DATABASE_DAMAGED')) code = 'DATABASE_DAMAGED';
    // A reader cannot undo the write that a power cut left half done.
    else if (!repairIndex && (errcode ?? 0) % 256 === SQLITE_READONLY) code = 'INTERRUPTED_WRITE';
    else throw known;
    found = {notes: null, problems: [problem(code)]};
    if (repairIndex) repaired = {done: false, reason: 'the database file is damaged. Nothing was written'};
  } finally {
    db?.close();
  }
  const {notes, problems} = found;
  return {healthy: problems.length === 0, notes, problem_count: problems.length,
    problems: problems.slice(0, MAX_LISTED), ...(repaired ? {repair: repaired} : {})};
}

export function checkCommand(args: string[]) {
  const [configPath, databasePath, ...flags] = args;
  if (!configPath || !databasePath || flags.length > 1 || (flags.length === 1 && flags[0] !== '--repair-index')) {
    process.stderr.write('Usage: cortex check <scope.json> <database> [--repair-index]\n');
    process.exitCode = 2;
    return;
  }
  const identity = loadIdentity(configPath);
  if (isExpired(identity)) throw new CortexError('IDENTITY_EXPIRED');
  const report = checkDatabase(databasePath, identity.scope.namespace, flags.length === 1);
  process.stdout.write(JSON.stringify(report) + '\n');
  if (!report.healthy) process.exitCode = 1;
}
