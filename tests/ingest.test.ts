import { HANG_MS } from './support/hang.ts';
// SC-025 annex A1: `cortex import` reads again only what changed, keeps what it replaces as history and takes the
// support away from what rested on it (docs/specs/SC-025-A1-incremental-ingestion.md). Invented notes, offline.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test, type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import { importCommand, limits, work } from '../src/import.ts';
import { runSources } from '../src/sources.ts';
import { Store } from '../src/store.ts';
import { workspace } from './support/batch.ts';
import { playing } from './support/terminal.ts';

const CLI = fileURLToPath(new URL('../src/cli.ts', import.meta.url));
const FLAGS = ['--disable-warning=ExperimentalWarning', '--experimental-strip-types'];
const scope = {principal: 'fixture', namespace: 'one'};

function setup(t: TestContext, files: Record<string, string | Buffer>) {
  const ws = workspace(t);
  const folder = join(ws.dir, 'notas');
  mkdirSync(folder);
  const write = (name: string, content: string | Buffer) => {
    mkdirSync(dirname(join(folder, name)), {recursive: true});
    writeFileSync(join(folder, name), content);
  };
  for (const [name, content] of Object.entries(files)) write(name, content);
  const remove = (name: string) => rmSync(join(folder, name));
  const command = (flags: string[], node: string[] = [], env: Record<string, string> = {}) => {
    const done = spawnSync(process.execPath, [...FLAGS, ...node, CLI, 'import', folder, ws.scope, ws.database, ...flags],
      {encoding: 'utf8', input: '', env: {...process.env, ...env}, timeout: HANG_MS, maxBuffer: 1 << 26});
    assert.ifError(done.error);
    return done;
  };
  const preview = (...flags: string[]) => {
    const done = command(flags);
    assert.equal(done.status, 0, done.stderr);
    return done.stdout;
  };
  const hashOf = (out: string) => {
    const match = /--confirm ([0-9a-f]{16})/.exec(out);
    assert.ok(match, out);
    return match[1];
  };
  const save = (...flags: string[]) => preview(...flags, '--confirm', hashOf(preview(...flags)));
  const query = (sql: string) => {
    if (!existsSync(ws.database)) return [];
    const db = new DatabaseSync(ws.database, {readOnly: true});
    try {
      return db.prepare(sql).all().map(row => ({...row}));
    } finally {
      db.close();
    }
  };
  const records = () => query('SELECT id, source_ref, text FROM records WHERE version=1 ORDER BY source_ref, text') as
    Array<{id: string; source_ref: string; text: string}>;
  const note = (head: string) => {
    const found = records().find(record => record.text.includes(head));
    assert.ok(found, head);
    return found;
  };
  // Everything an import may write.
  const written = () => ['records', 'receipts', 'sources', 'source_revisions', 'source_notes', 'superseded_texts']
    .map(table => query(`SELECT * FROM ${table} ORDER BY rowid`));
  // What the registry keeps beside its revisions.
  const details = () => query("SELECT name FROM sqlite_schema WHERE type='table' AND name LIKE 'source\\_%' ESCAPE '\\'")
    .map(row => query(`SELECT * FROM ${String(row.name)}`));
  const inStore = <T>(use: (store: Store) => T): T => {
    const store = new Store(ws.database);
    try {
      return use(store);
    } finally {
      store.close();
    }
  };
  const history = (id: string) => inStore(store => store.history('one', id)).map(version => [version.state, version.text]);
  const source = (resource: string) => inStore(store => runSources(store, scope, 'show', {domain: 'import:notas', resource})) as
    {current_revision: {revision: number; state: string; reason?: string; content_sha256: string | null};
      notes: Array<{record_id: string}>; earlier_notes: Array<{record_id: string}>};
  const claim = (statement: string, ids: string[], threshold = 1) => inStore(store => (store.execute(scope, 'claim_add',
    {statement, threshold, support: ids.map((record_id, i) => ({record_id, group: `g${i}`})), idempotency_key: statement}) as
    {claim_id: string}).claim_id);
  const status = (claim_id: string) => inStore(store => store.execute(scope, 'claim_view', {claim_id, view: 'status'})) as
    {state: string; conclusion?: string; support: {count: number}};
  return {...ws, folder, write, remove, command, preview, hashOf, save, records, note, written, details, inStore, history, source,
    claim, status};
}

const two = (riego: string, poda: string) => `# Huerto\n\n## Riego\n\n${riego}\n\n## Poda\n\n${poda}\n`;
const RIEGO = 'El limonero se riega los lunes. '.repeat(80).trim();
const PODA = 'La poda se hace en enero. '.repeat(100).trim();
const processed = (out: string) => Number(/Ficheros troceados: (\d+)/.exec(out)?.[1]);

test('C1: a folder that did not change stores nothing, makes no revision and cuts no file', t => {
  const files = Object.fromEntries(Array.from({length: 300}, (_, i) => [`n${i}.md`, `Apunte inventado ${i}.\n`]));
  const ws = setup(t, files);
  assert.equal(processed(ws.save()), 300);
  const before = ws.written();
  const again = ws.preview();
  assert.equal(processed(again), 0, again);
  assert.match(again, /Sin cambios por su huella: 300\./);
  assert.match(again, /Notas sin cambios: 300\./);
  assert.match(again, /No hay nada que guardar/);
  assert.doesNotMatch(again, /--confirm/);
  assert.deepEqual(ws.written(), before);

  for (const i of [3, 150, 299]) ws.write(`n${i}.md`, `Apunte inventado ${i}, corregido.\n`);
  const plan = ws.preview();
  assert.equal(processed(plan), 3, plan);
  assert.equal(processed(ws.save()), 3);
  assert.equal(processed(ws.preview()), 0);
});

test('C2: a chunk that changed replaces the old one, whose text stays as history', t => {
  const ws = setup(t, {'huerto.md': two(RIEGO, PODA), 'llave.md': 'La llave está en el tiesto azul.\n'});
  ws.save();
  ws.write('huerto.md', two(RIEGO, `${PODA} Y en febrero.`));
  ws.write('llave.md', 'La llave está en el tiesto rojo.\n');
  const plan = ws.preview();
  assert.match(plan, /Sustituyen a otro trozo, que queda como historia: 2\b/);
  assert.match(plan, /Trozos a retirar: 0\./);
  assert.match(ws.save(), /Sustituidos.*: 2\./);
  assert.deepEqual(ws.history(ws.note('tiesto rojo').id),
    [['replaced', 'La llave está en el tiesto azul.'], ['current', 'La llave está en el tiesto rojo.']]);
  assert.equal(ws.history(ws.note('febrero').id).length, 2);
  assert.match(ws.preview(), /No hay nada que guardar/);
  // Going back replaces again: a replaced text was not withdrawn.
  ws.write('llave.md', 'La llave está en el tiesto azul.\n');
  ws.save();
  assert.equal(ws.history(ws.note('tiesto azul').id).length, 3);
});

test('C2: a file renamed and later edited keeps the history of its note', t => {
  const ws = setup(t, {'a.md': 'La llave está en el tiesto azul.\n'});
  ws.save();
  ws.remove('a.md');
  ws.write('b.md', 'La llave está en el tiesto azul.\n');
  ws.save();
  ws.write('b.md', 'La llave está en el tiesto rojo.\n');
  ws.save();
  assert.equal(ws.history(ws.note('tiesto rojo').id).length, 2);
});

test('C2: when it is not clear which replaces which, or a chunk is gone, it is retired as before', t => {
  const long = 'Frase de relleno. '.repeat(300).trim();
  const ws = setup(t, {'a.md': `# Diario\n\n## Uno\n\nPrimera.\n\n## Uno\n\nSegunda.\n\n## Largo\n\n${long}\n`,
    'b.md': two(RIEGO, PODA)});
  ws.save();
  ws.write('a.md', `# Diario\n\n## Uno\n\nPrimera bis.\n\n## Uno\n\nSegunda bis.\n\n## Largo\n\n${long}\n`);
  ws.write('b.md', `# Huerto\n\n## Riego\n\n${RIEGO}\n\n## Abono\n\n${PODA.replaceAll('poda', 'mezcla')}\n`);
  const plan = ws.preview();
  assert.match(plan, /Sin correspondencia clara.*: 2\b/);
  assert.match(plan, /Trozos a retirar: 3\./);
  assert.doesNotMatch(plan, /Sustituyen/);
  ws.save();
  assert.deepEqual(ws.written().at(-1), []);
});

test('C3: what rested on a replaced note loses that support, and the summary says how many before the yes', t => {
  const ws = setup(t, {'a.md': 'La caldera se revisa en marzo.\n', 'b.md': 'El técnico viene en marzo.\n',
    'c.md': 'La llave está en el tiesto.\n'});
  ws.save();
  const a = ws.note('caldera').id, b = ws.note('técnico').id;
  const alone = ws.claim('Toca revisión en marzo', [a]);
  const backed = ws.claim('En marzo hay visita', [a, b]);
  const other = ws.claim('Hay llave', [ws.note('llave').id]);
  ws.write('a.md', 'La caldera se revisa en abril.\n');
  const plan = ws.preview();
  assert.match(plan, /Afirmaciones que pierden un apoyo: 2; dejan de darse como conclusión: 1\./);
  assert.equal(ws.status(alone).conclusion, 'Toca revisión en marzo');
  ws.save();
  assert.equal(ws.status(alone).conclusion, undefined);
  assert.equal(ws.status(alone).support.count, 0);
  assert.equal(ws.status(backed).conclusion, 'En marzo hay visita');
  assert.equal(ws.status(backed).support.count, 1);
  assert.equal(ws.status(other).conclusion, 'Hay llave');
});

test('C3: a claim added after the summary voids the yes', t => {
  const ws = setup(t, {'a.md': 'La caldera se revisa en marzo.\n'});
  ws.save();
  ws.write('a.md', 'La caldera se revisa en abril.\n');
  const hash = ws.hashOf(ws.preview());
  ws.claim('Toca revisión en marzo', [ws.note('caldera').id]);
  const before = ws.written();
  assert.equal(ws.command(['--confirm', hash]).status, 1);
  assert.deepEqual(ws.written(), before);
});

test('C4: spaces, line ends, order and names create nothing, and the same text twice is one support', t => {
  const ws = setup(t, {'a.md': '# Caldera\n\nSe revisa en marzo.\n', 'b.md': 'La llave está en el tiesto.\n'});
  ws.save();
  const first = ws.records();
  ws.write('a.md', '# Caldera\r\n\r\n\r\nSe   revisa en marzo.  \r\n');
  ws.remove('b.md');
  ws.write('0-primero/z.md', 'La llave está en el tiesto.\n');
  ws.write('copia.md', 'La llave está en el tiesto.\n');
  const plan = ws.preview();
  assert.match(plan, /Trozos a guardar: 0\. Trozos a retirar: 0\./);
  assert.doesNotMatch(plan, /Sustituyen/);
  ws.save();
  assert.deepEqual(ws.records(), first);
  const keys = ws.source('copia.md').notes;
  assert.deepEqual(keys, ws.source('0-primero/z.md').notes);
  assert.equal(keys.length, 1);
});

