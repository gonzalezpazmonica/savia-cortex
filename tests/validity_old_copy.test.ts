// SC-036 and copies made before it. The fixture is a daily copy written by scripts/copia_diaria.ts of the branch this one
// starts from, of an invented memory: no section of its manifest is of a table made since. It is never written by the code
// under test. A section added later without a way to read such a copy turns these red.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, cpSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { HANG_MS } from './support/hang.ts';
import { type Json, NODE_FLAGS, proposalsFixture, root } from './support/proposals.ts';

const FIXTURE = join(root, 'tests/fixtures/copy-before-sc036');
const COPY = readdirSync(FIXTURE)[0]!;

function world(t: TestContext) {
  const f = proposalsFixture(t);
  const scopePath = join(f.dir, 'old-scope.json');
  writeFileSync(scopePath, JSON.stringify({principal: 'fixture', namespace: 'alpha'}));
  const destination = join(f.dir, 'copies');
  mkdirSync(destination, {mode: 0o700});
  cpSync(join(FIXTURE, COPY), join(destination, COPY), {recursive: true});
  const parts = join(destination, COPY, 'partes');
  const run = (script: string, args: string[], input = '', env: Record<string, string> = {}) => spawnSync(process.execPath,
    [...NODE_FLAGS, script, ...args], {cwd: root, encoding: 'utf8', input, env: {...process.env, ...env}, timeout: HANG_MS});
  const ok = (done: ReturnType<typeof run>) => {
    assert.equal(done.status, 0, done.stdout + done.stderr);
    return done.stdout;
  };
  const daily = (command: string, database: string) =>
    run('scripts/copia_diaria.ts', [command, scopePath, database, '--destino', destination]);
  return {dir: f.dir, scopePath, destination, parts, run, ok, daily};
}

test('a copy in parts made before SC-036 is checked as whole', t => {
  const w = world(t);
  assert.doesNotMatch(readFileSync(join(w.parts, 'manifest.json'), 'utf8'), /validity/);
  const reply = JSON.parse(w.ok(w.run('src/cli.ts', ['check-set', w.scopePath], JSON.stringify({directory: w.parts})))) as Json;
  assert.equal(reply.complete, true);
  assert.equal(reply.records, 3);
  // A section that a copy does not have is not named in what it says of itself.
  assert.equal('validity' in reply.sections, false);
});

test('a copy in parts made before SC-036 is restored', t => {
  const w = world(t);
  const target = join(w.dir, 'restored.sqlite');
  copyFileSync(join(w.destination, COPY, 'retiradas.jsonl'), `${target}.withdrawn`);
  const watermark = readFileSync(join(w.destination, COPY, 'marca.txt'), 'utf8').trim();
  const reply = JSON.parse(w.ok(w.run('src/cli.ts', ['restore-set', w.scopePath, target], JSON.stringify({directory: w.parts}),
    {CORTEX_WITHDRAWAL_WATERMARK: watermark}))) as Json;
  assert.equal(reply.restored, 3);
});

test('the daily copy goes on over a copy made before SC-036, twice', t => {
  const w = world(t);
  const database = join(w.dir, 'memory.sqlite');
  w.ok(w.daily('recuperar', database));
  assert.match(w.ok(w.daily('copiar', database)), /copia buena: .*, 3 recuerdos/);
  assert.match(w.ok(w.daily('copiar', database)), /copia buena: .*, 3 recuerdos/);
  assert.equal(readdirSync(w.destination).filter(name => name.startsWith('copia-')).length, 3);
});

test('a manifest without the section and with a part of it is refused', t => {
  const w = world(t);
  const manifest = join(w.parts, 'manifest.json');
  writeFileSync(manifest, readFileSync(manifest, 'utf8').replace('"saved_order":3', '"saved_order":3,"validity":0'));
  const done = w.run('src/cli.ts', ['check-set', w.scopePath], JSON.stringify({directory: w.parts}));
  assert.equal(done.status, 1);
  assert.match(done.stderr, /SET_MANIFEST_ALTERED/);
});
