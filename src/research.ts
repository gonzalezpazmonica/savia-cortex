// SC-028: the file of an inquiry (docs/contracts/research-files-v0.md). It keeps nothing of its own to say: a question is
// a note, a hypothesis and a conclusion are claims, tests, results and refutations are notes, and what is pending is an
// entry of the agenda. The tables hold references with their version, role and date, never a text.
//
// Every state is worked out here on each read, from what is served at that moment. Nothing here decides or runs
// anything, and what is pending is not a permission to do it.
import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { readAgenda } from './agenda.ts';
import * as claims from './claims.ts';
import { CortexError } from './errors.ts';
import * as history from './history.ts';
import { normalise } from './marks.ts';
import type { ReadContext } from './reads.ts';
import * as relevance from './relevance.ts';
import { bounded, type Dict, integer, object, type Scope } from './schema.ts';
import type { Store } from './store.ts';

export const ROLES = ['hypothesis', 'conclusion', 'test', 'result', 'refutation', 'pending'] as const;
export type Role = typeof ROLES[number];
export const SAYS = ['for', 'against', 'unclear'] as const;
export const RESEARCH_WRITES = ['open', 'link', 'reopen'] as const;
export const RESEARCH_OPERATIONS = [...RESEARCH_WRITES, 'list', 'show'] as const;
export type ResearchOperation = typeof RESEARCH_OPERATIONS[number];
export const MAX_LINKS = 256;
export const MAX_SIMILAR = 5;
export const BYTES = {min: 2048, max: 131072, fallback: 12000};

// ── What is written ────────────────────────────────────────────────────────

type ClaimInput = {statement: string; support?: unknown; contradiction?: unknown; threshold?: unknown};
export type ResearchWrite = {key: string} & (
  {operation: 'open'; question: string} |
  {operation: 'link'; research_id: string; role: Role; ref?: string; about?: string; says?: string; test?: string; claim?: ClaimInput} |
  {operation: 'reopen'; research_id: string; claim_id: string; record_id: string});

// The fields each role takes besides `research_id`, `role` and `idempotency_key`; a `?` marks one that may be left out.
const FIELDS: Record<Role, string[]> = {
  hypothesis: ['claim_id?', 'statement?', 'support?', 'contradiction?', 'threshold?'],
  conclusion: ['claim_id?', 'statement?', 'support?', 'contradiction?', 'threshold?'],
  test: ['record_id', 'about?'],
  result: ['record_id', 'about', 'says', 'test?'],
  refutation: ['record_id', 'about', 'test?'],
  pending: ['agenda_id'],
};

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

const id = (value: unknown) => bounded(value, 128);
const optional = (value: unknown) => value === undefined ? undefined : id(value);

// The input of a write, checked before the database is opened. A claim given as a statement is checked by the store.
export function parseWrite(scope: Scope, operation: typeof RESEARCH_WRITES[number], input: unknown): ResearchWrite {
  const {namespace, idempotency_key, ...data} = object(input);
  if (namespace !== undefined && namespace !== scope.namespace) throw new CortexError('UNAUTHORIZED');
  const key = bounded(idempotency_key, 200);
  if (operation === 'open') return {operation, key, question: id(closed(data, ['question_record_id']).question_record_id)};
  if (operation === 'reopen') {
    const given = closed(data, ['research_id', 'claim_id', 'record_id']);
    return {operation, key, research_id: id(given.research_id), claim_id: id(given.claim_id), record_id: id(given.record_id)};
  }
  const role = oneOf(data.role, ROLES);
  const fields = FIELDS[role];
  const given = closed(data, ['research_id', 'role', ...fields.map(name => name.replace('?', ''))]);
  for (const name of fields) if (!name.endsWith('?') && given[name] === undefined) throw new CortexError('INVALID_INPUT');
  const base = {operation, key, research_id: id(given.research_id), role};
  if (role === 'hypothesis' || role === 'conclusion') {
    const {claim_id, statement, support, contradiction, threshold} = given;
    if ((claim_id === undefined) === (statement === undefined)) throw new CortexError('INVALID_INPUT');
    if (claim_id !== undefined) {
      if ([support, contradiction, threshold].some(value => value !== undefined)) throw new CortexError('INVALID_INPUT');
      return {...base, ref: id(claim_id)};
    }
    return {...base, claim: {statement: bounded(statement, 4096), support, contradiction, threshold}};
  }
  return {...base, ref: id(given.record_id ?? given.agenda_id), about: optional(given.about), test: optional(given.test),
    ...(given.says !== undefined && {says: oneOf(given.says, SAYS)})};
}

// ── What is kept, seen with what is served now ─────────────────────────────

