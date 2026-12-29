// SC-023: asks the model of this person about pairs of notes that the rules cannot tell: the same idea in other words, two
// that contradict each other and a fact that a later one replaces. It only proposes, into the tray, and changes no note.
// Everything leaves by the way out (src/egress.ts), after a yes to the notice of `prepareSearch`, and is asked through
// src/model_exam.ts. What it remembers is kept beside the tray, as references. Contract: docs/contracts/tidy-v0.md.
import type { DatabaseSync } from 'node:sqlite';
import { type Notice, prepareNotice, readReceipts, tokensOf } from './egress.ts';
import { loadModelConfig } from './egress_config.ts';
import { CortexError } from './errors.ts';
import { type Judgement, judgePair, judgeUnion, type Kind as Question, KINDS as QUESTIONS, pairNotice, standing, unionNotice } from './model_exam.ts';
import { ProposalStore } from './proposal_store.ts';
import { type Scope, sha } from './schema.ts';
import { Store, type TidyNote } from './store.ts';
import { chooseCandidates, type Compared, sameDay, samePerson } from './tidy_candidates.ts';
import { currentNotes } from './tidy_rules.ts';
import { type Candidate, type Kind, MAX_WAITING, TidyStore } from './tidy_store.ts';
import { joinable, type Pick as Sentence, sentencesOf, unionOf } from './tidy_union.ts';

const CARD: Record<Question, Kind & ('same_idea' | 'contradiction')> = {same: 'same_idea', contradiction: 'contradiction'};
// A kind that the person refuses more than half of the time, over at least this many answers, is not offered any more.
const ENOUGH_ANSWERS = 10;

export type Where = {configPath: string | undefined; scopePath: string; database: string; proposals: string;
  // Notes that the person took out of the list.
  without: string[]};

// ── What is remembered: which notes, never a text nor a hash of one ────────

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS tidy_asked (
    principal TEXT NOT NULL, namespace TEXT NOT NULL, model TEXT NOT NULL, question TEXT NOT NULL CHECK (question IN ('same','contradiction')),
    pair TEXT NOT NULL, result TEXT NOT NULL CHECK (result IN ('no','unusable')), asked_at TEXT NOT NULL,
    PRIMARY KEY(principal, namespace, model, question, pair)
  ) STRICT;
  CREATE TABLE IF NOT EXISTS tidy_asked_union (
    principal TEXT NOT NULL, namespace TEXT NOT NULL, model TEXT NOT NULL, pair TEXT NOT NULL,
    result TEXT NOT NULL CHECK (result IN ('no','unusable')), asked_at TEXT NOT NULL, PRIMARY KEY(principal, namespace, model, pair)
  ) STRICT;
  CREATE TABLE IF NOT EXISTS tidy_clean (
    namespace TEXT NOT NULL, record_id TEXT NOT NULL, state TEXT NOT NULL, clean INTEGER NOT NULL, PRIMARY KEY(namespace, record_id)
  ) STRICT;