test('C5: what was received, rejected, unreadable and left half is said and kept, without content', t => {
  const word = 'tulipan' + '-4417';
  const ws = setup(t, {'bien.md': 'La caldera se revisa en marzo.\n', 'foto.png': Buffer.from([1, 2]),
    'medias.md': `# Casa\n\n## Luz\n\nContador en el portal.\n\n## Wifi\n\nContraseña: ${word}\n`, 'cerrada.md': 'Nota cerrada.\n'});
  ws.save();
  const id = ws.note('Nota cerrada').id;
  const rests = ws.claim('Hay una nota', [id]);
  chmodSync(join(ws.folder, 'cerrada.md'), 0o000);
  t.after(() => { if (existsSync(join(ws.folder, 'cerrada.md'))) chmodSync(join(ws.folder, 'cerrada.md'), 0o600); });
  const plan = ws.preview();
  assert.match(plan, /Recibidos: 1\. Rechazados: 1\. Sin poder leer: 1\. A medias: 1\./);
  assert.match(plan, /cerrada\.md: no se puede leer/);
  assert.match(plan, /Trozos a retirar: 0\./);
  assert.doesNotMatch(plan, /Afirmaciones que pierden/);
  ws.save();
  assert.equal(ws.note('Nota cerrada').id, id);
  assert.equal(ws.status(rests).conclusion, 'Hay una nota');
  const said = (resource: string) => {
    const {state, reason, content_sha256} = ws.source(resource).current_revision;
    return [state, reason ?? null, content_sha256 === null ? null : 'hash'];
  };
  assert.deepEqual(said('bien.md'), ['received', null, 'hash']);
  assert.deepEqual(said('foto.png'), ['rejected', 'not_markdown', null]);
  assert.deepEqual(said('medias.md'), ['partial', 'secret', null]);
  assert.deepEqual(said('cerrada.md'), ['no_access', 'unreadable', null]);
  assert.equal(ws.source('cerrada.md').earlier_notes.length, 1);
  assert.ok(!JSON.stringify(ws.written()).includes(word));
});

test('C5: the note of a file that cannot be read is not replaced by an edit of another file with the same text', t => {
  const ws = setup(t, {'a.md': 'La caldera se revisa en marzo.\n', 'b.md': 'La caldera se revisa en marzo.\n'});
  ws.save();
  const id = ws.note('marzo').id;
  const rests = ws.claim('Toca revisión en marzo', [id]);
  ws.write('a.md', Buffer.from([0, 1]));
  ws.write('b.md', 'La caldera se revisa en abril.\n');
  assert.doesNotMatch(ws.preview(), /Sustituyen|Afirmaciones/);
  ws.save();
  assert.equal(ws.note('marzo').id, id);
  assert.equal(ws.status(rests).conclusion, 'Toca revisión en marzo');
});

test('C6: what was withdrawn does not come back: same file, renamed, an earlier version, or as history', t => {
  const ws = setup(t, {'a.md': 'El código del trastero es el del portal.\n'});
  ws.save();
  ws.write('a.md', 'El código del trastero es el del garaje.\n');
  ws.save();
  const current = ws.note('garaje').id;
  ws.inStore(store => store.execute(scope, 'revoke',
    {record_id: current, expected_version: 1, reason: 'no', idempotency_key: 'fuera'}));
  assert.ok(!JSON.stringify(ws.written()).includes('trastero'));
  assert.deepEqual(ws.history(current).map(([, text]) => text).filter(Boolean), []);
  assert.deepEqual(ws.source('a.md').notes, []);
  assert.deepEqual(ws.source('a.md').earlier_notes, []);
  for (const [file, text] of [['a.md', 'garaje'], ['a.md', 'portal'], ['otro.md', 'portal'], ['otro.md', 'garaje']]) {
    rmSync(ws.folder, {recursive: true});
    ws.write(file, `El código del trastero es el del ${text}.\n`);
    const plan = ws.preview();
    assert.match(plan, /No vuelven: 1\b/, `${file} ${text}`);
    assert.match(plan, /Trozos a guardar: 0\./);
    if (/--confirm/.test(plan)) ws.save();
    assert.deepEqual(ws.records(), []);
    assert.equal(ws.source(file).current_revision.content_sha256, null);
  }
});

// Kills the import at the `CUT`th write transaction: before its COMMIT, or just after it.
const CUTTER = 'data:text/javascript,' + encodeURIComponent(`
  import { DatabaseSync } from 'node:sqlite';
  const [at, when] = process.env.CUT.split(':');
  const exec = DatabaseSync.prototype.exec;
  let writing = false, done = 0;
  DatabaseSync.prototype.exec = function (sql) {
    if (sql === 'BEGIN IMMEDIATE') writing = true;
    const commit = writing && sql === 'COMMIT';
    if (commit) { writing = false; done++; }
    const die = () => { process.kill(process.pid, 'SIGKILL'); Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5000); };
    if (commit && done === Number(at) && when === 'before') die();
    exec.call(this, sql);
    if (commit && done === Number(at) && when === 'after') die();
  };
`);

// Each note in force that came from the folder is linked to the source of its file, and nothing is there twice.
function together(ws: ReturnType<typeof setup>) {
  const [records, , , , links] = ws.written();
  const linked = new Set(links.map(link => link.record_id));
  const live = records.filter(record => record.version === 1);
  for (const record of live) assert.ok(linked.has(record.id), String(record.source_ref));
  assert.equal(new Set(live.map(record => record.text)).size, live.length);
}

test('C7: a cut at each step leaves the memory as before, or the notes with their revision; again finishes', t => {
  const cuts: string[] = [];
  // The open of a database that is there may write before the import does: those transactions are cut too.
  for (let at = 1; ; at++) {
    let reached = false;
    for (const when of ['before', 'after']) {
      const ws = setup(t, {'a.md': 'La llave está en el tiesto azul.\n', 'b.md': 'Nota b.\n'});
      ws.save();
      ws.write('a.md', 'La llave está en el tiesto rojo.\n');
      ws.write('c.md', 'Nota c.\n');
      ws.remove('b.md');
      const hash = ws.hashOf(ws.preview());
      const before = ws.written();
      const done = ws.command(['--confirm', hash], ['--import', CUTTER], {CUT: `${at}:${when}`});
      if (done.signal !== 'SIGKILL') { assert.equal(done.status, 0, done.stderr); continue; }
      reached = true;
      cuts.push(`${at}:${when}`);
      if (JSON.stringify(ws.written()) !== JSON.stringify(before)) together(ws);
      if (/--confirm/.test(ws.preview())) ws.save();
      together(ws);
      // What is served: a cut after the ledger took the retirement leaves the row, which no read gives.
      const served = ws.inStore(store => store.reader(scope).batch({schema_version: 1, steps: [{op: 'list', limit: 10, text: true}]})
        .steps[0]) as {records: Array<{text: string}>};
      assert.deepEqual(served.records.map(record => record.text).sort(), ['La llave está en el tiesto rojo.', 'Nota c.']);
      assert.equal(ws.history(ws.note('rojo').id).length, 2);
      assert.match(ws.preview(), /No hay nada que guardar/);
    }
    if (!reached) break;
  }
  assert.ok(cuts.length >= 2, cuts.join(' '));
});

test('C7: a load of several transactions cut after the first one is finished by running it again', t => {
  const files = Object.fromEntries(Array.from({length: 520}, (_, i) => [`n${i}.md`, `Apunte inventado ${i}.\n`]));
  const ws = setup(t, files);
  ws.save();
  for (let i = 0; i < 520; i++) ws.write(`n${i}.md`, `Apunte inventado ${i}, corregido.\n`);
  const hash = ws.hashOf(ws.preview());
  const done = ws.command(['--confirm', hash], ['--import', CUTTER], {CUT: '1:after'});
  assert.equal(done.signal, 'SIGKILL', done.stderr);
  assert.equal(ws.records().filter(record => record.text.includes('corregido')).length, 500);
  together(ws);
  ws.save();
  assert.equal(ws.records().filter(record => record.text.includes('corregido')).length, 520);
  together(ws);
});

test('C7: at a terminal, a file that changes while the question waits saves nothing', async t => {
  const ws = setup(t, {'a.md': '# Caldera\n\nEn marzo.\n'});
  ws.save();
  ws.write('a.md', '# Caldera\n\nEn abril.\n');
  const before = ws.written();
  let err = '';
  await playing({out: () => {}, err: text => { err += text; },
    ask: async () => { ws.write('a.md', '# Caldera\n\nEn  abril.\n'); return 'sí'; }},
      () => importCommand([ws.folder, ws.scope, ws.database]));
  const code = process.exitCode;
  process.exitCode = 0;
  assert.equal(code, 1);
  assert.match(err, /No se ha guardado nada/);
  assert.deepEqual(ws.written(), before);
});

// A memory with one note that a claim rests on, and a file that is then made impossible to read.
const LLAVE = 'La llave está en el tiesto azul.\n';
function closed(t: TestContext, ws: ReturnType<typeof setup>, name: string) {
  const path = join(ws.folder, name);
  chmodSync(path, 0o000);
  const open = () => { if (existsSync(path)) chmodSync(path, 0o700); };
  t.after(open);
  return open;
}

// What a file that cannot be read gave is neither retired nor replaced, now or at the next import.
function untouched(ws: ReturnType<typeof setup>, id: string, rests: string) {
  for (const round of [1, 2]) {
    const plan = ws.preview();
    assert.match(plan, /Trozos a retirar: 0\./, `${round} ${plan}`);
    assert.doesNotMatch(plan, /Sustituyen|Afirmaciones que pierden|ya no está/, `${round} ${plan}`);
    if (/--confirm/.test(plan)) ws.save();
    assert.equal(ws.note('azul').id, id);
    assert.equal(ws.status(rests).conclusion, 'Hay llave');
  }
}

function withClaim(ws: ReturnType<typeof setup>) {
  ws.save();
  const id = ws.note('azul').id;
  return {id, rests: ws.claim('Hay llave', [id])};
}

test('C5: the note of a renamed file that cannot be read stays, and is there when it can be read again', t => {
  const ws = setup(t, {'a.md': LLAVE});
  const {id, rests} = withClaim(ws);
  ws.remove('a.md');
  ws.write('b.md', LLAVE);
  ws.save();
  const open = closed(t, ws, 'b.md');
  untouched(ws, id, rests);
  open();
  assert.match(ws.preview(), /Trozos a guardar: 0\. Trozos a retirar: 0\./);
});

test('C5: the note of a twin file that cannot be read stays when the other one is edited or removed', t => {
  for (const change of ['edit', 'remove']) {
    const ws = setup(t, {'a.md': LLAVE, 'b.md': LLAVE});
    const {id, rests} = withClaim(ws);
    closed(t, ws, 'b.md');
    if (change === 'edit') ws.write('a.md', 'La llave está en el tiesto rojo.\n');
    else ws.remove('a.md');
    untouched(ws, id, rests);
  }
});

test('C5: the note of a file moved into a folder that cannot be read stays', t => {
  const ws = setup(t, {'a.md': LLAVE});
  const {id, rests} = withClaim(ws);
  ws.remove('a.md');
  ws.write('d/a.md', LLAVE);
  ws.save();
  const open = closed(t, ws, 'd');
  untouched(ws, id, rests);
  open();
});

