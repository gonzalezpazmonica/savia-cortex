// The tables of the store, what a row and a value of them may be, and how a database is created or brought up
// to date when it is opened for writing. A new table is one more entry of TABLES.
import { createHash, randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import * as claims from './claims.ts';
import { SCHEMA as CONTROL_QUESTIONS } from './control.ts';
import * as dependencies from './dependencies.ts';
import { CortexError, databaseError } from './errors.ts';
import * as fts from './fts.ts';
import * as history from './history.ts';
import * as names from './names.ts';
import * as relevance from './relevance.ts';
import * as validity from './validity.ts';
import * as review from './review.ts';

export type Dict = Record<string, unknown>;
export type Scope = { principal: string; namespace: string };
export type RecordRow = {
  id: string; version: number; source_ref: string; observed_at: string;
  recorded_at: string; text: string | null; withdrawn_at: string | null;
} & NoteFields;

// SC-006 annex A4: what a note says of itself besides its text. Cortex gives `kind` and `project` no meaning. The
// door is how the note came in: a yes in the form or in the terminal, a direct write that Cortex asked nobody about,
// or not known. `principal` is the identity it was saved with.
export const DOORS = ['form', 'terminal', 'direct', 'unknown'] as const;
export type Door = typeof DOORS[number];
export type Labels = {kind: string | null; project: string | null};
export type NoteFields = Labels & {entered_via: Door; principal: string | null};
export const NO_FIELDS: NoteFields = {kind: null, project: null, entered_via: 'unknown', principal: null};
const MAX_LABEL_BYTES = 128;
// SC-029: what a criterion may do by itself. All of it can be undone.
export const CRITERION_ACTIONS = ['keep_newest', 'keep_oldest', 'set_aside'] as const;

// SC-025: what a revision of a source may be.
export const SOURCE_STATES = ['received', 'partial', 'rejected', 'no_access'] as const;
// SC-027: what an entry of the agenda may be, and why one is abandoned. Closed, so that no reason can hold a text.
export const AGENDA_TYPES = ['intention', 'commitment'] as const;
export const ABANDON_CODES = ['no_longer_needed', 'not_possible', 'replaced_by_another', 'mistaken', 'other'] as const;
export type AbandonCode = typeof ABANDON_CODES[number];

const FIELD_COLUMNS = [
  ['kind', 'TEXT'],
  ['project', 'TEXT'],
  ['entered_via', `TEXT NOT NULL DEFAULT 'unknown' CHECK (entered_via IN (${DOORS.map(door => `'${door}'`).join(',')}))`],
  ['principal', 'TEXT'],
];

// Run in this order, in one go, at every open for writing.
export const TABLES = [
  `
      CREATE TABLE IF NOT EXISTS records (
        namespace TEXT NOT NULL, id TEXT NOT NULL, version INTEGER NOT NULL,
        source_ref TEXT NOT NULL, observed_at TEXT NOT NULL, recorded_at TEXT NOT NULL,
        text TEXT, withdrawn_at TEXT,
        ${FIELD_COLUMNS.map(column => column.join(' ')).join(',\n        ')},
        PRIMARY KEY(namespace, id)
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
      -- SC-008 annex A3: each note that a correction replaced. Its reason is no longer written (annex A5).
      CREATE TABLE IF NOT EXISTS supersessions (
        namespace TEXT NOT NULL, old_id TEXT NOT NULL, new_id TEXT NOT NULL, reason TEXT, recorded_at TEXT NOT NULL,
        PRIMARY KEY(namespace, old_id)
      ) STRICT;
  `,
  history.SCHEMA,
  `
      -- SC-008 annex A5: how, why and by which door each note left. A date that is not known is null.
      CREATE TABLE IF NOT EXISTS departures (
        namespace TEXT NOT NULL, id TEXT NOT NULL, how TEXT NOT NULL CHECK (how IN ('replaced','withdrawn')),
        reason_code TEXT CHECK (reason_code IN (${history.REASON_CODES.map(code => `'${code}'`).join(',')})),
        via TEXT NOT NULL CHECK (via IN (${DOORS.map(door => `'${door}'`).join(',')})), recorded_at TEXT,
        PRIMARY KEY(namespace, id, how)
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
  names.SCHEMA,
  `
      -- SC-017: the notes set aside. The note stays in \`records\` as it was. \`root\` is the note that was set aside: \`id\`
      -- itself, or the one it derives from in a database restored from a copy.
      CREATE TABLE IF NOT EXISTS set_aside (
        namespace TEXT NOT NULL, id TEXT NOT NULL, root TEXT NOT NULL,
        via TEXT NOT NULL CHECK (via IN (${DOORS.map(door => `'${door}'`).join(',')})), recorded_at TEXT NOT NULL,
        PRIMARY KEY(namespace, id, root)
      ) STRICT;
  `,
  `
      -- SC-024: of a note made of copied sentences, which note, at which version, each one was copied from, and which sentence of it.
      CREATE TABLE IF NOT EXISTS union_sentences (
        namespace TEXT NOT NULL, union_id TEXT NOT NULL, position INTEGER NOT NULL CHECK (position>0),
        source_id TEXT NOT NULL, source_version INTEGER NOT NULL, sentence INTEGER NOT NULL CHECK (sentence>0),
        PRIMARY KEY(namespace, union_id, position), UNIQUE(namespace, union_id, source_id, sentence)
      ) STRICT;
      -- SC-029: the decisions of a person kept as a rule. \`text\` is what they said yes to and \`hash\` ties it to \`rule\`. What
      -- each one did is in the receipts. \`forgiven\` is how many of its applications were undone when it was last kept.
      CREATE TABLE IF NOT EXISTS criteria (
        namespace TEXT NOT NULL, id TEXT NOT NULL, principal TEXT NOT NULL, text TEXT NOT NULL,
        rule TEXT NOT NULL CHECK (ifnull(json_extract(rule,'$.action'),'') IN (${CRITERION_ACTIONS.map(action => `'${action}'`).join(',')})),
        hash TEXT NOT NULL, state TEXT NOT NULL CHECK (state IN ('active','paused','revoked')),
        via TEXT NOT NULL CHECK (via IN (${DOORS.map(door => `'${door}'`).join(',')})), approved_at TEXT NOT NULL,
        changed_at TEXT NOT NULL, forgiven INTEGER NOT NULL, PRIMARY KEY(namespace, id)
      ) STRICT;
  `,
  dependencies.SCHEMA,
  `
      -- SC-025: the registry of sources. A source is a space, a domain and a resource, which is an opaque text that
      -- Cortex never opens. No column holds text of a note or of a document.
      CREATE TABLE IF NOT EXISTS sources (
        namespace TEXT NOT NULL, id TEXT NOT NULL, domain TEXT NOT NULL, resource TEXT NOT NULL, recorded_at TEXT NOT NULL,
        PRIMARY KEY(namespace, id), UNIQUE(namespace, domain, resource)
      ) STRICT;
      -- \`content_hash\` is the SHA-256 the caller gave, or its keyed form once a note of that content was withdrawn
      -- (SC-014), or null when it is not known. \`erased\` says it was taken out because there was no key.
      CREATE TABLE IF NOT EXISTS source_revisions (
        namespace TEXT NOT NULL, source_id TEXT NOT NULL, revision INTEGER NOT NULL,
        content_hash TEXT, erased INTEGER NOT NULL DEFAULT 0, content_date TEXT, allowed_scope TEXT,
        state TEXT NOT NULL CHECK (state IN (${SOURCE_STATES.map(state => `'${state}'`).join(',')})), recorded_at TEXT NOT NULL,
        PRIMARY KEY(namespace, source_id, revision)
      ) STRICT;
      CREATE INDEX IF NOT EXISTS source_revisions_content ON source_revisions(namespace, content_hash);
      CREATE TABLE IF NOT EXISTS source_notes (
        namespace TEXT NOT NULL, source_id TEXT NOT NULL, revision INTEGER NOT NULL,
        record_id TEXT NOT NULL, version INTEGER NOT NULL,
        PRIMARY KEY(namespace, source_id, revision, record_id)
      ) STRICT;
      CREATE INDEX IF NOT EXISTS source_notes_record ON source_notes(namespace, record_id);
      -- SC-025 annex A1: why \`cortex import\` did not take a file whole, and the keyed hash that knows it again.
      CREATE TABLE IF NOT EXISTS source_reasons (
        namespace TEXT NOT NULL, source_id TEXT NOT NULL, revision INTEGER NOT NULL, reason TEXT NOT NULL,
        PRIMARY KEY(namespace, source_id, revision)
      ) STRICT;
      CREATE TABLE IF NOT EXISTS source_seals (
        namespace TEXT NOT NULL, source_id TEXT NOT NULL, revision INTEGER NOT NULL, seal TEXT NOT NULL, told TEXT NOT NULL,
        PRIMARY KEY(namespace, source_id, revision)
      ) STRICT;
  `,
  `
      -- SC-027: each intention points at the note that holds its text, and has the identifier of the first one.
      -- \`conditions\` is a JSON list of a closed shape: identifiers, instants, states, and the kind and project of a note.
      CREATE TABLE IF NOT EXISTS agenda (
        namespace TEXT NOT NULL, id TEXT NOT NULL, record_id TEXT NOT NULL, version INTEGER NOT NULL,
        type TEXT NOT NULL CHECK (type IN (${AGENDA_TYPES.map(type => `'${type}'`).join(',')})),
        match_by TEXT NOT NULL CHECK (match_by IN ('all','any')), conditions TEXT NOT NULL,
        expires_at TEXT NOT NULL, recorded_at TEXT NOT NULL,
        PRIMARY KEY(namespace, id), UNIQUE(namespace, record_id)
      ) STRICT;
      -- How each one was closed, in order. A reopening is one more row, so the closing before it stays.
      CREATE TABLE IF NOT EXISTS agenda_outcomes (
        namespace TEXT NOT NULL, agenda_id TEXT NOT NULL, position INTEGER NOT NULL,
        how TEXT NOT NULL CHECK (how IN ('resolved','abandoned','reopened')), proof_id TEXT,
        reason_code TEXT CHECK (reason_code IN (${ABANDON_CODES.map(code => `'${code}'`).join(',')})), recorded_at TEXT NOT NULL,
        CHECK ((how='resolved') = (proof_id IS NOT NULL) AND (how='abandoned') = (reason_code IS NOT NULL)),
        PRIMARY KEY(namespace, agenda_id, position)
      ) STRICT;
      -- SC-027 annex A1: until when an intention or a claim was put off, and in \`seen\` marks of what was asking then.
      CREATE TABLE IF NOT EXISTS agenda_deferrals (
        namespace TEXT NOT NULL, of TEXT NOT NULL CHECK (of IN ('intention','claim')), id TEXT NOT NULL, position INTEGER NOT NULL,
        until TEXT NOT NULL, seen TEXT NOT NULL, recorded_at TEXT NOT NULL, PRIMARY KEY(namespace, of, id, position)
      ) STRICT;
  `,
  `
      -- SC-028: the file of an inquiry. References with their version, role and date, never a text.
      CREATE TABLE IF NOT EXISTS research (
        namespace TEXT NOT NULL, id TEXT NOT NULL, question_id TEXT NOT NULL, version INTEGER NOT NULL, recorded_at TEXT NOT NULL,
        PRIMARY KEY(namespace, id), UNIQUE(namespace, question_id)
      ) STRICT;
      -- \`after_id\` is the last note there was when a refutation was linked: only a later one can reopen.
      CREATE TABLE IF NOT EXISTS research_links (
        namespace TEXT NOT NULL, research_id TEXT NOT NULL, position INTEGER NOT NULL,
        role TEXT NOT NULL CHECK (role IN ('hypothesis','conclusion','test','result','refutation','pending')),
        ref_id TEXT NOT NULL, version INTEGER NOT NULL, about TEXT, says TEXT CHECK (says IN ('for','against','unclear')),
        test_id TEXT, after_id TEXT, recorded_at TEXT NOT NULL,
        PRIMARY KEY(namespace, research_id, position)
      ) STRICT;
      CREATE TABLE IF NOT EXISTS research_reopenings (
        namespace TEXT NOT NULL, research_id TEXT NOT NULL, position INTEGER NOT NULL,
        claim_id TEXT NOT NULL, record_id TEXT NOT NULL, version INTEGER NOT NULL, recorded_at TEXT NOT NULL,
        PRIMARY KEY(namespace, research_id, position)
      ) STRICT;
  `,
  validity.SCHEMA,
  review.SCHEMA,
  CONTROL_QUESTIONS,
];

const VALID_STATE = `((NEW.version=1 AND NEW.text IS NOT NULL AND NEW.withdrawn_at IS NULL) OR
  (NEW.version=2 AND NEW.text IS NULL AND NEW.withdrawn_at IS NOT NULL))`;

// SC-019: a note that a tidy put in the history of another may come back while that other one is in force: only one with the
// receipt of having been put there, and with the very text it had.
const TIDIED = `EXISTS (SELECT 1 FROM superseded_texts t JOIN supersessions s ON s.namespace=t.namespace AND s.old_id=t.id
  JOIN receipts r ON r.namespace=s.namespace AND r.operation='tidy' AND json_extract(r.response,'$.kept')=s.new_id
    AND json_extract(r.response,'$.left[0]')=s.old_id
  WHERE t.namespace=NEW.namespace AND t.id=NEW.id AND t.text=NEW.text)`;
const withdrawn = (row: string) => `EXISTS (SELECT 1 FROM departures WHERE namespace=${row}.namespace AND id=${row}.union_id AND how='withdrawn')`;
// SC-006 annex A4: the states a note cannot be in, refused by the database whoever writes. They are triggers and not
// constraints of the table so that a database made before keeps every row where it is, also one that was already wrong.
export const GUARDS = [
  `
      CREATE TRIGGER IF NOT EXISTS guard_records_insert BEFORE INSERT ON records
      WHEN NOT ${VALID_STATE} OR EXISTS (SELECT 1 FROM records WHERE namespace=NEW.namespace AND id=NEW.id AND version<>1)
      BEGIN SELECT RAISE(ABORT, 'impossible state of a note'); END;
  `,
  `
      CREATE TRIGGER IF NOT EXISTS guard_records_update BEFORE UPDATE ON records
      WHEN NOT ${VALID_STATE} OR (OLD.version<>1 AND NEW.version=1 AND NOT ${history.COMES_BACK} AND NOT ${TIDIED})
        OR NEW.namespace<>OLD.namespace OR NEW.id<>OLD.id
      BEGIN SELECT RAISE(ABORT, 'impossible state of a note'); END;
  `,
  // A withdrawal is remembered by its row, and a history by the note that replaced it.
  `
      CREATE TRIGGER IF NOT EXISTS guard_records_delete BEFORE DELETE ON records
      WHEN OLD.version<>1 OR EXISTS (SELECT 1 FROM supersessions WHERE namespace=OLD.namespace AND new_id=OLD.id)
      BEGIN SELECT RAISE(ABORT, 'impossible state of a note'); END;
  `,
  ...history.GUARDS,
  // SC-017: only a note in force is set aside, and one that leaves, by any way, is no longer so.
  `
      CREATE TRIGGER IF NOT EXISTS guard_set_aside_insert BEFORE INSERT ON set_aside
      WHEN NOT EXISTS (SELECT 1 FROM records WHERE namespace=NEW.namespace AND id=NEW.id AND version=1)
      BEGIN SELECT RAISE(ABORT, 'impossible state of a note'); END;
  `,
  `
      CREATE TRIGGER IF NOT EXISTS guard_set_aside_leaves AFTER UPDATE OF version ON records WHEN NEW.version<>1
      BEGIN DELETE FROM set_aside WHERE namespace=NEW.namespace AND id=NEW.id; END;
  `,
  // SC-024: only a note that replaced its sources has sentences of them. They do not change, and go when it is withdrawn.
  `
      CREATE TRIGGER IF NOT EXISTS guard_union_insert BEFORE INSERT ON union_sentences
      WHEN NOT EXISTS (SELECT 1 FROM supersessions WHERE namespace=NEW.namespace AND old_id=NEW.source_id AND new_id=NEW.union_id)
        OR ${withdrawn('NEW')}
      BEGIN SELECT RAISE(ABORT, 'impossible state of a union'); END;
  `,
  `
      CREATE TRIGGER IF NOT EXISTS guard_union_update BEFORE UPDATE ON union_sentences
      BEGIN SELECT RAISE(ABORT, 'impossible state of a union'); END;
  `,
  `
      CREATE TRIGGER IF NOT EXISTS guard_union_delete BEFORE DELETE ON union_sentences WHEN NOT ${withdrawn('OLD')}
      BEGIN SELECT RAISE(ABORT, 'impossible state of a union'); END;
  `,
  `
      CREATE TRIGGER IF NOT EXISTS guard_union_leaves AFTER INSERT ON departures WHEN NEW.how='withdrawn'
      BEGIN DELETE FROM union_sentences WHERE namespace=NEW.namespace AND union_id=NEW.id; END;
  `,
  // SC-029: what was approved does not change, and a criterion that was revoked is not in force again.
  `
      CREATE TRIGGER IF NOT EXISTS guard_criteria_update BEFORE UPDATE ON criteria
      WHEN OLD.state='revoked' OR NEW.namespace<>OLD.namespace OR NEW.id<>OLD.id OR NEW.principal<>OLD.principal OR
        NEW.text<>OLD.text OR NEW.rule<>OLD.rule OR NEW.hash<>OLD.hash OR NEW.via<>OLD.via OR NEW.approved_at<>OLD.approved_at
      BEGIN SELECT RAISE(ABORT, 'impossible change of a criterion'); END;
  `,
  ...dependencies.GUARDS,
  ...validity.GUARDS,
  ...names.GUARDS,
  ...review.GUARDS,
  // SC-027: how an intention was closed is not rewritten.
  ...['UPDATE', 'DELETE'].map(event => `CREATE TRIGGER IF NOT EXISTS guard_agenda_outcomes_${event.toLowerCase()} BEFORE ${event} ON agenda_outcomes
      BEGIN SELECT RAISE(ABORT, 'impossible change of a closed intention'); END;`),
  // SC-028: a link and a reopening are not rewritten, so a refutation stays in sight.
  ...['research_links', 'research_reopenings'].flatMap(table => ['UPDATE', 'DELETE'].map(event =>
    `CREATE TRIGGER IF NOT EXISTS guard_${table}_${event.toLowerCase()} BEFORE ${event} ON ${table}
      BEGIN SELECT RAISE(ABORT, 'impossible change of the file of an inquiry'); END;`)),
];

// SC-006 A3: the number a database carries (`user_version`). It goes up when an older program must not open the
// database any more; a table that an older program can ignore does not need it. 0 is a database without a number.
// 1 was the first number; 2 is annex A4, whose notes an older program would copy without their fields; 3 is SC-008 annex
// A5: an older program would withdraw a replaced note without saying so, and copy no reason and no link; 4 to 7 were given by
// several changes made at the same time, each to its own tables, so two databases with one of them may differ; 8 joined those
// that tidy the memory (SC-008 annex A6, SC-017, SC-019, SC-024 and SC-029 criteria); 9 joined them with what is known and what is
// pending (SC-007 annex A7, SC-025, SC-027 and SC-028); 10 added SC-031, the counts of use. An older program would serve the
// notes set aside or whose condition is not met, would withdraw a note and leave its text inside a union or the plain hash of
// the document it came from, would copy the database without saying what it leaves out, and would withdraw a note and leave
// the count of its deliveries, which is in a file of its own (src/uses.ts). 11 joins to it those that add tables to the
// database, which an older program would not copy: SC-032, the things with a name, SC-034, the dates, without which it would
// also serve a note past its date without saying so; and SC-035, the control questions, which it would not join either. 12
// adds SC-036, where a note holds and what for: an older program would give a note as usable anywhere and copy the database
// without it. No table is created only when the number is lower: every open for writing runs TABLES, so a database with any
// of those numbers gets the tables it lacks.
export const SCHEMA_VERSION = 12;
// Their condition changed with number 4, and that of the first one with 6: an older database has them as they were.
const CHANGED_GUARDS = ['guard_records_update', 'guard_replacement_delete', 'guard_departure_delete'];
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
  try {
    // The number alone does not say that this program wrote it: another line of work may have used the same one.
    if (checkVersion(db) || !dependencies.ready(db)) bringUpToDate(db);
    else db.exec([...TABLES, ...GUARDS].join('\n'));
  } catch (error) {
    throw databaseError(error);
  }
}

