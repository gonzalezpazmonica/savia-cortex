// `cortex import <folder>`: a folder of Markdown notes into the memory, on top of `cortex batch`
// (docs/specs/SC-010-A1-folder-import.md). It reads the folder, says what it would do, and writes only after
// an explicit yes: "sí" at a terminal, or `--confirm` with the hash of the plan that was shown.
//
// What was imported before is read back from the records themselves: `source_ref` is `md:<name>/<file>`, and
// that is the only place the file name goes. The text of a chunk does not change when its file is renamed,
// so a withdrawn chunk is still recognised. So there is no state file that could drift from the database.
import { createHash } from 'node:crypto';
import { closeSync, constants, fstatSync, openSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { basename, join } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { warnBackup } from './backup_warning.ts';
import { MAX_BATCH_ITEMS, parseBatch, runBatch } from './batch.ts';
import { isExpired, loadIdentity } from './identity.ts';
import { normalise } from './marks.ts';
import { MAX_PAGE_ROWS, ReadError } from './read_batch.ts';
import { type ImportEntry, type ImportReason, type ImportTold, type ImportView, recordImport, UNREAD } from './sources.ts';
import { CortexError, MAX_BUNDLE_BYTES, Store } from './store.ts';

const USAGE = 'Usage: cortex import <folder> <scope.json> <database> [--confirm <hash>] [--keep-missing] ' +
  '[--name <name>] [--all] [--despite-withdrawal <file>]...\n';
// A chunk aims at this size: a longer note is cut at its headings, a longer section at its paragraphs.
// The tests lower it to try many small notes.
export const limits = {chunk: 4000};
// How many times a stored note was read to compare what it says, how many of its words were joined to look for
// it, and at how many places of a file it was tried, for the tests to count.
export const work = {records: 0, joined: 0, tried: 0};
const MAX_FILE_BYTES = 1024 * 1024;
// A longer "heading" is taken as text, so that a title never grows without bound.
const MAX_HEADING = 200;
const MAX_RECORDS = 4096; // of a backup (src/store.ts)
const WARN_SHARE = 0.8;
const LIST = 30;
// The key of a retirement that only takes the old header out, told apart from `import:` when read back.
const HEADER_KEY = 'import-header:';
// Only the exact key this command writes for that record: its prefix, the 16 hex digits of the plan and the
// record's own identifier. The key of `revoke` is free text, so any other one is the person's.
function importKey(key: string, id: string): 'import:' | typeof HEADER_KEY | undefined {
  const match = /^(import:|import-header:)([0-9a-f]{16}):/.exec(key);
  return match && key === `${match[1]}${match[2]}:${id}` ? match[1] as 'import:' | typeof HEADER_KEY : undefined;
}
const CONTROL = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g;
const shown = (value: string) => value.replace(CONTROL, '?');
const bytes = (value: string) => Buffer.byteLength(value, 'utf8');
// One word for a POSIX shell, whatever a file is called: the proposed command is meant to be copied.
const quoted = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;

// --- What looks like a password or a key. It is left out and named by file and line, never printed. ---

const KEY_SHAPES: Array<[RegExp, string]> = [
  [/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/, 'clave privada'],
  [/\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_\w{20,}|AKIA[A-Z0-9]{16}|sk-[A-Za-z0-9_-]{20,}|xox[abprs]-[A-Za-z0-9-]{10,}|AIza[\w-]{30,}|eyJ[\w-]{10,}\.[\w-]{10,}\.[\w-]{10,})/, 'clave de acceso'],
  [/\b[a-z][a-z0-9+.-]*:\/\/[^\s/:@]+:[^\s/@]+@/i, 'contraseña en una dirección'],
];
// "Contraseña: x" is taken whatever x is; "clave: x" and the like only when x is one word or has a digit,
// since "idea clave: ..." is ordinary writing.
const LABELLED = /(contraseña|contrasena|password|passwd|\bpwd\b)[^:=|\n]{0,30}[:=|][\s*`"'|]*[^\s*`"'|]{3}/i;
const AMBIGUOUS = /(?:\bclave|\btoken|secret|api[_ -]?key|\bpin\b|\bpass\b|\bcvv\b)[^:=|\n]{0,30}[:=|][\s*`"'|]*([^\s*`"'|]{3,})(.*)/i;
const SPOKEN = /(?:contraseña|contrasena|password|\bclave|\bpin\b)[^.:\n]{0,40}?\s(?:es|is|será)[\s*`"']+([^\s*`"']{4,})/i;

function secretIn(line: string): string | undefined {
  for (const [shape, kind] of KEY_SHAPES) if (shape.test(line)) return kind;
  if (LABELLED.test(line)) return 'contraseña';
  const vague = AMBIGUOUS.exec(line);
  if (vague && (/\d/.test(vague[1]) || /^[\s*`"'|.]*$/.test(vague[2]))) return 'clave';
  const said = SPOKEN.exec(line);
  return said && /[\d!@#$%^&*+=]/.test(said[1]) ? 'contraseña' : undefined;
}

// --- From one note to its chunks. ---

type Line = {text: string; number: number};
type Section = {level: number; title: string; heading?: Line; own: Line[]; children: Section[]};
type Secret = {line: number; kind: string};

const fenceIn = (line: string) => /^ {0,3}(```|~~~)/.exec(line)?.[1];
const headingIn = (line: string) => /^ {0,3}(#{1,6})[ \t]+(.*?)(?:[ \t]+#+)?[ \t]*$/.exec(line);

function outline(source: string): {title?: string; titleLine?: number; root: Section} {
  const lines = source.split('\n').map((text, index) => ({text, number: index + 1}));
  const root: Section = {level: 0, title: '', own: [], children: []};
  let title: string | undefined, titleLine: number | undefined, start = 0;
  // Front matter: its title names the note, the rest of it is kept as ordinary text.
  if (lines[0]?.text.trim() === '---') {
    const end = lines.findIndex((line, index) => index > 0 && /^(---|\.\.\.)\s*$/.test(line.text));
    if (end > 0) {
      for (const line of lines.slice(1, end)) {
        const match = title === undefined ? /^title\s*:\s*(.+?)\s*$/i.exec(line.text) : null;
        if (match) { title = match[1].replace(/^(["'])(.*)\1$/, '$2'); titleLine = line.number; }
        else root.own.push(line);
      }
      start = end + 1;
    }
  }
  const open = [root];
  let fence: string | undefined;
  for (const line of lines.slice(start)) {
    const mark = fenceIn(line.text);
    if (mark) fence = fence === undefined ? mark : fence === mark ? undefined : fence;
    const heading = fence === undefined ? headingIn(line.text) : null;
    // Spaces do not decide whether a line is too long to be a heading.
    if (!heading || !heading[2] || heading[2].replace(/\s+/g, ' ').length > MAX_HEADING) { open.at(-1)!.own.push(line); continue; }
    const section: Section = {level: heading[1].length, title: heading[2], heading: line, own: [], children: []};
    while (open.at(-1)!.level >= section.level) open.pop();
    open.at(-1)!.children.push(section);
    open.push(section);
  }
  return {title, titleLine, root};
}

const allLines = (section: Section): Line[] =>
  [...(section.heading ? [section.heading] : []), ...section.own, ...section.children.flatMap(allLines)];
const joined = (lines: Line[]) => lines.map(line => line.text).join('\n').replace(/^\s*\n/, '').trimEnd();

// Pieces of at most limits.chunk, cut at blank lines, else at line ends, else at blanks. Nothing is dropped.
function pieces(text: string): string[] {
  const out: string[] = [];
  let current = '';
  const add = (part: string, glue: string) => {
    if (current && bytes(current) + bytes(glue) + bytes(part) > limits.chunk) { out.push(current); current = ''; }
    current = current ? current + glue + part : part;
  };
  for (const block of text.split(/\n[ \t]*\n/)) {
    if (bytes(block) <= limits.chunk) { add(block, '\n\n'); continue; }
    for (const [index, line] of block.split('\n').entries()) {
      const glue = index === 0 ? '\n\n' : '\n';
      if (bytes(line) <= limits.chunk) { add(line, glue); continue; }
      for (const [at, word] of line.split(' ').entries()) {
        const space = at === 0 ? glue : ' ';
        if (bytes(word) <= limits.chunk) { add(word, space); continue; }
        const points = [...word];
        for (let i = 0; i < points.length; i += limits.chunk / 4) add(points.slice(i, i + limits.chunk / 4).join(''), i ? '' : space);
      }
    }
  }
  if (current) out.push(current);
  return out;
}

// What a note says is compared as one row of words, with no lines: a line break is spacing. The row of a note in the
// folder is taken from its structure, before it is cut. A stored chunk is only its header and its words: its markup is
// not read again. So what is compared does not depend on where either side was cut.
// `path` is what the header of a chunk of this section says. The line of a heading is written in the section
// `above`; it is `bare` with nothing under it, and `title` when it is the one that names the note.
type Token = {word: string; section: number; path: string; heading?: {above: string; title: boolean; bare: boolean}};
// A chunk read as its header and its words; as part `part` out of `of`, with `size` bytes of text, or whole.
// `key` is its header and words in one, kept from the first time it is looked for.
type Read = {path: string; words: string[]; part: number; of: number; size: number; key?: string};
type Label = {part: number; of: number};
const PART = /, parte (\d+) de (\d+)$/;

// A word too long for a chunk is cut by `pieces`: both sides break long words in the same places.
function wordsOf(text: string): string[] {
  const step = limits.chunk / 4;
  return normalise(text).split(' ').filter(Boolean).flatMap(word => {
    const points = [...word];
    return Array.from({length: Math.ceil(points.length / step)}, (_, i) => points.slice(i * step, (i + 1) * step).join(''));
  });
}

const readAs = (header: string, body: string, label?: Label): Read => ({path: normalise(header),
  words: wordsOf(body), part: label?.part ?? 0, of: label?.of ?? 0, size: bytes(body)});

// A stored chunk does not say whether its first line is a header, nor whether ", parte N de M" at the end of it
// was put there by the import that cut it or written by the person in a title. It is read each way; as a part, it
// only counts with all the others (`sameSaid`).
function readings(text: string): Read[] {
  const end = text.indexOf('\n');
  const line = end < 0 ? text : text.slice(0, end);
  if (!line.startsWith('# ')) return [readAs('', text)];
  // Only the blank line after the header goes: a part may begin with line ends of its own, and its size counts them.
  const header = line.slice(2), body = end < 0 ? '' : text.slice(end).replace(/^\n\n/, '');
  const found = PART.exec(header);
  const part = Number(found?.[1]), of = Number(found?.[2]);
  return [readAs(header, body),
    ...(found && part >= 1 && part <= of && of > 1 ? [readAs(header.replace(PART, ''), body, {part, of})] : []),
    readAs('', text)];
}

// Where the words of `read` end if they are in the row from `at`.
function fit(row: Token[], read: Read, at: number): number | undefined {
  const start = row[at];
  if (!start) return undefined;
  const headingFrom = (from: number) => {
    let to = from;
    while (row[to]?.heading && row[to].section === row[from].section) to++;
    return to;
  };
  const starts = !row[at - 1]?.heading || row[at - 1].section !== start.section;
  // A header alone stands for a heading with nothing under it.
  if (read.words.length === 0) {
    return start.heading?.bare && starts && start.path === read.path ? headingFrom(at) : undefined;
  }
  if ((start.heading ? start.heading.above : start.path) !== read.path) return undefined;
  const rest = (end: number, k: number): number | undefined => {
    while (k < read.words.length) {
      const token = row[end];
      if (!token) return undefined;
      if (token.heading?.title && (end > at || starts)) {
        // The line that names the note may be in the words of a chunk or only in its header. When its words are
        // also the next ones written under it, only what follows tells which it is.
        const to = headingFrom(end);
        const written = row.slice(end, to).every((own, i) => own.word === read.words[k + i]);
        const through = written ? rest(to, k + to - end) : undefined;
        if (through !== undefined) return through;
        end = to;
      } else if (token.word === read.words[k]) {
        k++;
        end++;
      } else return undefined;
    }
    return end;
  };
  return rest(at, 0);
}

type Range = {from: number; to: number};
const addTo = <K, V>(map: Map<K, V[]>, key: K, value: V) => { map.get(key)?.push(value) ?? map.set(key, [value]); };

// The `items`, chunks of the note of `row`, and the `records` that say the same between them, however each side was
// cut. The sections that a chunk or a record joins are compared together: what their items say, in order, has to be
// made up of whole records, one after another. A record is used once, except that, stored once, it stands for every
// section that says just what it says, for the same part of another section, and for what another one says when both
// say the same throughout (`twice`). A record not yet taken comes first. So each record is there as it was, the parts of a section are all there in
// their order, and nothing changes heading. Between records that are not parts of one section there is no order to
// keep: the memory holds none. Parts are what an import cuts a long text into: all of them, one after another, and no
// two in a row that would have fitted in one. Parts and lines may begin with the same words, so what fits first is not
// always what was there: every choice is gone back on until one covers the whole. The longest record is tried first,
// then in the order given. `of` gives the records that say an item's words.
// Without `others`, only one cover of each group is looked for.
function sameSaid<I extends {said: Read}, R extends {read: Read; record: unknown}>(row: Token[], items: I[], records: R[],
  others = true) {
  const placed: Array<Range & {item: I}> = [];
  const needed = new Set<number>();
  let cursor = 0;
  for (const item of items) {
    for (let from = cursor; from < row.length; from++) {
      const to = fit(row, item.said, from);
      if (to === undefined) continue;
      placed.push({item, from, to});
      for (cursor = from; cursor < to; cursor++) needed.add(cursor);
      break;
    }
  }
  // Each place where a record can be: by its header and its first word.
  const starts = new Map<string, number[]>();
  row.forEach((token, at) => {
    const keys = [`${token.heading ? token.heading.above : token.path}\n${token.word}`,
      ...(token.heading?.bare ? [`${token.path}\n`] : [])];
    for (const key of keys) addTo(starts, key, at);
  });
  // Most records have a word that the note does not: they are not looked for.
  const spoken = new Set(row.map(token => token.word));
  // Parts of one section may say the same: each text is looked for once.
  const sought = new Map<string, Range[]>();
  const places = (read: Read) => {
    if (read.key === undefined) {
      work.joined += read.words.length;
      read.key = `${read.path}\n${read.words.join(' ')}`;
    }
    if (!read.words.every(word => spoken.has(word))) return [];
    let found = sought.get(read.key);
    if (!found) {
      sought.set(read.key, found = (starts.get(`${read.path}\n${read.words[0] ?? ''}`) ?? []).flatMap(from => {
        work.tried++;
        const to = fit(row, read, from);
        if (to === undefined) return [];
        for (let at = from; at < to; at++) if (!row[at].heading && !needed.has(at)) return [];
        return [{from, to}];
      }));
    }
    return found;
  };
  const candidates: Array<Range & {entry: R}> = records.flatMap(entry =>
    places(entry.read).map(({from, to}) => ({entry, from, to})));
  const root = new Map<number, number>();
  const find = (at: number): number => {
    let top = at;
    while ((root.get(top) ?? top) !== top) top = root.get(top)!;
    if (top !== at) root.set(at, top);
    return top;
  };
  const join = (a: number, b: number) => { if (find(a) !== find(b)) root.set(find(a), find(b)); };
  for (const {from, to} of [...placed, ...[...sought.values()].flat()]) {
    for (let at = from + 1; at < to; at++) join(row[at].section, row[from].section);
  }
  const groups = new Map<number, {placed: typeof placed; at: number[]; from: Map<number, typeof candidates>}>();
  const group = (at: number) => {
    const key = find(row[at].section);
    if (!groups.has(key)) groups.set(key, {placed: [], at: [], from: new Map()});
    return groups.get(key)!;
  };
  row.forEach((_, at) => group(at).at.push(at));
  for (const item of placed) group(item.from).placed.push(item);
  for (const candidate of candidates) addTo(group(candidate.from).from, candidate.from, candidate);
  // Whether a candidate is all that a section says, or a header alone.
  const alone = ({from, to, entry}: typeof candidates[number]) => entry.read.words.length === 0 ||
    (entry.read.part === 0 && row[to - 1].section === row[from].section && row[to]?.section !== row[from].section &&
      (row[from - 1]?.section !== row[from].section || row[from - 1].heading !== undefined));
  type Candidate = typeof candidates[number];
  // The parts of one section read so far.
  type Split = {section: number; count: number; of: number; size: number};
  type Step = {i: number; split?: Split; taken?: Candidate};
  const complete = (split?: Split) => !split || split.count === split.of;
  const saying = ({at}: {at: number[]}) => JSON.stringify(at.map(i => [row[i].path, row[i].word, !!row[i].heading]));
  // How the first sections that took a record did.
  const takenBy = new Map<unknown, {says: string; part: boolean; alone: boolean}>();
  // Sections that one record covers go first: it is theirs before it is a piece of a longer one.
  const covered = ({at, from}: {at: number[]; from: Map<number, Candidate[]>}) => {
    const first = at.find(i => !row[i].heading) ?? at[0];
    return [...from.values()].some(list => list.some(({from, to}) => from <= first && to > at.at(-1)!));
  };
  const order = [...groups.values()].map(group => ({group, whole: covered(group)}))
    .sort((a, b) => Number(b.whole) - Number(a.whole));
  return order.flatMap(({group}) => {
    const {placed, at, from} = group;
    for (const list of from.values()) {
      list.sort((a, b) => Number(takenBy.has(a.entry.record)) - Number(takenBy.has(b.entry.record)) ||
        b.to - a.to || a.entry.read.part - b.entry.read.part);
    }
    const says = saying(group);
    // A cover of the whole group by the candidates of `lists`, as the records it takes.
    const cover = (lists: typeof from) => {
      for (const list of lists.values()) {
        list.sort((a, b) => Number(takenBy.has(a.entry.record)) - Number(takenBy.has(b.entry.record)) ||
          b.to - a.to || a.entry.read.part - b.entry.read.part);
      }
      const used = new Map<unknown, Candidate[]>();
      // What may follow: each record that can be at this word; with none, the word is passed over if it may be.
      const after = ({i, split}: Step): Step[] => {
        if (i >= at.length) return [];
        const here = row[at[i]];
        const steps: Step[] = [];
        for (const candidate of lists.get(at[i]) ?? []) {
          const {record, read} = candidate.entry;
          const again = used.get(record);
          if (again && !(alone(candidate) && alone(again[0]))) continue;
          const other = takenBy.get(record);
          if (other && other.says !== says && !(other.part && read.part > 0) && !(other.alone && alone(candidate))) continue;
          let parts = split;
          if (read.part > 0) {
            const follows = split?.section === here.section ? read.of === split.of && read.part === split.count + 1 &&
              split.size + read.size + 2 > limits.chunk : complete(split) && read.part === 1;
            if (!follows) continue;
            parts = {section: here.section, count: read.part, of: read.of, size: read.size};
          }
          let j = i;
          while (j < at.length && at[j] < candidate.to) j++;
          steps.push({i: j, split: parts, taken: candidate});
        }
        if (steps.length === 0 && !(needed.has(at[i]) && (!here.heading || here.heading.bare))) steps.push({i: i + 1, split});
        return steps;
      };
      // Where nothing led to the end is not gone through again.
      const state = ({i, split}: Step) => `${i} ${split?.section} ${split?.count} ${split?.of} ${split?.size}`;
      const failed = new Set<string>();
      const path: Array<{step: Step; next: Step[]; tried: number}> = [{step: {i: 0}, next: after({i: 0}), tried: 0}];
      while (path.length > 0) {
        const top = path.at(-1)!;
        if (top.step.i >= at.length && complete(top.step.split) && used.size > 0) break;
        const step = top.next[top.tried++];
        if (!step) {
          failed.add(state(top.step));
          path.pop();
          if (!top.step.taken) continue;
          const {record} = top.step.taken.entry;
          used.get(record)!.pop();
          if (used.get(record)!.length === 0) used.delete(record);
        } else if (!failed.has(state(step))) {
          if (step.taken) addTo(used, step.taken.entry.record, step.taken);
          path.push({step, next: after(step), tried: 0});
        }
      }

      if (path.length === 0) return undefined;
      for (const [record, [first]] of used) {
        if (!takenBy.has(record)) takenBy.set(record, {says, part: first.entry.read.part > 0, alone: alone(first)});
      }
      return used;
    };
    const used = cover(from);
    if (!used) return [];
    // The same words may be stored cut in more than one way: what another cover takes says them too, and stays.
    for (const target of others ? [...from.values()].flat() : []) {
      if (takenBy.has(target.entry.record)) continue;
      // Only what does not run into the target, so that the cover goes through it.
      const through = new Map([...from].map(([start, list]) => [start, list.filter(other =>
        start === target.from ? other === target : start > target.from || other.to <= target.from)]));
      for (const [record, taken] of cover(through) ?? []) if (!used.has(record)) used.set(record, taken);
    }
    const of = (item: I) => {
      const own = placed.find(entry => entry.item === item)!;
      return [...used.values()].flat().filter(({from, to}) => from < own.to && own.from < to).map(({entry}) => entry);
    };
    return [{items: placed.map(({item}) => item), records: [...used.values()].map(([{entry}]) => entry), of}];
  });
}

// `text` is what is stored. `before` is what the first version stored for the same chunk of a note in `file`:
// it closed the header with the file name, which also stood in for a missing title.
export type Chunk = {text: string; body: string; label?: Label; said: Read; before: (file: string) => string};
const stem = (file: string) => basename(file).replace(/\.(md|markdown)$/i, '');

export function chunkNote(source: string, file: string): {chunks: Chunk[]; secrets: Secret[]; row: Token[]} {
  const {title: named, titleLine, root} = outline(source);
  const first = root.children.find(child => child.level === 1);
  const own = named ?? first?.title;
  const chunks: Chunk[] = [];
  const secrets: Secret[] = [];
  const row: Token[] = [];
  const found = (lines: Line[]) => lines.flatMap(line => {
    const kind = secretIn(line.text);
    return kind ? [{line: line.number, kind}] : [];
  });
  // Spaces and capitals do not decide whether a heading repeats the title of the note.
  const repeats = (title: string) => own !== undefined && normalise(title) === normalise(own);
  const titlesOf = (path: string[]) => [...(own === undefined ? [] : [own]), ...path.filter(entry => !repeats(entry))];
  const names = (section: Section) => section === first && repeats(section.title);
  let sections = 0;
  const spell = (section: Section, path: string[], above: string) => {
    const inside = section.heading ? [...path, section.title] : path;
    const at = {section: sections++, path: normalise(shown(titlesOf(inside).join(' › ')))};
    if (section.heading) {
      const title = names(section);
      const heading = {above, title, bare: !title && section.children.length === 0 && !joined(section.own)};
      for (const word of wordsOf(section.heading.text)) row.push({word, ...at, heading});
    }
    for (const line of section.own) for (const word of wordsOf(line.text)) row.push({word, ...at});
    for (const child of section.children) spell(child, inside, at.path);
  };
  spell(root, [], '');
  // A title that holds a secret would go into every chunk. A file name stands for a missing title.
  const titleSecret = secretIn(own ?? stem(file));
  if (titleSecret) return {chunks, secrets: [{line: titleLine ?? first?.heading?.number ?? 1, kind: titleSecret}], row};
  // `path` holds the headings above the chunk, the title of the note not yet taken out.
  const emit = (path: string[], body: string) => {
    const parts = bytes(body) <= limits.chunk ? [body] : pieces(body);
    parts.forEach((part, index) => {
      const label = parts.length > 1 ? `, parte ${index + 1} de ${parts.length}` : '';
      const under = (header: string) => (header && part ? `${header}\n\n${part}` : header || part);
      const header = (titles: string[], after: string) => `# ${shown(titles.join(' › '))}${label}${after}`;
      const titles = titlesOf(path);
      const text = under(titles.length > 0 || label ? header(titles, '') : '');
      if (!text) return;
      const split = parts.length > 1 ? {part: index + 1, of: parts.length} : undefined;
      chunks.push({text, body: part, ...(split && {label: split}), said: readAs(shown(titles.join(' › ')), part, split),
        before: old => {
          const title = own ?? stem(old);
          return under(header([title, ...path.filter(entry => entry !== title)], ` (${shown(old)})`));
        }});
    });
  };
  const visit = (section: Section, path: string[]) => {
    const inside = section.heading ? [...path, section.title] : path;
    const under = [...section.own, ...section.children.flatMap(allLines)];
    const secret = found(section.heading ? [section.heading, ...under] : under);
    // Whole, when it is short enough and holds nothing that has to stay out.
    if (secret.length === 0 && bytes(joined(under)) <= limits.chunk) {
      // The heading that gives the note its title is already in the header line.
      const body = joined(section === root && first !== undefined && names(first) ? under.filter(line => line !== first.heading) : under);
      // The heading that names the note says nothing alone: whole, the note would not hold it either.
      if (body || (section.heading ? !names(section) : named !== undefined)) emit(inside, body);
      return;
    }
    // Otherwise its own text and then each subsection. A secret keeps out only the section that holds it.
    const held = found(section.heading ? [section.heading, ...section.own] : section.own);
    secrets.push(...held);
    if (held.length === 0 && joined(section.own)) emit(inside, joined(section.own));
    // A heading that holds a secret would go into the header of everything under it.
    if (section.heading && secretIn(section.heading.text)) return;
    for (const child of section.children) visit(child, inside);
  };
  visit(root, []);
  return {chunks, secrets, row};
}

// --- The folder. Links are not followed; hidden and binary files stay out. ---

// A file as it was read. It is cut into chunks only when its hash says it has to be (SC-025 annex A1).
type Note = {file: string; observed_at: string; source: string; hash: string};
type Cut = Note & ReturnType<typeof chunkNote>;
const WHY = {
  hidden: 'oculto', link: 'es un enlace: no se sigue', not_markdown: 'no es Markdown', unreadable: 'no se puede leer',
  too_large: 'pesa más de 1 MiB: divídela', binary: 'es binario o no es texto UTF-8', empty: 'está vacía',
  path_too_long: 'la ruta es demasiado larga',
} satisfies Partial<Record<ImportReason, string>>;
type Skipped = {file: string; why: keyof typeof WHY; directory?: boolean};

function readFolder(folder: string): {notes: Note[]; skipped: Skipped[]} {
  const notes: Note[] = [];
  const skipped: Skipped[] = [];
  const walk = (relative: string) => {
    let entries;
    try {
      entries = readdirSync(join(folder, relative), {withFileTypes: true});
    } catch (error) {
      if (!relative) throw new CortexError('UNAVAILABLE', 'the folder cannot be read', error);
      skipped.push({file: relative, why: 'unreadable', directory: true});
      return;
    }
    for (const entry of entries.sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const file = relative ? `${relative}/${entry.name}` : entry.name;
      const skip = (why: Skipped['why']) => skipped.push({file, why, directory: entry.isDirectory()});
      if (entry.name.startsWith('.')) skip('hidden');
      else if (entry.isSymbolicLink()) skipped.push({file, why: 'link', directory: true});
      else if (entry.isDirectory()) walk(file);
      else if (!entry.isFile() || !/\.(md|markdown)$/i.test(entry.name)) skip('not_markdown');
      else readNote(file, skip);
    }
  };
  const readNote = (file: string, skip: (why: Skipped['why']) => void) => {
    let content: Buffer, modified: Date;
    try {
      // O_NOFOLLOW: a file swapped for a link after it was listed is not followed.
      const fd = openSync(join(folder, file), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      try {
        const stat = fstatSync(fd);
        if (!stat.isFile()) return skip('unreadable');
        if (stat.size > MAX_FILE_BYTES) return skip('too_large');
        [content, modified] = [readFileSync(fd), stat.mtime];
      } finally {
        closeSync(fd);
      }
    } catch {
      return skip('unreadable');
    }
    let source: string;
    try {
      source = new TextDecoder('utf-8', {fatal: true}).decode(content);
    } catch {
      return skip('binary');
    }
    if (source.includes('\0')) return skip('binary');
    const observed_at = modified.toISOString();
    notes.push({file, observed_at: /^\d{4}-/.test(observed_at) ? observed_at : new Date().toISOString(), source,
      hash: createHash('sha256').update(content).digest('hex')});
  };
  walk('');
  return {notes, skipped};
}

// --- The plan: what there is against what there was. ---

// `replaces`: the note this chunk takes the place of, whose text stays as history.
type Add = {source_ref: string; observed_at: string; text: string; replaces?: {id: string; file: string; text: string};
  // The withdrawn texts inside one that replaces, which the yes to this plan names (SC-008 annex A6).
  despite?: string[]};
// What the registry is told of a file. `uses` are the notes it holds, or the additions that will be them.
type Write = {resource: string; state: ImportEntry['state']; reason: ImportReason | null; hash: string | null;
  content: string | null; uses: Array<string | Add>; told?: ImportTold; unread?: true};
type Retire = {record_id: string; file: string; text: string; header: boolean};
// Records of one file whose content is now in another: kept as they are, or written again without the old
// header. `from` and `to` are file names.
type Move = {from: string; to: string; kept: number; replaced: number};
type Plan = {
  adds: Add[]; retires: Retire[]; fresh: string[]; changed: string[]; same: string[]; gone: string[];
  split: Array<[string, number]>; withdrawn: string[]; skipped: Skipped[]; secrets: Array<Secret & {file: string}>;
  // Files left as they are because a chunk the person withdrew cannot be found in them any more, and files that
  // are gone with such a chunk while others enter, and files that are there while such a chunk is nowhere.
  held: string[]; lost: string[]; altered: string[];
  // Files with a section stored in pieces of different cuts, which a later change of spacing may not put together.
  fragile: string[];
  moves: Move[]; repeated: string[]; headers: number; records: number; bytes: number;
  // Records of the memory that are no longer current, of any origin. A retirement leaves `records` as it was.
  notCurrent: number;
  // Files whose text differs from their record only in spaces or capitals, and new chunks of renamed files.
  rewritten: string[]; extra: Map<string, number>;
  // Files that bring back, inside another chunk, a text that an import retired.
  within: string[];
  // Files that were cut into chunks and files that their hash showed unchanged, what the registry would be told, files
  // where something leaves and something enters and it is not clear which replaces which, and the claims that rest on
  // what leaves.
  processed: number; unchanged: number; writes: Write[]; unclear: string[];
  outcome: {received: number; rejected: number; unreadable: number; partial: number};
  claims: {affected: number; unconcluded: number};
};

// A source of the registry: the folder by its name.
const domainOf = (name: string) =>
  bytes(`import:${name}`) <= 128 ? `import:${name}` : `import:${createHash('sha256').update(name).digest('hex')}`;

type Scope = Parameters<Store['inBatch']>[0];

// The current notes under `prefix`, oldest first, in pages of the batch read. A page too large for one reply is
// asked again with half the notes.
function current(store: Store, scope: Scope, prefix: string) {
  const reader = store.reader(scope);
  const notes: Array<{id: string; source_ref: string; text: string}> = [];
  let cursor: string | undefined, limit = MAX_PAGE_ROWS;
  for (;;) {
    let page;
    try {
      page = reader.batch({schema_version: 1, steps: [{op: 'list', limit, text: true, ...(cursor && {cursor})}]}).steps[0] as
        {records: Array<{record_id: string; source_ref: string; text: string}>; next_cursor: string | null};
    } catch (error) {
      if (!(error instanceof ReadError) || error.context.limit !== 'output_bytes' || limit === 1) throw error;
      limit = Math.ceil(limit / 2);
      continue;
    }
    for (const {record_id, source_ref, text} of page.records) {
      if (source_ref.startsWith(prefix)) notes.push({id: record_id, source_ref, text});
    }
    if (page.next_cursor === null) return notes;
    cursor = page.next_cursor;
  }
}

// The records imported under this name: the visible ones, the files of those withdrawn, which of them the person
// withdrew (and not an import, known by the exact key of its receipt) and which an import replaced only to take the old
// header out. Read through the public reads of the store, which leave out what it hides.
function imported(store: Store, scope: Scope, prefix: string, domain: string, files: Record<string, string>) {
  // The retirements of every name: a text migrated under one name is asked about under another.
  const {records, retirements, not_current: notCurrent, lapsed} =
    store.reader(scope).retired({source_prefix: prefix, key_prefix: 'import'});
  const live = [...current(store, scope, prefix), ...lapsed];
  const own = retirements.map(row => ({id: row.record_id, prefix: importKey(row.request_key, row.record_id)}));
  const byImport = new Set(own.filter(row => row.prefix).map(row => row.id));
  const migrated = new Set(own.filter(row => row.prefix === HEADER_KEY).map(row => row.id));
  const withdrawn = new Set<string>();
  const byPerson = new Map<string, string>();
  const view = store.reader(scope).sources({op: 'import', domain, files,
    departed: records.map(record => record.record_id).filter(id => !byImport.has(id)), retired: [...byImport]}) as ImportView;
  const replaced = new Set(view.replaced);
  // What the person corrected before withdrawing it is not asked for again: the withdrawn note stands for it.
  const earlier = new Set(view.earlier);
  for (const {record_id, source_ref} of records) {
    const file = source_ref.slice(prefix.length);
    withdrawn.add(file);
    if (!byImport.has(record_id) && !replaced.has(record_id) && !earlier.has(record_id)) byPerson.set(record_id, file);
  }
  return {live, withdrawn, byPerson, byImport, migrated, notCurrent, sources: view.sources};
}

// The heading path of a chunk, without its part number when `labelled`, and the text under it.
function parted(text: string, labelled: boolean): {header: string; body: string} {
  if (!text.startsWith('# ')) return {header: '', body: normalise(text)};
  const end = text.indexOf('\n');
  const header = end < 0 ? text : text.slice(0, end);
  return {header: normalise(labelled ? header.replace(PART, '') : header), body: end < 0 ? '' : normalise(text.slice(end))};
}

// Which addition replaces which record of the same file: the only one of each side under the same headings, else the
// only one of each side with the same text under them. Only of an addition is it known whether an import put its part
// number there (`labelled`). A record is taken as it is when an addition of its file is headed so, else without it.
function pair(records: Array<{id: string; file: string; text: string}>,
  adds: Array<{file: string; add: Add; labelled: boolean}>) {
  const headed = new Set(adds.map(({file, add, labelled}) => JSON.stringify([file, parted(add.text, labelled).header])));
  const done = new Set<string | Add>();
  for (const by of ['header', 'body'] as const) {
    const groups = new Map<string, {old: typeof records; fresh: typeof adds}>();
    const group = (file: string, text: string, labelled: boolean) => {
      const key = parted(text, labelled)[by];
      if (by === 'body' && !key) return undefined;
      const name = JSON.stringify([file, key]);
      if (!groups.has(name)) groups.set(name, {old: [], fresh: []});
      return groups.get(name)!;
    };
    for (const record of records) if (!done.has(record.id)) group(record.file, record.text, !headed.has(JSON.stringify([record.file, parted(record.text, false).header])))
      ?.old.push(record);
    for (const item of adds) if (!done.has(item.add)) group(item.file, item.add.text, item.labelled)?.fresh.push(item);
    for (const {old, fresh} of groups.values()) {
      if (old.length !== 1 || fresh.length !== 1) continue;
      fresh[0].add.replaces = old[0];
      done.add(old[0].id);
      done.add(fresh[0].add);
    }
  }
}

// Letters and digits alone, so that what the memory finds inside another text is found here too.
const letters = (text: string) => text.normalize('NFC').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');

// `hold`: files that a first look found to bring, inside a chunk that replaces another, a text that the person withdrew.
function makePlan(folder: string, name: string, scope: Scope, database: string, keepMissing: boolean,
  despite: Set<string>, hold = new Set<string>()): Plan {
  const {notes, skipped} = readFolder(folder);
  const prefix = `md:${name}/`;
  const hashes = Object.fromEntries(notes.map(note => [note.file, note.hash]));
  // Nothing is created before the yes, so a database that is not there stays that way.
  const store = statSync(database, {throwIfNoEntry: false})?.size ? new Store(database, true) : undefined;
  try {
    const {live: before, withdrawn, byPerson, byImport, migrated, notCurrent, sources} =
      store ? imported(store, scope, prefix, domainOf(name), hashes) :
        {live: [], withdrawn: new Set<string>(), byPerson: new Map<string, string>(), byImport: new Set<string>(), migrated: new Set<string>(),
          notCurrent: 0, sources: {} as ImportView['sources']};
    const source = (file: string) => Object.hasOwn(sources, file) ? sources[file] : undefined;
    const known = new Set(before.map(record => record.source_ref));
    const plan: Plan = {adds: [], retires: [], fresh: [], changed: [], same: [], gone: [], split: [], withdrawn: [],
      skipped, secrets: [], moves: [], repeated: [], headers: 0, records: 0, bytes: 0, rewritten: [], extra: new Map(), within: [],
      held: [], lost: [], altered: [], fragile: [], notCurrent, processed: 0, unchanged: 0, writes: [], unclear: [],
      outcome: {received: 0, rejected: 0, unreadable: 0, partial: 0}, claims: {affected: 0, unconcluded: 0}};
    const read = new Set<string>();
    const cut: Cut[] = [];
    // Files whose content the registry already holds, with every note it gave still in force: not cut again.
    const same: Note[] = [];
    const recognised = new Set<string>();
    const visible = new Set(before.map(record => record.id));
    // `twin`: chunks of earlier files that say what this one says, cut in another way.
    type Item = {note: Cut; source_ref: string; chunk: Chunk; said: Read; done?: boolean; twin?: Item[]};
    const chunks: Item[] = [];
    for (const note of notes) {
      const source_ref = prefix + note.file;
      if (bytes(source_ref) > 1024) { skipped.push({file: note.file, why: 'path_too_long'}); continue; }
      read.add(source_ref);
      const last = source(note.file);
      const whole = last?.state === 'received' && (!last.reason || last.reason === 'repeated') && last.same &&
        last.lost === 0 && last.notes.length > 0 && last.notes.every(id => visible.has(id));
      // One with something left out is known by its seal, and what was said of it is said again.
      const told = last?.told?.notes.every(id => visible.has(id)) &&
        !(last.reason === 'held' && (despite.has(note.file) || despite.has(shown(note.file)))) ? last.told : undefined;
      if (whole || told) {
        same.push(note);
        plan.outcome[last!.state === 'no_access' ? 'unreadable' : last!.state]++;
        if (last!.reason === 'repeated' || told?.flags.includes('repeated')) plan.repeated.push(note.file);
        if (told?.flags.includes('withdrawn')) plan.withdrawn.push(note.file);
        if (told?.flags.includes('held')) plan.held.push(note.file);
        if (last!.reason === 'empty') skipped.push({file: note.file, why: 'empty'});
        plan.secrets.push(...(told?.secrets ?? []).map(secret => ({...secret, file: note.file})));
        told?.recognised.forEach(id => recognised.add(id));
        continue;
      }
      const done = {...note, ...chunkNote(note.source.replace(/\r\n?/g, '\n'), note.file)};
      cut.push(done);
      if (done.chunks.length === 0 && done.secrets.length === 0) skipped.push({file: note.file, why: 'empty'});
      plan.secrets.push(...done.secrets.map(secret => ({...secret, file: note.file})));
      chunks.push(...done.chunks.map(chunk => ({note: done, source_ref, chunk, said: chunk.said})));
    }
    plan.processed = cut.length;
    plan.unchanged = same.length;
    const move = (from: string, to: string, how: 'kept' | 'replaced') => {
      let entry = plan.moves.find(item => item.from === from && item.to === to);
      if (!entry) plan.moves.push(entry = {from, to, kept: 0, replaced: 0});
      entry[how]++;
    };
    // Texts are compared as withdrawals are (src/marks.ts): retiring a text and storing one that differs only in
    // spaces or capitals would mark the one that stays. For the same reason one text is stored once.
    const kept = new Set<string>();
    // The notes, or the addition, that hold each text, and those that each file holds.
    const holder = new Map<string, Array<string | Add>>();
    // New chunks of a file that notes of another cut say. Their text is not stored.
    const covered = new Map<string, Array<{file: string; notes: string[]}>>();
    const uses = new Map<string, Set<string | Add>>();
    const use = (file: string, held: string | Add) => uses.set(file, (uses.get(file) ?? new Set()).add(held));
    const flags = new Map<string, Set<ImportReason>>();
    const flag = (file: string, reason: ImportReason) => flags.set(file, (flags.get(file) ?? new Set()).add(reason));
    const keep = (record: {id: string; text: string}) => {
      kept.add(record.id);
      holder.set(normalise(record.text), [record.id]);
    };
    // Notes that a file already holds: another one that says the same repeats them.
    const taken = new Set<string>();
    // A record that stays for a chunk of `file` that is written a little differently.
    const stays = (record: {id: string; text: string}, chunk: Chunk, file: string) => {
      keep(record);
      holder.set(normalise(chunk.text), [record.id]);
      taken.add(record.id);
      use(file, record.id);
      if (record.text !== chunk.text) plan.rewritten.push(file);
    };
    // Which files hold a record: those the registry says, else the one its source_ref names, which a rename or a
    // twin file leaves behind.
    const refFile = (source_ref: string) => source_ref.slice(prefix.length);
    const holders = new Map<string, string[]>();
    for (const [file, {notes}] of Object.entries(sources)) {
      for (const id of notes) holders.set(id, [...(holders.get(id) ?? []), file]);
    }
    const filesOf = (record: {id: string; source_ref: string}) => holders.get(record.id) ?? [refFile(record.source_ref)];
    // First every chunk that is where it was, so that no other takes its record. A note that says the same as some
    // records, cut in another way, keeps them: first those of its own file, then, under any name, the rest. That is
    // how a file renamed, or a copy of one, is known after a change of spacing.
    const free = new Map<string, typeof before>();
    const reserved = new Set(same.flatMap(note => source(note.file)!.notes));
    for (const record of before) {
      if (reserved.has(record.id)) { keep(record); taken.add(record.id); continue; }
      const key = normalise(record.text);
      free.set(key, [...(free.get(key) ?? []), record]);
    }
    const texts = new Set(before.map(record => normalise(record.text)));
    // Each stored note is read once, whatever the number of files.
    const stored = before.flatMap(record => {
      work.records++;
      return readings(record.text).map(read => ({record, read}));
    });
    const recut = (note: Cut, records: typeof stored) => {
      const mine = chunks.filter(item => item.note === note);
      for (const group of sameSaid(note.row, mine, records)) {
        // What is written as it was is left to the passes that compare texts. The same words may also be stored cut in
        // another way, from a section that said the same then: those records, which no chunk writes, are kept here.
        const asWritten = group.items.every(item => item.done || texts.has(normalise(item.chunk.text)));
        const written = new Set(asWritten ? group.items.map(item => normalise(item.chunk.text)) : []);
        for (const {record} of group.records.filter(({record}) => !written.has(normalise(record.text)))) {
          const key = normalise(record.text);
          const list = free.get(key);
          if (list?.includes(record)) list.splice(list.indexOf(record), 1);
          if (!filesOf(record).includes(note.file)) {
            if (taken.has(record.id)) {
              plan.repeated.push(note.file);
              flag(note.file, 'repeated');
            } else move(refFile(record.source_ref), note.file, 'kept');
          }
          keep(record);
          taken.add(record.id);
          use(note.file, record.id);
        }
        if (asWritten) continue;
        for (const item of group.items) {
          item.done = true;
          addTo(covered, normalise(item.chunk.text), {file: note.file, notes: group.of(item).map(({record}) => record.id)});
        }
        plan.rewritten.push(note.file);
      }
    };
    for (const note of cut) recut(note, stored.filter(({record}) => filesOf(record).includes(note.file)));
    for (const item of chunks.filter(item => !item.done)) {
      const list = free.get(normalise(item.chunk.text));
      const at = list?.findIndex(record => record.source_ref === item.source_ref) ?? -1;
      if (at >= 0) { stays(list!.splice(at, 1)[0], item.chunk, item.note.file); item.done = true; }
    }
    for (const note of cut) {
      if (chunks.some(item => item.note === note && !item.done)) recut(note, stored);
    }
    // The one place that says whether a chunk of `file` is already there. A section is its file and its place in it,
    // under its path, with its text. The same header and words, stored or entering, are stored once. A chunk that
    // only says what notes of another cut say is there for another file, not for another section of the same one:
    // that section would be left with part of its text in notes that a later cut could not put together.
    const saidBy = (chunk: Chunk, file: string): Array<string | Add> | undefined => {
      const key = normalise(chunk.text);
      return holder.get(key) ?? covered.get(key)?.find(entry => entry.file !== file)?.notes;
    };
    // Two files that say the same, neither of them known: what one adds stands for the other.
    const earlierNew: Item[] = [];
    for (const note of cut) {
      const mine = chunks.filter(item => item.note === note && !item.done && !texts.has(normalise(item.chunk.text)));
      for (const group of sameSaid(note.row, mine, earlierNew.map(item => ({record: item, read: item.said})))) {
        const written = new Set(group.records.map(({record}) => normalise(record.chunk.text)));
        if (group.items.every(item => written.has(normalise(item.chunk.text)))) continue;
        for (const item of group.items) item.twin = group.of(item).map(({record}) => record);
      }
      earlierNew.push(...mine.filter(item => !item.twin));
    }
    // The visible records that hold a chunk with the old header. Found by its body first, which is the same with
    // either header.
    const byBody = new Map<string, typeof chunks>();
    for (const item of chunks) {
      const body = normalise(item.chunk.body);
      byBody.set(body, [...(byBody.get(body) ?? []), item]);
    }
    const earlier = new Map<typeof chunks[number], typeof before>();
    const own = new Set<typeof chunks[number]>();
    for (const record of before.filter(({id}) => !kept.has(id))) {
      const file = record.source_ref.slice(prefix.length);
      const cut = record.text.indexOf('\n\n');
      for (const item of byBody.get(normalise(cut < 0 ? '' : record.text.slice(cut + 2))) ?? []) {
        if (normalise(item.chunk.before(file)) !== normalise(record.text)) continue;
        earlier.set(item, [...(earlier.get(item) ?? []), record]);
        if (item.source_ref === record.source_ref) own.add(item);
      }
    }
    const added = new Map<Note, string[]>();
    const found = new Map<string, Set<string>>();
    const twins: Item[] = [];
    // A chunk goes first under the file its visible record names.
    for (const item of [...chunks].sort((a, b) => Number(own.has(b)) - Number(own.has(a)))) {
      const {note, source_ref, chunk, done} = item;
      if (done) continue;
      const key = normalise(chunk.text);
      // A record of another file with this text: it stays, and nothing is written.
      const record = free.get(key)?.shift();
      if (record) {
        stays(record, chunk, note.file);
        move(record.source_ref.slice(prefix.length), note.file, 'kept');
        continue;
      }
      const said = saidBy(chunk, note.file);
      if (said) {
        plan.repeated.push(note.file);
        flag(note.file, 'repeated');
        said.forEach(held => use(note.file, held));
        continue;
      }
      // Withdrawn as it is now, or with the old header under this name or one a withdrawn record had. The old
      // header says nothing while a record of the same chunk is still visible: that one is replaced.
      const olds = earlier.get(item);
      const asked = olds ? [chunk.text] : [chunk.text, ...new Set([note.file, ...withdrawn].map(chunk.before))];
      // A record that only lost its old header was not withdrawn.
      const matched = !store ? [] : asked.flatMap(text => store.withdrawnBefore(scope.namespace, text))
        .filter(({record_id}) => !migrated.has(record_id));
      matched.forEach(({record_id}) => {
        recognised.add(record_id);
        found.set(note.file, (found.get(note.file) ?? new Set()).add(record_id));
      });
      if (matched.length > 0) {
        plan.withdrawn.push(note.file);
        flag(note.file, 'withdrawn');
        // Nothing replaces the visible copy, so it is not retired.
        olds?.forEach(record => { keep(record); use(note.file, record.id); });
        continue;
      }
      if (item.twin) { twins.push(item); continue; }
      const add = {source_ref, observed_at: note.observed_at, text: chunk.text};
      holder.set(key, [add]);
      use(note.file, add);
      plan.adds.push(add);
      added.set(note, [...(added.get(note) ?? []), chunk.text]);
    }
    for (const {note, twin} of twins) {
      const stored = twin!.flatMap(item => saidBy(item.chunk, item.note.file) ?? []);
      // Nothing stored for them: they were withdrawn, and so is this.
      const why = stored.length > 0 ? 'repeated' : 'withdrawn';
      stored.forEach(held => use(note.file, held));
      plan[why].push(note.file);
      flag(note.file, why);
    }
    // A withdrawn text is recognised only whole. When a chunk the person withdrew is no longer found in its file
    // as it was, the note was retitled, cut in another way or reworded, and a new chunk may carry it: nothing of
    // that file is written or retired until the person says so.
    const carried = (file: string) => new Set(chunks.filter(item => item.note.file === file).flatMap(({chunk}) =>
      [chunk.text, chunk.before(file)]
        .flatMap(text => store!.withdrawnBefore(scope.namespace, text).map(({record_id}) => record_id))));
    const adding = new Set(plan.adds.map(add => refFile(add.source_ref)));
    const files = new Set(byPerson.values());
    for (const file of adding) {
      if (hold.has(file)) { plan.held.push(file); continue; }
      // A name with control characters is proposed with '?' in their place, and accepted so.
      if (!files.has(file) || despite.has(file) || despite.has(shown(file))) continue;
      const here = carried(file);
      if ([...byPerson].some(([id, from]) => from === file && !here.has(id))) plan.held.push(file);
    }
    const holding = new Set(plan.held);
    plan.adds = plan.adds.filter(add => !holding.has(refFile(add.source_ref)));
    for (const note of cut) {
      if (!holding.has(note.file)) continue;
      added.delete(note);
      flag(note.file, 'held');
      uses.set(note.file, new Set(source(note.file)?.notes.filter(id => visible.has(id))));
    }
    for (const record of before) {
      for (const file of filesOf(record).filter(file => holding.has(file))) {
        kept.add(record.id);
        use(file, record.id);
      }
    }
    // Nor is an old copy of another file whose replacement is held.
    for (const [item, records] of earlier) if (holding.has(item.note.file)) records.forEach(keep);
    // What the person withdrew and is nowhere as it was may be inside what enters: a file renamed and retitled, a
    // section moved, another file under the old name. That can only be said.
    if (plan.adds.length > 0) {
      const nowhere = [...new Set([...byPerson].filter(([id]) => !recognised.has(id)).map(([, file]) => file))].sort();
      plan.lost = nowhere.filter(file => !read.has(prefix + file));
      plan.altered = nowhere.filter(file => read.has(prefix + file));
    }
    // A file can end up stored in pieces of different cuts, which a later change of spacing does not put together
    // (SC-025 annex A1). How it got there is not guessed: the notes it will hold are compared with it as the next
    // import would compare them, and each of its chunks has to be said, with none of those notes left over.
    const storedText = new Map(before.map(record => [record.id, record.text]));
    const additions = new Set(plan.adds);
    plan.fragile = cut.filter(note => {
      if (holding.has(note.file)) return false;
      const notes = [...uses.get(note.file) ?? []].flatMap(held => typeof held === 'string' ?
        [{record: held, text: storedText.get(held)!}] : additions.has(held) ? [{record: held, text: held.text}] : []);
      // What was withdrawn is not stored, and nothing has to say it.
      const mine = chunks.filter(item => item.note === note &&
        (item.twin !== undefined || holder.has(normalise(item.chunk.text)) || covered.has(normalise(item.chunk.text))));
      // All new and written as the file is cut now: there is nothing to compare.
      const texts = new Set(mine.map(item => item.chunk.text));
      if (notes.length === texts.size && notes.every(({record, text}) => typeof record !== 'string' && texts.has(text))) {
        return false;
      }
      const records = notes.flatMap(({record, text}) => readings(text).map(read => ({record, read})));
      // The other ways of saying the same are only looked for when the first one leaves a note over.
      const left = (others: boolean) => {
        const groups = sameSaid(note.row, mine, records, others);
        const said = new Set(groups.flatMap(group => group.items));
        const needed = new Set(groups.flatMap(group => group.records.map(({record}) => record)));
        return mine.every(item => said.has(item)) ? notes.filter(({record}) => !needed.has(record)).length : undefined;
      };
      const over = left(false);
      return over === undefined || (over > 0 && left(true) !== 0);
    }).map(note => note.file).sort();
    // A file that is there but could not be read says nothing about its records: they stay.
    const unread = skipped.filter(entry => entry.why !== 'empty');
    const unreadable = (file: string) => unread.some(entry => file === entry.file ||
      (entry.directory === true && file.startsWith(entry.file + '/')));
    const present = (record: {id: string; source_ref: string}) => filesOf(record).some(unreadable);
    // A record with the old header of a chunk that is being written: it is replaced, not lost.
    const written = new Map(plan.adds.map(add => [add.text, add.source_ref.slice(prefix.length)]));
    const replacements = new Map<string, {file: string; text: string}>();
    for (const [{chunk}, records] of earlier) {
      const file = written.get(chunk.text);
      if (file === undefined) continue;
      for (const record of records.filter(record => !present(record))) replacements.set(record.id, {file, text: chunk.text});
    }
    const pending = before.filter(record => !kept.has(record.id));
    const changedRefs = new Set<string>();
    const missing = new Set<string>();
    // The file a record is told and paired under: one that holds it and is there, its own name first.
    const owner = (record: {id: string; source_ref: string}) => {
      const files = filesOf(record).filter(file => read.has(prefix + file));
      return files.find(file => file === refFile(record.source_ref)) ?? files[0] ?? filesOf(record)[0];
    };
    const replacingTexts = new Set([...replacements.values()].map(({text}) => text));
    // What a file that cannot be read gave is not touched, also when another one held the same text.
    const split = new Set(chunks.filter(item => item.chunk.label).map(item => item.chunk.text));
    pair(pending.filter(record => !replacements.has(record.id) && !present(record))
      .map(record => ({id: record.id, file: owner(record), text: record.text})),
      plan.adds.filter(add => !replacingTexts.has(add.text))
        .map(add => ({file: refFile(add.source_ref), add, labelled: split.has(add.text)})));
    const paired = new Set(plan.adds.flatMap(add => add.replaces ? [add.replaces.id] : []));
    // A chunk that replaces another is asked for the withdrawn texts inside it too (SC-008 annex A6). What an import retired is in the
    // file again, so the yes to this plan is the one it needs, and the summary says it. What the person withdrew waits for theirs.
    const refused = new Set<string>();
    for (const add of store ? plan.adds.filter(add => add.replaces) : []) {
      const file = refFile(add.source_ref);
      const ids = store!.withdrawnBefore(scope.namespace, add.text, true).map(({record_id}) => record_id);
      if (ids.some(id => !byImport.has(id)) && !despite.has(file) && !despite.has(shown(file))) refused.add(file);
      if (ids.length > 0) plan.within.push(file);
      if (ids.length > 0) add.despite = ids;
    }
    if (refused.size > 0) return makePlan(folder, name, scope, database, keepMissing, despite, new Set([...hold, ...refused]));
    plan.within = [...new Set(plan.within)].sort();
    for (const add of plan.adds) if (add.replaces) changedRefs.add(prefix + refFile(add.source_ref));
    for (const record of pending) {
      if (paired.has(record.id)) continue;
      const file = owner(record);
      const to = replacements.get(record.id)?.file;
      if (to !== undefined) plan.headers++;
      else if (present(record)) continue;
      if (read.has(prefix + file)) changedRefs.add(prefix + file);
      else if (to !== undefined) move(file, to, 'replaced');
      else if (keepMissing) continue;
      else missing.add(file);
      plan.retires.push({record_id: record.id, file, text: record.text, header: to !== undefined});
    }
    // Nor is it withdrawn when what this very plan retires goes on inside what it saves.
    for (const add of plan.adds.filter(add => add.replaces)) {
      const inside = letters(add.text);
      const ids = plan.retires.filter(retire => inside.includes(letters(retire.text))).map(retire => retire.record_id);
      if (ids.length > 0) add.despite = [...new Set([...add.despite ?? [], ...ids])];
    }
    const entering = new Set(plan.adds.filter(add => !add.replaces && !replacingTexts.has(add.text))
      .map(add => refFile(add.source_ref)));
    plan.unclear = [...new Set(plan.retires.filter(retire => !retire.header).map(retire => retire.file)
      .filter(file => entering.has(file)))].sort();
    const movedTo = new Set(plan.moves.map(item => item.to));
    const replacing = new Set([...replacements.values()].map(({text}) => text));
    for (const note of cut) {
      const texts = added.get(note);
      const source_ref = prefix + note.file;
      if (!texts) continue;
      const extra = texts.filter(text => !replacing.has(text)).length;
      if (!known.has(source_ref) && movedTo.has(note.file) && extra > 0) plan.extra.set(note.file, extra);
      if (note.chunks.length > 1) plan.split.push([note.file, note.chunks.length]);
      if (known.has(source_ref)) changedRefs.add(source_ref);
      else if (!movedTo.has(note.file)) plan.fresh.push(note.file);
    }
    plan.changed = [...changedRefs].map(ref => ref.slice(prefix.length)).sort();
    plan.gone = [...missing].sort();
    plan.rewritten = [...new Set(plan.rewritten)].sort();
    const rewritten = new Set(plan.rewritten.map(file => prefix + file));
    const untouched = new Set(same.filter(note => !source(note.file)!.reason).map(note => prefix + note.file));
    plan.same = [...read].filter(ref => (known.has(ref) || untouched.has(ref)) && !changedRefs.has(ref) &&
      !rewritten.has(ref) && !holding.has(refFile(ref)));
    describe(plan, cut, skipped, uses, flags, found, source);
    // A file that is no longer there holds nothing from now on: its name may come back with another note.
    const listed = new Set(notes.map(note => note.file));
    for (const [resource, {notes: had}] of Object.entries(sources)) {
      if (had.length === 0 || listed.has(resource) || skipped.some(entry => resource === entry.file ||
          (entry.directory === true && resource.startsWith(entry.file + '/')))) continue;
      plan.writes.push({resource, state: 'rejected', reason: 'gone', hash: null, content: null, uses: []});
    }
    const leaving = [...plan.retires.map(retire => retire.record_id), ...paired];
    if (store && leaving.length > 0) {
      plan.claims = store.reader(scope).sources({op: 'resting', leaving}) as Plan['claims'];
    }
    // Nothing is created only to say what was left out.
    if (!store && plan.adds.length === 0) plan.writes = [];
    const status = store?.backupStatus(scope);
    plan.records = status?.records ?? 0;
    plan.bytes = status ? status.bytes ?? MAX_BUNDLE_BYTES : 0;
    return plan;
  } finally {
    store?.close();
  }
}

// What the registry is told of each file that was looked at, and only where it differs from what it holds.
function describe(plan: Plan, cut: Cut[], skipped: Skipped[], uses: Map<string, Set<string | Add>>,
  flags: Map<string, Set<ImportReason>>, found: Map<string, Set<string>>,
  source: (file: string) => ImportView['sources'][string] | undefined) {
  const entering = new Set(plan.adds);
  const tell = (resource: string, state: Write['state'], reason: ImportReason | null, content: string | null,
    held: Array<string | Add>, told?: ImportTold) => {
    plan.outcome[state === 'no_access' ? 'unreadable' : state]++;
    const unread = reason !== null && UNREAD.has(reason);
    // Only a file taken whole keeps its hash: that of one with something left out would let its text be guessed.
    const hash = state === 'received' ? content : null;
    const last = source(resource);
    const notes = new Set(last?.notes);
    if (last && last.state === state && last.reason === reason && (hash === null ? !last.hashed && !last.unsealed : last.same) &&
        (unread || (held.length === notes.size && held.every(note => typeof note === 'string' && notes.has(note))))) return;
    if (bytes(resource) <= 2048) plan.writes.push({resource, state, reason, hash, content, uses: held, ...(state !== 'received' && {told}), ...(unread && {unread: true as const})});
  };
  for (const {file, hash, chunks, secrets} of cut) {
    if (chunks.length === 0 && secrets.length === 0) {
      tell(file, 'rejected', 'empty', hash, [], {secrets: [], flags: [], recognised: []});
      continue;
    }
    const held = [...uses.get(file) ?? []].filter(note => typeof note === 'string' || entering.has(note));
    const flagged = flags.get(file);
    const left = (['held', 'withdrawn', 'secret'] as const).find(reason =>
      reason === 'secret' ? secrets.length > 0 : flagged?.has(reason));
    tell(file, !left ? 'received' : left === 'held' || held.length > 0 ? 'partial' : 'rejected',
      left ?? (flagged?.has('repeated') ? 'repeated' : null), hash, held,
      {secrets: secrets.map(({line, kind}) => ({line, kind})), flags: [...flagged ?? []], recognised: [...found.get(file) ?? []]});
  }
  // The empty ones were told above.
  for (const {file, why} of skipped) {
    if (why !== 'empty') tell(file, why === 'unreadable' ? 'no_access' : 'rejected', why, null, []);
  }
}

const hashOf = (name: string, plan: Plan) => createHash('sha256').update(JSON.stringify([name,
  plan.adds.map(add => [add.source_ref, add.text, add.replaces?.id, ...add.despite ?? []]), plan.retires.map(retire => retire.record_id),
  plan.records, plan.notCurrent, plan.claims, plan.writes.map(write => [write.resource, write.state, write.reason,
    write.content, write.uses.map(note => typeof note === 'string' ? note : plan.adds.indexOf(note))])]))
  .digest('hex').slice(0, 16);

// What a backup will hold afterwards. An estimate of the bytes; exact for the records, and a withdrawn record
// still counts as one.
function capacity(plan: Plan) {
  const records = plan.records + plan.adds.length;
  const added = plan.adds.reduce((sum, add) => sum + bytes(JSON.stringify(add)) + 190, 0);
  // A replaced text is kept as history, which a copy leaves out unless it is asked for.
  const gone = [...plan.retires, ...plan.adds.flatMap(add => add.replaces ? [add.replaces] : [])];
  const freed = gone.reduce((sum, note) => sum + bytes(JSON.stringify(note.text)) - 140, 0);
  const size = Math.max(0, plan.bytes + added - freed);
  const each = records > 0 ? size / records : 0;
  const left = Math.max(0, Math.min(MAX_RECORDS - records, each ? Math.floor((MAX_BUNDLE_BYTES - size) / each) : MAX_RECORDS));
  return {records, size, left};
}

function report(plan: Plan, folder: string, name: string, all: boolean): string {
  const out: string[] = [];
  const {records, size, left} = capacity(plan);
  const mib = (value: number) => (value / 1024 / 1024).toFixed(1).replace('.', ',');
  if (records > MAX_RECORDS || size >= MAX_BUNDLE_BYTES) {
    out.push('AVISO: con esto la memoria NO CABE en una copia de seguridad (export fallará). Guardar y buscar siguen igual.');
  } else if (records >= WARN_SHARE * MAX_RECORDS || size >= WARN_SHARE * MAX_BUNDLE_BYTES) {
    out.push('AVISO: con esto la memoria queda cerca del tope de la copia de seguridad.');
  }
  if (plan.lost.length > 0) {
    out.push(`AVISO: retiraste apartados de ficheros que ya no están: ${shown(plan.lost.join(', '))}. Si siguen en ` +
      'las notas que entran con otro título u otro corte, se guardarían otra vez: compruébalo antes del sí.');
  }
  if (plan.fragile.length > 0) {
    out.push(`AVISO: en ${shown(plan.fragile.join(', '))} hay un apartado que queda guardado en partes de cortes ` +
      'distintos. Si vuelven a cambiar sus espacios, puede guardarse otra vez y retirarse o sustituirse lo de ahora.');
  }
  if (plan.altered.length > 0) {
    out.push(`AVISO: retiraste apartados que ya no están como estaban en: ${shown(plan.altered.join(', '))}. Si su ` +
      'texto está en algo de lo que entra, se guardaría otra vez: compruébalo antes del sí.');
  }
  out.push(`Importar ${shown(folder)} (nombre: ${shown(name)})`);
  const list = (title: string, items: string[]) => {
    if (items.length === 0) return;
    out.push(`${title}: ${items.length}`);
    for (const item of all ? items : items.slice(0, LIST)) out.push(`  - ${shown(item)}`);
    if (!all && items.length > LIST) out.push(`  … y ${items.length - LIST} más (añade --all para verlas)`);
  };
  out.push(`Trozos a guardar: ${plan.adds.length}. Trozos a retirar: ${plan.retires.length}. ` +
    `Notas sin cambios: ${plan.same.length}.`);
  out.push(`Ficheros troceados: ${plan.processed}. Sin cambios por su huella: ${plan.unchanged}.`);
  const {received, rejected, unreadable, partial} = plan.outcome;
  out.push(`Recibidos: ${received}. Rechazados: ${rejected}. Sin poder leer: ${unreadable}. A medias: ${partial}.`);
  const replacing = plan.adds.filter(add => add.replaces).length;
  if (replacing > 0) out.push(`Sustituyen a otro trozo, que queda como historia: ${replacing}.`);
  if (plan.claims.affected > 0) {
    out.push(`Afirmaciones que pierden un apoyo: ${plan.claims.affected}; dejan de darse como conclusión: ` +
      `${plan.claims.unconcluded}. El apoyo no pasa a la nota nueva: decláralo si sigue valiendo.`);
  }
  if (plan.headers > 0) {
    out.push(`Guardados con la cabecera anterior, que llevaba el nombre del fichero: ${plan.headers}. ` +
      'Se sustituyen por la misma nota sin él.');
  }
  list('Notas que entran', plan.fresh);
  // Said once for each new file, also when it takes chunks from several.
  const extra = new Map(plan.extra);
  list('Cambian de sitio', plan.moves.map(({from, to, kept, replaced}) => {
    const line = [`${from} → ${to}:`,
      ...(kept ? [`${kept} trozos; 0 registros nuevos (su origen sigue diciendo ${from})`] : []),
      ...(replaced ? [`${replaced} trozos se guardan de nuevo y se retiran ${replaced} anteriores ` +
        `(${replaced} registros más en la copia)`] : [])].join(' ');
    const more = extra.get(to);
    extra.delete(to);
    return more ? `${line}; además, ${more} trozos nuevos` : line;
  }));
  list('Solo cambian espacios o mayúsculas',
    plan.rewritten.map(file => `${file}: la memoria conserva la escritura anterior`));
  list('Repetidos', [...new Set(plan.repeated)].map(file => `${file}: un apartado igual a otro; se guarda una vez`));
  list('Se parten', plan.split.map(([file, count]) => `${file}: ${count} trozos`));
  list('Cambiadas', plan.changed.map(file => {
    const retired = plan.retires.filter(retire => retire.file === file);
    const replaced = retired.length === 0 || retired.some(retire => retire.header) ||
      plan.adds.some(add => add.source_ref === `md:${name}/${file}`);
    return replaced ? `${file}: se sustituyen sus trozos cambiados` :
      `${file}: se retiran ${retired.length} trozos sin nada en su lugar`;
  }));
  list('Sin correspondencia clara (se retira lo anterior y se guarda lo nuevo, sin historia)', plan.unclear);
  list('Desaparecidas', plan.gone.map(file => `${file}: ya no está; se propone retirar sus trozos`));
  list('Saltadas', plan.skipped.map(entry => `${entry.file}: ${WHY[entry.why]}`));
  list('Fuera por parecer una contraseña o clave (no se guarda el apartado entero)',
    plan.secrets.map(secret => `${secret.file}, línea ${secret.line} (${secret.kind})`));
  list('No vuelven', [...new Set(plan.withdrawn)].map(file => `${file}: tiene un apartado retirado antes`));
  list('Vuelve dentro de otro trozo un texto que se retiró antes, porque está en el fichero', plan.within);
  list('Sin guardar por un apartado retirado', plan.held.map(file => `${file}: lo que retiraste ya no está como ` +
    'estaba y podría volver dentro de otro trozo; no se guarda ni se retira nada de este fichero. Si quieres ' +
    `guardarlo, repite la orden añadiendo --despite-withdrawal ${quoted(file)}`));
  out.push(`Copia de seguridad: quedará en ${records} de ${MAX_RECORDS} registros y unos ${mib(size)} de ` +
    `${mib(MAX_BUNDLE_BYTES)} MiB (caben unos ${left} trozos más). Los retirados siguen contando.`);
  return out.join('\n') + '\n';
}

// The additions first: an interrupted load leaves old and new side by side, never neither, and running it
// again finishes it. Up to MAX_BATCH_ITEMS changes go in one transaction, each with the revision of its file.
function apply(plan: Plan, hash: string, name: string, scope: Scope, database: string, warn: (text: string) => void) {
  const observe = plan.adds.map(({replaces, despite, ...add}, index) => ({...add, ...(despite && {despite_withdrawal: despite}), idempotency_key: `import:${hash}:${index}`,
    ...(replaces && {replaces: [{record_id: replaces.id, expected_version: 1}], reason_code: 'outdated'})}));
  const retire = plan.retires.map(({record_id, header}) => ({record_id, expected_version: 1,
    reason: 'import: the note changed or is gone',
    idempotency_key: `${header ? HEADER_KEY : 'import:'}${hash}:${record_id}`}));
  // Each batch with the positions of its additions.
  const batches: Array<{observe: typeof observe; retire: typeof retire; from: number}> = [];
  if (observe.length + retire.length <= MAX_BATCH_ITEMS) batches.push({observe, retire, from: 0});
  else {
    for (let i = 0; i < observe.length; i += MAX_BATCH_ITEMS) {
      batches.push({observe: observe.slice(i, i + MAX_BATCH_ITEMS), retire: [], from: i});
    }
    for (let i = 0; i < retire.length; i += MAX_BATCH_ITEMS) {
      batches.push({observe: [], retire: retire.slice(i, i + MAX_BATCH_ITEMS), from: observe.length});
    }
  }
  // The last batch that changes each file: its revision is complete there.
  const batchOf = new Map<string, number>();
  batches.forEach((batch, index) => {
    for (const add of plan.adds.slice(batch.from, batch.from + batch.observe.length)) {
      batchOf.set(add.source_ref.slice(`md:${name}/`.length), index);
    }
    for (const {record_id} of batch.retire) batchOf.set(plan.retires.find(item => item.record_id === record_id)!.file, index);
  });
  const ids = new Map<Add, string>();
  const store = new Store(database);
  try {
    let watermark: string | undefined;
    batches.forEach((batch, index) => {
      // A batch of nothing writes only the registry.
      const parsed = batch.observe.length + batch.retire.length > 0 ?
        parseBatch({schema_version: 1, observe: batch.observe, retire: batch.retire}) : {observe: [], retire: []};
      const done = runBatch(store, scope, parsed, (steps, observed) => {
        observed.forEach((id, at) => ids.set(plan.adds[batch.from + at], id));
        const entries: ImportEntry[] = plan.writes.flatMap(({resource, state, reason, hash, content, told, unread, uses}) => {
          const last = batchOf.get(resource) ?? batches.length - 1;
          const notes = uses.flatMap(note => typeof note === 'string' ? [note] : ids.get(note) ?? []);
          if (index === last) return [{resource, state, reason, hash, content, told, unread, notes}];
          // Before that, what is stored already says that it is not whole, so it is read again.
          const started = index < last && uses.some(note => typeof note !== 'string' && ids.has(note));
          return started ? [{resource, state: 'partial' as const, reason: 'interrupted' as const, hash: null, notes}] : [];
        });
        steps.sources((db, namespace) => recordImport(db, namespace, domainOf(name), entries));
      });
      if ('watermark_problem' in done) {
        warn('AVISO: se ha guardado, pero no se ha podido leer la marca de agua de las retiradas ' +
          `(${done.watermark_problem}). No guardes la anterior como si fuera la de ahora.\n`);
        watermark = undefined;
      } else watermark = done.watermark ?? watermark;
    });
    for (const warning of store.warnings) warn(JSON.stringify(warning) + '\n');
    if (observe.length > 0) warnBackup(store, scope, 'the import was saved');
    return watermark;
  } finally {
    store.close();
  }
}

type Io = {out: (text: string) => void; err: (text: string) => void; ask?: (question: string) => Promise<string>};

function terminal(): Io {
  return {
    out: text => { process.stdout.write(text); },
    err: text => { process.stderr.write(text); },
    ...(process.stdin.isTTY && process.stdout.isTTY && {ask: async (question: string) => {
      const reader = createInterface({input: process.stdin, output: process.stdout});
      try {
        return await reader.question(question);
      } finally {
        reader.close();
      }
    }}),
  };
}

// Who is asked is who is at the terminal: the caller cannot answer for them.
export async function importCommand(args: string[]) {
  const io = terminal();
  const positional: string[] = [];
  let confirm: string | undefined, name: string | undefined, keepMissing = false, all = false, bad = false;
  const despite = new Set<string>();
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--confirm' && args[i + 1]) confirm = args[++i];
    else if (args[i] === '--name' && args[i + 1]) name = args[++i];
    else if (args[i] === '--despite-withdrawal' && args[i + 1]) despite.add(args[++i]);
    else if (args[i] === '--keep-missing') keepMissing = true;
    else if (args[i] === '--all') all = true;
    else if (args[i].startsWith('-')) bad = true;
    else positional.push(args[i]);
  }
  if (bad || positional.length !== 3 || (name !== undefined && (/[/]/.test(name) || shown(name) !== name))) {
    io.err(USAGE);
    process.exitCode = 2;
    return;
  }
  const [folder, configPath, database] = positional;
  const identity = loadIdentity(configPath);
  if (isExpired(identity)) throw new CortexError('IDENTITY_EXPIRED');
  const {scope} = identity;
  if (!statSync(folder, {throwIfNoEntry: false})?.isDirectory()) throw new CortexError('NOT_FOUND', 'there is no such folder');
  const root = realpathSync(folder);
  name ??= shown(basename(root)) || 'notas';

  const plan = makePlan(root, name, scope, database, keepMissing, despite);
  io.out(report(plan, folder, name, all));
  if (plan.adds.length === 0 && plan.retires.length === 0) {
    io.out('No hay nada que guardar ni que retirar.\n');
    if (plan.writes.length === 0) return;
    io.out(`En el registro de fuentes cambia lo apuntado de ${plan.writes.length} ficheros; ninguna nota cambia.\n`);
  }
  const hash = hashOf(name, plan);
  if (confirm !== undefined) {
    if (confirm !== hash) {
      io.err('El valor de --confirm no coincide con este resumen: la carpeta o la memoria han cambiado, o está mal ' +
        'copiado. No se ha guardado nada. Revisa el resumen de arriba y confirma ese.\n');
      process.exitCode = 1;
      return;
    }
  } else {
    io.out('NADA SE HA GUARDADO TODAVÍA.\n');
    if (!io.ask) {
      io.out(`Para guardar exactamente esto, repite la orden añadiendo --confirm ${hash}\n`);
      return;
    }
    const answer = (await io.ask('¿Guardar exactamente esto? Escribe "sí" para confirmar: ')).trim().toLowerCase();
    if (answer !== 'sí' && answer !== 'si') {
      io.out('No se ha guardado nada.\n');
      return;
    }
    // The question may have waited a long time: the yes holds only if the plan is still the one that was shown.
    if (hashOf(name, makePlan(root, name, scope, database, keepMissing, despite)) !== hash) {
      io.err('La carpeta o la memoria han cambiado mientras contestabas. No se ha guardado nada. Repite la orden para ' +
        'ver el resumen de ahora.\n');
      process.exitCode = 1;
      return;
    }
  }
  const watermark = apply(plan, hash, name, scope, database, io.err);
  const replaced = plan.adds.filter(add => add.replaces).length;
  io.out(`Guardado: ${plan.adds.length} trozos nuevos, ${plan.retires.length} retirados.` +
    `${replaced > 0 ? ` Sustituidos, con su texto anterior como historia: ${replaced}.` : ''}\n`);
  if (watermark !== undefined) io.out(`Marca de agua de las retiradas (guárdala para restaurar): ${watermark}\n`);
}