test('C2: after a rename, the old name taken by another note does not take the history', t => {
  for (const between of [false, true]) {
    const ws = setup(t, {'a.md': LLAVE});
    ws.save();
    ws.remove('a.md');
    ws.write('b.md', LLAVE);
    ws.save();
    ws.write('a.md', 'Receta de lentejas.\n');
    if (between) ws.save();
    ws.write('b.md', 'La llave está en el tiesto rojo.\n');
    const plan = ws.preview();
    assert.match(plan, /Sustituyen a otro trozo, que queda como historia: 1\b/, `${between} ${plan}`);
    assert.doesNotMatch(plan, /sin nada en su lugar/);
    ws.save();
    assert.deepEqual(ws.history(ws.note('rojo').id).map(([, text]) => text),
      ['La llave está en el tiesto azul.', 'La llave está en el tiesto rojo.']);
    assert.equal(ws.history(ws.note('lentejas').id).length, 1);
  }
});

test('C4: spaces near the size of a chunk create and retire nothing', t => {
  const line = 'El limonero se riega los lunes. ';
  const long = line.repeat(124).trim();
  const half = line.repeat(62).trim();
  const ws = setup(t, {'a.md': `# Huerto\n\n## Riego\n\n${long}\n`,
    'b.md': `# Patio\n\n## Riego\n\n### Verano\n\n${half}\n\n### Invierno\n\n${half.slice(0, -100)}\n`});
  ws.save();
  const first = ws.records();
  for (const [name, text] of [['a.md', `# Huerto\n\n## Riego\n\n${long}\n`],
    ['b.md', `# Patio\n\n## Riego\n\n### Verano\n\n${half}\n\n### Invierno\n\n${half.slice(0, -100)}\n`]]) {
    ws.write(name, text.replaceAll('. ', '.  '));
  }
  const plan = ws.preview();
  assert.match(plan, /Trozos a guardar: 0\. Trozos a retirar: 0\./);
  ws.save();
  assert.deepEqual(ws.records(), first);
  // And back again, from whatever the registry was told.
  ws.write('a.md', `# Huerto\n\n## Riego\n\n${long}\n`);
  assert.match(ws.preview(), /Trozos a guardar: 0\. Trozos a retirar: 0\./);
});

test('C6: editing a section does not wait on the earlier text of a section that was corrected and then withdrawn', t => {
  const ws = setup(t, {'huerto.md': two(RIEGO, PODA)});
  ws.save();
  ws.write('huerto.md', two(`${RIEGO} Y los jueves.`, PODA));
  ws.save();
  const id = ws.note('jueves').id;
  ws.inStore(store => store.execute(scope, 'revoke',
    {record_id: id, expected_version: 1, reason: 'no', idempotency_key: 'fuera'}));
  ws.write('huerto.md', two(`${RIEGO} Y los jueves.`, `${PODA} Y en febrero.`));
  const plan = ws.preview();
  assert.doesNotMatch(plan, /Sin guardar por un apartado retirado|AVISO/);
  assert.match(plan, /Trozos a guardar: 1\. Trozos a retirar: 0\./);
  assert.match(plan, /No vuelven: 1\b/);
  ws.save();
  assert.equal(ws.records().length, 1);
  assert.match(ws.records()[0].text, /febrero/);
});

test('C1: files repeated, taken in part or left out are not cut again, and are told as before', t => {
  const word = 'tulipan' + '-4417';
  const files = {'a.md': LLAVE, 'b.md': LLAVE, 'medias.md': `# Casa\n\n## Luz\n\nEn el portal.\n\n## Wifi\n\nContraseña: ${word}\n`,
    'sola.md': `Contraseña: ${word}\n`, 'vacia.md': '\n', 'fuera.md': 'El código es el del portal.\n',
    'huerto.md': two(RIEGO, PODA)};
  const ws = setup(t, files);
  ws.save();
  const revoke = (head: string) => ws.inStore(store => store.execute(scope, 'revoke',
    {record_id: ws.note(head).id, expected_version: 1, reason: 'no', idempotency_key: head}));
  revoke('código');
  revoke('limonero');
  // Reworded after the withdrawal, so that the file is held.
  ws.write('huerto.md', two(`${RIEGO} Y los jueves.`, PODA));
  ws.save();
  const told = (out: string) => out.split('\n').filter(line => !/troceados|^ {0}Copia/.test(line));
  const first = ws.preview();
  assert.equal(processed(first), 0, first);
  assert.match(first, /Sin cambios por su huella: 7\./);
  assert.doesNotMatch(first, /--confirm/);
  for (const shown of [/Repetidos: 1\b/, /medias\.md, línea 9/, /sola\.md, línea 1/, /vacia\.md: está vacía/,
    /fuera\.md: tiene un apartado retirado antes/, /despite-withdrawal 'huerto\.md'/]) assert.match(first, shown);
  assert.deepEqual(told(ws.preview()), told(first));
  // Nothing that is left out leaves its hash in plain.
  const kept = JSON.stringify([ws.written(), ws.details()]);
  for (const name of ['medias.md', 'sola.md', 'fuera.md', 'huerto.md'] as const) {
    assert.ok(!kept.includes(createHash('sha256').update(readFileSync(join(ws.folder, name))).digest('hex')), name);
  }
  assert.ok(!kept.includes(word));
  // The flag still opens a held file, and an edit is still seen.
  assert.equal(processed(ws.preview('--despite-withdrawal', 'huerto.md')), 1);
  ws.write('medias.md', `# Casa\n\n## Luz\n\nEn el rellano.\n\n## Wifi\n\nContraseña: ${word}\n`);
  assert.equal(processed(ws.preview()), 1);
});

// The ledger cannot be counted after the commit of a replacement.
const NO_WATERMARK = 'data:text/javascript,' + encodeURIComponent(`
  import { Store } from '${new URL('../src/store.ts', import.meta.url).href}';
  import { CortexError } from '${new URL('../src/errors.ts', import.meta.url).href}';
  Store.prototype.watermark = () => { throw new CortexError('UNAVAILABLE', 'invented ledger failure'); };
`);

test('C9: a replacement saved without its watermark says so', t => {
  const ws = setup(t, {'a.md': LLAVE});
  ws.save();
  ws.write('a.md', 'La llave está en el tiesto rojo.\n');
  const hash = ws.hashOf(ws.preview());
  const done = ws.command(['--confirm', hash], ['--import', NO_WATERMARK]);
  assert.equal(done.status, 0, done.stderr);
  assert.match(done.stdout, /Guardado: 1 trozos/);
  assert.match(done.stderr, /marca de agua.*invented ledger failure/);
});

test('C2: a section gone from its file is told as retired with nothing in its place', t => {
  // What stays is still long enough to be cut in the same way.
  const ws = setup(t, {'huerto.md': `${two(RIEGO, PODA)}\n## Abono\n\nEn abril.\n`});
  ws.save();
  ws.write('huerto.md', two(RIEGO, PODA));
  const plan = ws.preview();
  assert.match(plan, /Trozos a guardar: 0\. Trozos a retirar: 1\./);
  assert.match(plan, /huerto\.md: se retiran 1 trozos sin nada en su lugar/);
});

test('C1: a file with a secret is not cut again in a memory where nothing was ever withdrawn', t => {
  const word = 'tulipan' + '-4417';
  const ws = setup(t, {'casa.md': `# Casa\n\n## Luz\n\nEn el portal.\n\n## Wifi\n\nContraseña: ${word}\n`});
  ws.save();
  const again = ws.preview();
  assert.equal(processed(again), 0, again);
  assert.match(again, /casa\.md, línea 9/);
  assert.match(again, /A medias: 1\./);
  assert.doesNotMatch(again, /--confirm/);
});

test('C4: a note saved in parts stays when the spaces that made the cut are taken out', t => {
  const line = 'El limonero se riega los lunes. ';
  const spaced = (text: string) => text.replaceAll('. ', '.  ');
  const long = line.repeat(124).trim();
  const half = line.repeat(62).trim();
  const huerto = `# Huerto\n\n## Riego\n\n${long}\n`;
  const patio = `# Patio\n\n## Riego\n\n### Verano\n\n${half}\n\n### Invierno\n\n${half.slice(0, -100)}\n`;
  const ws = setup(t, {'a.md': spaced(huerto), 'b.md': spaced(patio)});
  ws.save();
  const first = ws.records();
  assert.equal(first.length, 4);
  ws.write('a.md', huerto);
  ws.write('b.md', patio);
  assert.match(ws.preview(), /Trozos a guardar: 0\. Trozos a retirar: 0\./);
  ws.save();
  assert.deepEqual(ws.records(), first);
});

// The same words cut in another way. `LINEA` 124 times is one chunk; with two spaces after each full stop, two.
const LINEA = 'El limonero se riega los lunes. ';
const spaced = (text: string) => text.replaceAll('. ', '.  ');
const riego = (lines: number, poda = 'La poda se hace en enero.') => two(LINEA.repeat(lines).trim(), poda);
const spacedRiego = (lines: number, poda?: string) => two(spaced(LINEA.repeat(lines).trim()), poda ?? 'La poda se hace en enero.');
const ids = (notes: Array<{record_id: string}>) => notes.map(note => note.record_id).sort();
const NOTHING = /Trozos a guardar: 0\. Trozos a retirar: 0\./;

test('C4: a copy cut in another way is linked to every note that says its text, and keeps them all', t => {
  for (const together of [true, false]) {
    const ws = setup(t, {'a.md': riego(180)});
    ws.save();
    const first = ws.records();
    assert.equal(first.length, 3);
    if (together) ws.write('a.md', spacedRiego(180));
    ws.write('b.md', spacedRiego(180));
    assert.match(ws.preview(), NOTHING, String(together));
    ws.save();
    assert.deepEqual(ids(ws.source('b.md').notes), first.map(record => record.id).sort(), String(together));
    ws.remove('a.md');
    assert.match(ws.preview(), NOTHING, String(together));
    ws.save();
    assert.deepEqual(ws.records(), first, String(together));
    assert.match(ws.preview(), /No hay nada que guardar/);
  }
});

test('C4: two new files that say the same with another cut are stored once', t => {
  const ws = setup(t, {'a.md': riego(124), 'b.md': spacedRiego(124)});
  const plan = ws.preview();
  assert.match(plan, /Trozos a guardar: 2\. Trozos a retirar: 0\./);
  assert.match(plan, /Repetidos: 1\b/);
  ws.save();
  assert.deepEqual(ids(ws.source('b.md').notes), ids(ws.source('a.md').notes));
  assert.match(ws.preview(), /No hay nada que guardar/);
});

test('C4: a change of spacing already saved is not paid for when the file is renamed', t => {
  for (const [saved, text] of [[true, spacedRiego(124)], [false, spacedRiego(124)],
    [false, riego(180).replaceAll('. ', '.\n')]] as const) {
    const ws = setup(t, {'a.md': riego(text.length > 5000 ? 180 : 124)});
    ws.save();
    const first = ws.records();
    const rests = ws.claim('Se riega los lunes', [first.find(record => record.text.includes('limonero'))!.id]);
    if (saved) {
      ws.write('a.md', text);
      assert.match(ws.preview(), NOTHING);
      ws.save();
    }
    ws.remove('a.md');
    ws.write('b.md', text);
    const plan = ws.preview();
    assert.match(plan, NOTHING, plan);
    assert.doesNotMatch(plan, /ya no está|Afirmaciones que pierden/);
    assert.match(plan, /a\.md → b\.md/);
    ws.save();
    assert.deepEqual(ws.records(), first);
    assert.equal(ws.status(rests).conclusion, 'Se riega los lunes');
    assert.match(ws.preview(), /No hay nada que guardar/);
  }
});

