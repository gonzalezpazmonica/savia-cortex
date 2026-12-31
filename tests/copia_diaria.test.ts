// scripts/copia_diaria.ts: a daily local backup that is only kept once it has been restored and compared.
// Invented data. Faults are injected with a preload hook written by the test, so the script has no test seam.
import { HANG_MS, measured } from './support/hang.ts';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync,
  writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test, type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import { ruleFrom } from '../src/criteria.ts';
import { withStateDir } from '../src/marks.ts';
import { Store } from '../src/store.ts';

const root = fileURLToPath(new URL('..', import.meta.url));
const NODE = ['--disable-warning=ExperimentalWarning', '--experimental-strip-types'];
const script = join(root, 'scripts/copia_diaria.ts');

function world(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'cortex-copia-'));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  const scope = join(dir, 'scope.json'), db = join(dir, 'cortex.sqlite'), dest = join(dir, 'copias');
  writeFileSync(scope, JSON.stringify({principal: 'fixture', namespace: 'synthetic'}), {mode: 0o600});
  mkdirSync(dest, {mode: 0o700});
  const env = {...process.env, CORTEX_STATE_DIR: join(dir, 'state')};
  const node = (args: string[], input = '', extra: Record<string, string> = {}) =>
    spawnSync(process.execPath, [...NODE, ...args], {input, encoding: 'utf8', timeout: HANG_MS, env: {...env, ...extra}});
  const cli = (op: string, input: unknown, database = db, extra: Record<string, string> = {}) => {
    const out = node([join(root, 'src/cli.ts'), op, scope, database], JSON.stringify(input), extra);
    assert.equal(out.status, 0, out.stderr);
    return JSON.parse(out.stdout);
  };
  let n = 0;
  const note = (text: string) => cli('observe',
    {source_ref: 'nota.md', observed_at: '2026-01-01T00:00:00Z', text, idempotency_key: `k${++n}`}).record_id as string;
  const preload = (hook?: string) => {
    if (!hook) return [];
    const file = join(dir, 'hook.mjs');
    writeFileSync(file, `import fs from 'node:fs';\nimport {syncBuiltinESMExports} from 'node:module';\n` +
      `${hook}\nsyncBuiltinESMExports();\n`);
    return ['--import', file];
  };
  const copy = (hook?: string, extra: Record<string, string> = {}) =>
    node([...preload(hook), script, 'copiar', scope, db, '--destino', dest], '', extra);
  const status = (hook?: string, extra: Record<string, string> = {}) =>
    node([...preload(hook), script, 'estado', db, '--destino', dest], '', extra);
  const copies = () => readdirSync(dest).filter(name => name.startsWith('copia-')).sort();
  const good = () => {
    const out = copy();
    assert.equal(out.status, 0, out.stderr);
    return copies().at(-1)!;
  };
  // Every file of one copy, to show that a later failure did not touch it.
  const snapshot = (name: string) => readdirSync(join(dest, name), {recursive: true, withFileTypes: true}).filter(entry => entry.isFile())
    .map(entry => join(entry.parentPath, entry.name)).sort().map(file => [file, readFileSync(file, 'utf8')]);
  return {dir, db, dest, scope, node, cli, note, copy, status, copies, good, snapshot};
}

test('C1: a copy restores into an empty database with the same records, and what was withdrawn stays out', t => {
  const w = world(t);
  w.note('El invernadero se riega los martes.');
  const gone = w.note('La clave inventada del cobertizo es k4512.');
  w.cli('revoke', {record_id: gone, expected_version: 1, reason: 'prueba', idempotency_key: 'r1'});
  const name = w.good();
  const from = (file: string) => join(w.dest, name, file);
  assert.deepEqual(readdirSync(join(w.dest, name)).sort(), ['marca.txt', 'partes', 'resumen.json', 'retiradas.jsonl']);
  assert.match(readFileSync(from('retiradas.jsonl'), 'utf8'), new RegExp(gone));
  const manifest = JSON.parse(readFileSync(from('partes/manifest.json'), 'utf8'));
  const mark = readFileSync(from('marca.txt'), 'utf8').trim();
  assert.equal(mark, manifest.watermark);
  assert.match(mark, /^1:/);
  assert.equal(JSON.parse(readFileSync(from('resumen.json'), 'utf8')).recuerdos, 2);

  // The restore the guide describes, with the files of the copy and nothing else.
  const fresh = join(w.dir, 'nueva.sqlite');
  copyFileSync(from('retiradas.jsonl'), fresh + '.withdrawn');
  w.cli('restore-set', {directory: from('partes')}, fresh, {CORTEX_WITHDRAWAL_WATERMARK: mark});
  const again = w.cli('export', {}, fresh);
  assert.deepEqual(again.record_hashes, w.cli('export', {}).record_hashes);
  assert.doesNotMatch(JSON.stringify(again), /k4512/);
});

// Whatever is published as the parts of a copy, or of what came back from it, ends up being another copy: whole, and not that one.
const swapped = (other: string, of = '.parcial-') => `const real = fs.renameSync;
  fs.renameSync = (from, to) => {
    real(from, to);
    if (!String(to).includes(${JSON.stringify(of)}) || !fs.existsSync(to + '/manifest.json')) return;
    fs.rmSync(to, {recursive: true});
    fs.cpSync(${JSON.stringify(other)}, to, {recursive: true});
  };`;

test('C1: a copy that does not add up is not kept, and the command fails and says so', t => {
  const w = world(t);
  w.note('Primer recuerdo.');
  const first = w.good();
  w.note('Segundo recuerdo.');
  // The disk ends up holding a valid copy that lacks one record.
  const out = w.copy(swapped(join(w.dest, first, 'partes')));
  assert.notEqual(out.status, 0);
  assert.match(out.stderr, /AVISO.*no cuadra.*recuento 1 de 2/);
  assert.deepEqual(w.copies(), [first]);
});

test('C1: a database that lost records does not replace the copies that have them', t => {
  const w = world(t);
  w.note('Recuerdo que no debe perderse.');
  const first = w.good();
  for (const file of [w.db, w.db + '.withdrawn']) rmSync(file);
  rmSync(join(w.dir, 'state'), {recursive: true, force: true});
  const missing = w.copy();
  assert.notEqual(missing.status, 0);
  assert.match(missing.stderr, /AVISO.*no existe/);
  w.note('Base nueva, casi vacía.');
  const out = w.copy();
  assert.notEqual(out.status, 0);
  assert.match(out.stderr, /AVISO.*faltan 1 recuerdos/);
  assert.deepEqual(w.copies(), [first]);
});

