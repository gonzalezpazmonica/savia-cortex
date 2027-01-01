// What the store answers without changing anything: search, find, a batch of reads, the history of a note and how a record is shown. `Store.reader(scope)`
// gives every entry of READS, so a new read is a function here and one more entry there.
//
// The lookup of `get` is still in src/store.ts: tests/mcp_get.test.ts reads it there. Its reply is `shown`.
import type { DatabaseSync } from 'node:sqlite';
import { noteRows, notAgenda, readAgenda, waitingFor } from './agenda.ts';
import * as claims from './claims.ts';
import { work } from './context.ts';
import { LINKED_TO_EARLIER, NONE_DECLARED, type Link } from './dependencies.ts';
import { CortexError } from './errors.ts';
import * as explanation from './explain.ts';
import * as fts from './fts.ts';
import * as history from './history.ts';
import { type Budget, spend, type Tally } from './mcp_budget.ts';
import { MAX_NAMED, NOTICE, type Waiting } from './pending.ts';
import * as names from './names.ts';
import { atStep, meter, parseRead, readCursor, type ReadStep, writeCursor } from './read_batch.ts';
import * as relevance from './relevance.ts';
import { readResearch } from './research.ts';
import * as review from './review.ts';
import { bounded, type Dict, fieldColumns, integer, type LabelFilter, labelFilter, labelsFrom, object, type RecordRow, restoreMark } from './schema.ts';
import { readSources } from './sources.ts';
import { isIntention } from './agenda.ts';
import * as validity from './validity.ts';
import type { Use } from './uses.ts';

// Per namespace, how far its relevance index has been compared with the records, and at which data_version.
export type Compared = Map<string, {version: number; after: bigint | null; done: boolean}>;

export type ReadContext = {
  db: DatabaseSync;
  namespace: string;
  readOnly: boolean;
  compared: Compared;
  // SC-036: where a note holds and what for, without the words that are withdrawn texts.
  validityOf: (id: string) => validity.Validity;
  // The ids the ledger hides in this database (SC-014 rule 8). Every read of records has to leave them out.
  hiddenByLedger: () => Set<string>;
  // The notes known as withdrawn, with every one they replaced, although this database may still hold their text.
  gone: () => Set<string>;
  // Whether a text is one that was withdrawn, for a text that is not that of a note (SC-014 rule 5).
  repeats: (text: string) => boolean;
  // Whether a text is, or holds within it, one that was withdrawn (SC-032: a name).
  holdsWithdrawn: (text: string) => boolean;
  // Tells the operator of replaced texts that were not given because they were withdrawn.
  warnWithheld: (ids: string[]) => void;
  // The contradictions that wait in the tidy tray. Asked for at most once for each reply.
  contradictions: () => Waiting[];
  // For a read that has to bring its index into step first.
  transaction: <T>(apply: () => T) => T;
  // The instant of a read, in milliseconds since the epoch.
  clock: () => number;
  // SC-031: how many times each note was delivered on this machine, by identifier. Absent: the order without it.
  uses?: () => Map<string, Use>;
};

// SC-031: among hits that a search ranks the same, the most delivered goes first; with the same count, the order they
// had. It only moves them among themselves: which ones are given was settled before.
function mostUsed<T extends Record<string, unknown>>({uses}: ReadContext, hits: T[], rank: (hit: T) => number): T[] {
  const counts = hits.length > 1 ? uses?.() : undefined;
  if (!counts?.size) return hits;
  const times = (hit: T) => counts.get(String(hit.record_id))?.times ?? 0;
  return hits.toSorted((a, b) => rank(a) - rank(b) || times(b) - times(a));
}

// How a record is shown to any reader: a row the visibility rule hides (claims.hiddenRow, selected as
// `hidden`) is shown as withdrawn, without its text, whether or not the withdrawal has been settled.
// A row already stored as withdrawn is left as stored: export re-validates it and fails closed if its
// text survived, while `get` never serves text of a hidden row.
export function redact<Row extends Pick<RecordRow, 'version' | 'text' | 'withdrawn_at'>>(row: Row & {hidden: number}, keepStored = false) {
  const {hidden, ...record} = row;
  if (hidden && record.version === 1) return {...record, version: 2, text: null, withdrawn_at: new Date().toISOString()};
  return hidden && !keepStored ? {...record, text: null} : record;
}

// Which note is in force, the one rule of every read here: neither retired nor replaced by a correction, nor set
// aside (SC-017), not derived from one that is, nor named by a ledger newer than the database; nor resting on a condition that is not met (SC-007 annex A7),
// nor the text of an intention, which is not a fact (SC-027). As a SQL condition over a `records` row; `bind` gives its
// parameters. A text that was replaced is history, never current.
export function currentNotes(db: DatabaseSync, namespace: string, named: ReadonlySet<string>,
  {lapsed}: Pick<Conditions, 'lapsed'> = claims.conditions(db, namespace, named)) {
  const kept = keptNotes(db, namespace, named);
  const facts = notAgenda(db, namespace);
  const waits = lapsed.size === 0 ? {sql: '', bind: []} : {sql: ' AND id NOT IN (SELECT value FROM json_each(?))', bind: [JSON.stringify([...lapsed.keys()])]};
  return {sql: `(${kept.sql}${facts.sql}${waits.sql})`, bind: [...kept.bind, ...facts.bind, ...waits.bind]};
}

