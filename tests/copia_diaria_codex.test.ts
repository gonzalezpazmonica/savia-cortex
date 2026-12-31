import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { Store } from '../src/store.ts';
import { HANG_MS } from './support/hang.ts';

const root = new URL('..', import.meta.url).pathname;
const scope = {principal: 'codex-fixture', namespace: 'codex-fixture'};
function world(t: {after: (fn: () => void) => void}) {
  const dir = mkdtempSync(join(tmpdir(), 'copia-codex-'));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  const state = join(dir, 'estado'); mkdirSync(state);
  const home = join(dir, 'home con espacio\né'); mkdirSync(home);
  const db = join(home, 'base.sqlite'), scopePath = join(home, 'scope.json');
  writeFileSync(scopePath, JSON.stringify(scope));
  const store = new Store(db);
  store.execute(scope, 'observe', {idempotency_key:'fixture-1', source_ref:'fixture:one',
    observed_at:'2026-12-27T12:00:00Z', text:'nota sintética vigente'});
  store.close();
  const dest = join(dir, 'destino con espacio\né'); mkdirSync(dest);
  const run = (...args: string[]) => spawnSync(process.execPath,
    ['--experimental-strip-types', '--import', './tests/support/state_dir.ts', 'scripts/copia_diaria.ts', ...args],
    {cwd: root, encoding:'utf8', timeout:HANG_MS, env:{...process.env, CORTEX_STATE_DIR:state}});
  return {dir,state,db,scopePath,dest,run};
}

test('guía: crea copia recuperable y estado la acepta en un destino con espacios y acentos', t => {
  const w = world(t);
  const copied = w.run('copiar', w.scopePath, w.db, '--destino', w.dest);
  assert.equal(copied.status, 0, copied.stderr);
  assert.match(copied.stdout, /copia buena/);
  const names = readdirSync(w.dest).filter(n => n.startsWith('copia-'));
  assert.equal(names.length, 1);
  assert.equal(w.run('estado', w.db, '--destino', w.dest).status, 0);
  const recovered = join(w.dir, 'restaurada.sqlite');
  const result = w.run('recuperar', w.scopePath, recovered, '--destino', w.dest);
  assert.equal(result.status, 0, result.stderr);
  const check = new Store(recovered, true);
  assert.equal((check.execute(scope, 'export', {}) as {records: unknown[]}).records.length, 1);
  check.close();
});

test('estado falla sin copia, con copia vieja y con fecha futura', t => {
  const w = world(t);
  assert.notEqual(w.run('estado', w.db, '--destino', w.dest).status, 0);
  const made = w.run('copiar', w.scopePath, w.db, '--destino', w.dest);
  assert.equal(made.status, 0, made.stderr);
  const name = readdirSync(w.dest).find(n => n.startsWith('copia-'))!;
  const old = 'copia-20260101T000000000Z';
  const aged = join(w.dest, old);
  // El nombre determina edad; los ficheros siguen siendo una copia intacta.
  renameSync(join(w.dest, name), aged);
  assert.notEqual(w.run('estado', w.db, '--destino', w.dest).status, 0);
  const future = join(w.dest, 'copia-29990101T000000000Z');
  renameSync(aged, future);
  assert.notEqual(w.run('estado', w.db, '--destino', w.dest).status, 0);
});

test('un enlace simbólico del destino a un fichero externo no lo sobrescribe', t => {
  const w = world(t);
  const outside = join(w.dir, 'fuera.txt'); writeFileSync(outside, 'testigo');
  // El destino real incluye el enlace; copiar solo debe crear su carpeta de trabajo bajo destino.
  symlinkSync(outside, join(w.dest, 'copia-20260101T000000000Z'));
  const before = readFileSync(outside, 'utf8');
  const result = w.run('copiar', w.scopePath, w.db, '--destino', w.dest);
  assert.equal(readFileSync(outside, 'utf8'), before);
  assert.equal(result.status, 0, result.stderr);
});
