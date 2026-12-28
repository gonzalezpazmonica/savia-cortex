// What the read tools say of a note beyond the fields of the store (docs/specs/SC-003-A3-record-fields.md): the first line
// a hit carries and the history of a note. It reads nothing itself.
import type { Version } from './history.ts';
import { IN_FORCE, MAX_HISTORY_BYTES, MAX_LINE, MAX_VERSIONS, STALE } from './mcp_schema.ts';
import { visible } from './proposal_view.ts';
import type { Reader } from './reads.ts';
import { CortexError, type Store } from './store.ts';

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

// Asked together, because each request compares the withdrawal ledger with the database. This many notes, of the
// longest text there can be, fit in the reply of one request (src/read_batch.ts).
const READ_AT_ONCE = 20;

/** The hits of a search with what a hit says of its note. One that left since the search was made is not a hit any more. */
export function withNotes(found: Record<string, unknown>, reader: Pick<Reader, 'batch'>): Record<string, unknown> {
  const asked = found.hits as Array<{record_id: string}>;
  const notes = new Map<string, Record<string, unknown>>();
  for (let from = 0; from < asked.length; from += READ_AT_ONCE) {
    const record_ids = asked.slice(from, from + READ_AT_ONCE).map(hit => hit.record_id);
    const [step] = reader.batch({schema_version: 1, steps: [{op: 'get', record_ids}]}).steps as Array<{records: Array<Record<string, unknown>>}>;
    for (const note of step!.records) if (note.status === 'current') notes.set(String(note.record_id), note);
  }
  const hits = asked.flatMap(hit => {
    const note = notes.get(hit.record_id);
    return note ? [{...hit, kind: note.kind, project: note.project, untrusted_first_line: firstLine(String(note.text))}] : [];
  });
  return {...found, ...(found.outcome === 'matches' && hits.length === 0 ? {outcome: 'nothing_relevant'} : {}), hits};
}

/** What cortex_get answers of a note: its published fields. Why it left and what replaced it are read in the terminal. */
export function noteData(note: ReturnType<Store['note']>) {
  const {record_id, version, source_ref, observed_at, recorded_at, text, withdrawn_at, kind, project, entered_via, principal} = note;
  return {record_id, version, source_ref, observed_at, recorded_at, text, withdrawn_at, kind, project, entered_via, principal};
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
