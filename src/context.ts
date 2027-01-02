// SC-011 annexes A1, A2 and A3, docs/contracts/context-v0.md: what somebody who starts a task needs, in one call. Code only: it
// copies and cites, it writes no sentence of its own and it changes nothing. Each reply comes from one snapshot.
//
// - What is relevant is what `find` gives (SC-009), all of it. Its order is not used: it counts the notes that a newer
//   ledger hides, and those would be noticed. The order here is worked out from what is given to the reader only.
// - Nothing says that something was withdrawn or left out for being of another project: such a note is not there, and a
//   claim that needs it to be told whole is not there either.
// - An intention of the asked project that is due is told as such. It is something to do, and not a permission to do it.
// - A claim with objections, those objections and every other text that takes part in it are one unit: all or none.
// - With `include_projectless`, what has no project is there too, through the same sight, and is placed after what is of
//   the project. Each element and reference says which of the two it is.
// - With `expand`, what the chosen elements rest on is brought too, one round only, through the same sight.
import type { DatabaseSync } from 'node:sqlite';
import { noteRows } from './agenda.ts';
import * as claims from './claims.ts';
import type { Link } from './dependencies.ts';
import { CortexError } from './errors.ts';
import { departure } from './explain.ts';
import * as history from './history.ts';
import { type Budget, spend, type Tally } from './mcp_budget.ts';
import type { Conflict, ReadContext } from './reads.ts';
import * as relevance from './relevance.ts';
import * as review from './review.ts';
import { bounded, type Dict, fieldColumns, integer, type LabelFilter, labelsFrom, restoreMark, sha } from './schema.ts';

export const MIN_BYTES = 4096;
export const DEFAULT_BYTES = 8192;
export const MAX_BYTES = 32768;
// The longest text of a note, 64 KiB, takes six times as much when every byte of it has to be escaped.
export const MAX_SOURCE_BYTES = 409_600;
export const MAX_KINDS = 8;
// SC-011 annex A2: the most elements that one round of expansion adds.
export const MAX_ADDED = 16;
const FIRST_LINE = 160;
const FRAGMENT_BYTES = 600;
// After this many units in a row that do not fit, no more are tried: they count as left out.
const MAX_MISSES = 32;

const LAYERS = ['card', 'summary', 'source'] as const;
type Request = {layer: 'card' | 'summary'; intent: string; project?: string; kinds?: string[]; include_projectless?: true; expand?: true;
  max_bytes: number} |
  {layer: 'source'; record_id: string; version: number; max_bytes: number};

// Every shape and limit, before the database is opened.
export function parseRequest(data: Dict): Request {
  const layer = data.layer === undefined ? 'summary' : LAYERS.find(name => name === data.layer);
  const keys = layer === 'source' ? ['record_id', 'version'] : ['intent', 'project', 'kinds', 'include_projectless', 'expand'];
  if (!layer || Object.keys(data).some(key => !['namespace', 'layer', 'max_bytes', ...keys].includes(key))) throw new CortexError('INVALID_INPUT');
  const cap = (factory: number, max: number) => data.max_bytes === undefined ? factory : integer(data.max_bytes, MIN_BYTES, max);
  if (layer === 'source') {
    return {layer, record_id: bounded(data.record_id, 128), version: integer(data.version, 1, Number.MAX_SAFE_INTEGER),
      max_bytes: cap(MAX_SOURCE_BYTES, MAX_SOURCE_BYTES)};
  }
  const {kinds, include_projectless: shared, expand} = data;
  if (shared !== undefined && (typeof shared !== 'boolean' || data.project === undefined)) throw new CortexError('INVALID_INPUT');
  if (expand !== undefined && typeof expand !== 'boolean') throw new CortexError('INVALID_INPUT');
  if (kinds !== undefined && (!Array.isArray(kinds) || kinds.length < 1 || kinds.length > MAX_KINDS || new Set(kinds).size !== kinds.length)) {
    throw new CortexError('INVALID_INPUT');
  }
  return {layer, intent: bounded(data.intent, 1024), ...(data.project !== undefined && {project: labelsFrom({project: data.project}).project!}),
    ...(kinds !== undefined && {kinds: kinds.map(kind => labelsFrom({kind: kind ?? ''}).kind!)}),
    // False is not kept: the request is then the one without the field, and the reply the same bytes.
    ...(shared && {include_projectless: shared}), ...(expand && {expand}), max_bytes: cap(DEFAULT_BYTES, MAX_BYTES)};
}

// How a reply is written, and what the cap measures: direction and invisible characters are escaped, so that the value
// is the same and a terminal is not. Written without escaping them it is never longer.
export function serialize(reply: unknown): string {
  return JSON.stringify(reply).replace(/[\u007f-\u009f\p{Cf}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}]/gu,
    found => [...Array(found.length).keys()].map(i => '\\u' + found.charCodeAt(i).toString(16).padStart(4, '0')).join(''));
}
const size = (value: unknown) => Buffer.byteLength(serialize(value));

