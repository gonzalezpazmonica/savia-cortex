// SC-019: the tidy tray. What Cortex proposes about notes that already exist, and what the person answered. It lives in tables
// of its own inside the proposal store, never in the main database, and holds references only: which notes, at which version,
// of which kind, for which reason of a closed list and who says so. Never a text nor a hash of one, so the hashes of what a
// person was shown are not kept either. Of a candidate lesson it holds the identifier; its text is with the episodes. Nothing here changes a note: that is src/tidy_apply.ts.
import { same as sameValidity } from './validity.ts';
import { createHash, randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { type Criterion, type Rule, ruleFrom, sameRule } from './criteria.ts';
import { type Change, resolution, usable } from './criteria_tray.ts';
import { CortexError } from './errors.ts';
import { ProposalStore } from './proposal_store.ts';
import type { Scope } from './schema.ts';
import { bounded, integer, object, scopeFrom, type Standing, type Store, type TidyReceipt } from './store.ts';
import { MAX_SENTENCES, type Pick as Sentence, unionOf } from './tidy_union.ts';

// In the order they are offered, the clearest first, with the reasons each one admits and how many notes it is about.
export const KINDS = {
  repeated: {reasons: ['same_text'], notes: 2},
  similar: {reasons: ['spacing_or_accents', 'few_words'], notes: 2},
  same_idea: {reasons: ['same_meaning'], notes: 2},
  contradiction: {reasons: ['conflict', 'newer_data'], notes: 2},
  past_date: {reasons: ['date_passed'], notes: 1},
  // SC-024: joined with their own sentences.
  union: {reasons: ['each_adds'], notes: 2},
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
  verdict: string; uncertainty: string; date: string; project: string; notes: unknown; operation_id?: string; step_id?: string;
  method_id?: string; method_edition?: string; result_class?: string};
// A lesson as the person is shown it; null is what is not known. `text` and `source_ref` are what a yes saves. `cases` are the
// episodes that hold it, those with the same proof as one, and `told` the ones without a proof; `blocked`, those that could not
// be run, which are neither. The rest wanted the same or were of the same operation.
export type LessonShown = {statement: string; applies_when: string | null; not_when: string | null; project: string | null; text: string;
  source_ref: string; observed_at: string | null; cases: number; told: number; blocked?: number; episodes: LessonEpisode[]; ended_otherwise: LessonEpisode[];
  inconclusive: LessonEpisode[]; ended_alike: LessonEpisode[]};
const CLASSES: Record<string, string> = {method_failure: 'fallo del método', environment_block: 'bloqueo del entorno, no se pudo ejecutar (no cuenta como fallo del método)',
  execution_failure: 'fallo de ejecución, se ejecutó mal', unknown: 'no se sabe'};
// What an episode says of its operation and method, for a person, by the terminal and in the forms; `quoted` marks the words
// of others. Nothing when it says nothing of them.
export function doneText({operation_id, step_id, method_id, method_edition, result_class}: LessonEpisode, quoted: (text: string) => string): string {
  const named = (name: string, value: string | undefined) => value === undefined ? [] : [`${name} ${quoted(value)}`];
  return [...named('operación', operation_id), ...named('paso', step_id), ...named('método', method_id), ...named('edición', method_edition),
    ...(result_class === undefined ? [] : [`clase: ${CLASSES[result_class]}`])].join(', ');
}
export const blockedText = (blocked: number) => blocked === 1 ? '1 bloqueo del entorno, que no cuenta como fallo del método' :
  `${blocked} bloqueos del entorno, que no cuentan como fallo del método`;
// What the other episodes of a card share with those it cites.
export const sharedBy = ({episodes}: LessonShown) =>
  episodes.some(episode => episode.operation_id !== undefined) ? 'Con la misma intención u operación' : 'Con la misma intención';

// The lessons of one episode file, those that may still be shown.
export type LessonsHeld = (scope: Scope, ids: string[]) => Map<string, LessonShown>;
// Opens that file for as long as `use` runs; with `hold`, nobody else changes it meanwhile. The tray does not know how: who opens
// it says it, so that what never shows a lesson does not load the episodes.
export type LessonReader = <T>(main: Store, file: string, use: (held: LessonsHeld) => T, hold?: boolean) => T;

// A proposal. Of two notes that say the very same (`repeated`), the first one is the one that would stay.
export type Candidate = {kind: Exclude<Kind, 'lesson'>; reason: Exclude<Reason, 'from_episodes'>; notes: Array<{record_id: string; version: number}>;
  // Of a union, in its order: which sentence of which note. Never what it says.
  sentences?: Sentence[]};
export type State = 'waiting' | 'applied' | 'both' | 'rejected' | 'undone';
export type TidyRow = Pick<Candidate, 'notes' | 'sentences'> & {kind: Kind; reason: Reason; lesson: LessonRef | null; proposal_id: string;
  said_by: {source: 'rule' | 'model' | 'person'; model: string | null}; proposed_at: string;
  state: State; answer: string | null; subject: string | null; batch_id: string | null; position: number | null; answered_at: string | null};
export type Proposed = {added: string[]; already_waiting: number; answered_before: number; not_in_force: number; not_repeated: number; left_out: number;
  // Unions that cannot be made of those sentences, or of those notes. Only when there is any.
  not_joinable?: number;
  // SC-029: those that a criterion of the person covered. They were applied and are not in `added`.
  resolved?: string[]};
// What a pass of the rules adds to a call of `propose`: which cards, waiting or proposed, still stand, and how many more
// candidates it has behind these, which are left out too once these do not fit.
export type Pass = {stands?: (card: Candidate & {said_by?: TidyRow['said_by']}) => boolean; more?: number};
// SC-029: a rule that waits for a yes, and who wrote it.
export type Draft = {draft_id: string; rule: Rule; replaces: string | null; by: 'person' | 'assistant'; proposed_at: string};
export type Batch = {batch_id: string; kind: Kind; applied_at: string;
  cards: Array<{proposal_id: string; state: 'applied' | 'undone'; answer: string; record_ids: string[]}>};
export type Summary = {waiting: number; max: number;
  // `union` only when one waits.
  kinds: Record<Exclude<Kind, 'union'>, number> & {union?: number}; left_out: number;
  // Lessons that wait and cannot be read now: their episode file is not there, or this program does not read them.
  out_of_reach: number; batches: Batch[]};

const quoted = (names: string[]) => names.map(name => `'${name}'`).join(',');
// `notes` in the order they were proposed; `pair`, the same in an order that does not depend on who proposes.
const COLUMNS = `id, principal, namespace, kind, reason, source, model, notes, pair, proposed_at, state, answer, subject, batch_id, position, answered_at`;
const PROPOSALS = `
  CREATE TABLE IF NOT EXISTS tidy_proposals (
    id TEXT PRIMARY KEY, principal TEXT NOT NULL, namespace TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN (${quoted(KIND_NAMES)})),
    reason TEXT NOT NULL CHECK (reason IN (${quoted(KIND_NAMES.flatMap(kind => [...KINDS[kind].reasons]))})),
    source TEXT NOT NULL CHECK (source IN ('rule','model','person')), model TEXT,
    notes TEXT NOT NULL, pair TEXT NOT NULL, proposed_at TEXT NOT NULL,
    state TEXT NOT NULL CHECK (state IN ('waiting','applied','both','rejected','undone')),
    answer TEXT, subject TEXT, batch_id TEXT, position INTEGER, answered_at TEXT, sentences TEXT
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
  CREATE TABLE IF NOT EXISTS criterion_drafts (
    id TEXT PRIMARY KEY, principal TEXT NOT NULL, namespace TEXT NOT NULL, rule TEXT NOT NULL, replaces TEXT,
    source TEXT NOT NULL CHECK (source IN ('person','assistant')), proposed_at TEXT NOT NULL
  ) STRICT;
  CREATE TABLE IF NOT EXISTS criterion_noes (
    principal TEXT NOT NULL, namespace TEXT NOT NULL, rule TEXT NOT NULL, PRIMARY KEY(principal, namespace, rule)
  ) STRICT;
  CREATE TABLE IF NOT EXISTS criterion_seen (
    principal TEXT NOT NULL, namespace TEXT NOT NULL, seen_at TEXT NOT NULL, PRIMARY KEY(principal, namespace)
  ) STRICT;
  CREATE TABLE IF NOT EXISTS tidy_lessons (
    proposal_id TEXT PRIMARY KEY, lesson_id TEXT NOT NULL, file TEXT NOT NULL, seen TEXT NOT NULL
  ) STRICT;
`;
const MAX_DRAFTS = 20;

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
  const kind = kindFrom(data.kind);
  if (kind === 'lesson') throw new CortexError('INVALID_INPUT');
  only(data, ['kind', 'reason', 'notes', ...(kind === 'union' ? ['sentences'] : [])]);
  const reason = (KINDS[kind].reasons as readonly Candidate['reason'][]).find(name => name === data.reason);
  if (reason === undefined || !Array.isArray(data.notes) || data.notes.length !== KINDS[kind].notes) throw new CortexError('INVALID_INPUT');
  const notes = data.notes.map(item => {
    const note = object(item);
    only(note, ['record_id', 'version']);
    return {record_id: bounded(note.record_id, 128), version: integer(note.version, 1, Number.MAX_SAFE_INTEGER)};
  });
  if (new Set(notes.map(note => note.record_id)).size !== notes.length) throw new CortexError('INVALID_INPUT');
  if (kind !== 'union') return {kind, reason, notes};
  if (!Array.isArray(data.sentences) || data.sentences.length > MAX_SENTENCES * notes.length) throw new CortexError('INVALID_INPUT');
  const sentences = data.sentences.map(item => {
    const said = object(item);
    only(said, ['record_id', 'sentence']);
    const {record_id} = notes.find(note => note.record_id === said.record_id) ?? {};
    if (record_id === undefined) throw new CortexError('INVALID_INPUT');
    return {record_id, sentence: integer(said.sentence, 1, Number.MAX_SAFE_INTEGER)};
  });
  return {kind, reason, notes, sentences};
}