test('C4: a change of spacing already saved is not paid for when another section is edited', t => {
  for (const moved of [false, true]) {
    const ws = setup(t, {'a.md': riego(124)});
    ws.save();
    ws.write('a.md', spacedRiego(124));
    ws.save();
    const id = ws.note('limonero').id;
    const name = moved ? 'b.md' : 'a.md';
    if (moved) ws.remove('a.md');
    ws.write(name, spacedRiego(124, 'La poda se hace en febrero.'));
    const plan = ws.preview();
    assert.match(plan, moved ? /Trozos a guardar: 1\. Trozos a retirar: 1\./ : /Trozos a guardar: 1\. Trozos a retirar: 0\./, plan);
    ws.save();
    assert.equal(ws.note('limonero').id, id);
    assert.equal(ws.history(id).length, 1);
    if (!moved) assert.equal(ws.history(ws.note('febrero').id).length, 2);
  }
});

test('C2: another cut with other words is not taken for the same note', t => {
  const ws = setup(t, {'a.md': riego(180)});
  ws.save();
  ws.write('a.md', spacedRiego(180).replace('lunes', 'jueves'));
  assert.doesNotMatch(ws.preview(), NOTHING);
  ws.save();
  assert.ok(ws.records().some(record => record.text.includes('jueves')));
});

test('C5: a note with the old header of a file that cannot be read is not replaced', t => {
  const ws = setup(t, {'a.md': LLAVE, 'b.md': LLAVE});
  ws.inStore(store => store.execute(scope, 'observe', {source_ref: 'md:notas/a.md', observed_at: '2026-12-25T00:00:00Z',
    text: `# a (a.md)\n\n${LLAVE.trim()}`, idempotency_key: 'old'}));
  const id = ws.note('azul').id;
  const rests = ws.claim('Hay llave', [id]);
  closed(t, ws, 'a.md');
  const plan = ws.preview();
  assert.match(plan, /Trozos a retirar: 0\./, plan);
  assert.doesNotMatch(plan, /cabecera anterior|Afirmaciones que pierden/);
  ws.save();
  assert.equal(ws.records().find(record => record.id === id)?.source_ref, 'md:notas/a.md');
  assert.equal(ws.status(rests).conclusion, 'Hay llave');
});

test('C4: a copy named before the file it copies is a repetition, not a move', t => {
  const ws = setup(t, {'a.md': riego(180)});
  ws.save();
  ws.write('a.md', spacedRiego(180));
  ws.write('0.md', spacedRiego(180));
  const plan = ws.preview();
  assert.match(plan, NOTHING);
  assert.match(plan, /Repetidos: 1\b/);
  assert.doesNotMatch(plan, /Cambian de sitio/);
});

test('C4: a copy with another ending is linked only to the notes that say what it repeats', t => {
  const ws = setup(t, {'a.md': riego(180)});
  ws.save();
  const second = ws.note('parte 2 de 2').id;
  const first = ws.note('parte 1 de 2').id;
  ws.write('a.md', spacedRiego(180));
  ws.write('b.md', spacedRiego(180).replace('lunes.\n\n## Poda', 'jueves.\n\n## Poda'));
  assert.match(ws.preview(), /Trozos a guardar: 1\. Trozos a retirar: 0\./);
  ws.save();
  const linked = ids(ws.source('b.md').notes);
  assert.ok(linked.includes(first));
  assert.ok(!linked.includes(second));
  ws.remove('a.md');
  assert.match(ws.preview(), /Trozos a guardar: 0\. Trozos a retirar: 1\./);
});

test('C2: a note that says under one heading less than is there is not kept for what it says under another', t => {
  const ws = setup(t, {'a.md': '# H\n\n## A\n\nalfa beta.\n\n## B\n\ngamma delta.\n'});
  for (const [key, text] of [['uno', '# H\n\n## A\n\nalfa beta.\n\n## B\n\ngamma'], ['dos', '# H › B\n\ngamma delta.']]) {
    ws.inStore(store => store.execute(scope, 'observe', {source_ref: 'md:notas/a.md',
      observed_at: '2026-12-25T00:00:00Z', text, idempotency_key: key}));
  }
  assert.match(ws.preview(), /Trozos a guardar: 1\./);
});

// The order in which things are said, and the section each one is said in, are part of what a note says.
// `after` has to be saved: it is stored as written, and nothing is left to do.
function savedAnew(t: TestContext, before: string, after: string) {
  const ws = setup(t, {'a.md': before});
  ws.save();
  ws.write('a.md', after);
  const plan = ws.preview();
  assert.doesNotMatch(plan, NOTHING, plan);
  assert.doesNotMatch(plan, /Solo cambian/, plan);
  ws.save();
  assert.match(ws.preview(), /No hay nada que guardar/);
  return ws;
}
const flat = (text: string) => text.replace(/\s+/g, ' ');
const inOrder = (text: string, words: string[]) =>
  assert.deepEqual([...words].sort((a, b) => flat(text).indexOf(a) - flat(text).indexOf(b)), words, text);

test('C2: sections of a short note in another order are saved in the new one', t => {
  const ws = savedAnew(t, '# Casa\n\n## Huerto\n\nRegar.\n\n## Cocina\n\nFregar.\n', '# Casa\n\n## Cocina\n\nFregar.\n\n## Huerto\n\nRegar.\n');
  inOrder(ws.note('Regar').text, ['Cocina', 'Fregar', 'Huerto', 'Regar']);
});

test('C2: a list of headings with no text in another order is saved in the new one', t => {
  const ws = savedAnew(t, '# Turnos\n\n## Ana\n\n## Berto\n\n## Clara\n', '# Turnos\n\n## Clara\n\n## Ana\n\n## Berto\n');
  inOrder(ws.note('Ana').text, ['Clara', 'Ana', 'Berto']);
});

test('C2: text moved between two headings of the same name is saved', t => {
  const day = (first: string, second: string) => `# Semana\n\n## Lunes\n\n${first}\n\n## Martes\n\nBarrer.\n\n## Lunes\n\n${second}\n`;
  const ws = savedAnew(t, day('Regar.', 'Podar.'), '# Semana\n\n## Lunes\n\nRegar.\n\nPodar.\n\n## Martes\n\nBarrer.\n');
  inOrder(ws.note('Barrer').text, ['Regar', 'Podar', 'Barrer']);
});

test('C2: two headings of the same name made into one are saved', t => {
  savedAnew(t, '# Semana\n\n## Lunes\n\nRegar.\n\n## Lunes\n\nPodar.\n', '# Semana\n\n## Lunes\n\nRegar.\n\nPodar.\n');
});

test('C2: two long blocks under one heading in another order are saved in the new one', t => {
  const one = 'Primero se cierra la llave. '.repeat(100).trim(), other = 'Luego se enciende la bomba. '.repeat(100).trim();
  const note = (...blocks: string[]) => `# Pasos\n\n## Arranque\n\n${blocks.join('\n\n')}\n`;
  for (const after of [note(other, one), note(spaced(other), spaced(one))]) {
    const ws = savedAnew(t, note(one, other), after);
    assert.match(ws.note('parte 1 de 2').text, /bomba/);
    assert.match(ws.note('parte 2 de 2').text, /llave/);
  }
});

test('C4: a note with the same sections in another order is not a repetition of another', t => {
  const a = '# Casa\n\n## Huerto\n\nRegar.\n\n## Cocina\n\nFregar.\n', b = '# Casa\n\n## Cocina\n\nFregar.\n\n## Huerto\n\nRegar.\n';
  for (const together of [true, false]) {
    const ws = setup(t, {'a.md': a, ...(together && {'b.md': b})});
    if (!together) { ws.save(); ws.write('b.md', b); }
    const plan = ws.preview();
    assert.match(plan, together ? /Trozos a guardar: 2\./ : /Trozos a guardar: 1\./, plan);
    ws.save();
    assert.equal(ws.records().length, 2, String(together));
    assert.match(ws.preview(), /No hay nada que guardar/);
  }
});

// ", parte N de M" at the end of a title is part of it when the person wrote it, not the label of a split.
const novel = (number: string, body = 'El faro se apaga al amanecer.') => `# Novela${number}\n\n${body}\n`;

test('C2: a part number that the person wrote in a title, and then changed, is saved', t => {
  for (const [before, after] of [[', parte 1 de 3', ', parte 1 de 4'], [', parte 1 de 3', ', parte 2 de 3'],
    [', parte 1 de 3', ''], ['', ', parte 1 de 3']]) {
    const ws = savedAnew(t, novel(before), novel(after));
    assert.equal(ws.records().at(-1)!.text.split('\n')[0], `# Novela${after}`);
  }
});

test('C4: two notes whose titles differ only in a part number the person wrote are both stored', t => {
  const a = novel(', parte 1 de 2'), b = novel(', parte 2 de 2');
  for (const together of [true, false]) {
    const ws = setup(t, {'a.md': a, ...(together && {'b.md': b})});
    if (!together) { ws.save(); ws.write('b.md', b); }
    const plan = ws.preview();
    assert.match(plan, together ? /Trozos a guardar: 2\./ : /Trozos a guardar: 1\./, plan);
    assert.doesNotMatch(plan, /Repetidos/);
    ws.save();
    assert.equal(ws.records().length, 2, String(together));
    assert.match(ws.preview(), /No hay nada que guardar/);
  }
});

test('C4: a title with a part number the person wrote stays through a change of spacing', t => {
  const ws = setup(t, {'a.md': novel(', parte 1 de 3')});
  ws.save();
  ws.write('a.md', novel(', parte 1 de 3', 'El  faro se apaga\nal amanecer.'));
  assert.match(ws.preview(), NOTHING);
  // Also when the spaces make the import cut it, and take them out again.
  const long = (gap: string) => novel(', parte 1 de 3', sentences('bomba', 120).replaceAll('. ', gap));
  for (const [before, after] of [['. ', '.   '], ['.   ', '. ']]) {
    const cut = setup(t, {'a.md': long(before)});
    cut.save();
    assert.equal(cut.records().length, before === '. ' ? 1 : 2);
    cut.write('a.md', long(after));
    const plan = cut.preview();
    assert.match(plan, NOTHING, plan);
  }
});

test('C4: spaces move nothing when a long section is cut inside a block of code with lines that look like headings', t => {
  const prose = 'La copia se hace cada noche en el disco de la sala. '.repeat(48).trim();
  const code = Array.from({length: 30}, (_, i) => `# instalar el paquete ${i}\nsudo apt-get install paquete-de-ejemplo-numero-${i} --yes\n`);
  const note = (text: string) => `# Equipo\n\n## Copias\n\n${text}\n\n\`\`\`sh\n${code.join('\n')}\`\`\`\n`;
  const ws = setup(t, {'a.md': note(prose)});
  ws.save();
  const first = ws.records();
  assert.equal(first.length, 2);
  // The cut falls inside the block.
  assert.equal(ws.note('parte 2 de 2').text.split('```').length, 2);
  for (const text of [prose.replaceAll('. ', '.  '), prose.replaceAll('. ', '.\n')]) {
    ws.write('a.md', note(text));
    const plan = ws.preview();
    assert.match(plan, NOTHING, plan);
  }
  ws.save();
  assert.deepEqual(ws.records(), first);
});