// The same without the last two: the notes that have not left, in force or not. For a note asked for by its own
// identifier, which whoever withdraws or corrects it has to be able to read, and for whoever looks for a text that is
// still kept. Never to give one as current.
export function keptNotes(db: DatabaseSync, namespace: string, named: ReadonlySet<string>) {
  const rule = claims.hiddenRow(db, named);
  return {sql: `(version=1 AND text IS NOT NULL AND NOT ${rule.sql})`, bind: rule.bind(namespace)};
}

type Conditions = ReturnType<typeof claims.conditions>;

// What a read looks at in more than one query comes from one snapshot, its own or that of whoever called it.
function inSnapshot<T>(db: DatabaseSync, read: () => T): T {
  if (db.isTransaction) return read();
  db.exec('BEGIN');
  try { return read(); } finally { db.exec('COMMIT'); }
}

// The reply of `get`. The MCP server publishes a closed schema of it, and its consumers count on these very fields
// (docs/contracts/consumers.md, P25): those of annex A4 are given by `Store.note` and by `cortex read`.
// A note set aside (SC-017) has no text and no withdrawal date: the closed schema has no other way to say it.
export function shown(row: Omit<RecordRow, 'kind' | 'project' | 'entered_via' | 'principal'> & {hidden: number; aside?: number}) {
  const {aside, ...held} = row;
  const record = redact(held);
  if (aside && !held.hidden) record.text = null;
  return {record_id: record.id, version: record.version, source_ref: record.source_ref, observed_at: record.observed_at,
    recorded_at: record.recorded_at, text: record.text, withdrawn_at: record.withdrawn_at};
}

// SC-019 annex A1: the mark of each note that is in a pending contradiction, or of each of those of `given`. Both notes of
// a card have to be in force: with one retired, replaced or set aside there is nothing to say, although the card is still
// in the tray. Every read that marks takes it from here, so that all say the same.
export type Conflict = typeof NOTICE & {proposal_ids: string[]};
export function conflictsOf({db, namespace, hiddenByLedger, contradictions}: ReadContext, given?: ReadonlySet<string>): Map<string, Conflict> {
  const touching = contradictions().filter(card => !given || card.record_ids.some(id => given.has(id)));
  if (touching.length === 0) return new Map();
  const current = currentNotes(db, namespace, hiddenByLedger());
  const inForce = new Set(db.prepare(`SELECT id FROM records WHERE namespace=? AND id IN (SELECT value FROM json_each(?)) AND ${current.sql}`)
    .all(namespace, JSON.stringify(touching.flatMap(card => card.record_ids)), ...current.bind).map(row => String(row.id)));
  const standing = touching.filter(card => card.record_ids.every(id => inForce.has(id)));
  return new Map([...Map.groupBy(standing.flatMap(card => card.record_ids.map(id => ({id, card: card.proposal_id}))), found => found.id)]
    .map(([id, cards]) => [id, {...NOTICE, proposal_ids: cards.slice(0, MAX_NAMED).map(found => found.card)}]));
}

// It adds no hit and moves none.
function withContradictions(context: ReadContext, hits: Array<Record<string, unknown>>) {
  if (hits.length === 0) return hits;
  const marks = conflictsOf(context, new Set(hits.map(hit => String(hit.record_id))));
  return marks.size === 0 ? hits : hits.map(hit => {
    const conflict = marks.get(String(hit.record_id));
    return conflict ? {...hit, conflict} : hit;
  });
}

function search(context: ReadContext, data: Dict, budget?: Budget) {
  return inSnapshot(context.db, () => searchInSnapshot(context, data, budget));
}

function searchInSnapshot(context: ReadContext, data: Dict, budget?: Budget) {
  const {db, namespace, hiddenByLedger} = context;
  const query = bounded(data.query, 1024);
  const limit = integer(data.limit, 1, 50);
  const filter = labelFilter(db, labelsFrom(data));
  // Without an index (a read-only base written before indexes) the namespace is scanned
  // with main's rule: a complete answer, the same path as queries under 3 characters.
  const table = fts.indexTable(db, namespace);
  // The index proposes candidates only; main's rule decides on the canonical row.
  const candidates = table && fts.indexable(query) ?
    `rowid IN (SELECT rowid FROM ${table} WHERE ${table} MATCH ?) AND` : '';
  const params = table && fts.indexable(query) ? [fts.phrase(query)] : [];
  const started = performance.now();
  if (budget) {
    // Rows the search would examine, counted up to cap+1 so the count itself is bounded.
    const examined = db.prepare(table && fts.indexable(query) ?
      `SELECT count(*) AS n FROM (SELECT rowid FROM ${table} WHERE ${table} MATCH ? LIMIT ?)` :
      'SELECT count(*) AS n FROM (SELECT 1 FROM records WHERE namespace=? LIMIT ?)')
      .get(...(table && fts.indexable(query) ? params : [namespace]), budget.workCap + 1);
    if (Number(examined?.n) > budget.workCap) throw new CortexError('WORK_CAP_EXCEEDED');
  }
  const current = currentNotes(db, namespace, hiddenByLedger());
  const mark = review.marker(context);
  // With candidates the rows are reached by rowid: `+` keeps SQLite from walking the whole
  // namespace through the primary key and testing each row against the candidates.
  const rows = db.prepare(`
    SELECT id AS record_id, version, source_ref, observed_at FROM records
    WHERE ${candidates} ${candidates ? '+' : ''}namespace=? AND instr(lower(text),lower(?))>0${filter.sql} AND ${current.sql}
    ORDER BY recorded_at DESC, id ASC LIMIT ?
  `).all(...params, namespace, query, ...filter.bind, ...current.bind, limit + 1);
  // Uses order first: a mark is of a copy of its hit, and it moves none.
  const hits = withContradictions(context, mostUsed(context, rows.slice(0, limit), () => 0));
  // A running statement cannot be interrupted, nor a wait for the tray, so a late answer is dropped whole, never returned.
  if (budget && performance.now() - started > budget.deadlineMs) throw new CortexError('DEADLINE_EXCEEDED');
  // Literal text ranks no hit above another. The mark of a date is of a copy of the hit, and it moves none.
  return {hits: hits.map(row => ({...row, ...mark(row.record_id)})), truncated: rows.length > limit};
}

