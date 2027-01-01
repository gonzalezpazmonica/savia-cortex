// SC-013 annex A1: a copy of a namespace without a limit of notes, as a directory of numbered parts and one manifest that
// names each by size and hash. Here are the list of what a copy carries (SECTIONS), `export-set`, which writes one,
// `check-set`, which says whether one is whole without opening a database, and `restore-set`, which puts one back; its
// transaction and its gate are in src/store.ts. The format is docs/contracts/backup-set-v5.md.
import { createHash, randomUUID } from 'node:crypto';
import { closeSync, constants, fstatSync, fsyncSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { type Answers, completeLedger, criteriaIn, type Hidden, leaving, MAX_BUNDLE_BYTES, MAX_BUNDLE_RECORDS, readAside, readLeft, readText, readUnion, restoredCheck, sayUnchecked, unionsOwed, unionsRight, validateNote } from './bundle.ts';
import { condition, MATCHES, MAX_CONDITIONS } from './agenda.ts';
import { ANSWERS, FIELDS, isDay } from './review.ts';
import { SEEN } from './attention.ts';
import * as claims from './claims.ts';
import * as control from './control.ts';
import * as criteria from './criteria.ts';
import { GROUP } from './dependencies.ts';
import { CortexError } from './errors.ts';
import * as fts from './fts.ts';
import * as history from './history.ts';
import { currentWatermark, type Ledger, ledgerPaths, type Named, WATERMARK, within } from './ledger.ts';
import { readKeyring } from './marks.ts';
import { redact } from './reads.ts';
import * as relevance from './relevance.ts';
import { folded, MAX_CLASS_BYTES, nameFrom } from './names.ts';
import { ROLES, SAYS } from './research.ts';
import { DOORS, ABANDON_CODES, AGENDA_TYPES, bounded, type Dict, integer, object, type RecordRow, type Scope, markUnchecked, sha, SOURCE_STATES, timestamp } from './schema.ts';
import { IMPORT_REASONS, withdrawnForm } from './sources.ts';
import * as validity from './validity.ts';
import { COLUMNS, type Words, wordsIn } from './words.ts';

const FORMAT = 5;
const MAX_PARTS = 32_768;
const MANIFEST = 'manifest.json';
const partName = (index: number) => `part-${String(index).padStart(5, '0')}.json`;
// Of a content: its hash, or the keyed form of it. A seal is always keyed.
const HASH = /^([0-9a-f]{64}|h:[0-9a-f]{16}:[0-9a-f]{64})$/;
const KEYED = /^h:[0-9a-f]{16}:[0-9a-f]{64}$/;
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

// What a copy is made from: the rows of one namespace at one instant, and what of them is not to be given.
type Source = {
  db: DatabaseSync;
  namespace: string;
  // Every note that no reader is served, in the order of their identifiers.
  hidden: Set<string>;
  // The claims whose statement came out of one of those.
  withheld: Set<string>;
  // The withdrawn notes, and the unions that have to say where their sentences come from.
  away: Set<string>;
  owed: Set<string>;
  left: ReturnType<typeof leaving>;
  withHistory: boolean;
};

type Section = {
  name: string;
  // Made after the first copies: one made before has no such section, neither in its manifest nor among its parts.
  optional?: true;
  // The table it comes from, its columns that the copy carries, and those that it leaves out and why.
  table: string;
  columns: string[];
  omitted?: Record<string, string>;
  items: (source: Source) => Iterable<object>;
  // Checks one item and gives it with these very fields, in this order.
  read: (value: unknown) => object;
  // What the items are ordered by, each greater than the one before. Without it they go in the order they were written.
  key?: (item: any) => string[];
  // Named in the manifest only when the copy has any: a copy without it is read as it always was, and a version of Cortex
  // that does not know the section refuses one that has it.
  optional?: true;
};

const id = (value: unknown) => bounded(value, 128);
const label = (value: unknown) => value === null ? null : id(value);
function oneOf<T extends string>(value: unknown, list: readonly T[]): T {
  const found = list.find(name => name === value);
  if (found === undefined) throw new CortexError('INVALID_BUNDLE');
  return found;
}

const revisionOf = (data: Dict) => ({source_id: id(data.source_id), revision: count(data.revision, 1)});
const listOf = <T>(value: unknown, read: (item: unknown) => T): T[] => {
  if (!Array.isArray(value)) throw new CortexError('INVALID_BUNDLE');
  return value.map(read);
};
// What an import said of a file, as it is kept: numbers, identifiers, closed codes and the name of a kind of secret. Nothing else is let through.
function toldOf(value: unknown): string {
  const data = object(JSON.parse(String(value)));
  return JSON.stringify({secrets: listOf(data.secrets, value => {
    const secret = object(value);
    return {line: count(secret.line, 1), kind: matches(secret.kind, /^\p{L}[\p{L} ]{0,63}$/u)};
  }), flags: listOf(data.flags, flag => oneOf(flag, IMPORT_REASONS)), recognised: listOf(data.recognised, id), notes: listOf(data.notes, id)});
}

function* rows(source: Source, columns: string, table: string, order: string): Iterable<any> {
  for (const row of source.db.prepare(`SELECT ${columns} FROM ${table} WHERE namespace=? ORDER BY ${order}`).iterate(source.namespace)) yield {...row};
}

// How each hidden note left, note by note. A replaced one that was not withdrawn since has the word `replaced` last.
function* ways({db, namespace, hidden, left}: Source) {
  const read = db.prepare('SELECT id, version, withdrawn_at FROM records WHERE namespace=? AND id=?');
  for (const name of hidden) yield left(read.get(namespace, name) as unknown as RecordRow);
}
const isHistory = (found: ReturnType<Source['left']>) => found.at(-1)?.how === 'replaced';

function* oldTexts(source: Source) {
  if (!source.withHistory) return;
  for (const found of ways(source)) {
    if (!isHistory(found) || found[0].replaced_by === null) continue;
    const text = history.textOf(source.db, source.namespace, found[0].record_id);
    if (text !== undefined) yield {record_id: found[0].record_id, text};
  }
}

// A union is a note that replaced two or more.
const UNIONS = 'SELECT new_id AS id FROM supersessions WHERE namespace=? GROUP BY new_id HAVING count(*)>1 ORDER BY new_id';

function* unions({db, namespace, away, owed}: Source) {
  const read = db.prepare(`SELECT source_id AS record_id, source_version AS version, sentence FROM union_sentences
    WHERE namespace=? AND union_id=? ORDER BY position`);
  for (const {id} of db.prepare(UNIONS).all(namespace)) {
    const record_id = String(id);
    if (away.has(record_id)) continue;
    const sentences = read.all(namespace, record_id).map(row => ({...row}));
    yield {record_id, sentences: sentences.length > 0 || owed.has(record_id) ? sentences : null};
  }
}

// Everything a copy carries, in the order a restore can write it. The one list: the writer, the check, the contract and
// the test that looks for a table nobody thought of all go by it.
export const SECTIONS: Section[] = [
  {name: 'notes', table: 'records',
    columns: ['id', 'version', 'source_ref', 'observed_at', 'recorded_at', 'text', 'withdrawn_at', 'kind', 'project', 'entered_via', 'principal'],
    *items(source) {
      for (const row of rows(source, this.columns.join(), 'records', 'id')) yield redact({...row, hidden: source.hidden.has(row.id) ? 1 : 0}, true);
    },
    read: validateNote, key: note => [note.id]},
  {name: 'replacements', table: 'supersessions', columns: ['old_id', 'new_id', 'recorded_at'],
    omitted: {reason: 'free text from before SC-008 annex A5, which no copy carries: it may quote a withdrawn note'},
    items: source => rows(source, 'old_id AS record_id, new_id AS replaced_by, recorded_at AS at', 'supersessions', 'rowid'),
    read(value) {
      const data = object(value);
      return {record_id: id(data.record_id), replaced_by: id(data.replaced_by), at: timestamp(data.at)};
    }},
  {name: 'departures', table: 'departures', columns: ['id', 'how', 'reason_code', 'via', 'recorded_at'],
    *items(source) { for (const found of ways(source)) for (const {replaced_by, ...way} of found) yield way; },
    read(value) {
      const {replaced_by, ...way} = readLeft({...object(value), replaced_by: null});
      return way;
    }, key: way => [way.record_id, way.how]},
  {name: 'history', table: 'superseded_texts', columns: ['id', 'text'], items: oldTexts, read: readText, key: old => [old.record_id]},
  // SC-017. What derives from one of these is known from `claim_refs`.
  {name: 'set_aside', table: 'set_aside', columns: ['id', 'root', 'via', 'recorded_at'],
    *items(source) {
      for (const row of rows(source, 'id AS record_id, root AS "with", via, recorded_at AS at', 'set_aside', 'id, root')) {
        if (!source.hidden.has(row.record_id) && !source.hidden.has(row.with)) yield row;
      }
    },
    read: readAside, key: row => [row.record_id, row.with]},
  // SC-024. Every union is named, so that one whose sentences are missing is told apart; `sentences` is null for one written by hand.
  {name: 'unions', table: 'union_sentences', columns: ['union_id', 'position', 'source_id', 'source_version', 'sentence'],
    items: unions, read: readUnion, key: union => [union.record_id]},
  {name: 'claims', table: 'claims', columns: ['id', 'statement', 'threshold'],
    omitted: {state: 'worked out from the references and the notes, which a restore has to do again',
      pending: 'says that the state is still to be worked out, which after a restore is so of every claim'},
    *items(source) {
      for (const row of rows(source, 'id AS claim_id, statement, threshold', 'claims', 'id')) {
        yield source.withheld.has(row.claim_id) ? {...row, statement: null} : row;
      }
    },
    read(value) {
      const data = object(value);
      return {claim_id: id(data.claim_id), statement: data.statement === null ? null : bounded(data.statement, 4096),
        threshold: integer(data.threshold, 1, claims.MAX_THRESHOLD)};
    }, key: claim => [claim.claim_id]},
  {name: 'claim_refs', table: 'claim_refs', columns: ['claim_id', 'record_id', 'kind', 'group_id', 'derived_from'],
    items: source => rows(source, 'claim_id, record_id, kind, group_id, derived_from', 'claim_refs', 'rowid'),
    read(value) {
      const data = object(value);
      if (data.kind !== 'support' && data.kind !== 'contradiction') throw new CortexError('INVALID_BUNDLE');
      return {claim_id: id(data.claim_id), record_id: id(data.record_id), kind: data.kind, group_id: label(data.group_id),
        derived_from: label(data.derived_from)};
    }},
  {name: 'statement_sources', table: 'statement_sources', columns: ['claim_id', 'record_id'],
    items: source => rows(source, 'claim_id, record_id', 'statement_sources', 'claim_id, record_id'),
    read(value) {
      const data = object(value);
      return {claim_id: id(data.claim_id), record_id: id(data.record_id)};
    }, key: row => [row.claim_id, row.record_id]},
  {name: 'withdrawals', table: 'withdrawals', columns: ['id', 'reason_record_id', 'recorded_at'],
    items: source => rows(source, 'id AS withdrawal_id, reason_record_id, recorded_at', 'withdrawals', 'id'),
    read(value) {
      const data = object(value);
      return {withdrawal_id: id(data.withdrawal_id), reason_record_id: id(data.reason_record_id), recorded_at: timestamp(data.recorded_at)};
    }, key: row => [row.withdrawal_id]},
  {name: 'withdrawal_sources', table: 'withdrawal_sources', columns: ['withdrawal_id', 'record_id'],
    items: source => rows(source, 'withdrawal_id, record_id', 'withdrawal_sources', 'withdrawal_id, record_id'),
    read(value) {
      const data = object(value);
      return {withdrawal_id: id(data.withdrawal_id), record_id: id(data.record_id)};
    }, key: row => [row.withdrawal_id, row.record_id]},
  // The notes and the claims go by their identifier. This is the order in which they were saved, which other sections and
  // several reads count on: what entered after an intention, what a refutation came after, the pages of a list.
  {name: 'saved_order', table: 'records', columns: ['id'],
    *items({db, namespace}) {
      const tables = [['note', 'records'], ['claim', 'claims']] as const;
      // One of each has no order to keep.
      if (tables.every(([, table]) => Number(db.prepare(`SELECT count(*) AS n FROM ${table} WHERE namespace=?`).get(namespace)!.n) < 2)) return;
      for (const [of, table] of tables) {
        for (const {id} of db.prepare(`SELECT id FROM ${table} WHERE namespace=? ORDER BY rowid`).iterate(namespace)) yield {of, id};
      }
    },
    read(value) {
      const data = object(value);
      return {of: oneOf(data.of, ['note', 'claim']), id: id(data.id)};
    }},
  // SC-029. One that names a text that was withdrawn is not in the snapshot: see `takeSnapshot`.
  {name: 'criteria', table: 'criteria', columns: ['id', 'principal', 'text', 'rule', 'hash', 'state', 'via', 'approved_at', 'changed_at'],
    omitted: {forgiven: 'counts what was undone, which is in the receipts of one instance'},
    items: ({db, namespace}) => criteria.stored(db, namespace), read: criteria.criterionFrom},
  {name: 'dependencies', table: 'dependencies', columns: ['dependent_id', 'condition_id', 'condition_version', 'group_id', 'recorded_at'],
    items: source => rows(source, 'dependent_id, condition_id, condition_version, group_id, recorded_at', 'dependencies', 'rowid'),
    read(value) {
      const data = object(value);
      return {dependent_id: id(data.dependent_id), condition_id: id(data.condition_id), condition_version: count(data.condition_version, 1),
        group_id: data.group_id === null ? null : matches(data.group_id, GROUP), recorded_at: timestamp(data.recorded_at)};
    }},
  {name: 'sources', table: 'sources', columns: ['id', 'domain', 'resource', 'recorded_at'],
    items: source => rows(source, 'id AS source_id, domain, resource, recorded_at', 'sources', 'rowid'),
    read(value) {
      const data = object(value);
      return {source_id: id(data.source_id), domain: id(data.domain), resource: bounded(data.resource, 2048), recorded_at: timestamp(data.recorded_at)};
    }},
  {name: 'source_notes', table: 'source_notes', columns: ['source_id', 'revision', 'record_id', 'version'],
    items: source => rows(source, 'source_id, revision, record_id, version', 'source_notes', 'rowid'),
    read(value) {
      const data = object(value);
      return {...revisionOf(data), record_id: id(data.record_id), version: count(data.version, 1)};
    }},
  // `content_hash` has the keyed form, or none, if a note of that content was withdrawn: see `takeSnapshot`.
  {name: 'source_revisions', table: 'source_revisions',
    columns: ['source_id', 'revision', 'content_hash', 'erased', 'content_date', 'allowed_scope', 'state', 'recorded_at'],
    items: source => rows(source, 'source_id, revision, content_hash, erased, content_date, allowed_scope, state, recorded_at', 'source_revisions', 'rowid'),
    read(value) {
      const data = object(value);
      return {...revisionOf(data), content_hash: data.content_hash === null ? null : matches(data.content_hash, HASH),
        erased: count(data.erased, 0, data.content_hash === null ? 1 : 0), content_date: data.content_date === null ? null : timestamp(data.content_date),
        allowed_scope: label(data.allowed_scope), state: oneOf(data.state, SOURCE_STATES), recorded_at: timestamp(data.recorded_at)};
    }},
  {name: 'source_reasons', table: 'source_reasons', columns: ['source_id', 'revision', 'reason'],
    items: source => rows(source, 'source_id, revision, reason', 'source_reasons', 'rowid'),
    read(value) {
      const data = object(value);
      return {...revisionOf(data), reason: oneOf(data.reason, IMPORT_REASONS)};
    }},
  {name: 'source_seals', table: 'source_seals', columns: ['source_id', 'revision', 'seal', 'told'],
    items: source => rows(source, 'source_id, revision, seal, told', 'source_seals', 'rowid'),
    read(value) {
      const data = object(value);
      return {...revisionOf(data), seal: matches(data.seal, KEYED), told: toldOf(data.told)};
    }},
  {name: 'agenda', table: 'agenda', columns: ['id', 'record_id', 'version', 'type', 'match_by', 'conditions', 'expires_at', 'recorded_at'],
    items: source => rows(source, 'id AS agenda_id, record_id, version, type, match_by, conditions, expires_at, recorded_at', 'agenda', 'rowid'),
    read(value) {
      const data = object(value);
      const conditions = listOf(JSON.parse(String(data.conditions)), condition);
      if (conditions.length < 1 || conditions.length > MAX_CONDITIONS) throw new CortexError('INVALID_BUNDLE');
      return {agenda_id: id(data.agenda_id), record_id: id(data.record_id), version: count(data.version, 1), type: oneOf(data.type, AGENDA_TYPES),
        match_by: oneOf(data.match_by, MATCHES), conditions: JSON.stringify(conditions), expires_at: timestamp(data.expires_at),
        recorded_at: timestamp(data.recorded_at)};
    }},
  {name: 'agenda_outcomes', table: 'agenda_outcomes', columns: ['agenda_id', 'position', 'how', 'proof_id', 'reason_code', 'recorded_at'],
    items: source => rows(source, 'agenda_id, position, how, proof_id, reason_code, recorded_at', 'agenda_outcomes', 'rowid'),
    read(value) {
      const data = object(value);
      const how = oneOf(data.how, ['resolved', 'abandoned', 'reopened']);
      return {agenda_id: id(data.agenda_id), position: count(data.position, 1), how, proof_id: how === 'resolved' ? id(data.proof_id) : null,
        reason_code: how === 'abandoned' ? oneOf(data.reason_code, ABANDON_CODES) : null, recorded_at: timestamp(data.recorded_at)};
    }},
  {name: 'agenda_deferrals', table: 'agenda_deferrals', columns: ['of', 'id', 'position', 'until', 'seen', 'recorded_at'],
    items: source => rows(source, 'of, id, position, until, seen, recorded_at', 'agenda_deferrals', 'rowid'),
    read(value) {
      const data = object(value);
      return {of: oneOf(data.of, ['intention', 'claim']), id: id(data.id), position: count(data.position, 1), until: timestamp(data.until),
        seen: JSON.stringify(listOf(JSON.parse(String(data.seen)), mark => matches(mark, SEEN))), recorded_at: timestamp(data.recorded_at)};
    }},
  // SC-036: where each note holds and what it may be used for. None of a withdrawn one: see `takeSnapshot`.
  {name: 'validity', table: 'note_validity', columns: ['id', 'scope', 'allowed_use'], optional: true,
    items: source => rows(source, 'id AS record_id, scope, allowed_use', 'note_validity', 'rowid'),
    read(value) {
      const data = object(value);
      if (data.scope === null && data.allowed_use === null) throw new CortexError('INVALID_BUNDLE');
      return {record_id: id(data.record_id), scope: data.scope === null ? null : JSON.stringify(validity.pairsFrom(JSON.parse(String(data.scope)), true)),
        allowed_use: data.allowed_use === null ? null : validity.useFrom(data.allowed_use)};
    }},
  // SC-034: what was answered about the date of each note.
  // Optional: a copy made before SC-034 has no section of dates, and one without dates is the very one it was.
  {name: 'reviews', optional: true, table: 'note_reviews', columns: ['record_id', 'position', 'answer', 'kind', 'date', 'via', 'recorded_at'],
    items: source => rows(source, 'record_id, position, answer, kind, date, via, recorded_at', 'note_reviews', 'rowid'),
    read(value) {
      const data = object(value);
      const answer = oneOf(data.answer, ANSWERS);
      const dated = answer === 'dated' || answer === 'still_valid';
      if (dated && !isDay(data.date)) throw new CortexError('INVALID_BUNDLE');
      return {record_id: id(data.record_id), position: count(data.position, 1), answer, kind: dated ? oneOf(data.kind, FIELDS) : null,
        date: dated ? String(data.date) : null, via: oneOf(data.via, DOORS), recorded_at: timestamp(data.recorded_at)};
    }},
  {name: 'research', table: 'research', columns: ['id', 'question_id', 'version', 'recorded_at'],
    items: source => rows(source, 'id AS research_id, question_id, version, recorded_at', 'research', 'rowid'),
    read(value) {
      const data = object(value);
      return {research_id: id(data.research_id), question_id: id(data.question_id), version: count(data.version, 1), recorded_at: timestamp(data.recorded_at)};
    }},
  {name: 'research_links', table: 'research_links',
    columns: ['research_id', 'position', 'role', 'ref_id', 'version', 'about', 'says', 'test_id', 'after_id', 'recorded_at'],
    items: source => rows(source, 'research_id, position, role, ref_id, version, about, says, test_id, after_id, recorded_at', 'research_links', 'rowid'),
    read(value) {
      const data = object(value);
      return {research_id: id(data.research_id), position: count(data.position, 1), role: oneOf(data.role, ROLES), ref_id: id(data.ref_id),
        version: count(data.version, 1), about: label(data.about), says: data.says === null ? null : oneOf(data.says, SAYS), test_id: label(data.test_id),
        after_id: label(data.after_id), recorded_at: timestamp(data.recorded_at)};
    }},
  {name: 'research_reopenings', table: 'research_reopenings', columns: ['research_id', 'position', 'claim_id', 'record_id', 'version', 'recorded_at'],
    items: source => rows(source, 'research_id, position, claim_id, record_id, version, recorded_at', 'research_reopenings', 'rowid'),
    read(value) {
      const data = object(value);
      return {research_id: id(data.research_id), position: count(data.position, 1), claim_id: id(data.claim_id), record_id: id(data.record_id),
        version: count(data.version, 1), recorded_at: timestamp(data.recorded_at)};
    }},
  // SC-032. Optional: a copy without things is the very one it was.
  {name: 'entities', optional: true, table: 'entities', columns: ['id', 'class', 'merged_into', 'recorded_at'],
    items: source => rows(source, 'id AS entity_id, class, merged_into, recorded_at', 'entities', 'rowid'),
    read(value) {
      const data = object(value);
      return {entity_id: id(data.entity_id), class: bounded(data.class, MAX_CLASS_BYTES), merged_into: label(data.merged_into),
        recorded_at: timestamp(data.recorded_at)};
    }},
  {name: 'entity_names', optional: true, table: 'entity_names', columns: ['entity_id', 'name', 'recorded_at'],
    omitted: {folded: 'worked out from the name'},
    items: source => rows(source, 'entity_id, name, recorded_at', 'entity_names', 'rowid'),
    read(value) {
      const data = object(value);
      return {entity_id: id(data.entity_id), name: nameFrom(data.name), recorded_at: timestamp(data.recorded_at)};
    }},
  {name: 'entity_exclusions', optional: true, table: 'entity_exclusions', columns: ['entity_id', 'record_id', 'recorded_at'],
    items: source => rows(source, 'entity_id, record_id, recorded_at', 'entity_exclusions', 'rowid'),
    read(value) {
      const data = object(value);
      return {entity_id: id(data.entity_id), record_id: id(data.record_id), recorded_at: timestamp(data.recorded_at)};
    }},
  // SC-035.
  {name: 'control_questions', table: 'control_questions', columns: control.COLUMNS, optional: true,
    items: source => rows(source, 'id, question, read, expected, absent, principal, recorded_at', 'control_questions', 'rowid'),
    read(value) {
      const data = object(value);
      const {expected, absent, ...held} = control.questionFrom({...data, expected: JSON.parse(String(data.expected)), absent: JSON.parse(String(data.absent))});
      return {...held, expected: JSON.stringify(expected), absent: JSON.stringify(absent), recorded_at: timestamp(held.recorded_at)};
    }},
];

// What is known of the notes before the first one is written, in tables that go away with the transaction or at its end: how
// the copy says that each left (`ways`, `replaced`), what the ledgers say (`named`), and the notes not in force (`away`),
// `gone` those of them that are withdrawn. `old` are those that come back with their text as history,
// `aside` those that the copy says are set aside, and `back` those that came back from a union undone since the copy was made; `text`,
// whether the copy has theirs.
const WORK = {
  ways: 'record_id TEXT NOT NULL, how TEXT NOT NULL, reason_code TEXT, via TEXT NOT NULL, at TEXT, PRIMARY KEY(record_id, how)',
  replaced: 'record_id TEXT PRIMARY KEY, replaced_by TEXT NOT NULL, at TEXT NOT NULL',
  named: 'id TEXT PRIMARY KEY, gone INTEGER NOT NULL',
  away: 'id TEXT PRIMARY KEY, gone INTEGER NOT NULL',
  old: 'id TEXT PRIMARY KEY',
  aside: 'id TEXT NOT NULL, root TEXT NOT NULL, via TEXT NOT NULL, at TEXT NOT NULL, PRIMARY KEY(id, root)',
  back: 'id TEXT PRIMARY KEY, "from" TEXT NOT NULL, text INTEGER NOT NULL',
  places: 'place INTEGER PRIMARY KEY, of TEXT NOT NULL, id TEXT NOT NULL, UNIQUE(of, id)',
};
const work = (name: keyof typeof WORK) => `temp.restoring_${name}`;

// What the rows of the sections above speak of, by its identifier: each has to be in the copy. A withdrawn note is, without
// its text. `where` is for a column that speaks of one thing or another, and `rows` for what is inside a column.
type Link = {table: string; column: string; to: Array<keyof typeof HELD>; where?: string; rows?: string};
const heldIn = (table: string) => (column: string) => `SELECT 1 FROM ${table} WHERE namespace=:ns AND id=t.${column}`;
const HELD = {note: heldIn('records'), claim: heldIn('claims'), source: heldIn('sources'), intention: heldIn('agenda'), inquiry: heldIn('research'), thing: heldIn('entities'),
  revision: (column: string) => `SELECT 1 FROM source_revisions WHERE namespace=:ns AND source_id=t.${column} AND revision=t.revision`};
const HOLDS: Record<keyof typeof HELD, string> = {note: 'records', claim: 'claims', source: 'sources', intention: 'agenda', inquiry: 'research', thing: 'entities', revision: 'source_revisions'};
const LINKS: Link[] = [
  {table: 'dependencies', column: 'dependent_id', to: ['note', 'claim']},
  {table: 'dependencies', column: 'condition_id', to: ['note', 'claim']},
  {table: 'source_notes', column: 'record_id', to: ['note']},
  {table: 'note_validity', column: 'id', to: ['note']},
  {table: 'source_revisions', column: 'source_id', to: ['source']},
  ...['source_notes', 'source_reasons', 'source_seals'].map((table): Link => ({table, column: 'source_id', to: ['revision']})),
  {table: 'agenda', column: 'id', to: ['note']},
  {table: 'agenda', column: 'record_id', to: ['note']},
  ...([['record_id', 'note'], ['claim_id', 'claim']] as const).map(([column, to]): Link => ({table: 'agenda', column, to: [to],
    rows: `(SELECT namespace, json_extract(c.value, '$.${column}') AS ${column} FROM agenda, json_each(conditions) c)`})),
  {table: 'agenda_outcomes', column: 'agenda_id', to: ['intention']},
  {table: 'agenda_outcomes', column: 'proof_id', to: ['note']},
  {table: 'agenda_deferrals', column: 'id', to: ['intention'], where: "of='intention'"},
  {table: 'agenda_deferrals', column: 'id', to: ['claim'], where: "of='claim'"},
  {table: 'note_reviews', column: 'record_id', to: ['note']},
  {table: 'research', column: 'question_id', to: ['note']},
  ...['research_links', 'research_reopenings'].map((table): Link => ({table, column: 'research_id', to: ['inquiry']})),
  {table: 'research_links', column: 'ref_id', to: ['claim'], where: "role IN ('hypothesis','conclusion')"},
  {table: 'research_links', column: 'ref_id', to: ['note'], where: "role IN ('test','result','refutation')"},
  {table: 'research_links', column: 'ref_id', to: ['intention'], where: "role='pending'"},
  {table: 'research_links', column: 'about', to: ['claim']},
  ...['test_id', 'after_id'].map((column): Link => ({table: 'research_links', column, to: ['note']})),
  {table: 'research_reopenings', column: 'claim_id', to: ['claim']},
  {table: 'research_reopenings', column: 'record_id', to: ['note']},
  {table: 'entities', column: 'merged_into', to: ['thing']},
  {table: 'entity_names', column: 'entity_id', to: ['thing']},
  {table: 'entity_exclusions', column: 'entity_id', to: ['thing']},
  {table: 'entity_exclusions', column: 'record_id', to: ['note']},
];

// Those of the notes set aside: of a copy, before they are written as the rest is going to stay.
const asideLinks = (rows?: string) => ['id', 'root'].map((column): Link => ({table: 'set_aside', column, to: ['note'], rows}));
const lostOf = (db: DatabaseSync, namespace: string, links: Link[]) => links.flatMap(({table, column, to, where, rows}) => db.prepare(`SELECT DISTINCT ${column} AS id
    FROM ${rows ?? table} t WHERE namespace=:ns AND ${column} IS NOT NULL ${where === undefined ? '' : `AND ${where}`}
    AND ${to.map(kind => `NOT EXISTS (${HELD[kind](column)})`).join(' AND ')}`).all({ns: namespace}).map(row => ({table, id: String(row.id)})));

// What the tables of a database speak of and it does not have (`cortex check`). A table that it lacks speaks of nothing.
export function lostLinks(db: DatabaseSync, namespace: string): Array<{table: string; id: string}> {
  const has = (table: string) => fts.tableExists(db, table);
  const unions = ['union_id', 'source_id'].map((column): Link => ({table: 'union_sentences', column, to: ['note']}));
  return lostOf(db, namespace, [...asideLinks(), ...LINKS, ...unions].filter(({table, to}) => has(table) && to.every(kind => has(HOLDS[kind]))));
}

// Each table of the sections once, by the section that carries its rows.
const TABLES = SECTIONS.filter(({table}, at) => SECTIONS.findIndex(other => other.table === table) === at);

// The tables that a copy does not carry, and why.
export const EXCLUDED: Array<{name: string; tables: RegExp; why: string}> = [
  {name: 'receipts', tables: /^receipts$/, why: 'the answers to the requests of one instance, with hashes of what was sent: a copy is not the place to repeat a request from'},
  {name: 'proposal_outcomes', tables: /^proposal_outcomes$/, why: 'how the proposals of a proposal store ended; a restore ends every pending one'},
  {name: 'withdrawal_overrides', tables: /^withdrawal_overrides$/, why: 'the answers of a person to one instance: a copy that carried its own permission would skip the question of the restore'},
  {name: 'cortex_meta', tables: /^cortex_meta$/, why: 'says which restore of the database this is, which is new in each, and which unions nobody has looked at, which `unions` says'},
  {name: 'namespaces', tables: /^namespaces$/, why: 'the numbers of the search indexes in one database file'},
  {name: 'relevance_synced', tables: /^relevance_synced$/, why: 'which search indexes are up to date in one database file'},
  {name: 'fts_ns_*', tables: /^fts_ns_\d+(_(data|idx|content|docsize|config))?$/, why: 'a search index, made again from the notes'},
  {name: 'rel_ns_*', tables: /^rel_ns_\d+(_(data|idx|content|docsize|config))?$/, why: 'the index of `find`, made again from the notes'},
];

// The tables, and the columns of a table of a section, that nobody said whether a copy carries.
export function uncovered(db: DatabaseSync): string[] {
  const found: string[] = [];
  for (const {name} of db.prepare("SELECT name FROM sqlite_schema WHERE type='table' AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\' ORDER BY name").all()) {
    const table = String(name);
    const section = SECTIONS.find(one => one.table === table);
    if (section === undefined) {
      if (!EXCLUDED.some(one => one.tables.test(table))) found.push(table);
      continue;
    }
    const known = new Set(['namespace', ...section.columns, ...Object.keys(section.omitted ?? {})]);
    for (const column of db.prepare('SELECT name FROM pragma_table_info(?)').all(table)) {
      if (!known.has(String(column.name))) found.push(`${table}.${column.name}`);
    }
  }
  return found;
}

// The request of both commands. `history` is only of the export.
export function setRequest(input: unknown, exporting: boolean): {directory: string; withHistory: boolean; withQuestions: boolean} {
  const data = object(input);
  // SC-035: the control questions are text of the person, and can be left out of a copy that is for somebody else.
  const keys = ['directory', 'namespace', ...(exporting ? ['history', 'control_questions'] : [])];
  if (Object.keys(data).some(key => !keys.includes(key)) || (data.history !== undefined && typeof data.history !== 'boolean') ||
      (data.control_questions !== undefined && typeof data.control_questions !== 'boolean')) {
    throw new CortexError('INVALID_INPUT');
  }
  return {directory: resolve(bounded(data.directory, 4096)), withHistory: data.history === true, withQuestions: data.control_questions !== false};
}

// The snapshot: a private database file with what the copy is going to carry, taken in one go under the write lock, so
// that the others wait for that and not for the parts. What is hidden is left out already here: a cut would leave the
// file on the disk. Whoever uses it keeps it locked, and the system lets go of the lock of a process that dies.
const SNAPSHOT = '.snapshot-';
const partialName = (name: string) => `.cortex-${name}.partial`;

// Under the write lock of the database, as is making one: so none is found between being made and being locked.
function removeLeftovers(beside: string) {
  const prefix = basename(beside) + SNAPSHOT;
  for (const name of readdirSync(dirname(beside))) {
    if (!name.startsWith(prefix) || !UUID.test(name.slice(prefix.length))) continue;
    const file = join(dirname(beside), name);
    let left: DatabaseSync | undefined;
    try {
      if (!lstatSync(file).isFile()) continue;
      left = new DatabaseSync(file);
      left.exec('BEGIN EXCLUSIVE');
      const partial = left.prepare('SELECT partial FROM work').get()?.partial;
      // Only a folder that this very export made: its name carries the same number.
      if (typeof partial === 'string' && basename(partial) === partialName(name.slice(prefix.length))) rmSync(partial, {recursive: true, force: true});
    } catch (error) {
      if (((error as {errcode?: number}).errcode ?? 0) % 256 === 5) continue; // in use
      // One cut before it said where it was going had written nothing there.
    } finally { left?.close(); }
    rmSync(file, {force: true});
  }
}

function openSnapshot(file: string, partial: string): DatabaseSync {
  closeSync(openSync(file, 'wx', 0o600));
  const db = new DatabaseSync(file);
  try {
    // Nothing here has to outlive the process. The lock is taken with the first write and kept until it is closed.
    db.exec('PRAGMA locking_mode=EXCLUSIVE; PRAGMA journal_mode=OFF; PRAGMA synchronous=OFF; PRAGMA temp_store=MEMORY');
    db.exec('CREATE TABLE work (partial TEXT NOT NULL) STRICT');
    db.prepare('INSERT INTO work VALUES(?)').run(partial);
    return db;
  } catch (error) {
    db.close();
    rmSync(file, {force: true});
    throw error;
  }
}

// What is not to be given, as the database and its ledger say it now: with the write lock no withdrawal is half way.
type Kept = {hidden: Set<string>; away: Set<string>; withheld: Set<string>; named: Set<string>; owed: Set<string>; barred: Set<string>;
  quoting: Quoting[];
  // SC-036: the scopes that have a word that is now a withdrawn text, as they may be copied.
  reworded: Array<[string, string]>};
// The rows of a section, by their place in the file, whose words say something withdrawn, and what is done with them.
type Quoting = Words & {table: string; places: number[]};

// Every field of words that a section carries (src/words.ts), with what the copy may not take of it as it is.
function quotingRows(db: DatabaseSync, ledger: Ledger, namespace: string): Quoting[] {
  return TABLES.flatMap(({table}) => wordsIn(COLUMNS[table]).map(words => ({...words, table,
    places: db.prepare(`SELECT rowid AS place, ${words.field} AS said FROM ${table} WHERE namespace=?`).all(namespace)
      .filter(row => within(ledger, namespace, String(row.said)).length > 0).map(row => Number(row.place))})));
}

function keptBack(db: DatabaseSync, ledger: Ledger, namespace: string, {hiddenByLedger, gone}: Hidden, told: Exporting['told'],
  withQuestions: boolean): Kept {
  // What derives from a note that only the ledger knows as withdrawn is as hidden as if the database knew.
  const named = hiddenByLedger();
  const below = claims.descendants(db, namespace, [...named], Infinity)!;
  for (const name of below) named.add(name);
  const away = history.withThoseBefore(db, namespace, [...gone(), ...below]);
  const held = db.prepare('SELECT 1 FROM records WHERE namespace=? AND id=?');
  const hidden = new Set([...new Set([...claims.hiddenIds(db, namespace), ...named])]
    .filter(name => held.get(namespace, name) !== undefined).sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b))));
  const withheld = new Set(db.prepare('SELECT claim_id, record_id FROM statement_sources WHERE namespace=?').all(namespace)
    .filter(row => hidden.has(String(row.record_id)) || held.get(namespace, String(row.record_id)) === undefined).map(row => String(row.claim_id)));
  const given = new Set(criteriaIn(db, ledger, namespace).map(row => row.criterion_id));
  const barred = new Set(criteria.stored(db, namespace).map(row => row.criterion_id).filter(name => !given.has(name)));
  const reworded = !validity.ready(db) ? [] : db.prepare('SELECT id FROM note_validity WHERE namespace=?').all(namespace).flatMap(row => {
    const held = told(String(row.id));
    return validity.hasHidden(held) ? [[String(row.id), JSON.stringify(held.scope)] as [string, string]] : [];
  });
  if (!withQuestions) for (const held of control.stored(db, namespace)) barred.add(held.id);
  return {named, away, hidden, withheld, owed: unionsOwed(db, namespace), barred, reworded, quoting: quotingRows(db, ledger, namespace)};
}

