// SC-019: what a person is shown of the tidy tray, how their answers are applied, and how that is undone. The texts are read
// from the main database each time and only go out; the tray (src/tidy_store.ts) never gets them. The interface is
// docs/contracts/tidy-v0.md.
import { CortexError, SimilarExists } from './errors.ts';
import type { ReasonCode } from './history.ts';
import type { ShownVersion as Version } from './reads.ts';
import { type Door, type Scope, sha } from './schema.ts';
import { bounded, integer, object, scopeFrom, type Standing, type Store, type TidyNote, type TidyUndone } from './store.ts';
import { type Joined, unionOf } from './tidy_union.ts';
import { hasHidden, same as sameValidity, WITHDRAWN_WORD } from './validity.ts';
import { batchIdOf, type Kind, kindFrom, type LessonShown, notesOf, only, type Reason, type TidyRow, type TidyStore } from './tidy_store.ts';

export const MAX_CARDS = 10;
// «Repeated» may take a single yes, so all that the tray can hold are shown at once.
const MAX_REPEATED = 50;

export const ANSWERS = ['keep', 'set_aside', 'both', 'neither', 'join', 'approve', 'reject', 'later'] as const;
export type AnswerName = typeof ANSWERS[number];
// `keep` and `set_aside` name a note of the card. `join` works on a card of kind `union`, which says with which sentences, and is
// refused on the others.
const OF_TWO: AnswerName[] = ['keep', 'set_aside', 'both', 'join', 'reject', 'later'];
const ANSWERS_OF: Record<Kind, AnswerName[]> = {repeated: OF_TWO, similar: OF_TWO, same_idea: OF_TWO,
  contradiction: ['keep', 'set_aside', 'both', 'neither', 'join', 'reject', 'later'], past_date: ['set_aside', 'reject', 'later'],
  union: ['join', 'reject', 'later'], lesson: ['approve', 'reject', 'later']};
// Why the note that is replaced left, as its history says it.
const WHY: Record<Exclude<Kind, 'lesson'>, ReasonCode> = {repeated: 'duplicate', similar: 'duplicate', same_idea: 'duplicate', contradiction: 'outdated',
  past_date: 'outdated', union: 'duplicate'};

export type Card = {proposal_id: string; kind: Kind; reason: Reason; said_by: TidyRow['said_by']; proposed_at: string; notes: TidyNote[];
  // Of the repeated ones, the note that a yes for all would keep.
  stays: string | null; answers: AnswerName[];
  // SC-024, only of a union: all it would say, the note of each sentence and the sentences that stay out.
  union?: Joined;
  // Only in a card of a lesson, which has no notes: what a yes would save and what holds it.
  lesson?: LessonShown; card_hash: string};
export type BatchView = {schema_version: 1; kind: Kind; total: number; next: number | null; cards: Card[]; batch_hash: string};

export type CardCode = 'CHANGED' | 'HASH_MISMATCH' | 'HAS_DEPENDENTS' | 'JOIN_NOT_AVAILABLE' | 'NOT_JOINABLE' | 'ANSWERED_BEFORE' | 'NOT_FOUND' |
  'ALREADY_SAVED' | 'SIMILAR_NOTE' | 'NOTE_SET_ASIDE' | 'SCOPES_DIFFER';
export type Applied = {proposal_id: string; answer: AnswerName; outcome: 'applied' | 'recorded' | 'waiting' | 'already' | 'not_applied';
  code?: CardCode; changed?: Array<{record_id: string; now: Standing}>};
export type ApplyReply = {schema_version: 1; batch_id: string; kind: Kind; applied: number; not_applied: number; cards: Applied[]};

// Raised inside the transaction that applies a card, so that it leaves the database as it was.
class NotApplied extends CortexError {
  readonly changed?: Applied['changed'];
  constructor(code: CardCode, changed?: Applied['changed']) {
    super(code);
    this.changed = changed;
  }
}

const idsOf = (row: TidyRow) => row.notes.map(note => note.record_id);

// The union, copied now from its notes. One that cannot be made any more, or with a text withdrawn since, is not shown.
function joinedOf(main: Store, scope: Scope, row: TidyRow, notes: TidyNote[]): Joined {
  const union = unionOf(notes, row.sentences ?? []);
  if (union === undefined || notes.some(hasHidden) || [union, ...notes].some(({text}) => main.withdrawnBefore(scope.namespace, text, true).length > 0)) {
    throw new NotApplied('NOT_JOINABLE');
  }
  return union;
}