test('C2: seven copies are kept, only its own are removed, and no network module is used', t => {
  const w = world(t);
  w.note('Un recuerdo.');
  mkdirSync(join(w.dest, 'otra-cosa'));
  const made = Array.from({length: 9}, () => w.good());
  assert.deepEqual(w.copies(), made.slice(2));
  assert.ok(readdirSync(w.dest).includes('otra-cosa'));
  assert.doesNotMatch(readFileSync(script, 'utf8'), /node:(net|http|https|http2|tls|dgram|dns|child_process)|fetch\(/);
});

test('C2: estado warns when there is no good copy of the last 26 hours', t => {
  const w = world(t);
  const none = w.status();
  assert.notEqual(none.status, 0);
  assert.match(none.stderr, /AVISO.*ninguna copia buena/);
  w.note('Un recuerdo.');
  const name = w.good();
  assert.equal(w.status().status, 0);
  const aged = (hours: number) => 'copia-' + new Date(Date.now() - hours * 3_600_000).toISOString().replace(/[-:.]/g, '');
  renameSync(join(w.dest, name), join(w.dest, aged(25)));
  assert.equal(w.status().status, 0);
  renameSync(join(w.dest, w.copies()[0]), join(w.dest, aged(27)));
  const old = w.status();
  assert.notEqual(old.status, 0);
  assert.match(old.stderr, /AVISO.*27 horas/);
  // A recent copy that was damaged afterwards does not count.
  const recent = w.good();
  writeFileSync(join(w.dest, recent, 'partes/manifest.json'), '{}');
  assert.match(w.status().stderr, /AVISO.*27 horas/);
});

test('C3: a full disk or a cut half way leaves the last good copy as it was', t => {
  const w = world(t);
  w.note('Un recuerdo.');
  const first = w.good();
  const before = w.snapshot(first);
  w.note('Otro recuerdo.');
  const full = w.copy(`fs.writeFileSync = () => {
    throw Object.assign(new Error('ENOSPC: no space left on device'), {code: 'ENOSPC'}); };`);
  assert.notEqual(full.status, 0);
  assert.match(full.stderr, /AVISO.*ENOSPC/);
  assert.deepEqual(readdirSync(w.dest), [first]);
  // Killed just before the new copy gets its name: no chance to clean up.
  const cut = w.copy(`fs.renameSync = () => process.kill(process.pid, 'SIGKILL');`);
  assert.equal(cut.signal, 'SIGKILL');
  assert.deepEqual(w.copies(), [first]);
  assert.deepEqual(w.snapshot(first), before);
  assert.equal(w.status().status, 0);
  w.good();
  assert.deepEqual(readdirSync(w.dest).filter(name => name.startsWith('.')), [], 'leftovers are removed');
});

test('C4: the guide writes a daily timer and does not turn it on by itself', () => {
  const guide = readFileSync(join(root, 'docs/guides/copia-diaria.md'), 'utf8');
  assert.match(guide, /OnCalendar=daily\nPersistent=true/);
  assert.match(guide, /ExecStart=.*scripts\/copia_diaria\.ts copiar /);
  assert.match(guide, /Nada de esto está activado/);
});

const guideText = () => readFileSync(join(root, 'docs/guides/copia-diaria.md'), 'utf8');

// The `sh` blocks of «Recuperar», in order, as they are written.
function recovery() {
  const guide = guideText();
  const blocks = [...guide.slice(guide.indexOf('## Recuperar')).matchAll(/```sh\n([\s\S]*?)```/g)].map(m => m[1]);
  const one = (what: string) => {
    const found = blocks.filter(block => block.includes(what));
    assert.equal(found.length, 1, what);
    return found[0];
  };
  return {key: one('<clave-guardada>'), install: one('install_local.sh'), survivor: one('<registro-que-sobrevive>'),
    recover: one(' recuperar '), read: one('src/cli.ts find')};
}

// A person's home as the guide has it: ~/cortex, ~/copias-cortex and the default state directory.
function home(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'cortex-casa-'));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  const casa = join(dir, 'casa'), custody = join(dir, 'aparte.key');
  const dest = join(casa, 'copias-cortex'), db = join(casa, 'cortex/cortex.sqlite'), scope = join(casa, 'cortex/scope.json');
  const key = join(casa, '.local/state/savia-cortex/withdrawal.key');
  mkdirSync(dest, {recursive: true, mode: 0o700});
  const env: NodeJS.ProcessEnv = {...process.env, HOME: casa, PATH: dirname(process.execPath) + ':' + process.env.PATH};
  // NODE_TEST_CONTEXT: what runs here is the command of a person in an invented home, not a test of Cortex.
  for (const name of ['CORTEX_STATE_DIR', 'XDG_STATE_HOME', 'CORTEX_WITHDRAWAL_WATERMARK', 'NODE_TEST_CONTEXT']) delete env[name];
  const sh = (block: string, extra: Record<string, string> = {}) => spawnSync('bash', ['-ec', block
    .replaceAll('<clave-guardada>', custody).replaceAll('<principal>', 'fixture').replaceAll('<namespace>', 'synthetic')
    .replaceAll('<una-palabra>', 'invernadero')], {cwd: root, encoding: 'utf8', timeout: HANG_MS, maxBuffer: 2 ** 26, env: {...env, ...extra}});
  const ok = (block: string, extra?: Record<string, string>) => {
    const out = sh(block, extra);
    assert.equal(out.status, 0, out.stdout + out.stderr);
    return out;
  };
  const cli = (op: string, input: unknown) => {
    const out = spawnSync(process.execPath, [...NODE, join(root, 'src/cli.ts'), op, scope, db],
      {input: JSON.stringify(input), encoding: 'utf8', timeout: HANG_MS, maxBuffer: 2 ** 26, env});
    assert.equal(out.status, 0, out.stderr);
    return JSON.parse(out.stdout);
  };
  const save = (texts: string[]) => cli('batch', {schema_version: 1, observe: texts.map(text => (
    {source_ref: 'nota.md', observed_at: '2026-01-01T00:00:00Z', text, idempotency_key: text}))}).observe
    .map((item: {record_id: string}) => item.record_id) as string[];
  const withdraw = (id: string) => cli('revoke', {record_id: id, expected_version: 1, reason: 'prueba', idempotency_key: id});
  const copy = () => ok(`node --experimental-strip-types scripts/copia_diaria.ts copiar ~/cortex/scope.json ~/cortex/cortex.sqlite --destino ~/copias-cortex`)
    .stdout.match(/copia-\d{8}T\d{9}Z/)![0];
  // What every note is, read from the database without the code under test.
  const list = () => {
    const base = new DatabaseSync(db, {readOnly: true});
    try {
      return new Map(base.prepare('SELECT * FROM records').all().map(({id, ...rest}) =>
        [String(id), createHash('sha256').update(JSON.stringify(rest)).digest('hex')]));
    } finally {
      base.close();
    }
  };
  return {dir, casa, custody, dest, db, scope, key, env, sh, ok, cli, save, withdraw, copy, list};
}

