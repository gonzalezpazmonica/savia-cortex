// SC-032: things with a name. A thing is an identifier without meaning, a class and its names; the first of them is the
// preferred one. Every thing and every name got a yes (src/proposal_store.ts, operation `entity`). «What do I know of
// X» reads the notes in use that hold one of its names as whole words, without capitals or accents. No model decides
// anything here, and nothing is indexed: the notes are read as they are.
import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { CortexError } from './errors.ts';
import * as history from './history.ts';
import * as relevance from './relevance.ts';

export const MAX_NAME_BYTES = 128;
export const MAX_CLASS_BYTES = 32;
// Of one answer. Past either one it says that there is more.
const MAX_NOTES = 50;
const MAX_TEXT_BYTES = 64 * 1024;
const MAX_CANDIDATES = 10;

export const SCHEMA = `
  -- SC-032: a thing with a name. \`merged_into\` is the thing this one was joined to: its row stays, so that its
  -- identifier is history and is never given again.
  CREATE TABLE IF NOT EXISTS entities (
    namespace TEXT NOT NULL, id TEXT NOT NULL, class TEXT NOT NULL, merged_into TEXT, recorded_at TEXT NOT NULL,
    PRIMARY KEY(namespace, id)
  ) STRICT;
  -- \`folded\` is the name as it is looked for: its words, without capitals or accents.
  CREATE TABLE IF NOT EXISTS entity_names (
    namespace TEXT NOT NULL, entity_id TEXT NOT NULL, folded TEXT NOT NULL, name TEXT NOT NULL, recorded_at TEXT NOT NULL,
    PRIMARY KEY(namespace, entity_id, folded)
  ) STRICT;
  -- The notes that a person said are not about a thing.
  CREATE TABLE IF NOT EXISTS entity_exclusions (
    namespace TEXT NOT NULL, entity_id TEXT NOT NULL, record_id TEXT NOT NULL, recorded_at TEXT NOT NULL,
    PRIMARY KEY(namespace, entity_id, record_id)
  ) STRICT;
`;

export const GUARDS = [
  `CREATE TRIGGER IF NOT EXISTS guard_entities_delete BEFORE DELETE ON entities
    BEGIN SELECT RAISE(ABORT, 'impossible change of a thing'); END;`,
  `CREATE TRIGGER IF NOT EXISTS guard_entities_update BEFORE UPDATE ON entities
    WHEN OLD.merged_into IS NOT NULL OR NEW.namespace<>OLD.namespace OR NEW.id<>OLD.id
    BEGIN SELECT RAISE(ABORT, 'impossible change of a thing'); END;`,
];

export const folded = (value: string) => relevance.terms(value).join(' ');

function label(value: unknown, size: number): string {
  if (typeof value !== 'string' || !value.isWellFormed() || /[\p{Cc}\p{Zl}\p{Zp}]/u.test(value) ||
      Buffer.byteLength(value, 'utf8') > size || folded(value) === '') throw new CortexError('INVALID_INPUT');
  return value.trim();
}
export const nameFrom = (value: unknown) => label(value, MAX_NAME_BYTES);

function identifier(value: unknown): string {
  if (typeof value !== 'string' || !/^[\w-]{1,128}$/.test(value)) throw new CortexError('INVALID_INPUT');
  return value;
}

export type Action = 'create' | 'alias' | 'merge';

// What a proposal of operation `entity` asks for, checked and without anything else.
export function payloadFrom(data: Record<string, unknown>): Record<string, unknown> {
  const only = (...keys: string[]) => {
    if (Object.keys(data).some(key => key !== 'action' && key !== 'idempotency_key' && !keys.includes(key))) throw new CortexError('INVALID_INPUT');
  };
  if (data.action === 'create') {
    only('name', 'class', 'suggested_from');
    const count = data.suggested_from;
    if (count !== undefined && !(Number.isSafeInteger(count) && (count as number) > 0)) throw new CortexError('INVALID_INPUT');
    return {operation: 'entity', action: 'create', name: nameFrom(data.name), class: label(data.class, MAX_CLASS_BYTES),
      ...(count !== undefined && {suggested_from: count})};
  }
  if (data.action === 'alias') {
    only('entity_id', 'name');
    return {operation: 'entity', action: 'alias', entity_id: identifier(data.entity_id), name: nameFrom(data.name)};
  }
  if (data.action === 'merge') {
    only('entity_id', 'retired_id');
    const [entity_id, retired_id] = [identifier(data.entity_id), identifier(data.retired_id)];
    if (entity_id === retired_id) throw new CortexError('INVALID_INPUT');
    return {operation: 'entity', action: 'merge', entity_id, retired_id};
  }
  throw new CortexError('INVALID_INPUT');
}