// The card as it is now, every note whole. Its hash covers all of it.
function cardOf(main: Store, scope: Scope, row: TidyRow): Card {
  const now = main.tidyInForce(scope.namespace, [idsOf(row)])[0];
  const changed = idsOf(row).filter(id => now.get(id) !== 'current').map(record_id => ({record_id, now: now.get(record_id)!}));
  if (changed.length > 0) throw new NotApplied('CHANGED', changed);
  const {proposal_id, kind, reason, said_by, proposed_at} = row;
  const notes = main.tidyNotes(scope.namespace, idsOf(row));
  const card = {proposal_id, kind, reason, said_by, proposed_at, notes, stays: kind === 'repeated' ? row.notes[0].record_id : null,
    answers: ANSWERS_OF[kind], ...(kind === 'union' && {union: joinedOf(main, scope, row, notes)})};
  return {...card, card_hash: sha(card)};
}

// The card of a lesson; without `shown`, what held it is gone, and so is the lesson.
function lessonCard({proposal_id, kind, reason, said_by, proposed_at}: TidyRow, shown: LessonShown | undefined): Card & {lesson: LessonShown} {
  if (!shown) throw new NotApplied('CHANGED');
  const card = {proposal_id, kind, reason, said_by, proposed_at, notes: [], stays: null, answers: ANSWERS_OF.lesson,
    lesson: {...shown, observed_at: shown.observed_at ?? proposed_at}};
  return {...card, card_hash: sha(card)};
}

export const batchHash = (kind: Kind, cards: string[]) => sha({tidy_batch: 1, kind, cards});

// The cards of one kind that wait, with their notes read now. `skip` and `limit` are those of a page.
export function showBatch(tray: TidyStore, main: Store, owner: Scope, kindName: unknown, page: {skip?: unknown; limit?: unknown} = {}): BatchView {
  const scope = scopeFrom(owner);
  const kind = kindFrom(kindName);
  const most = kind === 'repeated' ? MAX_REPEATED : MAX_CARDS;
  const skip = page.skip === undefined ? 0 : integer(page.skip, 0, Number.MAX_SAFE_INTEGER);
  const limit = page.limit === undefined ? most : integer(page.limit, 1, most);
  const rows = tray.waiting(main, scope, kind);
  const shown = rows.slice(skip, skip + limit);
  const lessons = tray.shownLessons(main, scope, shown.filter(row => row.lesson !== null), (_, error) => { throw error; });
  const cards = shown.flatMap(row => {
    // Changed since it was listed, a moment ago: it is not there any more.
    try { return [kind === 'lesson' ? lessonCard(row, lessons.get(row.proposal_id)) : cardOf(main, scope, row)]; } catch (error) {
      if (error instanceof CortexError && error.code === 'NOT_JOINABLE') tray.transaction(() => tray.drop(row.proposal_id));
      if (error instanceof CortexError && ['NOT_JOINABLE', 'CHANGED', 'STALE_VERSION'].includes(error.code)) return [];
      throw error;
    }
  });
  return {schema_version: 1, kind, total: rows.length, next: skip + limit < rows.length ? skip + limit : null, cards,
    batch_hash: batchHash(kind, cards.map(card => card.card_hash))};
}

type Asked = {proposal_id: string; card_hash: string; answer: AnswerName; record_id?: string};
type Order = {kind: Kind; cards: Asked[]; all: boolean};

const HASH = /^[0-9a-f]{64}$/;
function hashFrom(value: unknown): string {
  if (typeof value !== 'string' || !HASH.test(value)) throw new CortexError('INVALID_INPUT');
  return value;
}

// The shape of the order and that its two hashes fit each other, before anything is looked at.
function orderFrom(input: unknown): Order {
  const data = object(input);
  only(data, ['schema_version', 'kind', 'batch_hash', 'cards', 'all']);
  const kind = kindFrom(data.kind);
  const all = data.all !== undefined;
  if (data.schema_version !== 1 || !Array.isArray(data.cards) || data.cards.length === 0 ||
      (all && (data.all !== 'keep_first' || kind !== 'repeated'))) throw new CortexError('INVALID_INPUT');
  if (data.cards.length > (all ? MAX_REPEATED : MAX_CARDS)) throw new CortexError('LIMIT_EXCEEDED');
  const cards = data.cards.map((item): Asked => {
    const card = object(item);
    only(card, ['proposal_id', 'card_hash', 'answer', 'record_id']);
    const named = {proposal_id: bounded(card.proposal_id, 128), card_hash: hashFrom(card.card_hash)};
    if (all) {
      if (card.answer !== undefined || card.record_id !== undefined) throw new CortexError('INVALID_INPUT');
      return {...named, answer: 'keep'};
    }
    const answer = ANSWERS_OF[kind].find(name => name === card.answer);
    if (answer === undefined || (answer === 'keep' || answer === 'set_aside') !== (card.record_id !== undefined)) throw new CortexError('INVALID_INPUT');
    return {...named, answer, ...(card.record_id !== undefined && {record_id: bounded(card.record_id, 128)})};
  });
  if (new Set(cards.map(card => card.proposal_id)).size !== cards.length) throw new CortexError('INVALID_INPUT');
  if (hashFrom(data.batch_hash) !== batchHash(kind, cards.map(card => card.card_hash))) throw new CortexError('HASH_MISMATCH');
  return {kind, cards, all};
}

