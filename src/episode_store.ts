import { randomUUID } from 'node:crypto';
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync, realpathSync, unlinkSync, linkSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { CortexError, databaseError, WithdrawnBefore } from './errors.ts';
import { refuseMainDatabase } from './proposal_store.ts';
import { labelsFrom, sha } from './schema.ts';
import { bounded, integer, loose, object, scopeFrom, type Store, timestamp } from './store.ts';

// SC-026 (PROPOSED): what happened when something was done. An episode is not knowledge: nothing answers with
// it, and only src/episodes_cli.ts and src/lessons.ts use this file. It lives in a database of its own that the person
// names. The main one is only read here, to see what was withdrawn. The candidate lessons (SC-004 A1) are kept beside
// the episodes that hold them, so that they go with them; the tidy tray has only their identifier.

type Scope = {principal: string; namespace: string};

export const VERDICTS = ['good', 'bad', 'partial', 'unknown'] as const;
export type Evidence =
  | {kind: 'exit_code'; code: number}
  | {kind: 'file'; name: string; sha256: string}
  | {kind: 'run'; id: string};
export type NoteUsed = {record_id: string; version: number};

// What was not given is said as `unknown`, never filled in.
type Unknown = 'unknown';
export type Episode = {
  intent: string; reporter: string; observed: string; evidence: Evidence[] | Unknown;
  verdict: typeof VERDICTS[number]; uncertainty: string; date: string; project: string; notes: NoteUsed[] | Unknown;
};
// `observed`: it came with a proof that can be named. `told`: the account of who reports, whatever it says.
export type EpisodeView = Episode & {episode_id: string; basis: 'observed' | 'told'};
export type EpisodeReceipt = {episode_id: string; basis: EpisodeView['basis']};

// Small on purpose. Recognising a withdrawn text inside a field asks for every stretch of its words, so the cost
// of a command grows with the square of this size, times the episodes kept.
export const MAX_EPISODES = 100;
export const MAX_TEXT_BYTES = 280;
const MAX_NAME_BYTES = 128;
const MAX_FILE_NAME_BYTES = 200;
const MAX_EVIDENCE = 5;
const MAX_NOTES = 10;
const BUSY_MS = 5000;
export const MAX_LESSONS = 100;
export const MAX_LESSON_BYTES = 200;

// `applies_when` and `not_when` may be `unknown`, as every field of an episode. `episodes` are those that hold it.
export type Lesson = {statement: string; applies_when: string; not_when: string; project: string; episodes: string[]};
export type LessonView = Lesson & {lesson_id: string};

const when = (value: string) => value === 'unknown' ? 'no se conoce' : value;
// The text that is saved if the person says yes.
export const lessonText = ({statement, applies_when, not_when}: Lesson) =>
  `${statement}\nSe aplica cuando: ${when(applies_when)}\nNo se aplica cuando: ${when(not_when)}`;

const INPUT_KEYS = ['idempotency_key', 'intent', 'reporter', 'observed', 'evidence', 'verdict', 'uncertainty', 'date',
  'project', 'notes'];

function only(data: Record<string, unknown>, keys: string[]) {
  for (const key of Object.keys(data)) if (!keys.includes(key)) throw new CortexError('INVALID_INPUT');
}

function list<T>(value: unknown, most: number, item: (entry: Record<string, unknown>) => T): T[] | Unknown {
  if (value === undefined) return 'unknown';
  if (!Array.isArray(value) || value.length < 1 || value.length > most) throw new CortexError('INVALID_INPUT');
  return value.map(entry => item(object(entry)));
}

// Kept as named. Cortex opens no file and follows no address.
function proof(data: Record<string, unknown>): Evidence {
  if (data.kind === 'exit_code') {
    only(data, ['kind', 'code']);
    return {kind: 'exit_code', code: integer(data.code, 0, 255)};
  }
  if (data.kind === 'file') {
    only(data, ['kind', 'name', 'sha256']);
    const digest = bounded(data.sha256, 64);
    if (!/^[0-9a-f]{64}$/.test(digest)) throw new CortexError('INVALID_INPUT');
    return {kind: 'file', name: bounded(data.name, MAX_FILE_NAME_BYTES), sha256: digest};
  }
  if (data.kind === 'run') {
    only(data, ['kind', 'id']);
    return {kind: 'run', id: bounded(data.id, MAX_NAME_BYTES)};
  }
  throw new CortexError('INVALID_INPUT');
}

