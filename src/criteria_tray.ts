// SC-029: what a criterion does with the tidy tray: which proposals it covers and with which answer, which criterion Cortex proposes
// from the answers of the person, and the steps of a yes, a no, keeping one and revoking it. Any doubt leaves a proposal in the
// tray. The rule and its text are in src/criteria.ts, and docs/specs/SC-029-criteria.md says why.
import { CLASS_NAMES, CLASSES, type Class, type Criterion, limitsFromEnv, type Rule, ruleFrom, sameRule, sealOf, textOf, type Use, wordsOf } from './criteria.ts';
import { CortexError } from './errors.ts';
import type { ReasonCode } from './history.ts';
import { type Door, type Scope, sha } from './schema.ts';
import { loose, scopeFrom, type Store, type TidyNote } from './store.ts';
import type { Draft, TidyRow, TidyStore } from './tidy_store.ts';
import { same as sameValidity } from './validity.ts';

// What a criterion answers to one proposal, with the door by which the person approved it.
export type Change = {kept: string | null; left: string[]; reason_code: ReasonCode; answer: 'keep' | 'set_aside'; door: Door};
type Asked = Pick<TidyRow, 'kind' | 'reason' | 'notes' | 'said_by'>;

// Whether any of these texts was withdrawn, whole or inside. Without the key that tells it, it is taken as if it were.
function withdrawn(main: Store, namespace: string, texts: string[]): boolean {
  try { return texts.some(text => main.withdrawnBefore(namespace, text, true).length > 0); } catch (error) {
    if (error instanceof CortexError) return true;
    throw error;
  }
}

// The criteria of the person that act now.
export function usable(main: Store, scope: Scope): Criterion[] {
  return main.criteria(scope).filter(one => one.state === 'active' && !withdrawn(main, scope.namespace, wordsOf(one.rule)));
}

const classOf = (kind: string): Class | undefined => CLASS_NAMES.find(name => name === kind);
// Of a class at all: a kind and a reason that a program can check. That a date has passed is only taken from a rule of Cortex.
const inClass = ({kind, reason, said_by}: Pick<Asked, 'kind' | 'reason' | 'said_by'>) => {
  const found = classOf(kind);
  return found !== undefined && CLASSES[found].reason === reason && (found !== 'past_date' || said_by.source === 'rule');
};

// The first and the last saved of a pair; undefined if they were saved at the very same time.
function inOrder<Note extends {recorded_at: string}>([a, b]: Note[]): [Note, Note] | undefined {
  return a.recorded_at === b.recorded_at ? undefined : a.recorded_at < b.recorded_at ? [a, b] : [b, a];
}

const fits = ({project, source_ref, older_than_days: days}: Rule, notes: TidyNote[]) => notes.every(note =>
  (project === undefined || note.project === project) && (source_ref === undefined || note.source_ref === source_ref) &&
  (days === undefined || Date.now() - Date.parse(note.recorded_at) > days * 86_400_000));

function changeOf(rule: Rule, notes: TidyNote[], door: Door): Change | undefined {
  const order = notes.length === 2 ? inOrder(notes) : undefined;
  if (rule.action !== 'set_aside' && order === undefined) return undefined;
  const [kept, left] = rule.action === 'set_aside' ? [null, notes[0]] : rule.action === 'keep_oldest' ? order! : order!.toReversed();
  return {kept: kept?.record_id ?? null, left: [left!.record_id], reason_code: rule.kind === 'past_date' ? 'outdated' : 'duplicate',
    answer: kept === null ? 'set_aside' : 'keep', door};
}

// Which of these criteria cover a proposal, and the answer they give. Without `change` it is for the person: none covers it, or
// those that do (`criteria`) do not give the same answer. What the person answered before is looked at in `TidyStore.resolution`.
export function resolution(main: Store, scope: Scope, held: Criterion[], asked: Asked): {criteria: string[]; change?: Change} {
  const {namespace} = scope;
  const none = {criteria: []};
  const mine = held.filter(one => one.rule.kind === asked.kind);
  if (mine.length === 0 || !inClass(asked)) return none;
  const ids = asked.notes.map(note => note.record_id);
  const now = main.tidyInForce(namespace, [ids])[0];
  if (ids.some(id => now.get(id) !== 'current')) return none;
  const notes = main.tidyNotes(namespace, ids);
  if (notes.length === 2) {
    const [a, b] = notes;
    const same = asked.kind === 'repeated' ? (text: string) => text.normalize('NFC') : loose;
    if (a.kind !== b.kind || a.project !== b.project || !sameValidity(a, b) || same(a.text) !== same(b.text)) return none;
  }
  const found = mine.filter(one => fits(one.rule, notes)).flatMap(one => {
    const change = changeOf(one.rule, notes, one.via);
    return change ? [{id: one.criterion_id, change}] : [];
  });
  if (found.length === 0 || withdrawn(main, namespace, notes.map(note => note.text))) return none;
  const criteria = found.map(one => one.id);
  const agree = found.every(one => one.change.kept === found[0].change.kept && one.change.left[0] === found[0].change.left[0]);
  if (!agree) return {criteria};
  // Something else would stop being used with it, or lose what it rests on. Looked at after the clash, which it must not hide.
  const {change} = found[0];
  return notes.some(note => change.left.includes(note.record_id) && (note.depend_on_it.length > 0 || note.conclusions.length > 0)) ? none : {criteria, change};
}