// Applies the answers to a batch, each card on its own: whole or not at all. An order that is wrong as such is refused before
// any card. A failure of a file stops the order where it is, and sending it again goes on: a card is never applied twice.
export function applyBatch(tray: TidyStore, main: Store, owner: Scope, input: unknown, door: Exclude<Door, 'direct' | 'unknown'> = 'terminal'): ApplyReply {
  const scope = scopeFrom(owner);
  const {kind, cards, all} = orderFrom(input);
  const ids = cards.map(card => card.proposal_id);
  const known = tray.transaction(() => tray.named(main, scope, ids));
  const asked = cards.map(card => {
    const row = known.get(card.proposal_id);
    const subject = all ? row?.notes[0].record_id : card.record_id;
    if (row && (row.kind !== kind || (subject !== undefined && !idsOf(row).includes(subject)))) throw new CortexError('INVALID_INPUT');
    return {...card, record_id: subject};
  });
  const batchId = batchIdOf(ids);
  const done = asked.map((card, position): Applied => {
    const said = {proposal_id: card.proposal_id, answer: card.answer};
    try {
      if (kind === 'lesson') tray.transaction(() => planLesson(tray, main, scope, card, batchId, position));
      return {...said, outcome: tray.transaction(() => answerCard(tray, main, scope, card, batchId, position, door))};
    } catch (error) {
      // It is about the card. Anything else is about the files.
      if (error instanceof NotApplied) {
        // The notes it was about are not those any more, so neither is the proposal.
        if (error.code === 'CHANGED') tray.transaction(() => tray.outdated(main, scope, card.proposal_id));
        if (error.code === 'NOT_JOINABLE') tray.transaction(() => tray.drop(card.proposal_id));
        return {...said, outcome: 'not_applied', code: error.code as CardCode, ...(error.changed && {changed: error.changed})};
      }
      throw error;
    }
  });
  return {schema_version: 1, batch_id: batchId, kind, applied: done.filter(card => card.outcome === 'applied').length,
    not_applied: done.filter(card => card.outcome === 'not_applied').length, cards: done};
}

function answerCard(tray: TidyStore, main: Store, scope: Scope, {proposal_id, card_hash, answer, record_id}: Asked, batchId: string,
    position: number, door: Door): Applied['outcome'] {
  const row = tray.named(main, scope, [proposal_id]).get(proposal_id);
  if (!row) throw new NotApplied('NOT_FOUND');
  if (row.state !== 'waiting') {
    if (answer === 'later' || (row.state !== 'undone' && row.answer === answer && (row.kind === 'lesson' || row.subject === (record_id ?? null)))) return 'already';
    throw new NotApplied('ANSWERED_BEFORE');
  }
  if (answer === 'later') return 'waiting';
  if (answer === 'join' && row.kind !== 'union') throw new NotApplied('JOIN_NOT_AVAILABLE');
  if (row.kind === 'lesson') return answerLesson(tray, main, scope, row, card_hash, answer, batchId, position, door);
  const check = () => {
    const card = cardOf(main, scope, row);
    if (card.card_hash !== card_hash) throw new NotApplied('HASH_MISMATCH');
    // SC-036: the note that stays would not say of where it holds what the one that leaves says.
    if (answer === 'keep' && card.notes.some(note => !sameValidity(note, card.notes[0]!))) throw new NotApplied('SCOPES_DIFFER');
  };
  if (answer === 'both' || answer === 'reject') {
    check();
    tray.answered(proposal_id, answer === 'both' ? 'both' : 'rejected', answer, null, batchId, position);
    return 'recorded';
  }
  if (answer === 'join') {
    try {
      // The card is made again inside the write, and what is written is what it says.
      tray.applied(proposal_id, main.applyUnion(scope, proposal_id, {left: idsOf(row), batch_id: batchId, position}, () => {
        const card = cardOf(main, scope, row);
        if (card.card_hash !== card_hash) throw new NotApplied('HASH_MISMATCH');
        return card.union!;
      }, door));
    } catch (error) {
      // The write looks again: a text may be withdrawn between the card and it.
      if (error instanceof CortexError && (['WITHDRAWN_BEFORE', 'SET_ASIDE'].includes(error.code) || error.detail?.startsWith(WITHDRAWN_WORD))) {
        throw new NotApplied('NOT_JOINABLE');
      }
      throw error;
    }
    return 'applied';
  }
  const left = answer === 'neither' ? idsOf(row) : answer === 'set_aside' ? [record_id!] : idsOf(row).filter(id => id !== record_id);
  try {
    tray.applied(proposal_id, main.applyTidy(scope, proposal_id, {kept: answer === 'keep' ? record_id! : null, left, reason_code: WHY[row.kind],
      batch_id: batchId, position, answer}, check, door));
  } catch (error) {
    if (error instanceof CortexError && error.code === 'HAS_DEPENDENTS') throw new NotApplied('HAS_DEPENDENTS');
    throw error;
  }
  return 'applied';
}