export type Thing = {id: string; class: string; names: string[]; earlier_ids: string[]};

const has = (db: DatabaseSync) => db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='entities'").get() !== undefined;

// The things of a namespace, each with what was joined to it. `gone` says of a text that it was withdrawn: such a name
// or class is not given, and a thing left without names is not there.
export function things(db: DatabaseSync, namespace: string, gone: (text: string) => boolean = () => false): Thing[] {
  if (!has(db)) return [];
  const rows = db.prepare('SELECT id, class, merged_into FROM entities WHERE namespace=? ORDER BY rowid').all(namespace);
  const into = new Map(rows.map(row => [String(row.id), row.merged_into === null ? null : String(row.merged_into)]));
  const survivor = (id: string) => {
    const seen = new Set([id]);
    for (let next = into.get(id); next && !seen.has(next); next = into.get(next)) {
      seen.add(next);
      id = next;
    }
    return id;
  };
  const found = new Map<string, Thing>(rows.filter(row => row.merged_into === null).map(row =>
    [String(row.id), {id: String(row.id), class: gone(String(row.class)) ? '' : String(row.class), names: [], earlier_ids: []}]));
  for (const [id, to] of into) if (to !== null) found.get(survivor(id))?.earlier_ids.push(id);
  const seen = new Set<string>();
  const names = db.prepare('SELECT entity_id, name, folded FROM entity_names WHERE namespace=? ORDER BY rowid').all(namespace)
    .map(row => ({own: String(row.entity_id), id: survivor(String(row.entity_id)), name: String(row.name), folded: String(row.folded)}));
  // Its own names first, so that the preferred one stays the preferred one after a join.
  for (const row of names.toSorted((a, b) => Number(a.own !== a.id) - Number(b.own !== b.id))) {
    const thing = found.get(row.id);
    const key = JSON.stringify([row.id, row.folded]);
    if (!thing || seen.has(key) || gone(row.name)) continue;
    seen.add(key);
    thing.names.push(row.name);
  }
  return [...found.values()].filter(thing => thing.names.length > 0);
}

function live(db: DatabaseSync, namespace: string, id: unknown): Thing {
  const found = things(db, namespace).find(thing => thing.id === id);
  if (!found) throw new CortexError('NOT_FOUND');
  return found;
}

function addName(db: DatabaseSync, namespace: string, id: string, name: string) {
  db.prepare('INSERT OR IGNORE INTO entity_names VALUES(?,?,?,?,?)').run(namespace, id, folded(name), name, new Date().toISOString());
}

// The change of a proposal that got its yes, in the caller's transaction. Gives the thing it is about.
export function apply(db: DatabaseSync, namespace: string, payload: Record<string, unknown>): string {
  const {operation: _, ...data} = payload;
  const asked = payloadFrom(data);
  if (asked.action === 'create') {
    const id = 'e-' + randomUUID();
    db.prepare('INSERT INTO entities VALUES(?,?,?,NULL,?)').run(namespace, id, String(asked.class), new Date().toISOString());
    addName(db, namespace, id, String(asked.name));
    return id;
  }
  const thing = live(db, namespace, asked.entity_id);
  if (asked.action === 'alias') {
    if (!thing.names.some(name => folded(name) === folded(String(asked.name)))) addName(db, namespace, thing.id, String(asked.name));
    return thing.id;
  }
  const retired = live(db, namespace, asked.retired_id);
  db.prepare('UPDATE entities SET merged_into=? WHERE namespace=? AND id=?').run(thing.id, namespace, retired.id);
  return thing.id;
}