// SC-009: relevance search. It answers only from an index in step with the canonical tables,
// read in one snapshot; it never falls back to literal matching.
// The deadline covers the whole call and the work cap counts every record matching any term,
// before the floor. Past either one the call fails: never a partial list.
function find(context: ReadContext, data: Dict, budget?: Budget) {
  const {db, namespace, readOnly, transaction} = context;
  const query = bounded(data.query, 1024);
  const limit = integer(data.limit, 1, 50);
  const filter = labelsFrom(data);
  const started = performance.now();
  const inTime = () => {
    if (budget && performance.now() - started > budget.deadlineMs) throw new CortexError('DEADLINE_EXCEEDED');
  };
  // Terms are checked first: a bad query is refused before any store read.
  const words = relevance.queryTerms(query);
  if (words.searched.length > relevance.RULES.maxTerms) throw new CortexError('INVALID_INPUT');
  if (!readOnly && !relevance.syncedTable(db, namespace)) {
    transaction(() => relevance.ensure(db, namespace));
  }
  const tally = budget && {left: budget.workCap};
  let answer = findInReadSnapshot(context, words, filter, limit, inTime, tally);
  // The index does not match the records: a writable store rebuilds it, a reader cannot answer.
  if (answer === undefined && !readOnly) {
    transaction(() => relevance.rebuild(db, namespace));
    answer = findInReadSnapshot(context, words, filter, limit, inTime, tally);
  }
  if (answer === undefined) throw new CortexError('UNAVAILABLE');
  inTime();
  return answer;
}

function findInReadSnapshot(context: ReadContext, words: {searched: string[]; ignored: string[]}, filter: LabelFilter, limit: number,
  inTime: () => void, tally?: Tally) {
  context.db.exec('BEGIN');
  try {
    return findInSnapshot(context, words, filter, limit, inTime, tally);
  } finally {
    context.db.exec('COMMIT');
  }
}

// Compared once per state of the file: `data_version` moves with every commit of another
// connection, and this connection writes the index only together with the records.
function indexMatches({db, namespace, compared}: ReadContext, table: string, inTime: () => void): boolean {
  const version = Number(db.prepare('PRAGMA data_version').get()!.data_version);
  let progress = compared.get(namespace);
  if (progress?.version !== version) {
    progress = {version, after: null, done: false};
    compared.set(namespace, progress);
  }
  if (progress.done) return true;
  if (!relevance.faithful(db, table, namespace, inTime, progress)) {
    compared.delete(namespace);
    return false;
  }
  progress.done = true;
  return true;
}

