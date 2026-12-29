// SC-027: what is still to be done, and when it asks for attention (docs/contracts/agenda-v0.md). The text of an
// intention is an ordinary note; `agenda` points at it and holds its type, its conditions and its expiry, and
// `agenda_outcomes` how it was closed. Neither holds a text.
//
// Whether an intention is due, or has expired, is worked out here by comparing, on every read, and is never kept.
// Nothing here acts, starts anything or authorises anyone to.
import type { DatabaseSync } from 'node:sqlite';
import * as claims from './claims.ts';
import * as attention from './attention.ts';
import { CortexError } from './errors.ts';
import * as history from './history.ts';
import { ABANDON_CODES, type AbandonCode, AGENDA_TYPES, bounded, type Dict, fieldColumns, integer, object, type RecordRow, type Scope, timestamp } from './schema.ts';
import type { ReadContext } from './reads.ts';
import type { Store } from './store.ts';

export const AGENDA_WRITES = ['add', 'resolve', 'abandon', 'reopen', 'defer'] as const;
export const AGENDA_OPERATIONS = [...AGENDA_WRITES, 'list', 'show', 'due'] as const;
export type AgendaOperation = typeof AGENDA_OPERATIONS[number];
export const MAX_CONDITIONS = 16;
export const MAX_PAGE = 100;
const CLAIM_STATES = ['current', 'stale', 'abstain'] as const;
export const MATCHES = ['all', 'any'] as const;

export type Condition = {on: 'date'; at: string} | {on: 'note_changed'; record_id: string} |
  {on: 'note_added'; project: string; kind: string} | {on: 'claim_state'; claim_id: string; state: typeof CLAIM_STATES[number]};
type Result = 'due' | 'not_yet' | 'unknown';
type Attention = Result | 'expired' | 'none';
// The rule of which notes are served, as src/reads.ts gives it.
export type Rule = {sql: string; bind: string[]};

// ── What is written ────────────────────────────────────────────────────────

export type Entry = {type: typeof AGENDA_TYPES[number]; match: typeof MATCHES[number]; conditions: Condition[]; expires_at: string};
export type Closing = {agenda_id: string; key: string} & ({operation: 'resolve'; proof: string} |
  {operation: 'abandon'; code: AbandonCode} | {operation: 'reopen'} |
  // `seen` is what was asking when it was put off: it is worked out before the write and is not part of its input.
  {operation: 'defer'; of: attention.Of; until: string; seen?: string[] | null});
export type AgendaWrite = {operation: 'add'; note: Dict; entry: Entry} | Closing;

function closed(value: unknown, keys: string[]): Dict {
  const data = object(value);
  if (Object.keys(data).some(key => !keys.includes(key))) throw new CortexError('INVALID_INPUT');
  return data;
}

function oneOf<T extends string>(value: unknown, list: readonly T[]): T {
  const found = list.find(name => name === value);
  if (found === undefined) throw new CortexError('INVALID_INPUT');
  return found;
}

export function condition(value: unknown): Condition {
  switch (object(value).on) {
    case 'date': return {on: 'date', at: timestamp(closed(value, ['on', 'at']).at)};
    case 'note_changed': return {on: 'note_changed', record_id: bounded(closed(value, ['on', 'record_id']).record_id, 128)};
    case 'note_added': {
      const data = closed(value, ['on', 'project', 'kind']);
      return {on: 'note_added', project: bounded(data.project, 128), kind: bounded(data.kind, 128)};
    }
    case 'claim_state': {
      const data = closed(value, ['on', 'claim_id', 'state']);
      return {on: 'claim_state', claim_id: bounded(data.claim_id, 128), state: oneOf(data.state, CLAIM_STATES)};
    }
    default: throw new CortexError('INVALID_INPUT');
  }
}