export function checkEpisode(input: unknown): {key: string; episode: Episode} {
  const data = object(input);
  only(data, INPUT_KEYS);
  const text = (value: unknown, size: number) => value === undefined ? 'unknown' : bounded(value, size);
  const verdict = data.verdict === undefined ? 'unknown' : VERDICTS.find(name => name === data.verdict);
  if (verdict === undefined) throw new CortexError('INVALID_INPUT');
  return {key: bounded(data.idempotency_key, 256), episode: {
    intent: text(data.intent, MAX_TEXT_BYTES), reporter: text(data.reporter, MAX_NAME_BYTES),
    observed: text(data.observed, MAX_TEXT_BYTES), evidence: list(data.evidence, MAX_EVIDENCE, proof), verdict,
    uncertainty: text(data.uncertainty, MAX_TEXT_BYTES),
    date: data.date === undefined ? 'unknown' : timestamp(data.date),
    project: labelsFrom({project: data.project}).project ?? 'unknown',
    notes: list(data.notes, MAX_NOTES, note => {
      only(note, ['record_id', 'version']);
      return {record_id: bounded(note.record_id, MAX_NAME_BYTES), version: integer(note.version, 1, 2)};
    }),
  }};
}

const basisOf = (episode: Episode): EpisodeView['basis'] => episode.evidence === 'unknown' ? 'told' : 'observed';
const noteIds = (episode: Episode) => episode.notes === 'unknown' ? [] : episode.notes.map(note => note.record_id);

// Every string that is kept and that someone wrote, by the field it is in.
function written(key: string, episode: Episode): Array<[string, string]> {
  const proofs = episode.evidence === 'unknown' ? [] :
    episode.evidence.flatMap(item => item.kind === 'file' ? [item.name] : item.kind === 'run' ? [item.id] : []);
  const fields: Array<[string, string]> = [['intent', episode.intent], ['reporter', episode.reporter],
    ['observed', episode.observed], ['uncertainty', episode.uncertainty], ['project', episode.project]];
  // What was not given holds no text of anyone, even if a withdrawn note said just `unknown`.
  return [['idempotency_key', key], ...fields.filter(([, value]) => value !== 'unknown'),
    ...proofs.map((value): [string, string] => ['evidence', value])];
}

// Whether a text says another one whole, word by word, whatever the spaces, capitals, accents and punctuation.
const words = (text: string) => ` ${loose(text).split(/[^\p{L}\p{N}]+/u).filter(Boolean).join(' ')} `;
const says = (text: string, other: string) => words(other).trim() !== '' && words(text).includes(words(other));

// SQLite keeps this number at byte 68 of its header: it tells an episode file from every other database.
const APPLICATION_ID = 0x43584550;
const MAGIC = 'SQLite format 3\0';

const notAnEpisodeStore = () => new CortexError('INVALID_INPUT', 'NOT_AN_EPISODE_STORE: that file is not an episode ' +
  'file. It was left as it was. Name an episode file, or a path where there is nothing yet');

// Looks at the file without handing it to SQLite, so that nothing else is ever touched: a main database, a
// proposal store, an empty file or anything else is refused as it is. Gives what identifies the file.
function lookAt(path: string): {dev: bigint; ino: bigint} {
  let fd: number;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch (error) {
    const {code} = error as NodeJS.ErrnoException;
    if (code === 'ELOOP') throw new CortexError('INVALID_INPUT', 'the episode file is a symbolic link');
    if (code === 'ENOENT') throw new CortexError('UNAVAILABLE', 'there is no episode file at that path');
    throw new CortexError('UNAVAILABLE', undefined, error);
  }
  try {
    const file = fstatSync(fd, {bigint: true});
    if (!file.isFile()) throw notAnEpisodeStore();
    const header = Buffer.alloc(72);
    if (readSync(fd, header, 0, header.length, 0) < header.length || header.toString('latin1', 0, MAGIC.length) !== MAGIC ||
        header.readUInt32BE(68) !== APPLICATION_ID) throw notAnEpisodeStore();
    if ((Number(file.mode) & 0o077) !== 0) {
      throw new CortexError('UNAVAILABLE', 'the episode file is not reserved to its owner (chmod 600)');
    }
    return file;
  } finally {
    closeSync(fd);
  }
}