// Undefined when the index does not match the records.
function findInSnapshot(context: ReadContext, words: {searched: string[]; ignored: string[]}, filter: LabelFilter, limit: number,
  inTime: () => void, tally?: Tally) {
  const {db, namespace, hiddenByLedger} = context;
  const table = relevance.syncedTable(db, namespace);
  if (!table && db.prepare('SELECT 1 FROM records WHERE namespace=? LIMIT 1').get(namespace)) {
    throw new CortexError('UNAVAILABLE');
  }
  if (table && !indexMatches(context, table, inTime)) return undefined;
  const required = relevance.requiredMatches(words.searched.length);
  const scores = new Map<Record<string, unknown>, number>();
  const answer = (hits: Array<Record<string, unknown>>) => ({
    outcome: words.searched.length === 0 ? 'no_searchable_terms' : hits.length > 0 ? 'matches' : 'nothing_relevant',
    terms: words.searched, ignored_terms: words.ignored, required_matches: required,
    hits: withContradictions(context, mostUsed(context, hits.slice(0, limit), hit => scores.get(hit)!)), truncated: hits.length > limit,
  });
  if (!table || words.searched.length === 0) return answer([]);
  const anyTerm = words.searched.map(relevance.expression).join(' OR ');
  if (tally) {
    // Counted up to one past what is left, so the count itself is bounded.
    const examined = db.prepare(`SELECT count(*) AS n FROM (SELECT rowid FROM ${table} WHERE ${table} MATCH ? LIMIT ?)`)
      .get(anyTerm, tally.left + 1);
    spend(tally, Number(examined?.n));
    inTime();
  }
  const matched = relevance.matches(db, table, words.searched, inTime);
  inTime();
  // SC-014 rule 8: the index of a database older than its ledger still holds what was withdrawn. It is
  // taken out before the floor, so that it does not count for its document either. So are the notes whose condition is
  // not met (SC-007 annex A7), which the index always holds.
  const named = hiddenByLedger();
  const conditions = claims.conditions(db, namespace, named);
  const away = [...named, ...conditions.lapsed.keys()];
  if (away.length > 0) {
    for (const row of db.prepare(`SELECT rowid AS key FROM records WHERE namespace=?
      AND id IN (SELECT value FROM json_each(?))`).all(namespace, JSON.stringify(away))) {
      matched.delete(Number(row.key));
    }
    inTime();
  }
  // Nor do the notes of the agenda (SC-027), which are not facts.
  for (const key of noteRows(db, namespace)) matched.delete(key);
  // Nor do the notes that the filter leaves out. The statistics of the ranking stay those of the whole namespace, so
  // the ones that remain keep the order they have without it.
  const labels = labelFilter(db, filter);
  if (labels.sql !== '') {
    const kept = new Set(db.prepare(`SELECT rowid AS key FROM records WHERE rowid IN (SELECT value FROM json_each(?))${labels.sql}`)
      .all(JSON.stringify([...matched.keys()]), ...labels.bind).map(row => Number(row.key)));
    for (const key of matched.keys()) if (!kept.has(key)) matched.delete(key);
    inTime();
  }
  const documents = new Map(db.prepare(`SELECT rowid AS key, source_ref FROM records
    WHERE rowid IN (SELECT rowid FROM ${table} WHERE ${table} MATCH ?)`).all(anyTerm)
    .map(row => [Number(row.key), String(row.source_ref)]));
  const relevant = relevance.aboveFloor(matched, documents, required);
  inTime();
  if (relevant.size === 0) return answer([]);
  // What the ledger names, what waits for a condition and the notes of the agenda were taken out of `matched` above.
  const current = currentNotes(db, namespace, new Set(), conditions);
  const {titleWeight, bodyWeight} = relevance.RULES;
  const ranked = db.prepare(`
    WITH matched AS MATERIALIZED (
      SELECT rowid AS key, record_id, bm25(${table}, ${titleWeight}, ${bodyWeight}) AS score
      FROM ${table} WHERE ${table} MATCH ?
    )
    SELECT m.key, m.record_id AS indexed_id, id AS record_id, version, source_ref, observed_at, ${current.sql} AS served, m.score
    FROM matched m LEFT JOIN records ON records.rowid=m.key AND namespace=?
    ORDER BY m.score, recorded_at DESC, id ASC
  `).iterate(anyTerm, ...current.bind, namespace);
  const hits: Array<Record<string, unknown>> = [];
  const mark = review.marker(context);
  for (const {key, indexed_id, served, score, ...hit} of ranked) {
    inTime();
    const terms = relevant.get(Number(key));
    if (!terms) continue;
    // Every hit is the canonical row of what was indexed, and current: otherwise the index diverged.
    if (hit.record_id !== indexed_id || !served) throw new CortexError('UNAVAILABLE');
    const given = {...hit, ...mark(hit.record_id), matched_terms: terms};
    scores.set(given, Number(score));
    hits.push(given);
    if (hits.length > limit) break;
  }
  return answer(hits);
}

// The fields of a current note, as `get` and `list` give them; `text` only when asked.
const noteColumns = (db: DatabaseSync) => `id AS record_id, version, source_ref, observed_at, recorded_at, ${fieldColumns(db).all}`;
type Take = ReturnType<typeof meter>;
type Current = ReturnType<typeof currentNotes>;

// SC-008 annex A5: of a note in force, which ones it replaced and how many old versions are left of it; of one that is
// not, whether it was replaced or withdrawn, why, by which door, when, what replaced it and which note is in force at the
// end of that, or null when none is. Never a text.
// One that is kept and whose condition is not met has its text, under a status of its own that says what is missing.
function getStep(context: ReadContext, {lapsed}: Conditions, asked: string[], take: Take, step: number) {
  const {db, namespace} = context;
  const named = context.hiddenByLedger();
  const kept = keptNotes(db, namespace, named);
  const note = db.prepare(`SELECT ${noteColumns(db)}, text FROM records WHERE namespace=? AND id=? AND ${kept.sql}`);
  // Asked by (namespace, id): a note of another namespace and one that does not exist are the same answer.
  const held = db.prepare('SELECT id, version, withdrawn_at FROM records WHERE namespace=? AND id=?');
  type Held = Pick<RecordRow, 'id' | 'version' | 'withdrawn_at'>;
  const left = history.departures(db, namespace, context.gone(), named);
  const aside = new Map(claims.setAside(db, namespace).map(row => [row.id, row]));
  const derived = claims.hasClaims(db) ? claims.derivedFromWithdrawn(db, namespace) : new Set<string>();
  const mark = review.marker(context);
  return asked.map(id => {
    const row = note.get(namespace, id, ...kept.bind);
    if (row) {
      const fallen = lapsed.get(id);
      const {record_id, ...fields} = row;
      const before = history.replacedBy(db, namespace, [id]);
      return take(step, {record_id, status: fallen ? 'condition_not_met' : 'current', ...fields, ...context.validityOf(id), ...mark(id), replaces: history.replacedDirectly(db, namespace, id),
        earlier_versions: before.filter(old => left(held.get(namespace, old) as Held).at(-1)?.how === 'replaced').length,
        ...(fallen && {conditions_not_met: explanation.missing(context, named, fallen)})});
    }
    const gone = held.get(namespace, id) as Held | undefined;
    if (!gone) return take(step, {record_id: id, status: 'not_found'});
    const ways = left(gone);
    const set = aside.get(id);
    if (ways.length === 0 && set && gone.version === 1 && !derived.has(id)) {
      return take(step, {record_id: id, status: 'set_aside', via: set.via, at: set.at});
    }
    // Left out by the rule of what is current, whatever else is known of it.
    const {how, reason_code, via, at} = ways.at(-1) ?? {how: 'withdrawn', reason_code: null, via: 'unknown', at: null};
    const last = history.lastOf(db, namespace, id);
    return take(step, {record_id: id, status: how, reason_code, via, at, replaced_by: ways[0]?.replaced_by ?? null,
      // One that would be given here as `current`.
      current: last !== id && !lapsed.has(last) && note.get(namespace, last, ...kept.bind) ? last : null});
  });
}