// Two sections that fit whole in one note, or not, by the spaces between their sentences.
const sentences = (word: string, count: number) => `La ${word} se revisa cada semana. `.repeat(count).trim();
function cutOrWhole(t: TestContext, head: string, count: number) {
  const note = (gap: string) => `${head}## A\n\n${sentences('bomba', count).replaceAll('. ', gap)}\n\n## B\n\n` +
    `${sentences('llave', count).replaceAll('. ', gap)}\n`;
  for (const [before, after] of [['. ', '.   '], ['.   ', '. ']]) {
    const ws = setup(t, {'a.md': note(before)});
    ws.save();
    const first = ws.records();
    ws.write('a.md', note(after));
    const plan = ws.preview();
    assert.match(plan, NOTHING, plan);
    assert.equal(first.length === 1, before === '. ', 'the spaces decide the cut');
  }
}

test('C4: spaces move nothing when the front matter of a note has a comment that looks like a heading', t => {
  cutOrWhole(t, '---\ntitle: Casa\n# borrador\n---\n\n', 60);
  cutOrWhole(t, '---\n# borrador\n---\n\n', 60);
});

test('C4: spaces move nothing when a line is too long to be a heading', t => {
  cutOrWhole(t, `# ${'muy largo '.repeat(21)}\n\n`, 58);
});

test('C2: two short notes numbered by the person and then made into one without numbers are saved', t => {
  const one = 'El faro se apaga al amanecer.', two = 'El farero baja al pueblo.';
  const ws = setup(t, {'a.md': novel(', parte 1 de 2', one), 'b.md': novel(', parte 2 de 2', two)});
  ws.save();
  ws.remove('b.md');
  ws.write('a.md', novel('', `${one}\n\n${two}`));
  const plan = ws.preview();
  assert.match(plan, /Trozos a guardar: 1\. Trozos a retirar: 1\./, plan);
});

// Where a note is cut depends on its spacing. The same note read whole and read cut has to say the same: a
// note that fits in one chunk with one space after each sentence, and does not with three.
function sameWholeOrCut(t: TestContext, note: (body: string) => string, count = 122) {
  for (const [before, after] of [['. ', '.   '], ['.   ', '. ']]) {
    const ws = setup(t, {'a.md': note(sentences('casa', count).replaceAll('. ', before))});
    ws.save();
    const first = ws.records();
    assert.equal(first.length === 1, before === '. ', 'the spaces decide the cut');
    ws.write('a.md', note(sentences('casa', count).replaceAll('. ', after)));
    const plan = ws.preview();
    assert.match(plan, NOTHING, `${before === '. ' ? 'more' : 'fewer'} spaces\n${plan}`);
    ws.save();
    assert.deepEqual(ws.records(), first);
  }
}

test('C4: front matter beside a title that the first heading repeats reads the same whole or cut', t => {
  sameWholeOrCut(t, body => `---\ntitle: Casa\ntags: jardin\n---\n# Casa\n\n${body}\n`);
});

test('C4: loose text before the heading that names the note reads the same whole or cut', t => {
  sameWholeOrCut(t, body => `Apunte suelto.\n\n# Casa\n\n${body}\n`);
});

test('C4: a section that repeats the title of the note reads the same whole or cut', t => {
  sameWholeOrCut(t, body => `# Casa\n\nLa valla.\n\n## Casa\n\n${body}\n`);
});

test('C4: a section written before the title of the note reads the same whole or cut', t => {
  sameWholeOrCut(t, body => `## Antes\n\nLa valla.\n\n# Casa\n\n${body}\n`);
});

test('C4: a title heading with nothing under it, at the end of a note, reads the same whole or cut', t => {
  sameWholeOrCut(t, body => `${body}\n\n# Casa\n`, 128);
});

test('C4: spaces inside a heading do not decide whether it is too long to be one', t => {
  const title = 'muy largo '.repeat(19).trim();
  const note = (heading: string) => `# Huerto\n\n## ${heading}\n\n${sentences('casa', 140)}\n`;
  const ws = setup(t, {'a.md': note(title)});
  ws.save();
  ws.write('a.md', note(title.replaceAll(' ', '  ')));
  assert.match(ws.preview(), NOTHING);
});

test('C2: a numbered section that is deleted is not the history of the one added with another number', t => {
  for (const name of [(n: number) => `Obra, parte ${n} de 3`, (n: number) => `Obra ${['uno', 'dos', 'tres'][n - 1]}`]) {
    const section = (n: number, word: string) => `## ${name(n)}\n\n${sentences(word, 80)}\n`;
    const ws = setup(t, {'a.md': `# T\n\n${section(1, 'viga')}\n${section(2, 'teja')}`});
    ws.save();
    ws.write('a.md', `# T\n\n${section(2, 'teja')}\n${section(3, 'zanja')}`);
    const plan = ws.preview();
    assert.match(plan, /Trozos a guardar: 1\. Trozos a retirar: 1\./, plan);
    assert.doesNotMatch(plan, /como historia/);
  }
});

test('C2: two sections that the person numbered keep each its own history when both are edited', t => {
  const note = (end: string) => `# T\n\n## Obra, parte 1 de 3\n\n${sentences('viga', 80)}${end}\n\n` +
    `## Obra, parte 2 de 3\n\n${sentences('teja', 80)}${end}\n`;
  const ws = setup(t, {'a.md': note('')});
  ws.save();
  ws.write('a.md', note(' Y en febrero.'));
  assert.match(ws.preview(), /Trozos a guardar: 2\. Trozos a retirar: 0\.[\s\S]*queda como historia: 2\./);
});

// A record that reads two ways, as a title and as a part, is there once.
test('C2: a section added with the title and the text of a part is saved', t => {
  const note = (gap: string, more = '') => `# T\n\n## N\n\n${sentences('viga', 40).replaceAll('. ', gap)}\n\n` +
    `${sentences('teja', 40).replaceAll('. ', gap)}\n${more}`;
  const ws = setup(t, {'a.md': note(`.${' '.repeat(30)}`)});
  ws.save();
  assert.equal(ws.records().length, 2);
  ws.write('a.md', note('. ', `\n## N, parte 2 de 2\n\n${sentences('teja', 40)}\n`));
  const plan = ws.preview();
  assert.doesNotMatch(plan, NOTHING, plan);
});

// Parts of one split have the same total.
test('C2: two sections numbered by the person with different totals are not the parts of one', t => {
  const viga = sentences('viga', 90), teja = sentences('teja', 90);
  // With «1 de 3» and «2 de 2» the parts add up, so only the check of the total stands between them.
  for (const [first, second] of [['1 de 2', '2 de 3'], ['1 de 3', '2 de 2']]) {
    const ws = setup(t, {'a.md': `# T\n\n## N, parte ${first}\n\n${viga}\n\n## N, parte ${second}\n\n${teja}\n`});
    ws.save();
    ws.write('a.md', `# T\n\n## N\n\n${viga}\n\n${teja}\n`);
    const plan = ws.preview();
    assert.match(plan, /Trozos a guardar: 1\./, `${first} + ${second}: ${plan}`);
  }
});

test('C4: what is stored is read once, however many files have lines that look like headings', async t => {
  const note = (i: number, word: string) => `---\n# campos\n---\n\nApunte ${word} ${i}.\n`;
  const files = (word: string) => Object.fromEntries(Array.from({length: 30}, (_, i) => [`n${i}.md`, note(i, word)]));
  const ws = setup(t, files('inventado'));
  ws.save();
  for (const [name, content] of Object.entries(files('corregido'))) ws.write(name, content);
  let out = '';
  work.records = 0;
  await playing({out: text => { out += text; }, err: text => { out += text; }},
      () => importCommand([ws.folder, ws.scope, ws.database]));
  assert.match(out, /Trozos a guardar: 30\./);
  assert.ok(work.records > 0 && work.records <= 60, `${work.records} readings of 30 stored notes`);
});

test('C5: a note stored with what now looks like a password is not kept for the rest of it', t => {
  const text = '# H\n\nalfa beta.\n\n## B\n\ncontraseña: abc123';
  const ws = setup(t, {'a.md': `${text}\n`});
  ws.inStore(store => store.execute(scope, 'observe', {source_ref: 'md:notas/a.md', observed_at: '2026-12-25T00:00:00Z',
    text, idempotency_key: 'old'}));
  assert.match(ws.preview(), /Trozos a guardar: 1\. Trozos a retirar: 0\.[\s\S]*queda como historia: 1\./);
});

test('C4: a title heading with nothing under it says nothing beside the title of the front matter', t => {
  sameWholeOrCut(t, body => `---\ntitle: Casa\n---\n\n${body}\n\n# Casa\n`, 128);
});

// Two headings with nothing under them and the same header are stored once when the note is cut.
test('C4: a heading with nothing under it written twice does not make spaces move a note', t => {
  sameWholeOrCut(t, body => `# Casa\n\n## Valla\n\n## Techo\n\n${body}\n\n## Valla\n`);
});

// A word longer than a chunk is cut inside: where depends on what comes before it.
test('C4: spaces before a word longer than a chunk move nothing', t => {
  const note = (gap: string) => `# H\n\n${sentences('casa', 31).replaceAll('. ', gap)}\n\n${'a1b2'.repeat(2500)}\n`;
  const ws = setup(t, {'a.md': note('. ')});
  ws.save();
  const first = ws.records();
  ws.write('a.md', note('.   '));
  const plan = ws.preview();
  assert.match(plan, NOTHING, plan);
  ws.save();
  assert.deepEqual(ws.records(), first);
});

// --- Invented notes: what only changes spaces moves nothing, what changes what is said is saved. ---

type Block = {code: boolean; lines: string[][]}; // the words of each sentence, or of each line of code
type Invented = {front: string[][] | undefined; preamble: Block[]; parts: Array<{level: number; title: string[]; blocks: Block[]}>};

