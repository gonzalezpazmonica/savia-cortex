// SC-008 annexes A3 and A5: the texts that a correction replaced, and why each note is no longer current. A replaced
// note stays in `records` as every read of today sees it, without text; what it said is kept here, what replaced it in
// `supersessions`, and why, when and by which door it left in `departures`. No read of records looks at the texts: one
// is given only to who asks for the history of one note, and only a withdrawal erases it.
import type { DatabaseSync } from 'node:sqlite';
import type { Door } from './schema.ts';

// Why a note left. Closed, so that no reason can hold a text.
export const REASON_CODES = ['wrong', 'outdated', 'duplicate', 'private', 'other'] as const;
export type ReasonCode = typeof REASON_CODES[number];
// `replaced` by another note, whose text stays as history, or `withdrawn`, whose text is gone. A note may be first one
// and then the other. A null or `unknown` is what is not stated: the note left before this was kept, or a copy or a
// ledger says only that it left.
export type Departure = {how: 'replaced' | 'withdrawn'; reason_code: ReasonCode | null; via: Door; at: string | null;
  replaced_by: string | null};

export const SCHEMA = `
  CREATE TABLE IF NOT EXISTS superseded_texts (
    namespace TEXT NOT NULL, id TEXT NOT NULL, text TEXT NOT NULL, PRIMARY KEY(namespace, id)
  ) STRICT;
  CREATE INDEX IF NOT EXISTS supersessions_by_new ON supersessions(namespace, new_id);
`;

// SC-006 annex A4. A text becomes history only while its note is in force, once the note that replaces it is written
// down, and that takes it out of `records` in the same step. So a withdrawn note has no history and can get none, and
// a replaced one always has its replacement.
const refuse = "BEGIN SELECT RAISE(ABORT, 'impossible state of a replaced note'); END;";
// Annex A6: the one way back. A replaced note is in force again with the very text it had, once the note that replaced it
// is withdrawn; only then can its link and the reason it left be taken out.
export const COMES_BACK = `EXISTS (SELECT 1 FROM superseded_texts t
  JOIN supersessions s ON s.namespace=t.namespace AND s.old_id=t.id
  JOIN departures d ON d.namespace=s.namespace AND d.id=s.new_id AND d.how='withdrawn'
  WHERE t.namespace=NEW.namespace AND t.id=NEW.id AND t.text=NEW.text)`;
const inForce = (id: string) => `EXISTS (SELECT 1 FROM records WHERE namespace=OLD.namespace AND id=OLD.${id} AND version=1)`;
export const GUARDS = [
  `CREATE TRIGGER IF NOT EXISTS guard_replaced_insert BEFORE INSERT ON superseded_texts
   WHEN NOT EXISTS (SELECT 1 FROM records WHERE namespace=NEW.namespace AND id=NEW.id AND version=1 AND text=NEW.text)
     OR NOT EXISTS (SELECT 1 FROM supersessions WHERE namespace=NEW.namespace AND old_id=NEW.id) ${refuse}`,
  `CREATE TRIGGER IF NOT EXISTS guard_replaced_leaves AFTER INSERT ON superseded_texts BEGIN
     UPDATE records SET version=2, text=NULL, withdrawn_at=(SELECT recorded_at FROM supersessions
       WHERE namespace=NEW.namespace AND old_id=NEW.id) WHERE namespace=NEW.namespace AND id=NEW.id; END;`,
  `CREATE TRIGGER IF NOT EXISTS guard_replaced_update BEFORE UPDATE ON superseded_texts ${refuse}`,
  `CREATE TRIGGER IF NOT EXISTS guard_replacement_insert BEFORE INSERT ON supersessions
   WHEN NEW.old_id=NEW.new_id
     OR NOT EXISTS (SELECT 1 FROM records WHERE namespace=NEW.namespace AND id=NEW.old_id)
     OR NOT EXISTS (SELECT 1 FROM records WHERE namespace=NEW.namespace AND id=NEW.new_id) ${refuse}`,
  `CREATE TRIGGER IF NOT EXISTS guard_replacement_update BEFORE UPDATE OF namespace, old_id, new_id ON supersessions ${refuse}`,
  `CREATE TRIGGER IF NOT EXISTS guard_replacement_delete BEFORE DELETE ON supersessions
   WHEN NOT ${inForce('old_id')} OR EXISTS (SELECT 1 FROM superseded_texts WHERE namespace=OLD.namespace AND id=OLD.old_id) ${refuse}`,
  // Annex A5: only a note that left says why, once for each way of leaving, and it does not change.
  `CREATE TRIGGER IF NOT EXISTS guard_departure_insert BEFORE INSERT ON departures
   WHEN NOT EXISTS (SELECT 1 FROM records WHERE namespace=NEW.namespace AND id=NEW.id AND version<>1)
     OR EXISTS (SELECT 1 FROM departures WHERE namespace=NEW.namespace AND id=NEW.id AND how=NEW.how)
     OR (NEW.how='withdrawn' AND EXISTS (SELECT 1 FROM superseded_texts WHERE namespace=NEW.namespace AND id=NEW.id)) ${refuse}`,
  `CREATE TRIGGER IF NOT EXISTS guard_departure_update BEFORE UPDATE ON departures ${refuse}`,
  `CREATE TRIGGER IF NOT EXISTS guard_departure_delete BEFORE DELETE ON departures WHEN NOT ${inForce('id')} ${refuse}`,
];

