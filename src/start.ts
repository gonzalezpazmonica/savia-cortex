// SC-010 annex A3: the `start` and `history` steps of `cortex read`. `start` is what is given when a session
// begins: the same selection for every consumer, always saying how much it leaves out. `history` is the one step
// that gives a text a correction replaced. SC-027 annex A1 adds what waits for attention (src/attention.ts): a section
// of `start` when it is asked for, and the `due` step that gives all of it. Contract: docs/contracts/read-v1.md.
import { waitingFor } from './agenda.ts';
import * as attention from './attention.ts';
import { CortexError } from './errors.ts';
import { atStep, type Attention, meter, parseReadWithStart, ReadError, readCursor, type StartStep,
  writeCursor } from './read_batch.ts';
import { type Conflict, conflictsOf, currentNotes, keptNotes, READS, type ReadContext } from './reads.ts';
import * as review from './review.ts';
import { type Dict, fieldColumns, restoreMark, type Scope } from './schema.ts';
import type { Store } from './store.ts';

type Note = {number: number; record_id: string; recorded_at: string; observed_at: string;
  kind: string | null; project: string | null; text: string; cut?: true; text_bytes?: number; conflict?: Conflict};
// What is known of a note before its text is wanted again: `size` is what it takes of the budget, whole.
type Entry = {number: number; id: string; kind: string | null; size: number};
type Chosen = {entry: Entry; note: Note; size: number};

// Every note is counted as it goes in the reply, with its separator.
const sizeOf = (note: Note) => Buffer.byteLength(JSON.stringify(note), 'utf8') + 1;

// The note with as much of its text as fits in `room`, marked as cut; undefined when not even a character does.
function cut(note: Note, room: number): Note | undefined {
  const characters = Array.from(note.text);
  const marked = (length: number): Note => ({...note, text: characters.slice(0, length).join(''), cut: true,
    text_bytes: Buffer.byteLength(note.text, 'utf8')});
  let low = 0;
  let high = Math.min(characters.length - 1, room);
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (sizeOf(marked(middle)) <= room) low = middle;
    else high = middle - 1;
  }
  return low > 0 ? marked(low) : undefined;
}

// Oldest, newest, second oldest, second newest: however far a budget gets, it holds both ends.
function fromBothEnds<T>(items: T[]): T[] {
  return items.map((_, i) => items[i % 2 === 0 ? i / 2 : items.length - (i + 1) / 2]);
}

// Each asked kind with notes has an equal share of the budget. What a share does not use goes to the asked kinds in
// their order, and what is left after them to the other notes. A kind none of whose notes fits whole in its share
// gets one cut. When the budget has no room for a note of every kind, the last ones have no share.
function select(entries: Entry[], kinds: string[], budget: number, read: (entry: Entry) => Note): Chosen[] {
  const queues = kinds.map(kind => fromBothEnds(entries.filter(entry => entry.kind === kind))).filter(queue => queue.length > 0);
  const others = fromBothEnds(entries.filter(entry => entry.kind === null || !kinds.includes(entry.kind)));
  const chosen = new Map<number, Chosen>();
  let left = budget;
  const give = (entry: Entry, note: Note, size: number) => {
    left -= size - (chosen.get(entry.number)?.size ?? 0);
    chosen.set(entry.number, {entry, note, size});
  };
  // The least a share must be to hold something of a kind: its smallest note, or one character of the first.
  const needs = queues.map(queue => {
    const note = read(queue[0]);
    const shortest = {...note, text: Array.from(note.text)[0], cut: true as const, text_bytes: Buffer.byteLength(note.text, 'utf8')};
    return queue.reduce((least, entry) => Math.min(least, entry.size), sizeOf(shortest));
  });
  let sharing = queues.length;
  while (sharing > 1 && needs.slice(0, sharing).some(need => need > Math.floor(budget / sharing))) sharing--;
  const share = Math.floor(budget / Math.max(sharing, 1));
  for (const queue of queues.slice(0, sharing)) {
    let own = share;
    for (const entry of queue) {
      if (entry.size > own) continue;
      give(entry, read(entry), entry.size);
      own -= entry.size;
    }
    if (own === share) {
      const note = cut(read(queue[0]), share);
      if (note) give(queue[0], note, sizeOf(note));
    }
  }
  for (const entry of [...queues.flat(), ...others]) {
    const held = chosen.get(entry.number);
    if (held && !held.note.cut) continue;
    if (entry.size - (held?.size ?? 0) <= left) give(entry, read(entry), entry.size);
  }
  // Notes of no asked kind only, and none fits whole.
  if (chosen.size === 0 && others.length > 0) {
    const note = cut(read(others[0]), budget);
    if (note) give(others[0], note, sizeOf(note));
  }
  const rank = (entry: Entry) => entry.kind !== null && kinds.includes(entry.kind) ? kinds.indexOf(entry.kind) : kinds.length;
  return [...chosen.values()].sort((a, b) => rank(a.entry) - rank(b.entry) || a.entry.number - b.entry.number);
}

