// SC-008 annex A3: the texts that a correction replaced. A corrected note stays in `records` as every read of
// today sees it, without text; what it said is kept here, and what replaced it in `supersessions`. No read of
// records looks at this table: a text of it is given only to who asks for the history of one note, and only a
// withdrawal erases it.
import type { DatabaseSync } from 'node:sqlite';

export const SCHEMA = `
  CREATE TABLE IF NOT EXISTS superseded_texts (
    namespace TEXT NOT NULL, id TEXT NOT NULL, text TEXT NOT NULL, PRIMARY KEY(namespace, id)
  ) STRICT;
  CREATE INDEX IF NOT EXISTS supersessions_by_new ON supersessions(namespace, new_id);
`;

// SC-006 annex A4. Writing down that a note was replaced is what replaces it: if it is in force, its text goes to the
// history and it leaves `records` in the same statement. A withdrawn note is linked without history, and can get none.
// So a note linked as replaced is never in force, and a text in the history always has its replacement.
const refuse = "BEGIN SELECT RAISE(ABORT, 'impossible state of a replaced note'); END;";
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
     OR NOT EXISTS (SELECT 1 FROM records WHERE namespace=NEW.namespace AND id=NEW.new_id)
     OR EXISTS (SELECT 1 FROM supersessions WHERE namespace=NEW.namespace AND old_id=NEW.old_id)
     OR EXISTS (SELECT 1 FROM supersessions WHERE rowid=NEW.rowid) ${refuse}`,
  `CREATE TRIGGER IF NOT EXISTS guard_replacement_takes AFTER INSERT ON supersessions BEGIN
     INSERT INTO superseded_texts(namespace,id,text)
       SELECT namespace, id, text FROM records WHERE namespace=NEW.namespace AND id=NEW.old_id AND version=1; END;`,
  `CREATE TRIGGER IF NOT EXISTS guard_replacement_update BEFORE UPDATE OF namespace, old_id, new_id ON supersessions ${refuse}`,
  `CREATE TRIGGER IF NOT EXISTS guard_replacement_moved BEFORE UPDATE ON supersessions WHEN NEW.rowid<>OLD.rowid ${refuse}`,
  `CREATE TRIGGER IF NOT EXISTS guard_replacement_delete BEFORE DELETE ON supersessions ${refuse}`,
];

// Which note replaced which, and why. It never holds the text of either.
export type Supersession = {old_id: string; new_id: string; reason: string | null; recorded_at: string};
export type Version = {
  record_id: string; state: 'replaced' | 'current' | 'withdrawn'; text: string | null;
  source_ref: string; observed_at: string; recorded_at: string; replaced_by: string | null; replaced_at: string | null;
  kind: string | null; project: string | null; entered_via: string; principal: string | null;
};

const exists = (db: DatabaseSync, name: string) =>
  db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?").get(name) !== undefined;

// Linking already kept it (`guard_replacement_takes`): this states it where the note is replaced, and writes only
// what is not there.
export function keep(db: DatabaseSync, namespace: string, id: string, text: string) {
  db.prepare(`INSERT INTO superseded_texts SELECT ?,?,?
    WHERE NOT EXISTS (SELECT 1 FROM superseded_texts WHERE namespace=? AND id=?)`).run(namespace, id, text, namespace, id);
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

// The notes that these replaced, directly or through others.
export function replacedBy(db: DatabaseSync, namespace: string, ids: string[]): string[] {
  if (ids.length === 0 || !exists(db, 'supersessions')) return [];
  return db.prepare(`
    WITH RECURSIVE before(id) AS (
      SELECT old_id FROM supersessions WHERE namespace=? AND new_id IN (SELECT value FROM json_each(?))
      UNION
      SELECT s.old_id FROM before b CROSS JOIN supersessions s ON s.namespace=? AND s.new_id=b.id
    ) SELECT id FROM before
  `).all(namespace, JSON.stringify(ids), namespace).map(row => String(row.id));
}

// What replaced what, oldest first; with `id`, only the chain of corrections that note belongs to.
export function supersessions(db: DatabaseSync, namespace: string, id?: string): Supersession[] {
  if (!exists(db, 'supersessions')) return [];
  const all = db.prepare('SELECT old_id, new_id, reason, recorded_at FROM supersessions WHERE namespace=? ORDER BY rowid')
    .all(namespace).map(row => ({...row})) as Supersession[];
  if (id === undefined) return all;
  const chain = new Set([id]);
  for (let size = 0; size !== chain.size;) {
    size = chain.size;
    for (const {old_id, new_id} of all) if (chain.has(old_id) || chain.has(new_id)) chain.add(old_id).add(new_id);
  }
  return all.filter(row => chain.has(row.old_id));
}

// The replaced texts of the namespace that this database holds and `withdrawn` keeps from being given: those of
// these notes and of every note they replaced, oldest first.
export function withheld(db: DatabaseSync, namespace: string, withdrawn: ReadonlySet<string>): string[] {
  if (withdrawn.size === 0 || !exists(db, 'superseded_texts')) return [];
  const hidden = new Set([...withdrawn, ...replacedBy(db, namespace, [...withdrawn])]);
  return db.prepare(`SELECT s.old_id FROM supersessions s JOIN superseded_texts t ON t.namespace=s.namespace AND t.id=s.old_id
    WHERE s.namespace=? ORDER BY s.rowid`).all(namespace).map(row => String(row.old_id)).filter(id => hidden.has(id));
}

// The versions of one note, from the oldest to the one in force. `withdrawn` are the notes whose text is not to
// be given although this database still holds it: neither is the text of any note they replaced. `live` answers
// the text a reader is served for a note, and `fields` are the columns of the fields of a note.
export function versions(db: DatabaseSync, namespace: string, id: string, withdrawn: ReadonlySet<string>,
    fields: string, live: (id: string) => string | null): {versions: Version[]; withheld: string[]} {
  const steps = supersessions(db, namespace, id);
  const next = new Map(steps.map(step => [step.old_id, step]));
  const last = [...new Set(steps.map(step => step.new_id))].filter(name => !next.has(name));
  const hidden = new Set([...withdrawn, ...replacedBy(db, namespace, [...withdrawn])]);
  const row = db.prepare(`SELECT source_ref, observed_at, recorded_at, ${fields} FROM records WHERE namespace=? AND id=?`);
  const found: Version[] = [];
  const withheld: string[] = [];
  for (const name of steps.length === 0 ? [id] : [...next.keys(), ...last]) {
    const record = row.get(namespace, name) as Omit<Version, 'record_id' | 'state' | 'text' | 'replaced_by' | 'replaced_at'> | undefined;
    if (!record) continue;
    const kept = textOf(db, namespace, name);
    if (kept !== undefined && hidden.has(name)) withheld.push(name);
    const text = kept === undefined ? live(name) : hidden.has(name) ? null : kept;
    found.push({record_id: name, state: text === null ? 'withdrawn' : kept === undefined ? 'current' : 'replaced', text,
      ...record,
      replaced_by: next.get(name)?.new_id ?? null, replaced_at: next.get(name)?.recorded_at ?? null});
  }
  return {versions: found, withheld};
}