type Rule = {sql: string; bind: string[]};
type Link = {position: number; role: Role; ref_id: string; version: number; about: string | null; says: string | null;
  test_id: string | null; after_id: string | null; recorded_at: string};
type Reopening = {position: number; claim_id: string; record_id: string; recorded_at: string};
// A note in force with what it was before: `past` are the versions it replaced that were not withdrawn, `first` the
// place of the earliest one.
type Version = {record_id: string; source_ref: string; text: string | null};
type Note = {record_id: string; place: number; text: string; source_ref: string; first: number; past: Version[]};
export type View = {db: DatabaseSync; namespace: string; facts: Rule; named: Set<string>; gone: ReadonlySet<string>;
  repeats: (text: string) => boolean};

const present = (db: DatabaseSync) => db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='research'").get() !== undefined;
const missing = () => new CortexError('NOT_FOUND', 'there is nothing to link or show with that identifier');
const loose = (text: string) => normalise(text).normalize('NFD').replace(/(?<!n)\u0303|(?!\u0303)\p{M}/gu, '')
  .replace(/[^\p{L}\p{N}]+/gu, ' ').trim().normalize('NFC');

// A note by the identifier that was written down: itself while it is served, the note in force that corrected it, or
// nothing once it was withdrawn. A correction does not make another note of it: whoever asks what a note is, is
// answered with all its versions.
function notes({db, namespace, facts, named, gone}: View) {
  const served = db.prepare(`SELECT rowid AS place, id AS record_id, text, source_ref FROM records WHERE namespace=? AND id=? AND ${facts.sql}`);
  const held = db.prepare('SELECT id, version, withdrawn_at FROM records WHERE namespace=? AND id=?');
  const left = history.departures(db, namespace, gone, named);
  const earlier = db.prepare('SELECT rowid AS place, id, version, withdrawn_at, source_ref FROM records WHERE namespace=? AND id=?');
  const versionsOf = (current: Omit<Note, 'first' | 'past'>): Note => {
    let first = Number(current.place);
    const past = history.replacedBy(db, namespace, [current.record_id]).flatMap(old => {
      const row = earlier.get(namespace, old) as {place: number; id: string; version: number; withdrawn_at: string | null; source_ref: string};
      first = Math.min(first, Number(row.place));
      if (left(row).some(way => way.how === 'withdrawn')) return [];
      return [{record_id: old, source_ref: row.source_ref, text: history.textOf(db, namespace, old) ?? null}];
    });
    return {...current, place: Number(current.place), first, past};
  };
  const known = new Map<string, Note | undefined>();
  return (ref: string): Note | undefined => {
    if (!known.has(ref)) {
      let found = served.get(namespace, ref, ...facts.bind) as Note | undefined;
      const row = found ? undefined : held.get(namespace, ref) as {id: string; version: number; withdrawn_at: string | null} | undefined;
      if (row && left(row).at(-1)?.how === 'replaced') {
        found = served.get(namespace, history.lastOf(db, namespace, ref), ...facts.bind) as Note | undefined;
      }
      known.set(ref, found && versionsOf(found));
    }
    return known.get(ref);
  };
}

// A claim as it may be given now. `statement` and the group of a source are not the text of a note, so nothing hides
// them when a note with those words is withdrawn: they are compared here on every read, and only when asked for.
// `statement` is null once it repeats or comes from a note that was withdrawn.
function claimOf({db, namespace, named, repeats}: View, claim: string) {
  if (!claims.hasClaims(db)) return undefined;
  const status = claims.view(db, namespace, claim, 'status', named) as Dict | undefined;
  if (!status) return undefined;
  if (status.state === 'denied') return {state: 'denied', statement: null, support: [], contradiction: []};
  const context = claims.view(db, namespace, claim, 'context', named) as unknown as
    {support: Array<Source>; contradiction: Array<Source>};
  const statement = () => {
    if (status.conclusion_withheld !== undefined) return null;
    const said = String(db.prepare('SELECT statement FROM claims WHERE namespace=? AND id=?').get(namespace, claim)!.statement);
    return repeats(said) ? null : said;
  };
  const given = (list: Source[]) => list.filter(source => source.text !== null);
  return {state: String(status.state), get statement() { return statement(); }, support: given(context.support),
    contradiction: given(context.contradiction)};
}
type Source = {record_id: string; source_ref: string; text: string | null; group: string | null};

function once<T>(ask: (record: string) => T): (record: string) => T {
  const known = new Map<string, T>();
  return record => {
    if (!known.has(record)) known.set(record, ask(record));
    return known.get(record)!;
  };
}

