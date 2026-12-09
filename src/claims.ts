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
// - Nothing here reads a record's text to decide anything. Text is only served for valid sources.
import type { DatabaseSync } from 'node:sqlite';

export const MAX_CLAIMS = 4096;
export const MAX_REFS = 64;
export const MAX_THRESHOLD = 64;
export const DEFAULT_TRAVERSAL_BOUND = 1024;
const MAX_CHAIN = 8;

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
  return db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='claims'").get() !== undefined;
}

type RefRow = Ref & {version: number};

export function refsOf(db: DatabaseSync, namespace: string, claim: string): RefRow[] {
  return db.prepare(`
    SELECT r.record_id, r.kind, r.group_id, r.derived_from, rec.version
    FROM claim_refs r JOIN records rec ON rec.namespace=r.namespace AND rec.id=r.record_id
    WHERE r.namespace=? AND r.claim_id=? ORDER BY r.rowid
  `).all(namespace, claim) as RefRow[];
}

// The group of a reference: its own, else the group of the source it declares, else unknown.
// A group label survives the withdrawal of the source that stated it. Chains are bounded; a
// cycle or a missing origin is unknown.
export function groupOf(refs: Ref[], ref: Ref): string | null {
  const byRecord = new Map(refs.map(r => [r.record_id, r]));
  let current: Ref | undefined = ref;
  for (let hop = 0; current && hop <= MAX_CHAIN; hop++) {
    if (current.group_id !== null) return current.group_id;
    current = current.derived_from === null ? undefined : byRecord.get(current.derived_from);
  }
  return null;
}

export function evaluate(refs: RefRow[], threshold: number): Evaluation {
  const groups = new Set<string>();
  const unknown: string[] = [];
  for (const ref of refs) {
    if (ref.kind !== 'support' || ref.version !== 1) continue;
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

// Claims that rest on any of the sources, or every claim of the namespace when the
// traversal would exceed its bound (the affected set is then unknown, so all are denied).
// Marks them stale and pending in the caller's transaction.
export function markDependents(db: DatabaseSync, namespace: string, records: string[], bound: number): number {
  const claims = new Set<string>();
  let complete = true;
  const find = db.prepare(`
    SELECT DISTINCT claim_id FROM claim_refs WHERE namespace=? AND record_id=? AND kind='support'
  `);
  for (const record of records) {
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
  for (const row of rows) {
    const refs = refsOf(db, namespace, String(row.claim_id));
    for (const ref of refs) if (groupOf(refs, ref) === group) members.add(ref.record_id);
  }
  return [...members].sort();
}

type Source = {record_id: string; source_ref: string; observed_at: string; text: string | null; group: string | null};

// Every view starts from valid sources only (rule 5): a withdrawn source has no text and no id here.
export function view(db: DatabaseSync, namespace: string, claim: string, which: string) {
  const row = db.prepare('SELECT statement, threshold, state, pending FROM claims WHERE namespace=? AND id=?')
    .get(namespace, claim);
  if (!row) return undefined;
  // Rule 4: until recomputation succeeds the claim is denied and nothing about it is served.
  if (row.pending === 1) return {claim_id: claim, state: 'denied'};
  const refs = refsOf(db, namespace, claim);
  const ev = evaluate(refs, Number(row.threshold));
  const text = db.prepare('SELECT source_ref, observed_at, text FROM records WHERE namespace=? AND id=?');
  const sources = (kind: Ref['kind']): Source[] => refs.filter(r => r.kind === kind && r.version === 1).map(r => {
    const rec = text.get(namespace, r.record_id)!;
    return {record_id: r.record_id, source_ref: String(rec.source_ref), observed_at: String(rec.observed_at),
      text: rec.text === null ? null : String(rec.text), group: groupOf(refs, r)};
  });
  const support = sources('support');
  const contradiction = sources('contradiction');
  const base = {claim_id: claim, state: ev.state};
  const strip = (s: Source) => ({record_id: s.record_id, source_ref: s.source_ref, observed_at: s.observed_at, group: s.group});
  switch (which) {
    case 'status': {
      return {
        ...base, threshold: Number(row.threshold),
        ...(ev.state === 'current' ? {conclusion: String(row.statement)} : {}),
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
