// SC-007 annex A7: logical dependencies. «This note is in force only while that one is» (`rests_on`) is not «this text
// comes from that one» (`derived_from`, `statement_from`, src/claims.ts): when a condition falls, nothing is erased and
// nothing is withdrawn; what rested on it is only no longer given as current.
//
// - A link goes from a note or a claim to another one of the same namespace. The person declares it and takes it away.
// - A link without a group is a condition that has to be met. Links with a group are alternatives: one group is enough,
//   if all of it is met, and two members of a group are one origin. So an alternative whose independence nobody stated
//   does not make up for the one that fell.
// - What is met is worked out at each read, from the links and from what is in force. It is never stored.
//
// This file knows links and names only. What a note or a claim is, it asks (`World`): src/claims.ts answers.
import type { DatabaseSync } from 'node:sqlite';

// Links from a note down to what rests on nothing. A longer chain is not accredited.
export const MAX_CHAIN = 16;
// Links of one note or claim.
export const MAX_CONDITIONS = 32;
// A group is a name, so that no sentence can be kept in it. The table says the same.
export const GROUP = /^[A-Za-z0-9._:-]{1,64}$/;

export const SCHEMA = `
  CREATE TABLE IF NOT EXISTS dependencies (
    namespace TEXT NOT NULL, dependent_id TEXT NOT NULL, condition_id TEXT NOT NULL, condition_version INTEGER NOT NULL,
    group_id TEXT CHECK (length(group_id) BETWEEN 1 AND 64 AND group_id NOT GLOB '*[^A-Za-z0-9._:-]*'),
    recorded_at TEXT NOT NULL, PRIMARY KEY(namespace, dependent_id, condition_id), CHECK (dependent_id<>condition_id)
  ) STRICT;
  CREATE INDEX IF NOT EXISTS dependencies_by_condition ON dependencies(namespace, condition_id);
`;

// A corrected note is the same note with another text, so it keeps the links that were declared for it. When several
// notes become one, their alternatives are not alternatives of each other: all of them are needed. A condition that
// went into the very same note is not waited for.
export const GUARDS = [`
  CREATE TRIGGER IF NOT EXISTS dependencies_follow_correction AFTER INSERT ON supersessions BEGIN
    UPDATE dependencies SET group_id=NULL WHERE namespace=NEW.namespace AND dependent_id=NEW.new_id
      AND EXISTS (SELECT 1 FROM dependencies WHERE namespace=NEW.namespace AND dependent_id=NEW.old_id);
    INSERT INTO dependencies SELECT namespace, NEW.new_id, condition_id, condition_version,
        CASE WHEN EXISTS (SELECT 1 FROM dependencies WHERE namespace=NEW.namespace AND dependent_id=NEW.new_id) THEN NULL ELSE group_id END,
        recorded_at
      FROM dependencies WHERE namespace=NEW.namespace AND dependent_id=NEW.old_id AND condition_id<>NEW.new_id
      ON CONFLICT DO NOTHING;
    DELETE FROM dependencies WHERE namespace=NEW.namespace AND dependent_id=NEW.new_id
      AND condition_id IN (SELECT old_id FROM supersessions WHERE namespace=NEW.namespace AND new_id=NEW.new_id);
  END;
`];

export type Link = {dependent_id: string; condition_id: string; condition_version: number; group_id: string | null; recorded_at: string};
// Why a condition is not met: it left (withdrawn or corrected), what it rests on is not met or it is a claim that is
// not a conclusion now, or the chain is too long to say.
export type Reason = 'left' | 'not_met' | 'not_accredited';
export type Fallen = Link & {reason: Reason};

export type World = {
  // Of these ids, the notes whose text a reader may be given, with their version, whatever they rest on.
  held: (ids: string[]) => Map<string, number>;
  // Of these ids, those of claims.
  claims: (ids: string[]) => Set<string>;
  // Whether the claim is a conclusion when these notes are not in force.
  concludes: (claim: string, lapsed: ReadonlySet<string>) => boolean;
  // Where a note or a claim comes from, one step up: other identifiers, or a name of its own for a group of origin.
  origins: (id: string) => string[];
};

export type Judged = {
  // The links of what is still here. Those of a note that left are of no use to anybody.
  links: Link[];
  // What is not in force because of its conditions, and which ones are not met.
  lapsed: Map<string, Fallen[]>;
  // Those of the links above, on either side, that are claims.
  claims: Set<string>;
  // Of one link, why its condition is not met, or null.
  reason: (link: Link) => Reason | null;
};

const NOTHING: Judged = {links: [], lapsed: new Map(), claims: new Set(), reason: () => null};

// False in a database made before the table.
export function ready(db: DatabaseSync): boolean {
  return db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='dependencies'").get() !== undefined;
}

function linksOf(db: DatabaseSync, namespace: string): Link[] {
  if (!ready(db)) return [];
  return db.prepare(`SELECT dependent_id, condition_id, condition_version, group_id, recorded_at FROM dependencies
    WHERE namespace=? ORDER BY rowid`).all(namespace) as Link[];
}

