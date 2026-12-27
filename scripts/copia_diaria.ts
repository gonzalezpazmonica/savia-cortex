// Daily local backup of one Cortex database (guide: docs/guides/copia-diaria.md).
//
//   copia_diaria.ts copiar <scope.json> <database> --destino DIR
//   copia_diaria.ts estado --destino DIR
//
// A copy is the export bundle, the withdrawal ledger and the watermark. It is written aside, restored into
// an empty database, compared, and only then given its name. It uses no network and never creates DIR: an
// unmounted disk must fail, not fill the folder under its mount point.
import { createHash } from 'node:crypto';
import { closeSync, copyFileSync, existsSync, fsyncSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, renameSync,
  fstatSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { isExpired, loadIdentity } from '../src/identity.ts';
import { CortexError, Store } from '../src/store.ts';

const KEEP = 7;
const MAX_AGE_HOURS = 26;
const COPY = /^copia-(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)(\d{3})Z$/;
const PARTIAL = '.parcial-';
const LOCK = '.candado';
const SEALED = ['bundle.json', 'retiradas.jsonl', 'marca.txt'];
const USAGE = 'Uso: copia_diaria.ts copiar <scope.json> <base> --destino DIR\n     copia_diaria.ts estado --destino DIR\n';

type Scope = {principal: string; namespace: string};
type Bundle = {records: {id: string}[]; record_hashes: string[]; watermark: string};

const sha = (path: string) => createHash('sha256').update(readFileSync(path)).digest('hex');
const copiesIn = (destination: string) => readdirSync(destination).filter(name => COPY.test(name)).sort();
const hoursSince = (name: string) => (Date.now() - Date.parse(name.replace(COPY, '$1-$2-$3T$4:$5:$6.$7Z'))) / 3_600_000;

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

// Restores the files as they are on disk into an empty database, with its own state directory, and compares
// record count and fingerprints with what was exported.
function verify(copy: string, scope: Scope, exported: Bundle) {
  const work = join(copy, '.prueba');
  mkdirSync(work);
  const database = join(work, 'restaurada.sqlite');
  copyFileSync(join(copy, 'retiradas.jsonl'), database + '.withdrawn');
  const before = {...process.env};
  process.env.CORTEX_STATE_DIR = join(work, 'estado');
  process.env.CORTEX_WITHDRAWAL_WATERMARK = readFileSync(join(copy, 'marca.txt'), 'utf8').trim();
  let restored: Bundle;
  try {
    // The check of text withdrawn before needs the key of this instance, and is not what is verified here.
    const store = new Store(database, false, undefined, undefined, {exclusive: true, skipWithdrawalCheck: true});
    try {
      store.execute(scope, 'restore', JSON.parse(readFileSync(join(copy, 'bundle.json'), 'utf8')));
      restored = store.execute(scope, 'export', {}) as Bundle;
    } finally {
      store.close();
    }
  } finally {
    process.env = before;
  }
  const count = `recuento ${restored.records.length} de ${exported.records.length}`;
  const different = exported.record_hashes.filter((hash, i) => restored.record_hashes[i] !== hash).length;
  if (restored.records.length !== exported.records.length || different > 0) {
    throw new Error(`la copia restaurada no cuadra: ${count}, ${different} huellas distintas`);
  }
  rmSync(work, {recursive: true, force: true});
}

function copy(scopePath: string, database: string, destination: string) {
  const identity = loadIdentity(scopePath);
  if (isExpired(identity)) throw new CortexError('IDENTITY_EXPIRED');
  const {scope} = identity;
  // Opening a database that is not there creates an empty one.
  if (!existsSync(database) || statSync(database).size === 0) throw new Error(`la base ${database} no existe o está vacía`);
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
    'Si después dice que faltan recuerdos, recupera la copia entera: apartado «Recuperar» de la guía');
}

function keep(scope: Scope, database: string, destination: string) {
  // A copy dated ahead sorts after every new one, so the newest one dated up to now is looked up apart.
  const present = copiesIn(destination);
  const now = stamp();
  const references = new Set([newestIntact(destination, present),
    newestIntact(destination, present.filter(name => name <= now))]);
  const store = new Store(database);
  let bundle: Bundle;
  try {
    bundle = store.execute(scope, 'export', {}) as Bundle;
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
    verify(partial, scope, bundle);
    put('resumen.json', JSON.stringify({principal: scope.principal, namespace: scope.namespace,
      recuerdos: bundle.records.length, sha256: Object.fromEntries(SEALED.map(file => [file, sha(join(partial, file))]))}));
    sync(partial);
    const name = stamp();
    renameSync(partial, join(destination, name));
    sync(destination);
    // Only the copies dated up to this one rotate: those dated ahead neither take a place nor push this one out.
    const all = copiesIn(destination);
    for (const old of all.filter(other => other <= name).slice(0, -KEEP)) {
      rmSync(join(destination, old), {recursive: true, force: true});
    }
    process.stdout.write(`copia buena: ${name}, ${bundle.records.length} recuerdos restaurados y comparados\n`);
    const ahead = all.filter(other => other > name);
    if (ahead.length > 0) {
      process.stderr.write(`AVISO: hay copias con fecha futura: ${ahead.join(', ')}. No cuentan entre las ${KEEP} ` +
        'y no se borran solas: revisa el reloj y, si está bien, apártalas\n');
    }
  } finally {
    rmSync(partial, {recursive: true, force: true});
  }
  const other = new DatabaseSync(database, {readOnly: true});
  try {
    const {n} = other.prepare('SELECT COUNT(*) AS n FROM records WHERE namespace<>?').get(scope.namespace)!;
    if (Number(n) > 0) process.stderr.write(`AVISO: la base tiene ${n} recuerdos de otro namespace que esta copia no incluye\n`);
  } finally {
    other.close();
  }
}

function status(destination: string) {
  const name = newestIntact(destination, copiesIn(destination));
  if (!name) throw new Error(`ninguna copia buena en ${destination}`);
  const hours = hoursSince(name);
  // Left by a clock that was ahead: it would silence this warning until that date, with or without new copies.
  if (hours < 0) {
    throw new Error(`la copia ${name} tiene fecha futura: revisa el reloj y, si está bien, aparta esa carpeta`);
  }
  if (hours > MAX_AGE_HOURS)throw new Error(`la última copia buena tiene ${Math.floor(hours)} horas (${name})`);
  process.stdout.write(`copia buena de hace ${Math.floor(hours)} horas: ${name}\n`);
}

function main() {
  process.umask(0o077);
  const args = process.argv.slice(2);
  const at = args.indexOf('--destino');
  const destination = at < 0 ? undefined : args.splice(at, 2)[1];
  const [command, scopePath, database] = args;
  if (destination && command === 'copiar' && args.length === 3) return copy(scopePath, database, destination);
  if (destination && command === 'estado' && args.length === 1) return status(destination);
  process.stderr.write(USAGE);
  process.exitCode = 2;
}

try {
  main();
} catch (error) {
  const {message, detail} = error as {message: string; detail?: string};
  process.stderr.write(`AVISO: copia de Cortex: ${message}${detail ? ` (${detail})` : ''}\n`);
  process.exitCode = 1;
}