function listStep(context: ReadContext, current: Current, asked: Extract<ReadStep, {op: 'list'}>,
  take: Take, step: number) {
  const {db, namespace} = context;
  const listing = {namespace, source_ref: asked.source_ref, kind: asked.kind, project: asked.project, mark: restoreMark(db) ?? ''};
  let after = 0;
  if (asked.cursor !== undefined) {
    const anchor = readCursor(listing, asked.cursor);
    // The database was swapped for another copy if the note is no longer where the cursor left it.
    if (db.prepare('SELECT id FROM records WHERE rowid=? AND namespace=?').get(anchor.position, namespace)?.id !== anchor.id) {
      throw new CortexError('STALE_CURSOR');
    }
    after = anchor.position;
  }
  const filter = labelFilter(db, asked);
  if (asked.source_ref !== undefined) {
    filter.sql += ' AND source_ref=?';
    filter.bind.push(asked.source_ref);
  }
  const total = Number(db.prepare(`SELECT count(*) AS n FROM records WHERE namespace=?${filter.sql} AND ${current.sql}`)
    .get(namespace, ...filter.bind, ...current.bind)!.n);
  // `+` keeps SQLite on the order in which the notes were saved, instead of walking the primary key and sorting.
  const rows = db.prepare(`SELECT rowid AS position, ${noteColumns(db)}${asked.text ? ', text' : ''} FROM records
    WHERE +namespace=?${filter.sql} AND rowid>? AND ${current.sql} ORDER BY rowid LIMIT ?`)
    .all(namespace, ...filter.bind, after, ...current.bind, asked.limit + 1);
  const page = rows.slice(0, asked.limit);
  const last = page.at(-1);
  const next_cursor = rows.length > asked.limit ?
    writeCursor(listing, {position: Number(last!.position), id: String(last!.record_id)}) : null;
  take(step, {op: 'list', total, next_cursor, records: []});
  const mark = review.marker(context);
  return {op: 'list', total, next_cursor, records: page.map(({position, ...note}) => take(step, {...note, ...mark(note.record_id)}))};
}

// The hits of `search` and `find` with their kind and project, and their text when asked.
function withNote({db, namespace}: ReadContext, current: Current, hits: Array<Record<string, unknown>>, text: boolean,
  take: Take, step: number) {
  const read = db.prepare(`SELECT ${fieldColumns(db).labels}${text ? ', text' : ''} FROM records
    WHERE namespace=? AND id=? AND ${current.sql}`);
  return hits.map(hit => take(step, {...hit, ...read.get(namespace, String(hit.record_id), ...current.bind)!}));
}

// SC-010 annex A2, docs/contracts/read-v1.md: several steps of one snapshot of the database. The whole request
// is answered or none of it. It writes nothing, so `find` needs an index that is in step.
function batch(context: ReadContext, data: Dict) {
  const steps = parseRead(data);
  const {db, namespace} = context;
  const take = meter();
  db.exec('BEGIN');
  try {
    // Read once, so that every step leaves out the same notes.
    const named = context.hiddenByLedger();
    const snapshot: ReadContext = {...context, hiddenByLedger: () => named};
    const conditions = claims.conditions(db, namespace, named);
    const current = currentNotes(db, namespace, named, conditions);
    return {schema_version: 1, steps: steps.map((step, index) => atStep(index, () => {
      switch (step.op) {
        case 'get':
          take(index, {op: step.op, records: []});
          return {op: step.op, records: getStep(snapshot, conditions, step.record_ids, take, index)};
        case 'list':
          return listStep(snapshot, current, step, take, index);
        case 'search': {
          const found = search(snapshot, step);
          take(index, {op: step.op, ...found, hits: []});
          return {op: step.op, ...found, hits: withNote(snapshot, current, found.hits, step.text, take, index)};
        }
        case 'find': {
          const words = relevance.queryTerms(step.query);
          if (words.searched.length > relevance.RULES.maxTerms) throw new CortexError('INVALID_INPUT');
          const found = findInSnapshot(snapshot, words, step, step.limit, () => {});
          if (found === undefined) throw new CortexError('UNAVAILABLE');
          take(index, {op: step.op, ...found, hits: []});
          return {op: step.op, ...found, hits: withNote(snapshot, current, found.hits, step.text, take, index)};
        }
      }
    }))};
  } finally {
    db.exec('COMMIT');
  }
}

