// SC-019: the tidy tray. What Cortex proposes about notes that already exist, and what the person answered. It lives in tables
// of its own inside the proposal store, never in the main database, and holds references only: which notes, at which version,
// of which kind, for which reason of a closed list and who says so. Never a text nor a hash of one, so the hashes of what a
// person was shown are not kept either. Of a candidate lesson it holds the identifier; its text is with the episodes. Nothing here changes a note: that is src/tidy_apply.ts.
import { createHash, randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { CortexError } from './errors.ts';
import { ProposalStore } from './proposal_store.ts';
import type { Scope } from './schema.ts';
import { bounded, integer, object, scopeFrom, type Standing, type Store, type TidyReceipt } from './store.ts';

// In the order they are offered, the clearest first, with the reasons each one admits and how many notes it is about.
export const KINDS = {
  repeated: {reasons: ['same_text'], notes: 2},
  similar: {reasons: ['spacing_or_accents', 'few_words'], notes: 2},
  same_idea: {reasons: ['same_meaning'], notes: 2},
  contradiction: {reasons: ['conflict', 'newer_data'], notes: 2},
  past_date: {reasons: ['date_passed'], notes: 1},
  // SC-004 A1: a candidate lesson. It is about no note yet, and only src/lessons.ts proposes one (`proposeLesson`).
  lesson: {reasons: ['from_episodes'], notes: 0},
} as const;
export type Kind = keyof typeof KINDS;
export type Reason = typeof KINDS[Kind]['reasons'][number];
export const KIND_NAMES = Object.keys(KINDS) as Kind[];

export const MAX_WAITING = 50;
const MAX_CANDIDATES = 4096;
// The name of a model as its provider writes it: no spaces, so that no sentence fits in it.
const MODEL = /^[A-Za-z0-9][\w.:\/@+-]{0,127}$/;

// Who proposes: a rule of Cortex or a model, by its name.
export type Source = 'rule' | {model: string};
// What the tray has of a lesson: its identifier, the episode file with its text and, once answered, the episodes of its card.
export type LessonRef = {lesson_id: string; file: string; seen: string[]};
// An episode as `cortex episodes` gives it.
export type LessonEpisode = {episode_id: string; intent: string; reporter: string; observed: string; basis: string; evidence: unknown;
  verdict: string; uncertainty: string; date: string; project: string; notes: unknown};
// A lesson as the person is shown it; null is what is not known. `text` and `source_ref` are what a yes saves. `cases` are the
// episodes that hold it, those with the same proof as one, and `told` the ones without a proof. The rest wanted the same.
export type LessonShown = {statement: string; applies_when: string | null; not_when: string | null; project: string | null; text: string;
  source_ref: string; observed_at: string | null; cases: number; told: number; episodes: LessonEpisode[]; ended_otherwise: LessonEpisode[];
  inconclusive: LessonEpisode[]; ended_alike: LessonEpisode[]};
// The lessons of one episode file, those that may still be shown.
export type LessonsHeld = (scope: Scope, ids: string[]) => Map<string, LessonShown>;
// Opens that file for as long as `use` runs; with `hold`, nobody else changes it meanwhile. The tray does not know how: who opens
// it says it, so that what never shows a lesson does not load the episodes.
export type LessonReader = <T>(main: Store, file: string, use: (held: LessonsHeld) => T, hold?: boolean) => T;

// A proposal. Of two notes that say the very same (`repeated`), the first one is the one that would stay.
export type Candidate = {kind: Exclude<Kind, 'lesson'>; reason: Exclude<Reason, 'from_episodes'>; notes: Array<{record_id: string; version: number}>};
export type State = 'waiting' | 'applied' | 'both' | 'rejected' | 'undone';
export type TidyRow = Pick<Candidate, 'notes'> & {kind: Kind; reason: Reason; lesson: LessonRef | null; proposal_id: string;
  said_by: {source: 'rule' | 'model' | 'person'; model: string | null}; proposed_at: string;
  state: State; answer: string | null; subject: string | null; batch_id: string | null; position: number | null; answered_at: string | null};
export type Proposed = {added: string[]; already_waiting: number; answered_before: number; not_in_force: number; not_repeated: number; left_out: number};
export type Batch = {batch_id: string; kind: Kind; applied_at: string;
  cards: Array<{proposal_id: string; state: 'applied' | 'undone'; answer: string; record_ids: string[]}>};
export type Summary = {waiting: number; max: number; kinds: Record<Kind, number>; left_out: number;
  // Lessons that wait and cannot be read now: their episode file is not there, or this program does not read them.
  out_of_reach: number; batches: Batch[]};

const quoted = (names: string[]) => names.map(name => `'${name}'`).join(',');
// `notes` in the order they were proposed; `pair`, the same in an order that does not depend on who proposes.
const PROPOSALS = `
  CREATE TABLE IF NOT EXISTS tidy_proposals (
    id TEXT PRIMARY KEY, principal TEXT NOT NULL, namespace TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN (${quoted(KIND_NAMES)})),
    reason TEXT NOT NULL CHECK (reason IN (${quoted(KIND_NAMES.flatMap(kind => [...KINDS[kind].reasons]))})),
    source TEXT NOT NULL CHECK (source IN ('rule','model','person')), model TEXT,
    notes TEXT NOT NULL, pair TEXT NOT NULL, proposed_at TEXT NOT NULL,
    state TEXT NOT NULL CHECK (state IN ('waiting','applied','both','rejected','undone')),
    answer TEXT, subject TEXT, batch_id TEXT, position INTEGER, answered_at TEXT
  ) STRICT;
`;
const SCHEMA = `
  ${PROPOSALS}
  CREATE INDEX IF NOT EXISTS tidy_by_pair ON tidy_proposals(principal, namespace, kind, pair);
  CREATE INDEX IF NOT EXISTS tidy_by_state ON tidy_proposals(principal, namespace, state);
  CREATE TABLE IF NOT EXISTS tidy_passes (
    principal TEXT NOT NULL, namespace TEXT NOT NULL, source TEXT NOT NULL, left_out INTEGER NOT NULL, ended_at TEXT NOT NULL,
    PRIMARY KEY(principal, namespace, source)
  ) STRICT;
  CREATE TABLE IF NOT EXISTS tidy_lessons (
    proposal_id TEXT PRIMARY KEY, lesson_id TEXT NOT NULL, file TEXT NOT NULL, seen TEXT NOT NULL
  ) STRICT;
`;

export function only(data: Record<string, unknown>, keys: string[]) {
  if (Object.keys(data).some(key => !keys.includes(key))) throw new CortexError('INVALID_INPUT');
}

export function kindFrom(value: unknown): Kind {
  const kind = KIND_NAMES.find(name => name === value);
  if (kind === undefined) throw new CortexError('INVALID_INPUT');
  return kind;
}

function candidateFrom(value: unknown): Candidate {
  const data = object(value);
  only(data, ['kind', 'reason', 'notes']);
  const kind = kindFrom(data.kind);
  if (kind === 'lesson') throw new CortexError('INVALID_INPUT');
  const reason = (KINDS[kind].reasons as readonly Candidate['reason'][]).find(name => name === data.reason);
  if (reason === undefined || !Array.isArray(data.notes) || data.notes.length !== KINDS[kind].notes) throw new CortexError('INVALID_INPUT');
  const notes = data.notes.map(item => {
    const note = object(item);
    only(note, ['record_id', 'version']);
    return {record_id: bounded(note.record_id, 128), version: integer(note.version, 1, Number.MAX_SAFE_INTEGER)};
  });
  if (new Set(notes.map(note => note.record_id)).size !== notes.length) throw new CortexError('INVALID_INPUT');
  return {kind, reason, notes};
}

const pairOf = (notes: Candidate['notes']) => JSON.stringify(notes.map(note => [note.record_id, note.version]).sort(([a], [b]) => a! < b! ? -1 : 1));
const idsOf = ({notes}: Pick<Candidate, 'notes'>) => notes.map(note => note.record_id);
// The notes that an answered card is about: of a lesson, the one it became.
export const notesOf = (row: TidyRow) => row.kind !== 'lesson' ? idsOf(row) : row.subject === null ? [] : [row.subject];
const modelFrom = (value: unknown) => {
  if (typeof value !== 'string' || !MODEL.test(value)) throw new CortexError('INVALID_INPUT');
  return value;
};
const current = (notes: Candidate['notes'], now: Map<string, Standing>) =>
  notes.every(note => note.version === 1 && now.get(note.record_id) === 'current');

// The same cards sent again are the same batch, so that an order repeated after a cut goes on with it.
export const batchIdOf = (ids: string[]) => createHash('sha256').update(JSON.stringify(['tidy', ...ids])).digest('hex').slice(0, 32);

function rowFrom(row: Record<string, unknown>): TidyRow {
  const notes = (JSON.parse(String(row.notes)) as Array<[string, number]>).map(([record_id, version]) => ({record_id, version}));
  const lesson = row.lesson_id === null ? null :
    {lesson_id: String(row.lesson_id), file: String(row.file), seen: JSON.parse(String(row.seen)) as string[]};
  return {proposal_id: String(row.id), kind: row.kind as Kind, reason: row.reason as Reason, notes, lesson,
    said_by: {source: row.source as TidyRow['said_by']['source'], model: row.model as string | null}, proposed_at: String(row.proposed_at),
    state: row.state as State, answer: row.answer as string | null, subject: row.subject as string | null,
    batch_id: row.batch_id as string | null, position: row.position as number | null, answered_at: row.answered_at as string | null};
}

// Without `lessons` the tray counts the lessons that wait and shows none.
export type TidyOptions = {mainPath: string; busyMs?: number; lessons?: LessonReader};
// The lessons that wait and are gone from their file, and those of a file that cannot be read, with why.
type Fallen = {gone: Set<string>; away: Map<string, unknown>};

// Every method takes the open main database, which it only reads, and the person it answers to: the proposals of another
// principal or namespace are as if they were not there.
export class TidyStore {
  private readonly db: DatabaseSync;
  private readonly reader?: LessonReader;

  constructor(path: string, {lessons, ...options}: TidyOptions) {
    this.reader = lessons;
    this.db = ProposalStore.open(path, options);
    try {
      this.widen();
      this.db.exec(SCHEMA);
    } catch (error) {
      this.db.close();
      throw new CortexError('UNAVAILABLE', undefined, error);
    }
  }

  close() {
    this.db.close();
  }

  // A tray from before the lessons is built again, with all that it has: SQLite cannot change a CHECK in place.
  private widen() {
    const narrow = () => {
      const sql = this.db.prepare("SELECT sql FROM sqlite_schema WHERE type='table' AND name='tidy_proposals'").get()?.sql;
      return sql !== undefined && !String(sql).includes("'lesson'");
    };
    if (!narrow()) return;
    this.transaction(() => {
      if (!narrow()) return;
      this.db.exec(`
        ALTER TABLE tidy_proposals RENAME TO tidy_proposals_before;
        ${PROPOSALS}
        INSERT INTO tidy_proposals SELECT * FROM tidy_proposals_before ORDER BY rowid;
        DROP TABLE tidy_proposals_before;
      `);
    });
  }

  // One write of the tray. What the main database is asked to do inside it stands on its own: a cut in between is put right by
  // the next `settle`, from the receipts of that database.
  transaction<T>(apply: () => T): T {
    try {
      this.db.exec('BEGIN IMMEDIATE');
      const value = apply();
      this.db.exec('COMMIT');
      return value;
    } catch (error) {
      try { this.db.exec('ROLLBACK'); } catch { /* the original error is the one to report */ }
      throw error instanceof CortexError ? error : new CortexError('UNAVAILABLE', undefined, error);
    }
  }

  private rows(scope: Scope, where: string, ...bind: string[]): TidyRow[] {
    return this.db.prepare(`SELECT p.*, l.lesson_id, l.file, l.seen FROM tidy_proposals AS p LEFT JOIN tidy_lessons AS l ON l.proposal_id=p.id
      WHERE principal=? AND namespace=? AND ${where} ORDER BY p.rowid`)
      .all(scope.principal, scope.namespace, ...bind).map(rowFrom);
  }

  // What the main database has already applied or undone of these cards is so here too.
  private settle(main: Store, scope: Scope) {
    const open = this.rows(scope, "state IN ('waiting','applied')");
    const done = main.tidied(scope, open.map(row => row.proposal_id));
    for (const {proposal_id, state} of open) {
      const held = done.get(proposal_id);
      if (!held) continue;
      if (state === 'waiting') this.applied(proposal_id, held.applied);
      if (held.undone) this.undone(proposal_id);
    }
    // A lesson is accepted as any proposal, and its receipt says only which note it became: the rest was planned before.
    const lessons = new Map(open.filter(row => row.kind === 'lesson' && row.state === 'waiting').map(row => [row.proposal_id, row]));
    if (lessons.size === 0) return;
    for (const [id, receipt] of main.acceptances([...lessons.keys()].map(id => ({...scope, id})))) {
      const {batch_id, position, answered_at} = lessons.get(id)!;
      this.answered(id, 'applied', 'approve', receipt.record_id, batch_id ?? batchIdOf([id]), position ?? 0, answered_at ?? undefined);
    }
  }

  // Runs `use` with the lessons of a file.
  withLessons<T>(main: Store, file: string, use: (held: LessonsHeld) => T, hold = false): T {
    if (!this.reader) throw new CortexError('UNAVAILABLE', 'the lessons of the tray are not shown here. Use: cortex ordenar ver <scope.json> ' +
      '<database> <proposal-store> lesson');
    return this.reader(main, file, use, hold);
  }

  // Those of these lessons that may still be shown, by proposal. `failed` takes the files that cannot be read.
  shownLessons(main: Store, scope: Scope, rows: TidyRow[], failed: (rows: TidyRow[], error: unknown) => void): Map<string, LessonShown> {
    const found = new Map<string, LessonShown>();
    for (const file of new Set(rows.map(row => row.lesson!.file))) {
      const own = rows.filter(row => row.lesson!.file === file);
      try {
        const cards = this.withLessons(main, file, held => held(scope, own.map(row => row.lesson!.lesson_id)));
        for (const row of own) if (cards.has(row.lesson!.lesson_id)) found.set(row.proposal_id, cards.get(row.lesson!.lesson_id)!);
      } catch (error) {
        if (!(error instanceof CortexError)) throw error;
        failed(own, error);
      }
    }
    return found;
  }

  // Asked before the tray is locked, since looking for withdrawn texts takes long.
  private fallen(main: Store, scope: Scope): Fallen {
    const waiting = this.rows(scope, "state='waiting' AND kind='lesson'");
    const away = new Map<string, unknown>();
    const there = this.shownLessons(main, scope, waiting, (rows, error) => { for (const row of rows) away.set(row.proposal_id, error); });
    return {gone: new Set(waiting.map(row => row.proposal_id).filter(id => !there.has(id) && !away.has(id))), away};
  }

  // A proposal goes by itself when any of its notes is no longer the one it was about.
  // Gives those left that can be shown.
  private prune(main: Store, scope: Scope, {gone, away}: Fallen): TidyRow[] {
    const waiting = this.rows(scope, "state='waiting'");
    const now = main.tidyStandings(scope.namespace, waiting.map(idsOf));
    return waiting.filter((row, i) => {
      if (current(row.notes, now[i]) && !gone.has(row.proposal_id)) return !away.has(row.proposal_id);
      this.drop(row.proposal_id);
      return false;
    });
  }

  drop(id: string) {
    this.db.prepare("DELETE FROM tidy_proposals WHERE id=? AND state='waiting'").run(id);
    this.db.prepare('DELETE FROM tidy_lessons WHERE proposal_id=? AND proposal_id NOT IN (SELECT id FROM tidy_proposals)').run(id);
  }

  // What the answer to a lesson is going to be, kept before the database is written: after a cut, `settle` has it from here.
  planned(id: string, batchId: string, position: number, seen: string[]) {
    this.db.prepare("UPDATE tidy_proposals SET batch_id=?, position=?, answered_at=? WHERE id=? AND state='waiting'")
      .run(batchId, position, new Date().toISOString(), id);
    this.db.prepare('UPDATE tidy_lessons SET seen=? WHERE proposal_id=?').run(JSON.stringify(seen), id);
  }

  applied(id: string, {answer, kept, left, batch_id, position, at}: TidyReceipt) {
    this.answered(id, 'applied', answer, answer === 'neither' ? null : kept ?? left[0], batch_id, position, at);
  }

  answered(id: string, state: 'applied' | 'both' | 'rejected', answer: string, subject: string | null, batchId: string,
           position: number, at = new Date().toISOString()) {
    this.db.prepare(`UPDATE tidy_proposals SET state=?, answer=?, subject=?, batch_id=?, position=?, answered_at=? WHERE id=? AND state='waiting'`)
      .run(state, answer, subject, batchId, position, at, id);
  }

  undone(id: string) {
    this.db.prepare("UPDATE tidy_proposals SET state='undone' WHERE id=? AND state='applied'").run(id);
  }

  // Adds proposals from one source. The whole call is refused if any is malformed. What the person already answered of the same
  // notes and kind is not asked again, whoever proposes it now and in whatever order, and past MAX_WAITING they are left out, the
  // last ones first: `left_out` says how many, and `summary` goes on saying it until this source proposes again.
  propose(main: Store, owner: Scope, source: Source, items: Candidate[]): Proposed {
    const scope = scopeFrom(owner);
    const model = source === 'rule' ? null : modelFrom(object(source).model);
    if (!Array.isArray(items) || items.length > MAX_CANDIDATES) throw new CortexError('INVALID_INPUT');
    const candidates = items.map(candidateFrom);
    const fallen = this.fallen(main, scope);
    return this.transaction(() => {
      this.settle(main, scope);
      const waiting = this.prune(main, scope, fallen);
      const said: Proposed = {added: [], already_waiting: 0, answered_before: 0, not_in_force: 0, not_repeated: 0, left_out: 0};
      const now = main.tidyStandings(scope.namespace, candidates.map(idsOf));
      let room = Math.max(0, MAX_WAITING - waiting.length);
      const at = new Date().toISOString();
      candidates.forEach((candidate, i) => {
        const {kind, reason, notes} = candidate;
        const before = this.rows(scope, 'kind=? AND pair=?', kind, pairOf(notes));
        if (!current(notes, now[i])) said.not_in_force++;
        else if (before.some(row => row.state === 'waiting')) said.already_waiting++;
        else if (this.decided(main, scope, before)) said.answered_before++;
        // They take one yes for all of them, so it is not left to who proposes.
        else if (kind === 'repeated' && !this.identical(main, scope, candidate)) said.not_repeated++;
        else if (room === 0) said.left_out++;
        else {
          const id = randomUUID();
          this.db.prepare("INSERT INTO tidy_proposals VALUES(?,?,?,?,?,?,?,?,?,?,'waiting',NULL,NULL,NULL,NULL,NULL)").run(id, scope.principal, scope.namespace,
            kind, reason, model === null ? 'rule' : 'model', model, JSON.stringify(notes.map(note => [note.record_id, note.version])), pairOf(notes), at);
          said.added.push(id);
          room--;
        }
      });
      this.db.prepare('INSERT OR REPLACE INTO tidy_passes VALUES(?,?,?,?,?)')
        .run(scope.principal, scope.namespace, model === null ? 'rule' : `model:${model}`, said.left_out, at);
      return said;
    });
  }

  // The lessons of this scope, whatever their state, and `use` to add others in the same write, while there is room. One applied
  // without its receipt is not among them: the database is another copy, where it was not applied (as in `decided`).
  lessons<T>(main: Store, owner: Scope, use: (rows: TidyRow[], add: (lessonId: string, file: string, by: 'person' | {model: string}) => string,
      room: () => number) => T): T {
    const scope = scopeFrom(owner);
    const fallen = this.fallen(main, scope);
    return this.transaction(() => {
      this.settle(main, scope);
      let room = MAX_WAITING - this.prune(main, scope, fallen).length;
      const rows = this.rows(scope, "kind='lesson'");
      const accepted = new Map(main.acceptances(rows.filter(row => row.state === 'applied').map(row => ({...scope, id: row.proposal_id}))));
      return use(rows.filter(row => row.state !== 'applied' || accepted.has(row.proposal_id)), (lessonId, file, by) => {
        const [id, model] = [randomUUID(), by === 'person' ? null : modelFrom(by.model)];
        this.db.prepare(`INSERT INTO tidy_proposals VALUES(?,?,?,'lesson','from_episodes',?,?,'[]',?,?,'waiting',NULL,NULL,NULL,NULL,NULL)`)
          .run(id, scope.principal, scope.namespace, model === null ? 'person' : 'model', model, JSON.stringify([lessonId]), new Date().toISOString());
        this.db.prepare("INSERT INTO tidy_lessons VALUES(?,?,?,'[]')").run(id, lessonId, file);
        room--;
        return id;
      }, () => room);
    });
  }

  // Applied, and yet all of its notes are in force: the person has recovered by hand what the card set aside. Without its
  // receipt the database is another copy, where it was not applied.
  private decided(main: Store, scope: Scope, before: TidyRow[]): boolean {
    const applied = before.filter(row => row.state === 'applied').map(row => row.proposal_id);
    return before.some(row => ['both', 'rejected', 'undone'].includes(row.state)) || main.tidied(scope, applied).size > 0;
  }

  private identical(main: Store, scope: Scope, candidate: Candidate): boolean {
    const [a, b] = main.tidyNotes(scope.namespace, idsOf(candidate));
    return a.text.normalize('NFC') === b.text.normalize('NFC') && a.kind === b.kind && a.project === b.project;
  }

  // How much waits, by kind, and the batches applied, the last one first. Never a text.
  summary(main: Store, owner: Scope): Summary {
    const scope = scopeFrom(owner);
    const fallen = this.fallen(main, scope);
    return this.transaction(() => {
      this.settle(main, scope);
      const waiting = this.prune(main, scope, fallen);
      const rows = this.rows(scope, "state IN ('waiting','applied','undone')");
      const kinds = Object.fromEntries(KIND_NAMES.map(kind => [kind, waiting.filter(row => row.kind === kind).length])) as Record<Kind, number>;
      const batches = new Map<string, Batch>();
      for (const row of rows) {
        if (row.state !== 'applied' && row.state !== 'undone') continue;
        const batch = batches.get(row.batch_id!) ?? {batch_id: row.batch_id!, kind: row.kind, applied_at: row.answered_at!, cards: []};
        if (row.answered_at! < batch.applied_at) batch.applied_at = row.answered_at!;
        batch.cards.push({proposal_id: row.proposal_id, state: row.state, answer: row.answer!, record_ids: notesOf(row)});
        batches.set(batch.batch_id, batch);
      }
      const left = this.db.prepare('SELECT sum(left_out) AS n FROM tidy_passes WHERE principal=? AND namespace=?').get(scope.principal, scope.namespace);
      return {waiting: waiting.length, max: MAX_WAITING, kinds, left_out: Number(left?.n ?? 0),
        out_of_reach: rows.filter(row => row.state === 'waiting').length - waiting.length,
        batches: [...batches.values()].sort((a, b) => a.applied_at < b.applied_at ? 1 : a.applied_at > b.applied_at ? -1 : 0)};
    });
  }

  // The proposals of one kind that wait, in the order they came.
  waiting(main: Store, owner: Scope, kind: Kind): TidyRow[] {
    const scope = scopeFrom(owner);
    const fallen = this.fallen(main, scope);
    const rows = this.transaction(() => {
      this.settle(main, scope);
      return this.prune(main, scope, fallen).filter(row => row.kind === kind);
    });
    // None can be shown and there are some: why is said, and not that there are none.
    if (kind === 'lesson' && rows.length === 0 && fallen.away.size > 0) throw [...fallen.away.values()][0];
    return rows;
  }

  // The notes that the lessons of this scope became.
  lessonNotes(scope: Scope): string[] {
    return [...new Set(this.rows(scope, "kind='lesson'").flatMap(notesOf))];
  }

  // These proposals, whatever their state, up to date with the main database. Inside `transaction` too: it writes only what is
  // already so there.
  named(main: Store, owner: Scope, ids: string[]): Map<string, TidyRow> {
    const scope = scopeFrom(owner);
    this.settle(main, scope);
    return new Map(this.rows(scope, 'id IN (SELECT value FROM json_each(?))', JSON.stringify(ids)).map(row => [row.proposal_id, row]));
  }

  // One card by its identifier, or those of a batch in the order they were applied. Empty for neither.
  done(main: Store, owner: Scope, id: string): TidyRow[] {
    const scope = scopeFrom(owner);
    return this.transaction(() => {
      this.settle(main, scope);
      const wanted = bounded(id, 128);
      return this.rows(scope, "(id=? OR batch_id=?) AND state<>'waiting'", wanted, wanted)
        .sort((a, b) => a.answered_at! < b.answered_at! ? -1 : a.answered_at! > b.answered_at! ? 1 : a.position! - b.position!);
    });
  }
}
