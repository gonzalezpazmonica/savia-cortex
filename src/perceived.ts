// SC-030: what a sentence proposed from a text does when a note that holds it is withdrawn (SC-031 and SC-019 keep no
// text; a proposal does, while it waits). A withdrawal has the text in its hands and does not know where the proposals
// are, so `cortex perceive` writes that down in the state directory, one file per database. The withdrawal looks there
// and ends the proposals that say what goes. Only identifiers, namespaces and times are written, never a text. Whoever
// writes this record holds the database for writing (a withdrawal is a write of it), so two never write it at once.
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { ledgerPaths } from './ledger.ts';
import { stateDir } from './marks.ts';

const BUSY_MS = 200;
// The keys of `cortex perceive` (src/perceive.ts).
const PERCEIVED = "state='PENDING' AND substr(idempotency_key, 1, 9)='perceive:'";

// `unsure`: by namespace, when a note was withdrawn and a store could not be read to tell which proposals said it.
// `latest`: when the last proposal from a text was made. `after`: by namespace, the proposals made after that withdrawal,
// which the time alone does not tell when a clock was ahead or behind.
type Registry = {stores: string[]; gone: string[]; unsure?: Record<string, string>; after?: Record<string, string[]>;
  latest?: string};

function registryPath(database: string): string | undefined {
  const mirror = ledgerPaths(database)[1];
  return mirror === undefined ? undefined : join(stateDir(), 'perceived', basename(mirror, '.jsonl') + '.json');
}

function registry(file: string): Registry {
  if (!existsSync(file)) return {stores: [], gone: []};
  const held = JSON.parse(readFileSync(file, 'utf8')) as Registry;
  if (!Array.isArray(held?.stores) || !Array.isArray(held.gone)) throw new Error('not the record of the stores');
  return held;
}

function write(file: string, held: Registry): void {
  mkdirSync(dirname(file), {recursive: true, mode: 0o700});
  writeFileSync(`${file}.${process.pid}`, JSON.stringify(held), {mode: 0o600});
  renameSync(`${file}.${process.pid}`, file);
  chmodSync(file, 0o600);
}

// Before anything is proposed. It fails, and nothing leaves, if it cannot be written down.
export function rememberStore(database: string, proposals: string): void {
  const file = registryPath(database);
  if (file === undefined) return;
  const held = registry(file);
  if (!held.stores.includes(proposals)) write(file, {...held, stores: [...held.stores, proposals]});
}

// So that a clock set back does not leave a proposal after the withdrawal that came later.
export function rememberProposed(database: string, at: string, namespace: string, id: string): void {
  const file = registryPath(database);
  if (file === undefined) return;
  const held = registry(file);
  const after = held.unsure?.[namespace] === undefined ? held.after :
    {...held.after, [namespace]: [...held.after?.[namespace] ?? [], id]};
  const latest = held.latest === undefined || at > held.latest ? at : held.latest;
  if (latest !== held.latest || after !== held.after) write(file, {...held, latest, after});
}

// Ends the proposals of these identifiers that still wait, without their text.
export function endProposals(db: DatabaseSync, ids: string[], at: string): void {
  if (ids.length === 0) return;
  db.prepare(`UPDATE proposals SET state='FAILED', failure_code='SOURCE_WITHDRAWN', payload=NULL, decided_at=?
    WHERE ${PERCEIVED} AND id IN (SELECT value FROM json_each(?))`).run(at, JSON.stringify(ids));
}

// Ends the proposals of a store that say, or may say, what was withdrawn from the database. When what was withdrawn
// cannot be told, all that was proposed from a text ends: proposing the file again brings it back.
export function endWithdrawn(db: DatabaseSync, database: string, at: string): void {
  let held: Registry;
  try {
    const file = registryPath(database);
    if (file === undefined) return;
    held = registry(file);
  } catch {
    db.prepare(`UPDATE proposals SET state='FAILED', failure_code='SOURCE_WITHDRAWN', payload=NULL, decided_at=?
      WHERE ${PERCEIVED}`).run(at);
    return;
  }
  endProposals(db, held.gone, at);
  for (const [namespace, since] of Object.entries(held.unsure ?? {})) {
    db.prepare(`UPDATE proposals SET state='FAILED', failure_code='SOURCE_WITHDRAWN', payload=NULL, decided_at=?
      WHERE ${PERCEIVED} AND namespace=? AND proposed_at<=? AND id NOT IN (SELECT value FROM json_each(?))`)
      .run(at, namespace, since, JSON.stringify(held.after?.[namespace] ?? []));
  }
}

// `lost` says of a text of a namespace whether it says what is being withdrawn. It never fails: the withdrawal stands
// whatever happens here. The identifiers are written down first, so that a store that is busy now, as the one of a yes
// that is being applied is, drops them the next time it is opened; of one that cannot even be read, the namespace is.
export function forgetProposed(database: string, lost: Array<{namespace: string; held: (text: string) => boolean}>): void {
  try {
    const file = registryPath(database);
    if (file === undefined || lost.length === 0 || !existsSync(file)) return;
    const known = registry(file);
    // Each step on its own: what fails in one does not keep the next from being done.
    const keep = () => { try { write(file, known); } catch { /* the stores are still written in */ } };
    for (const store of known.stores.filter(path => existsSync(path))) {
      let ids: string[];
      try {
        const reader = new DatabaseSync(store, {readOnly: true});
        try {
          reader.exec(`PRAGMA busy_timeout = ${BUSY_MS}`);
          ids = lost.flatMap(({namespace, held}) => reader.prepare(`SELECT id, payload FROM proposals WHERE namespace=? AND ${PERCEIVED}`)
            .all(namespace).filter(row => held(String((JSON.parse(String(row.payload)) as {text: unknown}).text))).map(row => String(row.id)));
        } finally { reader.close(); }
      } catch {
        const now = new Date().toISOString();
        const at = known.latest !== undefined && known.latest > now ? known.latest : now;
        known.unsure = {...known.unsure, ...Object.fromEntries(lost.map(({namespace}) => [namespace, at]))};
        for (const {namespace} of lost) delete known.after?.[namespace];
        keep();
        continue;
      }
      if (ids.length === 0) continue;
      known.gone = [...new Set([...known.gone, ...ids])];
      keep();
      try {
        const db = new DatabaseSync(store);
        try {
          db.exec(`PRAGMA busy_timeout = ${BUSY_MS}`);
          db.exec('PRAGMA secure_delete = ON');
          endProposals(db, ids, new Date().toISOString());
        } finally { db.close(); }
      } catch { /* what was written down is dropped the next time the store is opened */ }
    }
  } catch { /* nothing here may stop or delay a withdrawal */ }
}
