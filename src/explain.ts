// SC-007 annex A6, docs/contracts/claims-v0.md: the two reads of claims, a page of them and why one stands. Each
// reply comes from one snapshot and writes nothing. No note text is given here, and nothing of a source that is
// withdrawn, derived from a withdrawn one or named by a ledger newer than the database: no id, no origin, no count.
import * as claims from './claims.ts';
import type * as dependencies from './dependencies.ts';
import { CortexError } from './errors.ts';
import * as history from './history.ts';
import { readCursor, writeCursor } from './read_batch.ts';
import type { ReadContext } from './reads.ts';
import { bounded, type Dict, integer, restoreMark } from './schema.ts';

export const PAGE = 20;
export const MAX_PAGE = 50;
// What is said of a source whose group is not known (rule 2). No group of a claim entered by command has this name.
export const UNKNOWN = 'unknown';

export type SourceRef = {record_id: string; version: number; source_ref: string; observed_at: string; group: string};
// Annex A7: a claim whose own condition is not met, whatever its sources say.
export type State = claims.Evaluation['state'] | 'condition_not_met';
// A condition that is not met, and why: the note left or is set aside (SC-017), what it rests on is not met (or the claim is not a conclusion
// now), or the chain is too long to say. Never a text.
export type Missing = {condition_id: string; group: string | null; reason: 'withdrawn' | 'replaced' | 'set_aside' | 'condition_not_met' | 'not_accredited'};
export type Explanation = {claim_id: string; state: 'denied'} | {
  claim_id: string; state: State; statement: string | null; threshold: number;
  support_groups: number; missing_groups: number; support: SourceRef[]; contradiction: SourceRef[];
  withdrawal_reasons: Array<{reason_record_id: string; recorded_at: string}>; conditions_not_met?: Missing[];
};
export type Entry = {claim_id: string; state: 'denied'} | {
  claim_id: string; state: State; statement: string | null; threshold: number;
  support_groups: number; has_contradiction: boolean;
};

function closed(data: Dict, keys: string[]) {
  if (Object.keys(data).some(key => key !== 'namespace' && !keys.includes(key))) throw new CortexError('INVALID_INPUT');
}

// How a note that is not in force left, or that it was only set aside.
export function departure({db, namespace, gone}: ReadContext, named: ReadonlySet<string>) {
  const left = history.departures(db, namespace, gone(), named);
  const read = db.prepare('SELECT id, version, withdrawn_at FROM records WHERE namespace=? AND id=?');
  const derived = claims.hasClaims(db) ? claims.derivedFromWithdrawn(db, namespace) : new Set<string>();
  const aside = claims.setAsideIds(db, namespace);
  return (id: string): 'withdrawn' | 'replaced' | 'set_aside' => {
    const row = read.get(namespace, id) as {id: string; version: number; withdrawn_at: string | null} | undefined;
    return (row && left(row).at(-1)?.how) ?? (aside.has(id) && !derived.has(id) ? 'set_aside' : 'withdrawn');
  };
}

export function missing(context: ReadContext, named: ReadonlySet<string>, fallen: dependencies.Fallen[]): Missing[] {
  const how = departure(context, named);
  return fallen.map(({condition_id, group_id, reason}) => ({condition_id, group: group_id,
    reason: reason === 'left' ? how(condition_id) : reason === 'not_met' ? 'condition_not_met' : reason}));
}

// `hidden` are the notes that left or are set aside, and `away` those and the ones whose condition is not met.
type Seen = {named: Set<string>; hidden: Set<string>; away: Set<string>; lapsed: dependencies.Judged['lapsed']};

// One transaction, with the ids that no reply may give read once inside it.
function snapshot<T>(context: ReadContext, apply: (seen: Seen) => T): T {
  const {db, namespace} = context;
  db.exec('BEGIN');
  try {
    const named = context.hiddenByLedger();
    const derived = [...claims.hasClaims(db) ? claims.derivedFromWithdrawn(db, namespace) : [], ...claims.setAsideIds(db, namespace)];
    const {lapsed} = claims.conditions(db, namespace, named);
    return apply({named, hidden: new Set([...derived, ...named]), away: new Set([...derived, ...named, ...lapsed.keys()]), lapsed});
  } finally {
    db.exec('COMMIT');
  }
}