// The input of a write, checked before the database is opened. The fields of the note are checked by the store, as
// those of `observe`.
export function parseWrite(scope: Scope, operation: typeof AGENDA_WRITES[number], input: unknown): AgendaWrite {
  const {namespace, ...data} = object(input);
  if (namespace !== undefined && namespace !== scope.namespace) throw new CortexError('UNAUTHORIZED');
  if (operation === 'add') {
    const {type, match, conditions, expires_at, ...note} = data;
    if (!Array.isArray(conditions) || conditions.length < 1 || conditions.length > MAX_CONDITIONS) throw new CortexError('INVALID_INPUT');
    // How several are joined is for the person to say; with one it makes no difference.
    const entry: Entry = {type: oneOf(type, AGENDA_TYPES), match: match === undefined && conditions.length === 1 ? 'all' : oneOf(match, MATCHES),
      conditions: conditions.map(condition), expires_at: timestamp(expires_at)};
    if (entry.conditions.some(item => item.on === 'date' && item.at >= entry.expires_at)) {
      throw new CortexError('INVALID_INPUT', 'a date of a condition is not before the expiry');
    }
    return {operation, note, entry};
  }
  if (operation === 'defer') {
    const {agenda_id, claim_id, until, idempotency_key} = closed(data, ['agenda_id', 'claim_id', 'until', 'idempotency_key']);
    if ((agenda_id === undefined) === (claim_id === undefined)) throw new CortexError('INVALID_INPUT');
    return {operation, agenda_id: bounded(agenda_id ?? claim_id, 128), key: bounded(idempotency_key, 256),
      of: claim_id === undefined ? 'intention' : 'claim', until: timestamp(until)};
  }
  const {agenda_id, idempotency_key, ...rest} = data;
  const closing = {agenda_id: bounded(agenda_id, 128), key: bounded(idempotency_key, 256)};
  if (operation === 'resolve') return {operation, ...closing, proof: bounded(closed(rest, ['proof_record_id']).proof_record_id, 128)};
  if (operation === 'abandon') return {operation, ...closing, code: oneOf(closed(rest, ['reason_code']).reason_code, ABANDON_CODES)};
  closed(rest, []);
  return {operation, ...closing};
}

// An instant of the clock as it is written, or a refusal: nothing is dated by a clock that gives none.
export function instant(clock: () => number): string {
  const now = new Date(clock());
  if (Number.isNaN(now.getTime())) throw new CortexError('UNAVAILABLE', 'CLOCK_UNAVAILABLE: this computer gives no date');
  return now.toISOString();
}

// What an intention names has to be there when it is written: a fact in force, or a claim. A note that was withdrawn, one
// of another namespace and one that never was are answered alike.
export function checkEntry(db: DatabaseSync, namespace: string, entry: Entry, facts: Rule, at: string) {
  if (entry.expires_at <= at) throw new CortexError('INVALID_INPUT', 'the expiry has already passed');
  for (const item of entry.conditions) {
    if (item.on === 'note_changed') checkFact(db, namespace, item.record_id, facts);
    if (item.on === 'claim_state' && !db.prepare('SELECT 1 FROM claims WHERE namespace=? AND id=?').get(namespace, item.claim_id)) {
      throw new CortexError('NOT_FOUND', 'there is no such claim');
    }
  }
}

function checkFact(db: DatabaseSync, namespace: string, id: string, facts: Rule) {
  if (!db.prepare(`SELECT 1 FROM records WHERE namespace=? AND id=? AND ${facts.sql}`).get(namespace, id, ...facts.bind)) {
    throw new CortexError('NOT_FOUND', 'there is no such note in force');
  }
}

// The intention takes the identifier of its first note for good; `record_id` follows the corrections of the text.
export function insert(db: DatabaseSync, namespace: string, id: string, entry: Entry, at: string) {
  db.prepare('INSERT INTO agenda(namespace,id,record_id,version,type,match_by,conditions,expires_at,recorded_at) VALUES(?,?,?,1,?,?,?,?,?)')
    .run(namespace, id, id, entry.type, entry.match, JSON.stringify(entry.conditions), entry.expires_at, at);
}

