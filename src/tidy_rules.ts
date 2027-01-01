// SC-020: what the rules find to tidy, with no model and no network: notes that say the very same, almost the same, or
// give a limit whose date has passed. It only proposes, into the tray (src/tidy_store.ts), and only when it is asked to.
// What a card adds to its two notes (which one stays and why, which words change) is worked out when it is shown and kept
// nowhere. docs/contracts/tidy-v0.md describes it.
import type { Scope } from './schema.ts';
import { loose, type Store, type TidyNote } from './store.ts';
import { hasHidden, same as sameValidity, type Validity } from './validity.ts';
import type { Card } from './tidy_apply.ts';
import type { Candidate, Kind, Pass, Summary, TidyStore } from './tidy_store.ts';

type Note = Pick<TidyNote, 'record_id' | 'version' | 'text' | 'source_ref' | 'recorded_at' | 'kind' | 'project' | 'entered_via' | 'principal'> & Validity;

export type Report = {notes: number; compared: number; possible: number; added: number; waiting: number; kinds: Summary['kinds'];
  left_out: number; apart: number; other_kind: number; contradictions: 'not_searched'};

// Almost equal: this many words changed at most, and at least this many the same.
const MAX_CHANGED = 2;
const enoughInCommon = (common: number, changed: number) => common >= Math.max(3, 2 * changed);
// A note is in this many cards of almost equal ones at most, so that notes made from one mould do not fill the tray.
const MAX_CARDS_PER_NOTE = 5;
// What `propose` takes at once.
const CHUNK = 4096;

// ── Words ──────────────────────────────────────────────────────────────────

