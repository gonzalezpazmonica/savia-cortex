// Daily local backup of one Cortex database (guide: docs/guides/copia-diaria.md).
//
//   copia_diaria.ts copiar <scope.json> <database> --destino DIR
//   copia_diaria.ts estado <database> --destino DIR
//   copia_diaria.ts recuperar <scope.json> <new-database> --destino DIR [--keep RECORD_ID]... [--compare-with DATABASE]
//   copia_diaria.ts confirmar-clave
//
// A copy is a copy in parts of all that the memory has (`export-set`, with the history), the withdrawal ledger and the
// watermark. It is written aside, recovered into an empty database as `recuperar` does it, compared section by section, and
// only then given its name. Those made before the parts hold one file of `export`, and are still read. It uses no network and
// never creates DIR: an unmounted disk must fail, not fill the folder under its mount point.
import { createHash } from 'node:crypto';
import { closeSync, copyFileSync, existsSync, fsyncSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, realpathSync,
  renameSync, fstatSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { readBundle, validateNote } from '../src/bundle.ts';
import { readManifest, readPart, SECTIONS } from '../src/bundle_set.ts';
import { aroundRestore, report } from '../src/control.ts';
import { WithdrawnBefore } from '../src/errors.ts';
import { isExpired, loadIdentity } from '../src/identity.ts';
import { readKeyring, stateDir } from '../src/marks.ts';
import { CortexError, Store } from '../src/store.ts';

const KEEP = 7;
const MAX_AGE_HOURS = 26;
const COPY = /^copia-(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)(\d{3})Z$/;
const PARTIAL = '.parcial-';
const LOCK = '.candado';
const PARTS = 'partes';
const BUNDLE = 'bundle.json';
const BESIDE = ['retiradas.jsonl', 'marca.txt'];
const TRIAL = /^cortex-prueba-(\d+)-/;
const KEY = 'withdrawal.key';
const CONFIRMED = 'withdrawal.key.guardada';
const USAGE = 'Uso: copia_diaria.ts copiar <scope.json> <base> --destino DIR\n' +
  '     copia_diaria.ts estado <base> --destino DIR\n' +
  '     copia_diaria.ts recuperar <scope.json> <base-nueva> --destino DIR [--keep <record_id>]... [--compare-with <base-anterior>]\n' +
  '     copia_diaria.ts confirmar-clave\n';

type Scope = {principal: string; namespace: string};
// What a copy or a memory holds, by what is compared: each note by its fingerprint, each old text, and every item of the other
// sections, which a copy of before the parts does not have.
type Contents = {notes: Map<string, {version: number; hash: string; text: string | null}>; history: Map<string, string>;
  withdrawn: Set<string>; rest?: Map<string, string[]>};

const sha = (path: string) => createHash('sha256').update(readFileSync(path)).digest('hex');
const copiesIn = (destination: string) => readdirSync(destination).filter(name => COPY.test(name)).sort();
const timeOf = (name: string) => Date.parse(name.replace(COPY, '$1-$2-$3T$4:$5:$6.$7Z'));
const hoursSince = (name: string) => (Date.now() - timeOf(name)) / 3_600_000;
const localTime = (name: string) => new Date(timeOf(name)).toLocaleString('es-ES', {dateStyle: 'long', timeStyle: 'short'});
const warn = (text: string) => process.stderr.write(`AVISO: ${text}\n`);

const files = (copy: string) => existsSync(join(copy, BUNDLE)) ? [BUNDLE, ...BESIDE] :
  [...readdirSync(join(copy, PARTS)).sort().map(name => join(PARTS, name)), ...BESIDE];
const fingerprints = (copy: string) => Object.fromEntries(files(copy).map(file => [file, sha(join(copy, file))]));

function intact(path: string): boolean {
  try {
    const {sha256} = JSON.parse(readFileSync(join(path, 'resumen.json'), 'utf8'));
    const now = fingerprints(path);
    return Object.keys(sha256).length === Object.keys(now).length && Object.entries(now).every(([file, hash]) => sha256[file] === hash);
  } catch {
    return false;
  }
}

// The newest copy whose files are still the ones that were verified, among the names given.
const newestIntact = (destination: string, names: string[]) => [...names].reverse()
  .find(name => intact(join(destination, name)));
const stamp = () => 'copia-' + new Date().toISOString().replace(/[-:.]/g, '');

function sync(path: string) {
  const fd = openSync(path, 'r');
  try { fsyncSync(fd); } finally { closeSync(fd); }
}

// One copy at a time for each destination. The lock is one of SQLite, which the system frees if the process
// dies, so a cut leaves nothing to clear by hand. The holder removes the file, so whoever locks it checks
// that the name still leads to the file it opened.
function lock(destination: string): () => void {
  const path = join(destination, LOCK);
  const busy = () => new Error(`hay otra copia en marcha en ${destination}: esta no ha copiado ni borrado nada. ` +
    'Repite cuando termine');
  // Closing any descriptor of the file drops the locks this process holds on it: it stays open until released.
  const fd = openSync(path, 'a', 0o600);
  let database: DatabaseSync | undefined;
  const close = () => {
    database?.close();
    closeSync(fd);
  };
  try {
    database = new DatabaseSync(path);
    database.exec('BEGIN EXCLUSIVE');
    if (statSync(path, {throwIfNoEntry: false})?.ino !== fstatSync(fd).ino) throw busy();
  } catch (error) {
    close();
    // 5 is SQLITE_BUSY.
    throw (error as {errcode?: number}).errcode === 5 ? busy() : error;
  }
  return () => {
    rmSync(path, {force: true});
    close();
  };
}

const hashOf = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const note = (row: ReturnType<typeof validateNote>) => [row.id, {version: row.version, hash: hashOf(validateNote(row)), text: row.text}] as const;

// Every part is checked against the manifest as it is read, one in memory at a time.
function* itemsOf(directory: string, only?: string): Generator<{section: string; item: any}> {
  const manifest = readManifest(directory);
  let before: {section: string; last?: string[]} | undefined;
  for (const entry of manifest.parts) {
    if (only !== undefined && entry.section !== only) continue;
    const {items, last} = readPart(directory, manifest, entry, before?.section === entry.section ? before.last : undefined);
    before = {section: entry.section, last};
    for (const item of items) yield {section: entry.section, item};
  }
}

function contentsOf(directory: string): Contents {
  const rest = new Map(SECTIONS.map(({name}): [string, string[]] => [name, []]));
  const found = {notes: new Map(), history: new Map(), withdrawn: new Set<string>(), rest};
  for (const {section, item} of itemsOf(directory)) {
    if (section === 'notes') found.notes.set(...note(item));
    else if (section === 'history') found.history.set(item.record_id, item.text);
    else rest.get(section)!.push(hashOf(item));
    if (section === 'departures' && item.how === 'withdrawn') found.withdrawn.add(item.record_id);
  }
  return found;
}

function bundleIn(copy: string, scope: Scope): {bundle: object; contents: Contents} {
  const bundle = JSON.parse(readFileSync(join(copy, BUNDLE), 'utf8'));
  const {records, old, departures} = readBundle(scope.namespace, bundle);
  return {bundle, contents: {notes: new Map(records.map(note)), history: new Map(old.map(({record_id, text}) => [record_id, text])),
    withdrawn: new Set(departures.filter(way => way.how === 'withdrawn').map(way => way.record_id))}};
}

const idsIn = (copy: string): string[] => existsSync(join(copy, BUNDLE)) ?
  JSON.parse(readFileSync(join(copy, BUNDLE), 'utf8')).records.map((record: {id: string}) => record.id) :
  [...itemsOf(join(copy, PARTS), 'notes')].map(({item}) => item.id);

type Recovered = {copied: Contents; restored: Contents; unchecked: string[]; known: boolean};

// The one way back, for the person (`recuperar`) and for the check of every copy: the ledger of the copy next
// to the empty database, its watermark, and the restore of Cortex with its check of withdrawn text. What came back is
// written once more as a copy in `work`, a folder of the caller that goes away, and read from there.
function recover(copy: string, scope: Scope, database: string, keep: string[], work: string): Recovered {
  const ledger = database + '.withdrawn';
  const lines = (file: string) => existsSync(file) ? readFileSync(file, 'utf8').split('\n').filter(Boolean) : [];
  // A ledger that is already there may know of later withdrawals: both count. That of the copy goes first,
  // because its watermark is taken over its first lines.
  const own = new Set(lines(join(copy, 'retiradas.jsonl')));
  const merged = [...new Set([...own, ...lines(ledger)])];
  writeFileSync(ledger + '.nuevo', merged.map(line => line + '\n').join(''), {mode: 0o600, flush: true});
  renameSync(ledger + '.nuevo', ledger);
  process.env.CORTEX_WITHDRAWAL_WATERMARK = readFileSync(join(copy, 'marca.txt'), 'utf8').trim();
  const old = existsSync(join(copy, BUNDLE)) ? bundleIn(copy, scope) : undefined;
  const store = new Store(database, false, undefined, undefined, {exclusive: true, keep});
  try {
    if (old) store.execute(scope, 'restore', old.bundle);
    else store.execute(scope, 'restore-set', {directory: join(copy, PARTS)});
    const unchecked = store.warnings.flatMap(warning => warning.warning === 'UNION_NOT_CHECKED' ? warning.record_ids : []);
    const again = join(work, 'vuelta');
    store.execute(scope, 'export-set', {directory: again, history: true});
    return {copied: old?.contents ?? contentsOf(join(copy, PARTS)), restored: contentsOf(again), unchecked, known: merged.length === own.size};
  } finally {
    store.close();
  }
}

const wrong = (what: string) => new Error(`la copia restaurada no cuadra: ${what}`);
type Later = {withdrawn: number; corrected: number; returned: number; tied: number};

// How many notes left after the copy, or came back to use, by how; with a ledger that knows more than the copy (`known` is
// false) they are let through, and what was tied to them is counted. Anything else that came back otherwise is a fault.
function compare({copied, restored, unchecked, known}: Recovered): Later {
  const later: Later = {withdrawn: 0, corrected: 0, returned: 0, tied: 0};
  let different = 0;
  const back = new Set<string>();
  for (const [id, {version, hash, text}] of copied.notes) {
    const now = restored.notes.get(id);
    if (now?.hash === hash) continue;
    if (!known && version === 1 && now?.version === 2) later[restored.withdrawn.has(id) ? 'withdrawn' : 'corrected']++;
    // Of a union that was undone since: in use again, with the text that the copy had as history.
    else if (!known && version === 2 && text === null && now?.version === 1 && now.text === copied.history.get(id)) back.add(id);
    else different++;
  }
  later.returned = back.size;
  if (restored.notes.size !== copied.notes.size || different > 0) {
    throw wrong(`recuento ${restored.notes.size} de ${copied.notes.size}, ${different} huellas distintas`);
  }
  // An old text can only be missing because its note was withdrawn after the copy, or is in use again.
  const missing = [...copied.history].filter(([id, text]) => restored.history.get(id) !== text &&
    !(!known && (restored.withdrawn.has(id) || back.has(id)))).length;
  if (missing > 0) throw wrong(`${missing === 1 ? 'falta 1 texto' : `faltan ${missing} textos`} de la historia`);
  for (const [section, items] of copied.rest ?? []) {
    const now = new Set(restored.rest!.get(section));
    const lost = items.filter(item => !now.has(item)).length;
    // A union that nobody looked at comes back set aside, and its sentences do not.
    const allowed = section === 'unions' ? unchecked.length : 0;
    const added = section === 'set_aside' ? unchecked.length : 0;
    if (!known) later.tied += lost;
    else if (lost > allowed || restored.rest!.get(section)!.length > items.length + added) {
      throw wrong(`${lost} de ${items.length} entradas de «${section}» no vuelven como estaban`);
    }
  }
  return later;
}

// Runs something in a temporary folder of its own, which may hold texts and the key, and goes away whatever happens.
function aside<T>(run: (work: string) => T): T {
  // Left by one that was killed.
  for (const name of readdirSync(tmpdir())) {
    const pid = name.match(TRIAL)?.[1];
    if (!pid || alive(Number(pid))) continue;
    const left = join(tmpdir(), name);
    // The temporary folder may be shared with other people.
    if (statSync(left, {throwIfNoEntry: false})?.uid === process.getuid?.()) rmSync(left, {recursive: true, force: true});
  }
  const work = mkdtempSync(join(tmpdir(), `cortex-prueba-${process.pid}-`));
  try {
    return run(work);
  } finally {
    rmSync(work, {recursive: true, force: true});
  }
}

// Recovers the files as they are on disk with the key of this installation, all in a temporary folder: the key never goes to
// the destination. Returns the notes the person will have to keep by name, and the unions that will come back set aside.
const verify = (copy: string, scope: Scope): {keep: string[]; unchecked: string[]} => aside(work => {
  const before = {...process.env};
  try {
    const state = join(work, 'estado');
    mkdirSync(state);
    const key = join(stateDir(), KEY);
    // The copy keeps the mode, so a key that Cortex would refuse is refused here too.
    if (existsSync(key)) copyFileSync(key, join(state, KEY));
    process.env.CORTEX_STATE_DIR = state;
    let keep: string[] = [];
    let found: Recovered;
    const database = join(work, 'restaurada.sqlite');
    try {
      found = recover(copy, scope, database, keep, work);
    } catch (error) {
      // As the guide says: it stops, names them, and the command is repeated with them.
      if (!(error instanceof WithdrawnBefore)) throw error;
      keep = error.recordIds;
      found = recover(copy, scope, database, keep, work);
    }
    compare(found);
    return {keep, unchecked: found.unchecked};
  } finally {
    process.env = before;
  }
});

function alive(pid: number): boolean {
  try {
    return process.kill(pid, 0);
  } catch (error) {
    return (error as {code?: string}).code === 'EPERM';
  }
}

const keepFlags = (ids: string[]) => ids.map(id => `--keep ${id}`).join(' ');

// Only a fingerprint of the keys: enough to notice that they changed, useless to recover them.
function keyFingerprint(): string | undefined {
  const ring = readKeyring();
  if (ring.status === 'absent') return undefined;
  if (ring.status === 'unreadable') throw new Error(`la clave de retiradas ${join(stateDir(), KEY)} no se puede usar: ` +
    'tiene que ser solo tuya (chmod 600) y estar entera');
  const keys = [...ring.keys.values()].map(key => key.toString('hex')).sort();
  return createHash('sha256').update(['cortex: clave guardada aparte', ...keys].join('\n')).digest('hex');
}

function confirmKey() {
  const fingerprint = keyFingerprint();
  if (!fingerprint) throw new Error('todavía no hay clave de retiradas: se crea con la primera retirada');
  writeFileSync(join(stateDir(), CONFIRMED), fingerprint + '\n', {mode: 0o600});
  process.stdout.write('anotado: guardas aparte la clave de retiradas. Si cambia, se volverá a avisar\n');
}

function warnKey() {
  let fingerprint: string | undefined;
  try {
    fingerprint = keyFingerprint();
  } catch (error) {
    return warn((error as Error).message);
  }
  if (!fingerprint) return;
  const confirmed = join(stateDir(), CONFIRMED);
  if (existsSync(confirmed) && readFileSync(confirmed, 'utf8').trim() === fingerprint) return;
  warn(`no consta que guardes aparte la clave de retiradas, y sin ella las copias no se recuperan. Copia ` +
    `${join(stateDir(), KEY)} a un sitio seguro fuera de este equipo y confírmalo con: copia_diaria.ts confirmar-clave`);
}

// The physical disks under a path, as far as Linux tells: a partition counts as its disk, and an encrypted or
// joined volume as those it is made of. Where there is no such answer (btrfs, network), the file system.
function disks(path: string): string[] {
  const {dev} = statSync(path);
  const major = Math.floor(dev / 2 ** 8) % 2 ** 12;
  const minor = dev % 2 ** 8 + Math.floor(dev / 2 ** 20) % 2 ** 12 * 2 ** 8;
  const under = (node: string): string[] => {
    const disk = existsSync(join(node, 'partition')) ? dirname(node) : node;
    const parts = readdirSync(join(disk, 'slaves'));
    return parts.length === 0 ? [disk] : parts.flatMap(part => under(realpathSync(join(disk, 'slaves', part))));
  };
  try {
    return under(realpathSync(`/sys/dev/block/${major}:${minor}`));
  } catch {
    return [`dev:${dev}`];
  }
}

// The real path of something that may not exist yet.
function real(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return dirname(path) === path ? path : join(real(dirname(path)), basename(path));
  }
}