export function close(db: DatabaseSync, namespace: string, write: Closing, served: Rule, facts: Rule, at: string) {
  if (write.operation === 'defer') return putOff(db, namespace, write, served, at);
  const row = db.prepare(`SELECT ${STATE} AS state FROM agenda a WHERE a.namespace=? AND a.id=? AND a.record_id IN
    (SELECT id FROM records WHERE namespace=? AND ${served.sql})`).get(namespace, write.agenda_id, namespace, ...served.bind);
  if (!row) throw new CortexError('NOT_FOUND');
  if ((row.state === 'open') === (write.operation === 'reopen')) {
    throw new CortexError('CONFLICT', row.state === 'open' ? 'it is open' : 'it is already closed: reopen it first');
  }
  if (write.operation === 'resolve') checkFact(db, namespace, write.proof, facts);
  const how = {resolve: 'resolved', abandon: 'abandoned', reopen: 'reopened'}[write.operation];
  db.prepare(`INSERT INTO agenda_outcomes(namespace,agenda_id,position,how,proof_id,reason_code,recorded_at)
    VALUES(?,?,(SELECT count(*)+1 FROM agenda_outcomes WHERE namespace=? AND agenda_id=?),?,?,?,?)`)
    .run(namespace, write.agenda_id, namespace, write.agenda_id, how, write.operation === 'resolve' ? write.proof : null,
      write.operation === 'abandon' ? write.code : null, at);
}

function putOff(db: DatabaseSync, namespace: string, write: Extract<Closing, {operation: 'defer'}>, served: Rule, at: string) {
  const there = write.of === 'claim' ?
    claims.hasClaims(db) && db.prepare('SELECT 1 FROM claims WHERE namespace=? AND id=?').get(namespace, write.agenda_id) :
    db.prepare(`SELECT 1 FROM agenda WHERE namespace=? AND id=? AND record_id IN (SELECT id FROM records WHERE namespace=? AND ${served.sql})`)
      .get(namespace, write.agenda_id, namespace, ...served.bind);
  if (!there) throw new CortexError('NOT_FOUND');
  if (write.until <= at) throw new CortexError('INVALID_INPUT', 'the date to defer until has already passed');
  if (!write.seen) throw new CortexError('CONFLICT', 'it is not asking for attention');
  attention.remember(db, namespace, write.of, write.agenda_id, write.until, write.seen, at);
}

// ── Notes and intentions ───────────────────────────────────────────────────

export const present = (db: DatabaseSync) => db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='agenda'").get() !== undefined;

// As a SQL condition over a `records` row: it is not the note of an intention, which is not a fact.
export function notAgenda(db: DatabaseSync, namespace: string): Rule {
  // A database written before the table, opened read-only.
  return present(db) ? {sql: ' AND id NOT IN (SELECT record_id FROM agenda WHERE namespace=?)', bind: [namespace]} : {sql: '', bind: []};
}

// The rows of `records` that hold the notes of intentions.
export function noteRows(db: DatabaseSync, namespace: string): number[] {
  return present(db) ? db.prepare(`SELECT rowid AS key FROM records WHERE namespace=? AND id IN
    (SELECT record_id FROM agenda WHERE namespace=?)`).all(namespace, namespace).map(row => Number(row.key)) : [];
}

export function isIntention(db: DatabaseSync, namespace: string, id: string): boolean {
  return present(db) && db.prepare('SELECT 1 FROM agenda WHERE namespace=? AND record_id=?').get(namespace, id) !== undefined;
}

// Before a note replaces these: a fact and an intention, or two intentions, do not become one note.
export function checkReplaced(db: DatabaseSync, namespace: string, olds: string[]) {
  if (olds.length > 1 && olds.some(id => isIntention(db, namespace, id))) {
    throw new CortexError('INVALID_INPUT', 'one of these notes is an intention of the agenda, and it can only be corrected on its own');
  }
}

