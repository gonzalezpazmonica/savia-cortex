// SC-025, docs/contracts/sources-v0.md: the registry of sources. A source is a space, a domain and a resource; each
// revision of it keeps the hash of the content that was read, and links to the notes that came out of it. The document
// stays where it is: the resource is an opaque text that nothing here opens, follows or repeats in an error.
import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { CortexError } from './errors.ts';
import { keyError } from './ledger.ts';
import { keyedHash, readKeyring } from './marks.ts';
import { bounded, type Dict, integer, object, type Scope, sha, SOURCE_STATES, type Target, targetsFrom, timestamp } from './schema.ts';
import type { Store } from './store.ts';

// Which note is current, as `currentNotes` of src/reads.ts says it: a condition over a `records` row.
type Current = {sql: string; bind: string[]};

export type SourceWrite = {
  operation: 'source_register' | 'source_link';
  key: string;
  // What the receipt keeps a hash of. It never holds the hash of the content: see `replayed`.
  payload: unknown;
  apply: (db: DatabaseSync, namespace: string, current: Current) => object;
  replayed: (db: DatabaseSync, namespace: string, receipt: object) => void;
};

type State = typeof SOURCE_STATES[number];
type Revision = {revision: number; content_hash: string | null; erased: number; content_date: string | null;
  allowed_scope: string | null; state: State; recorded_at: string};
type Content = {domain: string; resource: string; hash: string | null; state: State;
  content_date: string | null; allowed_scope: string | null};

const MAX_DOMAIN_BYTES = 128;
const MAX_RESOURCE_BYTES = 2048;
const MAX_LIST = 100;

const only = (data: Dict, keys: string[]) => {
  if (Object.keys(data).some(key => key !== 'namespace' && !keys.includes(key))) throw new CortexError('INVALID_INPUT');
};
const revisionNumber = (value: unknown) => integer(value, 1, Number.MAX_SAFE_INTEGER);
const hasSources = (db: DatabaseSync) =>
  db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='source_notes'").get() !== undefined;
const latest = (db: DatabaseSync, namespace: string, id: string) => db.prepare(`SELECT revision, content_hash, erased,
  content_date, allowed_scope, state, recorded_at FROM source_revisions WHERE namespace=? AND source_id=?
  ORDER BY revision DESC LIMIT 1`).get(namespace, id) as Revision | undefined;

// The form in which a content is kept in this space: the hash itself, or the keyed form that a withdrawal left of that
// very content, so that it does not come back in plain. Where hashes were keyed or erased and there is no key to
// compare with, it fails, as a write of text does (SC-014 rule 6).
function keptForm(db: DatabaseSync, namespace: string, hash: string): string {
  const keyed = db.prepare("SELECT DISTINCT content_hash FROM source_revisions WHERE namespace=? AND content_hash LIKE 'h:%'")
    .all(namespace).map(row => String(row.content_hash));
  if (keyed.length === 0 && !db.prepare('SELECT 1 FROM source_revisions WHERE namespace=? AND erased=1 LIMIT 1').get(namespace)) return hash;
  const ring = readKeyring();
  if (ring.status === 'absent') throw keyError('WITHDRAWAL_KEY_MISSING');
  if (ring.status === 'unreadable') throw keyError('WITHDRAWAL_KEY_UNREADABLE');
  for (const keyId of new Set(keyed.map(value => value.split(':')[1]))) {
    const key = ring.keys.get(keyId);
    if (key === undefined) throw keyError('WITHDRAWAL_KEY_CHANGED');
    const form = keyedHash(keyId, key, sha([namespace, hash]));
    if (keyed.includes(form)) return form;
  }
  return hash;
}

// SC-014, in the transaction that erases notes: the hash of every revision one of them came from, and of every revision
// of the space with that same content, takes the keyed form. Without a key it is taken out: a withdrawal is never held
// back for want of one, and `entry` of src/ledger.ts has already said that no mark was left.
export function forgetWithdrawnSources(db: DatabaseSync, erased: Array<{namespace: string; id: string}>): void {
  if (erased.length === 0 || !hasSources(db)) return;
  const ring = readKeyring();
  const find = db.prepare(`SELECT DISTINCT r.content_hash AS hash FROM source_notes AS n
    JOIN source_revisions AS r USING(namespace, source_id, revision)
    WHERE n.namespace=? AND n.record_id IN (SELECT value FROM json_each(?)) AND r.content_hash NOT LIKE 'h:%'`);
  const update = db.prepare('UPDATE source_revisions SET content_hash=?, erased=? WHERE namespace=? AND content_hash=?');
  for (const namespace of new Set(erased.map(entry => entry.namespace))) {
    const ids = erased.filter(entry => entry.namespace === namespace).map(entry => entry.id);
    for (const {hash} of find.all(namespace, JSON.stringify(ids))) {
      const form = ring.status === 'ok' ? keyedHash(ring.current, ring.keys.get(ring.current)!, sha([namespace, hash])) : null;
      update.run(form, form === null ? 1 : 0, namespace, String(hash));
    }
  }
}

