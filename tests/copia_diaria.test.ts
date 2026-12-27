// scripts/copia_diaria.ts: a daily local backup that is only kept once it has been restored and compared.
// Invented data. Faults are injected with a preload hook written by the test, so the script has no test seam.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';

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
    spawnSync(process.execPath, [...NODE, ...args], {input, encoding: 'utf8', timeout: 30_000, env: {...env, ...extra}});
  const cli = (op: string, input: unknown, database = db, extra: Record<string, string> = {}) => {
    const out = node([join(root, 'src/cli.ts'), op, scope, database], JSON.stringify(input), extra);
    assert.equal(out.status, 0, out.stderr);
    return JSON.parse(out.stdout);
  };
  let n = 0;
  const note = (text: string) => cli('observe',
    {source_ref: 'nota.md', observed_at: '2026-01-01T00:00:00Z', text, idempotency_key: `k${++n}`}).record_id as string;
  const copy = (hook?: string) => {
    const preload: string[] = [];
    if (hook) {
      const file = join(dir, 'hook.mjs');
      writeFileSync(file, `import fs from 'node:fs';\nimport {syncBuiltinESMExports} from 'node:module';\n` +
        `${hook}\nsyncBuiltinESMExports();\n`);
      preload.push('--import', file);
    }
    return node([...preload, script, 'copiar', scope, db, '--destino', dest]);
  };
  const status = () => node([script, 'estado', '--destino', dest]);
  const copies = () => readdirSync(dest).filter(name => name.startsWith('copia-')).sort();
  const good = () => {
    const out = copy();
    assert.equal(out.status, 0, out.stderr);
    return copies().at(-1)!;
  };
  // Every file of one copy, to show that a later failure did not touch it.
  const snapshot = (name: string) => readdirSync(join(dest, name)).sort()
    .map(file => [file, readFileSync(join(dest, name, file), 'utf8')]);
  return {dir, db, dest, node, cli, note, copy, status, copies, good, snapshot};
}

test('C1: a copy restores into an empty database with the same records, and what was withdrawn stays out', t => {
  const w = world(t);
  w.note('El invernadero se riega los martes.');
  const gone = w.note('La clave inventada del cobertizo es 4512.');
  w.cli('revoke', {record_id: gone, expected_version: 1, reason: 'prueba', idempotency_key: 'r1'});
  const name = w.good();
  const from = (file: string) => join(w.dest, name, file);
  assert.deepEqual(readdirSync(join(w.dest, name)).sort(), ['bundle.json', 'marca.txt', 'resumen.json', 'retiradas.jsonl']);
  assert.match(readFileSync(from('retiradas.jsonl'), 'utf8'), new RegExp(gone));
  const bundle = JSON.parse(readFileSync(from('bundle.json'), 'utf8'));
  const mark = readFileSync(from('marca.txt'), 'utf8').trim();
  assert.equal(mark, bundle.watermark);
  assert.match(mark, /^1:/);
  assert.equal(JSON.parse(readFileSync(from('resumen.json'), 'utf8')).recuerdos, 2);

  // The restore the guide describes, with the files of the copy and nothing else.
  const fresh = join(w.dir, 'nueva.sqlite');
  copyFileSync(from('retiradas.jsonl'), fresh + '.withdrawn');
  w.cli('restore', bundle, fresh, {CORTEX_WITHDRAWAL_WATERMARK: mark});
  const again = w.cli('export', {}, fresh);
  assert.deepEqual(again.record_hashes, bundle.record_hashes);
  assert.doesNotMatch(JSON.stringify(again), /4512/);
});