function fileOf(view: View, research: string) {
  const {db, namespace} = view;
  if (!present(db)) throw missing();
  const row = db.prepare('SELECT id, question_id, recorded_at FROM research WHERE namespace=? AND id=?').get(namespace, research);
  const note = notes(view);
  const question = row && note(String(row.question_id));
  // The file of a question that was withdrawn is closed to reading: it answers as one that never was.
  if (!row || !question) throw missing();
  const links = db.prepare(`SELECT position, role, ref_id, version, about, says, test_id, after_id, recorded_at FROM research_links
    WHERE namespace=? AND research_id=? ORDER BY position`).all(namespace, research) as unknown as Link[];
  const reopenings = db.prepare(`SELECT position, claim_id, record_id, recorded_at FROM research_reopenings
    WHERE namespace=? AND research_id=? ORDER BY position`).all(namespace, research) as unknown as Reopening[];
  return {research_id: research, opened_at: String(row.recorded_at), question, links, reopenings, note,
    // Asked over and over while a link is weighed against each reopening: nothing they read changes during one call.
    lastOf: once((record: string) => history.lastOf(db, namespace, record)),
    placeOf: once((record: string) => Number(db.prepare('SELECT rowid AS place FROM records WHERE namespace=? AND id=?')
      .get(namespace, record)?.place ?? Infinity))};
}
type File = ReturnType<typeof fileOf>;

// Whether a hypothesis stands refuted. A reopening answers the refutations before it while its note is served. One
// whose note left does not revive it: it is left to be reviewed.
function statusOf({links, reopenings, note}: File, claim: string): 'open' | 'refuted' | 'reopened' | 'review' {
  const answered = reopenings.filter(item => item.claim_id === claim && note(item.record_id));
  const last = answered.at(-1)?.position ?? 0;
  const pending = links.filter(link => link.role === 'refutation' && link.about === claim && link.position > last);
  if (pending.some(link => note(link.ref_id))) return 'refuted';
  if (pending.length > 0) return 'review';
  return answered.length > 0 ? 'reopened' : 'open';
}

// The references of a claim as they are written, also those to a note corrected since.
type Refs = ReturnType<typeof claims.refsOf>;
const refsOf = ({db, namespace}: View, claim: string): Refs => claims.hasClaims(db) ? claims.refsOf(db, namespace, claim) : [];

// ── What is the same ───────────────────────────────────────────────────────

// Two notes are the same one through their corrections, or for what they share in any version that was not withdrawn.
// What they have to share depends on what is asked, and that is said here and nowhere else:
// - a `copy`: the words. It is how a note is known again, and a test: two tests may be written in one notebook, so the
//   source alone does not make them one.
// - an `origin`, for what is weighed about a claim (results, refutations, reopenings and what supports it): the words,
//   the source or the group of the claim.
const SAME = {copy: {source: false, group: false}, origin: {source: true, group: true}} as const;

// Of a test whose note was withdrawn only its chain of corrections is left, so that it is not taken for another one.
function marks(file: File, by: keyof typeof SAME, record: string, refs: Refs = []): string[] {
  const note = file.note(record);
  return [`n:${file.lastOf(record)}`, ...(note ? [note, ...note.past] : []).flatMap(version => {
    const ref = SAME[by].group ? refs.find(item => item.record_id === version.record_id) : undefined;
    const group = ref && claims.groupOf(refs, ref);
    return [...(SAME[by].source ? [`s:${version.source_ref}`] : []),
      ...(version.text === null ? [] : [`t:${loose(version.text)}`]), ...(group ? [`g:${group}`] : [])];
  })];
}

const among = (known: ReadonlySet<string>, keys: string[]) => keys.some(key => known.has(key));
const testsOf = (file: File, links: Link[]) =>
  new Set(links.flatMap(link => link.test_id === null ? [] : marks(file, 'copy', link.test_id)));
const copiesOf = (file: File, record: string) => {
  const keys = new Set(marks(file, 'copy', record));
  return (other: string) => file.note(other) !== undefined && among(keys, marks(file, 'copy', other));
};

// Results of one origin count once; an unclear one adds to neither side, nor does an origin that says both.
function tally(results: Array<{keys: string[]; says: string}>) {
  let groups: Array<{keys: Set<string>; says: Set<string>}> = [];
  for (const result of results) {
    const same = groups.filter(group => result.keys.some(key => group.keys.has(key)));
    groups = groups.filter(group => !same.includes(group));
    groups.push({keys: new Set([...result.keys, ...same.flatMap(group => [...group.keys])]),
      says: new Set([result.says, ...same.flatMap(group => [...group.says])])});
  }
  const count = {for: 0, against: 0, unclear: 0};
  for (const {says} of groups) {
    const sides = [says.has('for'), says.has('against')];
    count[sides[0] === sides[1] ? 'unclear' : sides[0] ? 'for' : 'against']++;
  }
  return count;
}

