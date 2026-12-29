// Daily local backup of one Cortex database (guide: docs/guides/copia-diaria.md).
//
//   copia_diaria.ts copiar <scope.json> <database> --destino DIR
//   copia_diaria.ts estado <database> --destino DIR
//   copia_diaria.ts recuperar <scope.json> <new-database> --destino DIR [--keep RECORD_ID]...
//   copia_diaria.ts confirmar-clave
//
// A copy is the export bundle, the withdrawal ledger and the watermark. It is written aside, recovered into
// an empty database as `recuperar` does it, compared, and only then given its name. It uses no network and
// never creates DIR: an unmounted disk must fail, not fill the folder under its mount point.
import { createHash } from 'node:crypto';
import { closeSync, copyFileSync, existsSync, fsyncSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, realpathSync,
  renameSync, fstatSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { WithdrawnBefore } from '../src/errors.ts';
import { isExpired, loadIdentity } from '../src/identity.ts';
import { readKeyring, stateDir } from '../src/marks.ts';
import { CortexError, Store } from '../src/store.ts';

const KEEP = 7;
const MAX_AGE_HOURS = 26;
const COPY = /^copia-(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)(\d{3})Z$/;
const PARTIAL = '.parcial-';
const LOCK = '.candado';
const SEALED = ['bundle.json', 'retiradas.jsonl', 'marca.txt'];
const TRIAL = /^cortex-prueba-(\d+)-/;
const KEY = 'withdrawal.key';
const CONFIRMED = 'withdrawal.key.guardada';
const USAGE = 'Uso: copia_diaria.ts copiar <scope.json> <base> --destino DIR\n' +
  '     copia_diaria.ts estado <base> --destino DIR\n' +
  '     copia_diaria.ts recuperar <scope.json> <base-nueva> --destino DIR [--keep <record_id>]...\n' +
  '     copia_diaria.ts confirmar-clave\n';

type Scope = {principal: string; namespace: string};
type Bundle = {namespace: string; records: {id: string; version: number}[]; record_hashes: string[]; watermark: string;
  // Copies of before the history lack these (SC-008 annex A5).
  history?: {record_id: string; text: string}[]; history_left_out?: number; departures?: {record_id: string; how: string}[]};

const sha = (path: string) => createHash('sha256').update(readFileSync(path)).digest('hex');
const copiesIn = (destination: string) => readdirSync(destination).filter(name => COPY.test(name)).sort();
const timeOf = (name: string) => Date.parse(name.replace(COPY, '$1-$2-$3T$4:$5:$6.$7Z'));
const hoursSince = (name: string) => (Date.now() - timeOf(name)) / 3_600_000;
const localTime = (name: string) => new Date(timeOf(name)).toLocaleString('es-ES', {dateStyle: 'long', timeStyle: 'short'});
const warn = (text: string) => process.stderr.write(`AVISO: ${text}\n`);

function intact(path: string): boolean {
  try {
    const {sha256} = JSON.parse(readFileSync(join(path, 'resumen.json'), 'utf8'));
    return SEALED.every(file => sha(join(path, file)) === sha256[file]);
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

// The export with the texts that a correction replaced. When they are what does not fit, the notes are still copied.
function exportAll(store: Store, scope: Scope): {bundle: Bundle; fits: boolean} {
  try {
    return {bundle: store.execute(scope, 'export', {history: true}) as Bundle, fits: true};
  } catch (error) {
    if ((error as CortexError).code !== 'LIMIT_EXCEEDED') throw error;
    return {bundle: store.execute(scope, 'export', {}) as Bundle, fits: false};
  }
}

// The one way back, for the person (`recuperar`) and for the check of every copy: the ledger of the copy next
// to the empty database, its watermark, and the `restore` of Cortex with its check of withdrawn text.
function recover(copy: string, scope: Scope, database: string, keep: string[]): {copied: Bundle; restored: Bundle} {
  const ledger = database + '.withdrawn';
  const lines = (file: string) => existsSync(file) ? readFileSync(file, 'utf8').split('\n').filter(Boolean) : [];
  // A ledger that is already there may know of later withdrawals: both count. That of the copy goes first,
  // because its watermark is taken over its first lines.
  const merged = [...new Set([...lines(join(copy, 'retiradas.jsonl')), ...lines(ledger)])];
  writeFileSync(ledger + '.nuevo', merged.map(line => line + '\n').join(''), {mode: 0o600, flush: true});
  renameSync(ledger + '.nuevo', ledger);
  const copied = JSON.parse(readFileSync(join(copy, 'bundle.json'), 'utf8')) as Bundle;
  process.env.CORTEX_WITHDRAWAL_WATERMARK = readFileSync(join(copy, 'marca.txt'), 'utf8').trim();
  const store = new Store(database, false, undefined, undefined, {exclusive: true, keep});
  try {
    store.execute(scope, 'restore', copied);
    return {copied, restored: exportAll(store, scope).bundle};
  } finally {
    store.close();
  }
}

// How many notes left after the copy, by how; `later` lets them through. Anything else that came back otherwise is a fault.
function compare(expected: Bundle, restored: Bundle, later = false): {withdrawn: number; corrected: number} {
  const left = new Set(expected.records.filter((_, i) => leftLater(expected, restored, i)).map(record => record.id));
  const withdrawn = new Set((restored.departures ?? []).filter(way => way.how === 'withdrawn').map(way => way.record_id));
  const different = expected.record_hashes.filter((hash, i) => restored.record_hashes[i] !== hash &&
    !(later && left.has(expected.records[i].id))).length;
  if (restored.records.length !== expected.records.length || different > 0) {
    throw new Error(`la copia restaurada no cuadra: recuento ${restored.records.length} de ${expected.records.length}, ` +
      `${different} huellas distintas`);
  }
  // An old text can only be missing because its note was withdrawn after the copy.
  const texts = new Map((restored.history ?? []).map(old => [old.record_id, old.text]));
  const missing = (expected.history ?? []).filter(old => texts.get(old.record_id) !== old.text &&
    !(later && withdrawn.has(old.record_id))).length;
  if (missing > 0) {
    throw new Error(`la copia restaurada no cuadra: ${missing === 1 ? 'falta 1 texto' : `faltan ${missing} textos`} de la historia`);
  }
  const gone = [...left].filter(id => withdrawn.has(id)).length;
  return {withdrawn: gone, corrected: left.size - gone};
}

const leftLater = (expected: Bundle, restored: Bundle, i: number) => expected.records[i].version === 1 &&
  restored.records[i]?.id === expected.records[i].id && restored.records[i].version === 2;

// Recovers the files as they are on disk with the key of this installation, all in a temporary folder of its
// own: the key never goes to the destination. Returns the notes the person will have to keep by name.
function verify(copy: string, scope: Scope, exported: Bundle): string[] {
  // Left by a check that was killed.
  for (const name of readdirSync(tmpdir())) {
    const pid = name.match(TRIAL)?.[1];
    if (!pid || alive(Number(pid))) continue;
    const left = join(tmpdir(), name);
    // The temporary folder may be shared with other people.
    if (statSync(left, {throwIfNoEntry: false})?.uid === process.getuid?.()) rmSync(left, {recursive: true, force: true});
  }
  const work = mkdtempSync(join(tmpdir(), `cortex-prueba-${process.pid}-`));
  const before = {...process.env};
  try {
    const state = join(work, 'estado');
    mkdirSync(state);
    const key = join(stateDir(), KEY);
    // The copy keeps the mode, so a key that Cortex would refuse is refused here too.
    if (existsSync(key)) copyFileSync(key, join(state, KEY));
    process.env.CORTEX_STATE_DIR = state;
    let keep: string[] = [];
    let restored: Bundle;
    try {
      ({restored} = recover(copy, scope, join(work, 'restaurada.sqlite'), keep));
    } catch (error) {
      // As the guide says: it stops, names them, and the command is repeated with them.
      if (!(error instanceof WithdrawnBefore)) throw error;
      keep = error.recordIds;
      ({restored} = recover(copy, scope, join(work, 'restaurada.sqlite'), keep));
    }
    compare(exported, restored);
    return keep;
  } finally {
    process.env = before;
    rmSync(work, {recursive: true, force: true});
  }
}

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
  let bundle: Bundle;
  let fits: boolean;
  try {
    ({bundle, fits} = exportAll(store, scope));
    for (const warning of store.warnings) process.stderr.write(JSON.stringify(warning) + '\n');
  } finally {
    store.close();
  }
  for (const previous of references) if (previous) wentBack(database, destination, previous);
  // Records are never deleted, only withdrawn: one that the last good copy has and this database lacks is lost.
  const exported = new Set(bundle.records.map(record => record.id));
  for (const previous of references) {
    if (!previous) continue;
    const old = JSON.parse(readFileSync(join(destination, previous, 'bundle.json'), 'utf8')) as Bundle;
    const lost = old.records.filter(record => !exported.has(record.id)).length;
    if (lost > 0) {
      throw new Error(`faltan ${lost} recuerdos que sí están en ${previous}: la base se ha perdido o se ha ` +
        'cambiado. No se toca ninguna copia. Si la base es nueva a propósito, usa otro destino');
    }
  }
  for (const name of readdirSync(destination).filter(name => name.startsWith(PARTIAL))) {
    rmSync(join(destination, name), {recursive: true, force: true});
  }
  const partial = mkdtempSync(join(destination, PARTIAL));
  try {
    const put = (file: string, data: string) => writeFileSync(join(partial, file), data, {mode: 0o600, flush: true});
    put('bundle.json', JSON.stringify(bundle));
    // Read after the export, so it holds at least what the watermark of the bundle names.
    copyFileSync(database + '.withdrawn', join(partial, 'retiradas.jsonl'));
    sync(join(partial, 'retiradas.jsonl'));
    put('marca.txt', bundle.watermark + '\n');
    const keep = verify(partial, scope, bundle);
    put('resumen.json', JSON.stringify({principal: scope.principal, namespace: scope.namespace,
      recuerdos: bundle.records.length, sha256: Object.fromEntries(SEALED.map(file => [file, sha(join(partial, file))]))}));
    sync(partial);
    renameSync(partial, join(destination, name));
    sync(destination);
    // Only the copies dated up to this one rotate: those dated ahead neither take a place nor push this one out.
    const all = copiesIn(destination);
    for (const old of all.filter(other => other <= name).slice(0, -KEEP)) {
      rmSync(join(destination, old), {recursive: true, force: true});
    }
    process.stdout.write(`copia buena: ${name}, ${bundle.records.length} recuerdos restaurados y comparados\n`);
    if (!fits) {
      warn(`${bundle.history_left_out} textos de la historia (los de antes de cada corrección) no caben en la copia y no ` +
        'están en ella. Los recuerdos vigentes están todos');
    }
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
  const other = new DatabaseSync(database, {readOnly: true});
  try {
    const {n} = other.prepare('SELECT COUNT(*) AS n FROM records WHERE namespace<>?').get(scope.namespace)!;
    if (Number(n) > 0) warn(`la base tiene ${n} recuerdos de otro namespace que esta copia no incluye`);
  } finally {
    other.close();
  }
}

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

function comeBack(scopePath: string, database: string, destination: string, keep: string[]) {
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
  let later: ReturnType<typeof compare>;
  let count: number;
  try {
    const {copied, restored} = recover(path, identity.scope, database, keep);
    later = compare(copied, restored, true);
    count = restored.records.length;
  } catch (error) {
    if (!(error instanceof WithdrawnBefore)) throw error;
    throw new Error(`${error.recordIds.length} recuerdos tienen un texto que se retiró con otro identificador. No se ha ` +
      `recuperado nada todavía. Para conservarlos, repite la orden añadiendo ${keepFlags([...new Set([...keep, ...error.recordIds])])}`);
  }
  process.stdout.write(`recuperados y comparados ${count} recuerdos, contando los retirados\n` +
    (later.withdrawn > 0 ? `${later.withdrawn} recuerdos retirados después de la copia siguen retirados\n` : '') +
    (later.corrected > 0 ? `${later.corrected} recuerdos corregidos después de la copia: no vuelve el texto de antes, ` +
      'y el nuevo no está en ella\n' : '') +
    `la copia es del ${localTime(name)} (${name}): lo guardado después de esa hora se ha perdido\n`);
}

function main() {
  process.umask(0o077);
  const args = process.argv.slice(2);
  const at = args.indexOf('--destino');
  const destination = at < 0 ? undefined : args.splice(at, 2)[1];
  const [command, first, second, ...flags] = args;
  if (destination && command === 'copiar' && args.length === 3) return copy(first, second, destination);
  if (destination && command === 'estado' && args.length === 2) return status(first, destination);
  if (command === 'confirmar-clave' && args.length === 1 && at < 0) return confirmKey();
  const keep = flags.filter((_, i) => i % 2 === 1);
  if (destination && command === 'recuperar' && second && flags.length % 2 === 0 &&
      flags.every((flag, i) => i % 2 === 1 || flag === '--keep')) return comeBack(first, second, destination, keep);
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
