// SC-031, docs/specs/SC-031-use-counts.md: how many times each note was delivered and the day of the last time, on this
// machine only. It is used to order, never to hide or delete. The counts are a file of their own in the state directory,
// one per database, so that the MCP server counts without opening the database to write, and no copy carries them.
// Counting and reading them never fail: without the file every note counts zero.
import { chmodSync, existsSync, mkdirSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { ledgerPaths } from './ledger.ts';
import { stateDir } from './marks.ts';

// A read never waits long for another one that is counting: it goes without.
const BUSY_MS = 200;
const TABLE = `CREATE TABLE IF NOT EXISTS note_uses (
  namespace TEXT NOT NULL, record_id TEXT NOT NULL, version INTEGER NOT NULL, times INTEGER NOT NULL, last_day TEXT NOT NULL,
  PRIMARY KEY(namespace, record_id, version)
) STRICT`;

export type Use = {times: number; last_day: string};
type Note = {record_id: string; version: number};

// Named as the mirror of the ledger of the same database is. A database in memory has none.
export function usesPath(database: string): string | undefined {
  const mirror = ledgerPaths(database)[1];
  return mirror === undefined ? undefined : join(stateDir(), 'uses', basename(mirror, '.jsonl') + '.db');
}

function open<T>(file: string, readOnly: boolean, apply: (db: DatabaseSync) => T): T {
  const db = new DatabaseSync(file, {readOnly});
  try {
    db.exec(`PRAGMA busy_timeout = ${BUSY_MS}`);
    return apply(db);
  } finally {
    db.close();
  }
}

// One delivery of each of these notes, on `day`.
export function count(database: string, namespace: string, notes: Note[], day: string): void {
  try {
    const file = usesPath(database);
    if (file === undefined || notes.length === 0) return;
    mkdirSync(dirname(file), {recursive: true, mode: 0o700});
    const fresh = !existsSync(file);
    open(file, false, db => {
      if (fresh) chmodSync(file, 0o600);
      db.exec('BEGIN IMMEDIATE');
      db.exec(TABLE);
      const add = db.prepare(`INSERT INTO note_uses VALUES(?,?,?,1,?) ON CONFLICT DO UPDATE SET times=times+1,
        last_day=max(last_day, excluded.last_day)`);
      for (const {record_id, version} of notes) add.run(namespace, record_id, version, day);
      db.exec('COMMIT');
    });
  } catch { /* what was read was given: a count that cannot be written is not an error of the read */ }
}

// The counts of the notes of a namespace, by identifier. Only a note at version 1 has its text, so only those count.
export function read(database: string, namespace: string): Map<string, Use> {
  try {
    const file = usesPath(database);
    if (file === undefined || !existsSync(file)) return new Map();
    return open(file, true, db => new Map(db.prepare('SELECT record_id, times, last_day FROM note_uses WHERE namespace=? AND version=1')
      .all(namespace).map(row => [String(row.record_id), {times: Number(row.times), last_day: String(row.last_day)}])));
  } catch {
    return new Map();
  }
}

// Sets to zero the counts of these notes of a namespace, or of all of it. Gives how many there were; this one does fail.
export function forget(database: string, namespace: string, ids?: string[]): number {
  const file = usesPath(database);
  if (file === undefined || !existsSync(file)) return 0;
  return open(file, false, db => {
    db.exec('PRAGMA secure_delete = ON');
    return Number(db.prepare(`DELETE FROM note_uses WHERE namespace=:ns
      AND (:ids IS NULL OR record_id IN (SELECT value FROM json_each(:ids)))`)
      .run({ns: namespace, ids: ids === undefined ? null : JSON.stringify(ids)}).changes);
  });
}

// The counts of withdrawn notes. It never fails and waits only as long as a count does: what cannot be done is left for
// `forgetWithdrawn`. The transaction that withdraws calls it just before its commit, on a connection of its own, so that
// nothing that happens to this file (damaged, held by another process) can undo or delay the withdrawal.
export function forgetGone(database: string, gone: Array<{namespace: string; id: string}>): void {
  for (const [namespace, notes] of Map.groupBy(gone, note => note.namespace)) {
    try { forget(database, namespace, notes.map(note => note.id)); } catch { /* the next open for writing tries again */ }
  }
}

// The counts left of notes that the database says were withdrawn.
export function forgetWithdrawn(db: DatabaseSync, database: string): void {
  try {
    const file = usesPath(database);
    if (file === undefined || !existsSync(file)) return;
    const left = open(file, true, uses => uses.prepare('SELECT namespace, record_id AS id FROM note_uses').all()) as
      Array<{namespace: string; id: string}>;
    const withdrawn = db.prepare("SELECT 1 FROM departures WHERE namespace=? AND id=? AND how='withdrawn'");
    forgetGone(database, left.filter(note => withdrawn.get(note.namespace, note.id)));
  } catch { /* the next one tries again; no read names a withdrawn note meanwhile */ }
}

// The notes that a reply gives to who asked, once each: the hits of search and find, the records of get and list, the notes
// of a start and the note in force of a history, also inside a read of several steps and over MCP, the notes whose text
// the `due` step and the section of a start give, and the notes of a work context. A claim is not a note, and a reference to one (support, same origin) is not a delivery. Nor is what is not in
// force: a withdrawn or replaced note named by `get`, or an old version of a history.
export function delivered(reply: unknown): Note[] {
  type Named = {record_id?: string; id?: string; version?: number; kind?: string; status?: string; state?: string; validity?: string};
  const inForce = (note: Named) => ['current', 'condition_not_met'].includes(String(note.status ?? note.state)) || note.validity === 'vigente';
  // What asks for attention gives a note when it carries its text; a claim has none of a note.
  const told = (items: Array<Named & {untrusted_text?: string}> = []) => items.filter(item => item.record_id && item.untrusted_text);
  const ofStep = (step: any): Named[] => step.op === 'search' || step.op === 'find' ? step.hits :
    step.op === 'get' ? step.records.filter(inForce) : step.op === 'list' ? step.records :
    step.op === 'due' ? told(step.items) :
    step.op === 'start' ? [...step.notes, ...told(step.attention?.items)] : step.op === 'history' ? step.versions.filter(inForce) : [];
  const {hits = [], steps = [], notes = [], objections = [], pending = [], versions = [], record, ...one} = reply as Record<string, any>;
  const found: Named[] = [...hits, ...steps.flatMap(ofStep), ...notes, ...objections,
    ...(Array.isArray(pending) ? pending.filter((item: Named) => item.kind !== 'claim') : []), ...versions.filter(inForce),
    ...(record ? [record] : []), ...(one.record_id && inForce(one) ? [one as Named] : [])];
  return [...new Map(found.map(note => {
    const record_id = String(note.record_id ?? note.id);
    return [record_id, {record_id, version: note.version ?? 1}];
  })).values()];
}