// With `repeats`, titles are written twice, with and without text under them, and whole sections are copied.
function invent(seed: number, repeats = false) {
  let state = seed, serial = 0;
  const next = () => {
    state = (state + 0x6d2b79f5) | 0;
    let x = Math.imul(state ^ (state >>> 15), 1 | state);
    x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x;
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  };
  const below = (n: number) => Math.floor(next() * n);
  const often = (share: number) => next() < share;
  const word = () => `w${seed}n${serial++}`;
  const list = <T>(n: number, one: () => T) => Array.from({length: n}, one);
  const sentence = () => list(2 + below(4), word);
  const block = (): Block => often(0.15) ? {code: true, lines: list(1 + below(4), () => [often(0.5) ? '#' : 'run', word()])} :
    {code: false, lines: list(1 + below(5), sentence)};
  const own = often(0.5) ? ['Casa'] : ['Casa', 'verde'];
  const title = () => often(0.3) ? own :
    often(0.3) ? ['Obra', ',', 'parte', String(1 + below(3)), 'de', '3'] : ['Tema', word()];
  const note: Invented = {
    front: often(0.5) ? [
      ...(often(0.5) ? [['title:', ...(often(0.7) ? own : ['Hogar'])]] : []),
      ...(often(0.6) ? [['tags:', word()]] : []),
      ...(often(0.2) ? [['#', word()]] : []),
    ] : undefined,
    preamble: often(0.4) ? list(1 + below(2), block) : [],
    parts: list(below(5), () => ({level: often(0.4) ? 1 : 2 + below(2), title: title(), blocks: list(below(4), block)})),
  };
  if (repeats) {
    const prose = (): Block => ({code: false, lines: list(2 + below(5), sentence)});
    // The title of the note with nothing under it, and written again with text.
    const twice = (blocks: Block[], first: Block[]) =>
      [{level: 1, title: own, blocks: first}, {level: 1, title: own, blocks}];
    if (often(0.3)) {
      // A short note, which spaces alone leave whole or cut.
      note.front = often(0.7) ? undefined : note.front;
      note.preamble = often(0.8) ? [{code: false, lines: [sentence()]}] : [];
      note.parts = twice([{code: false, lines: list(3 + below(5), sentence)}], often(0.8) ? [] : [prose()]);
    } else {
      if (often(0.4)) note.parts.unshift(...twice(list(1 + below(3), prose), often(0.8) ? [] : [prose()]));
      // Two sections that say the same, long enough to be cut.
      const part = {level: 2, title: ['Semana'], blocks: list(1 + below(4), prose)};
      const copy = structuredClone(part);
      if (often(0.15)) copy.blocks = [];
      note.parts.push(part, ...(often(0.3) ? [{level: 2, title: ['Otro'], blocks: [prose()]}] : []), copy);
    }
  }
  if (note.preamble.length === 0 && !note.parts.some(part => part.blocks.length > 0)) note.preamble.push({code: false, lines: [sentence()]});

  // As a file. With `loose`, spaces, tabs and line ends change and no word does.
  const render = (of: Invented, loose: boolean) => {
    const often2 = (share: number) => loose && often(share);
    const spaced = (words: string[], breaks: boolean) => words.reduce((text, item) => item === ',' ? `${text},` :
      text + (text ? often2(0.3) ? breaks && often(0.3) ? '\n' : ' '.repeat(2 + below(6)) : ' ' : '') + item, '');
    const written = (item: Block) => item.code ?
      ['```', ...item.lines.map(line => spaced(line, false)), '```'].join('\n') :
      item.lines.map(line => `${spaced(line, true)}.`).join(often2(0.3) ? '\n' : often2(0.5) ? '   ' : ' ');
    const chunks = [
      ...of.preamble.map(written),
      ...of.parts.flatMap(part => [`${'#'.repeat(part.level)} ${spaced(part.title, false)}`, ...part.blocks.map(written)]),
    ];
    const front = of.front?.length ? `---\n${of.front.map(line => spaced(line, false)).join('\n')}\n---\n\n` : '';
    return front + chunks.map(chunk => chunk + (often2(0.2) ? '  ' : '')).join(often2(0.4) ? '\n\n\n' : '\n\n') + '\n';
  };

  // One change of what is said: another word, a sentence more or less, another order, another number.
  const changed = (): [string, Invented] => {
    const of = structuredClone(note);
    const blocks = [...of.preamble, ...of.parts.flatMap(part => part.blocks)];
    const groups = [of.preamble, ...of.parts.map(part => part.blocks)];
    const swap = <T>(items: T[]) => {
      const i = below(items.length - 1);
      [items[i], items[i + 1]] = [items[i + 1], items[i]];
    };
    const pick = <T>(items: T[]) => items[below(items.length)];
    const numbered = of.parts.filter(part => part.title[0] === 'Obra');
    const several = blocks.filter(item => item.lines.length > 1);
    const together = groups.filter(items => items.length > 1);
    const filled = of.parts.filter(part => part.blocks.length > 0);
    switch (below(8)) {
      case 0: if (several.length > 0) { swap(pick(several).lines); return ['sentences swapped', of]; } break;
      case 1: if (several.length > 0) { const item = pick(several); item.lines.splice(below(item.lines.length), 1); return ['sentence removed', of]; } break;
      case 2: if (together.length > 0) { swap(pick(together)); return ['blocks swapped', of]; } break;
      case 3: if (numbered.length > 0) { const part = pick(numbered); part.title[3] = String(Number(part.title[3]) % 3 + 1); return ['number changed', of]; } break;
      case 4: { const item = pick(blocks); item.lines.push(item.code ? ['run', word()] : sentence()); return ['sentence added', of]; }
      case 5: if (filled.length > 0 && blocks.length > pick(filled).blocks.length) {
        of.parts.splice(of.parts.indexOf(pick(filled)), 1);
        return ['section removed', of];
      } break;
      case 6: if (filled.length > 0) { pick(filled).title = ['Tema', word()]; return ['section retitled', of]; } break;
    }
    const line = pick(pick(blocks).lines);
    line[line.length - 1] = word();
    return ['word changed', of];
  };
  // A sentence more or less in one section.
  const edited = (): Invented => {
    const of = structuredClone(note);
    const groups = [of.preamble, ...of.parts.map(part => part.blocks)].filter(items => items.length > 0);
    const items = groups[below(groups.length)];
    const item = items[below(items.length)];
    if (item.lines.length > 1 && often(0.5)) item.lines.splice(below(item.lines.length), 1);
    else item.lines.splice(often(0.6) ? item.lines.length : below(item.lines.length + 1), 0,
      item.code ? ['run', word()] : sentence());
    return of;
  };
  return {note, render, changed, edited};
}

// A limit of this property, told in the annex: a block moved between two sections with the same title and the
// same headings above, when both are kept as separate notes. The changes made here move nothing between sections.
test('C4: in invented notes, spacing moves nothing and any change of what is said is saved', async t => {
  limits.chunk = 200;
  t.after(() => { limits.chunk = 4000; });
  const first = Number(process.env.INGEST_SEED ?? 1), cases = Number(process.env.INGEST_CASES ?? 150);
  const ws = workspace(t);
  const failures: string[] = [];
  for (let seed = first; seed < first + cases && failures.length < 5; seed++) {
    const {note, render, changed} = invent(seed);
    const folder = join(ws.dir, `n${seed}`), database = join(ws.dir, `d${seed}.sqlite`);
    mkdirSync(folder);
    const run = async (source: string, ...flags: string[]) => {
      writeFileSync(join(folder, 'a.md'), source);
      let out = '';
      await playing({out: text => { out += text; }, err: text => { out += text; }},
      () => importCommand([folder, ws.scope, database, '--name', 'notas', ...flags]));
      return out;
    };
    const original = render(note, false);
    const hash = /--confirm ([0-9a-f]{16})/.exec(await run(original))![1];
    await run(original, '--confirm', hash);
    const loose = render(note, true);
    const spacing = await run(loose);
    if (!NOTHING.test(spacing)) failures.push(`seed ${seed}, spacing:\n${original}----\n${loose}`);
    const [what, other] = changed();
    const content = render(other, false);
    if (NOTHING.test(await run(content))) failures.push(`seed ${seed}, ${what}:\n${original}----\n${content}`);
    rmSync(folder, {recursive: true});
    rmSync(database, {force: true});
  }
  assert.deepEqual(failures, []);
});

// Titles written twice and sections copied. One section is edited and respaced at once, and then only respaced.
// A limit of this property, told in the annex and said by the import that brings it about: a part kept or shared
// with the size it had, beside one that would fit with it. The seeds that fall in it are listed.
test('C4: in invented notes with repeated titles and sections, spacing moves nothing, also after an edit', async t => {
  limits.chunk = 200;
  t.after(() => { limits.chunk = 4000; });
  const first = Number(process.env.INGEST_SEED ?? 1), cases = Number(process.env.INGEST_CASES ?? 300);
  const ws = workspace(t);
  const failures: string[] = [], limited: number[] = [];
  // Beside the first ones, those that a longer run of this test found wrong while the search was written.
  const byDefault = first === 1 && cases === 300;
  const found = [592, 844, 1066, 1074, 1136, 1234, 1476, 1508, 1518, 1546, 1702, 1816, 1912, 1976];
  for (const seed of [...Array.from({length: cases}, (_, i) => first + i), ...(byDefault ? found : [])]) {
    const {note, render, edited} = invent(seed, true);
    const folder = join(ws.dir, `n${seed}`), database = join(ws.dir, `d${seed}.sqlite`);
    mkdirSync(folder);
    const run = async (source: string, ...flags: string[]) => {
      writeFileSync(join(folder, 'a.md'), source);
      let out = '';
      await playing({out: text => { out += text; }, err: text => { out += text; }},
      () => importCommand([folder, ws.scope, database, '--name', 'notas', ...flags]));
      return out;
    };
    // Saves, and tells whether the import said that this may move notes later.
    const save = async (source: string) => {
      const told = await run(source);
      const hash = /--confirm ([0-9a-f]{16})/.exec(told)?.[1];
      if (hash) await run(source, '--confirm', hash);
      return /AVISO: en a\.md hay un apartado/.test(told);
    };
    const original = render(note, seed % 2 === 0);
    let warned = await save(original);
    const loose = render(note, true);
    if (!NOTHING.test(await run(loose))) {
      if (warned) limited.push(seed);
      else failures.push(`seed ${seed}, spacing:\n${original}----\n${loose}`);
    } else {
      const other = edited(), middle = render(other, true);
      warned = await save(middle) || warned;
      const last = render(other, seed % 3 > 0);
      if (NOTHING.test(await run(last))) { /* nothing moves */ }
      else if (warned) limited.push(seed);
      else failures.push(`seed ${seed}, spacing after an edit:\n${original}----\n${middle}----\n${last}`);
    }
    rmSync(folder, {recursive: true});
    rmSync(database, {force: true});
  }
  assert.equal(failures.length, 0, `${failures.length} invented notes of ${byDefault ? cases + found.length : cases}\n${failures.slice(0, 5).join("\n")}`);
  if (byDefault) assert.deepEqual(limited, [27]);
});

test('C4: a title written twice, the first time with nothing under it, reads the same whole or cut', t => {
  sameWholeOrCut(t, body => `Intro.\n\n# A\n\n# A\n\n${body}\n`);
});

// Two sections that say the same are stored once. One is edited as the spaces change, and they change back.
test('C4: after one of two equal sections is edited and respaced, spacing moves nothing', t => {
  const say = (count: number, spaces: number) => sentences('bomba', count).replaceAll('. ', `.${' '.repeat(spaces)}`);
  const note = (first: string, second: string) => `# Casa\n\n## Semana\n\n${first}\n\n## Semana\n\n${second}\n`;
  for (const [count, more, spaces, other] of [[300, -1, 1, 6], [300, -1, 6, 1], [300, 1, 1, 6], [80, 1, 1, 6]]) {
    const ws = setup(t, {'a.md': note(say(count, spaces), say(count, spaces))});
    ws.save();
    ws.write('a.md', note(say(count, other), say(count + more, other)));
    assert.doesNotMatch(ws.preview(), /AVISO: en a\.md hay un apartado/);
    ws.save();
    const kept = ws.records();
    ws.write('a.md', note(say(count, spaces), say(count + more, spaces)));
    const plan = ws.preview();
    assert.match(plan, NOTHING, `${count} sentences, ${more}, ${spaces} and ${other} spaces\n${plan}`);
    ws.save();
    assert.deepEqual(ws.records(), kept);
  }
});