// The first half of an answer to a lesson, in a write of its own (see `planned` in src/tidy_store.ts): which batch it is of and
// which episodes the person had in front. If the card is another one now, the second half says it.
function planLesson(tray: TidyStore, main: Store, scope: Scope, {proposal_id, card_hash, answer}: Asked, batchId: string, position: number) {
  const row = tray.named(main, scope, [proposal_id]).get(proposal_id);
  if (row?.state !== 'waiting' || !row.lesson || answer === 'later') return;
  const {lesson_id, file} = row.lesson;
  const shown = tray.withLessons(main, file, held => held(scope, [lesson_id])).get(lesson_id);
  if (!shown || lessonCard(row, shown).card_hash !== card_hash) return;
  const seen = [shown.episodes, shown.ended_otherwise, shown.inconclusive, shown.ended_alike].flat().map(episode => episode.episode_id);
  tray.planned(proposal_id, batchId, position, seen);
}

// A yes to a lesson saves its text as any accepted proposal, by the same way in and with its checks; a no changes no note. The
// episode file is held while it lasts, and what was withdrawn is looked for inside the write.
function answerLesson(tray: TidyStore, main: Store, scope: Scope, row: TidyRow, cardHash: string, answer: AnswerName, batchId: string,
    position: number, door: Door): Applied['outcome'] {
  const {lesson_id, file} = row.lesson!;
  return tray.withLessons(main, file, held => {
    const seen = () => {
      const card = lessonCard(row, held(scope, [lesson_id]).get(lesson_id));
      if (card.card_hash !== cardHash) throw new NotApplied('HASH_MISMATCH');
      return card.lesson;
    };
    const {text, project, source_ref, observed_at} = seen();
    if (answer === 'reject') {
      tray.answered(row.proposal_id, 'rejected', answer, null, batchId, position);
      return 'recorded';
    }
    const naming = (ids: string[], now: Standing) => ids.map(record_id => ({record_id, now}));
    try {
      const {record_id} = main.acceptProposal(scope, row.proposal_id, {operation: 'observe', text, provenance: {source_ref, observed_at},
        ...(project !== null && {project})}, () => {
        seen();
        // Undoing would set aside a note that was not of this card.
        const {identical} = main.sameText(scope.namespace, text, [], {kind: null, project});
        if (identical.length > 0) throw new NotApplied('ALREADY_SAVED', naming(identical, 'current'));
      }, [], false, door);
      tray.answered(row.proposal_id, 'applied', answer, record_id, batchId, position);
      return 'applied';
    } catch (error) {
      if (error instanceof SimilarExists) throw new NotApplied('SIMILAR_NOTE', naming(error.recordIds, 'current'));
      if (error instanceof CortexError && error.code === 'WITHDRAWN_BEFORE') throw new NotApplied('CHANGED');
      if (!(error instanceof CortexError && error.code === 'SET_ASIDE')) throw error;
      // Its text is that of a note set aside: the one of a lesson that was undone, when it is.
      throw new NotApplied('NOTE_SET_ASIDE', naming(tray.lessonNotes(scope).filter(id => main.asideText(scope.namespace, id) === text), 'set_aside'));
    }
  }, true);
}

// A note of a card that was applied: its text as history keeps it, or as it is set aside.
export type Before = Pick<Version, 'record_id' | 'state' | 'text' | 'source_ref' | 'observed_at' | 'recorded_at' | 'kind' | 'project'> & {entered_via: string};
export type UndoneCard = {proposal_id: string; kind: Kind; answer: string; outcome: TidyUndone['outcome']; code?: TidyUndone['code'];
  // What the card was about, and `now`, what is in the place of the note that stayed. Neither when a note was withdrawn.
  notes: Before[]; now: Before | null; returns: string[]; not_in_use: string[];
  // Only of a lesson that is or would be undone: the notes that derive from it and the conclusions that rest on them, which stop being used too.
  also_affected?: string[]; also_claims?: string[]};