const pairOf = (notes: Candidate['notes']) => JSON.stringify(notes.map(note => [note.record_id, note.version]).sort(([a], [b]) => a! < b! ? -1 : 1));
// A row about notes, which is what a rule, a model or a criterion looks at.
const isLesson = <T extends {kind: Kind}>(row: T): row is T & {kind: 'lesson'} => row.kind === 'lesson';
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
  const sentences = row.sentences === null ? undefined :
    (JSON.parse(String(row.sentences)) as Array<[number, number]>).map(([note, sentence]) => ({record_id: notes[note].record_id, sentence}));
  const lesson = row.lesson_id === null ? null :
    {lesson_id: String(row.lesson_id), file: String(row.file), seen: JSON.parse(String(row.seen)) as string[]};
  return {proposal_id: String(row.id), kind: row.kind as Kind, reason: row.reason as Reason, notes, ...(sentences && {sentences}), lesson,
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
      this.renew();
      this.db.exec(SCHEMA);
    } catch (error) {
      this.db.close();
      throw new CortexError('UNAVAILABLE', undefined, error);
    }
  }

  close() {
    this.db.close();
  }

  // A tray from before the unions (SC-024) or the lessons (SC-004 A1), or that knows only one of the two, is made again with all that
  // it has: SQLite cannot change a CHECK in place.
  private renew() {
    const made = () => this.db.prepare("SELECT sql FROM sqlite_schema WHERE type='table' AND name='tidy_proposals'").get()?.sql;
    const old = () => { const sql = made(); return sql !== undefined && ["'union'", "'lesson'", 'sentences'].some(word => !String(sql).includes(word)); };
    if (!old()) return;
    this.transaction(() => {
      if (!old()) return;
      const columns = COLUMNS + (String(made()).includes('sentences') ? ', sentences' : '');
      this.db.exec(`ALTER TABLE tidy_proposals RENAME TO tidy_before; ${PROPOSALS}
        INSERT INTO tidy_proposals(${columns}) SELECT ${columns} FROM tidy_before ORDER BY rowid; DROP TABLE tidy_before`);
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

  // A proposal goes by itself when any of its notes is no longer the one it was about. A contradiction is the exception (SC-019
  // annex A1): a note set aside or replaced by a card, or that now waits for a condition, may come back, and the two still
  // disagree, so its card is kept, and it is not offered meanwhile. Only a withdrawal ends it, which nothing gives back.
  // Returns those of `rows` that can be shown.
  private sweep(main: Store, scope: Scope, rows: TidyRow[], {gone, away}: Fallen): TidyRow[] {
    const now = main.tidyInForce(scope.namespace, rows.map(idsOf));
    return rows.filter((row, i) => {
      if (current(row.notes, now[i]) && !gone.has(row.proposal_id)) return !away.has(row.proposal_id);
      if (row.kind !== 'contradiction' || [...now[i].values()].some(standing => standing === 'withdrawn' || standing === 'not_found')) {
        this.drop(row.proposal_id);
      }
      return false;
    });
  }

  // The proposals that wait and can be shown.
  private prune(main: Store, scope: Scope, fallen: Fallen): TidyRow[] {
    return this.sweep(main, scope, this.rows(scope, "state='waiting'"), fallen);
  }

  // For one card that was found to be outdated while it was being answered.
  outdated(main: Store, owner: Scope, id: string) {
    const [row] = this.rows(scopeFrom(owner), "id=? AND state='waiting'", id);
    if (row?.kind === 'contradiction') this.sweep(main, scopeFrom(owner), [row], {gone: new Set(), away: new Map()});
    else this.drop(id);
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
    this.answered(id, 'applied', answer, answer === 'neither' || answer === 'join' ? null : kept ?? left[0], batch_id, position, at);
  }

  answered(id: string, state: 'applied' | 'both' | 'rejected', answer: string, subject: string | null, batchId: string,
           position: number, at = new Date().toISOString()) {
    this.db.prepare(`UPDATE tidy_proposals SET state=?, answer=?, subject=?, batch_id=?, position=?, answered_at=? WHERE id=? AND state='waiting'`)
      .run(state, answer, subject, batchId, position, at, id);
  }

  // A contradiction whose answer is undone is unanswered again, so it waits again, as a new card: the old one keeps what was done
  // under its identifier.
  undone(id: string) {
    const {changes} = this.db.prepare("UPDATE tidy_proposals SET state='undone' WHERE id=? AND state='applied'").run(id);
    if (!changes) return;
    this.db.prepare(`INSERT INTO tidy_proposals(${COLUMNS}) SELECT ?, principal, namespace, kind, reason, source, model, notes, pair, proposed_at,
      'waiting', NULL, NULL, NULL, NULL, NULL FROM tidy_proposals AS old WHERE id=? AND kind='contradiction' AND NOT EXISTS
      (SELECT 1 FROM tidy_proposals AS other WHERE other.principal=old.principal AND other.namespace=old.namespace
        AND other.kind=old.kind AND other.pair=old.pair AND other.state='waiting')`).run(randomUUID(), id);
  }

  // Adds proposals from one source. The whole call is refused if any is malformed. What the person already answered of the same
  // notes and kind is not asked again, whoever proposes it now and in whatever order, and past MAX_WAITING they are left out, the
  // last ones first: `left_out` says how many, and `summary` goes on saying it until this source proposes again. What does
  // not stand goes and what comes in does so in one write, so that no card that should not wait does so in between.
  propose(main: Store, owner: Scope, source: Source, items: Candidate[], {stands = () => true, more = 0}: Pass = {}): Proposed {
    const scope = scopeFrom(owner);
    const model = source === 'rule' ? null : modelFrom(object(source).model);
    if (!Array.isArray(items) || items.length > MAX_CANDIDATES) throw new CortexError('INVALID_INPUT');
    const candidates = items.map(candidateFrom);
    const said_by: TidyRow['said_by'] = {source: model === null ? 'rule' : 'model', model};
    const rules = main.writable ? usable(main, scope) : [];
    const fallen = this.fallen(main, scope);
    const reply = this.transaction(() => {
      this.settle(main, scope);
      const waiting = this.prune(main, scope, fallen).filter(row => {
        if (isLesson(row) || stands(row as TidyRow & Candidate)) return true;
        this.drop(row.proposal_id);
        return false;
      });
      const said: Proposed = {added: [], already_waiting: 0, answered_before: 0, not_in_force: 0, not_repeated: 0, left_out: 0};
      const now = main.tidyInForce(scope.namespace, candidates.map(idsOf));
      let room = Math.max(0, MAX_WAITING - waiting.length);
      const at = new Date().toISOString();
      const covered = (asked: Parameters<typeof resolution>[3]) => rules.length > 0 && this.resolution(main, scope, rules, asked).change !== undefined;
      candidates.forEach((candidate, i) => {
        const {kind, reason, notes} = candidate;
        const before = this.rows(scope, 'kind=? AND pair=?', kind, pairOf(notes));
        if (!current(notes, now[i])) said.not_in_force++;
        else if (before.some(row => row.state === 'waiting')) said.already_waiting++;
        else if (this.decided(main, scope, before)) said.answered_before++;
        // They take one yes for all of them, so it is not left to who proposes.
        else if (kind === 'repeated' && !this.identical(main, scope, candidate)) said.not_repeated++;
        else if (kind === 'union' && !this.joinable(main, scope, candidate)) said.not_joinable = (said.not_joinable ?? 0) + 1;
        // SC-029: what a criterion covers takes no room, because it does not stay.
        else if (room <= 0 && !covered({...candidate, said_by})) said.left_out++;
        else if (stands(candidate)) {
          if (!covered({...candidate, said_by})) room--;
          const id = randomUUID();
          this.db.prepare("INSERT INTO tidy_proposals VALUES(?,?,?,?,?,?,?,?,?,?,'waiting',NULL,NULL,NULL,NULL,NULL,?)").run(id, scope.principal, scope.namespace,
            kind, reason, model === null ? 'rule' : 'model', model, JSON.stringify(notes.map(note => [note.record_id, note.version])), pairOf(notes), at,
            candidate.sentences === undefined ? null : JSON.stringify(candidate.sentences.map(({record_id, sentence}) => [idsOf(candidate).indexOf(record_id), sentence])));
          said.added.push(id);
        }
      });
      if (said.left_out > 0) said.left_out += more;
      this.db.prepare('INSERT OR REPLACE INTO tidy_passes VALUES(?,?,?,?,?)')
        .run(scope.principal, scope.namespace, model === null ? 'rule' : `model:${model}`, said.left_out, at);
      return said;
    });
    if (rules.length === 0) return reply;
    const resolved = new Set(this.resolve(main, scope));
    const mine = reply.added.filter(id => resolved.has(id));
    return {...reply, added: reply.added.filter(id => !resolved.has(id)), ...(mine.length > 0 && {resolved: mine})};
  }

  // SC-029: which of these criteria cover a proposal, and their answer. What the person already answered of the same notes under
  // any kind is not left to a criterion: it waits for them.
  resolution(main: Store, scope: Scope, held: Criterion[], asked: Parameters<typeof resolution>[3]): ReturnType<typeof resolution> {
    const found = resolution(main, scope, held, asked);
    if (found.criteria.length === 0) return found;
    const before = this.rows(scope, `kind IN (${quoted(KIND_NAMES)}) AND pair=?`, pairOf(asked.notes));
    return this.decided(main, scope, before) ? {criteria: []} : found;
  }

  // The proposals that wait and that a criterion of the person covers.
  covered(main: Store, owner: Scope): Array<{row: TidyRow; criterion: string; change: Change}> {
    const scope = scopeFrom(owner);
    const rules = usable(main, scope);
    if (rules.length === 0) return [];
    return KIND_NAMES.filter(kind => kind !== 'lesson').flatMap(kind => this.waiting(main, scope, kind)).flatMap(row => {
      const {criteria, change} = this.resolution(main, scope, rules, row);
      return change ? [{row, criterion: criteria[0], change}] : [];
    });
  }

  // SC-029: applies them, each on its own, whole or not at all, and gives which ones. All is looked at again in the transaction
  // that writes: a criterion revoked or a note changed in between leaves the proposal where it was.
  resolve(main: Store, owner: Scope): string[] {
    const scope = scopeFrom(owner);
    const batches = Map.groupBy(this.covered(main, scope), found => found.criterion);
    return [...batches].flatMap(([criterion, cards]) => {
      const batch_id = batchIdOf(cards.map(({row}) => row.proposal_id));
      return cards.flatMap(({row, change}, position) => {
        const id = row.proposal_id;
        const check = () => {
          const now = this.resolution(main, scope, usable(main, scope), row);
          if (now.criteria[0] !== criterion || JSON.stringify(now.change) !== JSON.stringify(change)) throw new CortexError('CHANGED');
        };
        try {
          this.transaction(() => {
            const {door, ...does} = change;
            this.applied(id, main.applyTidy(scope, id, {...does, batch_id, position, criterion}, check, door));
          });
          return [id];
        } catch (error) {
          if (error instanceof CortexError && ['CHANGED', 'HAS_DEPENDENTS', 'STALE_VERSION'].includes(error.code)) return [];
          throw error;
        }
      });
    });
  }

  // Every proposal that has an answer, the first answered first.
  answers(main: Store, owner: Scope): TidyRow[] {
    const scope = scopeFrom(owner);
    return this.transaction(() => {
      this.settle(main, scope);
      return this.rows(scope, "state<>'waiting'").sort((a, b) => a.answered_at! < b.answered_at! ? -1 : a.answered_at! > b.answered_at! ? 1 : a.position! - b.position!);
    });
  }

  // The rules that wait for a yes. One that does not fit the closed form, written by hand, is not one.
  drafts(owner: Scope): Draft[] {
    const {principal, namespace} = scopeFrom(owner);
    return this.db.prepare('SELECT * FROM criterion_drafts WHERE principal=? AND namespace=? ORDER BY rowid').all(principal, namespace).flatMap(row => {
      try {
        return [{draft_id: String(row.id), rule: ruleFrom(JSON.parse(String(row.rule))), replaces: row.replaces as string | null,
          by: row.source as Draft['by'], proposed_at: String(row.proposed_at)}];
      } catch { return []; }
    });
  }

  // The same rule asked for again is the same draft.
  addDraft(owner: Scope, rule: Rule, by: Draft['by'], replaces: string | null): string {
    const scope = scopeFrom(owner);
    return this.transaction(() => {
      const held = this.drafts(scope);
      const same = held.find(one => sameRule(one.rule, rule) && one.replaces === replaces);
      if (same) return same.draft_id;
      if (held.length >= MAX_DRAFTS) throw new CortexError('LIMIT_EXCEEDED');
      const id = randomUUID();
      this.db.prepare('INSERT INTO criterion_drafts VALUES(?,?,?,?,?,?,?)').run(id, scope.principal, scope.namespace, JSON.stringify(rule), replaces, by,
        new Date().toISOString());
      return id;
    });
  }

  dropDraft(owner: Scope, id: string) {
    const {principal, namespace} = scopeFrom(owner);
    this.transaction(() => this.db.prepare('DELETE FROM criterion_drafts WHERE id=? AND principal=? AND namespace=?').run(id, principal, namespace));
  }

  // The rules that Cortex proposed and the person did not want.
  noes(owner: Scope): string[] {
    const {principal, namespace} = scopeFrom(owner);
    return this.db.prepare('SELECT rule FROM criterion_noes WHERE principal=? AND namespace=?').all(principal, namespace).map(row => String(row.rule));
  }

  sayNo(owner: Scope, rule: Rule) {
    const {principal, namespace} = scopeFrom(owner);
    this.transaction(() => this.db.prepare('INSERT OR IGNORE INTO criterion_noes VALUES(?,?,?)').run(principal, namespace, JSON.stringify(rule)));
  }

  // Up to when the person has been told what the criteria did; '' for never.
  seen(owner: Scope): string {
    const {principal, namespace} = scopeFrom(owner);
    return String(this.db.prepare('SELECT seen_at FROM criterion_seen WHERE principal=? AND namespace=?').get(principal, namespace)?.seen_at ?? '');
  }

  setSeen(owner: Scope, at: string) {
    const {principal, namespace} = scopeFrom(owner);
    this.transaction(() => this.db.prepare('INSERT OR REPLACE INTO criterion_seen VALUES(?,?,?)').run(principal, namespace, at));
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
        this.db.prepare(`INSERT INTO tidy_proposals(${COLUMNS}) VALUES(?,?,?,'lesson','from_episodes',?,?,'[]',?,?,'waiting',NULL,NULL,NULL,NULL,NULL)`)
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

  // The sentences are there, the notes may go together, nothing withdrawn is in them, and nobody has them as two that clash
  // or said no to their being one.
  private joinable(main: Store, scope: Scope, candidate: Candidate): boolean {
    const doubt = this.rows(scope, 'pair=?', pairOf(candidate.notes)).some(row => row.kind === 'contradiction' || row.state === 'both' || row.state === 'rejected');
    if (doubt) return false;
    const notes = main.tidyNotes(scope.namespace, idsOf(candidate));
    const union = unionOf(notes, candidate.sentences!);
    return union !== undefined && notes.every(note => sameValidity(note, notes[0]!)) && [union, ...notes].every(({text}) => main.withdrawnBefore(scope.namespace, text, true).length === 0);
  }

  private identical(main: Store, scope: Scope, candidate: Candidate): boolean {
    const [a, b] = main.tidyNotes(scope.namespace, idsOf(candidate));
    return a.text.normalize('NFC') === b.text.normalize('NFC') && a.kind === b.kind && a.project === b.project && sameValidity(a, b);
  }

  // How much waits, by kind, and the batches applied, the last one first. Never a text.
  summary(main: Store, owner: Scope): Summary {
    const scope = scopeFrom(owner);
    const fallen = this.fallen(main, scope);
    return this.transaction(() => {
      this.settle(main, scope);
      const waiting = this.prune(main, scope, fallen);
      const rows = this.rows(scope, "state IN ('waiting','applied','undone')");
      const kinds = Object.fromEntries(KIND_NAMES.map((kind): [Kind, number] => [kind, waiting.filter(row => row.kind === kind).length])
        .filter(([kind, n]) => kind !== 'union' || n > 0)) as Summary['kinds'];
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
    // Only for the lessons are their files looked at: that takes long.
    const fallen = kind === 'lesson' ? this.fallen(main, scope) : {gone: new Set<string>(), away: new Map<string, unknown>()};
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
