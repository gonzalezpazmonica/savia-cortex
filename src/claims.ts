// SC-007 annex A1: evidence relations, source counting and withdrawal propagation,
// on the SC-006 store. Deterministic code only: no model, network, vector index or provider.
//
// - A claim is entered explicitly by the operator with support and contradiction references.
//   Each reference names a source (a record) and, when known, a source group (rule 1).
// - Support is the number of distinct groups among valid supporting sources (rule 2). A source
//   that declares `derived_from` counts in that source's group; one that declares nothing is
//   `unknown` and adds no support until the operator states its group.
// - state: current (groups >= threshold), stale (0 < groups < threshold), abstain (no group) (rule 3).
//   `pending` marks a claim whose recomputation has not finished: it is served as `denied` (rule 4).
// - Rule 5 reaches what is derived from a withdrawn source, at any depth: a source whose chain of
//   `derived_from` meets a withdrawn source does not count and is not served. The withdrawal also
//   withdraws those sources, within a traversal bound; past it the claims are denied (rule 4).
// - The conclusion text is the operator's own statement unless it is derived from a source: its text
//   equals a source's text (compared exactly, ignoring case and outer whitespace; nothing is inferred),
//   or the operator names the sources it was taken from (`statement_from`). It is withheld once any of
//   them is withdrawn or derived from a withdrawn source.
// - Nothing here reads a record's text to decide anything. Text is only served for valid sources.
import type { DatabaseSync } from 'node:sqlite';

export const MAX_CLAIMS = 4096;
export const MAX_REFS = 64;
export const MAX_THRESHOLD = 64;
export const DEFAULT_TRAVERSAL_BOUND = 1024;

export type Ref = {record_id: string; kind: 'support' | 'contradiction'; group_id: string | null; derived_from: string | null};
export type Evaluation = {
  state: 'current' | 'stale' | 'abstain';
  groups: string[];
  unknown: string[];
};

export const SCHEMA = `
  CREATE TABLE IF NOT EXISTS claims (
    namespace TEXT NOT NULL, id TEXT NOT NULL, statement TEXT NOT NULL,
    threshold INTEGER NOT NULL, state TEXT NOT NULL, pending INTEGER NOT NULL,
    PRIMARY KEY(namespace, id)
  ) STRICT;
  CREATE TABLE IF NOT EXISTS claim_refs (
    namespace TEXT NOT NULL, claim_id TEXT NOT NULL, record_id TEXT NOT NULL, kind TEXT NOT NULL,
    group_id TEXT, derived_from TEXT, PRIMARY KEY(namespace, claim_id, record_id)
  ) STRICT;
  CREATE INDEX IF NOT EXISTS claim_refs_by_record ON claim_refs(namespace, record_id);
  CREATE INDEX IF NOT EXISTS claim_refs_by_origin ON claim_refs(namespace, derived_from);
  CREATE TABLE IF NOT EXISTS statement_sources (
    namespace TEXT NOT NULL, claim_id TEXT NOT NULL, record_id TEXT NOT NULL,
    PRIMARY KEY(namespace, claim_id, record_id)
  ) STRICT;
  CREATE TABLE IF NOT EXISTS withdrawals (
    namespace TEXT NOT NULL, id TEXT NOT NULL, reason_record_id TEXT NOT NULL,
    recorded_at TEXT NOT NULL, PRIMARY KEY(namespace, id)
  ) STRICT;
  CREATE TABLE IF NOT EXISTS withdrawal_sources (
    namespace TEXT NOT NULL, withdrawal_id TEXT NOT NULL, record_id TEXT NOT NULL,
    PRIMARY KEY(namespace, withdrawal_id, record_id)
  ) STRICT;
`;

export function hasClaims(db: DatabaseSync): boolean {
  return db.prepare("SELECT COUNT(*) AS n FROM sqlite_schema WHERE type='table' AND name IN ('claims','statement_sources')")
    .get()!.n === 2;
}

// Ids of the sources derived, at any depth, from a withdrawn source (a record that is no longer
// version 1), in any claim of the namespace. A SQL set, usable as `id NOT IN (...)` in search.
export const DERIVED_FROM_WITHDRAWN = `
  WITH RECURSIVE hidden(id) AS (
    SELECT c.record_id FROM claim_refs c
    JOIN records o ON o.namespace=c.namespace AND o.id=c.derived_from
    WHERE c.namespace=? AND o.version<>1
    UNION
    SELECT c.record_id FROM claim_refs c JOIN hidden h ON c.derived_from=h.id WHERE c.namespace=?
  ) SELECT id FROM hidden`;