export type UndoReply = {schema_version: 1; batch_id: string; applied: boolean; cards: UndoneCard[]};

// Undoes a card, or every applied card of a batch or of a criterion (SC-029), from the last one to the first. Without `apply` it only says, card by card,
// what would happen; a batch whose cards share a note says of each one what would happen to it alone.
export function undo(tray: TidyStore, main: Store, owner: Scope, id: string, apply: boolean): UndoReply {
  const scope = scopeFrom(owner);
  const byCriterion = main.criterionUses(scope).get(id)?.flatMap(use => tray.done(main, scope, use.proposal_id));
  const rows = (byCriterion ?? tray.done(main, scope, id)).filter(row => row.state === 'applied' || row.state === 'undone');
  if (rows.length === 0) throw new CortexError('NOT_FOUND');
  const cards = rows.toReversed().map((row): UndoneCard => {
    const before = describe(main, scope, row);
    // Undone here and restored since from a copy, whose receipts do not come: there is nothing to undo.
    const did = tray.transaction(() => {
      if (row.kind === 'lesson') return undoLesson(tray, main, scope, row, apply);
      const held = main.undoTidy(scope, row.proposal_id, apply);
      const done = row.state === 'undone' && held.code === 'NOT_IN_DATABASE' ?
        {outcome: 'already_undone' as const, returns: [], not_in_use: []} : held;
      if (done.outcome === 'undone') tray.undone(row.proposal_id);
      return done;
    });
    // A note that was withdrawn, or whose text was, is not shown, nor which one it is.
    const hide = did.code === 'WITHDRAWN' || did.code === 'TEXT_WITHDRAWN';
    return {proposal_id: row.proposal_id, kind: row.kind, answer: row.answer!, ...did, notes: hide ? [] : before.notes,
      now: did.code === 'CHANGED_SINCE' ? before.now : null};
  }).toReversed();
  return {schema_version: 1, batch_id: rows[0].batch_id!, applied: apply, cards};
}

// Undoing a yes to a lesson sets its note aside: it stops being used and `cortex recover` brings it back.
function undoLesson(tray: TidyStore, main: Store, scope: Scope, row: TidyRow, apply: boolean): TidyUndone & Pick<UndoneCard, 'also_affected' | 'also_claims'> {
  const id = row.subject!;
  const now = main.tidyStandings(scope.namespace, [[id]])[0].get(id)!;
  const said = (outcome: TidyUndone['outcome'], code?: TidyUndone['code']): TidyUndone => ({outcome, returns: [], not_in_use: [], ...(code && {code})});
  // Recovered by hand since: it is in use, and that was the person's doing.
  if (row.state === 'undone') return now === 'current' ? said('not_undone', 'CHANGED_SINCE') : said('already_undone');
  if (now === 'withdrawn') return said('not_undone', 'WITHDRAWN');
  if (now === 'not_found') return said('not_undone', 'NOT_IN_DATABASE');
  if (now === 'replaced') return said('not_undone', 'CHANGED_SINCE');
  if (now === 'set_aside') {
    if (apply) tray.undone(row.proposal_id);
    return said('already_undone');
  }
  const {also_affected, also_claims} = main.setAside(scope, 'set_aside', {record_id: id, expected_version: 1}, apply);
  if (apply) tray.undone(row.proposal_id);
  return {...said(apply ? 'undone' : 'would_undo'), also_affected, also_claims};
}

function describe(main: Store, scope: Scope, row: TidyRow): {notes: Before[]; now: Before | null} {
  const seen = (version: Version): Before => {
    const {record_id, state, text, source_ref, observed_at, recorded_at, kind, project, entered_via} = version;
    return {record_id, state, text: text ?? main.asideText(scope.namespace, record_id) ?? null, source_ref, observed_at, recorded_at, kind, project, entered_via};
  };
  const there = main.tidyStandings(scope.namespace, [notesOf(row)])[0];
  const chains = new Map(notesOf(row).filter(id => row.kind !== 'lesson' || there.get(id) !== 'not_found').map(id => [id, main.history(scope.namespace, id)]));
  const notes = [...chains].flatMap(([id, versions]) => versions.filter(version => version.record_id === id).map(seen));
  const last = chains.get(row.answer === 'keep' ? row.subject! : row.subject ?? idsOf(row)[0])?.at(-1);
  return {notes, now: last ? seen(last) : null};
}