// How long the others may be kept from saving: well under what a save waits (BUSY_TIMEOUT_MS of src/store.ts). A snapshot
// that takes longer is left and tried again, a few times: it is the copy that gives way.
const LOCK_MS = 5_000;
const TRIES = 3;
const CHUNK = 2_000;
class TooSlow extends Error {}

// The rows of the namespace go to the snapshot, without what is not to be given. SQLite copies them from one file to the
// other, which takes a fraction of what bringing each row here would; nothing is indexed until the others can go on.
function takeSnapshot(to: DatabaseSync, path: string, namespace: string, {hidden, away, withheld, barred, quoting, reworded}: Kept, withHistory: boolean,
    late: () => boolean) {
  to.prepare('ATTACH ? AS src').run(path);
  // Withdrawn, and its text is still there: the copy stops, as `export` does.
  if (to.prepare(`SELECT 1 FROM src.records WHERE namespace=? AND (${claims.WITHDRAWN_ROW}) AND version<>1 AND text IS NOT NULL`).get(namespace)) {
    throw new CortexError('INVALID_BUNDLE');
  }
  for (const [name, ids] of Object.entries({hidden, away, withheld, barred})) {
    to.exec(`CREATE TEMP TABLE ${name} (id TEXT PRIMARY KEY) WITHOUT ROWID`);
    to.prepare(`INSERT INTO ${name} SELECT value FROM json_each(?)`).run(JSON.stringify([...ids]));
  }
  const among = (name: string) => `id IN (SELECT id FROM temp.${name})`;
  // A ledger may know of a withdrawal that the database does not: the hashes of what those notes came from take here the
  // form that the withdrawal leaves.
  to.exec('CREATE TEMP TABLE forms (hash TEXT PRIMARY KEY, form TEXT) WITHOUT ROWID');
  const ring = readKeyring();
  const form = to.prepare('INSERT INTO forms VALUES(?,?)');
  for (const {hash} of to.prepare(`SELECT DISTINCT r.content_hash AS hash FROM temp.away a CROSS JOIN src.source_notes n ON n.namespace=? AND n.record_id=a.id
    JOIN src.source_revisions r USING(namespace, source_id, revision) WHERE r.content_hash NOT LIKE 'h:%'`).all(namespace)) {
    form.run(String(hash), withdrawnForm(ring, namespace, String(hash)));
  }
  const known = 'EXISTS (SELECT 1 FROM temp.forms WHERE hash=content_hash';
  to.exec('CREATE TEMP TABLE reworded (id TEXT PRIMARY KEY, scope TEXT NOT NULL) WITHOUT ROWID');
  const word = to.prepare('INSERT INTO reworded VALUES(?,?)');
  for (const [id, scope] of reworded) word.run(id, scope);
  // The columns that may hold something that does not go, and what is copied of them.
  const change: Record<string, Record<string, string>> = {
    records: {text: `CASE WHEN ${among('hidden')} THEN NULL ELSE text END`},
    note_validity: {scope: 'coalesce((SELECT w.scope FROM temp.reworded w WHERE w.id=note_validity.id), scope)'},
    supersessions: {reason: 'NULL'},
    // That there is an old text says how the note left, also when the text itself does not go.
    superseded_texts: {text: withHistory ? `CASE WHEN ${among('away')} THEN '' ELSE text END` : "''"},
    claims: {statement: `CASE WHEN ${among('withheld')} THEN '' ELSE statement END`},
    source_revisions: {content_hash: `CASE WHEN ${known}) THEN (SELECT form FROM temp.forms WHERE hash=content_hash) ELSE content_hash END`,
      erased: `CASE WHEN ${known} AND form IS NULL) THEN 1 ELSE erased END`},
  };
  // A rule that names a withdrawn text would be its text again.
  const only: Record<string, string> = {criteria: ` AND NOT ${among('barred')}`, control_questions: ` AND NOT ${among('barred')}`,
    note_validity: ` AND NOT ${among('away')} AND NOT ${among('hidden')}`};
  // Nor the words of what SC-032 and SC-035 keep: the row is left out, or goes with the plain word in their place.
  quoting.forEach(({table, field, rule, places}, at) => {
    to.exec(`CREATE TEMP TABLE quoting_${at} (place INTEGER PRIMARY KEY)`);
    to.prepare(`INSERT INTO quoting_${at} SELECT value FROM json_each(?)`).run(JSON.stringify(places));
    const among = `rowid IN (SELECT place FROM temp.quoting_${at})`;
    if (rule === 'drop') only[table] = `${only[table] ?? ''} AND NOT ${among}`;
    else if (rule !== 'held') (change[table] ??= {})[field] = `CASE WHEN ${among} THEN '${rule.instead}' ELSE ${field} END`;
  });
  for (const {table, columns, omitted} of TABLES) {
    const all = ['namespace', ...columns, ...Object.keys(omitted ?? {})];
    to.exec(`CREATE TABLE ${table} AS SELECT ${all.join()} FROM src.${table} WHERE 0`);
    // By the place of each row in the file, a few at a time; `+` keeps the index of the namespace out of it.
    const end = to.prepare(`SELECT max(place) AS place FROM (SELECT rowid AS place FROM src.${table} WHERE rowid>? ORDER BY rowid LIMIT ${CHUNK})`);
    const copy = to.prepare(`INSERT INTO ${table} SELECT ${all.map(name => change[table]?.[name] ?? name).join()} FROM src.${table}
      WHERE rowid>? AND rowid<=? AND +namespace=?${only[table] ?? ''} ORDER BY rowid`);
    for (let from = 0, last; (last = end.get(from)!.place) !== null; from = Number(last)) {
      copy.run(from, last as number, namespace);
      if (late()) throw new TooSlow();
    }
  }
  if (late()) throw new TooSlow();
  to.exec('DETACH src');
}

