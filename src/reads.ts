// What the store answers without changing anything: search, find and how a record is shown. `Store.reader(scope)`
// gives every entry of READS, so a new read is a function here and one more entry there.
//
// The lookup of `get` is still in src/store.ts: tests/mcp_get.test.ts reads it there. Its reply is `shown`.
import type { DatabaseSync } from 'node:sqlite';
import * as claims from './claims.ts';
import { CortexError } from './errors.ts';
import * as fts from './fts.ts';
import type { Budget } from './mcp_budget.ts';
import * as relevance from './relevance.ts';
import { bounded, type Dict, integer, object, type RecordRow } from './schema.ts';

// Per namespace, how far its relevance index has been compared with the records, and at which data_version.
export type Compared = Map<string, {version: number; after: bigint | null; done: boolean}>;

export type ReadContext = {
  db: DatabaseSync;
  namespace: string;
  readOnly: boolean;
  compared: Compared;
  // The ids the ledger hides in this database (SC-014 rule 8). Every read of records has to leave them out.
  hiddenByLedger: () => Set<string>;
  // For a read that has to bring its index into step first.
  transaction: <T>(apply: () => T) => T;
};

// How a record is shown to any reader: a row the visibility rule hides (claims.hiddenRow, selected as
// `hidden`) is shown as withdrawn, without its text, whether or not the withdrawal has been settled.
// A row already stored as withdrawn is left as stored: export re-validates it and fails closed if its
// text survived, while `get` never serves text of a hidden row.
export function redact(row: RecordRow & {hidden: number}, keepStored = false): RecordRow {
  const {hidden, ...record} = row;
  if (hidden && record.version === 1) return {...record, version: 2, text: null, withdrawn_at: new Date().toISOString()};
  return hidden && !keepStored ? {...record, text: null} : record;
}

// The reply of `get`.
export function shown(row: RecordRow & {hidden: number}) {
  const record = redact(row);
  return {record_id: record.id, version: record.version, source_ref: record.source_ref, observed_at: record.observed_at,
    recorded_at: record.recorded_at, text: record.text, withdrawn_at: record.withdrawn_at};
}

function search({db, namespace, hiddenByLedger}: ReadContext, data: Dict, budget?: Budget) {
  const query = bounded(data.query, 1024);
  const limit = integer(data.limit, 1, 50);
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
  const rule = claims.hiddenRow(db, hiddenByLedger());
  // With candidates the rows are reached by rowid: `+` keeps SQLite from walking the whole
  // namespace through the primary key and testing each row against the candidates.
  const rows = db.prepare(`
    SELECT id AS record_id, version, source_ref, observed_at FROM records
    WHERE ${candidates} ${candidates ? '+' : ''}namespace=? AND text IS NOT NULL AND instr(lower(text),lower(?))>0 AND NOT ${rule.sql}
    ORDER BY recorded_at DESC, id ASC LIMIT ?
  `).all(...params, namespace, query, ...rule.bind(namespace), limit + 1);
  // A running statement cannot be interrupted, so a late answer is dropped whole, never returned.
  if (budget && performance.now() - started > budget.deadlineMs) throw new CortexError('DEADLINE_EXCEEDED');
  return {hits: rows.slice(0, limit), truncated: rows.length > limit};
}

// SC-009: relevance search. It answers only from an index in step with the canonical tables,
// read in one snapshot; it never falls back to literal matching.
// The deadline covers the whole call and the work cap counts every record matching any term,
// before the floor. Past either one the call fails: never a partial list.
function find(context: ReadContext, data: Dict, budget?: Budget) {
  const {db, namespace, readOnly, transaction} = context;
  const query = bounded(data.query, 1024);
  const limit = integer(data.limit, 1, 50);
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
  let answer = findInReadSnapshot(context, words, limit, inTime, budget?.workCap);
  // The index does not match the records: a writable store rebuilds it, a reader cannot answer.
  if (answer === undefined && !readOnly) {
    transaction(() => relevance.rebuild(db, namespace));
    answer = findInReadSnapshot(context, words, limit, inTime, budget?.workCap);
  }
  if (answer === undefined) throw new CortexError('UNAVAILABLE');
  inTime();
  return answer;
}