// The delivered notes that have an earlier text to show through `history`; `withheld` are the replaced texts
// that the database holds and `history` does not give.
function withEarlier({db, namespace}: ReadContext, ids: string[], withheld: string[]): number {
  if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='superseded_texts'").get()) return 0;
  return Number(db.prepare(`SELECT count(DISTINCT s.new_id) AS n FROM supersessions s
    JOIN superseded_texts t ON t.namespace=s.namespace AND t.id=s.old_id
    WHERE s.namespace=? AND s.new_id IN (SELECT value FROM json_each(?))
      AND s.old_id NOT IN (SELECT value FROM json_each(?))`)
    .get(namespace, JSON.stringify(ids), JSON.stringify(withheld))!.n);
}

function startStep(context: ReadContext, asked: Extract<StartStep, {op: 'start'}>, named: ReadonlySet<string>,
    withheld: () => string[]) {
  const {db, namespace} = context;
  const {project, kinds, max_bytes} = asked;
  const current = currentNotes(db, namespace, named);
  const columns = `rowid AS number, id AS record_id, recorded_at, observed_at, ${fieldColumns(db).labels}, text`;
  const one = db.prepare(`SELECT ${columns} FROM records WHERE rowid=?`);
  // SC-019 annex A1: part of the note, so that it counts in `max_bytes` as all of it does. So does the mark of its date (SC-034).
  const conflicts = conflictsOf(context);
  const mark = review.marker(context);
  const marked = (row: object): Note => {
    const note = {...row, ...mark((row as Note).record_id)} as Note;
    const conflict = conflicts.get(note.record_id);
    return conflict ? {...note, conflict} : note;
  };
  const read = (entry: Entry) => marked(one.get(entry.number)!);

  // Sizes only: the texts are read again for the notes that are given.
  const entries: Entry[] = [];
  let other_projects = 0;
  for (const row of db.prepare(`SELECT ${columns} FROM records WHERE +namespace=? AND ${current.sql} ORDER BY rowid`)
    .iterate(namespace, ...current.bind)) {
    const note = marked(row);
    if (note.project !== null && note.project !== project) other_projects++;
    else entries.push({number: note.number, id: note.record_id, kind: note.kind, size: sizeOf(note)});
  }

  let chosen: Chosen[];
  let rest: Dict | null;
  const again = {op: 'start', project, kinds, max_bytes, all: true};
  if (!asked.all) {
    chosen = select(entries, kinds, max_bytes, read);
    rest = chosen.length < entries.length || chosen.some(held => held.note.cut) ? again : null;
  } else {
    // Every note of the scope in the order in which it was saved, as many as fit in each reply.
    const listing = {namespace, project, source_ref: 'start', mark: restoreMark(db) ?? ''};
    let after = 0;
    if (asked.cursor !== undefined) {
      const anchor = readCursor(listing, asked.cursor);
      if (db.prepare('SELECT id FROM records WHERE rowid=? AND namespace=?').get(anchor.position, namespace)?.id !== anchor.id) {
        throw new CortexError('STALE_CURSOR');
      }
      after = anchor.position;
    }
    const pending = entries.filter(entry => entry.number > after);
    chosen = [];
    let left = max_bytes;
    for (const entry of pending) {
      if (entry.size <= left) {
        chosen.push({entry, note: read(entry), size: entry.size});
        left -= entry.size;
        continue;
      }
      // One larger than the whole budget is given cut, so that the pages go on.
      const note = chosen.length === 0 ? cut(read(entry), left) : undefined;
      if (note) chosen.push({entry, note, size: sizeOf(note)});
      break;
    }
    const last = chosen.at(-1)?.entry;
    rest = last && chosen.length < pending.length ?
      {...again, cursor: writeCursor(listing, {position: last.number, id: last.id})} : null;
  }

  // The asked kinds first, also those without notes, then the rest of what there is.
  const names = [...new Set<string | null>([...kinds, ...entries.map(entry => entry.kind)])];
  const count = (list: Entry[], kind: string | null) => list.filter(entry => entry.kind === kind).length;
  const given = chosen.map(held => held.entry);
  const totals = names.map(kind => {
    const total = count(entries, kind);
    const delivered = count(given, kind);
    return {kind, total, delivered, omitted: total - delivered};
  });
  return {op: 'start', project, total: entries.length, omitted: entries.length - chosen.length,
    cut: chosen.filter(held => held.note.cut).length, totals, other_projects,
    with_earlier_versions: withEarlier(context, given.map(entry => entry.id), withheld()),
    bytes: chosen.reduce((sum, held) => sum + held.size, 0), max_bytes, rest, notes: chosen.map(held => held.note),
    ...review.report(context, current, project)};
}