// The snapshot, ready to be read: with the indexes that the sections need.
function sourceOf(db: DatabaseSync, namespace: string, {named, away, hidden, withheld, owed}: Kept, withHistory: boolean): Source {
  for (const {table, columns} of TABLES) db.exec(`CREATE INDEX ${table}_by_first ON ${table}(namespace, ${columns[0]})`);
  db.exec('CREATE INDEX supersessions_by_new ON supersessions(namespace, new_id)');
  return {db, namespace, hidden, withheld, away, owed, withHistory, left: leaving(db, namespace, named, {hiddenByLedger: () => named, gone: () => away})};
}

type PartEntry = {index: number; section: string; items: number; bytes: number; sha256: string};
type Manifest = {schema_version: number; kind: 'set'; set_id: string; namespace: string; exported_at: string;
  sections: Record<string, number>; history_left_out: number; parts: PartEntry[]; watermark: string};
type PartHead = {set_id: string; namespace: string; index: number; section: string};

const hashOf = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
// The one way to write each file: what is read has to give these very bytes.
const partStart = ({set_id, index, section, namespace}: PartHead) =>
  JSON.stringify({schema_version: FORMAT, kind: 'part', set_id, index, section, namespace}).slice(0, -1) + ',"items":[';
const PART_END = ']}\n';
const manifestText = (manifest: Manifest) => JSON.stringify({...manifest, sha256: sha(manifest)}) + '\n';