// A stored withdrawal. The partial index `records_withdrawn` (src/schema.ts) has this very condition:
// a query uses it only when the condition is written the same way.
export const WITHDRAWN_ROW = 'withdrawn_at IS NOT NULL OR version<>1';

// SC-017: a note set aside is stored as it was and is not served, and neither is what derives from it. `root` is the
// note that was set aside: the id itself, or for a note restored from a copy, which keeps no claim, the one it derives from.
export type Aside = {id: string; root: string; via: string; at: string};

const hasSetAside = (db: DatabaseSync) =>
  db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='set_aside'").get() !== undefined;

const asideQuery = (derived: boolean) => `WITH RECURSIVE aside(id, root, via, at) AS (
    SELECT id, root, via, recorded_at FROM set_aside WHERE namespace=?${derived ? `
    UNION
    SELECT c.record_id, a.root, a.via, a.at FROM claim_refs c JOIN aside a ON c.derived_from=a.id WHERE c.namespace=?` : ''}
  )`;
const asideBind = (derived: boolean, namespace: string) => derived ? [namespace, namespace] : [namespace];

// Every id that is not served because a note was set aside, with each note it is so for.
export function setAside(db: DatabaseSync, namespace: string): Aside[] {
  if (!hasSetAside(db)) return [];
  const claimed = hasClaims(db);
  return db.prepare(`${asideQuery(claimed)} SELECT id, root, via, at FROM aside ORDER BY at, id, root`)
    .all(...asideBind(claimed, namespace)).map(row => ({id: String(row.id), root: String(row.root), via: String(row.via), at: String(row.at)}));
}

export const setAsideIds = (db: DatabaseSync, namespace: string) => new Set(setAside(db, namespace).map(row => row.id));

// The one visibility rule for a record's text, as a SQL expression over a `records` row: hidden when
// the record is withdrawn, or when it belongs to the cut set (derived, at any depth, from a withdrawn
// source), whether or not the withdrawal has been settled yet, or set aside (SC-017). Only a copy, and who has to
// tell the two apart, asks for the rule `withAside`, which does not hide what is set aside. Every read of record text (search, get,
// export, claim views) goes through here; nothing else decides it. `bind` gives its parameters.
// `named` adds the ids a ledger names although this database does not hold them as withdrawn (SC-014 rule
// 8): the database is older than the ledger.
export function hiddenRow(db: DatabaseSync, named: ReadonlySet<string> = new Set(), withAside = false):
    {sql: string; bind: (namespace: string) => string[]} {
  const derived = hasClaims(db);
  const also = named.size === 0 ? '' : ' OR id IN (SELECT value FROM json_each(?))';
  const list = named.size === 0 ? [] : [JSON.stringify([...named])];
  const aside = !withAside && hasSetAside(db);
  const set = aside ? ` OR id IN (${asideQuery(derived)} SELECT id FROM aside)` : '';
  const bound = (ns: string) => aside ? asideBind(derived, ns) : [];
  return derived ?
    {sql: `(${WITHDRAWN_ROW} OR id IN (${DERIVED_FROM_WITHDRAWN})${set}${also})`, bind: ns => [ns, ns, ...bound(ns), ...list]} :
    {sql: `(${WITHDRAWN_ROW}${set}${also})`, bind: ns => [...bound(ns), ...list]};
}

// The ids of one namespace that the ledger counts as withdrawn, in the order the records were written: what is set
// aside is not among them.
export function hiddenIds(db: DatabaseSync, namespace: string): string[] {
  return hiddenRows(db, namespace, true).map(row => row.id);
}