// The one read that gives a replaced text: the versions of a note, from the oldest to the one in force. At most
// HISTORY_PAGE at a time, so that any page fits in the 8 MiB of a reply; `next` is the `skip` of the next one, null at the end.
// The last version of a note whose condition is not met says so instead of `current`, and has its text.
export type ShownVersion = Omit<history.Version, 'state'> & {state: history.Version['state'] | 'condition_not_met'};
export const HISTORY_PAGE = 20;
function versions(context: ReadContext, data: Dict) {
  const {db, namespace} = context;
  if (Object.keys(data).some(key => key !== 'namespace' && key !== 'record_id' && key !== 'skip')) throw new CortexError('INVALID_INPUT');
  const id = bounded(data.record_id, 128);
  const skip = data.skip === undefined ? 0 : integer(data.skip, 0, Number.MAX_SAFE_INTEGER);
  db.exec('BEGIN');
  try {
    const named = context.hiddenByLedger();
    const kept = keptNotes(db, namespace, named);
    const live = db.prepare(`SELECT text FROM records WHERE namespace=? AND id=? AND ${kept.sql}`);
    const {lapsed} = claims.conditions(db, namespace, named);
    const {total, versions, withheld} = history.versions(db, namespace, id, [skip, skip + HISTORY_PAGE], context.gone(), named,
      fieldColumns(db).all, name => (live.get(namespace, name, ...kept.bind)?.text ?? null) as string | null, claims.setAsideIds(db, namespace));
    context.warnWithheld(withheld);
    // The last version is not called current while what it rests on is not met.
    const said = versions.map((version): ShownVersion => version.state === 'current' && lapsed.has(version.record_id) ?
      {...version, state: 'condition_not_met' as const} : version);
    return {total, versions: said, next: skip + HISTORY_PAGE < total ? skip + HISTORY_PAGE : null};
  } finally {
    db.exec('COMMIT');
  }
}

// SC-017: the notes set aside, asked for by name, with their text and when. Not a read of use. Never the text of one
// that is withdrawn or that the ledger hides.
export const ASIDE_PAGE = 50;
function asideNotes(context: ReadContext, data: Dict) {
  const {db, namespace} = context;
  if (Object.keys(data).some(key => key !== 'namespace' && key !== 'skip')) throw new CortexError('INVALID_INPUT');
  const skip = data.skip === undefined ? 0 : integer(data.skip, 0, Number.MAX_SAFE_INTEGER);
  db.exec('BEGIN');
  try {
    const own = claims.setAside(db, namespace).filter(row => row.id === row.root);
    if (own.length === 0) return {total: 0, notes: [], next: null};
    const rule = claims.hiddenRow(db, context.hiddenByLedger(), true);
    const read = db.prepare(`SELECT ${noteColumns(db)}, text FROM records WHERE namespace=? AND id=? AND NOT ${rule.sql}`);
    const held = own.flatMap(({id, at, via}) => {
      const row = read.get(namespace, id, ...rule.bind(namespace));
      return row ? [{...row, set_aside_at: at, via}] : [];
    });
    return {total: held.length, notes: held.slice(skip, skip + ASIDE_PAGE),
      next: skip + ASIDE_PAGE < held.length ? skip + ASIDE_PAGE : null};
  } finally {
    db.exec('COMMIT');
  }
}