// How much of a text and how many changes the section of `start` shows of one petition.
const SHOWN = 200;
const SHOWN_CHANGES = 3;
// What is shown of them, less and less, until the first petition fits: one of them must not leave the section empty.
const SHORTER = [[SHOWN_CHANGES, SHOWN], [1, SHOWN], [1, 40], [1, 0]] as const;

function shortened(whole: attention.Item, changes: number, length: number): attention.Item {
  const characters = Array.from(whole.untrusted_text ?? '');
  if (characters.length <= length && whole.changes.length <= changes) return whole;
  return {...whole, changes: whole.changes.slice(0, changes),
    ...(whole.untrusted_text !== undefined && {untrusted_text: characters.slice(0, length).join('')}), cut: true};
}

const due = (context: ReadContext, named: ReadonlySet<string>, project: string) =>
  waitingFor(context, keptNotes(context.db, context.namespace, named), project);

// How many wait, by kind, and the first of them that fit, cut short. The bytes are its own: it
// takes nothing from those of the notes.
function attentionSection(context: ReadContext, asked: Attention, project: string, named: ReadonlySet<string>, principal: string) {
  const {items: all, ...found} = due(context, named, project);
  const items: attention.Item[] = [];
  let bytes = 0;
  for (const whole of all) {
    let item = whole;
    let size = 0;
    for (const [changes, length] of SHORTER) {
      item = shortened(whole, changes, length);
      size = Buffer.byteLength(JSON.stringify(item), 'utf8') + 1;
      // Only the first one is cut further.
      if (items.length > 0 || size <= asked.max_bytes) break;
    }
    if (bytes + size > asked.max_bytes) break;
    bytes += size;
    items.push(item);
  }
  const waiting = asked.proposals === undefined ? undefined : attention.waiting(context, principal, asked.proposals);
  return {authorizes_action: false, notice: attention.NOTICE, ...found, items, omitted: all.length - items.length, bytes,
    max_bytes: asked.max_bytes, rest: items.length < all.length || items.some(item => item.cut) ? {op: 'due', project} : null,
    proposals: waiting === undefined ? {counted: false} : {counted: true, waiting}};
}

