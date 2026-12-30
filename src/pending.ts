// What a reader is told of the contradictions that wait in the tidy tray (SC-019, annex A1): which of the notes it is
// given are in one, and the card to answer. The tray is only read. It gives no text, and it says nothing of which holds.
import { lstatSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import type { Scope } from './schema.ts';

// The words of the person, not of a note: they are the same whatever the notes say.
export const NOTICE = {code: 'PENDING_CONTRADICTION', message: 'Hay otra nota que dice otra cosa; está en la bandeja.'} as const;
const BUSY_MS = 500;
// The most cards that one hit names, the oldest first. The published schema admits no more (src/mcp_schema.ts).
export const MAX_NAMED = 50;

export type Waiting = {proposal_id: string; record_ids: string[]};

// Every contradiction of this person that waits, the oldest first, in one read. No tray, no table: none. A tray that is
// there and cannot be read does not stop the answer, and it is said on standard error.
export function waitingContradictions(path: string, {principal, namespace}: Scope): Waiting[] {
  let db: DatabaseSync | undefined;
  try {
    const file = lstatSync(path);
    // The same files that the writer of the tray accepts.
    if (!file.isFile() || (file.mode & 0o077) !== 0) throw new Error();
    db = new DatabaseSync(path, {readOnly: true});
    db.exec(`PRAGMA busy_timeout = ${BUSY_MS}`);
    return db.prepare(`SELECT id, notes FROM tidy_proposals
      WHERE principal=? AND namespace=? AND kind='contradiction' AND state='waiting' ORDER BY rowid`).all(principal, namespace)
      .map(row => ({proposal_id: String(row.id), record_ids: (JSON.parse(String(row.notes)) as Array<[string, number]>).map(([id]) => id)}));
  } catch (error) {
    const {code, message} = error as {code?: string; message?: string};
    if (code !== 'ENOENT' && !message?.startsWith('no such table')) process.stderr.write('{"warning":"CONTRADICTIONS_NOT_CHECKED"}\n');
    return [];
  } finally {
    db?.close();
  }
}