// Only with `include_projectless`: whether it is of the asked project or has none.
export type From = 'project' | 'projectless';
export type Source = {id: string; version: number; source_ref: string; observed_at: string; from?: From};
type Head = Source & {recorded_at: string};
export type Fragment = {text: string; start_byte: number; end_byte: number};
export type Rests = {id: string; kind: 'note' | 'claim'; version: number; group: string | null; met: boolean; from?: From};
export type Group = {group: string | null; sources: Source[]};
type State = 'current' | 'stale' | 'abstain' | 'condition_not_met' | 'due';
// What a card and a summary say of an element: a field that is optional here is always there in its layer and place.
export type Item = Head & {date_warning?: review.DateWarning; kind?: 'note' | 'claim' | 'intention'; state: State; first_line?: string | null; text_bytes?: number; fragments?: Fragment[];
  same_origin_count?: number; same_origin?: Source[]; disputes?: string[]; group?: string | null; objections?: string[];
  support_groups?: number; threshold?: number; support?: Group[]; rests_on?: Rests[]; conflict?: Conflict; expanded_from?: string};
type Section = 'claims' | 'notes' | 'objections' | 'pending' | 'gaps';
type Reason = 'objection_in_force' | 'no_searchable_terms' | 'nothing_relevant' | 'only_unmet_conditions' | 'did_not_fit';
export type Packet = {schema_version: 1; layer: 'card' | 'summary'; content_role: 'untrusted_data'; grants: 'none'; snapshot: string;
  state: 'sufficient' | 'insufficient' | 'disputed'; reasons: Reason[]} & Record<Section, Item[]> &
  {coverage: {terms: Array<{term: string; found: boolean}>; terms_not_searched: number; included: number; left_out: number;
    from?: Record<From, {included: number; left_out: number}>; expansion?: Expansion}};
// Only with `expand`: the elements it added, those it had no place for, and those that the asked project leaves out.
export type Expansion = {added: number; left_out: number; other_project: number};
export type SourceReply = {schema_version: 1; layer: 'source'; content_role: 'untrusted_data'; grants: 'none'; snapshot: string;
  outcome: 'given' | 'not_current' | 'condition_not_met' | 'too_large' | 'not_found';
  record: (Head & {text: string; conflict?: Conflict}) | null; current: {id: string; version: number} | null; needed_bytes: number | null};

type Words = {searched: string[]; ignored: string[]};
// `find` of src/reads.ts inside the snapshot of its caller, undefined when the index is not the one of these records.
export type Find = (context: ReadContext, words: Words, filter: LabelFilter, limit: number, inTime: () => void, tally?: Tally) =>
  {hits: Array<Record<string, unknown>>} | undefined;

type Row = {position: number; id: string; version: number; source_ref: string; observed_at: string; recorded_at: string; project: string | null;
  kind: string | null; held: number};
// A claim as this reader may be told of it.
type View = {id: string; position: number; section: 'claims' | 'gaps' | 'pending'; state: State; statement: string; threshold: number;
  support: Array<{group: string | null; ids: string[]}>; against: Array<{group: string | null; ids: string[]}>; origins: Map<string, string>; from?: From};