// Which note replaced which. `reason` is the free text of a correction made before annex A5; none is written any more.
export type Supersession = {old_id: string; new_id: string; reason: string | null; recorded_at: string;
  reason_code: ReasonCode | null; via: Door};
export type Version = {
  record_id: string; state: 'replaced' | 'current' | 'withdrawn' | 'set_aside'; text: string | null;
  source_ref: string; observed_at: string; recorded_at: string; replaced_by: string | null; replaced_at: string | null;
  kind: string | null; project: string | null; entered_via: string; principal: string | null;
  reason_code: ReasonCode | null; via: Door | null;
};

const exists = (db: DatabaseSync, name: string) =>
  db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?").get(name) !== undefined;

// SC-030: every text that a withdrawal of this namespace can erase, by identifier, and what was withdrawn so far.
export function withdrawable(db: DatabaseSync, namespace: string): {texts: Map<string, string>; withdrawn: Set<string>} {
  const replaced = exists(db, 'superseded_texts') ? ' UNION ALL SELECT id, text FROM superseded_texts WHERE namespace=:ns' : '';
  const texts = db.prepare(`SELECT id, text FROM records WHERE namespace=:ns AND text IS NOT NULL${replaced}`).all({ns: namespace});
  const gone = exists(db, 'departures') ?
    db.prepare("SELECT id FROM departures WHERE namespace=? AND how='withdrawn'").all(namespace) : [];
  return {texts: new Map(texts.map(row => [String(row.id), String(row.text)])), withdrawn: new Set(gone.map(row => String(row.id)))};
}

// The note leaves `records` with this (`guard_replaced_leaves`): what replaced it is written down before.
export function keep(db: DatabaseSync, namespace: string, id: string, text: string) {
  db.prepare('INSERT INTO superseded_texts VALUES(?,?,?)').run(namespace, id, text);
}

export function erase(db: DatabaseSync, namespace: string, id: string) {
  db.prepare('DELETE FROM superseded_texts WHERE namespace=? AND id=?').run(namespace, id);
}

// The text that a correction replaced in this note; undefined when it has none, or it was withdrawn since.
export function textOf(db: DatabaseSync, namespace: string, id: string): string | undefined {
  // A database written before this table, opened read-only.
  if (!exists(db, 'superseded_texts')) return undefined;
  const row = db.prepare('SELECT text FROM superseded_texts WHERE namespace=? AND id=?').get(namespace, id);
  return row === undefined ? undefined : String(row.text);
}

