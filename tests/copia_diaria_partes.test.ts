// The daily copy is made of a copy in parts, so it carries all that the memory has; and the copies of before it go on being read.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test, type TestContext } from 'node:test';
import { readManifest, readPart, SECTIONS } from '../src/bundle_set.ts';
import { everything, LATER } from './support/everything.ts';
import { HANG_MS } from './support/hang.ts';
import { cli, refused, revocation, saved, scope, type Workspace, workspace } from './support/sc014.ts';
import { unite } from './support/tidied.ts';

const root = join(import.meta.dirname, '..');
const NODE = ['--disable-warning=ExperimentalWarning', '--experimental-strip-types'];
const sha = (file: string) => createHash('sha256').update(readFileSync(file)).digest('hex');

function world(t: TestContext) {
  const w = workspace(t);
  const dest = join(w.dir, 'copias');
  mkdirSync(dest, {mode: 0o700});
  const run = (...args: string[]) => spawnSync(process.execPath, [...NODE, join(root, 'scripts/copia_diaria.ts'), ...args, '--destino', dest],
    {encoding: 'utf8', timeout: HANG_MS, maxBuffer: 2 ** 26, env: {...process.env, CORTEX_STATE_DIR: w.state}});
  const good = () => {
    const out = run('copiar', w.scope, w.db);
    assert.equal(out.status, 0, out.stdout + out.stderr);
    return join(dest, out.stdout.match(/copia-\d{8}T\d{9}Z/)![0]);
  };
  let targets = 0;
  const back = (survivor = false, ...more: string[]) => {
    const path = join(w.dir, `vuelta-${targets++}.sqlite`);
    if (survivor) copyFileSync(w.db + '.withdrawn', path + '.withdrawn');
    const out = run('recuperar', w.scope, path, ...more);
    assert.equal(out.status, 0, out.stdout + out.stderr);
    return {path, said: out.stdout + out.stderr};
  };
  return {...w, dest, run, good, back};
}

// What a memory holds, section by section, as a copy in parts gives it.
function held(w: Workspace, path: string): Record<string, object[]> {
  const directory = join(w.dir, `set-${createHash('sha256').update(path + Math.random()).digest('hex').slice(0, 8)}`);
  const store = w.open(path);
  try { store.execute(scope, 'export-set', {directory, history: true}); } finally { store.close(); }
  return partsOf(directory);
}
function partsOf(directory: string): Record<string, object[]> {
  const manifest = readManifest(directory);
  const found: Record<string, object[]> = Object.fromEntries(SECTIONS.map(({name}) => [name, []]));
  let last: string[] | undefined;
  for (const [i, entry] of manifest.parts.entries()) {
    const read = readPart(directory, manifest, entry, manifest.parts[i - 1]?.section === entry.section ? last : undefined);
    last = read.last;
    found[entry.section].push(...read.items);
  }
  return found;
}

test('C5: the daily copy carries every section that a memory can have, and it all comes back', t => {
  const w = world(t);
  const store = w.open(w.db, LATER);
  everything(store, w.db);
  store.close();
  const copy = w.good();
  assert.deepEqual(readdirSync(copy).sort(), ['marca.txt', 'partes', 'resumen.json', 'retiradas.jsonl']);
  const copied = partsOf(join(copy, 'partes'));
  // `withdrawals` are of a conclusion and need a chain of reasons of their own: tests/backup_set_restore.test.ts has them.
  assert.deepEqual(Object.keys(copied).filter(name => copied[name].length === 0), ['withdrawals', 'withdrawal_sources']);
  const {path} = w.back();
  assert.deepEqual(held(w, path), copied);
  const check = cli(w, ['check', w.scope, path], '');
  assert.equal(check.status, 0, check.stdout);
});

test('C5: a copy of before the parts, with one file, still counts, protects from a loss and comes back', t => {
  const w = world(t);
  const store = w.open();
  const kept = saved(store, 'a', 'el faro inventado es blanco');
  const gone = saved(store, 'b', 'texto inventado que se retira');
  store.execute(scope, 'revoke', revocation('r', gone));
  const bundle = store.execute(scope, 'export', {history: true}) as {watermark: string; records: object[]};
  store.close();
  // As the command wrote it until now.
  const old = join(w.dest, 'copia-' + new Date(Date.now() - 3_600_000).toISOString().replace(/[-:.]/g, ''));
  mkdirSync(old, {mode: 0o700});
  writeFileSync(join(old, 'bundle.json'), JSON.stringify(bundle));
  copyFileSync(w.db + '.withdrawn', join(old, 'retiradas.jsonl'));
  writeFileSync(join(old, 'marca.txt'), bundle.watermark + '\n');
  writeFileSync(join(old, 'resumen.json'), JSON.stringify({...scope, recuerdos: bundle.records.length,
    sha256: Object.fromEntries(['bundle.json', 'retiradas.jsonl', 'marca.txt'].map(file => [file, sha(join(old, file))]))}));

  assert.equal(w.run('estado', w.db).status, 0);
  const {path, said} = w.back();
  assert.match(said, /recuperados y comparados 2 recuerdos/);
  // The file of before does not say in which order the notes were saved.
  const [now, was] = [held(w, path), held(w, w.db)];
  assert.deepEqual({...now, saved_order: []}, {...was, saved_order: []});
  // The witness of what was there: a database without its notes is not copied over it.
  const aside = w.db + '.aparte';
  for (const file of ['', '.withdrawn']) renameSync(w.db + file, aside + file);
  rmSync(w.state, {recursive: true});
  const fresh = w.open();
  saved(fresh, 'z', 'una base nueva');
  fresh.close();
  const lost = w.run('copiar', w.scope, w.db);
  assert.equal(lost.status, 1);
  assert.match(lost.stderr, /AVISO/);
  assert.ok(!lost.stderr.includes(kept));
  assert.deepEqual(readdirSync(w.dest), [old.split('/').at(-1)]);
});