// What this reader may know of the namespace, in one snapshot. With `project`, a note of any other one is not there;
// one without a project is there only with `shared`.
function sight(context: ReadContext, project: string | undefined, tally?: Tally, shared?: true) {
  const {db, namespace} = context;
  const named = context.hiddenByLedger();
  const known = claims.hasClaims(db);
  const derived = known ? [...claims.derivedFromWithdrawn(db, namespace)] : [];
  const left = new Set([...derived, ...claims.setAsideIds(db, namespace), ...named]);
  const judged = claims.conditions(db, namespace, named);
  const away = new Set([...left, ...judged.lapsed.keys()]);
  // What counts for nothing, whoever asks; a note that is only set aside or waits is still kept.
  const gone = shared && new Set([...derived, ...named]);
  const how = departure(context, named);

  const read = db.prepare(`SELECT rowid AS position, id, version, source_ref, observed_at, recorded_at, ${fieldColumns(db).labels},
    text IS NOT NULL AS held FROM records WHERE namespace=? AND id=?`);
  const rows = new Map<string, Row | undefined>();
  const row = (id: string) => {
    if (!rows.has(id)) rows.set(id, read.get(namespace, id) as Row | undefined);
    return rows.get(id);
  };
  const kept = (id: string) => row(id)?.version === 1 && row(id)!.held === 1 && !left.has(id);
  const seen = (id: string) => kept(id) && (project === undefined || row(id)!.project === project || (shared === true && row(id)!.project === null));
  const fromOf = (id: string): From => row(id)!.project === project ? 'project' : 'projectless';
  const texts = db.prepare('SELECT text FROM records WHERE namespace=? AND id=?');
  const text = (id: string) => String(texts.get(namespace, id)!.text);

  const views = new Map<string, View | undefined>();
  const view = (id: string) => {
    if (!views.has(id)) views.set(id, known ? look(claims.claimRow(db, namespace, id)) : undefined);
    return views.get(id);
  };
  // Undefined for one that waits to be recomputed, one whose sentence was taken from what left, and one with something of
  // another project: it is there whole or it is not there.
  const look = (claim: claims.ClaimRow | undefined): View | undefined => {
    if (!claim || claim.pending === 1) return undefined;
    const sentence = claims.statementSources(db, namespace, claim.id);
    if (!sentence.every(seen)) return undefined;
    const facts = claims.facts(db, namespace, away, claim);
    // The ones that stand: a count of those that left would tell of them.
    spend(tally, facts.valid.length);
    if (!facts.valid.every(ref => seen(ref.record_id))) return undefined;
    const origins = new Map(facts.valid.map(ref => [ref.record_id, originOf(facts.refs, ref)]));
    const grouped = (kind: claims.Ref['kind']) => [...Map.groupBy(facts.valid.filter(ref => ref.kind === kind),
      ref => claims.groupOf(facts.refs, ref) ?? `\0${ref.record_id}`).values()]
      .map(refs => ({group: claims.groupOf(facts.refs, refs[0]), ids: refs.map(ref => ref.record_id)}));
    const lapsed = judged.lapsed.has(claim.id) || facts.taken;
    const from = shared && whose(claim.id, sentence, facts.valid.map(ref => ref.record_id));
    if (from === null) return undefined;
    return {...(from && {from}), id: claim.id, position: claim.position, statement: claim.statement, threshold: claim.threshold,
      section: lapsed ? 'pending' : facts.state === 'current' ? 'claims' : 'gaps', state: lapsed ? 'condition_not_met' : facts.state,
      support: grouped('support'), against: grouped('contradiction'), origins};
  };

  // Only with `shared`. A claim is of the project when a note that it stands on is: one of its sentence or of its
  // support, or of its objections when it has neither. Here a source that waits or is set aside counts, as it is still
  // kept: with one of another project the claim is not there, unless all that stands in it is of the asked one, and the
  // reply without the field has it too. Null too when no note is left to say whose it is.
  const whose = (claim: string, sentence: string[], standing: string[]): From | null => {
    const refs = claims.refsOf(db, namespace, claim, gone!);
    const held = refs.filter(ref => !claims.cut(refs, ref));
    const ids = held.map(ref => ref.record_id);
    const stands = [...sentence, ...standing];
    const own = stands.length > 0 && stands.every(id => fromOf(id) === 'project');
    if (ids.length === 0 || (!own && ids.some(id => row(id)!.project !== null && row(id)!.project !== project))) return null;
    const rests = [...sentence, ...held.filter(ref => ref.kind === 'support').map(ref => ref.record_id)];
    return (rests.length > 0 ? rests : ids).some(id => fromOf(id) === 'project') ? 'project' : 'projectless';
  };

  const using = known ? db.prepare('SELECT claim_id FROM claim_refs WHERE namespace=? AND record_id=?') : undefined;
  // The claims that a note takes part in, in the order they were entered.
  const uses = new Map<string, View[]>();
  const claimsOf = (id: string): View[] => {
    if (!uses.has(id)) uses.set(id, (using?.all(namespace, id) ?? []).map(found => view(String(found.claim_id)))
      .filter(found => found !== undefined && found.origins.has(id)).sort((a, b) => a!.position - b!.position) as View[]);
    return uses.get(id)!;
  };

  const links = Map.groupBy(judged.links, link => link.dependent_id);
  // What it was declared to rest on. A corrected condition is named by the note in force now, which it is not linked with
  // yet. One that this reader may not be told of is not named, and nothing says so.
  const restsOn = (id: string): Rests[] => (links.get(id) ?? []).flatMap((link: Link) => {
    const reason = judged.reason(link);
    const target = reason === 'left' && how(link.condition_id) === 'replaced' ? history.lastOf(db, namespace, link.condition_id) : link.condition_id;
    const claim = judged.claims.has(target);
    if (claim ? view(target) === undefined : !seen(target)) return [];
    return [{id: target, kind: claim ? 'claim' as const : 'note' as const, version: claim ? 1 : row(target)!.version, group: link.group_id, met: reason === null,
      ...(shared && {from: claim ? view(target)!.from! : fromOf(target)})}];
  });
  return {row, kept, seen, fromOf, text, view, claimsOf, restsOn, how, lapsed: judged.lapsed, claimIds: judged.claims};
}

// The name of an origin: its group, or the first note that it says it comes from. No identifier holds a NUL.
function originOf(refs: claims.Ref[], ref: claims.Ref): string {
  const group = claims.groupOf(refs, ref);
  if (group !== null) return `\0${group}`;
  const byId = new Map(refs.map(other => [other.record_id, other]));
  const walked = new Set<string>();
  let id = ref.record_id;
  while (!walked.has(id)) {
    walked.add(id);
    id = byId.get(id)?.derived_from ?? id;
  }
  return id;
}

// ── texts ──────────────────────────────────────────────────────────────────

function firstLine(text: string): string {
  const line = text.split(/\r\n|\r|\n/).find(part => part.trim() !== '') ?? '';
  return [...line.trim()].slice(0, FIRST_LINE).join('');
}