// Links of one role whose reference is served, each once however many corrections brought two to the same note.
function live(file: File, role: Role) {
  const seen = new Set<string>();
  return file.links.filter(link => link.role === role).flatMap(link => {
    const note = file.note(link.ref_id);
    if (!note) return [];
    const said = JSON.stringify([note.record_id, link.about, link.says,
      role === 'result' && link.test_id !== null ? file.lastOf(link.test_id) : null]);
    if (seen.has(said)) return [];
    seen.add(said);
    return [{link, note}];
  });
}

const reopeningsOf = (file: File, claim: string) => {
  const seen = new Set<string>();
  return file.reopenings.filter(item => item.claim_id === claim).flatMap(item => {
    const note = file.note(item.record_id);
    if (!note || seen.has(note.record_id)) return [];
    seen.add(note.record_id);
    return [{item, note}];
  });
};

function hypothesesOf(view: View, file: File) {
  return file.links.filter(link => link.role === 'hypothesis').flatMap(link => {
    const claim = claimOf(view, link.ref_id);
    return claim ? [{claim_id: link.ref_id, claim, status: statusOf(file, link.ref_id)}] : [];
  });
}

function refutedOf(view: View, file: File): 'all' | 'some' | 'none' {
  const list = hypothesesOf(view, file);
  const refuted = list.filter(item => item.status === 'refuted').length;
  return refuted === 0 ? 'none' : refuted === list.length ? 'all' : 'some';
}

// ── Writing ────────────────────────────────────────────────────────────────

const latest = (db: DatabaseSync, namespace: string) =>
  String(db.prepare('SELECT id FROM records WHERE namespace=? ORDER BY rowid DESC LIMIT 1').get(namespace)!.id);
const nextPosition = (db: DatabaseSync, namespace: string, research: string) => Number(db.prepare(`SELECT coalesce(max(position),0)+1 AS n FROM
  (SELECT position FROM research_links WHERE namespace=? AND research_id=?
   UNION ALL SELECT position FROM research_reopenings WHERE namespace=? AND research_id=?)`).get(namespace, research, namespace, research)!.n);

// One write, inside the caller's transaction. `agendaRule` says which notes are served when asked by identifier.
export function apply(view: View, write: ResearchWrite, agendaRule: Rule, at: string): Dict {
  const {db, namespace} = view;
  if (write.operation === 'open') {
    const note = notes(view);
    const question = note(write.question);
    if (!question) throw missing();
    // By the note in force: a question that was corrected keeps its file.
    if (db.prepare('SELECT question_id FROM research WHERE namespace=?').all(namespace)
      .some(row => note(String(row.question_id))?.record_id === question.record_id)) {
      throw new CortexError('CONFLICT', 'there is already a file for this question');
    }
    if (question.record_id !== write.question) throw missing();
    const research_id = randomUUID();
    db.prepare('INSERT INTO research(namespace,id,question_id,version,recorded_at) VALUES(?,?,?,1,?)').run(namespace, research_id, write.question, at);
    return {research_id};
  }
  const file = fileOf(view, write.research_id);
  const linked = (claim: string) => {
    if (!file.links.some(link => link.role === 'hypothesis' && link.ref_id === claim)) throw missing();
  };
  if (write.operation === 'reopen') {
    reopening(view, file, write);
    db.prepare('INSERT INTO research_reopenings(namespace,research_id,position,claim_id,record_id,version,recorded_at) VALUES(?,?,?,?,?,1,?)')
      .run(namespace, write.research_id, nextPosition(db, namespace, write.research_id), write.claim_id, write.record_id, at);
    return {research_id: write.research_id, claim_id: write.claim_id};
  }
  const {role, about, says, test} = write;
  const ref = write.ref!;
  let version = 1;
  if (role === 'hypothesis' || role === 'conclusion') {
    const claim = claimOf(view, ref);
    if (!claim || claim.statement === null) throw missing();
  } else if (role === 'pending') {
    const row = db.prepare(`SELECT version FROM agenda WHERE namespace=? AND id=? AND record_id IN
      (SELECT id FROM records WHERE namespace=? AND ${agendaRule.sql})`).get(namespace, ref, namespace, ...agendaRule.bind);
    if (!row) throw missing();
    version = Number(row.version);
  } else {
    // What is named is the note in force: an identifier that was corrected no longer names it.
    const inForce = (record: string) => file.note(record)?.record_id === record;
    if (!inForce(ref)) throw missing();
    if (about !== undefined) linked(about);
    if (test !== undefined && !(inForce(test) && live(file, 'test').some(item => item.note.record_id === test))) throw missing();
  }
  const added: Link = {position: nextPosition(db, namespace, write.research_id), role, ref_id: ref, version, about: about ?? null,
    says: says ?? null, test_id: test ?? null, after_id: role === 'refutation' ? latest(db, namespace) : null, recorded_at: at};
  keepsReopenings(view, file, added);
  const same = (link: Link) => link.ref_id === ref || (file.note(ref) !== undefined && file.note(link.ref_id)?.record_id === file.note(ref)!.record_id);
  if (file.links.some(link => link.role === role && link.about === (about ?? null) && same(link))) {
    throw new CortexError('CONFLICT', 'it is already linked like this');
  }
  if (file.links.length >= MAX_LINKS) throw new CortexError('LIMIT_EXCEEDED');
  db.prepare(`INSERT INTO research_links(namespace,research_id,position,role,ref_id,version,about,says,test_id,after_id,recorded_at)
    VALUES(?,?,?,?,?,?,?,?,?,?,?)`).run(namespace, write.research_id, added.position, role, ref, version,
    added.about, added.says, added.test_id, added.after_id, at);
  return {research_id: write.research_id, role, ...((role === 'hypothesis' || role === 'conclusion') && {claim_id: ref})};
}

