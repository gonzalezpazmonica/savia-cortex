// Writing one link «this is in force only while that is» (SC-007 annex A7), inside a transaction of the caller: that of
// `cortex depends add`, and that of the yes to a link that a program proposed (SC-036).
import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import * as claims from './claims.ts';
import { MAX_CONDITIONS, put, reaches, take } from './dependencies.ts';
import { CortexError } from './errors.ts';
import { isReplaced, replacedBy } from './history.ts';
import { keptNotes } from './reads.ts';

// What is there under these identifiers: a note that has not left, at its version, or a claim. What does not exist and what
// is of another namespace are refused alike, before anything else is said.
export function versions(db: DatabaseSync, namespace: string, named: ReadonlySet<string>, ids: string[]): number[] {
  const kept = keptNotes(db, namespace, named);
  const record = db.prepare('SELECT 1 FROM records WHERE namespace=? AND id=?');
  const here = db.prepare(`SELECT version FROM records WHERE namespace=? AND id=? AND ${kept.sql}`);
  const isNote = ids.map(id => record.get(namespace, id) !== undefined);
  if (ids.some((id, i) => !isNote[i] && !claims.claimRow(db, namespace, id))) throw new CortexError('NOT_FOUND');
  return ids.map((id, i) => {
    if (!isNote[i]) return 1;
    const row = here.get(namespace, id, ...kept.bind);
    if (row) return Number(row.version);
    if (!named.has(id) && isReplaced(db, namespace, id)) {
      throw new CortexError('STALE_VERSION', 'REPLACED: one of them was corrected. Nothing was written. Use the note that ' +
        'replaced it: cortex depends list gives its identifier in "current"');
    }
    throw new CortexError('ALREADY_REVOKED');
  });
}

// What writing a link would do, or the refusal that it would meet. Reads only, so that whoever proposes a link or shows one
// says what a yes would do by the very checks of the yes.
function planLink(db: DatabaseSync, namespace: string, named: ReadonlySet<string>, id: string, condition: string, group?: string,
                  expected?: [number, number]) {
  const [version, condition_version] = versions(db, namespace, named, [id, condition]);
  if (expected && (expected[0] !== version || expected[1] !== condition_version)) throw new CortexError('STALE_VERSION');
  const {links} = claims.conditions(db, namespace, named);
  const sources = (name: string) => claims.claimRow(db, namespace, name) === undefined ? [] :
    [...claims.refsOf(db, namespace, name).map(ref => ref.record_id), ...claims.statementSources(db, namespace, name)];
  if (reaches(links, condition, id, sources)) {
    throw new CortexError('INVALID_INPUT', 'CIRCLE: the condition already rests on it. Nothing was written');
  }
  const own = links.filter(link => link.dependent_id === id);
  const held = own.find(link => link.condition_id === condition);
  // Linked with a new version, it no longer waits for the old ones.
  const before = new Set(replacedBy(db, namespace, [condition]));
  const old = own.filter(link => before.has(link.condition_id));
  const groups = new Set((held ? [held] : old).map(link => link.group_id));
  const group_id = group ?? (groups.size === 1 ? [...groups][0]! : null);
  const already = held !== undefined && held.group_id === group_id && old.length === 0;
  if (!already && own.length - old.length + (held ? 0 : 1) > MAX_CONDITIONS) throw new CortexError('LIMIT_EXCEEDED');
  return {old, group_id, condition_version: condition_version!, already};
}

// The refusal that the yes to a proposed link would meet now; undefined if it would link.
export function linkRefusal(db: DatabaseSync, namespace: string, named: ReadonlySet<string>, payload: Record<string, unknown>): CortexError | undefined {
  try {
    planLink(db, namespace, named, String(payload.record_id), String(payload.condition_id), undefined,
      [Number(payload.expected_version), Number(payload.condition_version)]);
  } catch (error) {
    if (error instanceof CortexError) return error;
    throw error;
  }
}

// `expected`: the versions of both that the person saw, when they said yes to a proposal. `relinked` are the earlier
// versions of the condition that are no longer waited for, and `already` says that the link was there as it is.
export function addLink(db: DatabaseSync, namespace: string, named: ReadonlySet<string>, id: string, condition: string, group?: string,
                        expected?: [number, number]): {relinked: string[]; already: boolean} {
  const {old, group_id, condition_version, already} = planLink(db, namespace, named, id, condition, group, expected);
  if (already) return {relinked: [], already: true};
  for (const link of old) take(db, namespace, id, link.condition_id);
  put(db, namespace, {dependent_id: id, condition_id: condition, condition_version, group_id,
    recorded_at: new Date().toISOString()});
  return {relinked: old.map(link => link.condition_id), already: false};
}

// The yes to a proposed link: between two notes, at the versions the person saw.
export function linkNotes(db: DatabaseSync, namespace: string, named: ReadonlySet<string>, payload: Record<string, unknown>) {
  const [id, condition] = [String(payload.record_id), String(payload.condition_id)];
  addLink(db, namespace, named, id, condition, undefined, [Number(payload.expected_version), Number(payload.condition_version)]);
  return {record_id: id, version: Number(payload.expected_version), receipt: randomUUID()};
}