// The notes that these replaced, directly or through others. `back` are those that came back from a union, as the ledger
// says, although this database may still have them as replaced: neither they nor what they replaced are of it any more.
export function replacedBy(db: DatabaseSync, namespace: string, ids: string[], back: Iterable<string> = []): string[] {
  if (ids.length === 0 || !exists(db, 'supersessions')) return [];
  const kept = JSON.stringify([...back]);
  const left = kept === '[]' ? ['', []] as const : [' AND old_id NOT IN (SELECT value FROM json_each(?))', [kept]] as const;
  return db.prepare(`
    WITH RECURSIVE before(id) AS (
      SELECT old_id FROM supersessions WHERE namespace=? AND new_id IN (SELECT value FROM json_each(?))${left[0]}
      UNION
      SELECT s.old_id FROM before b CROSS JOIN supersessions s ON s.namespace=? AND s.new_id=b.id${left[0]}
    ) SELECT id FROM before
  `).all(namespace, JSON.stringify(ids), ...left[1], namespace, ...left[1]).map(row => String(row.id));
}

// Annex A6. A note that replaced two or more, at once or at different times, is a union, and its text may repeat any of
// them. What undoing the unions above a note comes to: `unions` are they and what replaced them later, whose text goes, and
// `back` the other notes that they replaced. A correction below the first union is not undone: withdrawing an old version
// leaves the one in force (annex A3). `spared` is a union that is the only reason for this old version to go: it derives from
// a note that was joined, and whoever joined them has just said yes to the text.
export type Undone = {unions: string[]; back: string[]};
export function unionsOver(db: DatabaseSync, namespace: string, id: string, spared?: string): Undone {
  const undone: Undone = {unions: [], back: []};
  if (!exists(db, 'supersessions')) return undone;
  let at = id;
  for (let by = replacedInto(db, namespace, at); by !== undefined; by = replacedInto(db, namespace, at)) {
    const joined = replacedDirectly(db, namespace, by);
    if (undone.unions.length > 0 || (joined.length > 1 && !(at !== id && by === spared))) {
      // The way up: the note itself, or a union already undone. A later version of it that stays comes back.
      const goes = at === id || undone.unions.includes(at);
      undone.unions.push(by);
      undone.back.push(...joined.filter(old => old !== at || !goes));
    }
    at = by;
  }
  return undone;
}

// Whether this note replaced two or more, at once or at different times.
export function isUnion(db: DatabaseSync, namespace: string, id: string): boolean {
  return replacedDirectly(db, namespace, id).length > 1;
}

// In force again, as it was before it was joined. What replaced it has to be withdrawn already (`COMES_BACK`).
export function comeBack(db: DatabaseSync, namespace: string, id: string, text: string) {
  db.prepare('UPDATE records SET version=1, text=?, withdrawn_at=NULL WHERE namespace=? AND id=?').run(text, namespace, id);
  erase(db, namespace, id);
  db.prepare('DELETE FROM supersessions WHERE namespace=? AND old_id=?').run(namespace, id);
  db.prepare('DELETE FROM departures WHERE namespace=? AND id=?').run(namespace, id);
}

// Why a note left, written after it has left. `at` is null when the date is not known.
export function depart(db: DatabaseSync, namespace: string, id: string, {how, reason_code, via, at}: Omit<Departure, 'replaced_by'>) {
  db.prepare('INSERT INTO departures VALUES(?,?,?,?,?,?)').run(namespace, id, how, reason_code, via, at);
}

export function link(db: DatabaseSync, namespace: string, old: string, by: string, at: string) {
  db.prepare('INSERT INTO supersessions VALUES(?,?,?,NULL,?)').run(namespace, old, by, at);
}

// Whether the note was replaced and not withdrawn since, also when its text did not come in the copy it was restored from.
export function isReplaced(db: DatabaseSync, namespace: string, id: string): boolean {
  if (textOf(db, namespace, id) !== undefined) return true;
  if (!exists(db, 'departures')) return false;
  const ways = db.prepare('SELECT how FROM departures WHERE namespace=? AND id=?').all(namespace, id).map(row => row.how);
  return ways.length === 1 && ways[0] === 'replaced';
}