// The items of a section in as many parts as they need, each within the limits of a bundle.
function* cut(source: Source, section: Section, start: (index: number) => string, first: number) {
  let index = first;
  let items: string[] = [];
  let bytes = 0;
  const part = () => ({index, items: items.length, text: start(index) + items.join() + PART_END});
  for (const item of section.items(source)) {
    let text: string;
    // What would not pass its own check is not written. No detail: the item may hold anything.
    try { text = JSON.stringify(section.read(item)); } catch (error) {
      throw error instanceof CortexError ? new CortexError('INVALID_BUNDLE') : error;
    }
    const size = Buffer.byteLength(text, 'utf8') + 1;
    if (items.length === MAX_BUNDLE_RECORDS || (items.length > 0 && bytes + size >= MAX_BUNDLE_BYTES)) {
      yield part();
      index++;
      items = [];
    }
    if (items.length === 0) bytes = Buffer.byteLength(start(index) + PART_END, 'utf8');
    items.push(text);
    bytes += size;
  }
  if (items.length > 0) yield part();
}

function writeNew(file: string, bytes: Buffer) {
  const fd = openSync(file, 'wx', 0o600);
  try {
    writeFileSync(fd, bytes);
    fsyncSync(fd);
  } finally { closeSync(fd); }
}

function flushFolder(directory: string) {
  const fd = openSync(directory, constants.O_RDONLY);
  try { fsyncSync(fd); } finally { closeSync(fd); }
}