const SCHEMA = `
  CREATE TABLE episodes (
    id TEXT PRIMARY KEY, principal TEXT NOT NULL, namespace TEXT NOT NULL, request_key TEXT NOT NULL,
    payload_hash TEXT NOT NULL, payload TEXT NOT NULL, UNIQUE(principal, namespace, request_key)
  ) STRICT;
  CREATE TABLE binding (one INTEGER PRIMARY KEY CHECK (one = 1), main_path TEXT NOT NULL) STRICT;
`;

// Made by the first lesson: a file of episodes alone stays as it was.
const LESSONS = `
  CREATE TABLE IF NOT EXISTS lessons (
    id TEXT PRIMARY KEY, principal TEXT NOT NULL, namespace TEXT NOT NULL, payload TEXT NOT NULL
  ) STRICT;
`;

// A new file is built aside and given its name whole, so that nobody sees half of one, and two processes that
// create it at once end with one.
function create(path: string, mainPath: string) {
  const draft = `${path}.new-${randomUUID()}`;
  try {
    closeSync(openSync(draft, 'wx', 0o600));
    const db = new DatabaseSync(draft);
    try {
      db.exec(`PRAGMA application_id = ${APPLICATION_ID}; ${SCHEMA}`);
      db.prepare('INSERT INTO binding VALUES(1, ?)').run(mainPath);
    } finally {
      db.close();
    }
    try {
      linkSync(draft, path);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    }
  } catch (error) {
    throw new CortexError('UNAVAILABLE', 'the episode file could not be created', error);
  } finally {
    try { unlinkSync(draft); } catch { /* it was never made */ }
  }
}

export type EpisodeOptions = {
  mainPath: string;
  // The main database, opened read-only by the caller.
  main: Store;
  // Creates the file when there is none. Only `record` asks for it.
  create?: boolean;
  // May lower the ceiling, never raise it.
  maxEpisodes?: number;
  // Test seam: runs inside the transaction that records, before COMMIT.
  beforeCommit?: () => void;
};

type Row = {id: string; namespace: string; request_key: string; payload: string};
type LessonRow = {id: string; namespace: string; payload: string};

export class EpisodeStore {
  private readonly db: DatabaseSync;
  private readonly main: Store;
  private readonly maxEpisodes: number;
  private readonly beforeCommit?: () => void;

  constructor(path: string, options: EpisodeOptions) {
    this.main = options.main;
    this.maxEpisodes = options.maxEpisodes === undefined ? MAX_EPISODES : integer(options.maxEpisodes, 1, MAX_EPISODES);
    this.beforeCommit = options.beforeCommit;
    refuseMainDatabase(path, options.mainPath);
    // SQLite deletes what it finds under these names beside a database, so an episode file there would be lost.
    if (/-(wal|shm|journal)$/i.test(path)) {
      throw new CortexError('INVALID_INPUT', 'the episode file may not be named as a companion of a database ' +
        '(-wal, -shm or -journal)');
    }
    const mainPath = realpathSync(options.mainPath);
    if (options.create && !lstatSync(path, {throwIfNoEntry: false})) create(path, mainPath);
    const seen = lookAt(path);
    try {
      this.db = new DatabaseSync(path);
    } catch (error) {
      throw new CortexError('UNAVAILABLE', undefined, error);
    }
    try {
      const now = lstatSync(path, {bigint: true});
      if (now.dev !== seen.dev || now.ino !== seen.ino) throw new CortexError('INVALID_INPUT', 'the episode file changed while it was opened');
      // A deleted episode is overwritten in the file, not only unlinked from its table.
      this.db.exec(`PRAGMA busy_timeout = ${BUSY_MS}; PRAGMA secure_delete = ON`);
      if (this.db.prepare('SELECT main_path FROM binding').get()?.main_path !== mainPath) {
        throw new CortexError('UNAVAILABLE', 'EPISODE_STORE_MISMATCH: this episode file belongs to another database');
      }
    } catch (error) {
      this.db.close();
      throw error instanceof CortexError ? error : new CortexError('UNAVAILABLE', undefined, error);
    }
  }

  close() {
    this.db.close();
  }

  // The ids of the episodes that may no longer be shown: they name a note that was withdrawn, or hold its text.
  // `own` is the namespace of the command, the only one it may be told about.
  private withdrawn(rows: Row[], own: string): Set<string> {
    const found = new Set<string>();
    for (const namespace of new Set(rows.map(row => row.namespace))) {
      const held = rows.filter(row => row.namespace === namespace).map(row => {
        const episode = JSON.parse(row.payload) as Episode;
        return {id: row.id, notes: noteIds(episode), texts: written(row.request_key, episode).map(([, text]) => text)};
      });
      const gone = this.main.withdrawnAmong(namespace, held.flatMap(item => item.notes), held.flatMap(item => item.texts),
        {quiet: namespace !== own});
      for (const item of held) {
        if (item.notes.some(id => gone.notes.has(id)) || item.texts.some(text => gone.texts.has(text))) found.add(item.id);
      }
    }
    return found;
  }

