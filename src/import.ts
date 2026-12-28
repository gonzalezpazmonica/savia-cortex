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
import { CortexError, MAX_BUNDLE_BYTES, Store } from './store.ts';

const USAGE = 'Usage: cortex import <folder> <scope.json> <database> [--confirm <hash>] [--keep-missing] ' +
  '[--name <name>] [--all] [--despite-withdrawal <file>]...\n';
// A chunk aims at this size: a longer note is cut at its headings, a longer section at its paragraphs.
const CHUNK_BYTES = 4000;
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
    const mark = /^ {0,3}(```|~~~)/.exec(line.text)?.[1];
    if (mark) fence = fence === undefined ? mark : fence === mark ? undefined : fence;
    const heading = fence === undefined ? /^ {0,3}(#{1,6})[ \t]+(.*?)(?:[ \t]+#+)?[ \t]*$/.exec(line.text) : null;
    if (!heading || !heading[2] || heading[2].length > MAX_HEADING) { open.at(-1)!.own.push(line); continue; }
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

// Pieces of at most CHUNK_BYTES, cut at blank lines, else at line ends, else at blanks. Nothing is dropped.
function pieces(text: string): string[] {
  const out: string[] = [];
  let current = '';
  const add = (part: string, glue: string) => {
    if (current && bytes(current) + bytes(glue) + bytes(part) > CHUNK_BYTES) { out.push(current); current = ''; }
    current = current ? current + glue + part : part;
  };
  for (const block of text.split(/\n[ \t]*\n/)) {
    if (bytes(block) <= CHUNK_BYTES) { add(block, '\n\n'); continue; }
    for (const [index, line] of block.split('\n').entries()) {
      const glue = index === 0 ? '\n\n' : '\n';
      if (bytes(line) <= CHUNK_BYTES) { add(line, glue); continue; }
      for (const [at, word] of line.split(' ').entries()) {
        const space = at === 0 ? glue : ' ';
        if (bytes(word) <= CHUNK_BYTES) { add(word, space); continue; }
        const points = [...word];
        for (let i = 0; i < points.length; i += CHUNK_BYTES / 4) add(points.slice(i, i + CHUNK_BYTES / 4).join(''), i ? '' : space);
      }
    }
  }
  if (current) out.push(current);
  return out;
}

// `text` is what is stored. `before` is what the first version stored for the same chunk of a note in `file`:
// it closed the header with the file name, which also stood in for a missing title.
export type Chunk = {text: string; body: string; before: (file: string) => string};
const stem = (file: string) => basename(file).replace(/\.(md|markdown)$/i, '');

export function chunkNote(source: string, file: string): {chunks: Chunk[]; secrets: Secret[]} {
  const {title: named, titleLine, root} = outline(source);
  const first = root.children.find(child => child.level === 1);
  const own = named ?? first?.title;
  const chunks: Chunk[] = [];
  const secrets: Secret[] = [];
  const found = (lines: Line[]) => lines.flatMap(line => {
    const kind = secretIn(line.text);
    return kind ? [{line: line.number, kind}] : [];
  });
  // A title that holds a secret would go into every chunk. A file name stands for a missing title.
  const titleSecret = secretIn(own ?? stem(file));
  if (titleSecret) return {chunks, secrets: [{line: titleLine ?? first?.heading?.number ?? 1, kind: titleSecret}]};
  // `path` holds the headings above the chunk, the title of the note not yet taken out.
  const emit = (path: string[], body: string) => {
    const parts = bytes(body) <= CHUNK_BYTES ? [body] : pieces(body);
    parts.forEach((part, index) => {
      const label = parts.length > 1 ? `, parte ${index + 1} de ${parts.length}` : '';
      const under = (header: string) => (header && part ? `${header}\n\n${part}` : header || part);
      const header = (titles: string[], after: string) => `# ${shown(titles.join(' › '))}${label}${after}`;
      const titles = [...(own === undefined ? [] : [own]), ...path.filter(entry => entry !== own)];
      const text = under(titles.length > 0 || label ? header(titles, '') : '');
      if (!text) return;
      chunks.push({text, body: part, before: old => {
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
    if (secret.length === 0 && bytes(joined(under)) <= CHUNK_BYTES) {
      // The heading that gives the note its title is already in the header line.
      const body = joined(section === root && first !== undefined && first.title === own ? under.filter(line => line !== first.heading) : under);
      if (body || section.heading || named !== undefined) emit(inside, body);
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
  return {chunks, secrets};
}

// --- The folder. Links are not followed; hidden and binary files stay out. ---

type Note = {file: string; observed_at: string; chunks: Chunk[]; secrets: Secret[]};
type Skipped = {file: string; why: string; directory?: boolean};

function readFolder(folder: string): {notes: Note[]; skipped: Skipped[]} {
  const notes: Note[] = [];
  const skipped: Skipped[] = [];
  const walk = (relative: string) => {
    let entries;
    try {
      entries = readdirSync(join(folder, relative), {withFileTypes: true});
    } catch (error) {
      if (!relative) throw new CortexError('UNAVAILABLE', 'the folder cannot be read', error);
      skipped.push({file: relative, why: 'no se puede leer', directory: true});
      return;
    }
    for (const entry of entries.sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const file = relative ? `${relative}/${entry.name}` : entry.name;
      const skip = (why: string) => skipped.push({file, why, directory: entry.isDirectory()});
      if (entry.name.startsWith('.')) skip('oculto');
      else if (entry.isSymbolicLink()) skipped.push({file, why: 'es un enlace: no se sigue', directory: true});
      else if (entry.isDirectory()) walk(file);
      else if (!entry.isFile() || !/\.(md|markdown)$/i.test(entry.name)) skip('no es Markdown');
      else readNote(file, skip);
    }
  };
  const readNote = (file: string, skip: (why: string) => void) => {
    let content: Buffer, modified: Date;
    try {
      // O_NOFOLLOW: a file swapped for a link after it was listed is not followed.
      const fd = openSync(join(folder, file), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      try {
        const stat = fstatSync(fd);
        if (!stat.isFile()) return skip('no es un fichero');
        if (stat.size > MAX_FILE_BYTES) return skip('pesa más de 1 MiB: divídela');
        [content, modified] = [readFileSync(fd), stat.mtime];
      } finally {
        closeSync(fd);
      }
    } catch {
      return skip('no se puede leer');
    }
    let source: string;
    try {
      source = new TextDecoder('utf-8', {fatal: true}).decode(content);
    } catch {
      return skip('es binario o no es texto UTF-8');
    }
    if (source.includes('\0')) return skip('es binario o no es texto UTF-8');
    const {chunks, secrets} = chunkNote(source.replace(/\r\n?/g, '\n'), file);
    if (chunks.length === 0 && secrets.length === 0) skipped.push({file, why: 'está vacía'});
    const observed_at = modified.toISOString();
    notes.push({file, observed_at: /^\d{4}-/.test(observed_at) ? observed_at : new Date().toISOString(), chunks, secrets});
  };
  walk('');
  return {notes, skipped};
}

// --- The plan: what there is against what there was. ---

type Add = {source_ref: string; observed_at: string; text: string};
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
  moves: Move[]; repeated: string[]; headers: number; records: number; bytes: number;
  // Records of the memory that are no longer current, of any origin. A retirement leaves `records` as it was.
  notCurrent: number;
  // Files whose text differs from their record only in spaces or capitals, and new chunks of renamed files.
  rewritten: string[]; extra: Map<string, number>;
};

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
function imported(store: Store, scope: Scope, prefix: string) {
  const live = current(store, scope, prefix);
  // The retirements of every name: a text migrated under one name is asked about under another.
  const {records, retirements, not_current: notCurrent} =
    store.reader(scope).retired({source_prefix: prefix, key_prefix: 'import'});
  const own = retirements.map(row => ({id: row.record_id, prefix: importKey(row.request_key, row.record_id)}));
  const byImport = new Set(own.filter(row => row.prefix).map(row => row.id));
  const migrated = new Set(own.filter(row => row.prefix === HEADER_KEY).map(row => row.id));
  const withdrawn = new Set<string>();
  const byPerson = new Map<string, string>();
  for (const {record_id, source_ref} of records) {
    const file = source_ref.slice(prefix.length);
    withdrawn.add(file);
    if (!byImport.has(record_id)) byPerson.set(record_id, file);
  }
  return {live, withdrawn, byPerson, migrated, notCurrent};
}

function makePlan(folder: string, name: string, scope: Scope, database: string, keepMissing: boolean,
  despite: Set<string>): Plan {
  const {notes, skipped} = readFolder(folder);
  const prefix = `md:${name}/`;
  // Nothing is created before the yes, so a database that is not there stays that way.
  const store = statSync(database, {throwIfNoEntry: false})?.size ? new Store(database, true) : undefined;
  try {
    const {live: before, withdrawn, byPerson, migrated, notCurrent} = store ? imported(store, scope, prefix) :
      {live: [], withdrawn: new Set<string>(), byPerson: new Map<string, string>(), migrated: new Set<string>(),
        notCurrent: 0};
    const known = new Set(before.map(record => record.source_ref));
    const plan: Plan = {adds: [], retires: [], fresh: [], changed: [], same: [], gone: [], split: [], withdrawn: [],
      skipped, secrets: [], moves: [], repeated: [], headers: 0, records: 0, bytes: 0, rewritten: [], extra: new Map(),
      held: [], lost: [], altered: [], notCurrent};
    const read = new Set<string>();
    const chunks: Array<{note: Note; source_ref: string; chunk: Chunk; done?: boolean}> = [];
    for (const note of notes) {
      const source_ref = prefix + note.file;
      if (bytes(source_ref) > 1024) { skipped.push({file: note.file, why: 'la ruta es demasiado larga'}); continue; }
      read.add(source_ref);
      plan.secrets.push(...note.secrets.map(secret => ({...secret, file: note.file})));
      chunks.push(...note.chunks.map(chunk => ({note, source_ref, chunk})));
    }
    const move = (from: string, to: string, how: 'kept' | 'replaced') => {
      let entry = plan.moves.find(item => item.from === from && item.to === to);
      if (!entry) plan.moves.push(entry = {from, to, kept: 0, replaced: 0});
      entry[how]++;
    };
    // Texts are compared as withdrawals are (src/marks.ts): retiring a text and storing one that differs only in
    // spaces or capitals would mark the one that stays. For the same reason one text is stored once.
    const kept = new Set<string>();
    const held = new Set<string>();
    const keep = (record: {id: string; text: string}) => { kept.add(record.id); held.add(normalise(record.text)); };
    // A record that stays for a chunk of `file` that is written a little differently.
    const stays = (record: {id: string; text: string}, chunk: Chunk, file: string) => {
      keep(record);
      if (record.text !== chunk.text) plan.rewritten.push(file);
    };
    // First every chunk that is where it was, so that no other takes its record.
    const free = new Map<string, typeof before>();
    for (const record of before) {
      const key = normalise(record.text);
      free.set(key, [...(free.get(key) ?? []), record]);
    }
    for (const item of chunks) {
      const list = free.get(normalise(item.chunk.text));
      const at = list?.findIndex(record => record.source_ref === item.source_ref) ?? -1;
      if (at >= 0) { stays(list!.splice(at, 1)[0], item.chunk, item.note.file); item.done = true; }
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
    const recognised = new Set<string>();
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
      if (held.has(key)) { plan.repeated.push(note.file); continue; }
      // Withdrawn as it is now, or with the old header under this name or one a withdrawn record had. The old
      // header says nothing while a record of the same chunk is still visible: that one is replaced.
      const olds = earlier.get(item);
      const asked = olds ? [chunk.text] : [chunk.text, ...new Set([note.file, ...withdrawn].map(chunk.before))];
      // A record that only lost its old header was not withdrawn.
      const matched = !store ? [] : asked.flatMap(text => store.withdrawnBefore(scope.namespace, text))
        .filter(({record_id}) => !migrated.has(record_id));
      matched.forEach(({record_id}) => recognised.add(record_id));
      if (matched.length > 0) {
        plan.withdrawn.push(note.file);
        // Nothing replaces the visible copy, so it is not retired.
        olds?.forEach(keep);
        continue;
      }
      held.add(key);
      plan.adds.push({source_ref, observed_at: note.observed_at, text: chunk.text});
      added.set(note, [...(added.get(note) ?? []), chunk.text]);
    }
    // A withdrawn text is recognised only whole. When a chunk the person withdrew is no longer found in its file
    // as it was, the note was retitled, cut in another way or reworded, and a new chunk may carry it: nothing of
    // that file is written or retired until the person says so.
    const refFile = (source_ref: string) => source_ref.slice(prefix.length);
    const carried = (file: string) => new Set(chunks.filter(item => item.note.file === file).flatMap(({chunk}) =>
      [chunk.text, chunk.before(file)]
        .flatMap(text => store!.withdrawnBefore(scope.namespace, text).map(({record_id}) => record_id))));
    const adding = new Set(plan.adds.map(add => refFile(add.source_ref)));
    const files = new Set(byPerson.values());
    for (const file of adding) {
      // A name with control characters is proposed with '?' in their place, and accepted so.
      if (!files.has(file) || despite.has(file) || despite.has(shown(file))) continue;
      const here = carried(file);
      if ([...byPerson].some(([id, from]) => from === file && !here.has(id))) plan.held.push(file);
    }
    const holding = new Set(plan.held);
    plan.adds = plan.adds.filter(add => !holding.has(refFile(add.source_ref)));
    for (const note of notes) if (holding.has(note.file)) added.delete(note);
    for (const record of before) if (holding.has(refFile(record.source_ref))) kept.add(record.id);
    // Nor is an old copy of another file whose replacement is held.
    for (const [item, records] of earlier) if (holding.has(item.note.file)) records.forEach(keep);
    // What the person withdrew and is nowhere as it was may be inside what enters: a file renamed and retitled, a
    // section moved, another file under the old name. That can only be said.
    if (plan.adds.length > 0) {
      const nowhere = [...new Set([...byPerson].filter(([id]) => !recognised.has(id)).map(([, file]) => file))].sort();
      plan.lost = nowhere.filter(file => !read.has(prefix + file));
      plan.altered = nowhere.filter(file => read.has(prefix + file));
    }
    // A record with the old header of a chunk that is being written: it is replaced, not lost.
    const written = new Map(plan.adds.map(add => [add.text, add.source_ref.slice(prefix.length)]));
    const replacements = new Map<string, {file: string; text: string}>();
    for (const [{chunk}, records] of earlier) {
      const file = written.get(chunk.text);
      if (file === undefined) continue;
      for (const record of records) replacements.set(record.id, {file, text: chunk.text});
    }
    const pending = before.filter(record => !kept.has(record.id));
    // A file that is there but could not be read says nothing about its records: they stay.
    const unread = skipped.filter(entry => entry.why !== 'está vacía');
    const present = (source_ref: string) => unread.some(entry => source_ref === prefix + entry.file ||
      (entry.directory === true && source_ref.startsWith(prefix + entry.file + '/')));
    const changedRefs = new Set<string>();
    const missing = new Set<string>();
    for (const record of pending) {
      const file = record.source_ref.slice(prefix.length);
      const to = replacements.get(record.id)?.file;
      if (to !== undefined) plan.headers++;
      if (read.has(record.source_ref)) changedRefs.add(record.source_ref);
      else if (to !== undefined) move(file, to, 'replaced');
      else if (present(record.source_ref) || keepMissing) continue;
      else missing.add(file);
      plan.retires.push({record_id: record.id, file, text: record.text, header: to !== undefined});
    }
    const movedTo = new Set(plan.moves.map(item => item.to));
    const replacing = new Set([...replacements.values()].map(({text}) => text));
    for (const note of notes) {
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
    plan.same = [...read].filter(ref => known.has(ref) && !changedRefs.has(ref) && !rewritten.has(ref) &&
      !holding.has(refFile(ref)));
    const status = store?.backupStatus(scope);
    plan.records = status?.records ?? 0;
    plan.bytes = status ? status.bytes ?? MAX_BUNDLE_BYTES : 0;
    return plan;
  } finally {
    store?.close();
  }
}

const hashOf = (name: string, plan: Plan) => createHash('sha256').update(JSON.stringify([name,
  plan.adds.map(add => [add.source_ref, add.text]), plan.retires.map(retire => retire.record_id),
  plan.records, plan.notCurrent]))
  .digest('hex').slice(0, 16);

// What a backup will hold afterwards. An estimate of the bytes; exact for the records, and a withdrawn record
// still counts as one.
function capacity(plan: Plan) {
  const records = plan.records + plan.adds.length;
  const added = plan.adds.reduce((sum, add) => sum + bytes(JSON.stringify(add)) + 190, 0);
  const freed = plan.retires.reduce((sum, retire) => sum + bytes(JSON.stringify(retire.text)) - 140, 0);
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
  list('Desaparecidas', plan.gone.map(file => `${file}: ya no está; se propone retirar sus trozos`));
  list('Saltadas', plan.skipped.map(entry => `${entry.file}: ${entry.why}`));
  list('Fuera por parecer una contraseña o clave (no se guarda el apartado entero)',
    plan.secrets.map(secret => `${secret.file}, línea ${secret.line} (${secret.kind})`));
  list('No vuelven', [...new Set(plan.withdrawn)].map(file => `${file}: tiene un apartado retirado antes`));
  list('Sin guardar por un apartado retirado', plan.held.map(file => `${file}: lo que retiraste ya no está como ` +
    'estaba y podría volver dentro de otro trozo; no se guarda ni se retira nada de este fichero. Si quieres ' +
    `guardarlo, repite la orden añadiendo --despite-withdrawal ${quoted(file)}`));
  out.push(`Copia de seguridad: quedará en ${records} de ${MAX_RECORDS} registros y unos ${mib(size)} de ` +
    `${mib(MAX_BUNDLE_BYTES)} MiB (caben unos ${left} trozos más). Los retirados siguen contando.`);
  return out.join('\n') + '\n';
}

// The additions first: an interrupted load leaves old and new side by side, never neither, and running it
// again finishes it. Up to MAX_BATCH_ITEMS changes go in one transaction.
function apply(plan: Plan, hash: string, scope: Scope, database: string, warn: (text: string) => void) {
  const observe = plan.adds.map((add, index) => ({...add, idempotency_key: `import:${hash}:${index}`}));
  const retire = plan.retires.map(({record_id, header}) => ({record_id, expected_version: 1,
    reason: 'import: the note changed or is gone',
    idempotency_key: `${header ? HEADER_KEY : 'import:'}${hash}:${record_id}`}));
  const batches: Array<{observe: typeof observe; retire: typeof retire}> = [];
  if (observe.length + retire.length <= MAX_BATCH_ITEMS) batches.push({observe, retire});
  else {
    for (let i = 0; i < observe.length; i += MAX_BATCH_ITEMS) batches.push({observe: observe.slice(i, i + MAX_BATCH_ITEMS), retire: []});
    for (let i = 0; i < retire.length; i += MAX_BATCH_ITEMS) batches.push({observe: [], retire: retire.slice(i, i + MAX_BATCH_ITEMS)});
  }
  const store = new Store(database);
  try {
    let watermark: string | undefined;
    for (const batch of batches) watermark = runBatch(store, scope, parseBatch({schema_version: 1, ...batch})).watermark ?? watermark;
    for (const warning of store.warnings) warn(JSON.stringify(warning) + '\n');
    if (observe.length > 0) warnBackup(store, scope, 'the import was saved');
    return watermark;
  } finally {
    store.close();
  }
}

export type Io = {out: (text: string) => void; err: (text: string) => void; ask?: (question: string) => Promise<string>};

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

export async function importCommand(args: string[], io: Io = terminal()) {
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
    return;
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
  const watermark = apply(plan, hash, scope, database, io.err);
  io.out(`Guardado: ${plan.adds.length} trozos nuevos, ${plan.retires.length} retirados.\n`);
  if (watermark !== undefined) io.out(`Marca de agua de las retiradas (guárdala para restaurar): ${watermark}\n`);
}