// The place of the last note there was when the hypothesis was refuted, before a position of the file.
const markOf = (file: File, claim: string, before = Infinity) => Math.max(...file.links
  .filter(link => link.role === 'refutation' && link.about === claim && link.position < before)
  .map(link => file.placeOf(link.after_id!)));

// ── Weighed before ─────────────────────────────────────────────────────────

// A refuted hypothesis is only reopened with a proof that had not been weighed before, in whatever order things are
// written. This is where that is decided and nowhere else: `reopen` asks it of the reopening it is about to write, and
// `link` of every reopening there is. Answers what had been weighed before of its note, one entry for each thing, so that
// what a link adds can be told: a correction or a withdrawal, which no command of the file refuses, may leave some.
function weighed(view: View, file: File, {claim_id, record_id, position}: Omit<Reopening, 'recorded_at'>): Map<string, string> {
  const {db, namespace} = view;
  const found = new Map<string, string>();
  const proof = file.note(record_id);
  if (!proof) return found;
  const mark = markOf(file, claim_id, position);
  if (proof.place <= mark) found.set('place', 'the note was saved before the refutation');
  if (history.replacedBy(db, namespace, [record_id]).some(old => file.placeOf(old) <= mark)) {
    found.set('correction', 'the note only corrects one saved before the refutation');
  }
  // By origin: what was linked about the hypothesis or supports the claim from before the refutation, what had refuted
  // it, and what had reopened it.
  const refs = refsOf(view, claim_id);
  const origin = new Set(marks(file, 'origin', record_id, refs));
  const weigh = (note: Note | undefined) => {
    if (note && among(origin, marks(file, 'origin', note.record_id, refs))) {
      found.set(`origin ${note.record_id}`, 'the note has the source or the words of one already weighed');
    }
  };
  for (const link of file.links.filter(link => link.about === claim_id)) {
    const note = file.note(link.ref_id);
    if (link.role === 'refutation' ? link.position < position : note && note.first <= mark) weigh(note);
  }
  for (const ref of refs) {
    const note = file.note(ref.record_id);
    if (note && note.first <= mark) weigh(note);
  }
  for (const item of file.reopenings) if (item.claim_id === claim_id && item.position < position) weigh(file.note(item.record_id));
  // What is linked of this note says what it is, also when it was linked as a copy of it.
  const copy = copiesOf(file, record_id);
  const own = file.links.filter(link => copy(link.ref_id));
  for (const said of own) {
    if (said.about === claim_id && said.says === 'unclear') found.set(`unclear ${said.position}`, 'an unclear result adds nothing');
  }
  // An earlier run of one of its tests: a result of it in a note still served and saved before this note, whenever it is
  // linked. The note itself is not one, nor a copy of it saved after the refutation that does not say the contrary.
  // Each is told with the link that declares the test, so that declaring it again is something new.
  const runs = file.links.filter(link => {
    const note = link.test_id === null ? undefined : file.note(link.ref_id);
    if (!note || note.record_id === proof.record_id || (copy(note.record_id) && note.first > mark && link.says !== 'against')) return false;
    return note.first < proof.first;
  }).map(link => ({position: link.position, keys: marks(file, 'copy', link.test_id!)}));
  for (const said of own.filter(link => link.test_id !== null)) {
    const tests = testsOf(file, [said]);
    for (const run of runs) {
      if (among(tests, run.keys)) found.set(`run ${said.position} ${run.position}`, 'it is the same test run again');
    }
  }
  return found;
}