// The intention whose text was corrected points at the new note.
export function follow(db: DatabaseSync, namespace: string, old: string, receipt: {record_id: string; version: number}) {
  db.prepare('UPDATE agenda SET record_id=?, version=? WHERE namespace=? AND record_id=?')
    .run(receipt.record_id, receipt.version, namespace, old);
}

// ── What is read ───────────────────────────────────────────────────────────

export const STATE = `coalesce((SELECT CASE how WHEN 'reopened' THEN 'open' ELSE how END FROM agenda_outcomes o
  WHERE o.namespace=a.namespace AND o.agenda_id=a.id ORDER BY o.position DESC LIMIT 1), 'open')`;

type Row = {position: number; agenda_id: string; record_id: string; version: number; type: string; match_by: 'all' | 'any'; conditions: string;
  expires_at: string; added_at: string; state: 'open' | 'resolved' | 'abandoned'} & Record<string, string | number | null>;

// The comparisons of one reply, all of them at one instant.
export function comparing(context: ReadContext) {
  const {db, namespace} = context;
  const named = context.hiddenByLedger();
  const left = history.departures(db, namespace, context.gone(), named);
  const held = db.prepare('SELECT rowid AS place, id, version, withdrawn_at FROM records WHERE namespace=? AND id=?');
  type Held = Pick<RecordRow, 'id' | 'version' | 'withdrawn_at'> & {place: number};
  const find = (id: string) => held.get(namespace, id) as Held | undefined;
  // How the note left, last of all; undefined while it is in force.
  const leaving = (row: Held) => left(row).at(-1)?.how;
  const now = context.clock();
  // SC-007 annex A4, rule 6: a clock earlier than what is already written down decides nothing.
  const latest = db.prepare(`SELECT max(at) AS at FROM (SELECT max(recorded_at) AS at FROM records WHERE namespace=?
    UNION ALL SELECT max(recorded_at) FROM agenda WHERE namespace=? UNION ALL SELECT max(recorded_at) FROM agenda_outcomes WHERE namespace=?)`)
    .get(namespace, namespace, namespace)!.at;
  const sound = !Number.isNaN(new Date(now).getTime()) && (latest === null || now >= Date.parse(String(latest)));
  const reached = (at: string): Result => !sound ? 'unknown' : now >= Date.parse(at) ? 'due' : 'not_yet';

  const changed = (id: string): Result => {
    const row = find(id);
    const how = row && leaving(row);
    return !row || how === 'withdrawn' ? 'unknown' : how === 'replaced' ? 'due' : 'not_yet';
  };

  // The notes of intentions, with their earlier texts: none of them is a note that enters.
  let intentions: Set<string> | undefined;
  // By the order in which notes are saved. A note that corrects one from before is a change and not an entry.
  // The last one that is in force, or with `all` every one that is, added to it.
  const entered = ({project, kind}: {project: string; kind: string}, since: string, all?: string[]): {result: Result; id?: string} => {
    const start = find(since)?.place;
    if (start === undefined || fieldColumns(db).labels.startsWith('NULL')) return {result: 'unknown'};
    intentions ??= history.withThoseBefore(db, namespace,
      db.prepare('SELECT record_id FROM agenda WHERE namespace=?').all(namespace).map(row => String(row.record_id)));
    let result: Result = 'not_yet';
    for (const row of db.prepare(`SELECT rowid AS place, id, version, withdrawn_at FROM records
      WHERE namespace=? AND rowid>? AND project=? AND kind=? ORDER BY rowid DESC`).iterate(namespace, start, project, kind) as Iterable<Held>) {
      if (intentions.has(row.id) || history.replacedBy(db, namespace, [row.id]).some(id => (find(id)?.place ?? 0) <= start)) continue;
      if (leaving(row) === 'withdrawn') result = 'unknown';
      else if (all) all.push(row.id);
      else return {result: 'due', id: row.id};
    }
    return {result};
  };

  const claimed = (id: string, state: string): Result => {
    const seen = claims.hasClaims(db) ? claims.view(db, namespace, id, 'status', named)?.state : undefined;
    return seen === undefined || seen === 'denied' ? 'unknown' : seen === state ? 'due' : 'not_yet';
  };

  const compare = (item: Condition, since: string): Result => {
    switch (item.on) {
      case 'date': return reached(item.at);
      case 'note_changed': return changed(item.record_id);
      case 'note_added': return entered(item, since).result;
      case 'claim_state': return claimed(item.claim_id, item.state);
    }
  };
  return {sound, reached, compare, entered, known: (id: string) => {
    const row = find(id);
    return row !== undefined && leaving(row) !== 'withdrawn';
  }};
}

