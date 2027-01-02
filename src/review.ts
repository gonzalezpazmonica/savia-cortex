// SC-034: notes with a date to check them again (docs/specs/SC-034-review-dates.md). A note may hold until a day
// («vale hasta») or ask to be looked at on one («repasar el»). `note_reviews` has identifiers, days and what was answered,
// never a text. Whether a day has come is worked out on every read with the clock it is given, and nothing is hidden,
// withdrawn or set aside because of it. A row is written only by the yes to a proposal.
import type { DatabaseSync } from 'node:sqlite';
import { CortexError } from './errors.ts';
import * as history from './history.ts';
import type { ReadContext } from './reads.ts';

export const FIELDS = ['valid_until', 'review_on'] as const;
export type Kind = typeof FIELDS[number];
export type Dated = Partial<Record<Kind, string>>;
export const ANSWERS = ['dated', 'still_valid', 'set_aside', 'no_date'] as const;
export type Answer = typeof ANSWERS[number];
export const MAX_LISTED = 20;
export const DAY_RULE = 'a date is a whole year-month-day, YYYY-MM-DD, of a day that exists, such as 2026-06-30';

export const SCHEMA = `
  -- SC-034: what a person answered about the date of a note, in order. The last row that says a day or none is the one
  -- that counts; the ones before it are its history. No column holds a text.
  CREATE TABLE IF NOT EXISTS note_reviews (
    namespace TEXT NOT NULL, record_id TEXT NOT NULL, position INTEGER NOT NULL,
    answer TEXT NOT NULL CHECK (answer IN (${ANSWERS.map(name => `'${name}'`).join(',')})),
    kind TEXT CHECK (kind IN (${FIELDS.map(name => `'${name}'`).join(',')})), date TEXT,
    via TEXT NOT NULL, recorded_at TEXT NOT NULL,
    CHECK ((answer IN ('dated','still_valid')) = (date IS NOT NULL) AND (date IS NULL) = (kind IS NULL)),
    PRIMARY KEY(namespace, record_id, position)
  ) STRICT;
`;
// What was answered is not rewritten.
export const GUARDS = ['UPDATE', 'DELETE'].map(event => `CREATE TRIGGER IF NOT EXISTS guard_note_reviews_${event.toLowerCase()} BEFORE ${event} ON note_reviews
  BEGIN SELECT RAISE(ABORT, 'impossible change of an answer about a date'); END;`);

export function isDay(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\d$/.test(value)) return false;
  const time = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(time.getTime()) && time.toISOString().startsWith(value);
}

// The date of an input, only the one it gives, and one at most.
export function datesFrom(data: Record<string, unknown>): Dated {
  const given = FIELDS.filter(name => data[name] !== undefined);
  if (given.length > 1) throw new CortexError('INVALID_INPUT', 'give valid_until or review_on, not both');
  if (given.length === 0) return {};
  const day = data[given[0]];
  if (!isDay(day)) throw new CortexError('INVALID_INPUT', `${given[0]}: ${DAY_RULE}`);
  return {[given[0]]: day};
}

// What the answer to a review says: a new day, that it still holds until one, to set the note aside, or no date at all.
export function answerFrom(data: Record<string, unknown>): {answer: Answer} & Dated {
  const dates = datesFrom(data);
  for (const flag of ['still_valid', 'set_aside', 'no_date']) {
    if (data[flag] !== undefined && data[flag] !== true) throw new CortexError('INVALID_INPUT', `${flag} is true or is not there`);
  }
  const dated = Object.keys(dates).length > 0;
  const alone = (['set_aside', 'no_date'] as const).filter(flag => data[flag] === true);
  if (alone.length > 1 || (alone.length === 1 && (dated || data.still_valid === true)) || (alone.length === 0 && !dated)) {
    throw new CortexError('INVALID_INPUT', 'say one thing: valid_until or review_on (with still_valid if it was checked), set_aside or no_date');
  }
  return {answer: alone[0] ?? (data.still_valid === true ? 'still_valid' : 'dated'), ...dates};
}

export const present = (db: DatabaseSync) => db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='note_reviews'").get() !== undefined;

export function record(db: DatabaseSync, namespace: string, id: string, said: {answer?: Answer} & Dated, via: string) {
  const answer = said.answer ?? 'dated';
  const kind = FIELDS.find(name => said[name] !== undefined) ?? null;
  // A note saved without a date has no row.
  if (said.answer === undefined && kind === null) return;
  db.prepare(`INSERT INTO note_reviews VALUES(?,?,(SELECT count(*)+1 FROM note_reviews WHERE namespace=? AND record_id=?),?,?,?,?,?)`)
    .run(namespace, id, namespace, id, answer, kind, kind === null ? null : said[kind]!, via, new Date().toISOString());
}

export type Standing = {kind: Kind; date: string; checked_at: string | null};
type Row = {record_id: string; answer: Answer; kind: Kind | null; date: string | null; recorded_at: string};

// The date each note has now, and `settled`, those whose date a person has said: a day, or none. To set a note aside
// says nothing of its date.
function standing(db: DatabaseSync, namespace: string): {dates: Map<string, Standing>; settled: Set<string>} {
  const dates = new Map<string, Standing>(), settled = new Set<string>();
  if (!present(db)) return {dates, settled};
  for (const row of db.prepare('SELECT record_id, answer, kind, date, recorded_at FROM note_reviews WHERE namespace=? ORDER BY record_id, position')
    .iterate(namespace) as Iterable<Row>) {
    if (row.answer === 'no_date' || row.kind !== null) settled.add(row.record_id);
    if (row.answer === 'no_date') dates.delete(row.record_id);
    else if (row.kind !== null) {
      dates.set(row.record_id, {kind: row.kind, date: row.date!,
        checked_at: row.answer === 'still_valid' ? row.recorded_at : dates.get(row.record_id)?.checked_at ?? null});
    }
  }
  return {dates, settled};
}