// The judge of a recovery: the notes that are missing, not the same or not on the list.
function differences(expected: Map<string, string>, found: Map<string, string>) {
  return [...new Set([...expected.keys(), ...found.keys()])].filter(id => expected.get(id) !== found.get(id)).sort();
}

test('C6: the guide recovers only with the withdrawal key, and without it nothing is written', t => {
  assert.doesNotMatch(guideText(), /--skip-withdrawal-check/);
  assert.match(guideText().slice(guideText().indexOf('## Recuperar')), /WITHDRAWAL_KEY_MISSING/);
  const h = home(t);
  const steps = recovery();
  h.ok(steps.install);
  const [, gone] = h.save(['El invernadero se riega los martes.', 'La clave inventada del cobertizo es k4512.']);
  h.withdraw(gone);
  copyFileSync(h.key, h.custody);
  h.copy();
  const expected = h.list();
  rmSync(join(h.casa, 'cortex'), {recursive: true});
  rmSync(join(h.casa, '.local'), {recursive: true});
  h.ok(steps.install);
  const out = h.sh(steps.recover);
  assert.equal(out.status, 1, out.stdout);
  assert.match(out.stderr, /WITHDRAWAL_KEY_MISSING/);
  assert.doesNotMatch(out.stderr, /skip-withdrawal-check|k4512/);
  assert.equal(h.list().size, 0);
  // Once the key is in its place the same command works; a second time it refuses, and touches nothing.
  h.ok(steps.key + steps.recover);
  assert.deepEqual(differences(expected, h.list()), []);
  const again = h.sh(steps.recover);
  assert.equal(again.status, 1);
  assert.match(again.stderr, /AVISO.*ya tiene notas/);
  assert.deepEqual(differences(expected, h.list()), []);
});

test('C6: following the guide, what was withdrawn after the copy does not come back if its ledger survives', t => {
  const steps = recovery();
  const h = home(t);
  h.ok(steps.install);
  const [, later, kept] = h.save(['El invernadero se riega los martes.', 'La clave inventada del cobertizo es k4512.', 'Otra nota.']);
  h.withdraw(kept);
  copyFileSync(h.key, h.custody);
  h.copy();
  h.withdraw(later);
  const survivor = join(h.dir, 'superviviente.withdrawn');
  copyFileSync(h.db + '.withdrawn', survivor);
  const lose = () => {
    rmSync(join(h.casa, 'cortex'), {recursive: true});
    rmSync(join(h.casa, '.local'), {recursive: true});
  };
  lose();
  h.ok(steps.key + steps.install + steps.survivor.replaceAll('<registro-que-sobrevive>', survivor));
  assert.match(h.ok(steps.recover).stdout, /1 recuerdos retirados después de la copia/);
  assert.doesNotMatch(JSON.stringify(h.cli('export', {})), /k4512/);
  // Without the surviving ledger, the one of the copy knows nothing of the later withdrawal.
  lose();
  h.ok(steps.key + steps.install + steps.recover);
  assert.match(JSON.stringify(h.cli('export', {})), /k4512/);
});

// Makes the destination look like another disk, for the tests that run in one temporary folder.
const otherDisk = (dest: string) => `const stat = fs.statSync;
  fs.statSync = (path, ...rest) => {
    const found = stat(path, ...rest);
    if (found && String(path) === ${JSON.stringify(dest)}) found.dev = 1;
    return found;
  };`;

test('C2: the hook of the guide prints nothing when the last copy is good and there is nothing to warn of', t => {
  const hook = JSON.parse(guideText().match(/```json\n([\s\S]*?)```/)![1]).hooks.SessionStart[0].hooks[0].command as string;
  const h = home(t);
  h.ok(recovery().install);
  h.save(['Un recuerdo.']);
  const preload = join(h.dir, 'hook.mjs');
  writeFileSync(preload, `import fs from 'node:fs';\nimport {syncBuiltinESMExports} from 'node:module';\n` +
    `${otherDisk(h.dest)}\nsyncBuiltinESMExports();\n`);
  const run = () => h.ok(hook.replaceAll('~/savia-cortex/', root), {NODE_OPTIONS: `--import=${preload}`});
  assert.match(run().stdout, /AVISO.*ninguna copia buena/);
  h.copy();
  const out = run();
  assert.equal(out.stdout + out.stderr, '');
});

test('C2: a copy dated in the future is an error, not a good copy of today', t => {
  const w = world(t);
  w.note('Un recuerdo.');
  const name = w.good();
  const ahead = 'copia-' + new Date(Date.now() + 100 * 3_600_000).toISOString().replace(/[-:.]/g, '');
  renameSync(join(w.dest, name), join(w.dest, ahead));
  const out = w.status();
  assert.notEqual(out.status, 0);
  assert.match(out.stderr, /AVISO.*fecha futura/);
});

test('C6: the guide says earlier copies keep the text of what was withdrawn later, and removes them', t => {
  const guide = readFileSync(join(root, 'docs/guides/copia-diaria.md'), 'utf8');
  assert.match(guide, /copias anteriores conservan el texto/);
  const remove = [...guide.matchAll(/```sh\n([\s\S]*?)```/g)].map(m => m[1]).find(block => block.includes('rm -r'))!;

  const w = world(t);
  w.note('El invernadero se riega los martes.');
  const gone = w.note('La clave inventada del cobertizo es k4512.');
  const before = [w.good(), w.good()];
  w.cli('revoke', {record_id: gone, expected_version: 1, reason: 'prueba', idempotency_key: 'r1'});
  const script = remove.replaceAll('<scope.json>', join(w.dir, 'scope.json')).replaceAll('<base>', w.db)
    .replaceAll('~/copias-cortex', w.dest);
  const run = () => spawnSync('bash', ['-c', script], {cwd: root, encoding: 'utf8', timeout: HANG_MS,
    env: {...process.env, CORTEX_STATE_DIR: join(w.dir, 'state'),
      PATH: dirname(process.execPath) + ':' + process.env.PATH}});

  // If the new copy fails, nothing is removed.
  renameSync(w.db, w.db + '.aparte');
  assert.notEqual(run().status, 0);
  assert.deepEqual(w.copies(), before);
  renameSync(w.db + '.aparte', w.db);

  const out = run();
  assert.equal(out.status, 0, out.stderr);
  assert.equal(w.copies().length, 1);
  assert.ok(!before.includes(w.copies()[0]));
  assert.doesNotMatch(JSON.stringify(w.snapshot(w.copies()[0])), /k4512/);
});