// These notes and every one they replaced: withdrawing a note withdraws its whole history.
export function withThoseBefore(db: DatabaseSync, namespace: string, ids: Iterable<string>, back?: Iterable<string>): Set<string> {
  const all = [...ids];
  return new Set([...all, ...replacedBy(db, namespace, all, back)]);
}

// How a note left, in order, empty for one in force. `gone` are the notes known as withdrawn although this database may
// still hold their text, with those before them, and `named` those that the ledger names for any reason.
export function departures(db: DatabaseSync, namespace: string, gone: ReadonlySet<string>, named: ReadonlySet<string>) {
  const links = exists(db, 'supersessions') ?
    db.prepare('SELECT new_id, recorded_at FROM supersessions WHERE namespace=? AND old_id=?') : undefined;
  const kept = exists(db, 'departures') ?
    db.prepare('SELECT how, reason_code, via, recorded_at FROM departures WHERE namespace=? AND id=?') : undefined;
  return ({id, version, withdrawn_at}: {id: string; version: number; withdrawn_at: string | null}): Departure[] => {
    const by = links?.get(namespace, id);
    const ways = kept?.all(namespace, id) ?? [];
    const [replaced, withdrawn] = ['replaced', 'withdrawn'].map(how => ways.find(row => row.how === how));
    const text = version !== 1 && textOf(db, namespace, id) !== undefined;
    const why = (row: typeof replaced) => ({reason_code: (row?.reason_code ?? null) as ReasonCode | null, via: (row?.via ?? 'unknown') as Door});
    // Left before its reason was kept: a replaced note without its text was withdrawn after.
    const before = version !== 1 && !text && !replaced && !withdrawn;
    const found: Departure[] = [];
    if (by || replaced || text || (version === 1 && named.has(id) && !gone.has(id))) {
      found.push({how: 'replaced', ...why(replaced), at: (by?.recorded_at ?? replaced?.recorded_at ?? null) as string | null,
        replaced_by: by === undefined ? null : String(by.new_id)});
    }
    if (withdrawn || before || gone.has(id)) {
      found.push({how: 'withdrawn', ...why(withdrawn), at: before ? withdrawn_at : (withdrawn?.recorded_at ?? null) as string | null,
        replaced_by: null});
    }
    return found;
  };
}

// The note at the end of the replacements of this one: itself when nothing replaced it.
export function lastOf(db: DatabaseSync, namespace: string, id: string): string {
  if (!exists(db, 'supersessions')) return id;
  const row = db.prepare(`
    WITH RECURSIVE after(id) AS (
      SELECT new_id FROM supersessions WHERE namespace=? AND old_id=?
      UNION
      SELECT s.new_id FROM after a CROSS JOIN supersessions s ON s.namespace=? AND s.old_id=a.id
    ) SELECT id FROM after WHERE NOT EXISTS (SELECT 1 FROM supersessions WHERE namespace=? AND old_id=after.id)
  `).get(namespace, id, namespace, namespace);
  return row === undefined ? id : String(row.id);
}

// The note that replaced this one.
export function replacedInto(db: DatabaseSync, namespace: string, id: string): string | undefined {
  const row = db.prepare('SELECT new_id FROM supersessions WHERE namespace=? AND old_id=?').get(namespace, id);
  return row === undefined ? undefined : String(row.new_id);
}

// The notes that this one replaced itself, in the order they were named.
export function replacedDirectly(db: DatabaseSync, namespace: string, id: string): string[] {
  if (!exists(db, 'supersessions')) return [];
  return db.prepare('SELECT old_id FROM supersessions WHERE namespace=? AND new_id=? ORDER BY rowid').all(namespace, id)
    .map(row => String(row.old_id));
}

// Every version of the note this one is a version of, oldest first and the last one at the end.
export function chain(db: DatabaseSync, namespace: string, id: string): string[] {
  const last = lastOf(db, namespace, id);
  const before = replacedBy(db, namespace, [last]);
  if (before.length === 0) return [last];
  return [...db.prepare(`SELECT old_id FROM supersessions WHERE namespace=? AND old_id IN (SELECT value FROM json_each(?))
    ORDER BY rowid`).all(namespace, JSON.stringify(before)).map(row => String(row.old_id)), last];
}