// The rows that the rule above hides. Its parts are read apart, each through an index: joined by OR they walk the
// whole namespace.
export function hiddenRows(db: DatabaseSync, namespace: string, withAside = false): {rowid: number; id: string}[] {
  const derived = hasClaims(db) ?
    `UNION SELECT rowid, id FROM records WHERE namespace=? AND id IN (${DERIVED_FROM_WITHDRAWN})` : '';
  const aside = withAside ? [] : [...setAsideIds(db, namespace)];
  const set = aside.length === 0 ? '' :
    'UNION SELECT rowid, id FROM records WHERE namespace=? AND id IN (SELECT value FROM json_each(?))';
  return db.prepare(`
    SELECT rowid AS position, id FROM records WHERE namespace=? AND (${WITHDRAWN_ROW}) ${derived} ${set} ORDER BY 1
  `).all(namespace, ...(derived ? [namespace, namespace, namespace] : []), ...(set ? [namespace, JSON.stringify(aside)] : []))
    .map(row => ({rowid: Number(row.position), id: String(row.id)}));
}

export function derivedFromWithdrawn(db: DatabaseSync, namespace: string): Set<string> {
  return new Set(db.prepare(DERIVED_FROM_WITHDRAWN).all(namespace, namespace).map(r => String(r.id)));
}

// Sources derived, at any depth, from the given ones, in any claim. Undefined when the
// traversal would visit more than `bound` sources: the affected set is then unknown.
export function descendants(db: DatabaseSync, namespace: string, roots: string[], bound: number): string[] | undefined {
  const seen = new Set(roots);
  const found: string[] = [];
  const find = db.prepare('SELECT DISTINCT record_id FROM claim_refs WHERE namespace=? AND derived_from=?');
  for (let next = [...roots]; next.length > 0;) {
    const level: string[] = [];
    for (const id of next) {
      for (const row of find.all(namespace, id)) {
        const child = String(row.record_id);
        if (seen.has(child)) continue;
        seen.add(child);
        found.push(child);
        level.push(child);
        if (found.length > bound) return undefined;
      }
    }
    next = level;
  }
  return found;
}

type RefRow = Ref & {version: number};

// Rule 5 at the root: every reader of a claim's references goes through here, and a reference whose
// id is in the namespace-wide set derived from a withdrawn source is cut (version 2), whichever claim
// holds it and whether or not the withdrawal has been settled yet.
export function refsOf(db: DatabaseSync, namespace: string, claim: string,
  hidden: Set<string> = derivedFromWithdrawn(db, namespace)): RefRow[] {
  const rows = db.prepare(`
    SELECT r.record_id, r.kind, r.group_id, r.derived_from, rec.version
    FROM claim_refs r JOIN records rec ON rec.namespace=r.namespace AND rec.id=r.record_id
    WHERE r.namespace=? AND r.claim_id=? ORDER BY r.rowid
  `).all(namespace, claim) as RefRow[];
  return rows.map(r => (r.version === 1 && hidden.has(r.record_id) ? {...r, version: 2} : r));
}

// The group of a reference: its own, else the group of the source it declares, else unknown.
// A group label survives the withdrawal of the source that stated it. Chains are bounded; a
// cycle or a missing origin is unknown.
export function groupOf(refs: Ref[], ref: Ref): string | null {
  const byRecord = new Map(refs.map(r => [r.record_id, r]));
  const seen = new Set<string>();
  let current: Ref | undefined = ref;
  while (current && !seen.has(current.record_id)) {
    if (current.group_id !== null) return current.group_id;
    seen.add(current.record_id);
    current = current.derived_from === null ? undefined : byRecord.get(current.derived_from);
  }
  return null;
}

// Rule 5: a reference is cut when its source or any source up its `derived_from` chain is withdrawn.
// The chain lives inside one claim (at most MAX_REFS entries), so the walk always completes.
export function cut(refs: RefRow[], ref: RefRow): boolean {
  const byRecord = new Map(refs.map(r => [r.record_id, r]));
  const seen = new Set<string>();
  let current: RefRow | undefined = ref;
  while (current && !seen.has(current.record_id)) {
    if (current.version !== 1) return true;
    seen.add(current.record_id);
    current = current.derived_from === null ? undefined : byRecord.get(current.derived_from);
  }
  return false;
}

export function evaluate(refs: RefRow[], threshold: number): Evaluation {
  const groups = new Set<string>();
  const unknown: string[] = [];
  for (const ref of refs) {
    if (ref.kind !== 'support' || cut(refs, ref)) continue;
    const group = groupOf(refs, ref);
    if (group === null) unknown.push(ref.record_id);
    else groups.add(group);
  }
  const sorted = [...groups].sort();
  const state = sorted.length >= threshold ? 'current' : sorted.length > 0 ? 'stale' : 'abstain';
  return {state, groups: sorted, unknown};
}