// The groups of alternatives. Two groups that meet in an origin that is written down are one, whatever they were called.
function alternatives(named: Link[], origins: World['origins']): Link[][] {
  const groups = [...Map.groupBy(named, link => link.group_id).values()];
  if (groups.length < 2) return groups;
  let merged: Array<{links: Link[]; roots: Set<string>}> = [];
  for (const links of groups) {
    const roots = new Set(links.map(link => link.condition_id));
    for (const id of roots) for (const origin of origins(id)) roots.add(origin);
    const same = merged.filter(other => !other.roots.isDisjointFrom(roots));
    merged = [...merged.filter(other => !same.includes(other)),
      {links: [...same.flatMap(other => other.links), ...links], roots: new Set([...roots, ...same.flatMap(other => [...other.roots])])}];
  }
  return merged.map(group => group.links);
}

// What is in force of everything that has links. A note is accredited only from notes that already are, one link of the
// chain at a time, so that a circle and a chain past the limit are never accredited.
export function judge(db: DatabaseSync, namespace: string, world: World): Judged {
  const all = linksOf(db, namespace);
  if (all.length === 0) return NOTHING;
  const ids = [...new Set(all.flatMap(link => [link.dependent_id, link.condition_id]))];
  const held = world.held(ids);
  const claims = world.claims(ids);
  const links = all.filter(link => held.has(link.dependent_id) || claims.has(link.dependent_id));
  const plans = new Map([...Map.groupBy(links, link => link.dependent_id)].map(([id, own]) =>
    [id, {required: own.filter(link => link.group_id === null), groups: alternatives(own.filter(link => link.group_id !== null), world.origins), own}]));
  const pending = new Set(plans.keys());
  let concluded = new Map<string, boolean>();
  const concludes = (id: string) => {
    let known = concluded.get(id);
    if (known === undefined) concluded.set(id, known = world.concludes(id, pending));
    return known;
  };
  const reason = ({condition_id: id, condition_version}: Link): Reason | null => {
    if (claims.has(id)) return pending.has(id) || !concludes(id) ? 'not_met' : null;
    if (held.get(id) !== condition_version) return 'left';
    return pending.has(id) ? 'not_met' : null;
  };
  const met = (link: Link) => reason(link) === null;
  for (let length = 1; length <= MAX_CHAIN && pending.size > 0; length++) {
    const now = [...pending].filter(id => {
      const {required, groups} = plans.get(id)!;
      return required.every(met) && (groups.length === 0 || groups.some(group => group.every(met)));
    });
    if (now.length === 0) break;
    for (const id of now) pending.delete(id);
    concluded = new Map();
  }
  const lapsed = new Map([...pending].map(id => {
    const {own} = plans.get(id)!;
    const fallen = own.flatMap(link => {
      const why = reason(link);
      return why === null ? [] : [{...link, reason: why}];
    });
    // Every condition is met and the note is not accredited: the chain is too long.
    return [id, fallen.length > 0 ? fallen : own.map(link => ({...link, reason: 'not_accredited' as const}))];
  }));
  return {links, lapsed, claims, reason};
}

// Whether `from` rests on `to`, through links and through the sources of the claims on the way.
export function reaches(links: Link[], from: string, to: string, sources: (id: string) => string[]): boolean {
  const next = Map.groupBy(links, link => link.dependent_id);
  const seen = new Set([from]);
  for (const id of seen) {
    if (id === to) return true;
    for (const link of next.get(id) ?? []) seen.add(link.condition_id);
    for (const source of sources(id)) seen.add(source);
  }
  return false;
}

export function put(db: DatabaseSync, namespace: string, link: Link) {
  db.prepare(`INSERT INTO dependencies VALUES(?,?,?,?,?,?) ON CONFLICT(namespace, dependent_id, condition_id) DO UPDATE
    SET condition_version=excluded.condition_version, group_id=excluded.group_id, recorded_at=excluded.recorded_at`)
    .run(namespace, link.dependent_id, link.condition_id, link.condition_version, link.group_id, link.recorded_at);
}

export function take(db: DatabaseSync, namespace: string, dependent: string, condition: string): boolean {
  return Number(db.prepare('DELETE FROM dependencies WHERE namespace=? AND dependent_id=? AND condition_id=?')
    .run(namespace, dependent, condition).changes) > 0;
}

// What a withdrawal or a correction says of what rested on it. Identifiers and counts, and nothing to do about them.
export type Rested = {declared: number; no_longer_current: number; record_ids: string[]; claim_ids: string[]; detail?: string};

export const NONE_DECLARED = 'NONE_DECLARED: nobody declared that something kept here rests on this one. ' +
  'It does not say that nothing does';
export const LINKED_TO_EARLIER = 'LINKED_TO_EARLIER_VERSION: what rests on it was linked with a version that a correction ' +
  'replaced, and waits to be linked with this one';

// `ids` are what left and the versions before it. `written` is what the write itself saved, which was not current before.
export function rested(before: Judged, after: Judged, ids: string[], written: string): Rested {
  const fell = [...after.lapsed.keys()].filter(id => id !== written && !before.lapsed.has(id));
  const declared = after.links.filter(link => ids.includes(link.condition_id)).length;
  const record_ids = fell.filter(id => !after.claims.has(id));
  return {declared, no_longer_current: record_ids.length, record_ids, claim_ids: fell.filter(id => after.claims.has(id)),
    ...(declared + fell.length === 0 && {detail: NONE_DECLARED})};
}