function findInReadSnapshot(context: ReadContext, words: {searched: string[]; ignored: string[]}, limit: number,
  inTime: () => void, workCap?: number) {
  context.db.exec('BEGIN');
  try {
    return findInSnapshot(context, words, limit, inTime, workCap);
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
function findInSnapshot(context: ReadContext, words: {searched: string[]; ignored: string[]}, limit: number,
  inTime: () => void, workCap?: number) {
  const {db, namespace, hiddenByLedger} = context;
  const table = relevance.syncedTable(db, namespace);
  if (!table && db.prepare('SELECT 1 FROM records WHERE namespace=? LIMIT 1').get(namespace)) {
    throw new CortexError('UNAVAILABLE');
  }
  if (table && !indexMatches(context, table, inTime)) return undefined;
  const required = relevance.requiredMatches(words.searched.length);
  const answer = (hits: Array<Record<string, unknown>>) => ({
    outcome: words.searched.length === 0 ? 'no_searchable_terms' : hits.length > 0 ? 'matches' : 'nothing_relevant',
    terms: words.searched, ignored_terms: words.ignored, required_matches: required,
    hits: hits.slice(0, limit), truncated: hits.length > limit,
  });
  if (!table || words.searched.length === 0) return answer([]);
  const anyTerm = words.searched.map(relevance.expression).join(' OR ');
  if (workCap !== undefined) {
    // Counted up to cap+1, so the count itself is bounded.
    const examined = db.prepare(`SELECT count(*) AS n FROM (SELECT rowid FROM ${table} WHERE ${table} MATCH ? LIMIT ?)`)
      .get(anyTerm, workCap + 1);
    if (Number(examined?.n) > workCap) throw new CortexError('WORK_CAP_EXCEEDED');
    inTime();
  }
  const matched = relevance.matches(db, table, words.searched, inTime);
  inTime();
  // SC-014 rule 8: the index of a database older than its ledger still holds what was withdrawn. It is
  // taken out before the floor, so that it does not count for its document either.
  const named = hiddenByLedger();
  if (named.size > 0) {
    for (const row of db.prepare(`SELECT rowid AS key FROM records WHERE namespace=?
      AND id IN (SELECT value FROM json_each(?))`).all(namespace, JSON.stringify([...named]))) {
      matched.delete(Number(row.key));
    }
    inTime();
  }
  const documents = new Map(db.prepare(`SELECT rowid AS key, source_ref FROM records
    WHERE rowid IN (SELECT rowid FROM ${table} WHERE ${table} MATCH ?)`).all(anyTerm)
    .map(row => [Number(row.key), String(row.source_ref)]));
  const relevant = relevance.aboveFloor(matched, documents, required);
  inTime();
  if (relevant.size === 0) return answer([]);
  const rule = claims.hiddenRow(db);
  const {titleWeight, bodyWeight} = relevance.RULES;
  const ranked = db.prepare(`
    WITH matched AS MATERIALIZED (
      SELECT rowid AS key, record_id, bm25(${table}, ${titleWeight}, ${bodyWeight}) AS score
      FROM ${table} WHERE ${table} MATCH ?
    )
    SELECT m.key, m.record_id AS indexed_id, id AS record_id, version, source_ref, observed_at, ${rule.sql} AS hidden
    FROM matched m LEFT JOIN records ON records.rowid=m.key AND namespace=?
    ORDER BY m.score, recorded_at DESC, id ASC
  `).iterate(anyTerm, ...rule.bind(namespace), namespace);
  const hits: Array<Record<string, unknown>> = [];
  for (const {key, indexed_id, hidden, ...hit} of ranked) {
    inTime();
    const terms = relevant.get(Number(key));
    if (!terms) continue;
    // Every hit is the canonical row of what was indexed, and visible: otherwise the index diverged.
    if (hit.record_id !== indexed_id || hidden) throw new CortexError('UNAVAILABLE');
    hits.push({...hit, matched_terms: terms});
    if (hits.length > limit) break;
  }
  return answer(hits);
}

// Each one gets the input as an object of this namespace, and the budget if the caller has one.
export const READS = {
  search,
  find,
};

type Reads = typeof READS;
export type Reader = {[Name in keyof Reads]: (input: unknown, budget?: Budget) => ReturnType<Reads[Name]>};

export function reader(context: ReadContext): Reader {
  return Object.fromEntries(Object.entries(READS).map(([name, read]) => [name, (input: unknown, budget?: Budget) => {
    const data = object(input);
    if (data.namespace !== undefined && data.namespace !== context.namespace) throw new CortexError('UNAUTHORIZED');
    // A read of a database older than its ledger says so, whatever it answers.
    context.hiddenByLedger();
    return read(context, data, budget);
  }])) as Reader;
}
