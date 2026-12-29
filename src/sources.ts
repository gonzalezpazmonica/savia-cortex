// SC-025, docs/contracts/sources-v0.md: the registry of sources. A source is a space, a domain and a resource; each
// revision of it keeps the hash of the content that was read, and links to the notes that came out of it. The document
// stays where it is: the resource is an opaque text that nothing here opens, follows or repeats in an error.
import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import * as claims from './claims.ts';
import { CortexError } from './errors.ts';
import { keyError } from './ledger.ts';
import { createKeyring, type Keyring, keyedHash, readKeyring } from './marks.ts';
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

// --- What `cortex import` keeps of each file (SC-025 annex A1). ---

// Why a file of a folder was not taken whole. Closed codes, so that no reason can hold content.
export type ImportReason = 'held' | 'withdrawn' | 'secret' | 'repeated' | 'interrupted' | 'empty' | 'hidden' | 'link' |
  'not_markdown' | 'too_large' | 'binary' | 'path_too_long' | 'unreadable' | 'gone';
// What the summary says of a file that was not taken whole, so that it is not cut again to say it: line and kind of
// what looked like a secret, why something stayed out and which withdrawn notes were found in it. No content.
export type ImportTold = {secrets: Array<{line: number; kind: string}>; flags: ImportReason[]; recognised: string[]};
export type ImportEntry = {resource: string; hash: string | null; state: State; reason: ImportReason | null; notes: string[];
  content?: string | null; told?: ImportTold; unread?: true};

// The hash of a file with something left out would let that be guessed, so it is kept only keyed, under a key that is
// not in the database. A lost key only means that those files are cut again.
const IMPORT_KEY = 'import.key';
const sealOf = (ring: Keyring & {status: 'ok'}, keyId: string, namespace: string, content: string) =>
  keyedHash(keyId, ring.keys.get(keyId)!, sha([namespace, content]));
const hasSeals = (db: DatabaseSync) =>
  db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='source_seals'").get() !== undefined;

const hasReasons = (db: DatabaseSync) =>
  db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='source_reasons'").get() !== undefined;
const reasonOf = (db: DatabaseSync, namespace: string, id: string, revision: number) => !hasReasons(db) ? null :
  (db.prepare('SELECT reason FROM source_reasons WHERE namespace=? AND source_id=? AND revision=?')
    .get(namespace, id, revision)?.reason ?? null) as ImportReason | null;

// In the transaction of the notes: the revision of each file, why it is not whole and the notes it holds now.
export function recordImport(db: DatabaseSync, namespace: string, domain: string, entries: ImportEntry[]): void {
  db.exec(`CREATE TABLE IF NOT EXISTS source_reasons (namespace TEXT NOT NULL, source_id TEXT NOT NULL,
    revision INTEGER NOT NULL, reason TEXT NOT NULL, PRIMARY KEY(namespace, source_id, revision)) STRICT`);
  db.exec(`CREATE TABLE IF NOT EXISTS source_seals (namespace TEXT NOT NULL, source_id TEXT NOT NULL,
    revision INTEGER NOT NULL, seal TEXT NOT NULL, told TEXT NOT NULL, PRIMARY KEY(namespace, source_id, revision)) STRICT`);
  let ring: Keyring | undefined;
  const held = db.prepare('SELECT version FROM records WHERE namespace=? AND id=? AND version=1');
  for (const {resource, hash, state, reason, notes, content, told, unread} of entries) {
    const {source_id, revision} = register({domain, resource, hash, state, content_date: null, allowed_scope: null}, '')
      .apply(db, namespace, {sql: '', bind: []}) as {source_id: string; revision: number};
    const at = [namespace, source_id, revision] as const;
    db.prepare('DELETE FROM source_reasons WHERE namespace=? AND source_id=? AND revision=?').run(...at);
    if (reason !== null) db.prepare('INSERT INTO source_reasons VALUES(?,?,?,?)').run(...at, reason);
    db.prepare('DELETE FROM source_seals WHERE namespace=? AND source_id=? AND revision=?').run(...at);
    // A file that was not read says nothing about its notes: no link is made or taken.
    if (unread) continue;
    // A link to a note that has left stays: a withdrawal of it still has to reach the hash of this revision.
    db.prepare(`DELETE FROM source_notes WHERE namespace=? AND source_id=? AND revision=? AND EXISTS (SELECT 1 FROM records
      WHERE namespace=source_notes.namespace AND id=source_notes.record_id AND version=1)`).run(...at);
    const insert = db.prepare('INSERT OR IGNORE INTO source_notes VALUES(?,?,?,?,1)');
    for (const id of notes) if (held.get(namespace, id)) insert.run(...at, id);
    if (!content || !told) continue;
    ring ??= readKeyring(IMPORT_KEY);
    if (ring.status === 'absent') ring = createKeyring(IMPORT_KEY);
    if (ring.status !== 'ok') continue;
    db.prepare('INSERT INTO source_seals VALUES(?,?,?,?,?)').run(...at, sealOf(ring, ring.current, namespace, content),
      JSON.stringify({...told, notes: notes.filter(id => held.get(namespace, id))}));
  }
}