// Equal sections spaced differently are stored cut in two ways, and both say them. After one is edited, spacing
// alone retires neither.
test('C4: what is stored cut in two ways stays through a change of spacing, also after one section is edited', t => {
  const say = (count: number, spaces: number) => sentences('bomba', count).replaceAll('. ', `.${' '.repeat(spaces)}`);
  const note = (first: string, second: string) => `# Casa\n\n## Semana\n\n${first}\n\n## Semana\n\n${second}\n`;
  for (const more of [1, -1, -30]) {
    const ws = setup(t, {'a.md': note(say(150, 1), say(150, 6))});
    ws.save();
    ws.write('a.md', note(say(150, 6), say(150 + more, 6)));
    // A section stored in two ways is not one in pieces of different cuts: nothing is warned about.
    assert.doesNotMatch(ws.preview(), /AVISO: en a\.md hay un apartado/);
    ws.save();
    const kept = ws.records();
    ws.write('a.md', note(say(150, 1), say(150 + more, 1)));
    const plan = ws.preview();
    assert.match(plan, NOTHING, `${more}\n${plan}`);
    ws.save();
    assert.deepEqual(ws.records(), kept);
  }
});

// The second paragraph begins, as it is cut, with the line end of one blank line more.
test('C4: one blank line more or less where a section is cut moves nothing', t => {
  const paragraph = (size: number) => 'a'.repeat(9) + ' bomba'.repeat(1000).slice(0, size - 9);
  const note = (gap: string) => `# Casa\n\n${paragraph(2000)}${gap}${paragraph(1998)}\n`;
  const ws = setup(t, {'a.md': note('\n\n\n')});
  ws.save();
  assert.equal(ws.records().length, 2);
  const first = ws.records();
  ws.write('a.md', note('\n\n'));
  const plan = ws.preview();
  assert.match(plan, NOTHING, plan);
  ws.save();
  assert.deepEqual(ws.records(), first);
});