const destinationExists = () => new CortexError('INVALID_INPUT', 'DESTINATION_EXISTS: there is something at that path, and ' +
  'a copy never replaces another. It was left as it was. Name a folder that does not exist');

function checkDestination(directory: string) {
  if (lstatSync(directory, {throwIfNoEntry: false}) !== undefined) throw destinationExists();
  if (!statSync(dirname(directory), {throwIfNoEntry: false})?.isDirectory()) {
    throw new CortexError('INVALID_INPUT', 'DESTINATION_FOLDER_MISSING: the folder that would hold the copy does not exist. Create it and run the command again');
  }
}

function publish(partial: string, directory: string) {
  // A folder may take the place of an empty one, so it is looked at once more.
  checkDestination(directory);
  try { renameSync(partial, directory); } catch (error) {
    if (['EEXIST', 'ENOTEMPTY', 'ENOTDIR', 'EISDIR'].includes((error as NodeJS.ErrnoException).code!)) throw destinationExists();
    throw error;
  }
}

// What the store gives to `export-set`: its connection, its ledger and its write transaction.
export type Exporting = {
  db: DatabaseSync; ledger: Ledger; path: string; namespace: string; hidden: Hidden;
  // SC-036: the conditions of a note as they may be copied.
  told: (id: string) => validity.Validity;
  transaction: <T>(apply: () => T) => T;
};

// What LOCK_MS is measured with. Neither is an option: no program that opens a store can lengthen it.
const lockClock = () => Number(process.hrtime.bigint()) / 1e6;

// How long a copy waits to take its snapshot, and in turns of how much. A process that saves without rest lets go of the
// write lock for an instant at a time: SQLite asks less and less often, so many short waits find that instant and a long
// one may not. Past it the database is said to be busy, as for any other command.
const TURN_WAIT_MS = 60_000;
const TURN_MS = 200;

function inTurn<T>(db: DatabaseSync, take: () => T): T {
  const usual = Number(db.prepare('PRAGMA busy_timeout').get()!.timeout);
  db.exec(`PRAGMA busy_timeout=${TURN_MS}`);
  try {
    for (let until = performance.now() + TURN_WAIT_MS, tries = 1;;) {
      try { return take(); } catch (error) {
        // The store has already said what the error of SQLite means, and keeps it as the cause.
        const {errcode} = ((error as Error).cause ?? error) as {errcode?: number};
        if (error instanceof TooSlow && tries++ < TRIES) {
          // Whoever was waiting asks again at most every tenth of a second.
          Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 2 * TURN_MS);
          until = performance.now() + TURN_WAIT_MS;
        } else if (error instanceof TooSlow) {
          throw new CortexError('UNAVAILABLE', 'SET_TOO_SLOW: the copy was left because it kept the other commands from saving for too long. ' +
            'Nothing was lost or changed. Run it again when the computer has less to do');
        } else if ((errcode ?? 0) % 256 !== 5 || performance.now() > until) throw error;
      }
    }
  } finally { db.exec(`PRAGMA busy_timeout=${usual}`); }
}

export function exportSet({db, ledger, path, namespace, hidden, told, transaction}: Exporting, input: unknown) {
  const {directory, withHistory, withQuestions} = setRequest(input, true);
  const set_id = randomUUID();
  const name = randomUUID();
  const partial = join(dirname(directory), partialName(name));
  if (ledgerPaths(path).length === 0) throw new CortexError('UNAVAILABLE', 'DATABASE_IN_MEMORY: only a database in a file can be copied in parts');
  const beside = realpathSync(path);
  const file = beside + SNAPSHOT + name;
  let snapshot: DatabaseSync | undefined;
  // Removed while still locked, so that no other export meets it.
  const discard = () => {
    if (snapshot === undefined) return;
    rmSync(file, {force: true});
    snapshot.close();
    snapshot = undefined;
  };
  try {
    const {kept, watermark} = inTurn(db, () => transaction(() => {
      const until = lockClock() + LOCK_MS;
      removeLeftovers(beside);
      checkDestination(directory);
      completeLedger(db, ledger);
      const kept = keptBack(db, ledger, namespace, hidden, told, withQuestions);
      snapshot = openSnapshot(file, partial);
      try { takeSnapshot(snapshot, beside, namespace, kept, withHistory, () => lockClock() > until); } catch (error) { discard(); throw error; }
      return {kept, watermark: currentWatermark(db, ledger, namespace)};
    }));
    const source = sourceOf(snapshot!, namespace, kept, withHistory);
    const manifest: Manifest = {schema_version: FORMAT, kind: 'set', set_id, namespace, exported_at: new Date().toISOString(),
      sections: Object.fromEntries(SECTIONS.map(section => [section.name, 0])), history_left_out: 0, parts: [], watermark};
    mkdirSync(partial, {mode: 0o700});
    for (const section of SECTIONS) {
      const start = (index: number) => partStart({set_id, index, section: section.name, namespace});
      for (const {index, items, text} of cut(source, section, start, manifest.parts.length + 1)) {
        if (index > MAX_PARTS) throw new CortexError('LIMIT_EXCEEDED');
        const bytes = Buffer.from(text, 'utf8');
        writeNew(join(partial, partName(index)), bytes);
        manifest.parts.push({index, section: section.name, items, bytes: bytes.length, sha256: hashOf(bytes)});
        manifest.sections[section.name] += items;
      }
    }
    for (const found of ways(source)) if (isHistory(found)) manifest.history_left_out++;
    manifest.history_left_out -= manifest.sections.history;
    for (const {name, optional} of SECTIONS) if (optional && manifest.sections[name] === 0) delete manifest.sections[name];
    writeNew(join(partial, MANIFEST), Buffer.from(manifestText(manifest), 'utf8'));
    flushFolder(partial);
    publish(partial, directory);
    // The copy is there already: a folder that cannot be flushed does not undo it.
    try { flushFolder(dirname(directory)); } catch { /* see above */ }
    const questions = manifest.sections.control_questions;
    // SC-035: they are the person's own words, so the answer says when the copy carries them.
    return {set_id, parts: manifest.parts.length, records: manifest.sections.notes, history_left_out: manifest.history_left_out, watermark,
      ...(questions && {control_questions: questions})};
  } catch (error) {
    rmSync(partial, {recursive: true, force: true});
    const {syscall, code, errcode} = error as {syscall?: string; code?: string; errcode?: number};
    if (error instanceof CortexError || (syscall === undefined && errcode !== 13)) throw error;
    throw new CortexError('UNAVAILABLE', `SET_NOT_WRITTEN: the copy could not be written (${errcode === 13 ? 'no room' : code}). Nothing was ` +
      'lost or changed, and nothing was left at the destination. It takes free space of about twice the size of the notes', error);
  } finally {
    discard();
  }
}