function reopening(view: View, file: File, {claim_id, record_id}: {claim_id: string; record_id: string}) {
  if (!file.links.some(link => link.role === 'hypothesis' && link.ref_id === claim_id)) throw missing();
  if (file.note(record_id)?.record_id !== record_id) throw missing();
  const status = statusOf(file, claim_id);
  if (status !== 'refuted' && status !== 'review') throw new CortexError('CONFLICT', 'this hypothesis does not stand refuted');
  const [why] = weighed(view, file, {claim_id, record_id, position: Infinity}).values();
  if (why !== undefined) throw new CortexError('CONFLICT', why);
}

// A link is refused when with it a reopening would rest on something weighed before that it did not rest on.
function keepsReopenings(view: View, file: File, link: Link) {
  const linked = {...file, links: [...file.links, link]};
  for (const item of file.reopenings) {
    const before = weighed(view, file, item);
    for (const [what, why] of weighed(view, linked, item)) {
      if (!before.has(what)) throw new CortexError('CONFLICT', `with this link a reopening would rest on what was weighed before: ${why}`);
    }
  }
}

// ── What is read ───────────────────────────────────────────────────────────

type Comparable = {facts: Rule; asked: Rule};

export type Shown = {schema_version: 1; authorizes_action: false} & Dict;
const reply = (body: Dict): Shown => ({schema_version: 1, authorizes_action: false, ...body});

// The whole file, before it is fitted under the cap.
function whole(view: View, file: File, pending: Dict[]) {
  const text = (note: Note) => ({record_id: note.record_id, text: note.text});
  const source = (item: Source) => ({record_id: item.record_id, source_ref: item.source_ref,
    group: item.group === null || view.repeats(item.group) ? null : item.group, text: item.text});
  const list = hypothesesOf(view, file);
  const known = new Set(list.map(item => item.claim_id));
  const results = live(file, 'result').filter(({link}) => known.has(link.about!));
  const testOf = (link: Link) => link.test_id === null ? undefined : file.note(link.test_id)?.record_id;
  const ran = testsOf(file, results.map(({link}) => link));
  const tests = live(file, 'test');
  const hypotheses = list.map(({claim_id, claim, status}) => ({claim_id, statement: claim.statement, status, support_state: claim.state,
    support: claim.support.map(source), contradiction: claim.contradiction.map(source),
    results: tally(results.filter(({link}) => link.about === claim_id)
      .map(({link, note}) => ({keys: marks(file, 'origin', note.record_id, refsOf(view, claim_id)), says: link.says!}))),
    refutations: live(file, 'refutation').filter(({link}) => link.about === claim_id)
      .map(({link, note}) => ({...text(note), source_ref: note.source_ref, at: link.recorded_at})),
    reopenings: reopeningsOf(file, claim_id).map(({item, note}) => ({...text(note), at: item.recorded_at}))}));
  const conclusions = file.links.filter(link => link.role === 'conclusion').flatMap(link => {
    const claim = claimOf(view, link.ref_id);
    // As the claim gives it: as a conclusion only while it has the support it asks for.
    return claim ? [{claim_id: link.ref_id, support_state: claim.state, conclusion: claim.state === 'current' ? claim.statement : null,
      refuted: known.has(link.ref_id) && statusOf(file, link.ref_id) === 'refuted'}] : [];
  });
  const weighed = new Set(results.filter(({link}) => link.says !== 'unclear').map(({link}) => link.about));
  return reply({
    research_id: file.research_id, opened_at: file.opened_at, question: {...text(file.question), source_ref: file.question.source_ref},
    hypotheses,
    tests: tests.map(({link, note}) => ({...text(note), ...(link.about !== null && known.has(link.about) && {about: link.about})})),
    results: results.map(({link, note}) => ({...text(note), source_ref: note.source_ref, about: link.about, says: link.says,
      ...(testOf(link) !== undefined && {test: testOf(link)})})),
    conclusions,
    pending,
    missing: {tests_without_result: [...new Set(tests.map(item => item.note.record_id))]
      .filter(record => !among(ran, marks(file, 'copy', record))),
      hypotheses_without_result: hypotheses.filter(item => item.status !== 'refuted' && !weighed.has(item.claim_id)).map(item => item.claim_id)},
    omitted: {},
  });
}