test('C1: a restored copy with the same count but another content is not kept', t => {
  const w = world(t);
  w.note('El invernadero se riega los martes.');
  const first = w.good();
  w.note('Otro recuerdo.');
  // What was copied and what comes back differ in the text of one note.
  const other = join(w.dir, 'otra.sqlite'), set = join(w.dir, 'otra');
  copyFileSync(w.db, other);
  const base = new DatabaseSync(other);
  base.prepare("UPDATE records SET text='Otro recuerdo cambiado.' WHERE text='Otro recuerdo.'").run();
  base.close();
  w.cli('export-set', {directory: set, history: true}, other);
  const out = w.copy(swapped(set, 'cortex-prueba-'));
  assert.notEqual(out.status, 0);
  assert.match(out.stderr, /AVISO.*no cuadra.*recuento 2 de 2, 1 huellas/);
  assert.deepEqual(w.copies(), [first]);
});

test('C1: a restored copy with the same notes that loses, or gains, something else of the memory is not kept', t => {
  const w = world(t);
  w.note('El invernadero se riega los martes.');
  const criterion = (path: string, id: string, kind: 'repeated' | 'similar') => withStateDir(join(w.dir, 'state'), () => {
    const store = new Store(path);
    try { store.addCriterion({principal: 'fixture', namespace: 'synthetic'}, id, ruleFrom({kind, action: 'keep_newest'}), 'terminal', null); } finally { store.close(); }
  });
  // The same database, before it had a criterion and with one more.
  const [less, more] = ['menos', 'mas'].map(name => join(w.dir, `${name}.sqlite`));
  copyFileSync(w.db, less);
  criterion(w.db, 'criterion-1', 'repeated');
  copyFileSync(w.db, more);
  criterion(more, 'criterion-2', 'similar');
  const first = w.good();
  for (const [path, said] of [[less, /AVISO.*no cuadra.*1 de 1 entradas de «criteria»/], [more, /AVISO.*no cuadra.*0 de 1 entradas de «criteria»/]] as const) {
    const set = path + '.partes';
    w.cli('export-set', {directory: set, history: true}, path);
    const out = w.copy(swapped(set, 'cortex-prueba-'));
    assert.notEqual(out.status, 0, path);
    assert.match(out.stderr, said);
    assert.deepEqual(w.copies(), [first]);
  }
});

// The block of the guide that removes earlier copies, run as written with HOME as the person's folder.
function removeEarlier(w: ReturnType<typeof world>, home: string) {
  const guide = readFileSync(join(root, 'docs/guides/copia-diaria.md'), 'utf8');
  const block = [...guide.matchAll(/```sh\n([\s\S]*?)```/g)].map(m => m[1]).find(code => code.includes('rm -r'))!;
  const script = block.replaceAll('<scope.json>', join(w.dir, 'scope.json')).replaceAll('<base>', w.db);
  return spawnSync('bash', ['-c', script], {cwd: root, encoding: 'utf8', timeout: HANG_MS,
    env: {...process.env, HOME: home, CORTEX_STATE_DIR: join(w.dir, 'state'),
      PATH: dirname(process.execPath) + ':' + process.env.PATH}});
}

test('the guide removes only earlier copies when the path has a space', t => {
  const w = world(t);
  w.note('Un recuerdo.');
  const home = join(w.dir, 'Ana Prueba');
  const dest = join(home, 'copias-cortex');
  mkdirSync(dest, {recursive: true, mode: 0o700});
  // A folder that is not of Cortex, named as the part of the path before the space.
  const neighbour = join(w.dir, 'Ana');
  mkdirSync(neighbour);
  writeFileSync(join(neighbour, 'ajeno.txt'), 'no es de Cortex');
  mkdirSync(join(dest, 'otra-cosa'));
  const earlier = ['copia-20260101T000000000Z', 'copia-20260102T000000000Z'];
  for (const name of earlier) mkdirSync(join(dest, name));

  const out = removeEarlier(w, home);
  assert.equal(readFileSync(join(neighbour, 'ajeno.txt'), 'utf8'), 'no es de Cortex');
  assert.equal(out.status, 0, out.stderr);
  const left = readdirSync(dest).sort();
  assert.equal(left.length, 2, left.join(' '));
  assert.ok(left.includes('otra-cosa'));
  assert.ok(left.every(name => !earlier.includes(name)));
});

// Copies left by a clock that was ahead: a real one, repeated under names of the coming days.
function datedAhead(dest: string, real: string, count: number) {
  const names = Array.from({length: count}, (_, i) =>
    'copia-' + new Date(Date.now() + (i + 1) * 86_400_000).toISOString().replace(/[-:.]/g, ''));
  for (const name of names) cpSync(join(dest, real), join(dest, name), {recursive: true});
  rmSync(join(dest, real), {recursive: true});
  return names;
}

for (const count of [1, 7]) {
  test(`with ${count} copies dated ahead, the new copy is kept and they are named`, t => {
    const w = world(t);
    w.note('Un recuerdo.');
    const ahead = datedAhead(w.dest, w.good(), count);
    const out = w.copy();
    assert.equal(out.status, 0, out.stderr);
    const made = out.stdout.match(/copia-\d{8}T\d{9}Z/)![0];
    assert.deepEqual(w.copies(), [made, ...ahead]);
    assert.match(out.stderr, /AVISO.*fecha futura/);
    for (const name of ahead) assert.ok(out.stderr.includes(name), name);
  });

  test(`with ${count} copies dated ahead, the guide removes them and keeps the new copy`, t => {
    const w = world(t);
    w.note('Un recuerdo.');
    const home = join(w.dir, 'casa');
    const dest = join(home, 'copias-cortex');
    mkdirSync(dest, {recursive: true, mode: 0o700});
    const real = w.good();
    cpSync(join(w.dest, real), join(dest, real), {recursive: true});
    const ahead = datedAhead(dest, real, count);
    const out = removeEarlier(w, home);
    assert.equal(out.status, 0, out.stderr);
    const left = readdirSync(dest).filter(name => name.startsWith('copia-'));
    assert.equal(left.length, 1, left.join(' '));
    assert.ok(![real, ...ahead].includes(left[0]));
    assert.match(out.stdout, /copia buena/);
  });
}

test('a copy dated ahead does not hide that records were lost since the last one', t => {
  const w = world(t);
  w.note('Primer recuerdo.');
  datedAhead(w.dest, w.good(), 1);
  const older = w.db + '.antes';
  copyFileSync(w.db, older);
  w.note('Segundo recuerdo.');
  const made = w.copy();
  assert.equal(made.status, 0, made.stderr);
  const newest = made.stdout.match(/copia-\d{8}T\d{9}Z/)![0];
  // The database goes back to what it was before the second record.
  for (const file of [w.db + '-wal', w.db + '-shm']) rmSync(file, {force: true});
  copyFileSync(older, w.db);
  const out = w.copy();
  assert.notEqual(out.status, 0, out.stdout);
  assert.match(out.stderr, new RegExp(`AVISO.*faltan 1 recuerdos.*${newest}`));
});