// What a person does at once, without a proposal: each one only takes something away, or gives back what they took.
export type Edit = {op: 'forget'; entity_id: string; name: string} | {op: 'exclude' | 'include'; entity_id: string; record_id: string};

export function edit(db: DatabaseSync, namespace: string, asked: Edit) {
  const thing = live(db, namespace, asked.entity_id);
  const members = JSON.stringify([thing.id, ...thing.earlier_ids]);
  if (asked.op === 'forget') {
    const key = folded(asked.name);
    if (!thing.names.some(name => folded(name) === key)) throw new CortexError('NOT_FOUND');
    // A thing without any name could not be asked about again.
    if (thing.names.length === 1) throw new CortexError('CONFLICT');
    db.prepare('DELETE FROM entity_names WHERE namespace=? AND folded=? AND entity_id IN (SELECT value FROM json_each(?))')
      .run(namespace, key, members);
  } else if (asked.op === 'exclude') {
    if (!db.prepare('SELECT 1 FROM records WHERE namespace=? AND id=?').get(namespace, asked.record_id)) throw new CortexError('NOT_FOUND');
    db.prepare('INSERT OR IGNORE INTO entity_exclusions VALUES(?,?,?,?)').run(namespace, thing.id, asked.record_id, new Date().toISOString());
  } else {
    // The note and the ones it corrected, as `about` reads what was said of them.
    const versions = JSON.stringify([asked.record_id, ...history.replacedBy(db, namespace, [asked.record_id])]);
    const {changes} = db.prepare(`DELETE FROM entity_exclusions WHERE namespace=? AND record_id IN (SELECT value FROM json_each(?))
      AND entity_id IN (SELECT value FROM json_each(?))`).run(namespace, versions, members);
    if (changes === 0) throw new CortexError('NOT_FOUND');
  }
}

// ── Reading ────────────────────────────────────────────────────────────────

export type Note = {record_id: string; version: number; source_ref: string; observed_at: string; text: string};
type Candidate = {id: string; name: string; class: string; names: string[]};
export type Answer = {outcome: 'thing' | 'several' | 'unknown'; thing?: Candidate & {earlier_ids?: string[]}; candidates?: Candidate[];
  notes?: Note[]; shared_name_notes?: Note[]; truncated?: boolean};

// Where each of these names is in a text, as [from, to, name] over its words.
function occurrences(words: string[], names: Map<string, string[]>): Array<[number, number, string]> {
  const found: Array<[number, number, string]> = [];
  for (const [name, parts] of names) {
    for (let at = 0; at + parts.length <= words.length; at++) {
      if (parts.every((part, i) => words[at + i] === part)) found.push([at, at + parts.length, name]);
    }
  }
  return found;
}

const candidate = ({id, names, class: kind}: Thing): Candidate => ({id, name: names[0], class: kind, names});

// `notes` are the notes in use of the namespace, the newest first. `asked` is a name or the identifier of a thing.
export function about(db: DatabaseSync, namespace: string, notes: Note[], asked: string, gone: (text: string) => boolean): Answer {
  const all = things(db, namespace, gone);
  const byId = all.find(thing => thing.id === asked || thing.earlier_ids.includes(asked));
  const key = folded(asked);
  const matching = byId ? [byId] : all.filter(thing => thing.names.some(name => folded(name) === key));
  if (matching.length === 0) return {outcome: 'unknown'};
  if (matching.length > 1) return {outcome: 'several', candidates: matching.map(candidate)};
  const [thing] = matching;
  // Every name of every thing: a longer one takes the words of a shorter one inside it.
  const names = new Map<string, string[]>();
  const owners = new Map<string, string[]>();
  for (const one of all) {
    for (const name of one.names.map(folded)) {
      names.set(name, name.split(' '));
      owners.set(name, [...owners.get(name) ?? [], one.id]);
    }
  }
  const excluded = new Map<string, Set<string>>();
  const members = new Map(all.flatMap(one => [one.id, ...one.earlier_ids].map(id => [id, one.id] as const)));
  for (const row of db.prepare('SELECT entity_id, record_id FROM entity_exclusions WHERE namespace=?').all(namespace)) {
    const id = String(row.record_id);
    excluded.set(id, (excluded.get(id) ?? new Set()).add(members.get(String(row.entity_id)) ?? ''));
  }
  const own: Note[] = [], shared: Note[] = [];
  let bytes = 0, truncated = false;
  for (const note of notes) {
    const found = occurrences(relevance.terms(note.text), names);
    const whole = found.filter(([from, to]) => !found.some(([a, b]) => a <= from && b >= to && b - a > to - from));
    const mine = whole.filter(([, , name]) => owners.get(name)!.includes(thing.id));
    if (mine.length === 0) continue;
    // What was said of a note holds for the one that corrected it.
    const not = new Set([note.record_id, ...(excluded.size ? history.replacedBy(db, namespace, [note.record_id]) : [])]
      .flatMap(id => [...excluded.get(id) ?? []]));
    if (not.has(thing.id)) continue;
    const list = mine.some(([, , name]) => owners.get(name)!.every(id => id === thing.id || not.has(id))) ? own : shared;
    bytes += Buffer.byteLength(note.text, 'utf8');
    if (own.length + shared.length === MAX_NOTES || bytes > MAX_TEXT_BYTES && own.length + shared.length > 0) {
      truncated = true;
      break;
    }
    list.push(note);
  }
  return {outcome: 'thing', thing: {...candidate(thing), ...(thing.earlier_ids.length > 0 && {earlier_ids: thing.earlier_ids})},
    notes: own, ...(shared.length > 0 && {shared_name_notes: shared}), truncated};
}