test('C5: a part that is cut, that is missing or that is too many is not a good copy', t => {
  const w = world(t);
  const store = w.open();
  saved(store, 'a', 'el faro inventado es blanco');
  store.close();
  const parts = join(w.good(), 'partes');
  const [first] = readdirSync(parts).filter(name => name.startsWith('part-'));
  const whole = readFileSync(join(parts, first));
  const refusedNow = () => {
    const out = w.run('estado', w.db);
    assert.equal(out.status, 1);
    assert.match(out.stderr, /ninguna copia buena/);
  };
  writeFileSync(join(parts, first), whole.subarray(0, -5));
  refusedNow();
  rmSync(join(parts, first));
  refusedNow();
  writeFileSync(join(parts, first), whole);
  assert.equal(w.run('estado', w.db).status, 0);
  writeFileSync(join(parts, 'part-99999.json'), whole);
  refusedNow();
});

test('C5: more notes than one file admits are copied and come back', t => {
  const w = world(t);
  const store = w.open();
  saved(store, 'a', 'el faro inventado es blanco');
  store.close();
  const db = new DatabaseSync(w.db);
  db.exec(`INSERT INTO records (namespace, id, version, source_ref, observed_at, recorded_at, text)
    WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 4200)
    SELECT 'ns', printf('00000000-0000-4000-8000-%012d', i), 1, 'nota.md', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z', 'nota inventada ' || i FROM n`);
  db.close();
  const again = w.open();
  refused(() => again.execute(scope, 'export', {}), 'LIMIT_EXCEEDED');
  again.close();
  w.good();
  assert.match(w.back().said, /recuperados y comparados 4201 recuerdos/);
});

test('C4: a union undone after the copy: its notes come back in use and the joined one does not', t => {
  const w = world(t);
  const store = w.open();
  const left = ['uno', 'dos'].map(key => saved(store, key, `El molino inventado ${key} muele los martes.`));
  unite(store, 'tarjeta', left);
  saved(store, 'otra', 'una nota inventada que se queda');
  store.close();
  w.good();
  const after = w.open();
  assert.equal(after.undoTidy(scope, 'tarjeta', true).outcome, 'undone');
  after.close();
  const {path, said} = w.back(true);
  assert.match(said, /2 recuerdos vuelven a estar en uso porque se deshizo después de la copia la unión que los juntó/);
  assert.deepEqual(held(w, path).notes.map(row => (row as {text: string | null}).text).sort(), held(w, w.db).notes.map(row => (row as {text: string | null}).text).sort());
});

test('C4: what is withdrawn after the copy comes out of no section when it comes back beside the ledger of today', t => {
  const w = world(t);
  const store = w.open(w.db, LATER);
  const made = everything(store, w.db);
  const HIDDEN = ['la junta inventada está seca', 'El molino inventado muele los martes'];
  store.close();
  const older = w.good();
  const texts = (dir: string) => readdirSync(dir).map(name => readFileSync(join(dir, name), 'utf8')).join('\n');
  for (const text of HIDDEN) assert.ok(texts(join(older, 'partes')).includes(text), text);
  const today = w.open();
  for (const id of [made.support, made.union]) today.execute(scope, 'revoke', revocation(`r-${id}`, id));
  today.close();
  const {path, said} = w.back(true);
  assert.match(said, /recuerdos retirados después de la copia siguen retirados/);
  const [then, now] = [held(w, path), held(w, w.db)];
  for (const [name, items] of [...Object.entries(then), ...Object.entries(now)]) for (const text of HIDDEN) assert.ok(!JSON.stringify(items).includes(text), name);
  assert.deepEqual(then.claims, now.claims);
  // The copy of today does not have them either, nor the bytes of the database that came back.
  const newest = w.good();
  for (const text of HIDDEN) {
    assert.ok(!texts(join(newest, 'partes')).includes(text), text);
    for (const file of readdirSync(w.dir).filter(name => name.startsWith('vuelta-'))) assert.ok(!readFileSync(join(w.dir, file)).includes(text), `${file}: ${text}`);
  }
});