`;

type Ref = {record_id: string; version: number};
const pairKey = (notes: Ref[]) => JSON.stringify(notes.map(note => [note.record_id, note.version]).sort(([a], [b]) => a! < b! ? -1 : 1));

type Told = {pair: string; kind: Kind; state: string; id: string; source: string; model: string | null; notes: Ref[]};

class Memory {
  private readonly db: DatabaseSync;

  constructor(path: string, mainPath: string) {
    this.db = ProposalStore.open(path, {mainPath});
    try { this.db.exec(SCHEMA); } catch (error) {
      this.db.close();
      throw new CortexError('UNAVAILABLE', undefined, error);
    }
  }

  close() { this.db.close(); }

  private run<T>(use: () => T): T {
    try { return use(); } catch (error) { throw error instanceof CortexError ? error : new CortexError('UNAVAILABLE', undefined, error); }
  }

  // Every card of this person, whoever proposed it.
  cards(scope: Scope): Told[] {
    return this.run(() => this.db.prepare('SELECT id, kind, state, source, model, notes FROM tidy_proposals WHERE principal=? AND namespace=?')
      .all(scope.principal, scope.namespace).map(row => {
        const notes = (JSON.parse(String(row.notes)) as Array<[string, number]>).map(([record_id, version]) => ({record_id, version}));
        return {id: String(row.id), kind: row.kind as Kind, state: String(row.state), source: String(row.source),
          model: row.model as string | null, notes, pair: pairKey(notes)};
      }));
  }

  asked(scope: Scope, model: string): Map<string, 'no' | 'unusable'> {
    return this.run(() => new Map(this.db.prepare('SELECT question, pair, result FROM tidy_asked WHERE principal=? AND namespace=? AND model=?')
      .all(scope.principal, scope.namespace, model).map(row => [`${row.question} ${row.pair}`, row.result as 'no' | 'unusable'])));
  }

  tell(scope: Scope, model: string, question: Question, pair: string, result: 'no' | 'unusable') {
    this.run(() => this.db.prepare('INSERT OR REPLACE INTO tidy_asked VALUES(?,?,?,?,?,?,?)')
      .run(scope.principal, scope.namespace, model, question, pair, result, new Date().toISOString()));
  }

  askedUnions(scope: Scope, model: string): Map<string, 'no' | 'unusable'> {
    return this.run(() => new Map(this.db.prepare('SELECT pair, result FROM tidy_asked_union WHERE principal=? AND namespace=? AND model=?')
      .all(scope.principal, scope.namespace, model).map(row => [String(row.pair), row.result as 'no' | 'unusable'])));
  }

  tellUnion(scope: Scope, model: string, pair: string, result: 'no' | 'unusable') {
    this.run(() => this.db.prepare('INSERT OR REPLACE INTO tidy_asked_union VALUES(?,?,?,?,?,?)')
      .run(scope.principal, scope.namespace, model, pair, result, new Date().toISOString()));
  }

  // Whether the note holds no text known as withdrawn, as it was found while `state` was the same.
  clean(namespace: string, id: string, state: string): boolean | undefined {
    const row = this.run(() => this.db.prepare('SELECT clean FROM tidy_clean WHERE namespace=? AND record_id=? AND state=?').get(namespace, id, state));
    return row === undefined ? undefined : row.clean === 1;
  }

  found(namespace: string, id: string, state: string, clean: boolean) {
    this.run(() => this.db.prepare('INSERT OR REPLACE INTO tidy_clean VALUES(?,?,?,?)').run(namespace, id, state, clean ? 1 : 0));
  }
}

const sharing = <T>(database: string, use: (main: Store) => T): T => {
  const main = new Store(database, true);
  try { return use(main); } finally { main.close(); }
};

// A note never changes its text under its identifier, so what was found of it is good while nothing else is withdrawn.
// Inside a write of the tray it is not written down: it is the same file.
function isClean(main: Store, memory: Memory, namespace: string, note: Pick<Compared, 'record_id' | 'text'>, state: string, inTray = false): boolean {
  const known = memory.clean(namespace, note.record_id, state);
  if (known !== undefined) return known;
  const clean = main.withdrawnBefore(namespace, note.text, true).length === 0;
  if (!inTray) memory.found(namespace, note.record_id, state, clean);
  return clean;
}

// ── What there is to ask ───────────────────────────────────────────────────

// Of one kind: searched, not passed in the exam, or no longer offered because the person refuses it.
export type KindState = {state: 'searched' | 'not_passed' | 'refused'; refused: number; answered: number};
type Asking = {notes: [Compared, Compared]; pair: string; questions: Question[]; last: boolean};
export type Counts = {
  // Pairs of every two notes that may leave, those chosen, those of them already compared, and those left.
  possible: number; chosen: number; compared: number; left: number;
  // Notes kept in because they hold a text that was withdrawn.
  held_back: number;
  // Pairs not asked whether they say the same: of two persons, of an unknown one or of two kinds.
  apart: number;
};
type Look = {counts: Counts; asking: Asking[]; kinds: Record<Question, KindState>};

function stateOf(cards: Told[], model: string, kind: Kind, passed: boolean): KindState {
  const answered = cards.filter(card => card.source === 'model' && card.model === model && card.kind === kind && card.state !== 'waiting');
  // «Both hold» says that there was nothing to choose, and undoing it, that it was a mistake.
  const refused = answered.filter(card => card.state !== 'applied').length;
  return {state: !passed ? 'not_passed' : answered.length >= ENOUGH_ANSWERS && refused * 2 > answered.length ? 'refused' : 'searched',
    refused, answered: answered.length};
}

function look(where: Where, memory: Memory, scope: Scope, model: string, projects: string[], progress: (done: number, of: number) => void): Look {
  const {may_propose} = standing(where.configPath);
  return sharing(where.database, main => {
    const cards = memory.cards(scope);
    const kinds = Object.fromEntries(QUESTIONS.map((question): [Question, KindState] => {
      return [question, stateOf(cards, model, CARD[question], may_propose[question])];
    })) as Record<Question, KindState>;
    const on = QUESTIONS.filter(question => kinds[question].state === 'searched');

    // A card applied in a database that was put back from a copy is as if it had not been.
    const applied = main.tidied(scope, cards.filter(card => card.state === 'applied').map(card => card.id));
    const told = cards.filter(card => card.notes.length === 2 && (card.state !== 'applied' || applied.has(card.id)));
    const byModel = new Set(told.filter(card => card.kind === 'same_idea' || card.kind === 'contradiction' || card.kind === 'union').map(card => card.pair));
    const byRules = new Set(told.filter(card => !byModel.has(card.pair)).map(card => card.pair));
    // Of two copies, the one that would go is not asked about.
    const copies = new Set(told.filter(card => card.kind === 'repeated' && card.state === 'waiting').map(card => card.notes[1].record_id));

    const state = main.withdrawalState(scope.namespace);
    const permitted = (currentNotes(main, scope) as unknown[] as Compared[]).filter(note => note.project !== null && projects.includes(note.project));
    const known = new Set(permitted.map(note => note.record_id));
    if (where.without.some(id => !known.has(id))) {
      throw new CortexError('EGRESS_UNKNOWN_NOTE', 'a note to take out is not in the list. Ask for the notice again');
    }
    const clean = permitted.filter((note, i) => {
      progress(i, permitted.length);
      return isClean(main, memory, scope.namespace, note, state);
    });
    const notes = clean.filter(note => !where.without.includes(note.record_id) && !copies.has(note.record_id));

    const alike = (a: Compared, b: Compared) => samePerson(a, b) && a.kind === b.kind;
    const applies = (question: Question, a: Compared, b: Compared) => question === 'contradiction' || alike(a, b);
    const {pairs, possible} = chooseCandidates(notes, (a, b) => on.some(question => applies(question, a, b)) && !byRules.has(pairKey([a, b])));
    const asked = memory.asked(scope, model);
    const asking: Asking[] = [];
    for (const [a, b] of pairs) {
      const pair = pairKey([a, b]);
      if (byModel.has(pair)) continue;
      const before = (question: Question) => asked.get(`${question} ${pair}`);
      const questions = on.filter(question => applies(question, a, b) && before(question) !== 'no');
      if (questions.length > 0) asking.push({notes: [a, b], pair, questions, last: questions.some(question => before(question) === 'unusable')});
    }
    // One that gave no usable answer waits behind those never asked, so that it does not hold the rest back.
    asking.sort((a, b) => Number(a.last) - Number(b.last));
    let apart = 0;
    if (on.includes('same')) {
      for (const among of Map.groupBy(notes, note => note.project).values()) {
        among.forEach((a, i) => { for (const b of among.slice(i + 1)) if (!alike(a, b)) apart++; });
      }
    }
    return {kinds, asking, counts: {possible, chosen: pairs.length, compared: pairs.length - asking.length, left: asking.length,
      held_back: permitted.length - clean.length, apart}};
  });
}

// ── The notice, before anything leaves ─────────────────────────────────────

type Amount = {calls: number; tokens: number};
type Gate = Pick<Notice, 'provider' | 'destination' | 'args' | 'model' | 'projects'>;

// The notes that the way out lists now, less these.
const allBut = (where: Where, scope: Scope, projects: string[], ids: string[]) => sharing(where.database, main =>
  main.outgoing(scope.namespace, projects, notes => notes.map(note => note.record_id))).filter(id => !ids.includes(id));

const gateOf = (where: Where) => ({configPath: where.configPath, scopePath: where.scopePath, database: where.database});

const usedBy = (configPath: string | undefined, counted: (at: string, id: string) => boolean): Amount => readReceipts(configPath)
  .filter(receipt => counted(receipt.at, receipt.id)).reduce((sum, {calls, usage, estimated_tokens}) => ({calls: sum.calls + calls,
    tokens: sum.tokens + (usage === 'UNKNOWN' ? estimated_tokens : usage.input_tokens + usage.output_tokens)}), {calls: 0, tokens: 0});

// What the caps leave for one pass.
function roomIn(config: ReturnType<typeof loadModelConfig>): Amount {
  const month = new Date().toISOString().slice(0, 7);
  const used = usedBy(config.path, at => new Date(at).toISOString().slice(0, 7) === month);
  return {calls: Math.min(config.max_calls_per_pass, config.max_calls_per_month - used.calls),
    tokens: Math.min(config.max_tokens_per_pass, config.max_tokens_per_month - used.tokens)};
}

export type NothingToAsk = 'NOT_CONFIGURED' | 'NOT_EXAMINED' | 'OUTDATED' | 'NO_KIND' | 'NO_PROJECT' | 'TRAY_FULL' | 'CAP' | 'ALL_COMPARED';
type Said = {counts: Counts | null; kinds: Record<Question, KindState> | null};
export type SearchNotice = Said & {status: 'NOTICE'} & Gate & {notes: Array<{record_id: string; project: string; text: string}>;
  pairs: number;
  // At most: a first no is enough for a pair, so it is usually far less.
  calls: number; estimated_tokens: number; fingerprint: string};
export type Prepared = SearchNotice | Said & {status: NothingToAsk};

type Plan = {notice: SearchNotice; asking: Asking[]; model: string; max: Amount};

function plan(where: Where, tray: TidyStore, memory: Memory, scope: Scope, progress: (done: number, of: number) => void): Plan | Said & {status: NothingToAsk} {
  const {status} = standing(where.configPath);
  if (status !== 'EXAMINED') return {status, counts: null, kinds: null};
  const config = loadModelConfig(where.configPath);
  if (config.allowed_projects.length === 0) return {status: 'NO_PROJECT', counts: null, kinds: null};
  const {counts, kinds, asking} = look(where, memory, scope, config.model!, config.allowed_projects, progress);
  const nothing = (status: NothingToAsk) => ({status, counts, kinds});
  if (QUESTIONS.every(question => kinds[question].state !== 'searched')) return nothing('NO_KIND');
  if (asking.length === 0) return nothing('ALL_COMPARED');
  if (sharing(where.database, main => tray.summary(main, scope)).waiting >= MAX_WAITING) return nothing('TRAY_FULL');

  // What each question adds to the two texts, from the notice of one real pair.
  const bytes = ({notes}: Asking) => Buffer.byteLength(JSON.stringify({schema_version: 1, notes: notes.map(({text}, i) => ({n: i + 1, text}))}), 'utf8');
  const added = new Map(QUESTIONS.map((question): [Question, {calls: number; bytes: number}] => {
    const first = asking.find(item => item.questions.includes(question));
    if (first === undefined) return [question, {calls: 0, bytes: 0}];
    const ids = first.notes.map(note => note.record_id);
    const {calls, estimated_tokens} = pairNotice({...gateOf(where), without: allBut(where, scope, config.allowed_projects, ids)}, question);
    return [question, {calls, bytes: calls === 0 ? 0 : 3 * estimated_tokens / calls - bytes(first)}];
  }));
  const max = roomIn(config);
  // Only the pairs that can be reached if every answer is a no at the first call: no other note is announced.
  const most = {calls: 0, tokens: 0}, least = {calls: 0, tokens: 0};
  const reached: Asking[] = [];
  for (const item of asking) {
    const asks = item.questions.map(question => ({calls: added.get(question)!.calls, tokens: tokensOf(bytes(item) + added.get(question)!.bytes)}));
    // A pair is not begun without room for all the calls of its first question.
    if (least.calls + asks[0].calls > max.calls || least.tokens + asks[0].calls * asks[0].tokens > max.tokens) continue;
    reached.push(item);
    for (const {calls, tokens} of asks) {
      most.calls += calls;
      most.tokens += calls * tokens;
      least.calls++;
      least.tokens += tokens;
    }
  }
  if (reached.length === 0) return nothing('CAP');
  const ids = [...new Set(reached.flatMap(item => item.notes.map(note => note.record_id)))];
  const gate = prepareNotice({...gateOf(where), without: allBut(where, scope, config.allowed_projects, ids)});
  const {provider, destination, args, model, projects, notes} = gate;
  // Withdrawn, or changed, since they were read a moment ago.
  if (notes.length !== ids.length) throw noticeChanged();
  const calls = Math.min(most.calls, max.calls), estimated_tokens = Math.min(most.tokens, max.tokens);
  return {asking: reached, model: config.model!, max, notice: {status: 'NOTICE', counts, kinds, provider, destination, args, model, projects, notes,
    pairs: reached.length, calls, estimated_tokens,
    // Of the notice of the way out, which covers the configuration, the identity, the texts and what was sent before, and of
    // which notes are put together and what is asked of them.
    fingerprint: sha(['tidy', gate.fingerprint, calls, estimated_tokens, reached.map(({pair, questions}) => [pair, questions])])}};
}

const noticeChanged = () => new CortexError('EGRESS_NOTICE_CHANGED', 'the yes was not given to what there is now. Nothing left. Ask for a new notice');

function opened<T>(where: Where, use: (tray: TidyStore, memory: Memory) => T): T {
  const tray = new TidyStore(where.proposals, {mainPath: where.database});
  let memory: Memory | undefined;
  const close = () => { memory?.close(); tray.close(); };
  let value: T;
  try {
    memory = new Memory(where.proposals, where.database);
    value = use(tray, memory);
  } catch (error) {
    close();
    throw error;
  }
  if (value instanceof Promise) return value.finally(close) as T;
  close();
  return value;
}

type Progress = (what: 'reading' | 'asking', done: number, of: number) => void;

// What would be asked and what would leave for it. It sends nothing.
export function prepareSearch(where: Where, scope: Scope, progress: Progress = () => {}): Prepared {
  return opened(where, (tray, memory) => {
    const made = plan(where, tray, memory, scope, (done, of) => progress('reading', done, of));
    return 'notice' in made ? made.notice : made;
  });
}

// ── Asking ─────────────────────────────────────────────────────────────────

// Why the pass ended before its last pair: a state of the model, the caps, or a tray without room.
export type Stopped = Exclude<Judgement, {state: 'OK'}>['state'] | 'CAP' | 'TRAY_FULL' | 'NOTICE_CHANGED' | 'OUTCOME_UNKNOWN';
export type Searched = {status: 'SEARCHED'; counts: Counts; kinds: Record<Question, KindState>; model: string; added: string[];
  // Of this pass: pairs asked about to the end, replies thrown away, pairs whose notes changed meanwhile.
  asked: number; unusable: number; changed: number; used: Amount; stopped: Stopped | null};

// After these the next pair would fail too. The others are about this pair, or may be.
const ENDS_ALL: Stopped[] = ['AUTH_REQUIRED', 'ENTITLEMENT_DENIED', 'QUOTA_EXHAUSTED', 'PROVIDER_UNAVAILABLE', 'CANCELLED'];
const OF_THE_PERSON: Stopped[] = ['AUTH_REQUIRED', 'ENTITLEMENT_DENIED', 'QUOTA_EXHAUSTED'];

// Of the way out: what it refused about this pair is no answer, and what it refused about the whole ends the pass.
async function answered<T>(ask: () => Promise<T>): Promise<T | 'CAP' | 'OUTCOME_UNKNOWN' | 'NOTICE_CHANGED' | undefined> {
  for (let again = false; ; again = true) {
    try {
      return await ask();
    } catch (error) {
      const code = error instanceof CortexError ? error.code : '';
      if (code === 'EGRESS_CAP_EXCEEDED') return 'CAP';
      if (code === 'EGRESS_OUTCOME_UNKNOWN') return 'OUTCOME_UNKNOWN';
      if (code === 'EGRESS_CONFIG_INVALID' || code === 'MODEL_NOT_EXAMINED') return 'NOTICE_CHANGED';
      if (!['EGRESS_NOTICE_CHANGED', 'EGRESS_UNKNOWN_NOTE', 'EGRESS_NOTHING_TO_SEND', 'INVALID_INPUT'].includes(code)) throw error;
      // Another note came or went meanwhile. Once more, from what there is now.
      if (again) return undefined;
    }
  }
}

// `yes` is the fingerprint of the notice. Every proposal goes into the tray as soon as it is known, so a pass that is cut
// keeps what it found, and the next one asks only what is left.
export async function searchWithModel(where: Where, scope: Scope, yes: string, signal?: AbortSignal, progress: Progress = () => {}): Promise<Searched> {
  return opened(where, async (tray, memory): Promise<Searched> => {
    const made = plan(where, tray, memory, scope, (done, of) => progress('reading', done, of));
    if (!('notice' in made) || made.notice.fingerprint !== yes) throw noticeChanged();
    const {notice, asking, model, max} = made;
    const before = new Set(readReceipts(where.configPath).map(receipt => receipt.id));
    const used = () => usedBy(where.configPath, (_, id) => !before.has(id));
    const agreed = new Map(notice.notes.map(note => [note.record_id, note.text]));
    const added: string[] = [];
    let asked = 0, unusable = 0, changed = 0, stopped: Stopped | null = null;

    // One question about one pair. Undefined when its notes are not those of the yes any more.
    const ask = async ({notes}: Asking, question: Question): Promise<Judgement | 'CAP' | 'NOTICE_CHANGED' | undefined> => {
      const ids = notes.map(note => note.record_id);
      // Good while nothing else is withdrawn: the way out asks it in every look, with the notes in its hand.
      const state = sharing(where.database, main => {
        const now = main.withdrawalState(scope.namespace);
        return notes.every(note => isClean(main, memory, scope.namespace, note, now)) ? now : undefined;
      });
      if (state === undefined) return undefined;
      const gate = {...gateOf(where), without: allBut(where, scope, notice.projects, ids), holds: (main: Store) => main.withdrawalState(scope.namespace) === state};
      const pair = pairNotice(gate, question);
      const same = (['provider', 'destination', 'args', 'model', 'projects'] as const).every(key => JSON.stringify(pair[key]) === JSON.stringify(notice[key]));
      if (!same) return 'NOTICE_CHANGED';
      if (pair.notes.length !== 2 || pair.notes.some(note => agreed.get(note.record_id) !== note.text || !ids.includes(note.record_id))) return undefined;
      const spent = used();
      if (spent.calls + pair.calls > max.calls || spent.tokens + pair.estimated_tokens > max.tokens) return 'CAP';
      return judgePair({...gate, yes: pair.fingerprint, signal}, question);
    };
    pass: for (const [i, item] of asking.entries()) {
      progress('asking', i, asking.length);
      for (const question of item.questions) {
        if (signal?.aborted) { stopped = 'CANCELLED'; break pass; }
        if (sharing(where.database, main => tray.summary(main, scope)).waiting >= MAX_WAITING) { stopped = 'TRAY_FULL'; break pass; }
        const reply = await answered(() => ask(item, question));
        if (reply === undefined) { changed++; continue pass; }
        if (typeof reply === 'string') { stopped = reply; break pass; }
        if (reply.state !== 'OK') {
          const cancelled = signal?.aborted === true;
          if (!cancelled && !OF_THE_PERSON.includes(reply.state)) memory.tell(scope, model, question, item.pair, 'unusable');
          if (ENDS_ALL.includes(reply.state)) { stopped = reply.state; break pass; }
          unusable++;
          continue;
        }
        if (!reply.propose) { memory.tell(scope, model, question, item.pair, 'no'); continue; }
        const card = candidate(question, item.notes);
        const said = sharing(where.database, main => tray.propose(main, scope, {model}, [card], {stands: ({said_by}) => {
          // Asked only of the new one: those that wait are looked at when the rules search.
          if (said_by !== undefined) return true;
          const now = main.withdrawalState(scope.namespace);
          return item.notes.every(note => isClean(main, memory, scope.namespace, note, now, true));
        }}));
        if (said.added.length === 0) { changed++; continue pass; }
        added.push(...said.added);
        break;
      }
      asked++;
    }
    const {counts, kinds} = look(where, memory, scope, model, notice.projects, () => {});
    return {status: 'SEARCHED', counts, kinds, model, added, asked, unusable, changed, used: used(), stopped};
  });
}

// A later date alone says nothing: only between two notes of one person that the model finds in conflict is it said that one
// gives a newer fact, and the card marks neither.
function candidate(question: Question, notes: [Compared, Compared]): Candidate {
  const [a, b] = notes;
  return {kind: CARD[question], reason: question === 'same' ? 'same_meaning' : samePerson(a, b) && !sameDay(a, b) ? 'newer_data' : 'conflict',
    notes: notes.map(({record_id, version}) => ({record_id, version}))};
}

// ── Joining (SC-024) ───────────────────────────────────────────────────────

// The pairs of a waiting card of "same idea" of this model: it has already said six times that they say the same. It is asked once
// which sentences to keep, answers with numbers, and what they come to is copied here.
export type UnionCounts = {
  // Pairs that wait as the same idea, those already asked or answered, those that cannot be joined and those left.
  waiting: number; compared: number; not_joinable: number; left: number};
type SaidUnion = {counts: UnionCounts | null; kind: KindState | null};
export type UnionNotice = SaidUnion & {status: 'NOTICE'} & Gate & {notes: SearchNotice['notes']; pairs: number; calls: number; estimated_tokens: number;
  fingerprint: string};
export type PreparedUnions = UnionNotice | SaidUnion & {status: NothingToAsk};
export type SearchedUnions = Omit<Searched, 'counts' | 'kinds'> & {counts: UnionCounts; kind: KindState};

type ToJoin = {notes: TidyNote[]; pair: string; last: boolean};
const cut = (text: string) => sentencesOf(text) ?? [];

function lookUnions(where: Where, tray: TidyStore, memory: Memory, scope: Scope, model: string, projects: string[]):
    {counts: UnionCounts; kind: KindState; asking: ToJoin[]} {
  return sharing(where.database, main => {
    const pairs = tray.waiting(main, scope, 'same_idea').filter(card => card.said_by.model === model);
    const cards = memory.cards(scope);
    const asked = memory.askedUnions(scope, model);
    const state = main.withdrawalState(scope.namespace);
    const counts: UnionCounts = {waiting: pairs.length, compared: 0, not_joinable: 0, left: 0};
    const asking: ToJoin[] = [];
    for (const {notes: refs} of pairs) {
      const pair = pairKey(refs);
      const others = cards.filter(card => card.pair === pair);
      if (asked.get(pair) === 'no' || others.some(card => card.kind === 'union')) { counts.compared++; continue; }
      const notes = main.tidyNotes(scope.namespace, refs.map(note => note.record_id));
      if (!joinable(notes[0], notes[1]) || !projects.includes(notes[0].project!) || others.some(card => card.kind === 'contradiction') ||
          notes.some(note => where.without.includes(note.record_id) || sentencesOf(note.text) === undefined || !isClean(main, memory, scope.namespace, note, state))) {
        counts.not_joinable++;
        continue;
      }
      asking.push({notes, pair, last: asked.has(pair)});
    }
    asking.sort((a, b) => Number(a.last) - Number(b.last));
    counts.left = asking.length;
    return {counts, asking, kind: stateOf(cards, model, 'union', standing(where.configPath).may_propose.same)};
  });
}

type UnionPlan = {notice: UnionNotice; asking: ToJoin[]; model: string; max: Amount};

function planUnions(where: Where, tray: TidyStore, memory: Memory, scope: Scope): UnionPlan | SaidUnion & {status: NothingToAsk} {
  const {status} = standing(where.configPath);
  if (status !== 'EXAMINED') return {status, counts: null, kind: null};
  const config = loadModelConfig(where.configPath);
  if (config.allowed_projects.length === 0) return {status: 'NO_PROJECT', counts: null, kind: null};
  const {counts, kind, asking} = lookUnions(where, tray, memory, scope, config.model!, config.allowed_projects);
  const nothing = (why: NothingToAsk) => ({status: why, counts, kind});
  if (kind.state !== 'searched') return nothing('NO_KIND');
  if (asking.length === 0) return nothing('ALL_COMPARED');
  if (sharing(where.database, main => tray.summary(main, scope)).waiting >= MAX_WAITING) return nothing('TRAY_FULL');
  const max = roomIn(config);
  const reached: ToJoin[] = [];
  const most = {calls: 0, tokens: 0};
  for (const item of asking) {
    const {calls, estimated_tokens} = unionNotice({...gateOf(where), without: allBut(where, scope, config.allowed_projects, item.notes.map(note => note.record_id))},
      item.notes.map(note => note.text), cut);
    if (calls === 0 || most.calls + calls > max.calls || most.tokens + estimated_tokens > max.tokens) continue;
    reached.push(item);
    most.calls += calls;
    most.tokens += estimated_tokens;
  }
  if (reached.length === 0) return nothing('CAP');
  const ids = [...new Set(reached.flatMap(item => item.notes.map(note => note.record_id)))];
  const gate = prepareNotice({...gateOf(where), without: allBut(where, scope, config.allowed_projects, ids)});
  const {provider, destination, args, model, projects, notes} = gate;
  if (notes.length !== ids.length) throw noticeChanged();
  return {asking: reached, model: config.model!, max, notice: {status: 'NOTICE', counts, kind, provider, destination, args, model, projects, notes,
    pairs: reached.length, calls: most.calls, estimated_tokens: most.tokens,
    fingerprint: sha(['tidy_union', gate.fingerprint, most.calls, most.tokens, reached.map(({pair}) => pair)])}};
}

// What would be asked to join and what would leave for it. It sends nothing.
export function prepareUnions(where: Where, scope: Scope): PreparedUnions {
  return opened(where, (tray, memory) => {
    const made = planUnions(where, tray, memory, scope);
    return 'notice' in made ? made.notice : made;
  });
}

export async function searchUnions(where: Where, scope: Scope, yes: string, signal?: AbortSignal, progress: Progress = () => {}): Promise<SearchedUnions> {
  return opened(where, async (tray, memory): Promise<SearchedUnions> => {
    const made = planUnions(where, tray, memory, scope);
    if (!('notice' in made) || made.notice.fingerprint !== yes) throw noticeChanged();
    const {notice, asking, model, max} = made;
    const before = new Set(readReceipts(where.configPath).map(receipt => receipt.id));
    const used = () => usedBy(where.configPath, (_, id) => !before.has(id));
    const added: string[] = [];
    let asked = 0, unusable = 0, changed = 0, stopped: Stopped | null = null;

    // Undefined when the notes are not those of the yes any more.
    const ask = async ({notes}: ToJoin) => {
      const ids = notes.map(note => note.record_id), texts = notes.map(note => note.text);
      const state = sharing(where.database, main => {
        const now = main.withdrawalState(scope.namespace);
        return notes.every(note => isClean(main, memory, scope.namespace, note, now)) ? now : undefined;
      });
      if (state === undefined) return undefined;
      const gate = {...gateOf(where), without: allBut(where, scope, notice.projects, ids), holds: (main: Store) => main.withdrawalState(scope.namespace) === state};
      const pair = unionNotice(gate, texts, cut);
      const same = (['provider', 'destination', 'args', 'model', 'projects'] as const).every(key => JSON.stringify(pair[key]) === JSON.stringify(notice[key]));
      if (!same) return 'NOTICE_CHANGED' as const;
      if (pair.notes.length !== 2 || pair.notes.some(note => texts[ids.indexOf(note.record_id)] !== note.text)) return undefined;
      const spent = used();
      if (spent.calls + pair.calls > max.calls || spent.tokens + pair.estimated_tokens > max.tokens) return 'CAP' as const;
      const reply = await judgeUnion({...gate, yes: pair.fingerprint, signal}, texts, cut);
      if (reply.state !== 'OK') return reply;
      // The numbers go through the notes in the order that they were sent.
      const sent = pair.notes.flatMap(({record_id, text}) => cut(text).map((_, i): Sentence => ({record_id, sentence: i + 1})));
      return {state: 'OK' as const, picks: reply.sentences.map(n => sent[n - 1])};
    };

    for (const [i, item] of asking.entries()) {
      progress('asking', i, asking.length);
      if (signal?.aborted) { stopped = 'CANCELLED'; break; }
      if (sharing(where.database, main => tray.summary(main, scope)).waiting >= MAX_WAITING) { stopped = 'TRAY_FULL'; break; }
      const reply = await answered(() => ask(item));
      if (reply === undefined) { changed++; continue; }
      if (typeof reply === 'string') { stopped = reply; break; }
      if (reply.state !== 'OK') {
        if (signal?.aborted !== true && !OF_THE_PERSON.includes(reply.state)) memory.tellUnion(scope, model, item.pair, 'unusable');
        if (ENDS_ALL.includes(reply.state)) { stopped = reply.state; break; }
        unusable++;
        continue;
      }
      asked++;
      if (reply.picks.length === 0) { memory.tellUnion(scope, model, item.pair, 'no'); continue; }
      const card: Candidate = {kind: 'union', reason: 'each_adds', notes: item.notes.map(({record_id, version}) => ({record_id, version})), sentences: reply.picks};
      const notes = sharing(where.database, main => main.tidyStandings(scope.namespace, [item.notes.map(note => note.record_id)])[0]);
      if ([...notes.values()].some(standing => standing !== 'current')) { changed++; continue; }
      // Numbers that are there and yet make no union: out of order, of one note alone, or that say a thing twice.
      if (unionOf(item.notes, reply.picks) === undefined) {
        memory.tellUnion(scope, model, item.pair, 'unusable');
        unusable++;
        continue;
      }
      const said = sharing(where.database, main => tray.propose(main, scope, {model}, [card]));
      if (said.added.length === 0) changed++;
      added.push(...said.added);
    }
    const {counts, kind} = lookUnions(where, tray, memory, scope, model, notice.projects);
    return {status: 'SEARCHED', counts, kind, model, added, asked, unusable, changed, used: used(), stopped};
  });
}