// ── What Cortex proposes ───────────────────────────────────────────────────

// A note of a case, as the person is shown it. `text` is null if it cannot be given.
export type CaseNote = {record_id: string; text: string | null; project: string | null; recorded_at: string; stayed: boolean};
export type Case = {proposal_id: string; answered_at: string; notes: CaseNote[]};
type Waiting = {draft_id: string; by: 'cortex' | Draft['by']; text: string; rule: Rule; hash: string; replaces: string | null;
  proposed_at: string | null; cases: Case[]};
// As it is given to anybody: `text`, `rule` and `hash` are null if it names a text that was withdrawn. It can only be refused.
export type Pending = Omit<Waiting, 'text' | 'rule' | 'hash'> & {text: string | null; rule: Rule | null; hash: string | null};

// What the person approves: the text, what it does and which one it takes the place of.
const hashOf = (rule: Rule, replaces: string | null) => sha({criterion_draft: 1, text: textOf(rule), rule, replaces});

// The notes of a proposal that has its answer; undefined if any was withdrawn, or its text or the name of its project was in another note.
function notesOf(main: Store, namespace: string, ids: string[], kept: string | null): CaseNote[] | undefined {
  const notes = ids.map(id => {
    const version = main.history(namespace, id).find(one => one.record_id === id);
    const text = version?.text ?? main.asideText(namespace, id) ?? null;
    return version && version.state !== 'withdrawn' && text !== null ?
      {record_id: id, text, project: version.project, recorded_at: version.recorded_at, stayed: id === kept} : undefined;
  });
  return notes.some(note => note === undefined) || withdrawn(main, namespace, notes.flatMap(note => [note!.text, note!.project ?? []].flat())) ?
    undefined : notes as CaseNote[];
}

const safely = <T>(read: () => T): T | undefined => {
  try { return read(); } catch (error) {
    if (error instanceof CortexError && error.code === 'NOT_FOUND') return undefined;
    throw error;
  }
};

// How many of the last answers are looked at for a habit.
const MAX_ANSWERS = 100;

// A class that the person has resolved the same way the last times, first within one project and then in any.
function suggestions(tray: TidyStore, main: Store, scope: Scope, drafts: Draft[]): Waiting[] {
  const {suggestAfter} = limitsFromEnv();
  const rows = tray.answers(main, scope).filter(inClass).slice(-MAX_ANSWERS);
  const held = main.criteria(scope);
  const receipts = main.tidied(scope, rows.map(row => row.proposal_id));
  const refused = tray.noes(scope);
  const answered = rows.flatMap(row => {
    const receipt = receipts.get(row.proposal_id)?.applied;
    // What a criterion answered is not an answer of the person, but undoing it is.
    if (receipt?.criterion !== undefined && row.state !== 'undone') return [];
    const kept = row.state === 'applied' && row.answer === 'keep' ? row.subject : null;
    const notes = safely(() => notesOf(main, scope.namespace, row.notes.map(note => note.record_id), kept));
    if (notes === undefined) return [];
    const order = notes.length === 2 ? inOrder(notes) : undefined;
    const action: Rule['action'] | undefined = row.state !== 'applied' ? undefined : row.kind === 'past_date' ? 'set_aside' :
      !order || kept === null ? undefined : order[0].stayed ? 'keep_oldest' : 'keep_newest';
    return [{kind: classOf(row.kind)!, project: notes[0].project, action, seen: {proposal_id: row.proposal_id, answered_at: row.answered_at!, notes}}];
  });
  const usual = (from: typeof answered, project: {project?: string | null}): Waiting[] => {
    const last = from.slice(-suggestAfter);
    const {kind, action} = last[0] ?? {};
    if (last.length < suggestAfter || kind === undefined || action === undefined || last.some(one => one.action !== action)) return [];
    let rule: Rule;
    // A project whose name could not be told apart in the text.
    try { rule = ruleFrom({kind, action, ...project}); } catch { return []; }
    if (held.some(one => sameRule(one.rule, rule) || (one.state !== 'revoked' && one.rule.kind === kind && one.rule.source_ref === undefined &&
          one.rule.older_than_days === undefined && (one.rule.project === undefined || one.rule.project === rule.project))) ||
        drafts.some(one => sameRule(one.rule, rule)) || refused.includes(JSON.stringify(rule)) || withdrawn(main, scope.namespace, wordsOf(rule))) return [];
    return [{draft_id: sha({criterion_suggested: 1, ...scope, rule}).slice(0, 32), by: 'cortex', text: textOf(rule), rule, hash: hashOf(rule, null),
      replaces: null, proposed_at: null, cases: last.map(one => one.seen)}];
  };
  return CLASS_NAMES.flatMap(kind => {
    const own = answered.filter(one => one.kind === kind);
    const projects = Map.groupBy(own, one => one.project);
    const within = [...projects].flatMap(([project, some]) => usual(some, {project}));
    return within.length > 0 || new Set(own.slice(-suggestAfter).map(one => one.project)).size < 2 ? within : usual(own, {});
  });
}