test('a second copy to the same destination refuses while one is running, and the first one ends well', t => {
  const w = world(t);
  w.note('Un recuerdo.');
  const seen = join(w.dir, 'segunda.json');
  const second = JSON.stringify([...NODE, script, 'copiar', join(w.dir, 'scope.json'), w.db, '--destino', w.dest]);
  const waiting = JSON.stringify({encoding: 'utf8', timeout: HANG_MS});
  // The second one runs whole while the first holds its verified copy, just before naming it.
  const first = w.copy(`const {spawnSync} = await import('node:child_process');
    const real = fs.renameSync;
    fs.renameSync = (from, to) => {
      if (String(from).includes('.parcial-')) {
        const out = spawnSync(process.execPath, ${second}, ${waiting});
        fs.writeFileSync(${JSON.stringify(seen)}, JSON.stringify(out));
      }
      return real(from, to);
    };`);
  assert.equal(first.status, 0, first.stderr);
  const out = JSON.parse(readFileSync(seen, 'utf8'));
  assert.equal(out.status, 1, out.stdout + out.stderr);
  assert.match(out.stderr, /AVISO.*otra copia en marcha/);
  assert.equal(w.copies().length, 1);
  assert.deepEqual(readdirSync(w.dest), w.copies(), 'nothing else is left behind');
  w.good();
  assert.equal(w.copies().length, 2);
});

// The folder of the database, its ledger and its mirror, kept aside and put back as they were.
function folder(w: ReturnType<typeof world>) {
  const parts = ['cortex.sqlite', 'cortex.sqlite.withdrawn', 'state'];
  const aside = mkdtempSync(join(w.dir, 'dia-'));
  for (const part of parts) cpSync(join(w.dir, part), join(aside, part), {recursive: true});
  return () => {
    for (const part of [...parts, 'cortex.sqlite-wal', 'cortex.sqlite-shm']) rmSync(join(w.dir, part), {recursive: true, force: true});
    for (const part of parts) cpSync(join(aside, part), join(w.dir, part), {recursive: true});
  };
}

test('testigo C1: a folder put back to an earlier day is not copied, and the ledger comes back from the destination', t => {
  const w = world(t);
  w.note('El invernadero se riega los martes.');
  const first = w.note('La clave inventada del cobertizo es k4512.');
  const second = w.note('El código inventado del garaje es k7788.');
  w.cli('revoke', {record_id: first, expected_version: 1, reason: 'prueba', idempotency_key: 'r1'});
  w.good();
  const putBack = folder(w);
  w.cli('revoke', {record_id: second, expected_version: 1, reason: 'prueba', idempotency_key: 'r2'});
  const last = w.good();
  // Left by a copy that was cut: not even this is removed.
  mkdirSync(join(w.dest, '.parcial-cortada'));
  const before = readdirSync(w.dest).sort().map(name => [name, name.startsWith('copia-') ? w.snapshot(name) : '']);

  putBack();
  assert.match(JSON.stringify(w.cli('export', {})), /k7788/, 'the withdrawn text is back');
  const out = w.copy();
  assert.equal(out.status, 1, out.stdout + out.stderr);
  assert.match(out.stderr, new RegExp(`AVISO.*falta 1 retirada.*${last}.*ha vuelto atrás`));
  assert.doesNotMatch(out.stderr, /k7788|k4512/);
  assert.match(out.stderr, /nueva a propósito, usa otro destino/);
  assert.deepEqual(readdirSync(w.dest).sort().map(name => [name, name.startsWith('copia-') ? w.snapshot(name) : '']), before);

  // The command it prints, run as it is.
  const command = out.stderr.split('\n').find(line => line.includes('retiradas.jsonl'))!;
  const ran = spawnSync('bash', ['-ec', command], {encoding: 'utf8', timeout: HANG_MS});
  assert.equal(ran.status, 0, ran.stderr);
  assert.doesNotMatch(JSON.stringify(w.cli('export', {})), /k7788/);
  w.good();
});

const hoursAgo = (hours: number) => 'copia-' + new Date(Date.now() - hours * 3_600_000).toISOString().replace(/[-:.]/g, '');

test('testigo C2: a copy that this key cannot recover is not a good copy', t => {
  const w = world(t);
  w.note('El invernadero se riega los martes.');
  const gone = w.note('La clave inventada del cobertizo es k4512.');
  w.cli('revoke', {record_id: gone, expected_version: 1, reason: 'prueba', idempotency_key: 'r1'});
  const first = w.good();
  const key = join(w.dir, 'state/withdrawal.key');
  const temporary = join(w.dir, 'tmp');
  mkdirSync(temporary);
  renameSync(key, key + '.aparte');
  const lost = w.copy(undefined, {TMPDIR: temporary});
  assert.equal(lost.status, 1, lost.stdout);
  assert.match(lost.stderr, /AVISO.*WITHDRAWAL_KEY_MISSING/);
  // The key of another instance.
  writeFileSync(key, 'ab'.repeat(32) + '\n', {mode: 0o600});
  const changed = w.copy(undefined, {TMPDIR: temporary});
  assert.equal(changed.status, 1, changed.stdout);
  assert.match(changed.stderr, /AVISO.*WITHDRAWAL_KEY_CHANGED/);
  assert.doesNotMatch(lost.stderr + changed.stderr, /skip-withdrawal-check|(ab){32}/);
  assert.deepEqual(w.copies(), [first]);
  assert.deepEqual(readdirSync(temporary), [], 'the key is not left in the temporary folder');
  renameSync(key + '.aparte', key);
  w.good();
});

test('testigo C2: the key is never written in the destination, and its temporary folder is removed', t => {
  const w = world(t);
  w.note('El invernadero se riega los martes.');
  const gone = w.note('La clave inventada del cobertizo es k4512.');
  w.cli('revoke', {record_id: gone, expected_version: 1, reason: 'prueba', idempotency_key: 'r1'});
  const key = readFileSync(join(w.dir, 'state/withdrawal.key'), 'utf8').trim();
  const temporary = join(w.dir, 'tmp'), log = join(w.dir, 'escrito.txt');
  mkdirSync(temporary);
  // Every file written with the key in it, at the moment it is written.
  const watch = `const {copyFileSync, writeFileSync, readFileSync, appendFileSync} = fs;
    const look = path => {
      if (typeof path === 'string' && readFileSync(path, 'latin1').includes('${key}')) appendFileSync(${JSON.stringify(log)}, path + '\\n');
    };
    fs.copyFileSync = (from, to, ...rest) => { copyFileSync(from, to, ...rest); look(to); };
    fs.writeFileSync = (to, ...rest) => { writeFileSync(to, ...rest); look(to); };`;
  const made = w.copy(watch, {TMPDIR: temporary});
  assert.equal(made.status, 0, made.stderr);
  const written = readFileSync(log, 'utf8').trim().split('\n');
  assert.equal(written.length, 1);
  assert.ok(written[0].startsWith(temporary + '/'), written[0]);
  assert.deepEqual(readdirSync(temporary), []);
  // Killed with the key in the temporary folder: the next copy removes what was left.
  const cut = w.copy(`const {copyFileSync} = fs;
    fs.copyFileSync = (from, to) => { copyFileSync(from, to); if (String(to).endsWith('withdrawal.key')) process.kill(process.pid, 'SIGKILL'); };`,
  {TMPDIR: temporary});
  assert.equal(cut.signal, 'SIGKILL');
  assert.equal(readdirSync(temporary).length, 1);
  assert.equal(w.copy(undefined, {TMPDIR: temporary}).status, 0);
  assert.deepEqual(readdirSync(temporary), []);
  for (const name of w.copies()) assert.ok(!JSON.stringify(w.snapshot(name)).includes(key));
});