// What does not stop a copy but would spoil a recovery.
function warnings(database: string, destination: string) {
  warnKey();
  const mirror = join(stateDir(), 'withdrawn');
  if (!relative(real(dirname(resolve(database))), real(resolve(mirror))).startsWith('..')) {
    warn(`el espejo de las retiradas (${mirror}) está en la misma carpeta que la base: si la carpeta se pierde o ` +
      'vuelve atrás, el espejo va con ella. Pon CORTEX_STATE_DIR en otra');
  }
  if (!existsSync(database)) return warn(`la base ${database} no está`);
  if (!existsSync(destination)) return;
  const used = disks(database);
  if (disks(destination).some(disk => used.includes(disk))) {
    warn('el destino está en el mismo disco que la base: si el disco falla, se pierden los dos. Usa otro disco');
  }
}

function copy(scopePath: string, database: string, destination: string) {
  const identity = loadIdentity(scopePath);
  if (isExpired(identity)) throw new CortexError('IDENTITY_EXPIRED');
  const {scope} = identity;
  // Opening a database that is not there creates an empty one.
  if (!existsSync(database) || statSync(database).size === 0) throw new Error(`la base ${database} no existe o está vacía`);
  warnings(database, destination);
  const release = lock(destination);
  try {
    keep(scope, database, destination);
  } finally {
    release();
  }
}