// Whole, for the steps below. What leaves this file goes through `shownOf`.
function pendingOf(tray: TidyStore, main: Store, scope: Scope): Waiting[] {
  // A yes cut before its end left its draft: the criterion is there.
  const held = new Set(main.criteria(scope).map(one => one.criterion_id));
  const drafts = tray.drafts(scope).filter(one => !held.has(one.draft_id));
  return [...drafts.map(({draft_id, rule, replaces, by, proposed_at}): Waiting => ({draft_id, by, text: textOf(rule), rule, hash: hashOf(rule, replaces),
    replaces, proposed_at, cases: []})), ...suggestions(tray, main, scope, drafts)];
}

const shownOf = (main: Store, scope: Scope, one: Waiting): Pending =>
  withdrawn(main, scope.namespace, wordsOf(one.rule)) ? {...one, text: null, rule: null, hash: null} : one;

// ── What the person sees ───────────────────────────────────────────────────

// `text` and `rule` are null once the project or the source it names is a text that was withdrawn; it does not act either.
export type Seen = Omit<Criterion, 'text' | 'rule' | 'principal' | 'hash'> & {kind: Class; text: string | null; rule: Rule | null; times: number; undone: number;
  uses: Array<Pick<Use, 'proposal_id' | 'at' | 'kept' | 'left' | 'undone'> & {record_ids: string[]}>};
export type Clash = {proposal_id: string; criteria: string[]};
export type Overview = {schema_version: 1; criteria: Seen[]; pending: Pending[]; clashes: Clash[]};

export function clashesOf(tray: TidyStore, main: Store, owner: Scope): Clash[] {
  const scope = scopeFrom(owner);
  const held = usable(main, scope);
  return held.length < 2 ? [] : CLASS_NAMES.flatMap(kind => tray.waiting(main, scope, kind)).flatMap(row => {
    const {criteria, change} = tray.resolution(main, scope, held, row);
    return change === undefined && criteria.length > 1 ? [{proposal_id: row.proposal_id, criteria}] : [];
  });
}

function seenOf(main: Store, scope: Scope): Seen[] {
  const uses = main.criterionUses(scope);
  return main.criteria(scope).map(({principal: _, hash: __, text, rule, ...rest}) => {
    const did = uses.get(rest.criterion_id) ?? [];
    const gone = withdrawn(main, scope.namespace, wordsOf(rule));
    return {...rest, kind: rule.kind, text: gone ? null : text, rule: gone ? null : rule, times: did.length, undone: did.filter(use => use.undone).length,
      uses: did.map(use => ({...use, record_ids: [...(use.kept === null ? [] : [use.kept]), ...use.left]}))};
  });
}

export function overview(tray: TidyStore, main: Store, owner: Scope): Overview {
  const scope = scopeFrom(owner);
  // What was cut between the two files is put right first.
  tray.answers(main, scope);
  return {schema_version: 1, criteria: seenOf(main, scope), pending: pendingOf(tray, main, scope).map(one => shownOf(main, scope, one)),
    clashes: clashesOf(tray, main, scope)};
}

// The notes of what a criterion did, as they are now; null for a use of which something was withdrawn.
export function notesUsed(main: Store, owner: Scope, uses: Seen['uses']): Array<CaseNote[] | null> {
  const {namespace} = scopeFrom(owner);
  return uses.map(use => safely(() => notesOf(main, namespace, use.record_ids, use.kept)) ?? null);
}

// What the criteria resolved since the person last looked, how many proposals wait, and what asks for a decision about a criterion.
export type News = {resolved: Array<{criterion_id: string; approved_at: string; kind: Class; count: number}>; stopped: Seen[]; clashes: Clash[];
  suggested: number; upTo: string};

