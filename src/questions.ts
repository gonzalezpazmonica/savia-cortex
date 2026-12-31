// SC-033: what was asked and not known. A question that a read answered with nothing relevant is noted in a file of
// this machine, in the state directory, and never in the database: no copy, export or join reads it, and no model or
// network does. Whether it has an answer is not stored: it is asked again each time the list is read, so that a note
// that answers it takes it out and the withdrawal of that note brings it back.
import { closeSync, existsSync, mkdirSync, openSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { CortexError } from './errors.ts';
import { loose, stateDir } from './marks.ts';
import * as relevance from './relevance.ts';
import { type Dict, type Scope, sha } from './schema.ts';
import { secretIn } from './secrets.ts';
import type { Store } from './store.ts';
import { COLUMNS, wordsIn as fieldsOfWords } from './words.ts';

export const MAX_QUESTIONS = 200;
export const MAX_QUESTION_BYTES = 65536;
// The number of the file (`user_version`). A greater one is another Cortex's, and nothing is written to it.
const VERSION = 1;
// A read does not wait long to note a question: it is lost before the reply is late.
const BUSY_MS = 200;

export type Ask = {question: string; kind?: string; project?: string};
export type Entry = {id: string; question: string; kind: string | null; project: string | null; times: number; first_asked: string; last_asked: string};

const log = () => join(stateDir(), 'questions.sqlite');
const off = () => join(stateDir(), 'questions.off');

// The switch of the person. While it is off not one byte is written.
export const recording = () => !existsSync(off());
export function setRecording(on: boolean) {
  if (on) return rmSync(off(), {force: true});
  mkdirSync(stateDir(), {recursive: true, mode: 0o700});
  writeFileSync(off(), '', {mode: 0o600});
}

function memoryOf(database: string, namespace: string): string {
  let path = resolve(database);
  try { path = realpathSync(path); } catch { /* not there: the path as it was given */ }
  return sha([path, namespace]);
}

// The fields of a question that hold words of the person. Whatever looks at what was typed goes through these two, on
// noting and on reading: a new field of words is declared in src/words.ts, and nowhere else.
const WORDS = fieldsOfWords(COLUMNS.asked).map(({field}) => field as keyof Ask);
const wordsIn = (one: Ask | Entry) => WORDS.map(field => one[field]).filter(text => typeof text === 'string');
// The one place that says whether something withdrawn is in a question. Without the key to tell, it fails.
const holdsWithdrawn = (store: Store, namespace: string, one: Ask | Entry) =>
  wordsIn(one).some(text => store.withdrawnBefore(namespace, text, true).length > 0);

// Two questions are the same one when they differ only in capitals, accents, spaces, punctuation and the order of the words.
const wordsOf = (question: string) => loose(question).split(/[^\p{L}\p{N}\p{M}]+/u).filter(Boolean).sort().join(' ');

// What of a read was answered with nothing relevant.
export function asksOf(operation: string, input: unknown, reply: unknown): Ask[] {
  const asked = input as Dict, said = reply as Dict;
  const labels = (from: Dict) => ({...(typeof from.kind === 'string' && {kind: from.kind}),
    ...(typeof from.project === 'string' && {project: from.project})});
  switch (operation) {
    case 'find':
      return said.outcome === 'nothing_relevant' ? [{question: String(asked.query), ...labels(asked)}] : [];
    case 'search':
      return (said.hits as unknown[]).length === 0 ? [{question: String(asked.query), ...labels(asked)}] : [];
    case 'context': {
      if (!(said.reasons as string[] | undefined)?.includes('nothing_relevant')) return [];
      const kinds = asked.kinds as string[] | undefined;
      return [{question: String(asked.intent), ...labels({project: asked.project, kind: kinds?.length === 1 ? kinds[0] : undefined})}];
    }
    // The steps of `cortex read` that search. A `start` has none.
    case 'read':
      return ((asked.steps ?? []) as Dict[]).flatMap((step, index) => step.op === 'find' || step.op === 'search' ?
        asksOf(step.op, step, (said.steps as Dict[])[index]) : []);
    default:
      return [];
  }
}

// What a surface calls after a read. It never changes the reply nor makes it fail.
export function noteRead(store: Store, database: string, namespace: string, operation: string, input: unknown, reply: unknown) {
  try {
    const asks = asksOf(operation, input, reply);
    if (asks.length === 0 || !recording()) return;
    // One that holds a withdrawn text is not written. Without the key to tell, this fails and nothing is noted.
    note(database, namespace, asks.filter(ask => !holdsWithdrawn(store, namespace, ask)));
  } catch {
    // Not noted. The read has been answered.
  }
}

function open(): DatabaseSync {
  const db = new DatabaseSync(log());
  // What is deleted or written over is zeroed, so that a deleted question is not left in the file.
  db.exec(`PRAGMA busy_timeout = ${BUSY_MS}; PRAGMA secure_delete = ON`);
  return db;
}

function inFile<T>(use: (db: DatabaseSync) => T): T {
  const db = open();
  try {
    db.exec('BEGIN IMMEDIATE');
    const result = use(db);
    db.exec('COMMIT');
    return result;
  } finally {
    // Closing undoes what was not committed.
    db.close();
  }
}

// What `secretIn` looks for may be split over lines: the whole text is asked, also as one line, and each line.
const holdsSecret = (text: string) => [text, text.replace(/\s+/g, ' '), ...text.split('\n')].some(part => secretIn(part) !== undefined);

// Notes these questions, all in one write. One that holds what looks like a password or a key is not noted.
export function note(database: string, namespace: string, asks: Ask[], now = new Date()) {
  const memory = memoryOf(database, namespace);
  const kept = new Map(asks.filter(ask => !wordsIn(ask).some(holdsSecret) &&
    relevance.queryTerms(ask.question).searched.length > 0).map(ask => [sha([memory, wordsOf(ask.question)]).slice(0, 12), ask]));
  if (kept.size === 0 || !recording()) return;
  mkdirSync(stateDir(), {recursive: true, mode: 0o700});
  closeSync(openSync(log(), 'a', 0o600));
  inFile(db => {
    const version = Number(db.prepare('PRAGMA user_version').get()!.user_version);
    if (version > VERSION) return;
    db.exec(`CREATE TABLE IF NOT EXISTS asked (memory TEXT NOT NULL, id TEXT NOT NULL, question TEXT NOT NULL, kind TEXT, project TEXT,
        times INTEGER NOT NULL, first_asked TEXT NOT NULL, last_asked TEXT NOT NULL, PRIMARY KEY(memory, id)) STRICT;
      CREATE TABLE IF NOT EXISTS dropped (memory TEXT PRIMARY KEY, n INTEGER NOT NULL) STRICT`);
    if (version === 0) db.exec(`PRAGMA user_version = ${VERSION}`);
    const at = now.toISOString();
    // A kind or a project stays only while every time it was asked had the same one.
    const upsert = db.prepare(`INSERT INTO asked VALUES(?,?,?,?,?,1,?,?) ON CONFLICT(memory, id) DO UPDATE SET
      question=excluded.question, times=times+1, last_asked=excluded.last_asked,
      kind=CASE WHEN kind IS excluded.kind THEN kind END, project=CASE WHEN project IS excluded.project THEN project END`);
    for (const [id, {question, kind, project}] of kept) upsert.run(memory, id, question, kind ?? null, project ?? null, at, at);
    evict(db, memory, new Set(kept.keys()));
  });
}

// Past a cap, the least asked go first, and of those the ones asked longest ago. Never the ones just noted.
function evict(db: DatabaseSync, memory: string, noted: Set<string>) {
  const rows = db.prepare(`SELECT id, length(CAST(question AS BLOB)) AS bytes FROM asked WHERE memory=?
    ORDER BY times, last_asked, id`).all(memory);
  let count = rows.length;
  let bytes = rows.reduce((sum, row) => sum + Number(row.bytes), 0);
  let gone = 0;
  const remove = db.prepare('DELETE FROM asked WHERE memory=? AND id=?');
  for (const row of rows) {
    if (count <= MAX_QUESTIONS && bytes <= MAX_QUESTION_BYTES) break;
    if (noted.has(String(row.id))) continue;
    remove.run(memory, String(row.id));
    count--;
    bytes -= Number(row.bytes);
    gone++;
  }
  if (gone > 0) db.prepare('INSERT INTO dropped VALUES(?,?) ON CONFLICT(memory) DO UPDATE SET n=n+excluded.n').run(memory, gone);
}

const WHERE = 'questions.sqlite in the state directory (CORTEX_STATE_DIR, else ~/.local/state/savia-cortex)';
// SQLITE_CORRUPT and SQLITE_NOTADB, in the low byte of the extended code.
const isDamaged = (error: unknown) => [11, 26].includes(Number((error as {errcode?: unknown}).errcode) & 0xff);
// Said with the name of the file, so that the person knows which one and what to do. Never its path or its text.
const unusable = (error: unknown) => new CortexError('UNAVAILABLE', `the file of unanswered questions, ${WHERE}, ` +
  (isDamaged(error) ? 'is damaged. To remove it, with all it holds: cortex preguntas <scope.json> <database> borrar --todas' :
    'cannot be used now'), error);

// Every question noted for one memory, answered or not, from the most asked, and how many the caps have taken out.
function stored(database: string, namespace: string): {entries: Entry[]; dropped: number} {
  if (!existsSync(log())) return {entries: [], dropped: 0};
  let db: DatabaseSync | undefined;
  try {
    db = open();
    if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='asked'").get()) return {entries: [], dropped: 0};
    const memory = memoryOf(database, namespace);
    const entries = db.prepare(`SELECT id, question, kind, project, times, first_asked, last_asked FROM asked WHERE memory=?
      ORDER BY times DESC, last_asked DESC, id`).all(memory) as Entry[];
    return {entries, dropped: Number(db.prepare('SELECT n FROM dropped WHERE memory=?').get(memory)?.n ?? 0)};
  } catch (error) {
    throw unusable(error);
  } finally {
    db?.close();
  }
}

// Deletes one question, or all of this memory without `id`, and answers how many went. A damaged file cannot be told
// apart by memory: deleting all removes it, and answers null.
export function forget(database: string, namespace: string, id?: string): number | null {
  if (!existsSync(log())) return 0;
  const memory = memoryOf(database, namespace);
  try {
    return inFile(db => {
      if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='asked'").get()) return 0;
      if (id !== undefined) return Number(db.prepare('DELETE FROM asked WHERE memory=? AND id=?').run(memory, id).changes);
      db.prepare('DELETE FROM dropped WHERE memory=?').run(memory);
      return Number(db.prepare('DELETE FROM asked WHERE memory=?').run(memory).changes);
    });
  } catch (error) {
    if (id !== undefined || !isDamaged(error)) throw unusable(error);
    for (const file of [log(), `${log()}-journal`]) rmSync(file, {force: true});
    return null;
  }
}

// Whether the memory answers these words now: by relevance, or with the very text.
function answered(reader: ReturnType<Store['reader']>, {question, kind, project}: Entry): boolean {
  const {searched} = relevance.queryTerms(question);
  // The context packet takes an intent with more words than `find` does, and searches the first ones.
  const query = searched.length > relevance.RULES.maxTerms ? searched.slice(0, relevance.RULES.maxTerms).join(' ') : question;
  const asked = {limit: 1, ...(kind !== null && {kind}), ...(project !== null && {project})};
  return reader.find({query, ...asked}).hits.length > 0 || reader.search({query: question, ...asked}).hits.length > 0;
}

// The questions still without an answer. One that holds a withdrawn text is never given, and with `erase` it is deleted.
export function unanswered(store: Store, scope: Scope, database: string, {limit = Infinity, erase = false} = {}):
    {questions: Entry[]; dropped: number} {
  const {namespace} = scope;
  const {entries, dropped} = stored(database, namespace);
  const reader = store.reader(scope);
  const questions: Entry[] = [];
  for (const entry of entries) {
    if (questions.length >= limit) break;
    if (holdsWithdrawn(store, namespace, entry)) {
      if (erase) forget(database, namespace, entry.id);
      continue;
    }
    if (!answered(reader, entry)) questions.push(entry);
  }
  return {questions, dropped};
}