// Which withdrawals a ledger names: with the mark of the text, or without it.
function withdrawals(ledger: string): Set<string> {
  const entries = readFileSync(ledger, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line));
  return new Set(entries.flatMap(({namespace, id, mark}) =>
    [JSON.stringify([namespace, id]), ...(mark ? [JSON.stringify([namespace, id, 'mark'])] : [])]));
}

const quoted = (path: string) => `'${path.replaceAll("'", "'\\''")}'`;

// The witness outside the folder: a ledger only grows, so one that lacks what the last good copy holds is an
// older one. Opening the database has already added to it what its mirror and its records know.
function wentBack(database: string, destination: string, previous: string) {
  const witness = join(destination, previous, 'retiradas.jsonl');
  const ledger = database + '.withdrawn';
  const present = withdrawals(ledger);
  const missing = new Set([...withdrawals(witness)].filter(entry => !present.has(entry))
    .map(entry => JSON.stringify(JSON.parse(entry).slice(0, 2)))).size;
  if (missing === 0) return;
  // The ledger of the copy goes first: the watermark of every copy is taken over its first lines.
  throw new Error(`${missing === 1 ? 'falta 1 retirada' : `faltan ${missing} retiradas`} que sí están en ${previous}: ` +
    'la carpeta de la base ha vuelto atrás y lo retirado podría reaparecer. No se ha copiado ni borrado nada. ' +
    'Sin otra orden de Cortex en marcha, trae el registro del destino y repite la copia:\n' +
    `  (umask 077; { cat ${quoted(witness)}; echo; cat ${quoted(ledger)}; } > ${quoted(ledger + '.nuevo')} && ` +
    `mv ${quoted(ledger + '.nuevo')} ${quoted(ledger)})\n` +
    'Si después dice que faltan recuerdos, recupera la copia entera: apartado «Recuperar» de la guía. ' +
    'Si la base es nueva a propósito, usa otro destino');
}