export function newsOf(tray: TidyStore, main: Store, owner: Scope): News {
  const scope = scopeFrom(owner);
  const {criteria, pending, clashes} = overview(tray, main, scope);
  const since = tray.seen(scope);
  return {resolved: criteria.flatMap(({criterion_id, approved_at, kind, uses}) => {
    const count = uses.filter(use => use.at > since && !use.undone).length;
    return count === 0 ? [] : [{criterion_id, approved_at, kind, count}];
  }), stopped: criteria.filter(one => one.state === 'paused'), clashes, suggested: pending.filter(one => one.text !== null).length,
  upTo: criteria.flatMap(one => one.uses.map(use => use.at)).reduce((last, at) => at > last ? at : last, since)};
}

// ── The steps of the person ────────────────────────────────────────────────

// Writes down a rule for the person to read. It does nothing by itself. The reply repeats to its author what they wrote.
export function draft(tray: TidyStore, main: Store, owner: Scope, rule: unknown, by: Draft['by'], replaces: string | null = null): Waiting {
  const scope = scopeFrom(owner);
  const wanted = ruleFrom(rule);
  const held = main.criteria(scope).filter(one => one.state !== 'revoked');
  if (replaces !== null && !held.some(one => one.criterion_id === replaces)) throw new CortexError('NOT_FOUND');
  if (held.some(one => sameRule(one.rule, wanted))) throw new CortexError('CONFLICT', 'there is a criterion with this very rule');
  const id = tray.addDraft(scope, wanted, by, replaces);
  return pendingOf(tray, main, scope).find(one => one.draft_id === id)!;
}

// One that waits for a yes, and how many of the proposals that wait now it would resolve.
export function showPending(tray: TidyStore, main: Store, owner: Scope, id: string): Pending & {covers: number} {
  const {gone: _, ...found} = waitingFor(tray, main, owner, id);
  return {...shownOf(main, scopeFrom(owner), found), covers: found.covers};
}

// The same whole, for the form that asks: `gone` says that its text cannot be shown.
export function waitingFor(tray: TidyStore, main: Store, owner: Scope, id: string): Waiting & {covers: number; gone: boolean} {
  const scope = scopeFrom(owner);
  const found = pendingOf(tray, main, scope).find(one => one.draft_id === id);
  if (!found) throw new CortexError('NOT_FOUND');
  if (withdrawn(main, scope.namespace, wordsOf(found.rule))) return {...found, covers: 0, gone: true};
  const as: Criterion = {criterion_id: id, principal: scope.principal, text: found.text, rule: found.rule, hash: sealOf(found.text, found.rule), state: 'active',
    via: 'unknown', approved_at: '', changed_at: ''};
  const held = [...usable(main, scope).filter(one => one.criterion_id !== found.replaces), as];
  const covers = tray.waiting(main, scope, found.rule.kind).filter(row => {
    const {criteria, change} = tray.resolution(main, scope, held, row);
    return change !== undefined && criteria.includes(id);
  }).length;
  return {...found, covers, gone: false};
}

export type Approved = {criterion_id: string; already: boolean; resolved: string[]};

// The yes. It is worth for the text whose hash the person was shown, and for no other.
export function approve(tray: TidyStore, main: Store, owner: Scope, id: string, hash: string, door: Exclude<Door, 'direct' | 'unknown'> = 'terminal'): Approved {
  const scope = scopeFrom(owner);
  const done = main.criteria(scope).some(one => one.criterion_id === id);
  if (!done) {
    const found = pendingOf(tray, main, scope).find(one => one.draft_id === id);
    if (!found) throw new CortexError('NOT_FOUND');
    if (found.hash !== hash) throw new CortexError('HASH_MISMATCH');
    if (wordsOf(found.rule).some(name => main.withdrawnBefore(scope.namespace, name, true).length > 0)) {
      throw new CortexError('WITHDRAWN_BEFORE', 'the project or the source that this criterion names is a text that was withdrawn. Nothing was approved');
    }
    main.addCriterion(scope, id, found.rule, door, found.replaces);
  }
  tray.dropDraft(scope, id);
  return {criterion_id: id, already: done, resolved: tray.resolve(main, scope)};
}

// The no. One that Cortex proposed is not proposed again.
export function decline(tray: TidyStore, main: Store, owner: Scope, id: string): void {
  const scope = scopeFrom(owner);
  const found = pendingOf(tray, main, scope).find(one => one.draft_id === id);
  if (!found) throw new CortexError('NOT_FOUND');
  tray.sayNo(scope, found.rule);
  tray.dropDraft(scope, id);
}

// Keeps one that had stopped, as it is.
export function keep(tray: TidyStore, main: Store, owner: Scope, id: string): string[] {
  const scope = scopeFrom(owner);
  main.setCriterion(scope, id, 'active');
  return tray.resolve(main, scope);
}

// From now on it does not act. What it did stays; undoing it is another step (`undo` with its identifier).
export function revoke(_tray: TidyStore, main: Store, owner: Scope, id: string): void {
  main.setCriterion(scopeFrom(owner), id, 'revoked');
}