// Recompute one claim from the canonical records and clear its pending mark.
export function recomputeClaim(db: DatabaseSync, namespace: string, claim: string, threshold: number) {
  const {state} = evaluate(refsOf(db, namespace, claim), threshold);
  db.prepare('UPDATE claims SET state=?, pending=0 WHERE namespace=? AND id=?').run(state, namespace, claim);
}

export function recomputePending(db: DatabaseSync, namespace: string): number {
  const rows = db.prepare('SELECT id, threshold FROM claims WHERE namespace=? AND pending=1 ORDER BY id').all(namespace);
  for (const row of rows) recomputeClaim(db, namespace, String(row.id), Number(row.threshold));
  return rows.length;
}

// The conclusions with one of these as a source, or with their text taken from one of them.
export function restingOn(db: DatabaseSync, namespace: string, records: string[]): string[] {
  if (!hasClaims(db)) return [];
  const names = JSON.stringify(records);
  return db.prepare(`
    SELECT claim_id FROM claim_refs WHERE namespace=? AND record_id IN (SELECT value FROM json_each(?))
    UNION SELECT claim_id FROM statement_sources WHERE namespace=? AND record_id IN (SELECT value FROM json_each(?))
    ORDER BY 1
  `).all(namespace, names, namespace, names).map(row => String(row.claim_id));
}

// Claims that rest on any of the sources, or every claim of the namespace when the
// traversal would exceed its bound (the affected set is then unknown, so all are denied).
// Marks them stale and pending in the caller's transaction.
export function markDependents(db: DatabaseSync, namespace: string, records: string[], bound: number, incomplete = false): number {
  const claims = new Set<string>();
  let complete = !incomplete;
  const find = db.prepare(`
    SELECT DISTINCT claim_id FROM claim_refs WHERE namespace=? AND record_id=? AND kind='support'
  `);
  for (const record of complete ? records : []) {
    for (const row of find.all(namespace, record)) {
      claims.add(String(row.claim_id));
      if (claims.size > bound) { complete = false; break; }
    }
    if (!complete) break;
  }
  if (!complete) {
    return Number(db.prepare("UPDATE claims SET state='stale', pending=1 WHERE namespace=?").run(namespace).changes);
  }
  const mark = db.prepare("UPDATE claims SET state='stale', pending=1 WHERE namespace=? AND id=?");
  for (const claim of claims) mark.run(namespace, claim);
  return claims.size;
}

// Sources whose reference resolves to the group, in any claim. Undefined when the scan exceeds the bound.
export function groupMembers(db: DatabaseSync, namespace: string, group: string, bound: number): string[] | undefined {
  const rows = db.prepare('SELECT claim_id FROM claim_refs WHERE namespace=? GROUP BY claim_id').all(namespace);
  if (rows.length > bound) return undefined;
  const members = new Set<string>();
  const hidden = derivedFromWithdrawn(db, namespace);
  for (const row of rows) {
    const refs = refsOf(db, namespace, String(row.claim_id), hidden);
    for (const ref of refs) if (groupOf(refs, ref) === group) members.add(ref.record_id);
  }
  return [...members].sort();
}

type Source = {record_id: string; source_ref: string; observed_at: string; text: string | null; group: string | null};