type History = ReturnType<Store['history']>;

// Every page of `history`, read from the snapshot of the request.
function allVersions(context: ReadContext, record_id: string): History {
  const versions: History = [];
  for (let skip: number | null = 0; skip !== null;) {
    const page: ReturnType<typeof READS.history> = READS.history(context, {record_id, skip});
    versions.push(...page.versions);
    skip = page.next;
  }
  return versions;
}

// The versions of one note, from the oldest to the one in force. Of a note that was retired nothing is given: it
// is asked by any of its versions and answered by what is left of the last one.
function historyStep(record_id: string, versions: History) {
  const asked = versions.find(version => version.record_id === record_id);
  const last = versions.filter(version => version.replaced_by === null);
  const status = !asked ? 'not_found' : last.every(version => version.state === 'withdrawn') ? 'withdrawn' : 'found';
  return {op: 'history', record_id, status, versions: status !== 'found' ? [] :
    versions.map(({source_ref, entered_via, principal, reason_code, via, ...version}) => version)};
}

type Input = {request: Dict; principal: string; withheld: () => string[]; warnings: () => object[]};

// Answers a request that has a `start` or a `history` step, all its steps from one snapshot. The other steps are
// those of `batch`, asked one by one inside this transaction.
function withStart(context: ReadContext, data: Dict) {
  const {request, principal, withheld, warnings} = data as unknown as Input;
  const steps = parseReadWithStart(request);
  const {db} = context;
  const take = meter();
  // Asked once for all the `start` steps: it reads the ledgers and warns of what it finds.
  let kept: string[] | undefined;
  const keptBack = () => kept ??= withheld();
  db.exec('BEGIN');
  try {
    const named = context.hiddenByLedger();
    const inside: ReadContext = {...context, hiddenByLedger: () => named, db: {
      prepare: (sql: string) => db.prepare(sql),
      exec: (sql: string) => { if (sql !== 'BEGIN' && sql !== 'COMMIT') db.exec(sql); },
    } as ReadContext['db']};
    const answers = steps.map((step, index) => atStep(index, () => {
      if (step.op === 'start') {
        const notes = startStep(inside, step, named, keptBack);
        return take(index, step.attention === undefined ? notes :
          {...notes, attention: attentionSection(inside, step.attention, step.project, named, principal)});
      }
      if (step.op === 'due') {
        return take(index, {op: step.op, project: step.project, authorizes_action: false, notice: attention.NOTICE,
          ...due(inside, named, step.project),
          ...review.report(inside, currentNotes(db, context.namespace, named), step.project)});
      }
      if (step.op === 'history') return take(index, historyStep(step.record_id, allVersions(inside, step.record_id)));
      try {
        return take(index, READS.batch(inside, {schema_version: 1, steps: [(request.steps as unknown[])[index]]}).steps[0]);
      } catch (error) {
        // `batch` saw a request of one step.
        if (error instanceof ReadError) throw new ReadError(error.code, {...error.context, step: index});
        throw error;
      }
    }));
    // The warnings are part of the reply, so of its limit; past it, the last step is named.
    return {schema_version: 1, steps: answers, warnings: take(steps.length - 1, warnings())};
  } finally {
    db.exec('COMMIT');
  }
}

Object.assign(READS, {withStart});

// What `cortex read` answers. A request with a `start`, a `history` or a `due` step also carries the warnings of the
// database in the reply, so that a consumer that drops stderr still has them.
export function readRequest(store: Store, scope: Scope, request: unknown) {
  const reader = store.reader(scope) as ReturnType<Store['reader']> & {withStart: (input: Input) => object};
  if (!parseReadWithStart(request).some(step => step.op === 'start' || step.op === 'history' || step.op === 'due')) return reader.batch(request);
  return reader.withStart({request: request as Dict, principal: scope.principal,
    withheld: () => store.withheldVersions(scope.namespace), warnings: () => store.warnings});
}