// What replaced what, oldest first; with `id`, only the chain of corrections that note belongs to.
export function supersessions(db: DatabaseSync, namespace: string, id?: string): Supersession[] {
  if (!exists(db, 'supersessions')) return [];
  const why = exists(db, 'departures') ? {columns: "d.reason_code, coalesce(d.via, 'unknown') AS via",
    join: "LEFT JOIN departures d ON d.namespace=s.namespace AND d.id=s.old_id AND d.how='replaced'"} :
    {columns: "NULL AS reason_code, 'unknown' AS via", join: ''};
  return db.prepare(`SELECT s.old_id, s.new_id, s.reason, s.recorded_at, ${why.columns} FROM supersessions s ${why.join}
    WHERE s.namespace=?${id === undefined ? '' : ' AND s.old_id IN (SELECT value FROM json_each(?))'} ORDER BY s.rowid`)
    .all(namespace, ...(id === undefined ? [] : [JSON.stringify(chain(db, namespace, id))])).map(row => ({...row})) as Supersession[];
}

// The replaced texts of the namespace that this database holds and `withdrawn` keeps from being given: those of
// these notes and of every note they replaced, oldest first.
export function withheld(db: DatabaseSync, namespace: string, withdrawn: ReadonlySet<string>, back?: Iterable<string>): string[] {
  if (withdrawn.size === 0 || !exists(db, 'superseded_texts')) return [];
  const hidden = withThoseBefore(db, namespace, withdrawn, back);
  return db.prepare(`SELECT s.old_id FROM supersessions s JOIN superseded_texts t ON t.namespace=s.namespace AND t.id=s.old_id
    WHERE s.namespace=? ORDER BY s.rowid`).all(namespace).map(row => String(row.old_id)).filter(id => hidden.has(id));
}

// The versions `from` to `to` of one note, from the oldest to the one in force, and how many there are. `gone` and `named`
// are those of `departures`: the text of a note that is gone is not given although this database still holds it. `aside` are
// the notes set aside (SC-017), in force and without text. `live`
// answers the text a reader is served for a note, and `fields` are the columns of the fields of a note.
export function versions(db: DatabaseSync, namespace: string, id: string, [from, to]: [number, number], gone: ReadonlySet<string>,
    named: ReadonlySet<string>, fields: string, live: (id: string) => string | null,
    aside: ReadonlySet<string> = new Set()): {total: number; versions: Version[]; withheld: string[]} {
  const row = db.prepare(`SELECT id, version, withdrawn_at, source_ref, observed_at, recorded_at, ${fields} FROM records WHERE namespace=? AND id=?`);
  const ids = chain(db, namespace, id);
  if (ids.length === 1 && row.get(namespace, ids[0]) === undefined) return {total: 0, versions: [], withheld: []};
  const left = departures(db, namespace, gone, named);
  const withheld: string[] = [];
  const found = ids.slice(from, to).map((name): Version => {
    const {id: record_id, version, withdrawn_at, ...record} = row.get(namespace, name) as unknown as
      {id: string; version: number; withdrawn_at: string | null} & Pick<Version, 'source_ref' | 'observed_at' | 'recorded_at' | 'kind' |
        'project' | 'entered_via' | 'principal'>;
    const ways = left({id: record_id, version, withdrawn_at});
    const why = ways.at(-1);
    const kept = textOf(db, namespace, name);
    if (kept !== undefined && why?.how === 'withdrawn') withheld.push(name);
    const text = why === undefined ? live(name) : why.how === 'replaced' ? kept ?? null : null;
    const by = ways.find(way => way.how === 'replaced');
    return {record_id, state: why?.how ?? (aside.has(record_id) ? 'set_aside' : 'current'), text, ...record, replaced_by: by?.replaced_by ?? null,
      replaced_at: by?.at ?? null, reason_code: why?.reason_code ?? null, via: why?.via ?? null};
  });
  return {total: ids.length, versions: found, withheld};
}
