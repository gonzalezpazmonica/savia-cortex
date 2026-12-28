// What the read tools say of a note beyond the fields of the store (docs/specs/SC-003-A3-record-fields.md): the first line
// a hit carries and the history of a note. It reads nothing itself.
import type { Version } from './history.ts';
import { IN_FORCE, MAX_HISTORY_BYTES, MAX_LINE, MAX_VERSIONS, STALE } from './mcp_schema.ts';
import { visible } from './proposal_view.ts';
import { CortexError } from './store.ts';

/** The first line of a text with something in it, at most MAX_LINE long, with every hidden character written out. */
export function firstLine(value: string): string {
  const line = value.split(/[\n\v\f\r\u0085\u2028\u2029]/).map(part => part.trim()).find(part => part !== '') ?? '';
  const {shown, escaped} = visible(line, true);
  if (shown.length <= MAX_LINE) return shown;
  // Cut between whole characters, and never inside an escape of ours.
  let cut = '';
  for (const unit of shown.match(escaped > 0 ? /\\u\{[0-9A-F]+\}|\\\\|[^]/gu : /[^]/gu)!) {
    if (cut.length + unit.length >= MAX_LINE) break;
    cut += unit;
  }
  return cut + '…';
}

type Noted = {version: number; text: string | null; kind: string | null; project: string | null};

/** The hits of a search with what a hit says of its note. One that left since the search was made is not a hit any more. */
export function withNotes(found: Record<string, unknown>, read: (id: string) => Noted): Record<string, unknown> {
  const hits = (found.hits as Array<{record_id: string}>).flatMap(hit => {
    const {version, text, kind, project} = read(hit.record_id);
    return version !== 1 || text === null ? [] : [{...hit, kind, project, untrusted_first_line: firstLine(text)}];
  });
  return {...found, ...(found.outcome === 'matches' && hits.length === 0 ? {outcome: 'nothing_relevant'} : {}), hits};
}

/**
 * What cortex_history answers of the versions of a note, oldest first. A withdrawn note, or one with no version in
 * force, is answered as one that does not exist; a withdrawn version of another is left out without saying so.
 */
export function historyData(versions: Version[], id: string) {
  const asked = versions.find(version => version.record_id === id);
  const current = versions.find(version => version.state === 'current');
  if (!asked || asked.state === 'withdrawn' || !current) throw new CortexError('NOT_FOUND');
  const given = versions.filter(version => version.state !== 'withdrawn' && version.text !== null);
  let bytes = 0;
  // From the newest: the one in force always fits.
  const kept = given.toReversed().slice(0, MAX_VERSIONS)
    .filter(version => (bytes += Buffer.byteLength(version.text!, 'utf8')) <= MAX_HISTORY_BYTES).reverse();
  return {
    versions: kept.map(({record_id, state, text, kind, project, source_ref, observed_at, recorded_at, replaced_at}) => ({
      record_id, validity: state === 'current' ? IN_FORCE : STALE, text, kind, project, source_ref, observed_at, recorded_at,
      replaced_at: state === 'current' ? null : replaced_at,
    })),
    truncated: kept.length < given.length,
  };
}