  private rows(where = '', ...params: string[]): Row[] {
    return this.db.prepare(`SELECT id, namespace, request_key, payload FROM episodes ${where} ORDER BY rowid`)
      .all(...params) as Row[];
  }

  private lessonRows(where = '', ...params: string[]): LessonRow[] {
    if (!this.db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='lessons'").get()) return [];
    return this.db.prepare(`SELECT id, namespace, payload FROM lessons ${where} ORDER BY rowid`).all(...params) as LessonRow[];
  }

  // The lessons that go when these episodes do: none of their episodes is left, or they say what one of those that go
  // said and none of those left does.
  private unheld(lessons: LessonRow[], rows: Row[], gone: ReadonlySet<string>): Set<string> {
    const kept = new Map(rows.map(row => [row.id, row]));
    return new Set(lessons.filter(row => {
      const lesson = JSON.parse(row.payload) as Lesson;
      const cited = lesson.episodes.flatMap(id => kept.get(id) ?? []);
      const texts = (which: boolean) => cited.filter(episode => gone.has(episode.id) === which)
        .flatMap(episode => written(episode.request_key, JSON.parse(episode.payload) as Episode).slice(1).map(([, text]) => text));
      const left = texts(false);
      return cited.every(episode => gone.has(episode.id)) ||
        texts(true).some(text => says(lessonText(lesson), text) && !left.some(other => says(other, text)));
    }).map(row => row.id));
  }

  // Those, and the ones that hold a withdrawn text themselves. `gone` are the episodes that `withdrawn` found.
  private fallen(lessons: LessonRow[], rows: Row[], gone: ReadonlySet<string>, own: string): Set<string> {
    const found = this.unheld(lessons, rows, gone);
    for (const namespace of new Set(lessons.map(row => row.namespace))) {
      const held = lessons.filter(row => row.namespace === namespace && !found.has(row.id)).map(row => {
        const lesson = JSON.parse(row.payload) as Lesson;
        return {id: row.id, texts: [lessonText(lesson), ...(lesson.project === 'unknown' ? [] : [lesson.project])]};
      });
      const texts = this.main.withdrawnAmong(namespace, [], held.flatMap(item => item.texts), {quiet: namespace !== own}).texts;
      for (const item of held) if (item.texts.some(text => texts.has(text))) found.add(item.id);
    }
    return found;
  }

  private remove(table: 'episodes' | 'lessons', ids: Iterable<string>) {
    const remove = this.db.prepare(`DELETE FROM ${table} WHERE id=?`);
    for (const id of ids) remove.run(id);
  }

  transaction<T>(apply: () => T): T {
    try {
      this.db.exec('BEGIN IMMEDIATE');
    } catch (error) {
      throw databaseError(error);
    }
    try {
      const value = apply();
      this.db.exec('COMMIT');
      return value;
    } catch (error) {
      try { this.db.exec('ROLLBACK'); } catch { /* the original error is the one to report */ }
      throw error instanceof CortexError ? error : new CortexError('UNAVAILABLE', undefined, error);
    }
  }

  // Run by every write: what was withdrawn since leaves the file, whatever scope the write is of. Looking for it
  // takes long, so it is done before the write lock is taken. An episode is never changed, only added or deleted,
  // and one added meanwhile is looked at by the next write.
  private purge(own: string): number {
    let rows: Row[], lessons: LessonRow[];
    try {
      [rows, lessons] = [this.rows(), this.lessonRows()];
    } catch (error) {
      throw databaseError(error);
    }
    const gone = this.withdrawn(rows, own);
    const fallen = this.fallen(lessons, rows, gone, own);
    if (gone.size + fallen.size === 0) return 0;
    return this.transaction(() => {
      this.remove('episodes', gone);
      if (fallen.size > 0) this.remove('lessons', fallen);
      return gone.size + fallen.size;
    });
  }

  // For a write that is not `record` nor `forget`: what was withdrawn since leaves the file first.
  clean(scope: Scope) {
    if (this.purge(scopeFrom(scope).namespace) > 0) this.compact();
  }

  // Leaves no copy of what was deleted in the parts of a page that are not in use. Best effort: the rows are
  // already overwritten (`secure_delete`).
  private compact() {
    try { this.db.exec('VACUUM'); } catch { /* another process is reading; see above */ }
  }

  record(scope: Scope, input: unknown): EpisodeReceipt {
    const {principal, namespace} = scopeFrom(scope);
    const {key, episode} = checkEpisode(input);
    // Before the refusal: a record that is refused is still a write that takes the withdrawn ones out.
    if (this.purge(namespace) > 0) this.compact();
    refuseWithdrawn(this.main, namespace, key, episode);
    const hash = sha(episode);
    return this.transaction(() => {
      const existing = this.db.prepare('SELECT id, payload_hash, payload FROM episodes WHERE principal=? AND namespace=? AND request_key=?')
        .get(principal, namespace, key);
      if (existing) {
        if (existing.payload_hash !== hash) throw new CortexError('CONFLICT');
        return {episode_id: String(existing.id), basis: basisOf(JSON.parse(String(existing.payload)))};
      }
      if (Number(this.db.prepare('SELECT count(*) AS n FROM episodes').get()!.n) >= this.maxEpisodes) {
        throw new CortexError('LIMIT_EXCEEDED', `EPISODES_FULL: the episode file holds ${this.maxEpisodes} episodes, its ` +
          'ceiling. Nothing was recorded and nothing was deleted. Run `cortex episodes forget` on those no longer ' +
          'needed, or name another file');
      }
      const id = randomUUID();
      this.db.prepare('INSERT INTO episodes VALUES(?,?,?,?,?,?)').run(id, principal, namespace, key, hash, JSON.stringify(episode));
      this.beforeCommit?.();
      return {episode_id: id, basis: basisOf(episode)};
    });
  }

  private views(where: string, ...params: string[]): EpisodeView[] {
    // The first parameters of every read are the principal and the namespace.
    return this.shown(this.rows(where, ...params), params[1]);
  }

  private shown(rows: Row[], own: string, gone = this.withdrawn(rows, own)): EpisodeView[] {
    return rows.filter(row => !gone.has(row.id)).map(row => {
      const episode = JSON.parse(row.payload) as Episode;
      return {episode_id: row.id, intent: episode.intent, reporter: episode.reporter, observed: episode.observed,
        basis: basisOf(episode), evidence: episode.evidence, verdict: episode.verdict, uncertainty: episode.uncertainty,
        date: episode.date, project: episode.project, notes: episode.notes};
    });
  }

  list(scope: Scope): EpisodeView[] {
    const {principal, namespace} = scopeFrom(scope);
    return this.views('WHERE principal=? AND namespace=?', principal, namespace);
  }

  // The lessons kept for this scope that may still be shown, each with its episodes and the others that wanted the same in
  // the same project. With `ids`, only those, and nothing else is looked at.
  lessons(scope: Scope, ids?: string[]): Array<{lesson: LessonView; episodes: EpisodeView[]}> {
    const {principal, namespace} = scopeFrom(scope);
    const lessons = this.lessonRows('WHERE principal=? AND namespace=?', principal, namespace)
      .filter(row => ids === undefined || ids.includes(row.id));
    if (lessons.length === 0) return [];
    const every = this.rows('WHERE principal=? AND namespace=?', principal, namespace)
      .map(row => ({row, episode: JSON.parse(row.payload) as Episode}));
    const near = new Map(lessons.map(({id, payload}) => {
      const {episodes, project} = JSON.parse(payload) as Lesson;
      const wanted = new Set(every.filter(({row, episode}) => episodes.includes(row.id) && episode.intent !== 'unknown')
        .map(({episode}) => loose(episode.intent)));
      return [id, new Set(every.filter(({row, episode}) => episodes.includes(row.id) ||
        (episode.project === project && wanted.has(loose(episode.intent)))).map(({row}) => row.id))];
    }));
    const rows = every.map(({row}) => row).filter(row => [...near.values()].some(set => set.has(row.id)));
    const gone = this.withdrawn(rows, namespace);
    const fallen = this.fallen(lessons, rows, gone, namespace);
    const views = this.shown(rows, namespace, gone);
    return lessons.filter(row => !fallen.has(row.id)).map(row => ({lesson: {...JSON.parse(row.payload) as Lesson, lesson_id: row.id},
      episodes: views.filter(view => near.get(row.id)!.has(view.episode_id))}));
  }

  // Inside `transaction`, once its texts have been looked at (`refuseWithdrawnLesson`).
  addLesson(scope: Scope, lesson: Lesson): string {
    const {principal, namespace} = scopeFrom(scope);
    const here = this.db.prepare('SELECT 1 FROM episodes WHERE id=? AND principal=? AND namespace=?');
    if (!lesson.episodes.every(id => here.get(id, principal, namespace))) throw new CortexError('NOT_FOUND');
    this.db.exec(LESSONS);
    if (Number(this.db.prepare('SELECT count(*) AS n FROM lessons').get()!.n) >= MAX_LESSONS) {
      throw new CortexError('LIMIT_EXCEEDED', `LESSONS_FULL: the episode file holds ${MAX_LESSONS} lessons, answered or not, its ` +
        'ceiling. Nothing was added. Forget the episodes of those no longer needed, or name another file');
    }
    const id = randomUUID();
    this.db.prepare('INSERT INTO lessons VALUES(?,?,?,?)').run(id, principal, namespace, JSON.stringify(lesson));
    return id;
  }

  show(scope: Scope, id: string): EpisodeView {
    const {principal, namespace} = scopeFrom(scope);
    const [found] = this.views('WHERE principal=? AND namespace=? AND id=?', principal, namespace, bounded(id, MAX_NAME_BYTES));
    if (!found) throw new CortexError('NOT_FOUND');
    return found;
  }

  // Needs no key and no ledger to delete what it is asked to: that comes first. Taking out what was withdrawn
  // follows, and when it cannot be known the reads refuse to show anything anyway.
  forget(scope: Scope, id: string): void {
    const {principal, namespace} = scopeFrom(scope);
    const wanted = bounded(id, MAX_NAME_BYTES);
    const deleted = this.transaction(() => {
      const mine = 'WHERE principal=? AND namespace=?';
      const lessons = this.lessonRows(mine, principal, namespace);
      const unheld = this.unheld(lessons, this.rows(mine, principal, namespace), new Set([wanted]));
      const {changes} = this.db.prepare(`DELETE FROM episodes ${mine} AND id=?`).run(principal, namespace, wanted);
      if (unheld.size > 0) this.remove('lessons', unheld);
      return Number(changes);
    });
    let purged = 0;
    try {
      purged = this.purge(namespace);
    } catch (error) {
      if (!(error instanceof CortexError && error.detail?.startsWith('WITHDRAWAL_'))) throw error;
    }
    if (deleted + purged > 0) this.compact();
    if (deleted === 0) throw new CortexError('NOT_FOUND');
  }
}

// Before anything is written: the episode may not name a withdrawn note nor hold a withdrawn text. The refusal
// names the field and the notes, never the text. A note must exist in the namespace.
export function refuseWithdrawn(main: Store, namespace: string, key: string, episode: Episode) {
  const texts = written(key, episode);
  const gone = main.withdrawnAmong(namespace, noteIds(episode), texts.map(([, text]) => text));
  if (gone.notes.size > 0) {
    throw new WithdrawnBefore([...gone.notes], 'the episode names a note that was withdrawn. Nothing was recorded');
  }
  const held = texts.find(([, text]) => gone.texts.has(text));
  if (held) {
    throw new CortexError('WITHDRAWN_BEFORE', `the field ${held[0]} holds a text that was withdrawn. Nothing was recorded`);
  }
  for (const record_id of noteIds(episode)) main.execute({principal: '', namespace}, 'get', {record_id});
}

// The same for a lesson, whose episodes were looked at when they were read. `at` is its place in what was proposed.
export function refuseWithdrawnLesson(main: Store, namespace: string, lesson: Lesson, at: number) {
  const {statement, applies_when, not_when, project} = lesson;
  const fields: Array<[string, string]> = [['statement', statement], ['applies_when', applies_when], ['not_when', not_when],
    ['project', project]].filter(([, text]) => text !== 'unknown') as Array<[string, string]>;
  const texts: Array<[string, string]> = [...fields, ['text', lessonText(lesson)]];
  const gone = main.withdrawnAmong(namespace, [], texts.map(([, text]) => text)).texts;
  const held = texts.find(([, text]) => gone.has(text));
  if (held) {
    throw new CortexError('WITHDRAWN_BEFORE', `the field ${held[0]} of lesson ${at + 1} holds a text that was withdrawn. Nothing was proposed`);
  }
}