test('testigo C2: a note whose text was withdrawn under another identifier is copied, and it says how to recover it', t => {
  const w = world(t);
  const gone = w.note('El invernadero se riega los martes.');
  const kept = w.note('El invernadero se riega los martes.');
  w.cli('revoke', {record_id: gone, expected_version: 1, reason: 'prueba', idempotency_key: 'r1'});
  const made = w.copy();
  assert.equal(made.status, 0, made.stderr);
  assert.match(made.stderr, new RegExp(`AVISO.*--keep ${kept}`));
  const fresh = join(w.dir, 'nueva.sqlite');
  const recover = (...more: string[]) => w.node([script, 'recuperar', w.scope, fresh, '--destino', w.dest, ...more]);
  const stopped = recover();
  assert.equal(stopped.status, 1, stopped.stdout);
  assert.match(stopped.stderr, new RegExp(`AVISO.*--keep ${kept}`));
  assert.deepEqual(w.cli('export', {}, fresh).records, []);
  const out = recover('--keep', kept);
  assert.equal(out.status, 0, out.stderr);
  assert.equal(w.cli('export', {}, fresh).records.length, 2);
});

test('testigo C3: it warns, without failing, until the person confirms that the key is kept apart', t => {
  const w = world(t);
  const custody = /AVISO.*clave de retiradas/;
  const confirm = () => w.node([script, 'confirmar-clave']);
  const gone = w.note('La clave inventada del cobertizo es k4512.');
  w.good();
  assert.doesNotMatch(w.status().stderr, custody, 'there is no key yet');
  assert.equal(confirm().status, 1);
  w.cli('revoke', {record_id: gone, expected_version: 1, reason: 'prueba', idempotency_key: 'r1'});
  const both = (expected: boolean) => {
    for (const out of [w.copy(), w.status()]) {
      assert.equal(out.status, 0, out.stderr);
      assert.equal(custody.test(out.stderr), expected, out.stderr);
    }
  };
  both(true);
  const state = join(w.dir, 'state'), key = join(state, 'withdrawal.key');
  const before = readdirSync(state);
  const done = confirm();
  assert.equal(done.status, 0, done.stderr);
  const added = readdirSync(state).filter(name => !before.includes(name));
  assert.equal(added.length, 1);
  const secret = readFileSync(key, 'utf8').trim();
  assert.match(readFileSync(join(state, added[0]), 'utf8'), /^[0-9a-f]{64}\n$/, 'only a fingerprint');
  assert.ok(!(readFileSync(join(state, added[0]), 'utf8') + done.stdout + done.stderr).includes(secret));
  both(false);
  appendFileSync(key, 'ab'.repeat(32) + '\n');
  both(true);
});

test('testigo C3: it warns, without failing, when the destination is on the disk of the database', t => {
  const w = world(t);
  w.note('Un recuerdo.');
  const disk = /AVISO.*mismo disco/;
  // Two partitions, of one disk or of two.
  const partitions = (second: string) => `const {statSync, realpathSync, existsSync, readdirSync} = fs;
    fs.statSync = (path, ...rest) => {
      const found = statSync(path, ...rest);
      if (found && String(path) === ${JSON.stringify(w.dest)}) found.dev = 8 * 256 + 2;
      else if (found && String(path) === ${JSON.stringify(w.db)}) found.dev = 8 * 256 + 1;
      return found;
    };
    const nodes = {'/sys/dev/block/8:1': '/inventado/sda/sda1', '/sys/dev/block/8:2': '/inventado/${second}'};
    fs.realpathSync = (path, ...rest) => nodes[path] ?? realpathSync(path, ...rest);
    fs.existsSync = path => /^\\/inventado\\/\\w+\\/\\w+\\/partition$/.test(path) || existsSync(path);
    fs.readdirSync = (path, ...rest) => String(path).startsWith('/inventado/') ? [] : readdirSync(path, ...rest);`;
  for (const [hook, expected] of [[undefined, true], [otherDisk(w.dest), false], [partitions('sda/sda2'), true],
    [partitions('sdb/sdb2'), false]] as const) {
    for (const out of [w.copy(hook), w.status(hook)]) {
      assert.equal(out.status, 0, out.stderr);
      assert.equal(disk.test(out.stderr), expected, `${hook}\n${out.stderr}`);
    }
  }
});

test('testigo C3: it warns, without failing, when the mirror is in the folder of the database', t => {
  const w = world(t);
  w.note('Un recuerdo.');
  const mirror = /AVISO.*espejo/;
  const apart = mkdtempSync(join(tmpdir(), 'cortex-copia-estado-'));
  t.after(() => rmSync(apart, {recursive: true, force: true}));
  for (const [state, expected] of [[join(w.dir, 'state'), true], [apart, false], [join(apart, 'sin-crear'), false]] as const) {
    for (const out of [w.copy(undefined, {CORTEX_STATE_DIR: state}), w.status(undefined, {CORTEX_STATE_DIR: state})]) {
      assert.equal(out.status, 0, out.stderr);
      assert.equal(mirror.test(out.stderr), expected, out.stderr);
    }
  }
});