function keep(scope: Scope, database: string, destination: string) {
  // A copy dated ahead sorts after every new one, so the newest one dated up to now is looked up apart.
  const present = copiesIn(destination);
  // The copy is named after the moment before its export: what is saved from then on may not be in it.
  const name = stamp();
  const references = new Set([newestIntact(destination, present),
    newestIntact(destination, present.filter(other => other <= name))]);
  const store = new Store(database);
  try {
    for (const warning of store.warnings) process.stderr.write(JSON.stringify(warning) + '\n');
    for (const previous of references) if (previous) wentBack(database, destination, previous);
    // Records are never deleted, only withdrawn: one that the last good copy has and this database lacks is lost.
    const present = new Set(notesOf(database, scope));
    for (const previous of references) {
      if (!previous) continue;
      const lost = idsIn(join(destination, previous)).filter(id => !present.has(id)).length;
      if (lost > 0) {
        throw new Error(`faltan ${lost} recuerdos que sí están en ${previous}: la base se ha perdido o se ha ` +
          'cambiado. No se toca ninguna copia. Si la base es nueva a propósito, usa otro destino');
      }
    }
    write(store, scope, database, destination, name);
  } finally {
    store.close();
  }
  const other = new DatabaseSync(database, {readOnly: true});
  try {
    const {n} = other.prepare('SELECT COUNT(*) AS n FROM records WHERE namespace<>?').get(scope.namespace)!;
    if (Number(n) > 0) warn(`la base tiene ${n} recuerdos de otro namespace que esta copia no incluye`);
  } finally {
    other.close();
  }
}