// The tables, the columns they lack, the guards and the number, in one transaction: a cut leaves the database as it
// was. No row is moved or written again. The number and the columns are looked at under the write lock: another
// program may have brought the database up to date in between.
function bringUpToDate(db: DatabaseSync) {
  db.exec('BEGIN IMMEDIATE');
  try {
    checkVersion(db);
    const before = dependencies.ready(db);
    for (const table of TABLES) db.exec(table);
    if (!before) db.exec(claims.FORGET_OLD_STATEMENTS);
    const held = new Set(db.prepare("SELECT name FROM pragma_table_info('records')").all().map(row => row.name));
    for (const [name, type] of FIELD_COLUMNS) if (!held.has(name)) db.exec(`ALTER TABLE records ADD COLUMN ${name} ${type}`);
    for (const name of CHANGED_GUARDS) db.exec(`DROP TRIGGER IF EXISTS ${name}`);
    for (const guard of GUARDS) db.exec(guard);
    db.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`);
    db.exec('COMMIT');
  } catch (error) {
    try { db.exec('ROLLBACK'); } catch { /* the original error is the one to report */ }
    if (((error as {errcode?: number}).errcode ?? 0) % 256 !== SQLITE_READONLY) throw error;
    // A file that cannot be written goes without the number, and serves if it has the tables.
    db.exec(TABLES.join('\n'));
  }
}

// The fields of a note as columns of a query over `records`. A reader may meet a database made before them.
export function fieldColumns(db: DatabaseSync): {labels: string; all: string} {
  const labels = hasFields(db) ? 'kind, project' : 'NULL AS kind, NULL AS project';
  return {labels, all: `${labels}, ${hasFields(db) ? 'entered_via, principal' : "'unknown' AS entered_via, NULL AS principal"}`};
}

const hasFields = (db: DatabaseSync) =>
  db.prepare("SELECT 1 FROM pragma_table_info('records') WHERE name='entered_via'").get() !== undefined;

// `orNoProject`: with `project`, also the rows that have none (SC-011 annex A3).
export type LabelFilter = {kind?: string; project?: string; orNoProject?: true};

// As a SQL condition over a `records` row, empty without a filter. The value has to be the very same one.
export function labelFilter(db: DatabaseSync, filter: LabelFilter): {sql: string; bind: string[]} {
  const asked = (['kind', 'project'] as const).filter(name => filter[name] !== undefined);
  // A table without the fields holds rows of no kind and of no project.
  if (asked.length > 0 && !hasFields(db)) return {sql: filter.orNoProject && filter.kind === undefined ? '' : ' AND 0', bind: []};
  const either = (name: string) => name === 'project' && filter.orNoProject ? ' AND (project=? OR project IS NULL)' : ` AND ${name}=?`;
  return {sql: asked.map(either).join(''), bind: asked.map(name => filter[name]!)};
}

// SC-008 A1: the random value that says which restore of the database this is. It is never exported.
export function restoreMark(db: DatabaseSync): string | undefined {
  if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='cortex_meta'").get()) return undefined;
  const row = db.prepare("SELECT value FROM cortex_meta WHERE key='restore_mark'").get();
  return row === undefined ? undefined : String(row.value);
}

// SC-024: the unions of a copy whose sentences were missing or did not fit and that were history already when it was restored. They cannot
// be set aside until they come back, which `comeBack` of src/store.ts does; the mark goes then. It holds identifiers only.
const UNCHECKED = 'union_not_checked:';
const uncheckedKey = (namespace: string, id: string) => UNCHECKED + JSON.stringify([namespace, id]);
export function uncheckedUnions(db: DatabaseSync, namespace: string): Set<string> {
  if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='cortex_meta'").get()) return new Set();
  const rows = db.prepare('SELECT key FROM cortex_meta WHERE substr(key, 1, ?)=?').all(UNCHECKED.length, UNCHECKED);
  return new Set(rows.map(row => JSON.parse(String(row.key).slice(UNCHECKED.length)) as [string, string])
    .filter(([held]) => held === namespace).map(([, id]) => id));
}
export function markUnchecked(db: DatabaseSync, namespace: string, id: string) {
  db.prepare("INSERT OR IGNORE INTO cortex_meta VALUES(?, '1')").run(uncheckedKey(namespace, id));
}
export function clearUnchecked(db: DatabaseSync, namespace: string, id: string) {
  db.prepare('DELETE FROM cortex_meta WHERE key=?').run(uncheckedKey(namespace, id));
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

// The input of one `observe`, alone or in a batch. It has no way to say its door or its principal.
export const OBSERVE_KEYS = ['source_ref', 'observed_at', 'text', 'kind', 'project', 'idempotency_key', 'despite_withdrawal',
  'despite_set_aside', 'scope', 'use'];

// `kind` and `project` of an input, only those it gives.
export function labelsFrom(data: Dict): LabelFilter {
  return {...(data.kind !== undefined && {kind: bounded(data.kind, MAX_LABEL_BYTES)}),
    ...(data.project !== undefined && {project: bounded(data.project, MAX_LABEL_BYTES)})};
}

// The kind and project a corrected note is left with: those of the note it replaces unless the correction gives others,
// and none where it gives null.
export function correctedLabels(payload: Dict, before: Labels): Labels {
  const {kind = before.kind, project = before.project} = payload as Partial<Labels>;
  return {kind, project};
}

// The kind and project that all of these notes share, and none where they differ.
export function sharedLabels(notes: Labels[]): Labels {
  const shared = (name: keyof Labels) => notes.every(note => note[name] === notes[0]?.[name]) ? notes[0]?.[name] ?? null : null;
  return {kind: shared('kind'), project: shared('project')};
}

// SC-008 annex A5: the closed reason of an input, undefined when it gives none.
export function reasonCode(data: Dict): history.ReasonCode | undefined {
  if (data.reason_code === undefined) return undefined;
  const code = history.REASON_CODES.find(name => name === data.reason_code);
  if (code === undefined) throw new CortexError('INVALID_INPUT');
  return code;
}

// The notes that one note replaces, each at the version its author saw.
export const MAX_REPLACED = 20;
export type Target = {record_id: string; expected_version: number};
export function targetsFrom(value: unknown): Target[] {
  if (!Array.isArray(value) || value.length < 1 || value.length > MAX_REPLACED) throw new CortexError('INVALID_INPUT');
  const targets = value.map(item => {
    const data = object(item);
    if (Object.keys(data).some(key => key !== 'record_id' && key !== 'expected_version')) throw new CortexError('INVALID_INPUT');
    return {record_id: bounded(data.record_id, 128), expected_version: integer(data.expected_version, 1, Number.MAX_SAFE_INTEGER)};
  });
  if (new Set(targets.map(target => target.record_id)).size !== targets.length) throw new CortexError('INVALID_INPUT');
  return targets;
}

// The fields as a bundle carries them: every one of them, with null for what is not there.
export function fieldsFrom(data: Dict): NoteFields {
  const label = (value: unknown) => value === null ? null : bounded(value, MAX_LABEL_BYTES);
  const door = DOORS.find(name => name === data.entered_via);
  if (door === undefined) throw new CortexError('INVALID_INPUT');
  return {kind: label(data.kind), project: label(data.project), entered_via: door, principal: label(data.principal)};
}

export function sha(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

export function scopeFrom(value: unknown): Scope {
  const config = object(value);
  return {principal: bounded(config.principal, 128), namespace: bounded(config.namespace, 128)};
}