test('C1: a copy that does not add up is not kept, and the command fails and says so', t => {
  const w = world(t);
  w.note('Primer recuerdo.');
  const first = w.good();
  const older = readFileSync(join(w.dest, first, 'bundle.json'), 'utf8');
  w.note('Segundo recuerdo.');
  // The disk ends up holding a valid bundle that lacks one record.
  const out = w.copy(`const real = fs.writeFileSync;
    fs.writeFileSync = (file, data, ...rest) => real(file,
      String(data).startsWith('{"schema_version"') ? ${JSON.stringify(older)} : data, ...rest);`);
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
  writeFileSync(join(w.dest, recent, 'bundle.json'), '{}');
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

test('C6: the guide recovers only with the withdrawal key, and without it nothing is written', t => {
  const guide = readFileSync(join(root, 'docs/guides/copia-diaria.md'), 'utf8');
  const recovery = guide.slice(guide.indexOf('## Recuperar'));
  assert.doesNotMatch(guide, /--skip-withdrawal-check/);
  assert.match(recovery, /WITHDRAWAL_KEY_MISSING/);

  // What the guide says happens: the restore it describes, on a machine that does not have the key.
  const w = world(t);
  w.note('El invernadero se riega los martes.');
  const gone = w.note('La clave inventada del cobertizo es 4512.');
  w.cli('revoke', {record_id: gone, expected_version: 1, reason: 'prueba', idempotency_key: 'r1'});
  const name = w.good();
  const from = (file: string) => join(w.dest, name, file);
  const fresh = join(w.dir, 'nueva.sqlite');
  copyFileSync(from('retiradas.jsonl'), fresh + '.withdrawn');
  const extra = {CORTEX_STATE_DIR: join(w.dir, 'otro-equipo'),
    CORTEX_WITHDRAWAL_WATERMARK: readFileSync(from('marca.txt'), 'utf8').trim()};
  const out = w.node([join(root, 'src/cli.ts'), 'restore', join(w.dir, 'scope.json'), fresh],
    readFileSync(from('bundle.json'), 'utf8'), extra);
  assert.notEqual(out.status, 0);
  assert.match(out.stderr, /WITHDRAWAL_KEY_MISSING/);
  assert.deepEqual(w.cli('export', {}, fresh, extra).records, []);
});

test('C6: following the guide, what was withdrawn after the copy does not come back', t => {
  const guide = readFileSync(join(root, 'docs/guides/copia-diaria.md'), 'utf8');
  const blocks = [...guide.slice(guide.indexOf('## Recuperar')).matchAll(/```sh\n([\s\S]*?)```/g)].map(m => m[1]);
  const restore = blocks.find(block => / restore /.test(block))!;

  const w = world(t);
  w.note('El invernadero se riega los martes.');
  const later = w.note('La clave inventada del cobertizo es 4512.');
  const name = w.good();
  w.cli('revoke', {record_id: later, expected_version: 1, reason: 'prueba', idempotency_key: 'r1'});
  rmSync(w.db);

  // Runs blocks of the guide as written, on a new database next to the lost one.
  const follow = (fresh: string, steps: string[]) => {
    const script = steps.join('').replaceAll('<copia>', join(w.dest, name)).replaceAll('<base-nueva>', fresh)
      .replaceAll('<base-perdida>', w.db).replaceAll('<scope.json>', join(w.dir, 'scope.json'));
    const out = spawnSync('bash', ['-ec', script], {cwd: root, encoding: 'utf8', timeout: 30_000,
      env: {...process.env, CORTEX_STATE_DIR: join(w.dir, 'state'),
        PATH: dirname(process.execPath) + ':' + process.env.PATH}});
    assert.equal(out.status, 0, out.stderr);
    return JSON.stringify(w.cli('export', {}, fresh));
  };

  // Step 2 done by hand (the surviving ledger), then the restore block as written.
  const byHand = join(w.dir, 'a-mano.sqlite');
  copyFileSync(w.db + '.withdrawn', byHand + '.withdrawn');
  assert.doesNotMatch(follow(byHand, [restore]), /4512/);

  // The two options of step 2 are separate blocks; only one of them is run.
  const survives = blocks.filter(block => block.includes('<base-perdida>.withdrawn'));
  const fromCopy = blocks.filter(block => block.includes('<copia>/retiradas.jsonl'));
  assert.equal(survives.length, 1);
  assert.equal(fromCopy.length, 1);
  assert.doesNotMatch(follow(join(w.dir, 'superviviente.sqlite'), [...survives, restore]), /4512/);
  // Without the surviving ledger, the one of the copy knows nothing of the later withdrawal.
  assert.match(follow(join(w.dir, 'solo-copia.sqlite'), [...fromCopy, restore]), /4512/);
});

test('C2: the hook of the guide prints nothing when the last copy is good', t => {
  const guide = readFileSync(join(root, 'docs/guides/copia-diaria.md'), 'utf8');
  const hook = JSON.parse(guide.match(/```json\n([\s\S]*?)```/)![1]).hooks.SessionStart[0].hooks[0].command as string;
  const w = world(t);
  w.note('Un recuerdo.');
  w.good();
  const command = hook.replaceAll('~/savia-cortex', root.replace(/\/$/, '')).replaceAll('~/copias-cortex', w.dest);
  const out = spawnSync('bash', ['-c', command], {encoding: 'utf8', timeout: 30_000,
    env: {...process.env, PATH: dirname(process.execPath) + ':' + process.env.PATH}});
  assert.equal(out.status, 0);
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
  const gone = w.note('La clave inventada del cobertizo es 4512.');
  const before = [w.good(), w.good()];
  w.cli('revoke', {record_id: gone, expected_version: 1, reason: 'prueba', idempotency_key: 'r1'});
  const script = remove.replaceAll('<scope.json>', join(w.dir, 'scope.json')).replaceAll('<base>', w.db)
    .replaceAll('~/copias-cortex', w.dest);
  const run = () => spawnSync('bash', ['-c', script], {cwd: root, encoding: 'utf8', timeout: 30_000,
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
  assert.doesNotMatch(JSON.stringify(w.snapshot(w.copies()[0])), /4512/);
});

test('C1: a restored copy with the same count but another content is not kept', t => {
  const w = world(t);
  w.note('El invernadero se riega los martes.');
  const first = w.good();
  w.note('Otro recuerdo.');
  // What was exported and what comes back differ in one fingerprint: the file is written as it was, and
  // only the list the script holds to compare with is changed afterwards.
  const out = w.copy(`const real = JSON.stringify;
    JSON.stringify = (value, ...rest) => {
      const text = real(value, ...rest);
      if (value?.record_hashes && new Error().stack.split('\\n')[2].includes('copia_diaria.ts')) {
        JSON.stringify = real;
        value.record_hashes[0] = '0'.repeat(64);
      }
      return text;
    };`);
  assert.notEqual(out.status, 0);
  assert.match(out.stderr, /AVISO.*no cuadra.*recuento 2 de 2, 1 huellas/);
  assert.deepEqual(w.copies(), [first]);
});

// The block of the guide that removes earlier copies, run as written with HOME as the person's folder.
function removeEarlier(w: ReturnType<typeof world>, home: string) {
  const guide = readFileSync(join(root, 'docs/guides/copia-diaria.md'), 'utf8');
  const block = [...guide.matchAll(/```sh\n([\s\S]*?)```/g)].map(m => m[1]).find(code => code.includes('rm -r'))!;
  const script = block.replaceAll('<scope.json>', join(w.dir, 'scope.json')).replaceAll('<base>', w.db);
  return spawnSync('bash', ['-c', script], {cwd: root, encoding: 'utf8', timeout: 30_000,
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
  // The second one runs whole while the first holds its verified copy, just before naming it.
  const first = w.copy(`const {spawnSync} = await import('node:child_process');
    const real = fs.renameSync;
    fs.renameSync = (from, to) => {
      if (String(from).includes('.parcial-')) {
        const out = spawnSync(process.execPath, ${second}, {encoding: 'utf8', timeout: 20_000});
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
  const first = w.note('La clave inventada del cobertizo es 4512.');
  const second = w.note('El código inventado del garaje es 7788.');
  w.cli('revoke', {record_id: first, expected_version: 1, reason: 'prueba', idempotency_key: 'r1'});
  w.good();
  const putBack = folder(w);
  w.cli('revoke', {record_id: second, expected_version: 1, reason: 'prueba', idempotency_key: 'r2'});
  const last = w.good();
  // Left by a copy that was cut: not even this is removed.
  mkdirSync(join(w.dest, '.parcial-cortada'));
  const before = readdirSync(w.dest).sort().map(name => [name, name.startsWith('copia-') ? w.snapshot(name) : '']);

  putBack();
  assert.match(JSON.stringify(w.cli('export', {})), /7788/, 'the withdrawn text is back');
  const out = w.copy();
  assert.equal(out.status, 1, out.stdout + out.stderr);
  assert.match(out.stderr, new RegExp(`AVISO.*falta 1 retirada.*${last}.*ha vuelto atrás`));
  assert.doesNotMatch(out.stderr, /7788|4512/);
  assert.deepEqual(readdirSync(w.dest).sort().map(name => [name, name.startsWith('copia-') ? w.snapshot(name) : '']), before);

  // The command it prints, run as it is.
  const command = out.stderr.split('\n').find(line => line.includes('retiradas.jsonl'))!;
  const ran = spawnSync('bash', ['-ec', command], {encoding: 'utf8', timeout: 30_000});
  assert.equal(ran.status, 0, ran.stderr);
  assert.doesNotMatch(JSON.stringify(w.cli('export', {})), /7788/);
  w.good();
});