function notesOf(database: string, {namespace}: Scope): string[] {
  const base = new DatabaseSync(database, {readOnly: true});
  try {
    return base.prepare('SELECT id FROM records WHERE namespace=?').all(namespace).map(row => String(row.id));
  } finally {
    base.close();
  }
}

function write(store: Store, scope: Scope, database: string, destination: string, name: string) {
  for (const name of readdirSync(destination).filter(name => name.startsWith(PARTIAL))) {
    rmSync(join(destination, name), {recursive: true, force: true});
  }
  const partial = mkdtempSync(join(destination, PARTIAL));
  try {
    const put = (file: string, data: string) => writeFileSync(join(partial, file), data, {mode: 0o600, flush: true});
    const made = store.execute(scope, 'export-set', {directory: join(partial, PARTS), history: true}) as
      {set_id: string; records: number; watermark: string};
    // What is on the disk is what this export wrote, and not another copy.
    const written = readManifest(join(partial, PARTS));
    if (written.sections.notes !== made.records || written.set_id !== made.set_id) {
      throw new Error(`la copia escrita no cuadra: recuento ${written.sections.notes} de ${made.records}`);
    }
    // Read after the export, so it holds at least what the watermark of the copy names.
    copyFileSync(database + '.withdrawn', join(partial, 'retiradas.jsonl'));
    sync(join(partial, 'retiradas.jsonl'));
    put('marca.txt', made.watermark + '\n');
    const {keep, unchecked} = verify(partial, scope);
    put('resumen.json', JSON.stringify({principal: scope.principal, namespace: scope.namespace,
      recuerdos: made.records, sha256: fingerprints(partial)}));
    sync(partial);
    renameSync(partial, join(destination, name));
    sync(destination);
    // Only the copies dated up to this one rotate: those dated ahead neither take a place nor push this one out.
    const all = copiesIn(destination);
    for (const old of all.filter(other => other <= name).slice(0, -KEEP)) {
      rmSync(join(destination, old), {recursive: true, force: true});
    }
    process.stdout.write(`copia buena: ${name}, ${made.records} recuerdos restaurados y comparados\n`);
    if (unchecked.length > 0) warn(notChecked(unchecked));
    if (keep.length > 0) {
      warn(`${keep.length} recuerdos tienen un texto que también se retiró con otro identificador: al recuperar esta ` +
        `copia habrá que añadir ${keepFlags(keep)}`);
    }
    const ahead = all.filter(other => other > name);
    if (ahead.length > 0) {
      warn(`hay copias con fecha futura: ${ahead.join(', ')}. No cuentan entre las ${KEEP} ` +
        'y no se borran solas: revisa el reloj y, si está bien, apártalas');
    }
  } finally {
    rmSync(partial, {recursive: true, force: true});
  }
}