// What a claim that has been recomputed rests on now.
function facts({db, namespace}: ReadContext, {away, lapsed}: Seen, row: claims.ClaimRow) {
  const found = claims.facts(db, namespace, away, row);
  return lapsed.has(row.id) ? {...found, state: 'condition_not_met' as const, statement: null} : found;
}

export function list(context: ReadContext, data: Dict): {total: number; next_cursor: string | null; claims: Entry[]} {
  closed(data, ['record_id', 'limit', 'cursor']);
  const {db, namespace} = context;
  const record = data.record_id === undefined ? undefined : bounded(data.record_id, 128);
  const limit = data.limit === undefined ? PAGE : integer(data.limit, 1, MAX_PAGE);
  return snapshot(context, seen => {
    // A note that is not current is used by nothing, whether it left, never was or is of another namespace.
    const current = record === undefined || (!seen.away.has(record) &&
      db.prepare('SELECT version FROM records WHERE namespace=? AND id=?').get(namespace, record)?.version === 1);
    const listing = {namespace, kind: 'claims', source_ref: record, mark: restoreMark(db) ?? ''};
    const anchor = data.cursor === undefined ? undefined : readCursor(listing, bounded(data.cursor, 1024));
    if (!current || !claims.hasClaims(db)) return {total: 0, next_cursor: null, claims: []};
    // The database was swapped for another copy if the claim is no longer where the cursor left it.
    if (anchor && claims.claimRow(db, namespace, anchor.id)?.position !== anchor.position) {
      throw new CortexError('STALE_CURSOR');
    }
    const rows = claims.claimRows(db, namespace, record, anchor?.position ?? 0, limit + 1);
    const page = rows.slice(0, limit);
    const last = page.at(-1);
    return {
      total: claims.countClaims(db, namespace, record),
      next_cursor: rows.length > limit ? writeCursor(listing, {position: last!.position, id: last!.id}) : null,
      claims: page.map((row): Entry => {
        // Rule 4: until it is recomputed, nothing about the claim is served.
        if (row.pending === 1) return {claim_id: row.id, state: 'denied'};
        const {state, statement, groups, valid} = facts(context, seen, row);
        return {claim_id: row.id, state, statement, threshold: row.threshold, support_groups: groups.length,
          has_contradiction: valid.some(ref => ref.kind === 'contradiction')};
      }),
    };
  });
}

export function explain(context: ReadContext, data: Dict): Explanation {
  closed(data, ['claim_id']);
  const {db, namespace} = context;
  const id = bounded(data.claim_id, 128);
  return snapshot(context, seen => {
    // Asked by (namespace, id): a claim of another namespace and one that does not exist are the same answer.
    const row = claims.hasClaims(db) ? claims.claimRow(db, namespace, id) : undefined;
    if (!row) throw new CortexError('NOT_FOUND');
    if (row.pending === 1) return {claim_id: id, state: 'denied'};
    const {state, statement, groups, refs, valid} = facts(context, seen, row);
    const read = db.prepare('SELECT version, source_ref, observed_at FROM records WHERE namespace=? AND id=?');
    const sources = (kind: claims.Ref['kind']) => valid.filter(ref => ref.kind === kind).map(ref => {
      const record = read.get(namespace, ref.record_id)!;
      return {record_id: ref.record_id, version: Number(record.version), source_ref: String(record.source_ref),
        observed_at: String(record.observed_at), group: claims.groupOf(refs, ref) ?? UNKNOWN};
    });
    // The reasons the view of A1 gives, without any that a reader is not served: the view looks only at the record.
    const view = claims.view(db, namespace, id, 'explanation', seen.named) as
      {withdrawal_reasons: Array<{reason_record_id: string; recorded_at: string}>};
    return {
      claim_id: id, state, statement, threshold: row.threshold,
      support_groups: groups.length, missing_groups: Math.max(0, row.threshold - groups.length),
      support: sources('support'), contradiction: sources('contradiction'),
      withdrawal_reasons: view.withdrawal_reasons.filter(reason => !seen.hidden.has(reason.reason_record_id)),
      ...(seen.lapsed.has(id) && {conditions_not_met: missing(context, seen.named, seen.lapsed.get(id)!)}),
    };
  });
}
