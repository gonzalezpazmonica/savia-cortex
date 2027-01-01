// SC-036: the conditions under which a saved note may be used. A note may say where it holds (`scope`, short pairs
// key=value compared by exact equality) and what it may be used for (`use`, a closed list). Whether a note can be used
// here and now is worked out at each question and never stored. Cortex sends nothing anywhere because of a `use`.
//
// This file knows the table and the two values. What a note is and whether it is in force, it asks whoever calls it.
import { existsSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { CortexError } from './errors.ts';

// From the narrowest to the widest. No value is the narrowest one.
export const USES = ['project', 'person', 'shareable'] as const;
export type Use = typeof USES[number];
export type Pairs = Record<string, string>;
export type Validity = {scope?: Pairs; use?: Use};
// What a write says: nothing (kept from the note it replaces), a value, or null (none).
export type Said = {scope?: Pairs | null; use?: Use | null};

export const MAX_PAIRS = 8;
export const KEY = /^[a-z][a-z0-9_]{0,31}$/;
// No space fits, so no sentence does.
export const VALUE = /^[A-Za-z0-9._:-]{1,64}$/;

// What is told, and copied, in the place of a key or a value that is the text of a withdrawn note. It fits no pair that can
// be given or asked, so the condition stays and nothing meets it. A table may hold it: a copy brings it back.
export const HIDDEN = '(hidden)';
// The code, in the detail of an error, of a write refused because a word of its scope is a withdrawn text.
export const WITHDRAWN_WORD = 'SCOPE_WITHDRAWN';
export const HIDDEN_KEY = /^\(hidden( [2-8])?\)$/;
// Whether a word is the text of a withdrawn note.
export type Gone = (word: string) => boolean;
// Every word of the person in the conditions of a note. A `use` is one of a closed list, and none of theirs.
export const words = ({scope}: Validity): string[] => Object.entries(scope ?? {}).flat();
export const hasHidden = (held: Validity) => words(held).some(word => word === HIDDEN || HIDDEN_KEY.test(word));

// The conditions as they may be told. Whoever gives a scope to a reader, a card or a copy takes it through here.
export function unsaid<T extends Validity>(held: T, gone: Gone): T {
  if (!held.scope) return held;
  let keys = 0;
  return {...held, scope: Object.fromEntries(Object.entries(held.scope).map(([key, value]) =>
    [gone(key) ? (keys++ === 0 ? HIDDEN : `(hidden ${keys})`) : key, gone(value) ? HIDDEN : value]))};
}

export const SCHEMA = `
  CREATE TABLE IF NOT EXISTS note_validity (
    namespace TEXT NOT NULL, id TEXT NOT NULL, scope TEXT,
    allowed_use TEXT CHECK (allowed_use IN (${USES.map(use => `'${use}'`).join(',')})),
    PRIMARY KEY(namespace, id), CHECK (scope IS NOT NULL OR allowed_use IS NOT NULL)
  ) STRICT;
`;

// A withdrawn note keeps neither. A replaced one does: it may come back when a union is undone.
export const GUARDS = [`
  CREATE TRIGGER IF NOT EXISTS guard_validity_leaves AFTER INSERT ON departures WHEN NEW.how='withdrawn'
  BEGIN DELETE FROM note_validity WHERE namespace=NEW.namespace AND id=NEW.id; END;
`];

const invalid = () => new CortexError('INVALID_INPUT');

// The pairs in the order of their keys, so that the same scope is always written alike.
// `stored`: of a table or of a copy, where a word may be hidden. What is given or asked may not.
export function pairsFrom(value: unknown, stored = false): Pairs {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw invalid();
  const pairs = Object.entries(value);
  if (pairs.length < 1 || pairs.length > MAX_PAIRS ||
      pairs.some(([key, held]) => !(KEY.test(key) || (stored && HIDDEN_KEY.test(key))) || typeof held !== 'string' ||
        !(VALUE.test(held) || (stored && held === HIDDEN)))) throw invalid();
  return Object.fromEntries(pairs.sort(([a], [b]) => a < b ? -1 : 1)) as Pairs;
}

export function useFrom(value: unknown): Use {
  const use = USES.find(name => name === value);
  if (use === undefined) throw invalid();
  return use;
}

// `scope` and `use` of an input, only those it gives. `nulls`: a correction may take them away.
export function saidFrom(data: Record<string, unknown>, nulls = false): Said {
  return {...(data.scope !== undefined && {scope: nulls && data.scope === null ? null : pairsFrom(data.scope)}),
    ...(data.use !== undefined && {use: nulls && data.use === null ? null : useFrom(data.use)})};
}

export const present = (said: Said): Validity => ({...(said.scope && {scope: said.scope}), ...(said.use && {use: said.use})});

const written = (scope?: Pairs) => scope === undefined ? null : JSON.stringify(scope);
// A hidden word is not known to be any other one: conditions that have it are the same as none.
export const same = (a: Validity, b: Validity) => !hasHidden(a) && !hasHidden(b) && written(a.scope) === written(b.scope) && a.use === b.use;

// What a note that replaces these is left with: what the write says, and of the rest what all of them share. Where they
// differ and nothing is said, nothing is written: the new note would lose a condition of one of them.
export function inherited(before: Validity[], said: Said = {}): Validity {
  const [first = {}, ...others] = before;
  const differ = (said.scope === undefined && others.some(other => written(other.scope) !== written(first.scope))) ||
    (said.use === undefined && others.some(other => other.use !== first.use));
  if (differ) {
    throw new CortexError('CONFLICT', 'SCOPES_DIFFER: the notes to replace do not say the same of where they hold or what ' +
      'they may be used for. Nothing was written. Correct them giving "scope" and "use", or keep them apart');
  }
  return present({scope: said.scope === undefined ? first.scope : said.scope, use: said.use === undefined ? first.use : said.use});
}

// False in a database made before the table.
export function ready(db: DatabaseSync): boolean {
  return db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='note_validity'").get() !== undefined;
}

export function read(db: DatabaseSync, namespace: string, id: string): Validity {
  if (!ready(db)) return {};
  const row = db.prepare('SELECT scope, allowed_use FROM note_validity WHERE namespace=? AND id=?').get(namespace, id);
  if (!row) return {};
  try {
    return {...(row.scope !== null && {scope: pairsFrom(JSON.parse(String(row.scope)), true)}),
      ...(row.allowed_use !== null && {use: useFrom(row.allowed_use)})};
  } catch (error) {
    // A value written from outside is not read as no condition.
    throw new CortexError('UNAVAILABLE', 'VALIDITY_INVALID: a saved scope cannot be read. Run cortex check', error);
  }
}

export function write(db: DatabaseSync, namespace: string, id: string, held: Validity) {
  db.prepare('DELETE FROM note_validity WHERE namespace=? AND id=?').run(namespace, id);
  if (held.scope === undefined && held.use === undefined) return;
  db.prepare('INSERT INTO note_validity VALUES(?,?,?,?)').run(namespace, id, written(held.scope), held.use ?? null);
}

export const any = (db: DatabaseSync, namespace: string) =>
  ready(db) && db.prepare('SELECT 1 FROM note_validity WHERE namespace=? LIMIT 1').get(namespace) !== undefined;

// ── The question ───────────────────────────────────────────────────────────

// Why a note cannot be used. Closed, so that no answer holds a text.
export const REASONS = ['not_found', 'pending', 'withdrawn', 'corrected', 'set_aside', 'not_a_fact', 'condition_not_met',
  'scope_mismatch', 'use_not_allowed', 'review_date_passed'] as const;
export type Reason = typeof REASONS[number];
export type Question = {record_id: string; expected_version: number; scope?: Pairs; project?: string; use: Use};
export type Answer = {schema_version: 1; record_id: string; expected_version: number; usable: boolean; reason: Reason | null};

const MAX_PROJECT_BYTES = 128;

export function questionFrom(data: Record<string, unknown>): Question {
  if (Object.keys(data).some(key => !['namespace', 'record_id', 'expected_version', 'scope', 'project', 'use'].includes(key))) throw invalid();
  const text = (value: unknown, bytes: number) => {
    if (typeof value !== 'string' || !value.trim() || !value.isWellFormed() || value.includes('\0') || Buffer.byteLength(value) > bytes) throw invalid();
    return value;
  };
  const version = data.expected_version;
  if (typeof version !== 'number' || !Number.isSafeInteger(version) || version < 1) throw invalid();
  return {record_id: text(data.record_id, 128), expected_version: version,
    ...(data.scope !== undefined && {scope: pairsFrom(data.scope)}),
    ...(data.project !== undefined && {project: text(data.project, MAX_PROJECT_BYTES)}),
    use: data.use === undefined ? 'project' : useFrom(data.use)};
}

export const answered = ({record_id, expected_version}: Question, reason: Reason | null): Answer =>
  ({schema_version: 1, record_id, expected_version, usable: reason === null, reason});

// What `get` of `cortex read` says of the note, as far as the question needs it.
export type Held = Validity & {status: string; version?: number; project?: string | null; date_warning?: unknown};

// `resting`: whether it would stop being in force if the notes whose date came were not (SC-034). Asked last, and only of
// a note that nothing else refuses.
export function reasonOf(question: Question, note: Held, isIntention: boolean, resting: () => boolean): Reason | null {
  if (note.status === 'not_found' || note.status === 'withdrawn' || note.status === 'set_aside') return note.status;
  if (note.status === 'replaced') return 'corrected';
  if (isIntention) return 'not_a_fact';
  if (note.version !== question.expected_version) return 'corrected';
  if (note.status !== 'current') return 'condition_not_met';
  if (written(note.scope) !== written(question.scope)) return 'scope_mismatch';
  const allowed = note.use ?? 'project';
  // Only for its own project: a note of none is used where none is said.
  if (USES.indexOf(question.use) > USES.indexOf(allowed)) return 'use_not_allowed';
  if (allowed === 'project' && (note.project ?? undefined) !== question.project) return 'use_not_allowed';
  // A date hides nothing from a read, which says it; here the answer is yes or no, and it is not yes.
  if (note.date_warning !== undefined || resting()) return 'review_date_passed';
  return null;
}

// Whether the identifier is that of a text that still waits for a yes. It only reads the file of the proposals: what a
// proposal store does when it is opened writes to it. Not knowing is answered as not waiting: the note cannot be used
// either way. `mark` is that of the last restore of the database: a store of another one, or of before it, says nothing of it.
export function isPending(proposals: string, {principal, namespace}: {principal: string; namespace: string}, id: string,
                          mark: string | undefined): boolean {
  if (!existsSync(proposals)) return false;
  let db: DatabaseSync | undefined;
  try {
    db = new DatabaseSync(proposals, {readOnly: true, timeout: 500});
    if (mark === undefined || db.prepare('SELECT restore_mark FROM binding').get()?.restore_mark !== mark) return false;
    return db.prepare(`SELECT 1 FROM proposals WHERE id=? AND principal=? AND namespace=? AND state='PENDING' AND expires_at>?
      AND operation IN ('observe','correct')`).get(id, principal, namespace, new Date().toISOString()) !== undefined;
  } catch {
    return false;
  } finally {
    db?.close();
  }
}