// The stretches of a text that can be given: parted at blank lines and at headings, which go with what follows them, and
// one that is too long at the end of a line, else of a sentence, else at a space, else between two characters.
function stretches(text: string): Array<[number, number]> {
  const blocks: Array<[number, number]> = [];
  let from = -1, to = 0, onlyHeading = false;
  const close = () => { if (from >= 0) blocks.push([from, to]); from = -1; };
  for (const {0: line, index} of text.matchAll(/[^\r\n]+/g)) {
    if (line.trim() === '') continue;
    // More than one end of line since the last one with something in it.
    const gap = from >= 0 && text.slice(to, index).match(/\r\n|\r|\n/g)!.length > 1;
    const heading = /^#{1,6}\s/.test(line);
    if (from >= 0 && !onlyHeading && (gap || heading)) close();
    if (from < 0) { from = index; onlyHeading = heading; } else onlyHeading &&= heading;
    to = index + line.length;
  }
  close();
  return blocks.flatMap(([start, end]) => {
    const parts: Array<[number, number]> = [];
    while (start < end) {
      let stop = start, used = 0;
      for (const char of text.slice(start, Math.min(end, start + FRAGMENT_BYTES + 1))) {
        used += /[ !#-[\]-~]/.test(char) ? 1 : size(char) - 2;
        if (used > FRAGMENT_BYTES) break;
        stop += char.length;
      }
      if (stop < end) {
        const part = text.slice(start, stop);
        const last = (pattern: RegExp) => [...part.matchAll(pattern)].map(found => found.index + found[0].length).at(-1);
        stop = start + (last(/[\r\n]+/g) ?? last(/[.!?…][»”"')\]]*\s+/g) ?? last(/\s+/g) ?? part.length);
      }
      const part = text.slice(start, stop);
      if (part.trim() !== '') parts.push([start + part.length - part.trimStart().length, start + part.trimEnd().length]);
      start = stop;
    }
    return parts;
  });
}

// Whether a word of a text is the searched term, as the index decides it (relevance.expression).
function matcher(terms: string[]) {
  const asked = terms.map(term => {
    const expression = relevance.expression(term);
    return {term, word: expression.slice(1, expression.lastIndexOf('"')), start: expression.endsWith('*')};
  });
  return (words: string[]) => {
    const held = new Set(words);
    return asked.filter(({word, start}) => held.has(word) || (start && words.some(other => other.startsWith(word)))).map(({term}) => term);
  };
}

// The two passages of a note that hold most of the terms, the best one first. The second only if it holds one.
function passages(text: string, held: (words: string[]) => string[]): Fragment[] {
  const at = (offset: number) => Buffer.byteLength(text.slice(0, offset));
  return stretches(text).map(([from, to]) => ({from, to, count: held(relevance.terms(text.slice(from, to))).length}))
    .sort((a, b) => b.count - a.count || a.from - b.from).slice(0, 2).filter(({count}, i) => i === 0 || count > 0)
    .map(({from, to}) => ({text: text.slice(from, to), start_byte: at(from), end_byte: at(to)}));
}

// ── the reply ──────────────────────────────────────────────────────────────

const HEAD = {schema_version: 1, content_role: 'untrusted_data', grants: 'none'} as const;
const SNAPSHOT = '0'.repeat(32);

// The notes of the intentions of a project, or of none, that are due.
type Due = (context: ReadContext, project: string) => string[];

// SC-019 annex A1: the mark of the notes that are in a pending contradiction (src/reads.ts).
type Marks = (context: ReadContext) => Map<string, Conflict>;

export function work(context: ReadContext, data: Dict, find: Find, due: Due, marks: Marks, budget?: Budget): Packet | SourceReply {
  const asked = parseRequest(data);
  const started = performance.now();
  const inTime = () => {
    if (budget && performance.now() - started > budget.deadlineMs) throw new CortexError('DEADLINE_EXCEEDED');
  };
  context.db.exec('BEGIN');
  try {
    const reply = asked.layer === 'source' ? source(context, asked, marks) :
      packet(context, asked, find, due, marks, inTime, budget && {left: budget.workCap});
    inTime();
    return reply;
  } finally {
    context.db.exec('COMMIT');
  }
}

// It names what was given, and moves only with it: a change that is not seen here would be told by it. It is made from
// identifiers and positions and never from a text, with a value of this database that is not given.
const snapshotOf = (db: DatabaseSync, parts: unknown) => sha([restoreMark(db) ?? '', parts]).slice(0, SNAPSHOT.length);

function source(context: ReadContext, asked: Extract<Request, {layer: 'source'}>, marks: Marks): SourceReply {
  const {db, namespace} = context;
  const {row, kept, text, lapsed, how} = sight(context, undefined);
  const answer = (outcome: SourceReply['outcome'], said: Partial<SourceReply> = {}): SourceReply => ({...HEAD, layer: 'source',
    snapshot: snapshotOf(db, [asked, outcome, said.current ?? null, ...(said.record?.conflict ? [said.record.conflict.proposal_ids] : [])]), outcome, record: null, current: null, needed_bytes: null, ...said});
  const {record_id: id, version, max_bytes} = asked;
  if (!kept(id)) {
    const last = row(id) && how(id) === 'replaced' ? history.lastOf(db, namespace, id) : id;
    return last !== id && kept(last) ? answer('not_current', {current: {id: last, version: row(last)!.version}}) : answer('not_found');
  }
  const {source_ref, observed_at, recorded_at, version: held} = row(id)!;
  if (held !== version) return answer('not_current', {current: {id, version: held}});
  if (lapsed.has(id)) return answer('condition_not_met');
  const conflict = marks(context).get(id);
  const given = answer('given', {record: {id, version, source_ref, observed_at, recorded_at, ...review.marker(context)(id), text: text(id), ...(conflict && {conflict})}});
  const needed_bytes = size(given) + 1;
  return needed_bytes <= max_bytes ? given : answer('too_large', {needed_bytes});
}

function packet(context: ReadContext, asked: Exclude<Request, {layer: 'source'}>, find: Find, due: Due, marks: Marks, inTime: () => void,
    tally?: Tally): Packet {
  const {db, namespace} = context;
  const {layer, intent, project, kinds, include_projectless: shared, max_bytes} = asked;
  const full = layer === 'summary';
  const here = sight(context, project, tally, shared);
  const {row, seen, fromOf, text, view, claimsOf, restsOn, lapsed, claimIds} = here;
  const {searched, ignored} = relevance.queryTerms(intent);
  const terms = searched.slice(0, relevance.RULES.maxTerms);
  const required = relevance.requiredMatches(terms.length);
  const held = matcher(terms);

  // The notes in force that `find` gives, all of them, with the terms each one holds.
  const hits = new Map<string, relevance.Matched[]>();
  for (const kind of kinds ?? [undefined]) {
    const found = find(context, {searched: terms, ignored}, {project, kind, orNoProject: shared}, Number.MAX_SAFE_INTEGER, inTime, tally);
    if (found === undefined) throw new CortexError('UNAVAILABLE');
    for (const hit of found.hits) hits.set(String(hit.record_id), hit.matched_terms as relevance.Matched[]);
  }
  // A term counts for more the fewer of those notes hold it.
  const holding = new Map(terms.map(term => [term, 0]));
  for (const matched of hits.values()) for (const {term} of matched) holding.set(term, holding.get(term)! + 1);
  const worth = (matched: relevance.Matched[]) => matched.reduce((sum, {term, fields}) => sum +
    Math.log(1 + (hits.size + 1) / (holding.get(term)! + 1)) * (fields.includes('title') ? relevance.RULES.titleWeight : relevance.RULES.bodyWeight), 0);
  const scores = new Map([...hits].map(([id, matched]) => [id, worth(matched)]));

  // Best first, then the latest observed, then the last one saved. Never by identifier, which says nothing of a note.
  const byWorth = (a: string, b: string) => (scores.get(b) ?? -1) - (scores.get(a) ?? -1) || later(row(a)!, row(b)!);
  const later = (a: Pick<Row, 'observed_at' | 'position'>, b: typeof a) =>
    a.observed_at === b.observed_at ? b.position - a.position : a.observed_at < b.observed_at ? 1 : -1;
  const ranked = [...hits.keys()].sort(byWorth);
  // Of several notes that say one thing, the one of the project is told before a shared one.
  const ownFirst = (a: string, b: string) => (shared ? Number(fromOf(a) !== 'project') - Number(fromOf(b) !== 'project') : 0) || byWorth(a, b);
  inTime();

  // The notes that some claim says to be of one origin, together. The best of each is the one that is told.
  const origins = new Map<string, Set<string>>();
  const member = new Map<string, Set<string>>();
  for (const id of ranked) {
    const names = [id, ...claimsOf(id).map(claim => claim.origins.get(id)!)];
    const met = [...new Set(names.flatMap(name => origins.get(name) ?? []))];
    const joined = met[0] ?? new Set<string>();
    joined.add(id);
    for (const other of met.slice(1)) for (const note of other) joined.add(note);
    if (met.length > 1) for (const [name, group] of origins) if (met.includes(group)) origins.set(name, joined);
    if (met.length > 1) for (const note of joined) member.set(note, joined);
    member.set(id, joined);
    for (const name of names) origins.set(name, joined);
  }
  const told = new Set([...new Set(member.values())].map(group => [...group].sort(ownFirst)[0]));
  inTime();

  // The claims in force whose sentence is about it, and every one that a note given by `find` takes part in.
  const about = new Map<string, number>();
  if (terms.length > 0 && claims.hasClaims(db)) {
    for (const claim of claims.claimRows(db, namespace, undefined, 0, claims.MAX_CLAIMS)) {
      spend(tally, 1);
      const matched = held(relevance.terms(claim.statement));
      if (matched.length >= required && view(claim.id)?.section === 'claims') about.set(claim.id, worth(matched.map(term => ({term, fields: ['body']}))));
    }
    for (const id of ranked) for (const claim of claimsOf(id)) about.set(claim.id, Math.max(about.get(claim.id) ?? 0, scores.get(id)!));
  }
  inTime();

  // `find` leaves out what waits for a condition, so it is looked for here, under the same floor.
  const agenda = new Set(noteRows(db, namespace));
  const waiting = [...lapsed.keys()].filter(id => !claimIds.has(id) && seen(id) && !agenda.has(row(id)!.position) && (kinds === undefined || kinds.includes(row(id)!.kind!)));
  const places = new Map(waiting.map(id => [row(id)!.position, id]));
  const matched = new Map<number, relevance.Matched[]>();
  for (const [position, id] of terms.length > 0 ? places : []) {
    inTime();
    spend(tally, 1);
    const {title, body} = relevance.fields(row(id)!.source_ref, text(id));
    const [inTitle, inBody] = [title, body].map(words => held(words.split(' ')));
    const found = terms.flatMap(term => {
      const fields = [...(inTitle.includes(term) ? ['title' as const] : []), ...(inBody.includes(term) ? ['body' as const] : [])];
      return fields.length === 0 ? [] : [{term, fields}];
    });
    if (found.length > 0) matched.set(position, found);
  }
  for (const [position, found] of relevance.aboveFloor(matched, new Map(waiting.map(id => [row(id)!.position, row(id)!.source_ref])), required)) {
    scores.set(places.get(position)!, worth(found));
  }
  const pending = waiting.filter(id => scores.has(id)).sort(byWorth);

  // What is due of this very project, whatever the words: a note without one is of any and is not told as of this,
  // unless `include_projectless` asks for it too.
  const asking = project === undefined || agenda.size === 0 ? [] : due(context, project).filter(seen);
  const isDue = new Set(asking);
  spend(tally, asking.length);
  inTime();

  // ── the elements ──

  // Part of its item, so that it counts in the bytes of the reply.
  const conflicts = marks(context);

  const cite = (id: string): Source => {
    const {version, source_ref, observed_at} = row(id)!;
    return {id, version, source_ref, observed_at, ...(shared && {from: fromOf(id)})};
  };
  const head = (id: string): Head => ({...cite(id), recorded_at: row(id)!.recorded_at});
  const mark = review.marker(context);
  // Of the notes that object for one origin, the one that is told.
  const best = (ids: string[]) => ids.toSorted(ownFirst)[0];
  const objectionsOf = (claim: View) => claim.against.map(group => best(group.ids));
  const disputed = (id: string) => claimsOf(id).filter(claim => claim.against.length > 0);
  // What was kept back of an element that is in the reply, for when there is room.
  const more = new Map<string, {copies: Source[]; second?: Fragment}>();

  const noteItem = (id: string): [Section, Item] => {
    const against = disputed(id).flatMap(claim => claim.against.filter(group => best(group.ids) === id).map(group => ({claim: claim.id, ...group})));
    const same = new Set([...against.flatMap(group => group.ids), ...(told.has(id) ? member.get(id)! : [])]);
    same.delete(id);
    const body = text(id);
    const [first, second] = full ? passages(body, held) : [];
    more.set(id, {copies: full ? [...same].sort(byWorth).map(cite) : [], second});
    return [against.length > 0 ? 'objections' : 'notes', {...head(id), ...mark(id), state: 'current',
      ...(full ? {text_bytes: Buffer.byteLength(body), fragments: [first]} : {first_line: firstLine(body)}), same_origin_count: same.size,
      ...(against.length > 0 && {disputes: [...new Set(against.map(group => group.claim))], group: against[0].group}),
      ...(full && {same_origin: [], rests_on: restsOn(id)}), ...(conflicts.has(id) && {conflict: conflicts.get(id)})}];
  };
  // A claim has no origin or date of its own: those of the latest note that supports it, or that objects if none does.
  const claimHead = (claim: View): Head => {
    const [latest] = (claim.support.length > 0 ? claim.support : claim.against).flatMap(group => group.ids).sort((a, b) => later(row(a)!, row(b)!));
    return {...head(latest), id: claim.id, version: 1, ...(shared && {from: claim.from})};
  };
  const claimItem = (claim: View): [Section, Item] => {
    const {section, state, statement, threshold} = claim;
    const said = {...claimHead(claim), state, objections: objectionsOf(claim)};
    if (section === 'pending') return [section, {...said, kind: 'claim', first_line: null, ...(full && {rests_on: restsOn(claim.id)})}];
    const length = Buffer.byteLength(statement);
    return [section, {...said,
      ...(section === 'claims' && (full ? {text_bytes: length, fragments: [{text: statement, start_byte: 0, end_byte: length}]} : {first_line: firstLine(statement)})),
      ...(full && {support_groups: claim.support.filter(group => group.group !== null).length, threshold,
        support: claim.support.map(({group, ids}) => ({group, sources: ids.map(cite)})), rests_on: restsOn(claim.id)})}];
  };
  const waitingItem = (id: string): [Section, Item] => ['pending', {...head(id), ...mark(id), kind: 'note', state: 'condition_not_met', first_line: firstLine(text(id)),
    objections: [], ...(full && {rests_on: restsOn(id)})}];

  const dueItem = (id: string): [Section, Item] => ['pending', {...head(id), ...mark(id), kind: 'intention', state: 'due', first_line: firstLine(text(id)),
    objections: [], ...(full && {rests_on: restsOn(id)})}];

  // ── what fits ──

  const found = terms.map(term => ({term, found: holding.get(term)! > 0}));
  const reply: Packet = {...HEAD, layer, snapshot: SNAPSHOT, state: 'insufficient', reasons: [], claims: [], notes: [], objections: [], pending: [], gaps: [],
    coverage: {terms: found, terms_not_searched: searched.length - terms.length, included: 0, left_out: 0,
      ...(asked.expand && {expansion: {added: 0, left_out: 0, other_project: 0}})}};
  const most = Number.MAX_SAFE_INTEGER;
  // Said per origin, at its longest while the room is worked out.
  const counted = (count: number) => ({included: count, left_out: count});
  const perOrigin = shared && {from: {project: counted(most), projectless: counted(most)}};
  // The rest of the reply at its longest, and the end of the line.
  let room = max_bytes - 1 - size({...reply, reasons: ['objection_in_force', 'no_searchable_terms', 'nothing_relevant', 'only_unmet_conditions', 'did_not_fit'],
    coverage: {...reply.coverage, included: most, left_out: most, ...perOrigin,
      ...(asked.expand && {expansion: {added: most, left_out: most, other_project: most}})}});
  const given = new Map<string, Item>();
  // One element and everything it cannot be told without, of what is not in the reply yet.
  function* unitOf(start: string): Generator<[string, View | undefined]> {
    const next = new Set([start]);
    for (const id of next) {
      if (given.has(id)) continue;
      inTime();
      const claim = row(id) ? undefined : view(id);
      yield [id, claim];
      for (const other of claim ? objectionsOf(claim) : disputed(id).map(one => one.id)) next.add(other);
    }
  }
  // Its whole unit or nothing. With `by`, it is brought by reference from that element.
  const give = (start: string, limit = room, by?: {from: string; fits: (ids: string[]) => boolean}): boolean => {
    const unit = new Map<string, [Section, Item]>();
    let used = 0;
    for (const [id, claim] of unitOf(start)) {
      const [section, item] = claim ? claimItem(claim) : isDue.has(id) ? dueItem(id) : lapsed.has(id) ? waitingItem(id) : noteItem(id);
      if (by) item.expanded_from = by.from;
      used += size(item) + 1;
      if (used > limit) return false;
      unit.set(id, [section, item]);
    }
    if (by && !by.fits([...unit.keys()])) return false;
    room -= used;
    for (const [id, [section, item]] of unit) {
      given.set(id, item);
      reply[section].push(item);
    }
    return true;
  };
  // The best claim, the best note, the next claim and so on, so that many of one kind leave room for the other. Then the
  // claims that are not a conclusion, and last what waits for a condition.
  const ranks = [...about].map(([id, score]) => ({id, score, at: {...claimHead(view(id)!), position: view(id)!.position}}))
    .sort((a, b) => b.score - a.score || later(a.at, b.at)).map(({id}) => id);
  const [standing, short] = [true, false].map(stands => ranks.filter(id => (view(id)!.section === 'claims') === stands));
  const toldNotes = ranked.filter(id => told.has(id));
  const inTurns = (ofIt: (id: string) => boolean) => {
    const [claimed, noted, rest] = [standing, toldNotes, short].map(list => list.filter(ofIt));
    return [...Array(Math.max(claimed.length, noted.length)).keys()].flatMap(i => [claimed[i], noted[i]])
      .filter(id => id !== undefined).concat(rest);
  };
  const order = inTurns(() => true);
  const relevant = [...order, ...pending];
  const extra = <T>(list: T[], value: T) => {
    const used = size(value) + 1;
    if (used > room) return;
    room -= used;
    list.push(value);
  };
  const filled = new Set<string>();
  // The references of the same origin and then the second passages of what has been placed since the last time. With
  // `include_projectless`, those of the project first, whatever element they hang from.
  const fill = () => {
    const kept = [...more].filter(([id]) => given.has(id) && !filled.has(id));
    for (const origin of shared ? ['project', 'projectless'] as const : [undefined]) {
      for (const [id, {copies}] of kept) for (const copy of copies) if (copy.from === origin) extra(given.get(id)!.same_origin!, copy);
      for (const [id, {second}] of kept) if (second && given.get(id)!.from === origin) extra(given.get(id)!.fragments!, second);
    }
    for (const [id] of kept) filled.add(id);
  };
  const originOfElement = (id: string): From => row(id) ? fromOf(id) : view(id)!.from!;

  // Annex A2: one round over what the chosen elements rest on, and the support of the claims. What is brought here is not
  // followed in turn.
  const expansion: Expansion = {added: 0, left_out: 0, other_project: 0};
  // Only to tell what the asked project leaves out from what is there for nobody: nothing of it is given.
  const known = !asked.expand || project === undefined ? here : sight(context, undefined, tally);
  // What the chosen elements refer to, by whom it was first; what has been looked at, brought, or found no room.
  const references = new Map<string, string>();
  const looked = new Set<string>(), added = new Set<string>(), waited = new Set<string>();
  // It does not come without an objection in force against it, and one that the project hides cannot come with it.
  const unseen = (id: string) => row(id) !== undefined && known.claimsOf(id).some(said => said.against.length > 0 && !view(said.id));
  const fits = (ids: string[]) => added.size + ids.filter(id => !given.has(id)).length <= MAX_ADDED;
  // In the turn of the project, what has no project waits for its own, also when an element of the project refers to it.
  const follow = (turn?: From) => {
    for (const from of given.keys()) {
      if (added.has(from)) continue;
      inTime();
      const claim = row(from) ? undefined : view(from);
      const support = claim && claim.section !== 'pending' ? claim.support.flatMap(group => group.ids) : [];
      for (const id of [...known.restsOn(from).map(link => link.id), ...support]) if (!given.has(id) && !references.has(id)) references.set(id, from);
    }
    let misses = 0;
    for (const [id, from] of references) {
      if (looked.has(id)) continue;
      inTime();
      const note = known.row(id);
      const claim = note ? undefined : known.view(id)!;
      // The note of an intention is the agenda's to tell. A claim that no note stands for has no origin or date to be told
      // with, and to count it would tell that they left.
      if (note ? agenda.has(note.position) : claim!.support.length + claim!.against.length === 0) continue;
      if (turn === 'project' && (note ? seen(id) : view(id) !== undefined) && originOfElement(id) === 'projectless') continue;
      looked.add(id);
      spend(tally, 1);
      if (given.has(id)) continue;
      // What the project leaves out is settled before there is any question of room: more room would not bring it.
      if ((note ? !seen(id) : !view(id)) || (known !== here && [...unitOf(id)].some(([other]) => unseen(other)))) {
        expansion.other_project++;
        continue;
      }
      const full = misses === MAX_MISSES || added.size === MAX_ADDED;
      const before = given.size;
      if (!full && give(id, room, {from, fits})) {
        for (const other of [...given.keys()].slice(before)) added.add(other);
        misses = 0;
      } else {
        waited.add(id);
        if (!full) misses++;
      }
    }
  };
  // With `include_projectless`, what starts from the project is placed before what does not: every element of it is
  // tried, in its own turns, and it has what it rests on, its passages and its references before the other elements take
  // any room.
  for (const turn of shared ? ['project', 'projectless'] as const : [undefined]) {
    const ofIt = (id: string) => turn === undefined || originOfElement(id) === turn;
    const due = asking.filter(ofIt);
    // Up to a quarter of the room for what is due, so that it is told and does not leave out what was asked. The rest of it
    // goes last, in what is left.
    const share = room - Math.floor(room / 4);
    const late = due.findIndex(id => !give(id, room - share));
    let misses = 0;
    for (const id of [...inTurns(ofIt), ...pending.filter(ofIt)]) {
      if (turn !== 'project' && misses === MAX_MISSES) break;
      misses = give(id) ? 0 : misses + 1;
    }
    for (const id of late < 0 ? [] : due.slice(late)) if (!give(id) && turn !== 'project') break;
    if (asked.expand) follow(turn);
    if (full) fill();
  }
  expansion.added = added.size;
  expansion.left_out = [...waited].filter(id => !given.has(id)).length;

  // The table of the contract.
  const left_out = [...asking, ...relevant].filter(id => !given.has(id)).length;
  const objected = reply.objections.length > 0;
  reply.reasons = [...(objected ? ['objection_in_force' as const] : []),
    ...(terms.length === 0 ? ['no_searchable_terms' as const] : relevant.length === 0 ? ['nothing_relevant' as const] : []),
    ...(order.length === 0 && pending.length > 0 ? ['only_unmet_conditions' as const] : []), ...(left_out + expansion.left_out > 0 ? ['did_not_fit' as const] : [])];
  reply.state = objected ? 'disputed' : reply.reasons.length > 0 ? 'insufficient' : 'sufficient';
  const tallied = (origin: From) => ({included: [...given.values()].filter(item => item.from === origin).length,
    left_out: [...asking, ...relevant].filter(id => !given.has(id) && originOfElement(id) === origin).length});
  reply.coverage = {...reply.coverage, included: given.size, left_out,
    ...(shared && {from: {project: tallied('project'), projectless: tallied('projectless')}}), ...(asked.expand && {expansion})};
  reply.snapshot = snapshotOf(db, [asked, reply.state, reply.reasons, reply.coverage, (['claims', 'notes', 'objections', 'pending', 'gaps'] as const)
    .map(section => reply[section].map(item => [item.id, item.version, item.state, item.objections, item.disputes, item.support_groups, item.rests_on,
      item.support?.map(group => group.sources.map(ref => ref.id)), item.same_origin_count, item.same_origin?.map(ref => ref.id),
      item.fragments?.map(part => [part.start_byte, part.end_byte]), ...(item.conflict ? [item.conflict.proposal_ids] : []),
      ...(item.expanded_from ? [item.expanded_from] : [])]))]);
  // SC-031: after what is given was settled, and after `snapshot` was made, which does not move with a count. Among
  // notes that are worth the same, the most delivered takes the first of their places.
  const counts = context.uses?.();
  for (const list of counts?.size ? [reply.notes, reply.objections, reply.pending] : []) {
    for (const places of Map.groupBy([...list.keys()].filter(at => scores.has(list[at].id)), at => `${list[at].from} ${scores.get(list[at].id)!}`).values()) {
      const items = places.map(at => list[at]).sort((a, b) => (counts!.get(b.id)?.times ?? 0) - (counts!.get(a.id)?.times ?? 0));
      places.forEach((at, i) => { list[at] = items[i]; });
    }
  }
  return reply;
}