// Why a file that is there was not read, or not as Markdown text.
export const UNREAD: ReadonlySet<ImportReason> = new Set(['unreadable', 'too_large', 'binary', 'hidden', 'link', 'not_markdown']);

// The last revision that says which notes a file holds: one that was read, or found gone.
function heldBy(db: DatabaseSync, namespace: string, id: string, revision: number): number {
  const linked = db.prepare('SELECT 1 FROM source_notes WHERE namespace=? AND source_id=? AND revision=? LIMIT 1');
  while (revision > 1 && UNREAD.has(reasonOf(db, namespace, id, revision)!) && !linked.get(namespace, id, revision)) revision--;
  return revision;
}

// A file as the registry knows it. `same`: its last revision is this very content. `notes` are the ones in force that
// `heldBy` holds, and `lost` how many of them are no longer in force. `told`: the file was not taken whole and is
// still this very content; `unsealed`: it was not taken whole and there is no such record of it yet. `earlier` are
// notes that the person corrected in their file before withdrawing what replaced them.
export type ImportSource = {state: State; reason: ImportReason | null; same: boolean; hashed: boolean;
  notes: string[]; lost: number; told?: ImportTold & {notes: string[]}; unsealed: boolean};
export type ImportView = {sources: Record<string, ImportSource>; replaced: string[]; earlier: string[]};

// The key of an `observe` that `cortex import` writes.
const IMPORTED = /^import:[0-9a-f]{16}:[0-9]+$/;

// `files` maps each file that was read to its hash. `departed` are notes no longer in force; `replaced` says which of
// them an import replaced, and are not therefore something the person withdrew. `retired` are the ids an import retired.
function importView(db: DatabaseSync, data: Dict, namespace: string, rule: Current): ImportView {
  const domain = bounded(data.domain, MAX_DOMAIN_BYTES);
  const files = object(data.files);
  const sources: Record<string, ImportSource> = Object.create(null);
  if (hasSources(db)) {
    const ring = readKeyring(IMPORT_KEY);
    const notes = db.prepare(`SELECT record_id, EXISTS (SELECT 1 FROM records WHERE namespace=source_notes.namespace
      AND id=source_notes.record_id AND ${rule.sql}) AS live
      FROM source_notes WHERE namespace=? AND source_id=? AND revision=? ORDER BY rowid`);
    for (const row of db.prepare('SELECT id, resource FROM sources WHERE namespace=? AND domain=?').all(namespace, domain)) {
      const id = String(row.id), resource = String(row.resource);
      const {revision, content_hash, state} = latest(db, namespace, id)!;
      let same = false;
      const hash = Object.hasOwn(files, resource) ? files[resource] : undefined;
      if (content_hash !== null && typeof hash === 'string') {
        // Without the key that a keyed hash asks for, the file is read again.
        try { same = keptForm(db, namespace, hash) === content_hash; } catch (error) {
          if (!(error instanceof CortexError)) throw error;
        }
      }
      const linked = notes.all(...rule.bind, namespace, id, heldBy(db, namespace, id, revision));
      const sealed = !hasSeals(db) ? undefined : db.prepare(`SELECT seal, told FROM source_seals
        WHERE namespace=? AND source_id=? AND revision=?`).get(namespace, id, revision);
      const keyId = String(sealed?.seal).split(':')[1];
      const told = ring.status === 'ok' && sealed && typeof hash === 'string' && ring.keys.has(keyId) &&
        sealOf(ring, keyId, namespace, hash) === sealed.seal ? JSON.parse(String(sealed.told)) : undefined;
      const unsealed = !told && typeof hash === 'string' && (state === 'partial' || state === 'rejected') &&
        ring.status !== 'unreadable';
      sources[resource] = {state, reason: reasonOf(db, namespace, id, revision), same, hashed: content_hash !== null,
        notes: linked.filter(note => note.live).map(note => String(note.record_id)),
        lost: linked.filter(note => !note.live).length, told, unsealed};
    }
  }
  return {sources, ...replacedByImport(db, namespace, data.departed as string[], new Set(data.retired as string[]))};
}