// Every view starts from valid sources only (rule 5): a withdrawn source has no text and no id here.
export function view(db: DatabaseSync, namespace: string, claim: string, which: string,
                     named: ReadonlySet<string> = new Set()) {
  const row = db.prepare('SELECT statement, threshold, state, pending FROM claims WHERE namespace=? AND id=?')
    .get(namespace, claim);
  if (!row) return undefined;
  // Rule 4: until recomputation succeeds the claim is denied and nothing about it is served.
  if (row.pending === 1) return {claim_id: claim, state: 'denied'};
  const aside = setAsideIds(db, namespace);
  const refs = refsOf(db, namespace, claim, new Set([...derivedFromWithdrawn(db, namespace), ...named, ...aside]));
  const ev = evaluate(refs, Number(row.threshold));
  const rule = hiddenRow(db, named);
  const text = db.prepare(`SELECT source_ref, observed_at, CASE WHEN ${rule.sql} THEN NULL ELSE text END AS text
    FROM records WHERE namespace=? AND id=?`);
  const sources = (kind: Ref['kind']): Source[] => refs.filter(r => r.kind === kind && !cut(refs, r)).map(r => {
    const rec = text.get(...rule.bind(namespace), namespace, r.record_id)!;
    return {record_id: r.record_id, source_ref: String(rec.source_ref), observed_at: String(rec.observed_at),
      text: rec.text === null ? null : String(rec.text), group: groupOf(refs, r)};
  });
  const support = sources('support');
  const contradiction = sources('contradiction');
  const base = {claim_id: claim, state: ev.state};
  // The conclusion is withheld when its text is derived from a source that is withdrawn or cut.
  const derived = db.prepare('SELECT record_id FROM statement_sources WHERE namespace=? AND claim_id=?').all(namespace, claim);
  const hidden = derived.length > 0 ? new Set([...derivedFromWithdrawn(db, namespace), ...named]) : new Set<string>();
  const version = db.prepare('SELECT version FROM records WHERE namespace=? AND id=?');
  const statementCut = derived.some(r => hidden.has(String(r.record_id)) || version.get(namespace, String(r.record_id))?.version !== 1);
  // SC-017: never said to be withdrawn when it is only set aside.
  const withheld = statementCut || derived.some(r => aside.has(String(r.record_id)));
  const strip = (s: Source) => ({record_id: s.record_id, source_ref: s.source_ref, observed_at: s.observed_at, group: s.group});
  switch (which) {
    case 'status': {
      return {
        ...base, threshold: Number(row.threshold),
        ...(ev.state === 'current' && !withheld ? {conclusion: String(row.statement)} : {}),
        ...(withheld ? {conclusion_withheld: `derived from a ${statementCut ? 'withdrawn' : 'set-aside'} source`} : {}),
        support: {count: ev.groups.length, groups: ev.groups},
        unknown_independence: ev.unknown,
        contradiction_count: contradiction.length,
      };
    }
    case 'context': {
      return {
        ...base,
        support: support.map(s => ({...strip(s), text: s.text})),
        contradiction: contradiction.map(s => ({...strip(s), text: s.text})),
      };
    }
    case 'citations': {
      return {
        ...base,
        citations: [
          ...support.map(s => ({role: 'support', ...strip(s)})),
          ...contradiction.map(s => ({role: 'contradiction', ...strip(s)})),
        ],
      };
    }
    case 'explanation': {
      // The reason of a withdrawal is a record that is neither support nor contradiction. It is
      // named only while it is itself valid, and the withdrawn sources are never named.
      const reasons = db.prepare(`
        SELECT DISTINCT w.reason_record_id AS record_id, w.recorded_at FROM withdrawals w
        JOIN withdrawal_sources s ON s.namespace=w.namespace AND s.withdrawal_id=w.id
        JOIN claim_refs c ON c.namespace=w.namespace AND c.record_id=s.record_id AND c.claim_id=?
        JOIN records rec ON rec.namespace=w.namespace AND rec.id=w.reason_record_id AND rec.version=1
        WHERE w.namespace=? ORDER BY w.recorded_at, w.reason_record_id
      `).all(claim, namespace).map(r => ({reason_record_id: String(r.record_id), recorded_at: String(r.recorded_at)}));
      const byGroup = new Map<string, string[]>();
      for (const s of support) if (s.group !== null) byGroup.set(s.group, [...(byGroup.get(s.group) ?? []), s.record_id]);
      const missing = Math.max(0, Number(row.threshold) - ev.groups.length);
      return {
        ...base, threshold: Number(row.threshold),
        valid_groups: ev.groups.length, missing_groups: missing,
        groups: [...byGroup].sort(([a], [b]) => (a < b ? -1 : 1)).map(([group, ids]) => ({group, sources: ids})),
        unknown_independence: ev.unknown,
        contradiction: contradiction.map(strip),
        withdrawal_reasons: reasons,
        rule: ev.state === 'current' ? 'valid groups meet the threshold'
          : ev.state === 'stale' ? 'valid groups are below the threshold; the claim is withheld as a conclusion'
            : 'no valid support remains; the system abstains',
      };
    }
    default:
      return undefined;
  }
}