// SC-007 annex A7: what a note or a claim rests on and what rests on it, by its identifier, also when it left: then only
// what rests on it. Nothing of what left is on either side but the identifier of a condition. Never a text.
function depends(context: ReadContext, data: Dict) {
  const {db, namespace} = context;
  if (Object.keys(data).some(key => key !== 'namespace' && key !== 'id')) throw new CortexError('INVALID_INPUT');
  const id = bounded(data.id, 128);
  return inSnapshot(db, () => {
    const named = context.hiddenByLedger();
    const judged = claims.conditions(db, namespace, named);
    const kept = keptNotes(db, namespace, named);
    const here = db.prepare(`SELECT 1 FROM records WHERE namespace=? AND id=? AND ${kept.sql}`);
    const inForce = (name: string) => here.get(namespace, name, ...kept.bind) !== undefined;
    const how = explanation.departure(context, named);
    // The note at the end of the corrections of one that was replaced, if it has not left too.
    const last = (name: string) => {
      const end = history.lastOf(db, namespace, name);
      return end !== name && inForce(end) ? end : null;
    };
    const note = db.prepare('SELECT 1 FROM records WHERE namespace=? AND id=?').get(namespace, id) !== undefined;
    // Asked by (namespace, id): one of another namespace and one that does not exist are the same answer.
    if (!note && !(claims.hasClaims(db) && claims.claimRow(db, namespace, id))) throw new CortexError('NOT_FOUND');
    const left = note && !inForce(id);
    const status = left ? how(id) : judged.lapsed.has(id) ? 'condition_not_met' : 'conditions_met';
    const conditions = judged.links.filter(link => link.dependent_id === id).map(link => {
      const reason = judged.reason(link);
      return {condition_id: link.condition_id, kind: judged.claims.has(link.condition_id) ? 'claim' : 'note', version: link.condition_version,
        group: link.group_id, recorded_at: link.recorded_at,
        reason: reason === null ? null : explanation.missing(context, named, [{...link, reason}])[0].reason,
        current: reason === 'left' ? last(link.condition_id) : null};
    });
    const dependent = (link: Link) => ({id: link.dependent_id, kind: judged.claims.has(link.dependent_id) ? 'claim' : 'note', group: link.group_id});
    const dependents = judged.links.filter(link => link.condition_id === id)
      .map(link => ({...dependent(link), met: !judged.lapsed.has(link.dependent_id)}));
    // Linked with a version that this note replaced.
    const before = new Set(history.replacedBy(db, namespace, [id]));
    const waiting = judged.links.filter(link => before.has(link.condition_id) && link.dependent_id !== id)
      .map(link => ({...dependent(link), condition_id: link.condition_id}));
    return {id, kind: note ? 'note' : 'claim', status, current: left ? last(id) : null, conditions, dependents,
      ...(judged.lapsed.has(id) && {conditions_not_met: explanation.missing(context, named, judged.lapsed.get(id)!)}),
      ...(waiting.length > 0 && {waiting}),
      ...(dependents.length === 0 && {detail: `${waiting.length > 0 ? LINKED_TO_EARLIER : NONE_DECLARED}. Links do not travel in an exported copy, except in one of export-set`})};
  });
}

// `cortex import` asks which notes have left, and one whose condition is not met has not. `list` and `show` name and
// count the ones in force.
const sourceRule = (op: unknown): typeof keptNotes => op === 'import' || op === 'resting' ? keptNotes : currentNotes;

// What has left, by a withdrawal or a correction, of the notes whose `source_ref` starts with `source_prefix`, without
// any text, and the retirements of the namespace whose key starts with `key_prefix`, of any origin. `cortex import`
// needs both to tell what it retired itself from what the person withdrew. `not_current` counts the whole namespace, of any origin:
// it grows with every retirement.
function retired({db, namespace, hiddenByLedger}: ReadContext, data: Dict) {
  const source = bounded(data.source_prefix, 1024);
  const key = bounded(data.key_prefix, 128);
  db.exec('BEGIN');
  try {
    // One whose condition is not met has not left: the person did not withdraw it.
    const kept = keptNotes(db, namespace, hiddenByLedger());
    const records = db.prepare(`SELECT id AS record_id, source_ref FROM records
      WHERE namespace=? AND substr(source_ref,1,length(?))=? AND NOT ${kept.sql} ORDER BY rowid`)
      .all(namespace, source, source, ...kept.bind)
      .map(row => ({record_id: String(row.record_id), source_ref: String(row.source_ref)}));
    const retirements = db.prepare(`SELECT json_extract(response,'$.record_id') AS record_id, request_key FROM receipts
      WHERE namespace=? AND operation='revoke' AND substr(request_key,1,length(?))=?`).all(namespace, key, key)
      .map(row => ({record_id: String(row.record_id), request_key: String(row.request_key)}));
    const not_current = Number(db.prepare(`SELECT count(*) AS n FROM records WHERE namespace=? AND NOT ${kept.sql}`)
      .get(namespace, ...kept.bind)!.n);
    // Those notes that are kept and whose condition is not met, with their text: no list gives them, and the import holds them.
    const {lapsed: waiting} = claims.conditions(db, namespace, hiddenByLedger());
    const facts = notAgenda(db, namespace);
    const lapsed = db.prepare(`SELECT id, source_ref, text FROM records WHERE namespace=? AND substr(source_ref,1,length(?))=?
      AND ${kept.sql}${facts.sql} AND id IN (SELECT value FROM json_each(?)) ORDER BY rowid`)
      .all(namespace, source, source, ...kept.bind, ...facts.bind, JSON.stringify([...waiting.keys()]))
      .map(row => ({id: String(row.id), source_ref: String(row.source_ref), text: String(row.text)}));
    return {records, retirements, not_current, lapsed};
  } finally {
    db.exec('COMMIT');
  }
}

// SC-027: the intentions, and whether each one asks for attention now (src/agenda.ts).
const agenda = (context: ReadContext, data: Dict) => {
  const read = readAgenda(context, () => keptNotes(context.db, context.namespace, context.hiddenByLedger()), data);
  if (data.due === undefined) return read;
  // SC-034: what waits for attention says too which notes wait to be checked.
  const project = (data.due as Dict).project as string | undefined;
  return {...read, ...inSnapshot(context.db, () =>
    review.report(context, currentNotes(context.db, context.namespace, context.hiddenByLedger()), project))};
};

// The notes of the intentions that are due now, for the context of a project (SC-013 annex A2): those that `due` says, so
// neither one that was put off nor one whose own condition is not met.
const dueNotes = (context: ReadContext, project: string): string[] =>
  waitingFor(context, keptNotes(context.db, context.namespace, context.hiddenByLedger()), project).items
    .filter(item => item.kind === 'due').map(item => item.record_id!);