function register({domain, resource, hash, state, content_date, allowed_scope}: Content, key: string): SourceWrite {
  return {
    operation: 'source_register', key,
    payload: [domain, resource, state, content_date, allowed_scope, hash !== null],
    apply(db, namespace) {
      const at = new Date().toISOString();
      let id = db.prepare('SELECT id FROM sources WHERE namespace=? AND domain=? AND resource=?')
        .get(namespace, domain, resource)?.id as string | undefined;
      if (id === undefined) {
        id = randomUUID();
        db.prepare('INSERT INTO sources VALUES(?,?,?,?,?)').run(namespace, id, domain, resource, at);
      }
      const form = hash === null ? null : keptForm(db, namespace, hash);
      const held = latest(db, namespace, id);
      // Content that is not known is the same only as content that was never known, said in the same state.
      const same = held !== undefined && held.content_hash === form && (form !== null || (!held.erased && held.state === state));
      if (!same) {
        const revision = (held?.revision ?? 0) + 1;
        db.prepare('INSERT INTO source_revisions VALUES(?,?,?,?,0,?,?,?,?)')
          .run(namespace, id, revision, form, content_date, allowed_scope, state, at);
        return {source_id: id, revision, new_revision: true, updated: []};
      }
      // The same content: what is said of it now stands, and what is not said stays as it was.
      const now = {content_date: content_date ?? held.content_date, allowed_scope: allowed_scope ?? held.allowed_scope, state};
      const updated = (['content_date', 'allowed_scope', 'state'] as const).filter(name => now[name] !== held[name]);
      db.prepare('UPDATE source_revisions SET content_date=?, allowed_scope=?, state=? WHERE namespace=? AND source_id=? AND revision=?')
        .run(now.content_date, now.allowed_scope, now.state, namespace, id, held.revision);
      return {source_id: id, revision: held.revision, new_revision: false, updated};
    },
    // The receipt has no hash of the content, which a withdrawal would have to find and key: a repeated command
    // is compared with the revision it answered with.
    replayed(db, namespace, receipt) {
      if (hash === null) return;
      const {source_id, revision} = receipt as {source_id: string; revision: number};
      const held = db.prepare('SELECT content_hash FROM source_revisions WHERE namespace=? AND source_id=? AND revision=?')
        .get(namespace, source_id, revision);
      if (held?.content_hash !== keptForm(db, namespace, hash)) throw new CortexError('CONFLICT');
    },
  };
}

function link(source: string, revision: number, targets: Target[], key: string): SourceWrite {
  return {
    operation: 'source_link', key,
    payload: [source, revision, targets],
    apply(db, namespace, current) {
      if (!db.prepare('SELECT 1 FROM source_revisions WHERE namespace=? AND source_id=? AND revision=?')
        .get(namespace, source, revision)) throw new CortexError('NOT_FOUND');
      const held = db.prepare('SELECT version FROM records WHERE namespace=? AND id=?');
      const inForce = db.prepare(`SELECT 1 FROM records WHERE namespace=? AND id=? AND ${current.sql}`);
      const insert = db.prepare('INSERT OR IGNORE INTO source_notes VALUES(?,?,?,?,?)');
      let linked = 0;
      for (const {record_id, expected_version} of targets) {
        const note = held.get(namespace, record_id);
        if (!note) throw new CortexError('NOT_FOUND');
        if (note.version !== expected_version) throw new CortexError('STALE_VERSION');
        if (!inForce.get(namespace, record_id, ...current.bind)) throw new CortexError('ALREADY_REVOKED');
        linked += Number(insert.run(namespace, source, revision, record_id, expected_version).changes);
      }
      return {source_id: source, revision, linked};
    },
    replayed() {},
  };
}

// The input of `register` or `link`, checked whole before anything is opened.
export function parseSourceWrite(operation: 'register' | 'link', input: unknown): SourceWrite {
  const data = object(input);
  if (operation === 'link') {
    only(data, ['source_id', 'revision', 'notes', 'idempotency_key']);
    return link(bounded(data.source_id, 128), revisionNumber(data.revision), targetsFrom(data.notes),
      bounded(data.idempotency_key, 256));
  }
  only(data, ['domain', 'resource', 'content_sha256', 'content_date', 'allowed_scope', 'state', 'idempotency_key']);
  const state = SOURCE_STATES.find(name => name === data.state);
  const hash = data.content_sha256 === undefined ? null : bounded(data.content_sha256, 64);
  // What was received was read, and what gave no access was not.
  if (state === undefined || (hash !== null && !/^[0-9a-f]{64}$/.test(hash)) ||
      (state === 'received' && hash === null) || (state === 'no_access' && hash !== null)) throw new CortexError('INVALID_INPUT');
  return register({
    domain: bounded(data.domain, MAX_DOMAIN_BYTES), resource: bounded(data.resource, MAX_RESOURCE_BYTES), hash, state,
    content_date: data.content_date === undefined ? null : timestamp(data.content_date),
    allowed_scope: data.allowed_scope === undefined ? null : bounded(data.allowed_scope, MAX_DOMAIN_BYTES),
  }, bounded(data.idempotency_key, 256));
}