const notChecked = (ids: string[]) => `${ids.length} recuerdos juntan otros sin decir bien de cuál viene cada frase: al recuperar vuelven ` +
  `apartados, sin usarse ni perderse, hasta que los leas (${ids.join(', ')})`;

function status(database: string, destination: string) {
  warnings(database, destination);
  const name = newestIntact(destination, copiesIn(destination));
  if (!name) throw new Error(`ninguna copia buena en ${destination}`);
  const hours = hoursSince(name);
  // Left by a clock that was ahead: it would silence this warning until that date, with or without new copies.
  if (hours < 0) {
    throw new Error(`la copia ${name} tiene fecha futura: revisa el reloj y, si está bien, aparta esa carpeta`);
  }
  if (hours > MAX_AGE_HOURS) {
    throw new Error(`la última copia buena tiene ${Math.floor(hours)} horas (${name}), más de ${MAX_AGE_HOURS} horas`);
  }
  process.stdout.write(`copia buena de hace ${Math.floor(hours)} horas: ${name}\n`);
}

function comeBack(scopePath: string, database: string, destination: string, keep: string[], previous?: string) {
  const identity = loadIdentity(scopePath);
  if (isExpired(identity)) throw new CortexError('IDENTITY_EXPIRED');
  const all = copiesIn(destination);
  const now = stamp();
  // With a clock that is behind, every copy is dated ahead: any good one is better than none.
  const name = newestIntact(destination, all.filter(other => other <= now)) ?? newestIntact(destination, all);
  if (!name) throw new Error(`ninguna copia buena en ${destination}`);
  const path = join(destination, name);
  const {namespace} = JSON.parse(readFileSync(join(path, 'resumen.json'), 'utf8')) as Scope;
  if (namespace !== identity.scope.namespace) {
    throw new Error(`la copia es del namespace ${namespace} y ${scopePath} dice ${identity.scope.namespace}`);
  }
  // Looked at first: the ledger of a database in use is not to be touched.
  if (existsSync(database) && statSync(database).size > 0) {
    const target = new DatabaseSync(database, {readOnly: true});
    try {
      if (target.prepare('SELECT 1 FROM records UNION ALL SELECT 1 FROM receipts LIMIT 1').get()) {
        throw new Error(`la base ${database} ya tiene notas: solo se recupera en una vacía. No se ha tocado nada`);
      }
    } finally {
      target.close();
    }
  }
  // SC-035: the control questions, of the database to compare with before and of the recovered one after.
  const copied = existsSync(join(path, PARTS)) ? readManifest(join(path, PARTS)).sections.control_questions : 0;
  const compared = aroundRestore('restore-set', identity.scope, previous, () => new Store(database, true), other => new Store(other, true), copied);
  let later: Later;
  let unchecked: string[];
  let count: number;
  try {
    const found = aside(work => recover(path, identity.scope, database, keep, work));
    later = compare(found);
    count = found.restored.notes.size;
    unchecked = found.unchecked;
  } catch (error) {
    const unsaid = compared(false);
    if (unsaid) report(unsaid);
    if (!(error instanceof WithdrawnBefore)) throw error;
    throw new Error(`${error.recordIds.length} recuerdos tienen un texto que se retiró con otro identificador. No se ha ` +
      `recuperado nada todavía. Para conservarlos, repite la orden añadiendo ${keepFlags([...new Set([...keep, ...error.recordIds])])}`);
  }
  process.stdout.write(`recuperados y comparados ${count} recuerdos, contando los retirados\n` +
    (later.withdrawn > 0 ? `${later.withdrawn} recuerdos retirados después de la copia siguen retirados\n` : '') +
    (later.corrected > 0 ? `${later.corrected} recuerdos corregidos después de la copia: no vuelve el texto de antes, ` +
      'y el nuevo no está en ella\n' : '') +
    (later.returned > 0 ? `${later.returned} recuerdos vuelven a estar en uso porque se deshizo después de la copia la unión que los juntó\n` : '') +
    (later.tied > 0 ? `${later.tied} datos ligados a esos recuerdos (conclusiones, uniones, criterios y demás) no vuelven o vuelven sin ellos\n` : '') +
    `la copia es del ${localTime(name)} (${name}): lo guardado después de esa hora se ha perdido\n`);
  if (unchecked.length > 0) warn(notChecked(unchecked));
  const unsaid = compared(true);
  if (unsaid) report(unsaid);
}