// The entries of the agenda the file points at, as the agenda itself gives them; those it no longer gives are not there.
function pendingOf(context: ReadContext, asked: Rule, file: File): Dict[] {
  // The read of the agenda takes its own snapshot; here it runs inside the one of this read.
  const inside = {...context, db: {prepare: (sql: string) => context.db.prepare(sql), exec: () => {}} as unknown as DatabaseSync};
  return file.links.filter(link => link.role === 'pending').flatMap(link => {
    try {
      const [item] = (readAgenda(inside, () => asked, {agenda_id: link.ref_id}) as {intentions: Dict[]}).intentions;
      const {agenda_id, text, state, attention, expires_at} = item;
      return [{agenda_id, text, state, attention, expires_at}];
    } catch (error) {
      if (error instanceof CortexError && error.code === 'NOT_FOUND') return [];
      throw error;
    }
  });
}

// SC-028: files with words like these, by the search by words that `find` uses, among the questions alone.
function similar(view: View, research: string) {
  const {db, namespace} = view;
  const file = fileOf(view, research);
  const table = relevance.syncedTable(db, namespace);
  const words = relevance.queryTerms(file.question.text).searched.slice(0, relevance.RULES.maxTerms);
  if (!table || words.length === 0) return [];
  const others = new Map<number, File>();
  for (const row of db.prepare('SELECT id FROM research WHERE namespace=? AND id<>? ORDER BY rowid DESC').all(namespace, research)) {
    try {
      const other = fileOf(view, String(row.id));
      others.set(other.question.place, other);
    } catch (error) {
      if (!(error instanceof CortexError && error.code === 'NOT_FOUND')) throw error;
    }
  }
  const found = relevance.matches(db, table, words);
  for (const key of found.keys()) if (!others.has(key)) found.delete(key);
  const documents = new Map([...found.keys()].map(key => [key, others.get(key)!.question.source_ref]));
  const passed = relevance.aboveFloor(found, documents, relevance.requiredMatches(words.length));
  return [...passed].sort((a, b) => b[1].length - a[1].length).slice(0, MAX_SIMILAR).map(([key]) => {
    const other = others.get(key)!;
    return {research_id: other.research_id, question: cut(other.question.text, 200), refuted: refutedOf(view, other)};
  });
}

// The reads of the files, from one snapshot of the database: `list`, `show`, those similar to one, and whether notes
// that a claim is about to rest on are served.
export function readResearch(context: ReadContext, rules: () => Comparable, data: Dict) {
  const {db, namespace} = context;
  const op = oneOf(data.op, ['list', 'show', 'similar', 'check'] as const);
  if (op === 'similar' && !context.readOnly && !relevance.syncedTable(db, namespace)) context.transaction(() => relevance.ensure(db, namespace));
  db.exec('BEGIN');
  try {
    const {facts, asked} = rules();
    const view: View = {db, namespace, facts, named: context.hiddenByLedger(), gone: context.gone(), repeats: context.repeats};
    if (op === 'show') {
      const file = fileOf(view, id(data.research_id));
      return whole(view, file, pendingOf(context, asked, file));
    }
    if (op === 'similar') return reply({similar: similar(view, id(data.research_id))});
    if (op === 'check') {
      fileOf(view, id(data.research_id));
      const note = notes(view);
      for (const record of data.records as unknown[]) if (note(id(record))?.record_id !== record) throw missing();
      return reply({});
    }
    const {limit: size, cursor: from} = closed(data, ['namespace', 'op', 'limit', 'cursor']);
    const limit = size === undefined ? 20 : integer(size, 1, 100);
    const cursor = from === undefined ? undefined : id(from);
    const rows = present(db) ? db.prepare('SELECT id FROM research WHERE namespace=? ORDER BY rowid').all(namespace).map(row => String(row.id)) : [];
    const files = rows.flatMap(research => {
      try {
        return [fileOf(view, research)];
      } catch (error) {
        if (error instanceof CortexError && error.code === 'NOT_FOUND') return [];
        throw error;
      }
    });
    // The cursor of a closed file is one that never was.
    if (cursor !== undefined && !files.some(file => file.research_id === cursor)) throw new CortexError('INVALID_INPUT');
    const after = cursor === undefined ? -1 : rows.indexOf(cursor);
    const rest = files.filter(file => rows.indexOf(file.research_id) > after);
    const page = rest.slice(0, limit);
    return reply({total: files.length, next_cursor: rest.length > limit ? page.at(-1)!.research_id : null,
      research: page.map(file => ({research_id: file.research_id, opened_at: file.opened_at, question: cut(file.question.text, 200),
        refuted: refutedOf(view, file)}))});
  } finally {
    db.exec('COMMIT');
  }
}

// ── What fits ──────────────────────────────────────────────────────────────

function cut(text: string, bytes: number): string {
  if (Buffer.byteLength(text) <= bytes) return text;
  let kept = '';
  let size = 0;
  for (const c of text) {
    size += Buffer.byteLength(c);
    if (size > bytes) break;
    kept += c;
  }
  return `${kept}…`;
}