// Of the notes that are not in force, those an import replaced. One whose successors end in a note that the person
// withdrew is the person's withdrawal, as its text went with it: it is `earlier` than the one they withdrew.
function replacedByImport(db: DatabaseSync, namespace: string, departed: string[], retired: Set<string>):
    {replaced: string[]; earlier: string[]} {
  const replaced: string[] = [], earlier: string[] = [];
  if (departed.length === 0 ||
      !db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='supersessions'").get()) return {replaced, earlier};
  const imported = new Set(db.prepare(`SELECT json_extract(response,'$.record_id') AS id, request_key FROM receipts
    WHERE namespace=? AND operation='observe' AND substr(request_key,1,7)='import:'`).all(namespace)
    .filter(row => IMPORTED.test(String(row.request_key))).map(row => String(row.id)));
  const next = db.prepare('SELECT new_id FROM supersessions WHERE namespace=? AND old_id=?');
  const withdrawn = db.prepare("SELECT 1 FROM departures WHERE namespace=? AND id=? AND how='withdrawn'");
  const gone = new Set(departed);
  for (const id of departed) {
    let end = id;
    for (let by = next.get(namespace, end)?.new_id; by !== undefined && imported.has(String(by));
      by = next.get(namespace, end)?.new_id) end = String(by);
    if (end === id) continue;
    if (retired.has(end) || !withdrawn.get(namespace, end)) replaced.push(id);
    else if (gone.has(end)) earlier.push(id);
  }
  return {replaced, earlier};
}

// How many claims lose a support when these notes leave, with what derives from them, and how many of those stop being
// given as a conclusion.
export function claimsResting(db: DatabaseSync, namespace: string, leaving: string[]): {affected: number; unconcluded: number} {
  let affected = 0, unconcluded = 0;
  if (leaving.length === 0 || !claims.hasClaims(db)) return {affected, unconcluded};
  const gone = new Set([...leaving, ...claims.descendants(db, namespace, leaving, Infinity)!]);
  const hidden = claims.derivedFromWithdrawn(db, namespace);
  const stated = db.prepare(`SELECT s.record_id, r.version FROM statement_sources AS s
    JOIN records AS r ON r.namespace=s.namespace AND r.id=s.record_id WHERE s.namespace=? AND s.claim_id=?`);
  for (const row of db.prepare('SELECT id, threshold, pending FROM claims WHERE namespace=?').all(namespace)) {
    const refs = claims.refsOf(db, namespace, String(row.id), hidden);
    const sources = stated.all(namespace, String(row.id));
    const loses = refs.some(ref => ref.kind === 'support' && gone.has(ref.record_id) && !claims.cut(refs, ref)) ||
      sources.some(source => gone.has(String(source.record_id)) && source.version === 1);
    if (!loses) continue;
    affected++;
    const concluded = row.pending !== 1 && claims.evaluate(refs, Number(row.threshold)).state === 'current' &&
      sources.every(source => source.version === 1 && !hidden.has(String(source.record_id)));
    if (!concluded) continue;
    const after = refs.map(ref => gone.has(ref.record_id) ? {...ref, version: 2} : ref);
    if (claims.evaluate(after, Number(row.threshold)).state !== 'current' ||
        sources.some(source => gone.has(String(source.record_id)))) unconcluded++;
  }
  return {affected, unconcluded};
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
  // The reads of `cortex import`, which no command of `cortex sources` reaches.
  if (data.op === 'import' || data.op === 'resting') {
    const rule = current();
    db.exec('BEGIN');
    try {
      return data.op === 'import' ? importView(db, data, namespace, rule) :
        claimsResting(db, namespace, data.leaving as string[]);
    } finally {
      db.exec('COMMIT');
    }
  }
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
        const reason = reasonOf(db, namespace, id, revision);
        const notes = notesOf(id);
        const now = notes.filter(note => note.revision === revision).length;
        return {source_id: id, domain: row.domain, resource: row.resource, revision, state, ...(reason && {reason}), notes: now,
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
    const reason = reasonOf(db, namespace, id, revision);
    return {source_id: id, domain: source.domain, resource: source.resource,
      current_revision: {revision, content_sha256, content_date, allowed_scope, state, ...(reason && {reason}), recorded_at},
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
  if (!SOURCE_OPERATIONS.some(name => name === operation)) throw new CortexError('INVALID_INPUT');
  if (data.namespace !== undefined && data.namespace !== scope.namespace) throw new CortexError('UNAUTHORIZED');
  if (operation === 'register' || operation === 'link') return store.inSources(scope, parseSourceWrite(operation, data));
  return store.reader(scope).sources({...data, op: operation});
}