function main() {
  process.umask(0o077);
  const args = process.argv.slice(2);
  const at = args.indexOf('--destino');
  const destination = at < 0 ? undefined : args.splice(at, 2)[1];
  const beside = args.indexOf('--compare-with');
  const previous = beside < 0 ? undefined : args.splice(beside, 2)[1];
  const [command, first, second, ...flags] = args;
  if (destination && command === 'copiar' && args.length === 3) return copy(first, second, destination);
  if (destination && command === 'estado' && args.length === 2) return status(first, destination);
  if (command === 'confirmar-clave' && args.length === 1 && at < 0) return confirmKey();
  const keep = flags.filter((_, i) => i % 2 === 1);
  if (destination && command === 'recuperar' && second && flags.length % 2 === 0 &&
      flags.every((flag, i) => i % 2 === 1 || flag === '--keep')) return comeBack(first, second, destination, keep, previous);
  process.stderr.write(USAGE);
  process.exitCode = 2;
}

// The detail of the store offers to go on without the check, which is no way to recover.
const KEY_PROBLEMS: Record<string, string> = {
  WITHDRAWAL_KEY_MISSING: 'falta',
  WITHDRAWAL_KEY_UNREADABLE: 'no se puede usar (tiene que ser solo tuya, chmod 600, y estar entera)',
  WITHDRAWAL_KEY_CHANGED: 'no es la que hizo estas retiradas',
};

try {
  main();
} catch (error) {
  const {message, detail} = error as {message: string; detail?: string};
  const code = detail?.split(':')[0] ?? '';
  const said = Object.hasOwn(KEY_PROBLEMS, code) ? `${code}: la clave de retiradas ${join(stateDir(), KEY)} ` +
    `${KEY_PROBLEMS[code]}, y sin ella esta copia no se recupera. No se ha dado nada por bueno. Pon en su sitio la que ` +
    'guardaste aparte y repite la orden' : message + (detail ? ` (${detail})` : '');
  warn(`copia de Cortex: ${said}`);
  process.exitCode = 1;
}