test('testigo C4: the whole folder is lost and comes back with the guide, the copy and the key; four impostors do not pass', t => {
  const steps = recovery();
  const day = home(t);
  day.ok(steps.install);
  const [, gone, same] = day.save(['El invernadero se riega los martes.', 'La clave inventada del cobertizo es k4512.', 'La valla es verde.']);
  const [early] = day.save(['Retirada el primer día.']);
  day.withdraw(early);
  copyFileSync(day.key, day.custody);
  const yesterday = day.copy();
  const [last] = day.save(['Nota de hoy.']);
  const beforeWithdrawal = join(day.dir, 'antes');
  cpSync(day.casa, beforeWithdrawal, {recursive: true});
  day.withdraw(gone);
  const today = day.copy();
  const expected = day.list();
  assert.equal(expected.size, 5);
  const keep = join(day.dir, 'copias');
  cpSync(day.dest, keep, {recursive: true});

  // Another home that has nothing but one copy and the key, recovered as the guide says.
  const recovered = (copies: string, name: string, as = name, recover = true) => {
    const h = home(t);
    cpSync(join(copies, name), join(h.dest, as), {recursive: true});
    copyFileSync(day.custody, h.custody);
    h.ok(steps.key + steps.install + (recover ? steps.recover : ''));
    if (recover) assert.match(h.ok(steps.read).stdout, /invernadero/);
    return h;
  };
  // A copy made and accepted by the program, from a database that is not the one that was lost.
  const impostor = (folder: string, change?: string) => {
    const h = home(t);
    cpSync(folder, h.casa, {recursive: true});
    rmSync(h.dest, {recursive: true});
    mkdirSync(h.dest);
    if (change) {
      const base = new DatabaseSync(h.db);
      base.prepare('UPDATE records SET text=? WHERE id=?').run(change, same);
      base.close();
    }
    return {copies: h.dest, name: h.copy()};
  };
  const changed = impostor(day.casa, 'La valla es roja.');

  // The loss: database, ledger, mirror and key.
  rmSync(day.casa, {recursive: true});
  const good = recovered(keep, today);
  assert.deepEqual(differences(expected, good.list()), []);
  assert.doesNotMatch(JSON.stringify(good.cli('export', {})), /k4512/);

  assert.deepEqual(differences(expected, recovered(keep, today, today, false).list()), [...expected.keys()].sort(), 'empty');
  const other = recovered(changed.copies, changed.name).list();
  assert.equal(other.size, expected.size);
  assert.deepEqual(differences(expected, other), [same], 'a changed text');
  assert.deepEqual(differences(expected, recovered(keep, yesterday, today).list()), [gone, last].sort(), 'yesterday as today');
  const back = impostor(beforeWithdrawal);
  assert.deepEqual(differences(expected, recovered(back.copies, back.name).list()), [gone], 'a withdrawn note is back');
});

test('testigo C5: 4000 notes come back in less than 10 minutes, from the empty folder to reading one', t => {
  const steps = recovery();
  const h = home(t);
  h.ok(steps.install);
  const ids: string[] = [];
  for (let from = 0; from < 4000; from += 500) {
    ids.push(...h.save(Array.from({length: 500}, (_, i) =>
      `Nota inventada ${from + i}: el invernadero ${(from + i) % 97} se riega el día ${(from + i) % 28 + 1} y la valla ` +
      `${(from + i) * 7919 % 1000} se pinta de verde antes de que llegue la lluvia del otoño.`)));
  }
  for (const id of ids.slice(0, 3)) h.withdraw(id);
  copyFileSync(h.key, h.custody);
  h.copy();
  const expected = h.list();
  assert.equal(expected.size, 4000);
  // Three times, each from an empty folder again, to tell a steady time from a lucky one.
  const times: number[] = [];
  for (let run = 1; run <= 3; run++) {
    rmSync(join(h.casa, 'cortex'), {recursive: true});
    rmSync(join(h.casa, '.local'), {recursive: true});
    const start = performance.now();
    h.ok(steps.key + steps.install + steps.recover);
    const read = h.ok(steps.read);
    const seconds = (performance.now() - start) / 1000;
    times.push(seconds);
    t.diagnostic(`recuperar 4000 notas, medición ${run}: ${seconds.toFixed(1)} s`);
    assert.match(read.stdout, /invernadero/);
    assert.deepEqual(differences(expected, h.list()), []);
    measured(t, seconds * 1000, 600_000, 'the whole recovery of 4000 notes');
  }
  assert.equal(times.length, 3, 'three measurements');
});

test('testigo C5: estado fails past 26 hours and without copies, and not before', t => {
  const w = world(t);
  assert.equal(w.status().status, 1);
  w.note('Un recuerdo.');
  const name = w.good();
  const inside = hoursAgo(26 - 2 / 60);
  renameSync(join(w.dest, name), join(w.dest, inside));
  assert.equal(w.status().status, 0);
  renameSync(join(w.dest, inside), join(w.dest, hoursAgo(26 + 1 / 60)));
  const out = w.status();
  assert.equal(out.status, 1);
  assert.match(out.stderr, /AVISO.*más de 26 horas/);
});

test('testigo C5: after recovering it says of what time the copy is, and the copy has the time of its notes', t => {
  const w = world(t);
  w.note('Un recuerdo.');
  // A note saved while the copy is being checked is not in it, so its time is the one before the export.
  const before = Date.now();
  const made = w.copy(`const {writeFileSync} = fs;
    fs.writeFileSync = (to, ...rest) => {
      writeFileSync(to, ...rest);
      if (String(to).endsWith('resumen.json')) writeFileSync(${JSON.stringify(join(w.dir, 'hora.txt'))}, String(Date.now()));
    };`);
  assert.equal(made.status, 0, made.stderr);
  const [name] = w.copies();
  const at = Date.parse(name.replace(/^copia-(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)(\d{3})Z$/, '$1-$2-$3T$4:$5:$6.$7Z'));
  assert.ok(at >= before);
  assert.ok(at < Number(readFileSync(join(w.dir, 'hora.txt'), 'utf8')) - 5, 'taken before the check, not after');
  renameSync(join(w.dest, name), join(w.dest, 'copia-20260115T083000000Z'));
  const out = w.node([script, 'recuperar', w.scope, join(w.dir, 'nueva.sqlite'), '--destino', w.dest], '', {TZ: 'Europe/Madrid'});
  assert.equal(out.status, 0, out.stderr);
  assert.match(out.stdout, /15 de enero de 2026\D+9:30/);
  assert.match(out.stdout, /después de esa hora se ha perdido/);
});

test('testigo C5: the daily task of the guide runs copiar and estado and shows a failure, and the guide says both numbers', t => {
  const guide = guideText();
  assert.match(guide, /26 horas/);
  assert.match(guide, /10 minutos/);
  assert.match(guide, /lo guardado después de la copia se pierde/i);
  assert.match(guide, /OnFailure=cortex-copia-aviso\.service/);
  assert.match(guide, /`~\/\.config\/systemd\/user\/cortex-copia-aviso\.service`[\s\S]*ExecStart=\/usr\/bin\/notify-send -u critical /);
  const lines = [...guide.matchAll(/^ExecStart=\/usr\/bin\/node (.*)$/gm)].map(match => match[1]);
  assert.deepEqual(lines.map(line => line.match(/copia_diaria\.ts (\w+)/)![1]), ['copiar', 'estado']);
  const h = home(t);
  h.ok(recovery().install);
  h.save(['Un recuerdo.']);
  const run = (line: string) => h.sh('node ' + line.replaceAll('%h/savia-cortex/', root).replaceAll('%h', h.casa));
  assert.equal(run(lines[1]).status, 1);
  for (const line of lines) assert.equal(run(line).status, 0, line);
  assert.ok(existsSync(join(h.dest, readdirSync(h.dest)[0], 'partes/manifest.json')));
});

// ── The history of what was corrected (SC-008 annex A5) ───────────────────