// Several conditions: one that cannot be checked leaves the whole of it not known.
function join(results: Result[], match: 'all' | 'any'): Result {
  if (results.includes('unknown')) return 'unknown';
  return (match === 'all' ? results.every(result => result === 'due') : results.includes('due')) ? 'due' : 'not_yet';
}

// The read of the agenda: one intention by its identifier, or a page of them, from one snapshot and at one instant.
export function readAgenda(context: ReadContext, served: () => Rule, data: Dict) {
  if (data.due !== undefined || data.seen !== undefined) return readAttention(context, served, data);
  const {namespace: _, agenda_id, ...asked} = closed(data, ['namespace', 'agenda_id', 'state', 'limit', 'cursor']);
  const id = agenda_id === undefined ? undefined : bounded(agenda_id, 128);
  if (id !== undefined && Object.keys(asked).length > 0) throw new CortexError('INVALID_INPUT');
  const state = asked.state === undefined ? undefined : oneOf(asked.state, ['open', 'closed'] as const);
  const limit = asked.limit === undefined ? 50 : integer(asked.limit, 1, MAX_PAGE);
  const cursor = asked.cursor === undefined ? undefined : bounded(asked.cursor, 128);
  const {db, namespace} = context;
  db.exec('BEGIN');
  try {
    const page = (intentions: object[], total: number, next_cursor: string | null) => ({schema_version: 1, authorizes_action: false,
      total, next_cursor, intentions});
    if (!present(db)) {
      if (id !== undefined) throw new CortexError('NOT_FOUND');
      if (cursor !== undefined) throw new CortexError('INVALID_INPUT');
      return page([], 0, null);
    }
    let after = 0;
    if (cursor !== undefined) {
      const place = db.prepare('SELECT rowid AS place FROM agenda WHERE namespace=? AND id=?').get(namespace, cursor)?.place;
      if (place === undefined) throw new CortexError('INVALID_INPUT');
      after = Number(place);
    }
    const rule = served();
    const wanted = `${id === undefined ? '' : ' AND a.id=?'}${state === undefined ? '' : ` AND ${STATE}${state === 'open' ? '=' : '<>'}'open'`}`;
    const named = id === undefined ? [] : [id];
    // Which notes are served is worked out once, and not once for each intention.
    const from = `WITH held AS MATERIALIZED (SELECT id AS note_id, text, source_ref, observed_at, ${fieldColumns(db).all} FROM records
      WHERE namespace=? AND id IN (SELECT record_id FROM agenda WHERE namespace=?) AND ${rule.sql})`;
    const bind = [namespace, namespace, ...rule.bind, namespace, ...named];
    const total = Number(db.prepare(`${from} SELECT count(*) AS n FROM agenda a JOIN held ON note_id=a.record_id WHERE a.namespace=?${wanted}`)
      .get(...bind)!.n);
    const rows = db.prepare(`${from} SELECT a.rowid AS position, a.id AS agenda_id, a.record_id, a.version, a.type, a.match_by, a.conditions,
      a.expires_at, a.recorded_at AS added_at, ${STATE} AS state, held.* FROM agenda a JOIN held ON note_id=a.record_id
      WHERE a.namespace=?${wanted} AND a.rowid>? ORDER BY a.rowid LIMIT ?`).all(...bind, after, limit + 1) as Row[];
    if (id !== undefined && rows.length === 0) throw new CortexError('NOT_FOUND');
    const comparison = rows.length === 0 ? undefined : comparing(context);
    const shown = rows.slice(0, limit);
    return page(shown.map(row => describe(db, namespace, row, comparison!)), total, rows.length > limit ? shown.at(-1)!.agenda_id : null);
  } finally {
    db.exec('COMMIT');
  }
}