const ADVICE = 'This copy is not whole: do not rely on it. Use another one, or make it again with export-set';
const invalid = (code: string, what: string) => new CortexError('INVALID_BUNDLE', `${code}: ${what}. ${ADVICE}`);

// The bytes of a plain file of less than a bundle; what else it may be is said by a word.
function readPlain(file: string): Buffer | 'missing' | 'not a file' | 'too large' {
  let fd: number;
  try { fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK); } catch (error) {
    const {code} = error as NodeJS.ErrnoException;
    if (code === 'ENOENT') return 'missing';
    if (code === 'ELOOP' || code === 'ENXIO') return 'not a file';
    throw new CortexError('UNAVAILABLE', 'SET_UNREADABLE: a file of the copy cannot be read. Check its permissions and run the command again', error);
  }
  try {
    const stats = fstatSync(fd);
    return !stats.isFile() ? 'not a file' : stats.size >= MAX_BUNDLE_BYTES ? 'too large' : readFileSync(fd);
  } catch (error) {
    throw new CortexError('UNAVAILABLE', 'SET_UNREADABLE: a file of the copy cannot be read. Check the disk and run the command again', error);
  } finally { closeSync(fd); }
}

function parsed(bytes: Buffer): {text: string; data: Dict} | undefined {
  try {
    const text = new TextDecoder('utf-8', {fatal: true, ignoreBOM: true}).decode(bytes);
    return {text, data: object(JSON.parse(text))};
  } catch { return undefined; }
}

const count = (value: unknown, min = 0, max = Number.MAX_SAFE_INTEGER) => integer(value, min, max);
function matches(value: unknown, pattern: RegExp): string {
  if (typeof value !== 'string' || !pattern.test(value)) throw new CortexError('INVALID_BUNDLE');
  return value;
}

export function readManifest(directory: string): Manifest {
  const bytes = readPlain(join(directory, MANIFEST));
  if (bytes === 'missing') throw invalid('SET_MANIFEST_MISSING', 'the copy has no manifest, which is written last');
  if (bytes === 'not a file') throw invalid('SET_MANIFEST_NOT_A_FILE', 'the manifest is a link or another thing that is not a plain file');
  const altered = invalid('SET_MANIFEST_ALTERED', 'the manifest was cut or changed, or is of a version that this Cortex does not know');
  const read = bytes === 'too large' ? undefined : parsed(bytes);
  if (read === undefined) throw altered;
  let manifest: Manifest;
  try {
    const {data} = read;
    const sections = object(data.sections);
    if (!Array.isArray(data.parts) || data.parts.length > MAX_PARTS) throw altered;
    manifest = {schema_version: FORMAT, kind: 'set', set_id: matches(data.set_id, UUID), namespace: id(data.namespace),
      exported_at: timestamp(data.exported_at), sections: Object.fromEntries(SECTIONS.filter(({name, optional}) => !optional || sections[name] !== undefined)
        .map(({name, optional}) => [name, count(sections[name], optional ? 1 : 0)])),
      history_left_out: count(data.history_left_out),
      parts: data.parts.map((value, at) => {
        const part = object(value);
        return {index: at + 1, section: SECTIONS.find(({name}) => name === part.section)!.name, items: count(part.items, 1, MAX_BUNDLE_RECORDS),
          bytes: count(part.bytes, 1, MAX_BUNDLE_BYTES - 1), sha256: matches(part.sha256, /^[0-9a-f]{64}$/)};
      }), watermark: matches(data.watermark, WATERMARK)};
  } catch { throw altered; }
  // Written again from what was understood of it, without the sections that it never had: any other byte is a change.
  const had = object(read.data.sections);
  const as = {...manifest, sections: Object.fromEntries(SECTIONS.filter(({name, optional}) => !optional || name in had)
    .map(({name}) => [name, manifest.sections[name]]))};
  if (manifestText(as) !== read.text) throw altered;
  const order = manifest.parts.map(part => SECTIONS.findIndex(({name}) => name === part.section));
  if (order.some((place, at) => at > 0 && place < order[at - 1]) || SECTIONS.some(({name}) => (manifest.sections[name] ?? 0) !==
      manifest.parts.reduce((sum, part) => sum + (part.section === name ? part.items : 0), 0))) {
    throw invalid('SET_MANIFEST_ALTERED', 'what the manifest says of its parts does not add up');
  }
  return manifest;
}

const byteOrder = (a: string[], b: string[]) => a.map((value, at) => Buffer.compare(Buffer.from(value), Buffer.from(b[at]))).find(Boolean) ?? 0;

// One part, checked against the manifest from the very bytes that are given back: its items, and the key of the last one.
// `last` is that of the part before it, of the same section.
export function readPart(directory: string, manifest: Manifest, entry: PartEntry, last?: string[]): {items: object[]; last?: string[]} {
  const {index} = entry;
  const bytes = readPlain(join(directory, partName(index)));
  if (bytes === 'missing') throw invalid('SET_PART_MISSING', `part ${index} is not there`);
  if (bytes === 'not a file') throw invalid('SET_PART_NOT_A_FILE', `part ${index} is a link or another thing that is not a plain file`);
  const read = bytes === 'too large' ? undefined : parsed(bytes);
  if (bytes === 'too large' || bytes.length !== entry.bytes || hashOf(bytes) !== entry.sha256) {
    const {kind, set_id, index: own} = read?.data ?? {};
    if (kind === 'part' && set_id !== manifest.set_id) throw invalid('SET_PART_OF_ANOTHER_SET', `part ${index} belongs to another copy`);
    if (kind === 'part' && own !== index) throw invalid('SET_PART_REPEATED', `part ${index} is another part of this copy, repeated`);
    throw invalid('SET_PART_ALTERED', `part ${index} was cut or changed`);
  }
  // From here on only a program that wrote it wrong, or by hand, can be at fault.
  const wrong = invalid('SET_PART_INVALID', `part ${index} is as the manifest says, but holds something that a copy cannot hold`);
  const {read: check, key} = SECTIONS.find(({name}) => name === entry.section)!;
  let items: object[];
  try {
    items = (read!.data.items as unknown[]).map(check);
    if (partStart({...manifest, ...entry}) + items.map(item => JSON.stringify(item)).join() + PART_END !== read!.text) throw wrong;
  } catch { throw wrong; }
  if (items.length !== entry.items) throw wrong;
  for (const item of key ? items : []) {
    const at = key!(item);
    if (last !== undefined && byteOrder(last, at) >= 0) throw wrong;
    last = at;
  }
  return {items, last};
}

type OpenSet = {directory: string; manifest: Manifest};

// The copy in a directory: its manifest, checked, and that no other part is there. The parts are still to be read.
export function openSet(scope: Scope, input: unknown): OpenSet {
  const {directory} = setRequest(input, false);
  if ((input as Dict).namespace !== undefined && (input as Dict).namespace !== scope.namespace) throw new CortexError('UNAUTHORIZED');
  let names: string[];
  try { names = readdirSync(directory); } catch (error) {
    if (['ENOENT', 'ENOTDIR'].includes((error as NodeJS.ErrnoException).code!)) {
      throw new CortexError('INVALID_BUNDLE', 'SET_MISSING: there is no folder at that path. Check the path of the copy');
    }
    throw new CortexError('UNAVAILABLE', 'SET_UNREADABLE: the folder of the copy cannot be read. Check its permissions and run the command again', error);
  }
  const manifest = readManifest(directory);
  if (manifest.namespace !== scope.namespace) {
    throw new CortexError('UNAUTHORIZED', 'SET_OF_ANOTHER_NAMESPACE: the copy is of a namespace that is not the one of this scope file. It was not checked');
  }
  const listed = new Set(manifest.parts.map(part => partName(part.index)));
  for (const name of names) {
    if (!/^part/i.test(name) || listed.has(name)) continue;
    const number = /\d{1,9}/.exec(name);
    throw invalid('SET_PART_NOT_LISTED', `${number ? `part ${Number(number[0])}` : 'a part without a number'} has a file that the manifest does not name`);
  }
  return {directory, manifest};
}

// The items of a section, one part in memory at a time, each from the bytes that were checked.
function* itemsOf({directory, manifest}: OpenSet, section: string): Generator<any, undefined> {
  let last: string[] | undefined;
  for (const part of manifest.parts) {
    if (part.section !== section) continue;
    const read = readPart(directory, manifest, part, last);
    last = read.last;
    yield* read.items;
  }
}

// Whether the copy in a directory is whole. It opens no database and writes nothing.
export function checkSet(scope: Scope, input: unknown) {
  const set = openSet(scope, input);
  const {manifest} = set;
  for (const {name} of SECTIONS) for (const _ of itemsOf(set, name)) { /* reading it checks it */ }
  return {complete: true, set_id: manifest.set_id, exported_at: manifest.exported_at, parts: manifest.parts.length,
    records: manifest.sections.notes, sections: manifest.sections, history_left_out: manifest.history_left_out, watermark: manifest.watermark};
}

// What the store gives to `restore-set`, inside its transaction, over an empty target and past the gate.
export type Restoring = {
  db: DatabaseSync; ledger: Ledger; namespace: string;
  // What the ledgers say of each note.
  named: Named;
  // `place` is that of the note among those of the database, in the order they were saved.
  insert: (row: RecordRow, place: number | null) => void;
  answers: Answers;
};

const disagree = () => new CortexError('INVALID_BUNDLE', 'SET_SECTIONS_DISAGREE: every part is as the manifest says, but what one says of a note, ' +
  'a claim or a withdrawal does not fit what another says. Nothing was restored. Use another copy');

// The identifiers that the copy speaks of and does not have, said by section. Only those that Cortex could have made are
// written out: anything else may be a text.
const MAX_NAMED = 20;
function checkLinks(db: DatabaseSync, namespace: string) {
  const lost = lostOf(db, namespace, [...asideLinks(`(SELECT :ns AS namespace, id, root FROM ${work('aside')})`), ...LINKS])
    .map(({table, id}) => `${table}: ${UUID.test(id) ? id : 'an identifier that is not one of Cortex'}`);
  if (lost.length === 0) return;
  const said = [...new Set(lost)];
  throw new CortexError('INVALID_BUNDLE', `SET_LINKS_MISSING: the copy speaks of what it does not have (${said.slice(0, MAX_NAMED).join('; ')}` +
    `${said.length > MAX_NAMED ? `; and ${said.length - MAX_NAMED} more` : ''}). Nothing was restored. Use another copy`);
}

