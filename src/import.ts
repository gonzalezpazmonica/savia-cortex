// `cortex import <folder>`: a folder of Markdown notes into the memory, on top of `cortex batch`
// (docs/specs/SC-010-A1-folder-import.md). It reads the folder, says what it would do, and writes only after
// an explicit yes: "sí" at a terminal, or `--confirm` with the hash of the plan that was shown.
//
// What was imported before is read back from the records themselves: `source_ref` is `md:<name>/<file>` and
// each chunk opens with its title and file. So there is no state file that could drift from the database.
import { createHash } from 'node:crypto';
import { closeSync, constants, fstatSync, openSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { basename, join } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { DatabaseSync } from 'node:sqlite';
import { warnBackup } from './backup_warning.ts';
import { MAX_BATCH_ITEMS, parseBatch, runBatch } from './batch.ts';
import { isExpired, loadIdentity } from './identity.ts';
import { CortexError, MAX_BUNDLE_BYTES, Store } from './store.ts';

const USAGE = 'Usage: cortex import <folder> <scope.json> <database> [--confirm <hash>] [--keep-missing] ' +
  '[--name <name>] [--all]\n';
// A chunk aims at this size: a longer note is cut at its headings, a longer section at its paragraphs.
const CHUNK_BYTES = 4000;
const MAX_FILE_BYTES = 1024 * 1024;
// A longer "heading" is taken as text, so that a title never grows without bound.
const MAX_HEADING = 200;
const MAX_RECORDS = 4096; // of a backup (src/store.ts)
const WARN_SHARE = 0.8;
const LIST = 30;
const CONTROL = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g;
const shown = (value: string) => value.replace(CONTROL, '?');
const bytes = (value: string) => Buffer.byteLength(value, 'utf8');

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

export function chunkNote(source: string, file: string): {chunks: string[]; secrets: Secret[]} {
  const {title: named, titleLine, root} = outline(source);
  const first = root.children.find(child => child.level === 1);
  const title = named ?? first?.title ?? basename(file).replace(/\.(md|markdown)$/i, '');
  const chunks: string[] = [];
  const secrets: Secret[] = [];
  const found = (lines: Line[]) => lines.flatMap(line => {
    const kind = secretIn(line.text);
    return kind ? [{line: line.number, kind}] : [];
  });
  // A title that holds a secret would go into every chunk.
  const titleSecret = secretIn(title);
  if (titleSecret) return {chunks, secrets: [{line: titleLine ?? first?.heading?.number ?? 1, kind: titleSecret}]};
  const emit = (path: string[], body: string) => {
    const parts = bytes(body) <= CHUNK_BYTES ? [body] : pieces(body);
    parts.forEach((part, index) => {
      const label = parts.length > 1 ? `, parte ${index + 1} de ${parts.length}` : '';
      const header = `# ${shown([title, ...path].join(' › '))}${label} (${shown(file)})`;
      chunks.push(part ? `${header}\n\n${part}` : header);
    });
  };
  const visit = (section: Section, path: string[]) => {
    const inside = section.heading && section.title !== title ? [...path, section.title] : path;
    const under = [...section.own, ...section.children.flatMap(allLines)];
    const secret = found(section.heading ? [section.heading, ...under] : under);
    // Whole, when it is short enough and holds nothing that has to stay out.
    if (secret.length === 0 && bytes(joined(under)) <= CHUNK_BYTES) {
      // The heading that gives the note its title is already in the header line.
      const body = joined(section === root && first?.title === title ? under.filter(line => line !== first.heading) : under);
      if (body || section.heading || named !== undefined) emit(inside, body);
      return;
    }
    // Otherwise its own text and then each subsection. A secret keeps out only the section that holds it.
    const own = found(section.heading ? [section.heading, ...section.own] : section.own);
    secrets.push(...own);
    if (own.length === 0 && joined(section.own)) emit(inside, joined(section.own));
    // A heading that holds a secret would go into the header of everything under it.
    if (section.heading && secretIn(section.heading.text)) return;
    for (const child of section.children) visit(child, inside);
  };
  visit(root, []);
  return {chunks, secrets};
}

// --- The folder. Links are not followed; hidden and binary files stay out. ---

type Note = {file: string; observed_at: string; chunks: string[]; secrets: Secret[]};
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
type Retire = {record_id: string; file: string; text: string};
type Plan = {
  adds: Add[]; retires: Retire[]; fresh: string[]; changed: string[]; same: string[]; gone: string[];
  split: Array<[string, number]>; withdrawn: string[]; skipped: Skipped[]; secrets: Array<Secret & {file: string}>;
  records: number; bytes: number;
};

type Scope = Parameters<Store['inBatch']>[0];

// The visible records imported under this name. Read from the table; `get` hides what the store hides.
function imported(store: Store, scope: Scope, database: string, prefix: string) {
  const db = new DatabaseSync(database, {readOnly: true});
  let rows;
  try {
    rows = db.prepare(`SELECT id, source_ref FROM records WHERE namespace=? AND text IS NOT NULL
      AND substr(source_ref,1,length(?))=? ORDER BY rowid`).all(scope.namespace, prefix, prefix);
  } finally {
    db.close();
  }
  return rows.flatMap(row => {
    const {text} = store.execute(scope, 'get', {record_id: String(row.id)}) as {text: string | null};
    return text === null ? [] : [{id: String(row.id), source_ref: String(row.source_ref), text}];
  });
}

function makePlan(folder: string, name: string, scope: Scope, database: string, keepMissing: boolean): Plan {
  const {notes, skipped} = readFolder(folder);
  const prefix = `md:${name}/`;
  // Nothing is created before the yes, so a database that is not there stays that way.
  const store = statSync(database, {throwIfNoEntry: false})?.size ? new Store(database, true) : undefined;
  try {
    const before = store ? imported(store, scope, database, prefix) : [];
    const free = new Map<string, string[]>();
    for (const record of before) {
      const key = JSON.stringify([record.source_ref, record.text]);
      free.set(key, [...(free.get(key) ?? []), record.id]);
    }
    const known = new Set(before.map(record => record.source_ref));
    const plan: Plan = {adds: [], retires: [], fresh: [], changed: [], same: [], gone: [], split: [], withdrawn: [],
      skipped, secrets: [], records: 0, bytes: 0};
    const kept = new Set<string>();
    const changedRefs = new Set<string>();
    const read = new Set<string>();
    for (const note of notes) {
      const source_ref = prefix + note.file;
      if (bytes(source_ref) > 1024) { skipped.push({file: note.file, why: 'la ruta es demasiado larga'}); continue; }
      read.add(source_ref);
      plan.secrets.push(...note.secrets.map(secret => ({...secret, file: note.file})));
      let added = 0;
      for (const text of note.chunks) {
        const match = free.get(JSON.stringify([source_ref, text]))?.shift();
        if (match !== undefined) { kept.add(match); continue; }
        if (store && store.withdrawnBefore(scope.namespace, text).length > 0) { plan.withdrawn.push(note.file); continue; }
        plan.adds.push({source_ref, observed_at: note.observed_at, text});
        added++;
      }
      if (added > 0 && note.chunks.length > 1) plan.split.push([note.file, note.chunks.length]);
      if (added > 0 && known.has(source_ref)) changedRefs.add(source_ref);
      else if (added > 0) plan.fresh.push(note.file);
    }
    // A file that is there but could not be read says nothing about its records: they stay.
    const unread = skipped.filter(entry => entry.why !== 'está vacía');
    const present = (source_ref: string) => unread.some(entry => source_ref === prefix + entry.file ||
      (entry.directory === true && source_ref.startsWith(prefix + entry.file + '/')));
    const missing = new Set<string>();
    for (const record of before) {
      if (kept.has(record.id)) continue;
      const file = record.source_ref.slice(prefix.length);
      if (read.has(record.source_ref)) changedRefs.add(record.source_ref);
      else if (present(record.source_ref) || keepMissing) continue;
      else missing.add(file);
      plan.retires.push({record_id: record.id, file, text: record.text});
    }
    plan.changed = [...changedRefs].map(ref => ref.slice(prefix.length)).sort();
    plan.gone = [...missing].sort();
    plan.same = [...read].filter(ref => known.has(ref) && !changedRefs.has(ref));
    const status = store?.backupStatus(scope);
    plan.records = status?.records ?? 0;
    plan.bytes = status ? status.bytes ?? MAX_BUNDLE_BYTES : 0;
    return plan;
  } finally {
    store?.close();
  }
}

const hashOf = (name: string, plan: Plan) => createHash('sha256').update(JSON.stringify([name,
  plan.adds.map(add => [add.source_ref, add.text]), plan.retires.map(retire => retire.record_id), plan.records]))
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
  out.push(`Importar ${shown(folder)} (nombre: ${shown(name)})`);
  const list = (title: string, items: string[]) => {
    if (items.length === 0) return;
    out.push(`${title}: ${items.length}`);
    for (const item of all ? items : items.slice(0, LIST)) out.push(`  - ${shown(item)}`);
    if (!all && items.length > LIST) out.push(`  … y ${items.length - LIST} más (añade --all para verlas)`);
  };
  out.push(`Trozos a guardar: ${plan.adds.length}. Trozos a retirar: ${plan.retires.length}. ` +
    `Notas sin cambios: ${plan.same.length}.`);
  list('Notas que entran', plan.fresh);
  list('Se parten', plan.split.map(([file, count]) => `${file}: ${count} trozos`));
  list('Cambiadas', plan.changed.map(file => `${file}: se sustituyen sus trozos cambiados`));
  list('Desaparecidas', plan.gone.map(file => `${file}: ya no está; se propone retirar sus trozos`));
  list('Saltadas', plan.skipped.map(entry => `${entry.file}: ${entry.why}`));
  list('Fuera por parecer una contraseña o clave (no se guarda el apartado entero)',
    plan.secrets.map(secret => `${secret.file}, línea ${secret.line} (${secret.kind})`));
  list('No vuelven', [...new Set(plan.withdrawn)].map(file => `${file}: tiene un apartado retirado antes`));
  out.push(`Copia de seguridad: quedará en ${records} de ${MAX_RECORDS} registros y unos ${mib(size)} de ` +
    `${mib(MAX_BUNDLE_BYTES)} MiB (caben unos ${left} trozos más). Los retirados siguen contando.`);
  return out.join('\n') + '\n';
}

// The additions first: an interrupted load leaves old and new side by side, never neither, and running it
// again finishes it. Up to MAX_BATCH_ITEMS changes go in one transaction.
function apply(plan: Plan, hash: string, scope: Scope, database: string, warn: (text: string) => void) {
  const observe = plan.adds.map((add, index) => ({...add, idempotency_key: `import:${hash}:${index}`}));
  const retire = plan.retires.map(({record_id}) => ({record_id, expected_version: 1,
    reason: 'import: the note changed or is gone', idempotency_key: `import:${hash}:${record_id}`}));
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
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--confirm' && args[i + 1]) confirm = args[++i];
    else if (args[i] === '--name' && args[i + 1]) name = args[++i];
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

  const plan = makePlan(root, name, scope, database, keepMissing);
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
  }
  const watermark = apply(plan, hash, scope, database, io.err);
  io.out(`Guardado: ${plan.adds.length} trozos nuevos, ${plan.retires.length} retirados.\n`);
  if (watermark !== undefined) io.out(`Marca de agua de las retiradas (guárdala para restaurar): ${watermark}\n`);
}