type ReadRules = {namespace: string; current: () => Current; gone: () => Set<string>};

// `list` and `show`, of one snapshot. Only notes in force are named or counted.
export function readSources(db: DatabaseSync, data: Dict, {namespace, current, gone}: ReadRules): object {
  if (data.op !== 'list' && data.op !== 'show') throw new CortexError('INVALID_INPUT');
  only(data, data.op === 'list' ? ['op', 'limit', 'after'] :
    data.source_id === undefined ? ['op', 'domain', 'resource'] : ['op', 'source_id']);
  db.exec('BEGIN');
  try {
    // A database written before the registry has no sources.
    const there = hasSources(db);
    const rule = current();
    // Each note in force of a source, with the last revision it is linked to.
    const notesOf = (id: string) => db.prepare(`SELECT record_id, max(version) AS version, max(revision) AS revision
      FROM source_notes WHERE namespace=? AND source_id=?
      AND EXISTS (SELECT 1 FROM records WHERE namespace=? AND id=source_notes.record_id AND ${rule.sql})
      GROUP BY record_id ORDER BY min(rowid)`).all(namespace, id, namespace, ...rule.bind) as
      Array<{record_id: string; version: number; revision: number}>;
    if (data.op === 'list') {
      const limit = data.limit === undefined ? MAX_LIST : integer(data.limit, 1, MAX_LIST);
      let from = 0;
      if (data.after !== undefined) {
        const after = bounded(data.after, 128);
        const row = there ? db.prepare('SELECT rowid AS at FROM sources WHERE namespace=? AND id=?').get(namespace, after) : undefined;
        if (!row) throw new CortexError('NOT_FOUND');
        from = Number(row.at);
      }
      const rows = there ? db.prepare(`SELECT id, domain, resource FROM sources WHERE +namespace=? AND rowid>?
        ORDER BY rowid LIMIT ?`).all(namespace, from, limit + 1) : [];
      const sources = rows.slice(0, limit).map(row => {
        const id = String(row.id);
        const {revision, state} = latest(db, namespace, id)!;
        const notes = notesOf(id);
        const now = notes.filter(note => note.revision === revision).length;
        return {source_id: id, domain: row.domain, resource: row.resource, revision, state, notes: now,
          earlier_notes: notes.length - now};
      });
      return {sources, next: rows.length > limit ? sources.at(-1)!.source_id : null};
    }
    const source = !there ? undefined : data.source_id !== undefined ?
      db.prepare('SELECT id, domain, resource FROM sources WHERE namespace=? AND id=?').get(namespace, bounded(data.source_id, 128)) :
      db.prepare('SELECT id, domain, resource FROM sources WHERE namespace=? AND domain=? AND resource=?')
        .get(namespace, bounded(data.domain, MAX_DOMAIN_BYTES), bounded(data.resource, MAX_RESOURCE_BYTES));
    if (!source) throw new CortexError('NOT_FOUND');
    const id = String(source.id);
    const {revision, content_hash, content_date, allowed_scope, state, recorded_at} = latest(db, namespace, id)!;
    // A hash is given only in plain, and not when a note of that content is one that reads leave out: beside a ledger
    // newer than the database it is still plain here.
    let content_sha256 = content_hash?.startsWith('h:') ? null : content_hash;
    if (content_sha256 !== null) {
      const hidden = gone();
      const from = db.prepare(`SELECT n.record_id FROM source_revisions AS r JOIN source_notes AS n
        USING(namespace, source_id, revision) WHERE r.namespace=? AND r.content_hash=?`).all(namespace, content_sha256);
      if (from.some(row => hidden.has(String(row.record_id)))) content_sha256 = null;
    }
    const notes = notesOf(id);
    return {source_id: id, domain: source.domain, resource: source.resource,
      current_revision: {revision, content_sha256, content_date, allowed_scope, state, recorded_at},
      notes: notes.filter(note => note.revision === revision).map(({record_id, version}) => ({record_id, version})),
      earlier_notes: notes.filter(note => note.revision !== revision).map(note => ({...note}))};
  } finally {
    db.exec('COMMIT');
  }
}

export const SOURCE_OPERATIONS = ['register', 'link', 'list', 'show'] as const;
export type SourceOperation = typeof SOURCE_OPERATIONS[number];

export function runSources(store: Store, scope: Scope, operation: string, input: unknown): object {
  const data = object(input);
  if (data.namespace !== undefined && data.namespace !== scope.namespace) throw new CortexError('UNAUTHORIZED');
  if (operation === 'register' || operation === 'link') return store.inSources(scope, parseSourceWrite(operation, data));
  return store.reader(scope).sources({...data, op: operation});
}