// Punctuation at the ends of a word is not part of it. Signs that are part of a figure (-, +, %, €) are.
const EDGES = /^[.,;:!?¡¿"'«»“”‘’()[\]{}…]+|[.,;:!?¡¿"'«»“”‘’()[\]{}…]+$/gu;
type Word = {shown: string; lower: string; fold: string};
const wordsOf = (text: string): Word[] => text.normalize('NFC').split(/\s+/u).map(word => word.replace(EDGES, '')).filter(Boolean)
  .map(shown => ({shown, lower: shown.toLowerCase(), fold: loose(shown)}));
// The same for two texts that differ only in spaces, capitals, accents or a final full stop.
const spacingKey = (text: string) => loose(text).replace(/[ .]+$/u, '');

type Diff = {changed: number; common: number; replaced: Array<[Word, Word]>; removed: Word[]; added: Word[]; accents: Array<[Word, Word]>};
// Past this many words that differ between the common start and end, two texts are not looked into.
const MAX_MIDDLE = 1000;

// The fewest words to change, add or take out to go from one to the other, accents and capitals aside. Given `most`, two
// texts further apart than that are not looked into, and only the cells near the diagonal are worked out.
function diff(a: Word[], b: Word[], most = Infinity): Diff | undefined {
  const out: Diff = {changed: 0, common: 0, replaced: [], removed: [], added: [], accents: []};
  const same = (x: Word, y: Word) => {
    out.common++;
    if (x.lower !== y.lower) out.accents.push([x, y]);
  };
  let start = 0, endA = a.length, endB = b.length;
  while (start < endA && start < endB && a[start].fold === b[start].fold) { same(a[start], b[start]); start++; }
  while (endA > start && endB > start && a[endA - 1].fold === b[endB - 1].fold) same(a[--endA], b[--endB]);
  const x = a.slice(start, endA), y = b.slice(start, endB);
  if (x.length > MAX_MIDDLE || y.length > MAX_MIDDLE || Math.abs(x.length - y.length) > most) return undefined;
  // A path of `most` changes at most never leaves the `band` cells at each side of the diagonal. Row `i` keeps those only.
  const band = Math.min(most, Math.max(x.length, y.length));
  const cost: number[][] = [];
  const at = (i: number, j: number) => cost[i][j - i + band] ?? Infinity;
  const step = (i: number, j: number) => at(i - 1, j - 1) + (x[i - 1].fold === y[j - 1].fold ? 0 : 1);
  for (let i = 0; i <= x.length; i++) {
    cost.push(new Array<number>(2 * band + 1).fill(Infinity));
    let least = Infinity;
    for (let j = Math.max(0, i - band); j <= Math.min(y.length, i + band); j++) {
      const value = i === 0 ? j : j === 0 ? i : Math.min(step(i, j), at(i - 1, j) + 1, at(i, j - 1) + 1);
      cost[i][j - i + band] = value;
      least = Math.min(least, value);
    }
    if (least > most) return undefined;
  }
  out.changed = at(x.length, y.length);
  if (out.changed > most) return undefined;
  for (let i = x.length, j = y.length; i > 0 || j > 0;) {
    if (i > 0 && j > 0 && at(i, j) === step(i, j)) {
      i--, j--;
      if (x[i].fold === y[j].fold) same(x[i], y[j]);
      else out.replaced.unshift([x[i], y[j]]);
    } else if (i > 0 && at(i, j) === at(i - 1, j) + 1) out.removed.unshift(x[--i]);
    else out.added.unshift(y[--j]);
  }
  return out;
}

const NEGATIONS = new Set(['no', 'ni', 'nunca', 'jamas', 'tampoco', 'nada', 'nadie', 'ningun', 'ninguno', 'ninguna', 'sin']);

// A word that leaves one place and turns up in another: «Ana debe a Luis», «Luis debe a Ana».
function moved({replaced, removed, added}: Diff): boolean {
  const left = new Set([...replaced.map(([word]) => word), ...removed].map(word => word.fold));
  return [...replaced.map(([, word]) => word), ...added].some(word => left.has(word.fold));
}

// An accent («pago», «pagó»), a negation, a figure or the order of the words that changes may turn what the note says.
function maySayOtherwise(changes: Diff): boolean {
  const {replaced, removed, added, accents} = changes;
  return accents.length > 0 || moved(changes) ||
    [...replaced.flat(), ...removed, ...added].some(word => NEGATIONS.has(word.fold) || /\p{N}/u.test(word.fold));
}

// ── A limit that has passed ────────────────────────────────────────────────

const MONTHS: Record<string, number> = {enero: 1, febrero: 2, marzo: 3, abril: 4, mayo: 5, junio: 6, julio: 7, agosto: 8, septiembre: 9,
  setiembre: 9, octubre: 10, noviembre: 11, diciembre: 12};
const MONTH = Object.keys(MONTHS).join('|');
const LIMIT = /(?<!\p{L})(?:hasta\s+el|vencen?\s+el|caducan?\s+el|v[aá]lid[oa]s?\s+hasta(?:\s+el)?)(?!\p{L})/gu;
const BEFORE_DATE = String.raw`^\s*(?:d[ií]a\s+)?(?:(?:lunes|martes|mi[eé]rcoles|jueves|viernes|s[aá]bado|domingo),?\s+)?(?:d[ií]a\s+)?`;
const ORDINAL = String.raw`(?:\.?[º°])?`;
// Day, month and year, the three of them: «30 de junio de 2026», «30/06/2026», «30-06-2026» or «2026-06-30».
const FULL_DATE = new RegExp(BEFORE_DATE + String.raw`(?:(\d{1,2})${ORDINAL}\s+de\s+(${MONTH})\s+(?:de|del)\s+(\d{4})|` +
  String.raw`(\d{1,2})([/-])(\d{1,2})\5(\d{4})|(\d{4})-(\d{2})-(\d{2}))(?![\p{L}\p{N}]|[/-]\d)`, 'u');
const SOME_DATE = new RegExp(BEFORE_DATE + String.raw`(?:\d{1,2}${ORDINAL}(?:\s+de\s+(?:${MONTH})|[/.-]\d)|\d{4}[/.-]\d|(?:${MONTH})(?!\p{L}))`, 'u');
const NEGATED = /(?<!\p{L})(?:no|nunca|ni|tampoco|jam[aá]s)(?!\p{L})/u;

// The full dates of the limits that the text gives. Doubt is a no: a limit without a year, a day that does not exist or one
// that a negation turns around («no abre hasta el…») leaves the whole text without any.
function limits(text: string): Date[] {
  const lower = text.normalize('NFC').toLowerCase();
  const found: Date[] = [];
  for (const limit of lower.matchAll(LIMIT)) {
    const rest = lower.slice(limit.index + limit[0].length);
    const date = FULL_DATE.exec(rest);
    if (!date) {
      if (SOME_DATE.test(rest)) return [];
      continue;
    }
    if (NEGATED.test(lower.slice(0, limit.index).split(/[.!?;…](?=\s)|\n/u).at(-1)!)) return [];
    const [, d1, name, y1, d2, , m2, y2, y3, m3, d3] = date;
    const [year, month, day] = [Number(y1 ?? y2 ?? y3), name ? MONTHS[name] : Number(m2 ?? m3), Number(d1 ?? d2 ?? d3)];
    const read = new Date(year, month - 1, day);
    // A day that does not exist is not a date.
    if (read.getMonth() !== month - 1 || read.getDate() !== day) return [];
    found.push(read);
  }
  return found;
}

// Whether the text gives limits with a full date and all of them are before today.
export function limitPassed(text: string, now: Date): boolean {
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const found = limits(text);
  return found.length > 0 && found.every(date => date.getTime() < today);
}

// SC-034: the day that the text writes as its limit, when it writes one and only one.
export function writtenLimit(text: string): string | undefined {
  const two = (value: number) => String(value).padStart(2, '0');
  const days = [...new Set(limits(text).map(date => `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`))];
  return days.length === 1 ? days[0] : undefined;
}

// ── What a card says besides its notes ─────────────────────────────────────

// A sentence of ours and, apart from it, the words that come from the notes, which whoever shows them treats as data.
export type Remark = {says: string; words?: string};

const byPerson = (note: Note) => note.entered_via === 'form' || note.entered_via === 'terminal';

export function remarks({kind, stays, notes}: Card): Remark[] {
  if (notes.length !== 2) return [];
  const [a, b] = notes;
  const said: Remark[] = [];
  if (stays !== null) {
    const [kept, other] = a.record_id === stays ? [a, b] : [b, a];
    if (byPerson(kept) && !byPerson(other)) said.push({says: 'Se queda esa porque la aprobó una persona.'});
    else if (byPerson(kept) === byPerson(other) && kept.recorded_at <= other.recorded_at) said.push({says: 'Se queda esa porque es la más antigua.'});
  }
  const changes = kind === 'similar' ? diff(wordsOf(a.text), wordsOf(b.text)) : undefined;
  if (changes) {
    const lines = [...[...changes.accents, ...changes.replaced].map(([x, y]) => `${x.shown} → ${y.shown}`),
      ...changes.removed.map(word => `solo en la primera: ${word.shown}`), ...changes.added.map(word => `solo en la segunda: ${word.shown}`)];
    if (lines.length > 0) said.push({says: 'Cambian estas palabras, de la primera nota a la segunda:', words: lines.join('\n')});
    if (/\.\s*$/u.test(a.text) !== /\.\s*$/u.test(b.text)) said.push({says: 'Cambia el punto final.'});
    if (maySayOtherwise(changes)) said.push({says: 'Ojo: puede cambiar el sentido (un acento, un «no», una cifra o el orden de las palabras).'});
  }
  if (a.source_ref === b.source_ref) said.push({says: 'Las dos dicen venir de la misma fuente.'});
  return said;
}

// ── Looking ────────────────────────────────────────────────────────────────

// Every note that is served, by the one rule of the reads (src/reads.ts), oldest first.
export function currentNotes(main: Store, scope: Scope): Note[] {
  const read = main.reader(scope);
  const notes: Note[] = [];
  let limit = 500;
  for (let cursor: string | null | undefined; cursor !== null;) {
    try {
      const [step] = read.batch({schema_version: 1, steps: [{op: 'list', limit, text: true, ...(cursor && {cursor})}]}).steps as
        Array<{next_cursor: string | null; records: Note[]}>;
      notes.push(...step.records);
      cursor = step.next_cursor;
    } catch (error) {
      // Long notes: fewer at a time.
      if ((error as {code?: string}).code !== 'LIMIT_EXCEEDED' || limit === 1) throw error;
      limit = Math.ceil(limit / 2);
    }
  }
  return notes;
}

// `older` and `newer` are positions among the notes.
type Near = {older: number; newer: number; reason: 'spacing_or_accents' | 'few_words'; changed: number; common: number; warns: boolean};
type Entry = {note: Note; words: Word[]; key: string};

function nearness(a: Entry, b: Entry): Omit<Near, 'older' | 'newer'> | undefined {
  const spacing = a.key === b.key;
  if (!spacing && Math.abs(a.words.length - b.words.length) > MAX_CHANGED) return undefined;
  // Written another way, their words are the same: no change in either of the two reasons goes past MAX_CHANGED.
  const changes = diff(a.words, b.words, MAX_CHANGED);
  if (!changes) return undefined;
  const {changed, common} = changes;
  // Only punctuation changes: none of the two reasons would be true.
  if (!spacing && (changed === 0 || !enoughInCommon(common, changed))) return undefined;
  return {reason: spacing ? 'spacing_or_accents' : 'few_words', changed, common, warns: maySayOtherwise(changes)};
}

// What the rules propose, the clearest first: the very same, then spaces and accents, then passed dates, then a few words.
function find(notes: Note[], now: Date, clean: (note: Note) => boolean) {
  // The very same note: text, kind, project, identity, and where it holds and what for. Without an identity nothing says that two are of one person.
  const same = new Map<string, number[]>();
  notes.forEach((note, i) => {
    const key = note.principal === null ? String(i) : JSON.stringify([note.text.normalize('NFC'), note.kind, note.project, note.principal, note.scope, note.use]);
    const held = same.get(key);
    if (held) held.push(i); else same.set(key, [i]);
  });
  const ref = (i: number) => ({record_id: notes[i].record_id, version: notes[i].version});
  const repeated: Candidate[] = [];
  const firsts: number[] = [];
  // Of every note that is one of several copies, the one of them that stays.
  const stays = new Map<string, string>();
  let compared = 0;
  for (const members of same.values()) {
    // The one that stays: approved by a person before one that was not, and then the oldest.
    const [kept] = members.toSorted((i, j) => Number(byPerson(notes[j])) - Number(byPerson(notes[i])) ||
      (notes[i].recorded_at < notes[j].recorded_at ? -1 : notes[i].recorded_at > notes[j].recorded_at ? 1 : i - j));
    firsts.push(kept);
    if (members.length > 1) for (const i of members) stays.set(notes[i].record_id, notes[kept].record_id);
    compared += members.length - 1;
    for (const i of members) if (i !== kept) repeated.push({kind: 'repeated', reason: 'same_text', notes: [ref(kept), ref(i)]});
  }
  firsts.sort((a, b) => a - b);

  // Of each set of copies, only the one that stays is compared with the rest.
  const entries = new Map<number, Entry>(firsts.map(i => [i, {note: notes[i], words: wordsOf(notes[i].text), key: spacingKey(notes[i].text)}]));
  const uses = new Map<string, number>();
  for (const {words} of entries.values()) for (const fold of new Set(words.map(word => word.fold))) uses.set(fold, (uses.get(fold) ?? 0) + 1);
  // With at most MAX_CHANGED words changed, one of any MAX_CHANGED + 1 different words of a note is also in the other one.
  // So the pairs that share none of its rarest ones are known to be apart without reading them, and none is lost.
  const withWord = new Map<string, number[]>();
  const withKey = new Map<string, number[]>();
  const add = (map: Map<string, number[]>, key: string, i: number) => {
    const held = map.get(key);
    if (held) held.push(i); else map.set(key, [i]);
  };
  const spacing: Near[] = [];
  const few: Near[] = [];
  let apart = 0, otherKind = 0;
  for (const [i, entry] of entries) {
    const folds = [...new Set(entry.words.map(word => word.fold))];
    const others = new Set(withKey.get(entry.key));
    for (const fold of folds.toSorted((a, b) => uses.get(a)! - uses.get(b)!).slice(0, MAX_CHANGED + 1)) {
      for (const j of withWord.get(fold) ?? []) others.add(j);
    }
    compared += others.size;
    for (const j of others) {
      const other = entries.get(j)!;
      const near = nearness(other, entry);
      if (!near) continue;
      const [a, b] = [other.note, entry.note];
      // SC-036: what holds in one place, or for one use, does not take the place of what holds in another.
      if (!sameValidity(a, b)) continue;
      // Keeping one of two persons or projects would need to know how they are related, and nothing says it.
      const unrelated = a.principal === null || a.principal !== b.principal || a.project !== b.project;
      if (!unrelated && a.kind === b.kind) (near.reason === 'few_words' ? few : spacing).push({older: j, newer: i, ...near});
      // What is only counted is counted without the notes that hold a withdrawn text.
      else if (clean(a) && clean(b)) unrelated ? apart++ : otherKind++;
    }
    for (const fold of folds) add(withWord, fold, i);
    add(withKey, entry.key, i);
  }

  const cardsOf = new Map<number, number>();
  const absorbed = new Set<number>();
  const card = ({older, newer, reason}: Near): Candidate => {
    for (const i of [older, newer]) cardsOf.set(i, (cardsOf.get(i) ?? 0) + 1);
    return {kind: 'similar', reason, notes: [ref(older), ref(newer)]};
  };
  const order = (a: Near, b: Near) => Number(a.warns) - Number(b.warns) || a.changed - b.changed || b.common - a.common ||
    a.older - b.older || a.newer - b.newer;
  // Several ways of writing one text are each set against the oldest, and no more.
  const written = spacing.sort((a, b) => a.older - b.older || a.newer - b.newer).filter(pair => {
    if (absorbed.has(pair.older) || absorbed.has(pair.newer)) return false;
    absorbed.add(pair.newer);
    return true;
  }).sort(order).map(card);
  const changed: Candidate[] = [];
  for (const pair of few.sort(order)) {
    if (absorbed.has(pair.older) || absorbed.has(pair.newer)) continue;
    if ([pair.older, pair.newer].some(i => (cardsOf.get(i) ?? 0) >= MAX_CARDS_PER_NOTE)) continue;
    changed.push(card(pair));
  }

  const past: Candidate[] = firsts.filter(i => limitPassed(notes[i].text, now))
    .map(i => ({kind: 'past_date', reason: 'date_passed', notes: [ref(i)]}));

  return {candidates: [...repeated, ...written, ...past, ...changed], compared, apart, otherKind, stays};
}

// Looks at every note in force and leaves in the tray what it finds. It changes no note.
export function searchNotes(tray: TidyStore, main: Store, scope: Scope, now: Date = new Date()): Report {
  const told = main.teller(scope.namespace);
  const notes = currentNotes(main, scope).map((note): Note => ({...note, ...told(note.record_id)}));
  // A note that holds a withdrawn text is left as it is: a card would show it again.
  const known = new Map<string, boolean>();
  const clean = (note: Note) => {
    let is = known.get(note.record_id);
    if (is === undefined) known.set(note.record_id, is = !hasHidden(note) && main.withdrawnBefore(scope.namespace, note.text, true).length === 0);
    return is;
  };
  const {candidates, compared, apart, otherKind, stays} = find(notes, now, clean);
  const byId = new Map(notes.map(note => [note.record_id, note]));
  // A card stands while its notes may be shown and it is about the copy that stays: among the repeated ones that one goes
  // first, and the rules make no other card about the rest. A withdrawn text is looked for only in the notes of what is
  // about to wait, which is little: asked of every note it takes long.
  const stands: NonNullable<Pass['stands']> = ({kind, notes: refs, said_by}) => refs.every(({record_id}, i) => {
    const note = byId.get(record_id);
    if (note !== undefined && !clean(note)) return false;
    const kept = stays.get(record_id);
    if (kept === undefined || kept === record_id) return true;
    return kind === 'repeated' ? i > 0 && refs[0].record_id === kept : said_by?.source === 'model';
  });
  let added = 0, leftOut = 0;
  for (let at = 0; at === 0 || (at < candidates.length && leftOut === 0); at += CHUNK) {
    const said = tray.propose(main, scope, 'rule', candidates.slice(at, at + CHUNK), {stands, more: Math.max(0, candidates.length - at - CHUNK)});
    added += said.added.length;
    leftOut = said.left_out;
  }
  const {waiting, kinds} = tray.summary(main, scope);
  return {notes: notes.length, compared, possible: notes.length * (notes.length - 1) / 2, added, waiting, kinds,
    left_out: leftOut, apart, other_kind: otherKind, contradictions: 'not_searched'};
}