// Every text of the reply cut to `bytes`, each one that was marked.
function shorter(value: unknown, bytes: number, count: {n: number}): unknown {
  if (Array.isArray(value)) return value.map(item => shorter(item, bytes, count));
  if (!value || typeof value !== 'object') return value;
  const out: Dict = {};
  let marked = false;
  for (const [key, item] of Object.entries(value)) {
    if (['text', 'statement', 'conclusion', 'source_ref', 'group'].includes(key) && typeof item === 'string') {
      out[key] = cut(item, bytes);
      if (out[key] !== item) { marked = true; count.n++; }
    } else out[key] = shorter(item, bytes, count);
  }
  return marked ? {...out, cut: true} : out;
}

// The order in which entries are left out when shortening the texts is not enough: what a session needs least to go on
// goes first. A hypothesis goes last, and whole, so that none is shown without its refutation.
const DROPPED = ['support', 'contradiction', 'results', 'reopenings', 'tests', 'conclusions', 'tests_without_result',
  'hypotheses_without_result', 'pending', 'hypotheses'] as const;

function lists(body: Dict, name: typeof DROPPED[number]): unknown[][] {
  const hypotheses = body.hypotheses as Dict[];
  if (name === 'support' || name === 'contradiction' || name === 'reopenings') return hypotheses.map(item => item[name] as unknown[]);
  if (name === 'tests_without_result' || name === 'hypotheses_without_result') return [(body.missing as Dict)[name] as unknown[]];
  return [body[name] as unknown[]];
}

// The reply of `show` under `max` bytes of what `render` writes. What does not fit is counted in `omitted`; only what
// would be served is ever counted.
export function fit(full: Shown, max: number, render: (value: Shown) => string): Shown {
  let body = full;
  for (const bytes of [Infinity, 600, 200, 80]) {
    const count = {n: 0};
    body = shorter(full, bytes, count) as Shown;
    body.omitted = count.n > 0 ? {texts_cut: count.n} : {};
    if (Buffer.byteLength(render(body)) <= max) return body;
  }
  const omitted = body.omitted as Record<string, number>;
  for (const name of DROPPED) {
    for (const list of lists(body, name).reverse()) {
      while (list.length > 0) {
        list.pop();
        omitted[name] = (omitted[name] ?? 0) + 1;
        if (Buffer.byteLength(render(body)) <= max) return body;
      }
    }
  }
  if (Buffer.byteLength(render(body)) <= max) return body;
  throw new CortexError('LIMIT_EXCEEDED', 'not even the question fits: ask for more bytes');
}

// ── One command ────────────────────────────────────────────────────────────

export function maxBytes(value: unknown): number {
  return value === undefined ? BYTES.fallback : integer(value, BYTES.min, BYTES.max);
}

export function runResearch(store: Store, scope: Scope, operation: ResearchOperation, input: unknown,
  render: (value: Shown) => string = value => JSON.stringify(value)): Dict {
  const read = (data: Dict) => store.reader(scope).research(data) as Shown;
  if (operation === 'list') return read({...object(input), op: 'list'});
  if (operation === 'show') {
    const {max_bytes, research_id} = closed(input, ['research_id', 'max_bytes']);
    const max = maxBytes(max_bytes);
    return fit(read({op: 'show', research_id}), max, render);
  }
  let write = parseWrite(scope, operation, input);
  // A claim given as a statement is added first, under a key of its own, so that a cut and a repetition end in one.
  if (write.operation === 'link' && write.claim) {
    const {statement, support, contradiction, threshold} = write.claim;
    const records = [support, contradiction].flatMap(list => Array.isArray(list) ? list.map(item => object(item).record_id) : []);
    read({op: 'check', research_id: write.research_id, records});
    // A claim does not look at what was withdrawn before, as a note does: asked here, so that no text comes back this way.
    if (store.withdrawnBefore(scope.namespace, statement).length > 0) {
      throw new CortexError('WITHDRAWN_BEFORE', 'this text was withdrawn before. Nothing was written');
    }
    const added = store.execute(scope, 'claim_add', {statement, idempotency_key: `research:${write.key}`,
      ...(support !== undefined && {support}), ...(contradiction !== undefined && {contradiction}),
      ...(threshold !== undefined && {threshold})}) as {claim_id: string};
    const {claim: _, ...rest} = write;
    write = {...rest, ref: added.claim_id};
  }
  const receipt = store.inResearch(scope, write);
  if (write.operation !== 'open') return reply(receipt);
  return reply({...receipt, similar: read({op: 'similar', research_id: receipt.research_id}).similar});
}