const OWN: attention.Agenda = {comparing, present, state: STATE};
export const waitingFor = (context: ReadContext, served: Rule, project?: string) => attention.report(OWN, context, served, project);

// What waits for attention (src/attention.ts), from one snapshot: all of it, or what is asking of one petition.
function readAttention(context: ReadContext, served: () => Rule, data: Dict) {
  const {db} = context;
  db.exec('BEGIN');
  try {
    if (data.seen !== undefined) {
      const {of, id} = data.seen as {of: attention.Of; id: string};
      return {seen: attention.seenNow(OWN, context, served(), of, id)};
    }
    const {project} = closed(data.due, ['project']);
    return {schema_version: 1, authorizes_action: false, notice: attention.NOTICE,
      ...waitingFor(context, served(), project === undefined ? undefined : bounded(project, 128))};
  } finally {
    db.exec('COMMIT');
  }
}

function describe(db: DatabaseSync, namespace: string, row: Row, {sound, reached, compare, known}: ReturnType<typeof comparing>) {
  const compared = (JSON.parse(row.conditions) as Condition[]).map(item => ({...item, result: compare(item, row.agenda_id)}));
  // What is not known is said without naming the note, which may be one that was withdrawn.
  const conditions = compared.map(item => item.on === 'note_changed' && item.result === 'unknown' ? {on: item.on, result: item.result} : item);
  const outcomes = db.prepare('SELECT how, recorded_at AS at, proof_id, reason_code FROM agenda_outcomes WHERE namespace=? AND agenda_id=? ORDER BY position')
    .all(namespace, row.agenda_id).map(({how, at, proof_id, reason_code}) => ({how, at,
      ...(how === 'resolved' && {proof_record_id: known(String(proof_id)) ? proof_id : null}), ...(how === 'abandoned' && {reason_code})}));
  const attention: Attention = row.state === 'abandoned' ? 'none' : row.state === 'resolved' ? outcomes.at(-1)!.proof_record_id === null ? 'unknown' : 'none' :
    !sound ? 'unknown' : reached(row.expires_at) === 'due' ? 'expired' : join(compared.map(item => item.result), row.match_by);
  const {agenda_id, record_id, version, type, text, state, source_ref, observed_at, kind, project, entered_via, principal, added_at, expires_at} = row;
  return {agenda_id, record_id, version, type, text, state, attention, match: row.match_by, conditions, expires_at, added_at, outcomes,
    source_ref, observed_at, kind, project, entered_via, principal};
}

// One command of the agenda. Every reply says that it authorises nothing.
export function runAgenda(store: Store, scope: Scope, operation: AgendaOperation, input: unknown): object {
  if (operation === 'list' || operation === 'show') {
    const data = object(input);
    if (operation === 'show' ? data.agenda_id === undefined : data.agenda_id !== undefined) throw new CortexError('INVALID_INPUT');
    return store.reader(scope).agenda(data);
  }
  if (operation === 'due') return store.reader(scope).agenda({due: object(input)});
  const write = parseWrite(scope, operation, input);
  if (write.operation === 'defer') {
    const {seen} = store.reader(scope).agenda({seen: {of: write.of, id: write.agenda_id}}) as {seen: string[] | null};
    // Not enumerable: the key of a write is compared with what the person sent.
    Object.defineProperty(write, 'seen', {value: seen});
  }
  const done = store.inAgenda(scope, write);
  if (write.operation === 'defer' && write.of === 'claim') {
    return {schema_version: 1, authorizes_action: false, claim_id: done.agenda_id, receipt: done.receipt};
  }
  return {schema_version: 1, authorizes_action: false, ...done};
}
