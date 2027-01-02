// SC-004 annex A1 (PROPOSED): candidate lessons. An episode says what happened; a lesson, what to do about it, and it is a
// proposal until a person says yes in the tidy tray. This file says what repeats, by rules, and takes the sentences that the
// person or their assistant wrote: it writes none and calls no model. The text of a lesson stays in the episode file. What a
// lesson says is data: nothing here, nor in the tray, does what it asks for.
import { realpathSync } from 'node:fs';
import { EpisodeStore, type EpisodeView, type Lesson, lessonText, MAX_LESSON_BYTES, refuseWithdrawnLesson } from './episode_store.ts';
import { CortexError } from './errors.ts';
import { bounded, integer, loose, object, scopeFrom, type Store } from './store.ts';
import { type LessonReader, type LessonShown, only, type TidyRow, type TidyStore } from './tidy_store.ts';

type Scope = {principal: string; namespace: string};
export type Paths = {database: string; episodes: string};
export const MIN_CASES = 3;
const MAX_MIN = 100;
const MAX_PROPOSED = 10;
const MAX_CITED = 10;

type Outcome = 'added' | 'already_waiting' | 'already_saved' | 'answered_before' | 'left_out';
export type ProposeReply = {schema_version: 1; lessons: Array<{outcome: Outcome; proposal_id: string | null}>};
export type Repeated = {intent: string; project: string | null; cases: number; told: number; episodes: EpisodeView[];
  ended_otherwise: EpisodeView[]; inconclusive: EpisodeView[]; waiting: string[]};
// `answered` and `short_of_proof` are how many more repeat: those that the person has answered with nothing new since, and those
// that only get to `min` with accounts without a proof.
export type RepeatedOperation = Omit<Repeated, 'intent'> & {operation_id: string; result_class: string};
// `repeated_operations` is only there when there is one.
export type LookReply = {schema_version: 1; min: number; repeated: Repeated[]; repeated_operations?: RepeatedOperation[];
  answered: number; short_of_proof: number};

const refused = (at: number, why: string) => new CortexError('INVALID_INPUT', `lesson ${at + 1}: ${why}. Nothing was proposed`);