// SC-028: the files of inquiries (src/research.ts).
const research = (context: ReadContext, data: Dict) => readResearch(context, () => {
  const named = context.hiddenByLedger();
  return {facts: currentNotes(context.db, context.namespace, named), asked: keptNotes(context.db, context.namespace, named)};
}, data);

// SC-036: whether a note can be used here and now, from the one `get` of a read (src/validity.ts). No text in the reply.
function usable(context: ReadContext, data: Dict): validity.Answer {
  const question = validity.questionFrom(data);
  const [step] = batch(context, {schema_version: 1, steps: [{op: 'get', record_ids: [question.record_id]}]}).steps;
  const note = (step as {records: validity.Held[]}).records[0]!;
  const resting = () => {
    const due = review.cameDue(context);
    return due.size > 0 && claims.conditions(context.db, context.namespace, context.hiddenByLedger(), false, due).lapsed.has(question.record_id);
  };
  return validity.answered(question, validity.reasonOf(question, note, isIntention(context.db, context.namespace, question.record_id), resting));
}

// SC-031: the notes in force of a project, or of all of the space, by reference and with their counts.
function usage(context: ReadContext, data: Dict) {
  const {db, namespace} = context;
  const filter = labelFilter(db, labelsFrom(data));
  return inSnapshot(db, () => {
    const current = currentNotes(db, namespace, context.hiddenByLedger());
    const counts = context.uses?.() ?? new Map<string, Use>();
    return db.prepare(`SELECT id AS record_id, source_ref FROM records WHERE +namespace=?${filter.sql} AND ${current.sql} ORDER BY rowid`)
      .all(namespace, ...filter.bind, ...current.bind).map(row => ({record_id: String(row.record_id), source_ref: String(row.source_ref),
        ...counts.get(String(row.record_id)) ?? {times: 0, last_day: null}}));
  });
}
// SC-032: «what do I know of X», and the names Cortex would propose (src/names.ts). Only from notes in use.
const inUse = ({db, namespace, hiddenByLedger}: ReadContext) => {
  const current = currentNotes(db, namespace, hiddenByLedger());
  return db.prepare(`SELECT id AS record_id, version, source_ref, observed_at, text FROM records WHERE namespace=? AND ${current.sql}
    ORDER BY recorded_at DESC, id`).all(namespace, ...current.bind) as names.Note[];
};
const about = (context: ReadContext, data: Dict) => inSnapshot(context.db, () =>
  names.about(context.db, context.namespace, inUse(context), bounded(data.name, names.MAX_NAME_BYTES), context.holdsWithdrawn));
const nameCandidates = (context: ReadContext) => inSnapshot(context.db, () =>
  ({candidates: names.candidates(context.db, context.namespace, inUse(context), context.holdsWithdrawn)}));
// Of one name, or of several in one reading of the notes.
const nameCount = (context: ReadContext, data: Dict) => inSnapshot(context.db, () => {
  const counts = names.countsOf(inUse(context), ((data.names ?? [data.name]) as unknown[]).map(names.nameFrom));
  return data.names === undefined ? {notes: counts[0]} : {counts};
});
// SC-034: the notes that wait to be checked (src/review.ts); with `all`, every one in force that has a date.
const reviews = (context: ReadContext, data: Dict) => inSnapshot(context.db, () => {
  if (Object.keys(data).some(key => !['namespace', 'all', 'project'].includes(key))) throw new CortexError('INVALID_INPUT');
  const items = review.waiting(context, currentNotes(context.db, context.namespace, context.hiddenByLedger()),
    {all: data.all === true, project: data.project === undefined ? undefined : bounded(data.project, 128)});
  return {schema_version: 1, total: items.length, items};
});

// Each one gets the input as an object of this namespace, and the budget if the caller has one.
export const READS = {
  search,
  find,
  batch,
  history: versions,
  set_aside: asideNotes,
  claims: explanation.list,
  explain: explanation.explain,
  depends,
  context: (context: ReadContext, data: Dict, budget?: Budget) => work(context, data, findInSnapshot, dueNotes, conflictsOf, budget),
  // SC-025: `list` and `show` of the registry of sources.
  sources: ({db, namespace, hiddenByLedger, gone}: ReadContext, data: Dict) => readSources(db, data,
    {namespace, current: () => sourceRule(data.op)(db, namespace, hiddenByLedger()), gone: () => new Set([...gone(), ...hiddenByLedger()])}),
  retired,
  agenda,
  research,
  usable,
  usage,
  about,
  name_candidates: nameCandidates,
  name_count: nameCount,
  review: reviews,
};

type Reads = typeof READS;
export type Reader = {[Name in keyof Reads]: (input: unknown, budget?: Budget) => ReturnType<Reads[Name]>};

export function reader(context: ReadContext): Reader {
  return Object.fromEntries(Object.entries(READS).map(([name, read]) => [name, (input: unknown, budget?: Budget) => {
    const data = object(input);
    if (data.namespace !== undefined && data.namespace !== context.namespace) throw new CortexError('UNAUTHORIZED');
    // A read of a database older than its ledger says so, whatever it answers.
    context.hiddenByLedger();
    let waiting: Waiting[] | undefined;
    return read({...context, contradictions: () => waiting ??= context.contradictions()}, data, budget);
  }])) as Reader;
}