// The third file repeats the second, which took a chunk from the cut of the first.
test('C4: a copy of a copy is linked to every note that the copy it repeats is linked to', t => {
  const ws = setup(t, {'a.md': riego(180)});
  ws.save();
  const other = (gap: string) => riego(180).replaceAll('. ', gap).replace(/lunes\.(\s+## Poda)/, 'jueves.$1');
  ws.write('a.md', spacedRiego(180));
  ws.write('b.md', other('.  '));
  ws.write('c.md', other('.    '));
  ws.save();
  assert.deepEqual(ids(ws.source('c.md').notes), ids(ws.source('b.md').notes));
});

// The two limits of the annex: what happens today, and that the import that brings it about says so.
const FRAGILE = /AVISO: en (\S+) hay un apartado que queda guardado en partes de cortes distintos/;

test('limit: a part kept with its old size beside a new one can be saved again when spaces change', t => {
  const say = (word: string, count: number, gap = '. ') => sentences(word, count).replaceAll('. ', gap);
  const note = (first: string, second: string) => `# Casa\n\n${first}\n\n${second}\n`;
  const ws = setup(t, {'a.md': note(say('bomba', 78), say('llave', 50))});
  ws.save();
  assert.equal(ws.records().length, 2);
  // Shorter, and with spaces in the first paragraph that still keep the note cut.
  ws.write('a.md', note(say('bomba', 78, '.      '), say('llave', 44)));
  const told = ws.preview();
  assert.match(told, /Trozos a guardar: 1\. Trozos a retirar: 0\./);
  assert.equal(FRAGILE.exec(told)?.[1], 'a.md', told);
  ws.save();
  ws.write('a.md', note(say('bomba', 78), say('llave', 44)));
  assert.match(ws.preview(), /Trozos a guardar: 1\. Trozos a retirar: 2\./);
  // Once: what is saved then stays through further changes of spacing, and nothing of the text is refused.
  ws.save();
  for (const gap of ['.      ', '. ']) {
    ws.write('a.md', note(say('bomba', 78, gap), say('llave', 44)));
    assert.match(ws.preview(), NOTHING);
    ws.save();
  }
});

test('limit: a copy that ends another way, taken in part from notes of another cut, is saved again later', t => {
  const ws = setup(t, {'a.md': riego(180)});
  ws.save();
  ws.write('a.md', spacedRiego(180));
  ws.write('b.md', spacedRiego(180).replace('lunes.\n\n## Poda', 'jueves.\n\n## Poda'));
  const told = ws.preview();
  assert.equal(FRAGILE.exec(told)?.[1], 'b.md', told);
  ws.save();
  ws.write('b.md', riego(180).replace('lunes.\n\n## Poda', 'jueves.\n\n## Poda'));
  const again = ws.preview();
  assert.match(again, /Trozos a guardar: 1\. Trozos a retirar: 0\./);
  assert.match(again, /Sustituyen a otro trozo, que queda como historia: 1\./);
});

// The note of the other file gathers two sections: one of them is taken from it and the other one has a note of its
// own.
test('limit: a file that was equal to another and is edited as spaces change is warned about', t => {
  const say = (word: string, count: number, spaces: number) =>
    sentences(word, count).replaceAll('. ', `.${' '.repeat(spaces)}`);
  for (const [uno, dos] of [[75, 43], [95, 23], [60, 60]]) {
    const note = (more: number, spaces: number) =>
      `# Casa\n\n## Uno\n\n${say('bomba', uno, spaces)}\n\n## Dos\n\n${say('llave', dos + more, spaces)}\n`;
    for (const way of ['both change back', 'only b changes back', 'b is a new copy']) {
      const ws = setup(t, way === 'b is a new copy' ? {'a.md': note(0, 1)} : {'a.md': note(0, 1), 'b.md': note(0, 1)});
      ws.save();
      ws.write('a.md', note(0, 6));
      ws.write('b.md', note(1, 6));
      const told = ws.preview();
      assert.equal(FRAGILE.exec(told)?.[1], 'b.md', `${uno} and ${dos}, ${way}\n${told}`);
      ws.save();
      if (way !== 'only b changes back') ws.write('a.md', note(0, 1));
      ws.write('b.md', note(1, 1));
      assert.match(ws.preview(), /Trozos a guardar: 1\. Trozos a retirar: 1\./, `${uno} and ${dos}, ${way}`);
    }
    // Without a change of spacing beside the edit, nothing is warned about and spaces move nothing.
    const ws = setup(t, {'a.md': note(0, 1), 'b.md': note(0, 1)});
    ws.save();
    ws.write('b.md', note(1, 1));
    assert.doesNotMatch(ws.preview(), FRAGILE);
    ws.save();
    ws.write('a.md', note(0, 6));
    ws.write('b.md', note(1, 6));
    assert.match(ws.preview(), NOTHING);
  }
});

const DOC = (path: string) => readFileSync(new URL(`../docs/${path}`, import.meta.url), 'utf8');

// What the change of spacing of a warned limit retires does not come back, so a later edit of another section can
// leave out one that nobody touched. The guide and the annex promise no more than that.
test('limit: a section nobody touched can be left out after a warned change of spacing, and it is told', t => {
  const say = (word: string, count: number, gap = '. ') => sentences(word, count).replaceAll('. ', gap);
  const note = (first: string, second: string) => `# Casa\n\n${first}\n\n${second}\n`;
  const ws = setup(t, {'a.md': note(say('bomba', 78), say('llave', 50))});
  ws.save();
  ws.write('a.md', note(say('bomba', 78, '.      '), say('llave', 44)));
  assert.match(ws.preview(), FRAGILE);
  ws.save();
  ws.write('a.md', note(say('bomba', 78), say('llave', 44)));
  ws.save();
  ws.write('a.md', note(say('bomba', 79, '.      '), say('llave', 44)));
  assert.match(ws.preview(), /Trozos a guardar: 1\.[^]*No vuelven/);
  ws.save();
  const texts = new Map(ws.records().map(record => [record.id, record.text]));
  assert.ok(ws.source('a.md').notes.every(({record_id}) => !texts.get(record_id)!.includes('llave')));
  for (const path of ['guides/import-notes.md', 'specs/SC-025-A1-incremental-ingestion.md']) {
    assert.doesNotMatch(DOC(path), /No text is lost/, path);
    assert.match(DOC(path), /can leave out of the memory a section that nobody touched/, path);
  }
});

// Two files that say the same at first, then one is edited as the spaces of both change. Whatever a later change of
// spacing moves, the import that brought it about said so.
test('limit: in invented notes in two files, spacing moves nothing that was not warned about', async t => {
  limits.chunk = 200;
  t.after(() => { limits.chunk = 4000; });
  const first = Number(process.env.INGEST_SEED ?? 1), cases = Number(process.env.INGEST_CASES ?? 300);
  const ws = workspace(t);
  const failures: string[] = [];
  // Beside the first ones, one that a longer run found: everything said, and a note that no way of saying it uses.
  const found = first === 1 && cases === 300 ? [3714] : [];
  for (const seed of [...Array.from({length: cases}, (_, i) => first + i), ...found]) {
    if (failures.length >= 5) break;
    const {note, render, edited} = invent(seed, true);
    const folder = join(ws.dir, `n${seed}`), database = join(ws.dir, `d${seed}.sqlite`);
    mkdirSync(folder);
    const run = async (a: string, b: string, ...flags: string[]) => {
      writeFileSync(join(folder, 'a.md'), a);
      writeFileSync(join(folder, 'b.md'), b);
      let out = '';
      await playing({out: text => { out += text; }, err: text => { out += text; }},
      () => importCommand([folder, ws.scope, database, '--name', 'notas', ...flags]));
      return out;
    };
    const save = async (a: string, b: string) => {
      const told = await run(a, b);
      const hash = /--confirm ([0-9a-f]{16})/.exec(told)?.[1];
      if (hash) await run(a, b, '--confirm', hash);
      return /AVISO: en .*hay un apartado/.test(told);
    };
    const original = render(note, false), other = edited();
    let warned = await save(original, original);
    warned = await save(render(note, true), render(other, true)) || warned;
    const last = [render(note, seed % 2 === 0), render(other, seed % 3 === 0)];
    const told = await run(last[0], last[1]);
    if (!NOTHING.test(told) && !warned) failures.push(`seed ${seed}:\n${original}----\n${last.join('----\n')}`);
    rmSync(folder, {recursive: true});
    rmSync(database, {force: true});
  }
  assert.equal(failures.length, 0, `${failures.length} invented notes of ${cases + found.length}\n${failures.join('\n')}`);
});

// Parts of one section that begin with the same words: which one is where is told by its number, not by its length.
function repeatedCut(t: TestContext, unit: string, count: number, gap: string) {
  const spread = (gaps: boolean) => Array.from({length: count},
    (_, i) => gaps && i < count / 2 ? unit.replaceAll(' ', gap) : unit).join(unit.endsWith('.') ? ' ' : '\n');
  for (const [before, after] of [[true, false], [false, true]]) {
    const ws = setup(t, {'a.md': `# Huerto\n\n${spread(before)}\n`});
    ws.save();
    const first = ws.records();
    ws.write('a.md', `# Huerto\n\n${spread(after)}\n`);
    const plan = ws.preview();
    assert.match(plan, NOTHING, `${unit}: ${before ? 'fewer' : 'more'} spaces\n${plan}`);
    ws.save();
    assert.deepEqual(ws.records(), first);
  }
}

test('C4: spaces move nothing in a long note of identical lines, sentences or table rows', t => {
  repeatedCut(t, '- [ ] regar el limonero', 220, '   ');
  repeatedCut(t, 'La casa se revisa cada semana.', 330, '   ');
  repeatedCut(t, '| lunes | nada |', 450, '   ');
});

test('C4: spaces move nothing when a repetitive word longer than a chunk follows other text', async t => {
  limits.chunk = 200;
  t.after(() => { limits.chunk = 4000; });
  const ws = workspace(t);
  const moved: string[] = [];
  for (const [count, length] of [[5, 500], [5, 1000], [10, 250], [10, 700], [10, 2000]]) {
    const note = (gap: string) => `# H\n\n${sentences('casa', count).replaceAll('. ', gap)}\n\n` +
      `${'x'.repeat(length)} ${'x'.repeat(length + 100)}\n`;
    for (const [i, [before, after]] of [['. ', '.      '], ['.      ', '. ']].entries()) {
      const name = `n${count}-${length}-${i}`;
      const folder = join(ws.dir, name), database = join(ws.dir, `${name}.sqlite`);
      mkdirSync(folder);
      const run = async (source: string, ...flags: string[]) => {
        writeFileSync(join(folder, 'a.md'), source);
        let out = '';
        await playing({out: text => { out += text; }, err: text => { out += text; }},
      () => importCommand([folder, ws.scope, database, '--name', 'notas', ...flags]));
        return out;
      };
      const original = note(before);
      await run(original, '--confirm', /--confirm ([0-9a-f]{16})/.exec(await run(original))![1]);
      if (!NOTHING.test(await run(note(after)))) moved.push(name);
    }
  }
  assert.deepEqual(moved, []);
});

// The words of a stored note are put together once, not once for each file that is compared with it.
test('C10: the words of what is stored are joined once, however many files were edited', async t => {
  const note = (i: number, word: string) => `# campos\n\n${`Apunte ${word} ${i}. `.repeat(20)}\n`;
  const files = (word: string) => Object.fromEntries(Array.from({length: 30}, (_, i) => [`n${i}.md`, note(i, word)]));
  const ws = setup(t, files('inventado'));
  ws.save();
  const stored = ws.records().reduce((sum, record) => sum + record.text.split(/\s+/).length, 0);
  for (const [name, content] of Object.entries(files('corregido'))) ws.write(name, content);
  let out = '';
  work.joined = 0;
  await playing({out: text => { out += text; }, err: text => { out += text; }},
      () => importCommand([ws.folder, ws.scope, ws.database]));
  assert.match(out, /Trozos a guardar: 30\./);
  // A stored note is read in two ways at most, and a new one in one.
  assert.ok(work.joined > 0 && work.joined <= 4 * stored, `${work.joined} words joined of ${stored} stored`);
});

// The invented notes above never say the same twice. These say little else.
test('C4: in invented notes full of repeated text, spacing moves nothing and one line more or less is saved', async t => {
  limits.chunk = 200;
  t.after(() => { limits.chunk = 4000; });
  const ws = workspace(t);
  const failures: string[] = [];
  const units = ['La casa se revisa.', '- [ ] regar', '| lunes | nada |', 'La casa se revisa cada semana.'];
  for (let seed = 1; seed <= 150 && failures.length < 5; seed++) {
    let state = seed;
    const next = () => {
      state = (state + 0x6d2b79f5) | 0;
      let x = Math.imul(state ^ (state >>> 15), 1 | state);
      x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x;
      return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
    };
    const below = (n: number) => Math.floor(next() * n);
    const unit = units[below(units.length)];
    // A block is a word longer than a chunk, or lines that are nearly all the same one.
    const block = (): string | string[] => next() < 0.2 ? 'x'.repeat(100 + below(900)) :
      Array.from({length: 1 + below(30)}, () => next() < 0.8 ? unit : units[below(units.length)]);
    const parts = Array.from({length: 1 + below(3)}, () => ({title: ['A', 'B', 'H'][below(3)], level: 1 + below(3),
      blocks: Array.from({length: 1 + below(3)}, block)}));
    const render = (of: typeof parts, loose: boolean) => '# H\n\n' + of.map(part => `${'#'.repeat(part.level)} ` +
      `${part.title}\n\n` + part.blocks.map(lines => typeof lines === 'string' ? lines :
        lines.map(line => loose && next() < 0.5 ? line.replaceAll(' ', '    ') : line)
          .join(loose && next() < 0.3 ? '\n' : ' ')).join('\n\n')).join('\n\n') + '\n';
    const folder = join(ws.dir, `n${seed}`), database = join(ws.dir, `d${seed}.sqlite`);
    mkdirSync(folder);
    const run = async (source: string, ...flags: string[]) => {
      writeFileSync(join(folder, 'a.md'), source);
      let out = '';
      await playing({out: text => { out += text; }, err: text => { out += text; }},
      () => importCommand([folder, ws.scope, database, '--name', 'notas', ...flags]));
      return out;
    };
    const original = render(parts, next() < 0.5);
    await run(original, '--confirm', /--confirm ([0-9a-f]{16})/.exec(await run(original))![1]);
    const loose = render(parts, next() < 0.7);
    if (!NOTHING.test(await run(loose))) failures.push(`seed ${seed}, spacing:\n${original}----\n${loose}`);
    const changed = structuredClone(parts);
    const lists = changed.flatMap(part => part.blocks).filter(lines => Array.isArray(lines));
    if (lists.length > 0) {
      const lines = lists[below(lists.length)];
      if (next() < 0.5 || lines.length === 1) lines.push(unit);
      else lines.pop();
      const content = render(changed, false);
      if (NOTHING.test(await run(content))) failures.push(`seed ${seed}, content:\n${original}----\n${content}`);
    }
    rmSync(folder, {recursive: true});
    rmSync(database, {force: true});
  }
  assert.deepEqual(failures, []);
});

// A record says one section. Another section under the same heading cannot take it again as a piece of its own.
test('C2: a line added to a section that another section under the same heading says alone is saved', t => {
  const alone = '## B\n\nLa valla está rota.';
  for (const shortFirst of [true, false]) {
    const note = (more = '') => {
      const long = `## B\n\n${sentences('bomba', 100)}${more}`;
      const two = shortFirst ? [alone, long] : [long, alone];
      return `# Casa\n\n${two.join('\n\n')}\n\n## C\n\n${sentences('llave', 100)}\n`;
    };
    const ws = setup(t, {'a.md': note()});
    ws.save();
    assert.equal(ws.records().length, 3);
    ws.write('a.md', note('\n\nLa valla está rota.'));
    const plan = ws.preview();
    assert.doesNotMatch(plan, NOTHING, plan);
  }
});

test('C4: spaces move nothing when two long sections under one heading say the same, however each was spaced', t => {
  const note = (first: string, second: string) => `# Casa\n\n## B\n\n${sentences('bomba', 200).replaceAll('. ', first)}` +
    `\n\n## B\n\n${sentences('bomba', 200).replaceAll('. ', second)}\n`;
  for (const [before, after] of [[['. ', '. '], ['.   ', '.   ']], [['.   ', '. '], ['. ', '. ']],
    [['. ', '.   '], ['. ', '. ']]]) {
    const ws = setup(t, {'a.md': note(before[0], before[1])});
    ws.save();
    const first = ws.records();
    ws.write('a.md', note(after[0], after[1]));
    const plan = ws.preview();
    assert.match(plan, NOTHING, `${JSON.stringify([before, after])}\n${plan}`);
    ws.save();
    assert.deepEqual(ws.records(), first);
  }
});

// A stored note with a word that a file does not have cannot be in it.
test('C10: a stored note is not tried in a file that lacks one of its words', async t => {
  const note = (i: number, word: string) => `# campos\n\n${`Apunte ${word} ${i}. `.repeat(20)}\n`;
  const files = (word: string) => Object.fromEntries(Array.from({length: 30}, (_, i) => [`n${i}.md`, note(i, word)]));
  const ws = setup(t, files('inventado'));
  ws.save();
  for (const [name, content] of Object.entries(files('corregido'))) ws.write(name, content);
  let out = '';
  work.tried = 0;
  await playing({out: text => { out += text; }, err: text => { out += text; }},
      () => importCommand([ws.folder, ws.scope, ws.database]));
  assert.match(out, /Trozos a guardar: 30\./);
  assert.equal(work.tried, 0, `${work.tried} places tried for notes that are in no file`);
});

// Notes made from one template begin alike. Renamed, each is looked for in all of them, and the longest part that
// fits is the one of the other note.
test('C4: spaces move nothing in two renamed notes that begin with the same words', t => {
  const say = (word: string, count: number, gap = '. ') => sentences(word, count).replaceAll('. ', gap);
  const one = (gap: string) => `# Diario\n\n${say('bomba', 45, gap)}\n\n${say('llave', 72, gap)}\n`;
  const other = `# Diario\n\n${say('bomba', 45, '.      ')}\n\n${say('llave', 40, '.      ')}\n\n${say('teja', 100)}\n`;
  const ws = setup(t, {'a.md': one('.      '), 'b.md': other});
  ws.save();
  assert.equal(ws.records().length, 4);
  assert.ok(one('. ').length < limits.chunk, 'one space after each sentence, and the note is whole');
  ws.remove('a.md');
  ws.remove('b.md');
  ws.write('c.md', one('. '));
  ws.write('d.md', other);
  const plan = ws.preview();
  assert.match(plan, NOTHING, plan);
});

// A note that replaces another is asked for the withdrawn texts inside it too (SC-008 annex A6), and an import replaces.
test('withdrawn inside: a chunk that takes in one that an earlier import retired is saved, and the summary says it', t => {
  const say = (word: string, count: number, gap = '. ') => sentences(word, count).replaceAll('. ', gap);
  const note = (first: string, second: string) => `# Casa\n\n${first}\n\n${second}\n`;
  const ws = setup(t, {'a.md': note(say('bomba', 78), say('llave', 50))});
  ws.save();
  ws.write('a.md', note(say('bomba', 78, '.      '), say('llave', 44)));
  ws.save();
  ws.write('a.md', note(say('bomba', 78), say('llave', 44)));
  ws.save();
  ws.write('a.md', note(say('bomba', 79, '.      '), say('llave', 44)));
  assert.match(ws.preview(), /Vuelve dentro de otro trozo[^]*a\.md/);
  ws.save();
  assert.match(ws.preview(), /No hay nada que guardar/);
});

test('withdrawn inside: what the person withdrew in another note does not come in within a chunk that replaces, until they say so', t => {
  const ws = setup(t, {'a.md': '# Casa\n\nla bomba inventada gotea\n'});
  ws.save();
  const PRIVATE = 'la zarzaparrilla cobalto inventada';
  const other = ws.inStore(store => store.execute(scope, 'observe', {source_ref: 'nota', observed_at: '2026-01-01T00:00:00Z', text: PRIVATE,
    idempotency_key: 'p'}) as {record_id: string});
  ws.inStore(store => store.execute(scope, 'revoke', {record_id: other.record_id, expected_version: 1, reason: 'inventado', idempotency_key: 'r'}));
  ws.write('a.md', `# Casa\n\nla bomba inventada gotea; ${PRIVATE}; se cambia en mayo\n`);
  const plan = ws.preview();
  assert.match(plan, /Sin guardar por un apartado retirado: 1\n[^\n]*--despite-withdrawal '?a\.md/);
  assert.doesNotMatch(plan, /zarzaparrilla/);
  assert.match(plan, /Trozos a guardar: 0\. Trozos a retirar: 0\./);
  ws.save('--despite-withdrawal', 'a.md');
  assert.equal(ws.records().filter(record => record.text?.includes(PRIVATE)).length, 1);
});