export const settled = (db: DatabaseSync, namespace: string) => standing(db, namespace).settled;

// The day of the person, by the clock it is given; undefined with a clock that gives none.
function today(now: number): string | undefined {
  const at = new Date(now);
  if (Number.isNaN(at.getTime())) return undefined;
  const two = (value: number) => String(value).padStart(2, '0');
  return `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())}`;
}

// The last day of «vale hasta» is still within it; «repasar el» is reached on its day.
const come = ({kind, date}: Standing, day: string) => kind === 'valid_until' ? day > date : day >= date;

export const NOTICES = {
  VALID_UNTIL_PASSED: 'La fecha de esta nota ya pasó.',
  REVIEW_DATE_REACHED: 'Toca repasar esta nota: llegó la fecha.',
} as const;
export type DateWarning = {code: keyof typeof NOTICES; date: string; notice: string};

// The notes whose day has come.
export function cameDue({db, namespace, clock}: Pick<ReadContext, 'db' | 'namespace' | 'clock'>): Set<string> {
  const day = today(clock());
  return new Set(day ? [...standing(db, namespace).dates].flatMap(([id, held]) => come(held, day) ? [id] : []) : []);
}

// What a read adds to a note it gives: nothing, or the fixed notice that its day came, with the day. Never a word of it.
export function marker({db, namespace, clock}: Pick<ReadContext, 'db' | 'namespace' | 'clock'>): (id: unknown) => {date_warning?: DateWarning} {
  let dates: Map<string, Standing> | undefined;
  return id => {
    dates ??= standing(db, namespace).dates;
    const held = dates.get(String(id));
    const day = held && today(clock());
    if (!held || !day || !come(held, day)) return {};
    const code = held.kind === 'valid_until' ? 'VALID_UNTIL_PASSED' : 'REVIEW_DATE_REACHED';
    return {date_warning: {code, date: held.date, notice: NOTICES[code]}};
  };
}

export type ReviewItem = {record_id: string; version: number; reason: 'valid_until_passed' | 'review_on_reached' | 'corrected_ask_date' | 'not_yet';
  date: string; kind?: Kind; checked_at?: string | null};

// The notes that wait to be checked, of those in force (`served`): their day came, or they corrected a note that had a date
// and nobody has said what theirs is. With `all`, also those whose day has not come.
export function waiting(context: ReadContext, served: {sql: string; bind: string[]}, {project, all}: {project?: string; all?: boolean} = {}): ReviewItem[] {
  const {db, namespace} = context;
  const {dates, settled} = standing(db, namespace);
  if (settled.size === 0) return [];
  const day = today(context.clock());
  if (!day) return [];
  const read = db.prepare(`SELECT rowid AS place, id, version, project FROM records WHERE namespace=? AND id=? AND ${served.sql}`);
  const current = (id: string) => {
    const row = read.get(namespace, id, ...served.bind);
    return row && (project === undefined || row.project === null || row.project === project) ?
      {place: Number(row.place), version: Number(row.version)} : undefined;
  };
  const found = new Map<string, ReviewItem & {place: number}>();
  for (const [id, held] of dates) {
    const row = current(id);
    if (!row) continue;
    const due = come(held, day);
    if (!due && !all) continue;
    found.set(id, {record_id: id, ...row, date: held.date,
      reason: !due ? 'not_yet' : held.kind === 'valid_until' ? 'valid_until_passed' : 'review_on_reached',
      ...(all && {kind: held.kind, checked_at: held.checked_at})});
  }
  const named = context.hiddenByLedger();
  const left = history.departures(db, namespace, context.gone(), named);
  const held = db.prepare('SELECT id, version, withdrawn_at FROM records WHERE namespace=? AND id=?');
  // What the corrections above a note left behind: in each line of versions, the date of the nearest one whose date was
  // said; of several lines, the earliest day. Only through what a correction replaced: of a withdrawn note nothing is
  // said, its date either.
  const carried = (id: string): string | undefined => history.replacedDirectly(db, namespace, id).flatMap(old => {
    const before = held.get(namespace, old) as Parameters<typeof left>[0] | undefined;
    if (!before || left(before).at(-1)?.how !== 'replaced') return [];
    const date = settled.has(old) ? dates.get(old)?.date : carried(old);
    return date === undefined ? [] : [date];
  }).sort()[0];
  for (const last of new Set([...dates.keys()].map(id => history.lastOf(db, namespace, id)))) {
    const row = settled.has(last) ? undefined : current(last);
    const date = row && carried(last);
    if (row && date !== undefined) found.set(last, {record_id: last, ...row, reason: 'corrected_ask_date', date});
  }
  return [...found.values()].sort((a, b) => a.place - b.place).map(({place: _, record_id, version, ...rest}) => ({record_id, version, ...rest}));
}

// What a reply says of them: how many and which, the first ones. Nothing at all when there is none.
export function report(context: ReadContext, served: {sql: string; bind: string[]}, project?: string) {
  const items = waiting(context, served, {project});
  return items.length === 0 ? {} :
    {review: {total: items.length, items: items.slice(0, MAX_LISTED), omitted: Math.max(0, items.length - MAX_LISTED)}};
}