// In how many of these notes each name is, as whole words.
export function countsOf(notes: Note[], asked: string[]): number[] {
  const words = notes.map(note => relevance.terms(note.text));
  return asked.map(name => {
    const names = new Map([[folded(name), relevance.terms(name)]]);
    return words.filter(text => occurrences(text, names).length > 0).length;
  });
}

// Proper names by rule: words in capitals, one after another or joined by «de» or «del», that are in two notes or more
// and are not a name yet. A word that only ever starts a sentence is not taken for a name.
export function candidates(db: DatabaseSync, namespace: string, notes: Note[], gone: (text: string) => boolean):
    Array<{name: string; notes: number}> {
  const known = new Set(things(db, namespace).flatMap(thing => thing.names.map(folded)));
  const common = (word: string) => relevance.queryTerms(word).searched.length === 0;
  const seen = new Map<string, {name: string; inside: boolean}>();
  for (const note of notes) {
    let run: string[] = [], opens = false, start = true;
    const close = () => {
      while (run.length > 0 && (common(run.at(-1)!))) run.pop();
      let first = opens;
      while (run.length > 0 && common(run[0])) { run.shift(); first = false; }
      const name = run.join(' ');
      if (name !== '') {
        const key = folded(name);
        const inside = seen.get(key)?.inside === true || !first || run.length > 1;
        seen.set(key, {name: seen.get(key)?.name ?? name, inside});
      }
      run = [];
    };
    for (const [token] of note.text.normalize('NFC').matchAll(/[\p{L}\p{N}]+|[.!?¡¿:;\n]|[^\s\p{L}\p{N}]/gu)) {
      if (/^\p{Lu}/u.test(token)) {
        if (run.length === 0) opens = start;
        run.push(token);
        start = false;
      } else if (run.length > 0 && (token === 'de' || token === 'del')) {
        run.push(token);
      } else {
        close();
        start = /^[.!?¡¿:;\n]$/.test(token);
      }
    }
    close();
  }
  // Longer than a name may be, it would be refused as a proposal and stop the others.
  const kept = [...seen].filter(([key, {name, inside}]) => inside && !known.has(key) &&
    Buffer.byteLength(name, 'utf8') <= MAX_NAME_BYTES && !gone(name));
  const counts = countsOf(notes, kept.map(([, {name}]) => name));
  const found = kept.map(([key, {name}], i) => ({key, name, notes: counts[i]})).filter(one => one.notes > 1);
  return found.filter(one => !found.some(other => other !== one && other.notes >= one.notes && ` ${other.key} `.includes(` ${one.key} `)))
    .sort((a, b) => b.notes - a.notes || (a.key < b.key ? -1 : 1)).slice(0, MAX_CANDIDATES).map(({name, notes}) => ({name, notes}));
}