const TUESDAY = 'El invernadero inventado se riega los martes.';
const THURSDAY = 'El invernadero inventado se riega los jueves.';

// Corrects a note as `batch` does: the new one takes its place and the old text stays as history.
const correct = (w: ReturnType<typeof world>, id: string, text: string) => w.cli('batch', {schema_version: 1, observe: [
  {source_ref: 'nota.md', observed_at: '2026-01-02T00:00:00Z', text, idempotency_key: `c-${id}`,
    replaces: [{record_id: id, expected_version: 1}]}]}).observe[0].record_id as string;
// Every version of a note, as its history gives them, and every byte of the replies that do not ask for it.
const versions = (w: ReturnType<typeof world>, id: string, database = w.db) =>
  w.cli('read', {schema_version: 1, steps: [{op: 'history', record_id: id}]}, database).steps[0];
const unasked = (w: ReturnType<typeof world>, database: string) => JSON.stringify([w.cli('export', {}, database),
  w.cli('search', {query: 'invernadero', limit: 50}, database), w.cli('find', {query: 'invernadero martes', limit: 5}, database),
  w.cli('read', {schema_version: 1, steps: [{op: 'list', limit: 50, text: true}]}, database)]);
const recover = (w: ReturnType<typeof world>, database: string, extra: string[] = []) =>
  w.node([script, 'recuperar', w.scope, database, '--destino', w.dest, ...extra]);

test('historia: the copy carries the corrected text, and it comes back as history and only as history', t => {
  const w = world(t);
  const first = w.note(TUESDAY);
  const current = correct(w, first, THURSDAY);
  const before = versions(w, current);
  assert.deepEqual(before.versions.map((v: {text: string}) => v.text), [TUESDAY, THURSDAY]);
  const parts = join(w.dest, w.good(), 'partes');
  const manifest = JSON.parse(readFileSync(join(parts, 'manifest.json'), 'utf8'));
  const {index} = manifest.parts.find((part: {section: string}) => part.section === 'history');
  assert.deepEqual(JSON.parse(readFileSync(join(parts, `part-${String(index).padStart(5, '0')}.json`), 'utf8')).items, [{record_id: first, text: TUESDAY}]);
  assert.equal(manifest.history_left_out, 0);
  const fresh = join(w.dir, 'nueva.sqlite');
  const out = recover(w, fresh);
  assert.equal(out.status, 0, out.stderr);
  assert.deepEqual(versions(w, current, fresh), before, 'the same versions, with why, by which door and when');
  assert.doesNotMatch(unasked(w, fresh), /martes\./);
  assert.match(unasked(w, fresh), /jueves\./);
});

test('historia: a copy that comes back without a corrected text is not kept', t => {
  const w = world(t);
  correct(w, w.note(TUESDAY), THURSDAY);
  const plain = join(w.dir, 'sin-historia');
  w.cli('export-set', {directory: plain});
  const out = w.copy(swapped(plain, 'cortex-prueba-'));
  assert.notEqual(out.status, 0);
  assert.match(out.stderr, /AVISO.*no cuadra.*falta 1 texto de la historia/);
  assert.doesNotMatch(out.stderr, /martes/);
  assert.deepEqual(w.copies(), []);
});

test('historia: a withdrawal after the copy leaves out the note and every text it had, if its ledger survives', t => {
  const w = world(t);
  const current = correct(w, w.note(TUESDAY), THURSDAY);
  w.note('Otra nota inventada.');
  w.good();
  w.cli('revoke', {record_id: current, expected_version: 1, reason: 'prueba', idempotency_key: 'r1'});
  const fresh = join(w.dir, 'nueva.sqlite');
  copyFileSync(w.db + '.withdrawn', fresh + '.withdrawn');
  const out = recover(w, fresh);
  assert.equal(out.status, 0, out.stderr);
  assert.match(out.stdout, /1 recuerdos retirados después de la copia siguen retirados/);
  assert.equal(versions(w, current, fresh).status, 'withdrawn');
  assert.doesNotMatch(unasked(w, fresh) + JSON.stringify(w.cli('export', {history: true}, fresh)), /riega los/);
  for (const file of readdirSync(w.dir).filter(name => name.startsWith('nueva.sqlite'))) {
    assert.doesNotMatch(readFileSync(join(w.dir, file), 'latin1'), /riega los (martes|jueves)/, file);
  }
});

test('historia: a note only corrected after the copy is not said to be withdrawn', t => {
  const w = world(t);
  const first = w.note(TUESDAY);
  w.good();
  correct(w, first, THURSDAY);
  const fresh = join(w.dir, 'nueva.sqlite');
  copyFileSync(w.db + '.withdrawn', fresh + '.withdrawn');
  const out = recover(w, fresh);
  assert.equal(out.status, 0, out.stderr);
  assert.doesNotMatch(out.stdout, /retirados después/);
  assert.match(out.stdout, /1 recuerdos corregidos después de la copia: no vuelve el texto de antes, y el nuevo no está en ella/);
});

test('historia: what did not fit in the one file of before is copied whole, and all of it comes back', t => {
  const w = world(t);
  const long = (i: number, day: string) => `Nota inventada ${i}, ${day}. ${'x'.repeat(62_000)}`;
  const batch = (observe: unknown[]) => w.cli('batch', {schema_version: 1, observe}).observe
    .map((item: {record_id: string}) => item.record_id) as string[];
  const item = (i: number, day: string) =>
    ({source_ref: 'nota.md', observed_at: '2026-01-01T00:00:00Z', text: long(i, day), idempotency_key: `${day}-${i}`});
  const some = (from: number) => Array.from({length: 25}, (_, k) => from + k);
  for (const from of [0, 25, 50]) {
    const old = batch(some(from).map(i => item(i, 'martes')));
    batch(some(from).map((i, k) => ({...item(i, 'jueves'), replaces: [{record_id: old[k], expected_version: 1}]})));
  }
  const refused = w.node([join(root, 'src/cli.ts'), 'export', w.scope, w.db], JSON.stringify({history: true}));
  assert.match(refused.stderr, /LIMIT_EXCEEDED/, 'one file does not hold it');
  const out = w.copy();
  assert.equal(out.status, 0, out.stderr);
  assert.doesNotMatch(out.stderr, /de la historia/);
  const fresh = join(w.dir, 'nueva.sqlite');
  assert.equal(recover(w, fresh).status, 0);
  const base = new DatabaseSync(fresh, {readOnly: true});
  try { assert.equal(base.prepare('SELECT COUNT(*) AS n FROM superseded_texts').get()!.n, 75); } finally { base.close(); }
});

test('historia: the guide says that the copies keep the corrected texts, and until when', () => {
  const guide = guideText();
  assert.match(guide, /\*\*Corregir guarda el texto anterior/);
  assert.match(guide, /con su historia/);
});