// A sentence that ends and another one that begins, with a capital or without it. A word of one or two letters, or one of these
// before a small letter, is an abbreviation, as a title always is; a number at the start is that of a list.
const TITLES = new Set(['dra', 'prof', 'sra', 'srta']);
const SHORTENED = new Set(['aprox', 'approx', 'art', 'avda', 'cap', 'dept', 'dpto', 'etc', 'ext', 'fig', 'max', 'min', 'num', 'pag', 'pags', 'tel', 'vol']);
function twoSentences(text: string): boolean {
  if (/;\s+\S/u.test(text)) return true;
  return [...text.matchAll(/([\p{L}\p{N}]+)([.!?…]+)(["»”')\]]*)\s+["«“'(¿¡]*(\p{L})/gu)].some(({index, 1: word, 2: mark, 3: closing, 4: next}) => {
    if ([...word].length < 3 && !(/\p{N}/u.test(word) && index > 0)) return false;
    if (TITLES.has(loose(word))) return false;
    return /\p{Lu}/u.test(next) || (/^[.!?]$/.test(mark) && closing === '' && !SHORTENED.has(loose(word)));
  });
}
const line = (value: unknown, at: number, name: string) => {
  let text: string;
  try { text = bounded(value, MAX_LESSON_BYTES).trim(); } catch { throw refused(at, `${name} is needed, of ${MAX_LESSON_BYTES} bytes at most`); }
  // One line, so that it cannot pass for one of those that the program writes.
  if (/[\n\r\v\f\u0085\u2028\u2029]/u.test(text)) throw refused(at, `${name} is one line`);
  return text;
};

// The same words whatever their capitals, accents, spaces and final stops.
const bare = (text: string) => loose(text).replace(/[\s.!…]+$/u, '');
// Said in other words, it is not known either, and the card has to point it out.
const UNKNOWN = new Set(['unknown', 'not known', 'no se conoce', 'no se sabe', 'desconocido']);
const isUnknown = (text: string) => UNKNOWN.has(bare(text));

type Asked = Omit<Lesson, 'project'> & {project?: string};
function askedFrom(value: unknown, at: number): Asked {
  const data = object(value);
  only(data, ['statement', 'applies_when', 'not_when', 'project', 'episodes']);
  const statement = line(data.statement, at, 'statement');
  if (isUnknown(statement)) throw refused(at, 'statement says nothing');
  if (twoSentences(statement)) throw refused(at, 'statement says more than one thing. Propose one lesson for each');
  const [applies_when, not_when] = (['applies_when', 'not_when'] as const).map(name => {
    const text = line(data[name], at, `${name} (or "unknown")`);
    return isUnknown(text) ? 'unknown' : text;
  });
  if (!Array.isArray(data.episodes) || data.episodes.length < 1 || data.episodes.length > MAX_CITED) {
    throw refused(at, `episodes names from 1 to ${MAX_CITED} episodes`);
  }
  const episodes = data.episodes.map(id => bounded(id, 128));
  if (new Set(episodes).size !== episodes.length) throw refused(at, 'an episode is named twice');
  return {statement, applies_when, not_when, episodes, ...(data.project !== undefined && {project: bounded(data.project, 128)})};
}

// ── The same proof ─────────────────────────────────────────────────────────

const proofs = (episode: EpisodeView) => episode.evidence === 'unknown' ? [] : episode.evidence;
const named = (episode: EpisodeView) => proofs(episode).flatMap(item => item.kind === 'file' ? [`file:${item.sha256}`] : item.kind === 'run' ? [`run:${item.id}`] : []);
const codes = (episode: EpisodeView) => proofs(episode).flatMap(item => item.kind === 'exit_code' ? [item.code] : []);

// The same file or the same run. An exit code says neither which run it was of, so, when one of the two has nothing else, they
// are two only if they have different dates.
function sameProof(a: EpisodeView, b: EpisodeView): boolean {
  const [ofA, ofB] = [named(a), named(b)];
  if (ofA.some(name => ofB.includes(name))) return true;
  if ((ofA.length > 0 && ofB.length > 0) || !codes(a).some(code => codes(b).includes(code))) return false;
  return a.date === b.date || a.date === 'unknown' || b.date === 'unknown';
}

// How many cases there are with a proof, those that share one as one, and how many accounts without it.
function counted(episodes: EpisodeView[]): {cases: number; told: number} {
  let groups: EpisodeView[][] = [];
  const observed = episodes.filter(episode => episode.basis === 'observed');
  for (const episode of observed) {
    const same = groups.filter(group => group.some(other => sameProof(episode, other)));
    groups = [...groups.filter(group => !same.includes(group)), [episode, ...same.flat()]];
  }
  return {cases: groups.length, told: episodes.length - observed.length};
}

// ── Reading and proposing ──────────────────────────────────────────────────

function withEpisodes<T>(main: Store, {database, episodes}: Paths, use: (store: EpisodeStore) => T): T {
  const store = new EpisodeStore(episodes, {mainPath: database, main});
  try { return use(store); } finally { store.close(); }
}

// It could not be run: that says nothing of the method, so it is no case of a failure and decides nothing (SC-026 annex A1).
const blocked = (episode: EpisodeView) => episode.result_class === 'environment_block';
const failed = (episode: EpisodeView) => episode.verdict === 'bad' && !blocked(episode);
const decisive = (episode: EpisodeView) => episode.verdict === 'good' || failed(episode);
const orNull = (value: string) => value === 'unknown' ? null : value;

function shownFrom(lesson: Lesson, episodes: EpisodeView[]): LessonShown {
  const cited = episodes.filter(episode => lesson.episodes.includes(episode.episode_id));
  const others = episodes.filter(episode => !cited.includes(episode));
  const ends = new Set(cited.filter(decisive).map(episode => episode.verdict));
  const alike = (episode: EpisodeView) => ends.size === 1 && ends.has(episode.verdict);
  const held = cited.filter(blocked).length;
  return {statement: lesson.statement, applies_when: orNull(lesson.applies_when), not_when: orNull(lesson.not_when), project: orNull(lesson.project),
    text: lessonText(lesson), source_ref: `lesson from episodes: ${cited.map(episode => episode.episode_id).join(', ')}`,
    observed_at: cited.map(episode => episode.date).filter(date => date !== 'unknown').sort().at(-1) ?? null, ...counted(cited.filter(episode => !blocked(episode))),
    ...(held > 0 && {blocked: held}), episodes: cited,
    ended_otherwise: others.filter(episode => decisive(episode) && !alike(episode)), inconclusive: others.filter(episode => !decisive(episode)),
    ended_alike: others.filter(episode => decisive(episode) && alike(episode))};
}

// How the tray reads the lessons of an episode file (`TidyOptions`).
export const lessonReader = (database: string): LessonReader => (main, episodes, use, hold = false) => withEpisodes(main, {database, episodes}, store => {
  const run = () => use((scope, ids) => new Map(store.lessons(scope, ids).map(({lesson, episodes}) => [lesson.lesson_id, shownFrom(lesson, episodes)])));
  return hold ? store.transaction(run) : run();
});

// The same question: the same three sentences about the same project, whatever their capitals, accents, spaces and final stops.
const question = ({statement, applies_when, not_when, project}: Lesson) => JSON.stringify([statement, applies_when, not_when, project].map(bare));

// Takes what the person or their assistant wrote to the tray, each statement as a card of its own. It is refused whole if any of them is wrong,
// names an episode that is not there or holds a withdrawn text. `main` is only read.
export function propose(tray: TidyStore, main: Store, owner: Scope, paths: Paths, input: unknown): ProposeReply {
  const scope = scopeFrom(owner);
  const data = object(input);
  only(data, ['proposed_by', 'lessons']);
  const by = data.proposed_by === 'person' ? 'person' : object(data.proposed_by) as {model: string};
  if (by !== 'person') only(by, ['model']);
  if (!Array.isArray(data.lessons) || data.lessons.length < 1 || data.lessons.length > MAX_PROPOSED) throw new CortexError('INVALID_INPUT');
  const asked = data.lessons.map(askedFrom);
  return withEpisodes(main, paths, store => {
    store.clean(scope);
    const views = new Map(store.list(scope).map(episode => [episode.episode_id, episode]));
    const lessons = asked.map(({project, ...rest}, at): Lesson => {
      const cited = rest.episodes.map(id => views.get(id));
      if (cited.includes(undefined)) throw new CortexError('NOT_FOUND', `lesson ${at + 1} names an episode that is not in the file. Nothing was proposed`);
      const own = cited[0]!.project;
      if (cited.some(episode => episode!.project !== own) || (project ?? own) !== own) throw refused(at, 'its episodes are of one project, and so is it');
      const lesson = {...rest, project: own};
      refuseWithdrawnLesson(main, scope.namespace, lesson, at);
      return lesson;
    });
    const file = realpathSync(paths.episodes);
    // The tray first and the episodes inside, as when a yes is applied. Cut in between, the lesson is in the file and in no
    // tray, where nobody sees it, and proposing it again uses it.
    return tray.lessons(main, scope, (rows, add, room) => store.transaction(() => {
      const kept = store.lessons(scope).map(({lesson}) => lesson);
      return {schema_version: 1 as const, lessons: lessons.map(lesson => {
        const same = kept.filter(other => question(other) === question(lesson)).map(other => other.lesson_id);
        const before = rows.filter(row => row.lesson !== null && same.includes(row.lesson.lesson_id));
        const waiting = before.find(row => row.state === 'waiting');
        if (waiting) return {outcome: 'already_waiting' as const, proposal_id: waiting.proposal_id};
        if (main.sameText(scope.namespace, lessonText(lesson), [], {kind: null, project: orNull(lesson.project)}).identical.length > 0) {
          return {outcome: 'already_saved' as const, proposal_id: null};
        }
        if (before.length > 0 && !lesson.episodes.some(id => isNewCase(views.get(id)!, seenIn(before, views, kept)))) {
          return {outcome: 'answered_before' as const, proposal_id: null};
        }
        if (room() <= 0) return {outcome: 'left_out' as const, proposal_id: null};
        const lost = kept.find(other => !rows.some(row => row.lesson?.lesson_id === other.lesson_id) &&
          JSON.stringify([lessonText(other), other.project, other.episodes]) === JSON.stringify([lessonText(lesson), lesson.project, lesson.episodes]));
        const lesson_id = lost?.lesson_id ?? store.addLesson(scope, lesson);
        const proposal_id = add(lesson_id, file, by);
        kept.push({...lesson, lesson_id});
        rows.push({proposal_id, state: 'waiting', lesson: {lesson_id, file, seen: []}} as unknown as TidyRow);
        return {outcome: 'added' as const, proposal_id};
      })};
    }));
  });
}

// The episodes that the person had in front when they answered these, and the ones that those lessons cite.
type Seen = {ids: Set<string>; episodes: EpisodeView[]; cited: EpisodeView[]};
function seenIn(rows: TidyRow[], views: Map<string, EpisodeView>, lessons: Array<Lesson & {lesson_id: string}>): Seen {
  const answered = rows.filter(row => row.state !== 'waiting');
  const ids = new Set(answered.flatMap(row => row.lesson!.seen));
  const asked = new Set(answered.map(row => row.lesson!.lesson_id));
  const cited = lessons.filter(lesson => asked.has(lesson.lesson_id)).flatMap(lesson => lesson.episodes);
  return {ids, episodes: [...ids].flatMap(id => views.get(id) ?? []), cited: cited.flatMap(id => views.get(id) ?? [])};
}
// Nothing new: one of those, or another account of the same proof.
const isKnown = (episode: EpisodeView, {ids, episodes}: Seen) => ids.has(episode.episode_id) || episodes.some(other => sameProof(episode, other));
const sameIntent = (a: EpisodeView, b: EpisodeView) => a.intent !== 'unknown' && a.project === b.project && loose(a.intent) === loose(b.intent);
const sameOperation = (a: EpisodeView, b: EpisodeView) => a.operation_id !== undefined && a.project === b.project && a.operation_id === b.operation_id;
// Whose intent a card was asked about: that of what it cites, and of what is there with no operation to have brought it.
// What is on the card only for its operation does not speak for its intent: the card did not have all of that intent.
const speakers = ({cited, episodes}: Seen) => [...cited, ...episodes.filter(other => other.operation_id === undefined)];
// Something new about what was answered. A card has every episode there is of the intents and the operations of those it
// cites, so another one of them came after the answer. One of something else says nothing of it nor when it came. A blocked
// environment decides nothing, so it is something new only of a lesson that is about nothing but that.
const isNewCase = (episode: EpisodeView, seen: Seen) => !isKnown(episode, seen) &&
  (!blocked(episode) || (seen.cited.length > 0 && seen.cited.every(blocked))) &&
  (speakers(seen).some(other => sameIntent(episode, other)) || seen.cited.some(other => sameOperation(episode, other)));

// One of those, or another account of the same proof.
const among = (episode: EpisodeView, taken: EpisodeView[]) => taken.some(other => other === episode || sameProof(other, episode));

// The whole key of a group, the same for the group and for an answer about it.
type Key = (episode: EpisodeView) => string | undefined;
const intentKey: Key = episode => episode.intent === 'unknown' ? undefined : JSON.stringify(['intent', loose(episode.intent), episode.project]);
const operationKey: Key = episode => episode.operation_id === undefined || episode.result_class === undefined ? undefined :
  JSON.stringify(['operation', episode.operation_id, episode.result_class, episode.project]);

// What a lesson is about, told by what it cites: the intent, if all of it is of one; if not, the operation and class, if all of
// it is of one; if neither, each intent it cites.
function keysOf(lesson: Lesson | undefined, seen: EpisodeView[], views: Map<string, EpisodeView>): Array<string | undefined> {
  const cited = lesson?.episodes.flatMap(id => views.get(id) ?? []) ?? [];
  // Nothing left of what it cites: what the card showed speaks only if none of it could have been there for an operation.
  if (cited.length === 0) return seen.some(episode => episode.operation_id !== undefined) ? [] : seen.map(intentKey);
  const shared = (key: Key) => cited.every(episode => key(episode) === key(cited[0]!)) ? key(cited[0]!) : undefined;
  const [intent, operation] = [shared(intentKey), shared(operationKey)];
  if (intent === undefined) return operation === undefined ? cited.map(intentKey) : [operation];
  // With some of it gone, what is left of a card of an operation may be of one intent: it cannot be told which it was.
  return operation !== undefined && cited.length < lesson!.episodes.length ? [] : [intent];
}

// The episodes that each answered card showed of what it was about, by key.
function answeredAbout(rows: TidyRow[], views: Map<string, EpisodeView>, lessons: Array<Lesson & {lesson_id: string}>) {
  const about = new Map<string, EpisodeView[]>();
  for (const row of rows.filter(row => row.state !== 'waiting')) {
    const seen = row.lesson!.seen.flatMap(id => views.get(id) ?? []);
    for (const key of new Set(keysOf(lessons.find(lesson => lesson.lesson_id === row.lesson!.lesson_id), seen, views))) {
      if (key !== undefined) about.set(key, [...about.get(key) ?? [], ...seen.filter(episode => intentKey(episode) === key || operationKey(episode) === key)]);
    }
  }
  return about;
}

// Episodes by the key they have.
function grouped(episodes: EpisodeView[], key: Key): EpisodeView[][] {
  const groups = new Map<string, EpisodeView[]>();
  for (const episode of episodes) {
    const shared = key(episode);
    if (shared !== undefined) groups.set(shared, [...groups.get(shared) ?? [], episode]);
  }
  return [...groups.values()];
}

// What repeats: the episodes of one intent and project that ended badly, from `min` cases with a proof on; and those of one
// operation, class of result and project. It only says so, with the cases in front. What one kind of group counts the other does
// not, neither the episode nor its proof: the intents go first, as they did before the operations, the operations take what is
// left, and those short of proof are counted last.
export function look(tray: TidyStore | undefined, main: Store, owner: Scope, paths: Paths, least: number = MIN_CASES): LookReply {
  const scope = scopeFrom(owner);
  const min = integer(least, 2, MAX_MIN);
  const [every, lessons] = withEpisodes(main, paths, store => [store.list(scope), store.lessons(scope).map(({lesson}) => lesson)]);
  const rows = tray ? tray.lessons(main, scope, held => held) : [];
  const answeredOf = answeredAbout(rows, new Map(every.map(episode => [episode.episode_id, episode])), lessons);
  const reply: LookReply = {schema_version: 1, min, repeated: [], answered: 0, short_of_proof: 0};
  const byIntent: EpisodeView[] = [], byOperation: EpisodeView[] = [];
  type Short = {bad: EpisodeView[]; answered: boolean};
  const short: {intents: Short[]; operations: Short[]} = {intents: [], operations: []};

  // Takes what is listed or answered with cases enough; what only gets there with accounts takes nothing and waits for the
  // end. Gives the counts of what is listed. It is answered when all of it was in an answer about its own key.
  const take = (bad: EpisodeView[], key: Key, taken: EpisodeView[], later: Short[]) => {
    const {cases, told} = counted(bad);
    if (cases + told < min) return undefined;
    const spoken = answeredOf.get(key(bad[0]!)!) ?? [];
    const answered = bad.every(episode => among(episode, spoken));
    if (cases < min) { later.push({bad, answered}); return undefined; }
    taken.push(...bad);
    if (!answered) return {cases, told};
    reply.answered++;
    return undefined;
  };
  // `own` are those that a lesson has to cite for it to be a lesson of the group.
  const about = (group: EpisodeView[], own: EpisodeView[] = group) => {
    const cited = new Set(lessons.filter(lesson => lesson.episodes.some(id => own.some(episode => episode.episode_id === id)))
      .map(lesson => lesson.lesson_id));
    return {ended_otherwise: group.filter(episode => episode.verdict === 'good'), inconclusive: group.filter(episode => !decisive(episode)),
      waiting: rows.filter(row => row.state === 'waiting' && cited.has(row.lesson!.lesson_id)).map(row => row.proposal_id)};
  };

  for (const group of grouped(every, intentKey)) {
    const bad = group.filter(failed);
    const found = take(bad, intentKey, byIntent, short.intents);
    if (found) reply.repeated.push({intent: bad[0].intent, project: orNull(bad[0].project), ...found, episodes: bad, ...about(group)});
  }
  for (const group of grouped(every, episode => episode.operation_id === undefined ? undefined : JSON.stringify([episode.operation_id, episode.project]))) {
    for (const same of grouped(group.filter(failed), operationKey)) {
      const bad = same.filter(episode => !among(episode, byIntent) && !among(episode, byOperation));
      const found = take(bad, operationKey, byOperation, short.operations);
      if (found) {
        (reply.repeated_operations ??= []).push({operation_id: bad[0].operation_id!, result_class: bad[0].result_class!,
          project: orNull(bad[0].project), ...found, episodes: bad,
          ...about(group, group.filter(episode => episode.result_class === bad[0].result_class))});
      }
    }
  }
  const counting = [...byOperation];
  const count = ({bad, answered}: Short) => {
    reply[answered ? 'answered' : 'short_of_proof']++;
    counting.push(...bad);
  };
  for (const group of short.intents) if (!group.bad.some(episode => among(episode, byOperation))) count(group);
  for (const group of short.operations) if (!group.bad.some(episode => among(episode, byIntent) || among(episode, counting))) count(group);
  return reply;
}