// Puts a copy back. Every section is read once, and every part is checked before the transaction can end. What was withdrawn
// is known before any text is written, so none of it reaches the file.
export function restoreSet({db, ledger, namespace, named, insert, answers}: Restoring, set: OpenSet) {
  const {manifest} = set;
  const items = (section: string) => itemsOf(set, section);
  const now = new Date().toISOString();
  const holds = (sql: string, ...values: string[]) => db.prepare(`SELECT 1 WHERE EXISTS (${sql})`).get(...values) !== undefined;
  // As with a criterion, no words that say something withdrawn since are written, in a copy made before that too
  // (src/words.ts). An item names each field of words as its column does.
  function* given(table: string, from: Iterable<any>) {
    const words = wordsIn(COLUMNS[table]);
    next: for (const item of from) {
      let kept = item;
      for (const {field, rule} of words) {
        if (within(ledger, namespace, item[field]).length === 0) continue;
        if (rule === 'drop') continue next;
        if (rule !== 'held') kept = {...kept, [field]: rule.instead};
      }
      yield kept;
    }
  }
  const write = (section: string, table: string, values: (item: any) => Array<string | number | null>,
      from: Iterable<any> = items(section)) => {
    let add: ReturnType<DatabaseSync['prepare']> | undefined;
    for (const item of given(table, from)) {
      const row = values(item);
      add ??= db.prepare(`INSERT INTO ${table} VALUES(${row.map(() => '?').join()})`);
      try { add.run(...row); } catch (error) {
        // SQLITE_CONSTRAINT: the same thing twice.
        throw (error as {errcode?: number}).errcode! % 256 === 19 ? disagree() : error;
      }
    }
  };
  for (const [name, columns] of Object.entries(WORK)) db.exec(`CREATE TEMP TABLE restoring_${name} (${columns}) STRICT`);
  write('replacements', work('replaced'), row => [row.record_id, row.replaced_by, row.at]);
  write('departures', work('ways'), row => [row.record_id, row.how, row.reason_code, row.via, row.at]);
  write('claim_refs', 'claim_refs', row => [namespace, row.claim_id, row.record_id, row.kind, row.group_id, row.derived_from]);
  write('statement_sources', 'statement_sources', row => [namespace, row.claim_id, row.record_id]);
  write('withdrawals', 'withdrawals', row => [namespace, row.withdrawal_id, row.reason_record_id, row.recorded_at]);
  write('withdrawal_sources', 'withdrawal_sources', row => [namespace, row.withdrawal_id, row.record_id]);

  write('set_aside', work('aside'), row => [row.record_id, row.with, row.via, row.at]);
  write('saved_order', work('places'), row => [null, row.of, row.id]);

  db.exec('CREATE INDEX temp.restoring_replaced_by ON restoring_replaced(replaced_by)');
  // Each replaced note is reached once from the end of its replacements: one that is not is in a circle.
  const reached = db.prepare(`WITH RECURSIVE back(id) AS (
      SELECT DISTINCT replaced_by FROM ${work('replaced')} WHERE replaced_by NOT IN (SELECT record_id FROM ${work('replaced')})
      UNION ALL SELECT r.record_id FROM back CROSS JOIN ${work('replaced')} r ON r.replaced_by=back.id
    ) SELECT count(*) AS n FROM back WHERE id IN (SELECT record_id FROM ${work('replaced')})`).get()!.n;
  if (reached !== manifest.sections.replacements) throw disagree();

  const name = db.prepare(`INSERT INTO ${work('named')} VALUES(?,?)`);
  for (const id of named.withdrawn) name.run(id, 1);
  for (const id of named.replaced.keys()) name.run(id, 0);
  // SC-008 annex A6: what came back from a union that was undone since is no longer of that union, and does not go with it.
  const returned = db.prepare(`INSERT INTO ${work('back')} SELECT record_id, replaced_by, 0 FROM ${work('replaced')} WHERE record_id=? AND replaced_by=?`);
  for (const [id, from] of named.reinstated) returned.run(id, from);
  // What derives from a note that left is withdrawn, and so is what a withdrawn note replaced, at any depth.
  db.prepare(`INSERT INTO ${work('away')}
    WITH RECURSIVE away(id, gone) AS (
      SELECT record_id, how='withdrawn' FROM ${work('ways')} UNION SELECT id, gone FROM ${work('named')}
      UNION SELECT c.record_id, 1 FROM away CROSS JOIN claim_refs c ON c.namespace=? AND c.derived_from=away.id
      UNION SELECT r.record_id, 1 FROM away CROSS JOIN ${work('replaced')} r ON away.gone=1 AND r.replaced_by=away.id
        AND r.record_id NOT IN (SELECT id FROM ${work('back')})
      UNION SELECT s.id, 1 FROM away CROSS JOIN ${work('aside')} s ON away.gone=1 AND s.root=away.id
    ) SELECT id, max(gone) FROM away GROUP BY id`).run(namespace);

  // The notes, with the old text of each that has one: both sections go by the same order.
  const check = restoredCheck(db, ledger, namespace, answers);
  const left = db.prepare(`SELECT (SELECT gone FROM ${work('away')} WHERE id=:id) AS gone, EXISTS (SELECT 1 FROM ${work('ways')} WHERE record_id=:id) AS known`);
  const keep = db.prepare(`INSERT INTO ${work('old')} VALUES(?)`);
  const isBack = db.prepare(`UPDATE ${work('back')} SET text=1 WHERE id=?`);
  const texts = items('history');
  let old = texts.next();
  let historyKept = 0;
  // Without the section there is one note at most, and any place is its own.
  const ordered = manifest.sections.saved_order > 0;
  const placed = db.prepare(`SELECT place FROM ${work('places')} WHERE of=? AND id=?`);
  const placeOf = (of: 'note' | 'claim', id: string): number | null => {
    const place = placed.get(of, id)?.place;
    if (ordered && place === undefined) throw disagree();
    return place === undefined ? null : Number(place);
  };
  relevance.rebuild(db, namespace);
  for (const note of items('notes') as Iterable<RecordRow>) {
    const {gone, known} = left.get({id: note.id}) as {gone: number | null; known: number};
    if (known !== (note.version === 2 ? 1 : 0)) throw disagree();
    let text = note.text;
    if (!old.done && old.value.record_id === note.id) {
      // Only a replaced note that was not withdrawn when the copy was made has an old text.
      if (!holds(`SELECT 1 FROM ${work('replaced')} WHERE record_id=?`, note.id) ||
          holds(`SELECT 1 FROM ${work('ways')} WHERE record_id=? AND how='withdrawn'`, note.id)) throw disagree();
      if (gone === 0) {
        ({text} = old.value);
        // In force again, if the copy has its text; otherwise it stays as replaced.
        if (isBack.run(note.id).changes === 0) {
          keep.run(note.id);
          historyKept++;
        }
      }
      old = texts.next();
    } else if (gone !== null) text = null;
    if (text === null) insert({...note, version: 2, text, withdrawn_at: note.withdrawn_at ?? now}, placeOf('note', note.id));
    else {
      check.look(note.id, text);
      insert({...note, version: 1, text, withdrawn_at: null}, placeOf('note', note.id));
    }
  }
  if (!old.done) throw disagree();

  const isNote = (id: string) => `EXISTS (SELECT 1 FROM records WHERE namespace=? AND id=${id})`;
  const missing = (from: string, id: string) => holds(`SELECT 1 FROM ${from} WHERE ${id} IS NOT NULL AND NOT ${isNote(id)}`, namespace);
  const onlyReplaced = db.prepare(`SELECT count(*) AS n FROM ${work('ways')} w WHERE how='replaced' AND NOT EXISTS
    (SELECT 1 FROM ${work('ways')} WHERE record_id=w.record_id AND how='withdrawn')`).get()!.n;
  if (missing(work('ways'), 'record_id') || missing(work('replaced'), 'replaced_by') ||
      holds(`SELECT 1 FROM ${work('replaced')} r WHERE NOT EXISTS (SELECT 1 FROM ${work('ways')} WHERE record_id=r.record_id AND how='replaced')`) ||
      Number(onlyReplaced) - manifest.sections.history !== manifest.history_left_out ||
      missing('claim_refs', 'record_id') || missing('claim_refs', 'derived_from') || missing('statement_sources', 'record_id') ||
      missing('withdrawals', 'reason_record_id') || missing('withdrawal_sources', 'record_id') ||
      holds('SELECT 1 FROM withdrawal_sources s WHERE NOT EXISTS (SELECT 1 FROM withdrawals WHERE namespace=s.namespace AND id=s.withdrawal_id)')) throw disagree();

  // Read while each text is still in its note: below, the old ones leave.
  const textOf = db.prepare('SELECT text FROM records WHERE namespace=? AND id=?');
  const parts = db.prepare(`SELECT record_id FROM ${work('replaced')} WHERE replaced_by=?`);
  const joined = new Map(db.prepare(`SELECT replaced_by AS id FROM ${work('replaced')} GROUP BY replaced_by HAVING count(*)>1 ORDER BY replaced_by`)
    .all().map(row => [String(row.id), new Set(parts.all(row.id).map(part => String(part.record_id)))]));
  const isGone = db.prepare(`SELECT 1 FROM ${work('away')} WHERE id=? AND gone=1`);
  const said = [...items('unions')];
  if (said.some(union => !joined.has(union.record_id))) throw disagree();
  // The withdrawn ones are not in the copy, and have nothing to say.
  for (const id of joined.keys()) if (isGone.get(id)) joined.delete(id);
  const {right, wrong} = unionsRight(joined, id => (textOf.get(namespace, id)?.text ?? undefined) as string | undefined, said);
  // What the person set aside as a union comes back set aside.
  db.prepare(`INSERT OR IGNORE INTO ${work('aside')}
    WITH RECURSIVE up(id, by) AS (
      SELECT b.id, b."from" FROM ${work('back')} b WHERE b.text=1
      UNION SELECT up.id, r.replaced_by FROM up JOIN ${work('replaced')} r ON r.record_id=up.by
    ) SELECT up.id, up.id, s.via, s.at FROM up JOIN ${work('aside')} s ON s.id=up.by AND s.root=up.by`).run();
  for (const table of ['replaced', 'ways'] as const) {
    db.exec(`DELETE FROM ${work(table)} WHERE record_id IN (SELECT id FROM ${work('back')} WHERE text=1)`);
  }
  db.exec(`DELETE FROM ${work('away')} WHERE id IN (SELECT id FROM ${work('back')} WHERE text=1)`);

  // The database takes a history in this order only: the notes, what replaced each, its old text, and how it left.
  db.prepare(`INSERT INTO supersessions SELECT ?, record_id, replaced_by, NULL, at FROM ${work('replaced')} ORDER BY rowid`).run(namespace);
  db.prepare(`INSERT INTO superseded_texts SELECT r.namespace, r.id, r.text FROM ${work('old')} o CROSS JOIN records r ON r.namespace=? AND r.id=o.id`).run(namespace);
  db.prepare(`INSERT INTO departures SELECT ?, record_id, how, reason_code, via, at FROM ${work('ways')} ORDER BY rowid`).run(namespace);
  // What only the ledgers know, or follows from them: the reason and the date are not stated.
  db.prepare(`INSERT INTO departures SELECT r.namespace, r.id, iif(a.gone, 'withdrawn', 'replaced'), NULL, 'unknown', NULL
    FROM ${work('away')} a CROSS JOIN records r ON r.namespace=? AND r.id=a.id
    WHERE NOT EXISTS (SELECT 1 FROM ${work('ways')} WHERE record_id=a.id AND how=iif(a.gone, 'withdrawn', 'replaced'))`).run(namespace);

  if (holds(`SELECT 1 FROM ${work('aside')} s JOIN ${work('ways')} w ON w.record_id=s.id`) ||
      holds(`SELECT 1 FROM ${work('aside')} s WHERE NOT EXISTS (SELECT 1 FROM ${work('aside')} WHERE id=s.root AND root=s.root)`)) throw disagree();
  const inForce = db.prepare('SELECT 1 FROM records WHERE namespace=? AND id=? AND version=1');
  const [unchecked, waiting] = [true, false].map(now => wrong.filter(id => (inForce.get(namespace, id) !== undefined) === now));
  db.prepare(`INSERT INTO set_aside SELECT :ns, s.id, s.root, s.via, s.at FROM ${work('aside')} s
    WHERE NOT EXISTS (SELECT 1 FROM ${work('away')} WHERE id IN (s.id, s.root)) AND EXISTS (SELECT 1 FROM records WHERE namespace=:ns AND id=s.id)`).run({ns: namespace});
  const isAside = db.prepare('SELECT 1 FROM set_aside WHERE namespace=? AND id=?');
  const add = db.prepare("INSERT INTO set_aside VALUES(?,?,?,'unknown',?)");
  for (const id of unchecked) if (!isAside.get(namespace, id)) add.run(namespace, id, id, now);
  for (const id of waiting) markUnchecked(db, namespace, id);
  sayUnchecked(ledger, unchecked, waiting);
  const linked = db.prepare('SELECT 1 FROM supersessions WHERE namespace=? AND old_id=? AND new_id=?');
  const copied = db.prepare('INSERT INTO union_sentences VALUES(?,?,?,?,?,?)');
  for (const {record_id, sentences} of right) {
    if (!sentences.every(row => linked.get(namespace, row.record_id, record_id))) continue;
    sentences.forEach((row, at) => copied.run(namespace, record_id, at + 1, row.record_id, row.version, row.sentence));
  }
  // SC-029: as with `restore`, one that names a text withdrawn since is left out.
  write('criteria', 'criteria', row => [namespace, row.criterion_id, row.principal, row.text, JSON.stringify(row.rule), row.hash, row.state, row.via,
    row.approved_at, row.changed_at, 0], [...items('criteria')].filter(row => criteria.wordsOf(row.rule).every(name => within(ledger, namespace, name).length === 0)));
  write('control_questions', 'control_questions', row => [namespace, row.id, row.question, row.read, row.expected, row.absent, row.principal, row.recorded_at]);

  const claim = claims.restorer(db, namespace, check.look);
  // There are never more than claims.MAX_CLAIMS, so they are put in their order here.
  const claimed = [...items('claims')].map(item => ({...item, place: placeOf('claim', item.claim_id)})).sort((a, b) => a.place! - b.place!);
  if (claimed.length > claims.MAX_CLAIMS) throw disagree();
  for (const {claim_id, statement, threshold} of claimed) if (!claim(claim_id, statement, threshold)) throw disagree();
  if (ordered && manifest.sections.saved_order !== manifest.sections.notes + claimed.length) throw disagree();
  if (!ordered && Math.max(manifest.sections.notes, claimed.length) > 1) throw disagree();
  for (const table of ['claim_refs', 'statement_sources']) {
    if (holds(`SELECT 1 FROM ${table} t WHERE NOT EXISTS (SELECT 1 FROM claims WHERE namespace=t.namespace AND id=t.claim_id)`)) throw disagree();
  }
  // After the replacements: writing one of those moves the conditions of the note, which here are already where they were left.
  write('dependencies', 'dependencies', row => [namespace, row.dependent_id, row.condition_id, row.condition_version, row.group_id, row.recorded_at]);
  // Of a content whose note left withdrawn no plain hash is written, here or for another file that is the same: which they
  // are is known once every revision has been read.
  const looked = new Set<string>();
  const look = (id: string, text: string | null) => {
    if (text === null || looked.has(sha([id, text]))) return;
    looked.add(sha([id, text]));
    check.look(id, text);
  };
  write('sources', 'sources', row => {
    look(row.source_id, row.domain);
    look(row.source_id, row.resource);
    return [namespace, row.source_id, row.domain, row.resource, row.recorded_at];
  });
  write('source_notes', 'source_notes', row => [namespace, row.source_id, row.revision, row.record_id, row.version]);
  const revisions = [...items('source_revisions')];
  const ofWithdrawn = db.prepare(`SELECT 1 FROM source_notes n JOIN ${work('away')} a ON a.id=n.record_id AND a.gone=1
    WHERE n.namespace=? AND n.source_id=? AND n.revision=?`);
  const withdrawn = new Set(revisions.filter(row => row.content_hash !== null && !KEYED.test(row.content_hash) &&
    ofWithdrawn.get(namespace, row.source_id, row.revision)).map(row => row.content_hash));
  const ring = readKeyring();
  write('source_revisions', 'source_revisions', row => {
    look(row.source_id, row.allowed_scope);
    const hash = withdrawn.has(row.content_hash) ? withdrawnForm(ring, namespace, row.content_hash) : row.content_hash;
    const erased = withdrawn.has(row.content_hash) && hash === null ? 1 : row.erased;
    return [namespace, row.source_id, row.revision, hash, erased, row.content_date, row.allowed_scope, row.state, row.recorded_at];
  }, revisions);
  write('source_reasons', 'source_reasons', row => [namespace, row.source_id, row.revision, row.reason]);
  write('source_seals', 'source_seals', row => [namespace, row.source_id, row.revision, row.seal, row.told]);
  write('agenda', 'agenda', row => {
    // The project and the kind that a condition waits for are written by the person.
    for (const item of JSON.parse(row.conditions)) for (const text of [item.project, item.kind]) look(row.agenda_id, text ?? null);
    return [namespace, row.agenda_id, row.record_id, row.version, row.type, row.match_by, row.conditions, row.expires_at, row.recorded_at];
  });
  write('agenda_outcomes', 'agenda_outcomes', row => [namespace, row.agenda_id, row.position, row.how, row.proof_id, row.reason_code, row.recorded_at]);
  write('agenda_deferrals', 'agenda_deferrals', row => [namespace, row.of, row.id, row.position, row.until, row.seen, row.recorded_at]);
  write('reviews', 'note_reviews', row => [namespace, row.record_id, row.position, row.answer, row.kind, row.date, row.via, row.recorded_at]);
  // SC-036: a note that is withdrawn by now gets neither back, and a value is looked at as any other words of the person.
  const withdrawnNow = db.prepare("SELECT 1 FROM departures WHERE namespace=? AND id=? AND how='withdrawn'");
  write('validity', 'note_validity', row => {
    for (const word of validity.words(row.scope === null ? {} : {scope: validity.pairsFrom(JSON.parse(row.scope), true)})) look(row.record_id, word);
    return [namespace, row.record_id, row.scope, row.allowed_use];
  }, [...items('validity')].filter(row => withdrawnNow.get(namespace, row.record_id) === undefined));
  write('research', 'research', row => [namespace, row.research_id, row.question_id, row.version, row.recorded_at]);
  write('research_links', 'research_links', row => [namespace, row.research_id, row.position, row.role, row.ref_id, row.version, row.about, row.says,
    row.test_id, row.after_id, row.recorded_at]);
  write('research_reopenings', 'research_reopenings', row => [namespace, row.research_id, row.position, row.claim_id, row.record_id, row.version, row.recorded_at]);
  write('entities', 'entities', row => [namespace, row.entity_id, row.class, row.merged_into, row.recorded_at]);
  write('entity_names', 'entity_names', row => [namespace, row.entity_id, folded(row.name), row.name, row.recorded_at]);
  write('entity_exclusions', 'entity_exclusions', row => [namespace, row.entity_id, row.record_id, row.recorded_at]);
  checkLinks(db, namespace);
  // Every source has a revision, from when it was written down.
  if (holds('SELECT 1 FROM sources s WHERE NOT EXISTS (SELECT 1 FROM source_revisions WHERE namespace=s.namespace AND source_id=s.id)')) throw disagree();
  // Every part has been read: only now is there something to ask the person.
  check.finish();
  for (const table of Object.keys(WORK)) db.exec(`DROP TABLE ${work(table as keyof typeof WORK)}`);
  index(db, namespace);
  return {set_id: manifest.set_id, restored: manifest.sections.notes, history: historyKept, claims: claimed.length};
}

// Both search indexes, from the notes as they stay. That of `find` is filled row by row: `relevance.rebuild` brings every
// text to memory at once, so it only made the empty table, before there was any note.
function index(db: DatabaseSync, namespace: string) {
  fts.rebuild(db, namespace);
  const table = relevance.indexTable(db, namespace)!;
  const rule = claims.hiddenRow(db);
  for (const row of db.prepare(`SELECT rowid AS key, id, source_ref, text FROM records WHERE namespace=? AND text IS NOT NULL AND NOT ${rule.sql}`)
    .iterate(namespace, ...rule.bind(namespace))) {
    relevance.add(db, table, row.key as number, String(row.id), String(row.source_ref), String(row.text));
  }
  relevance.markSynced(db, namespace);
}
