// `cortex import <folder>`: a folder of Markdown notes, previewed and saved only after an explicit yes
// (docs/specs/SC-010-A1-folder-import.md). Invented notes, offline.
import { HANG_MS } from './support/hang.ts';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test, type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import { parseBatch, runBatch } from '../src/batch.ts';
import { importCommand } from '../src/import.ts';
import { Store } from '../src/store.ts';
import { workspace } from './support/batch.ts';
import { playing } from './support/terminal.ts';

const CLI = fileURLToPath(new URL('../src/cli.ts', import.meta.url));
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
  const run = (...flags: string[]) => {
    const done = spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', '--experimental-strip-types',
      CLI, 'import', folder, ws.scope, ws.database, ...flags], {encoding: 'utf8', input: '', timeout: HANG_MS});
    assert.ifError(done.error);
    return {status: done.status, stdout: done.stdout, stderr: done.stderr};
  };
  const preview = (...flags: string[]) => {
    const done = run(...flags);
    assert.equal(done.status, 0, done.stderr);
    return done.stdout;
  };
  // The hash the preview asks to be repeated.
  const hashOf = (out: string) => {
    const match = /--confirm ([0-9a-f]{16})/.exec(out);
    assert.ok(match, out);
    return match[1];
  };
  const save = (...flags: string[]) => preview(...flags, '--confirm', hashOf(preview(...flags)));
  const records = () => {
    if (!existsSync(ws.database)) return [];
    const db = new DatabaseSync(ws.database, {readOnly: true});
    try {
      return db.prepare('SELECT id, source_ref, text FROM records WHERE version=1 ORDER BY source_ref, text').all()
        .map(row => ({id: String(row.id), source_ref: String(row.source_ref), text: String(row.text)}));
    } finally {
      db.close();
    }
  };
  return {...ws, folder, write, run, preview, hashOf, save, records};
}

const long = (title: string, sections: string[]) =>
  `# ${title}\n\n` + sections.map(name => `## ${name}\n\n${`Texto del apartado ${name}. `.repeat(80)}\n`).join('\n');

test('C1: the preview counts what enters, what is split and what is skipped, and stores nothing', t => {
  const ws = setup(t, {
    'con-cabecera.md': '---\ntitle: Caldera\ntags: [casa]\n---\nLa revisión es en marzo.\n',
    'sin-cabecera.md': 'Las botas tienen dos años de garantía.\n',
    'larga.md': long('Huerto', ['Riego', 'Poda', 'Abono']),
    'vacia.md': '\n\n',
    'foto.png': Buffer.from([0x89, 0, 1, 2]),
  });
  const out = ws.preview();
  assert.match(out, /NADA SE HA GUARDADO/);
  assert.match(out, /Notas que entran: 3\b/);
  assert.match(out, /Se parten: 1\b/);
  assert.match(out, /larga\.md: 3 trozos/);
  assert.match(out, /Saltadas: 2\b/);
  assert.match(out, /vacia\.md: está vacía/);
  assert.match(out, /foto\.png: no es Markdown/);
  assert.equal(existsSync(ws.database), false);
  ws.hashOf(out);
});

test('C1: only the hash of what was shown saves', t => {
  const ws = setup(t, {'a.md': 'La llave está en el tiesto azul.\n'});
  const hash = ws.hashOf(ws.preview());
  const wrong = ws.run('--confirm', '0000000000000000');
  assert.equal(wrong.status, 1);
  assert.match(wrong.stderr, /no coincide/);
  assert.equal(ws.records().length, 0);
  // The folder changed after the preview: the yes was for something else.
  ws.write('b.md', 'Otra nota.\n');
  const stale = ws.run('--confirm', hash);
  assert.equal(stale.status, 1);
  assert.equal(ws.records().length, 0);
  assert.match(ws.save(), /Guardado: 2 trozos nuevos/);
  assert.equal(ws.records().length, 2);
});

test('C1: at a terminal it asks, and only "sí" saves', async t => {
  const ws = setup(t, {'a.md': 'La llave está en el tiesto azul.\n'});
  const ask = async (answer: string) => {
    let out = '';
    await playing({out: text => { out += text; }, err: () => {}, ask: async () => answer},
      () => importCommand([ws.folder, ws.scope, ws.database]));
    return out;
  };
  assert.match(await ask(''), /No se ha guardado nada/);
  assert.match(await ask('no'), /No se ha guardado nada/);
  assert.equal(existsSync(ws.database), false);
  assert.match(await ask('sí'), /Guardado: 1 trozos? nuevos?/);
  assert.equal(ws.records().length, 1);
});

// The yes is for what was shown: what changes while the question waits is not covered by it.
for (const [what, change] of [
  ['the folder', (ws: ReturnType<typeof setup>) => ws.write('a.md', 'La llave está en el tiesto rojo.\n')],
  ['the memory', (ws: ReturnType<typeof setup>) => {
    const store = new Store(ws.database);
    try {
      store.execute(scope, 'observe', {idempotency_key: 'otra', source_ref: 'chat', observed_at: '2026-01-01T00:00:00Z',
        text: 'El contador está en el portal.'});
    } finally {
      store.close();
    }
  }],
] as const) {
  test(`C1: at a terminal, nothing is saved if ${what} changes before the yes`, async t => {
    const ws = setup(t, {'a.md': 'La llave está en el tiesto azul.\n'});
    let out = '', err = '';
    await playing({out: text => { out += text; }, err: text => { err += text; },
      ask: async () => { change(ws); return 'sí'; }},
      () => importCommand([ws.folder, ws.scope, ws.database]));
    const code = process.exitCode;
    process.exitCode = 0;
    assert.equal(code, 1);
    assert.match(err, /No se ha guardado nada/);
    assert.doesNotMatch(out, /Guardado:/);
    assert.equal(ws.records().filter(record => record.source_ref.startsWith('md:')).length, 0);
  });
}

test('C2: a long note is split by headings; each chunk names file and title, and no line is lost', t => {
  const huge = Array.from({length: 300}, (_, i) => `Línea número ${i} del registro sin apartados.`).join('\n');
  const oneLine = 'palabra '.repeat(3000).trim();
  const source = [long('Huerto', ['Riego', 'Poda']), '## Registro', '', huge, '', '```', '## esto no es un título', '```',
    '', '### Detalle', '', oneLine, '', '## Sin nada debajo', ''].join('\n');
  const ws = setup(t, {'sub/huerto.md': source});
  ws.save();
  const chunks = ws.records();
  assert.ok(chunks.length > 4);
  for (const chunk of chunks) {
    assert.equal(chunk.source_ref, 'md:notas/sub/huerto.md');
    assert.match(chunk.text.split('\n')[0], /^# Huerto/);
    assert.ok(!chunk.text.includes('huerto.md'), chunk.text.split('\n')[0]);
    assert.ok(Buffer.byteLength(chunk.text) <= 6000, String(Buffer.byteLength(chunk.text)));
  }
  assert.ok(chunks.some(chunk => chunk.text.startsWith('# Huerto › Riego\n')));
  assert.ok(chunks.some(chunk => chunk.text.startsWith('# Huerto › Registro › Detalle, parte 1 de ')));
  assert.ok(chunks.some(chunk => chunk.text.includes('Sin nada debajo')));
  assert.ok(!chunks.some(chunk => chunk.text.startsWith('# Huerto › esto no es')));
  const stored = chunks.map(chunk => chunk.text).join('\n').replace(/\s+/g, ' ');
  for (const word of source.replace(/^#+ /gm, '').split(/\s+/).filter(Boolean)) assert.ok(stored.includes(word), word);
  assert.equal(stored.split('palabra').length - 1, 3000);
  for (let i = 0; i < 300; i++) assert.ok(stored.includes(`número ${i} del`), String(i));
});

test('C3: again adds nothing; a changed file is replaced and a missing one retired, only after a yes', t => {
  const ws = setup(t, {'huerto.md': long('Huerto', ['Riego', 'Poda']), 'llave.md': 'La llave está en el tiesto.\n'});
  ws.save();
  const first = ws.records();
  const again = ws.preview();
  assert.match(again, /No hay nada que guardar/);
  assert.doesNotMatch(again, /--confirm/);
  assert.deepEqual(ws.records(), first);

  ws.write('huerto.md', long('Huerto', ['Riego', 'Poda']).replace('apartado Poda.', 'apartado Poda, en enero.'));
  rmSync(join(ws.folder, 'llave.md'));
  const plan = ws.preview();
  assert.match(plan, /Cambiadas: 1\b/);
  assert.match(plan, /Desaparecidas: 1\b/);
  assert.match(plan, /llave\.md/);
  assert.deepEqual(ws.records(), first);
  assert.match(ws.save(), /Guardado: 1 trozos? nuevos?, 1 retirados/);
  const after = ws.records();
  assert.equal(after.length, 2);
  assert.ok(after.some(record => record.text.includes('en enero')));
  // The untouched section keeps its identifier.
  const riego = (list: typeof after) => list.find(record => record.text.startsWith('# Huerto › Riego'))!.id;
  assert.equal(riego(after), riego(first));
  assert.match(ws.preview(), /No hay nada que guardar/);
});

test('C3: --keep-missing retires nothing of the files that are gone', t => {
  const ws = setup(t, {'a.md': 'Nota a.\n', 'b.md': 'Nota b.\n'});
  ws.save();
  rmSync(join(ws.folder, 'b.md'));
  assert.match(ws.preview('--keep-missing'), /No hay nada que guardar/);
  assert.equal(ws.records().length, 2);
});

test('C3: a file that can no longer be read keeps its chunks, and another folder is not touched', t => {
  const ws = setup(t, {'a.md': 'Nota a.\n'});
  ws.save();
  ws.write('a.md', Buffer.from([0, 1, 2]));
  assert.match(ws.preview(), /No hay nada que guardar/);
  assert.equal(ws.records().length, 1);
  ws.write('a.md', 'Nota de otra carpeta.\n');
  const out = ws.preview('--name', 'otra');
  assert.doesNotMatch(out, /Desaparecidas: [1-9]/);
  ws.save('--name', 'otra');
  assert.equal(ws.records().length, 2);
});

test('C3: what the person withdrew does not come back', t => {
  const ws = setup(t, {'a.md': 'El código del trastero cambió en mayo.\n', 'b.md': 'Nota b.\n'});
  ws.save();
  const gone = ws.records().find(record => record.source_ref.endsWith('/a.md'))!;
  ws.ok('revoke', {record_id: gone.id, expected_version: 1, reason: 'no', idempotency_key: 'r1'});
  const out = ws.preview();
  assert.match(out, /a\.md.*retirado antes/);
  assert.match(out, /No hay nada que guardar/);
  assert.equal(ws.records().length, 1);
});

// --- The file name is not part of the text: it lives in `source_ref` only. ---

const BOILER = 'La revisión de la caldera es en marzo.';
const BOOTS = 'Las botas tienen dos años de garantía.';
// What the first version of the importer stored: the file name closed the header line.
const before = (ws: ReturnType<typeof setup>, file: string, title: string, body: string) =>
  ws.ok('observe', {source_ref: `md:notas/${file}`, observed_at: '2026-12-25T00:00:00Z',
    text: `# ${title} (${file})\n\n${body}`, idempotency_key: `old:${file}`});
const revoke = (ws: ReturnType<typeof setup>, id: string) =>
  ws.ok('revoke', {record_id: id, expected_version: 1, reason: 'no', idempotency_key: `r:${id}`});

test('a withdrawn section does not come back when its file is renamed or moved', t => {
  const ws = setup(t, {'casa.md': `# Caldera\n\n${BOILER}\n`, 'botas.md': `${BOOTS}\n`});
  ws.save();
  for (const record of ws.records()) {
    assert.ok(!/casa|botas\.md/.test(record.text), record.text);
    revoke(ws, record.id);
  }
  rmSync(join(ws.folder, 'casa.md'));
  rmSync(join(ws.folder, 'botas.md'));
  ws.write('otro-nombre.md', `# Caldera\n\n${BOILER}\n`);
  ws.write('sub/botas-viejas.md', `${BOOTS}\n`);
  const out = ws.preview();
  assert.match(out, /No vuelven: 2\b/);
  assert.match(out, /No hay nada que guardar/);
  assert.equal(ws.records().length, 0);
});

test('what was imported with the old header is replaced after a yes, leaving one copy', t => {
  const ws = setup(t, {'a.md': `# Caldera\n\n${BOILER}\n`, 'b.md': `${BOOTS}\n`});
  before(ws, 'a.md', 'Caldera', BOILER);
  before(ws, 'b.md', 'b', BOOTS);
  const plan = ws.preview();
  assert.match(plan, /Trozos a guardar: 2\. Trozos a retirar: 2\./);
  assert.match(plan, /cabecera anterior/);
  assert.equal(ws.records().length, 2);
  ws.save();
  assert.deepEqual(ws.records().map(record => record.text), [`# Caldera\n\n${BOILER}`, BOOTS]);
  assert.match(ws.preview(), /No hay nada que guardar/);
});

test('what was withdrawn with the old header does not come back, under the same name or another', t => {
  const ws = setup(t, {'a.md': `# Caldera\n\n${BOILER}\n`, 'b.md': `${BOOTS}\n`});
  for (const id of [before(ws, 'a.md', 'Caldera', BOILER), before(ws, 'b.md', 'b', BOOTS)]) {
    revoke(ws, (id as {record_id: string}).record_id);
  }
  const same = ws.preview();
  assert.match(same, /No vuelven: 2\b/);
  assert.match(same, /No hay nada que guardar/);
  rmSync(join(ws.folder, 'b.md'));
  ws.write('sub/c.md', `${BOOTS}\n`);
  const renamed = ws.preview();
  assert.match(renamed, /No vuelven: 2\b/);
  assert.match(renamed, /No hay nada que guardar/);
});

test('renaming a file is counted as a change of place and uses no new records', t => {
  const ws = setup(t, {'huerto.md': long('Huerto', ['Riego', 'Poda'])});
  ws.save();
  const first = ws.records();
  rmSync(join(ws.folder, 'huerto.md'));
  ws.write('sub/jardin.md', long('Huerto', ['Riego', 'Poda']));
  const out = ws.preview();
  assert.match(out, /Cambian de sitio: 1\b/);
  assert.match(out, /huerto\.md → sub\/jardin\.md: 2 trozos; 0 registros nuevos/);
  assert.match(out, /No hay nada que guardar/);
  assert.doesNotMatch(out, /Desaparecidas/);
  assert.deepEqual(ws.records(), first);
});

test('renaming a file imported with the old header says how many records it uses', t => {
  const ws = setup(t, {'nuevo.md': `# Caldera\n\n${BOILER}\n`});
  before(ws, 'viejo.md', 'Caldera', BOILER);
  const out = ws.preview('--keep-missing');
  assert.match(out, /Cambian de sitio: 1\b/);
  assert.match(out, /viejo\.md → nuevo\.md: 1 trozos se guardan de nuevo y se retiran 1 .*1 registros más/);
  ws.save('--keep-missing');
  assert.deepEqual(ws.records().map(record => record.text), [`# Caldera\n\n${BOILER}`]);
});

test('the same note in two files is stored once, and importing again proposes nothing', t => {
  const ws = setup(t, {'a.md': `# Caldera\n\n${BOILER}\n`, 'b.md': `# Caldera\n\n${BOILER}\n`});
  assert.match(ws.save(), /Guardado: 1 trozos nuevos/);
  const again = ws.preview();
  assert.match(again, /Repetidos: 1\b/);
  assert.match(again, /No hay nada que guardar/);
  // Retiring one of the two copies would mark the text the other one still holds.
  rmSync(join(ws.folder, 'a.md'));
  assert.match(ws.preview(), /No hay nada que guardar/);
  assert.equal(ws.records().length, 1);
});

test('a change of spaces or capitals alone replaces nothing', t => {
  const ws = setup(t, {'a.md': `# Caldera\n\n${BOILER}\n`});
  ws.save();
  ws.write('a.md', `# Caldera\n\n${BOILER.toUpperCase().replace(' ', '  ')}\n`);
  assert.match(ws.preview(), /No hay nada que guardar/);
});

test('C4: links, hidden and binary files stay out, and what looks like a secret is never saved or printed', t => {
  // Built here so that the repository holds nothing that looks like a credential.
  const token = 'ghp' + '_' + 'Z9'.repeat(18);
  const word = 'tulipan' + '-4417';
  const ws = setup(t, {
    '.oculta.md': 'OCULTA\n', '.config/x.md': 'OCULTA\n',
    'raro.md': Buffer.from([0xff, 0xfe, 0x41]),
    'claves.md': `# Accesos\n\n## Wifi\n\nContraseña: ${word}\n\n## Router\n\nEstá debajo de la tele.\n`,
    'token.md': `Para el repo uso ${token} desde abril.\n`,
    'frase.md': `La clave del trastero es ${word}\n`,
    'pregunta.md': 'La contraseña es cosa de Ana, pregúntale.\n',
  });
  writeFileSync(join(ws.dir, 'fuera.md'), 'FUERA\n');
  mkdirSync(join(ws.dir, 'fuera'));
  writeFileSync(join(ws.dir, 'fuera', 'y.md'), 'FUERA\n');
  symlinkSync(join(ws.dir, 'fuera.md'), join(ws.folder, 'enlace.md'));
  symlinkSync(join(ws.dir, 'fuera'), join(ws.folder, 'enlace-dir'));
  const plan = ws.preview();
  const saved = ws.save();
  for (const out of [plan, saved]) assert.ok(!out.includes(word) && !out.includes(token), out);
  assert.match(plan, /claves\.md, línea 5/);
  assert.match(plan, /token\.md, línea 1/);
  assert.match(plan, /frase\.md, línea 1/);
  assert.match(plan, /enlace\.md: es un enlace/);
  assert.match(plan, /enlace-dir: es un enlace/);
  assert.match(plan, /\.oculta\.md: oculto/);
  assert.match(plan, /raro\.md: es binario/);
  const texts = ws.records().map(record => record.text).join('\n');
  for (const absent of [word, token, 'OCULTA', 'FUERA']) assert.ok(!texts.includes(absent), absent);
  assert.match(texts, /debajo de la tele/);
  assert.match(texts, /pregúntale/);
});

test('more than 500 chunks are saved in several batches, and find reads them', t => {
  const files = Object.fromEntries(Array.from({length: 620}, (_, i) => [`n${i}.md`, `Nota inventada número ${i}.\n`]));
  files['objetivo.md'] = 'El extintor del garaje caduca en junio.\n';
  const ws = setup(t, files);
  assert.match(ws.save(), /Guardado: 621 trozos nuevos/);
  const store = new Store(ws.database, true);
  try {
    const found = store.execute(scope, 'find', {query: 'extintor garaje', limit: 5}) as {hits: {source_ref: string}[]};
    assert.equal(found.hits[0].source_ref, 'md:notas/objetivo.md');
  } finally {
    store.close();
  }
});

test('wrong arguments print the usage, and a folder that is not there fails', t => {
  const ws = setup(t, {});
  const usage = ws.run('--nope');
  assert.equal(usage.status, 2);
  assert.match(usage.stderr, /^Usage: cortex import <folder> /);
  rmSync(ws.folder, {recursive: true});
  const missing = ws.run();
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /NOT_FOUND/);
});

// --- Old header: a memory that is still visible is never retired without its copy being saved. ---

const id = (saved: unknown) => (saved as {record_id: string}).record_id;
const copies = (ws: ReturnType<typeof setup>) => ws.records().map(record => [record.source_ref, record.text]);

test('a file renamed while the first version was in use keeps its one live copy', t => {
  const ws = setup(t, {'nuevo.md': `# Caldera\n\n${BOILER}\n`});
  // The first version retired the copy under the old name itself, and saved one under the new name.
  revoke(ws, id(before(ws, 'viejo.md', 'Caldera', BOILER)));
  before(ws, 'nuevo.md', 'Caldera', BOILER);
  const plan = ws.preview();
  assert.match(plan, /Trozos a guardar: 1\. Trozos a retirar: 1\./);
  assert.match(plan, /cabecera anterior, que llevaba el nombre del fichero: 1\b/);
  assert.doesNotMatch(plan, /No vuelven/);
  ws.save();
  assert.deepEqual(copies(ws), [['md:notas/nuevo.md', `# Caldera\n\n${BOILER}`]]);
  assert.match(ws.preview(), /No hay nada que guardar/);
});

test('withdrawing one of two old copies does not take the other with it', t => {
  for (const [withdrawn, live] of [['b.md', 'a.md'], ['a.md', 'b.md']]) {
    const ws = setup(t, {'a.md': `# Caldera\n\n${BOILER}\n`, 'b.md': `# Caldera\n\n${BOILER}\n`});
    revoke(ws, id(before(ws, withdrawn, 'Caldera', BOILER)));
    before(ws, live, 'Caldera', BOILER);
    ws.save();
    assert.deepEqual(copies(ws), [[`md:notas/${live}`, `# Caldera\n\n${BOILER}`]]);
    assert.match(ws.preview(), /No hay nada que guardar/);
  }
});

test('an old copy whose capitals changed since is replaced, not lost to another copy that was withdrawn', t => {
  const ws = setup(t, {'a.md': `# Caldera\n\n${BOILER.toUpperCase()}\n`});
  revoke(ws, id(before(ws, 'b.md', 'Caldera', BOILER)));
  before(ws, 'a.md', 'Caldera', BOILER);
  ws.save();
  assert.deepEqual(copies(ws), [['md:notas/a.md', `# Caldera\n\n${BOILER.toUpperCase()}`]]);
});

test('an old copy is not retired when the text that would replace it was withdrawn', t => {
  const ws = setup(t, {'a.md': `# Caldera\n\n${BOILER}\n`});
  revoke(ws, id(ws.ok('observe', {source_ref: 'md:notas/x.md', observed_at: '2026-12-26T00:00:00Z',
    text: `# Caldera\n\n${BOILER}`, idempotency_key: 'new:x'})));
  before(ws, 'a.md', 'Caldera', BOILER);
  const plan = ws.preview();
  assert.match(plan, /No vuelven: 1\b/);
  assert.match(plan, /No hay nada que guardar/);
  assert.deepEqual(copies(ws), [['md:notas/a.md', `# Caldera (a.md)\n\n${BOILER}`]]);
});

test('a section added to a renamed file is named in the summary', t => {
  const ws = setup(t, {'huerto.md': long('Huerto', ['Riego', 'Poda'])});
  ws.save();
  rmSync(join(ws.folder, 'huerto.md'));
  ws.write('jardin.md', long('Huerto', ['Riego', 'Poda', 'Abono']));
  const out = ws.preview();
  assert.match(out, /Trozos a guardar: 1\. Trozos a retirar: 0\./);
  assert.match(out, /huerto\.md → jardin\.md: 2 trozos; 0 registros nuevos.*; además, 1 trozos nuevos/);
});

test('a change of spaces or capitals alone is said in the summary', t => {
  const ws = setup(t, {'a.md': `# Caldera\n\n${BOILER}\n`, 'b.md': `${BOOTS}\n`});
  ws.save();
  assert.doesNotMatch(ws.preview(), /espacios o mayúsculas/);
  ws.write('a.md', `# Caldera\n\n${BOILER.toUpperCase()}\n`);
  const out = ws.preview();
  assert.match(out, /Notas sin cambios: 1\./);
  assert.match(out, /Solo cambian espacios o mayúsculas: 1\n {2}- a\.md: la memoria conserva la escritura anterior/);
  // Also when the file was renamed at the same time.
  rmSync(join(ws.folder, 'a.md'));
  ws.write('c.md', `# Caldera\n\n${BOILER.toUpperCase()}\n`);
  assert.match(ws.preview(), /Solo cambian espacios o mayúsculas: 1\n {2}- c\.md:/);
});

test('an old copy that moves is said to go to the file its replacement names', t => {
  const ws = setup(t, {'a.md': `# Caldera\n\n${BOILER}\n`, 'b.md': `# Caldera\n\n${BOILER}\n`});
  before(ws, 'viejo.md', 'Caldera', BOILER);
  const out = ws.preview();
  assert.match(out, /viejo\.md → a\.md: 1 trozos se guardan de nuevo/);
  assert.doesNotMatch(out, /Notas que entran/);
  ws.save();
  assert.deepEqual(copies(ws), [['md:notas/a.md', `# Caldera\n\n${BOILER}`]]);
});

// --- A withdrawn chunk that cannot be found as it was: the note was retitled or is cut in another way. ---

const sections = (title: string, bodies: Record<string, string>) =>
  `# ${title}\n\n` + Object.entries(bodies).map(([name, body]) => `## ${name}\n\n${body}\n`).join('\n');
const RIEGO = 'El riego del limonero es los lunes. '.repeat(70).trim();
const PODA = 'La poda se hace en enero. '.repeat(90).trim();
const paragraphs = (from: number, to: number) =>
  Array.from({length: to - from}, (_, i) => `Entrada ${from + i} del diario. `.repeat(45).trim()).join('\n\n');

// Imports one note, withdraws the chunk that starts with `head`, writes the note again and saves what is proposed.
function edited(t: TestContext, first: string, head: string, second: string) {
  const ws = setup(t, {'a.md': first});
  ws.save();
  const chunk = ws.records().find(record => record.text.startsWith(head));
  assert.ok(chunk, head);
  revoke(ws, chunk.id);
  const left = ws.records();
  ws.write('a.md', second);
  const plan = ws.preview();
  if (/--confirm [0-9a-f]{16}/.test(plan)) ws.save();
  return {ws, plan, left};
}
const HELD = /Sin guardar por un apartado retirado: 1\n {2}- a\.md: .*--despite-withdrawal 'a\.md'/;
const holding = (ws: ReturnType<typeof setup>, word: string) =>
  ws.records().filter(record => record.text.includes(word));

test('a withdrawn section does not come back when the title of its note changes', t => {
  const {ws, plan, left} = edited(t, sections('Huerto', {Riego: RIEGO, Poda: PODA}), '# Huerto › Riego',
    sections('Huerta', {Riego: RIEGO, Poda: PODA}));
  assert.equal(holding(ws, 'limonero').length, 0);
  assert.match(plan, HELD);
  // A held file is not one that did not change.
  assert.match(plan, /Notas sin cambios: 0\./);
  // Nothing of the file is touched, so what is visible stays visible.
  assert.deepEqual(ws.records(), left);
});

test('a withdrawn section does not come back when its note is no longer split', t => {
  const {ws, plan, left} = edited(t, sections('Huerto', {Riego: RIEGO, Poda: PODA}), '# Huerto › Riego',
    sections('Huerto', {Riego: RIEGO, Poda: 'Poda corta.'}));
  assert.equal(holding(ws, 'limonero').length, 0);
  assert.match(plan, HELD);
  assert.deepEqual(ws.records(), left);
});

test('a withdrawn part does not come back when the number of parts changes', t => {
  const {ws, plan, left} = edited(t, `# Diario\n\n${paragraphs(0, 6)}\n`, '# Diario, parte 1 de ',
    `# Diario\n\n${paragraphs(0, 12)}\n`);
  assert.equal(holding(ws, 'Entrada 0 ').length, 0);
  assert.match(plan, HELD);
  assert.deepEqual(ws.records(), left);
});

test('a withdrawn section that is still found as it was holds nothing else back', t => {
  const {ws, plan} = edited(t, sections('Huerto', {Riego: RIEGO, Poda: PODA}), '# Huerto › Riego',
    sections('Huerto', {Riego: RIEGO, Poda: `${PODA} Y en febrero.`}));
  assert.doesNotMatch(plan, /Sin guardar/);
  assert.match(plan, /No vuelven: 1\b/);
  assert.equal(holding(ws, 'limonero').length, 0);
  assert.equal(holding(ws, 'febrero').length, 1);
});

test('--despite-withdrawal saves a held file, and only with the value shown for it', t => {
  const {ws} = edited(t, sections('Huerto', {Riego: RIEGO, Poda: PODA}), '# Huerto › Riego',
    sections('Huerto', {Poda: 'Poda corta.'}));
  // Another note enters either way, so there is something to confirm also without the flag.
  ws.write('b.md', `${BOOTS}\n`);
  const held = ws.records();
  assert.match(ws.preview(), HELD);
  const other = ws.preview('--despite-withdrawal', 'otro.md');
  assert.match(other, HELD);
  const plan = ws.preview('--despite-withdrawal', 'a.md');
  assert.doesNotMatch(plan, /Sin guardar/);
  assert.equal(ws.run('--confirm', ws.hashOf(plan)).status, 1);
  assert.deepEqual(ws.records(), held);
  ws.save('--despite-withdrawal', 'a.md');
  assert.deepEqual(ws.records().map(record => record.text), ['# Huerto\n\n## Poda\n\nPoda corta.', BOOTS]);
});

test('what an import replaced itself holds nothing back', t => {
  const ws = setup(t, {'a.md': `# Caldera\n\n${BOILER}\n`});
  ws.save();
  ws.write('a.md', `# Caldera\n\n${BOOTS}\n`);
  ws.save();
  ws.write('a.md', '# Caldera\n\nTercera redacción.\n');
  assert.doesNotMatch(ws.preview(), /Sin guardar/);
  ws.save();
  assert.deepEqual(ws.records().map(record => record.text), ['# Caldera\n\nTercera redacción.']);
});

test('a file renamed and retitled at once is warned about before the yes', t => {
  const ws = setup(t, {'a.md': `# Caldera\n\n${BOILER}\n`});
  ws.save();
  revoke(ws, ws.records()[0].id);
  rmSync(join(ws.folder, 'a.md'));
  ws.write('b.md', `# Calderas\n\n${BOILER}\n`);
  const plan = ws.preview();
  assert.match(plan, /AVISO: retiraste apartados de ficheros que ya no están: a\.md\./);
  // The same file name under its new title is not warned about once nothing new enters.
  rmSync(join(ws.folder, 'b.md'));
  assert.doesNotMatch(ws.preview(), /AVISO: retiraste/);
});

test('a chunk retired with nothing in its place is said so', t => {
  const ws = setup(t, {'a.md': '# Caldera\n\nEn marzo.\n'});
  ws.save();
  ws.write('a.md', '# Caldera\n\nEn abril.\n');
  assert.match(ws.preview(), /a\.md: se sustituyen sus trozos cambiados/);
  ws.save();
  ws.write('a.md', '# Caldera\n\nEn marzo.\n');
  const plan = ws.preview();
  assert.match(plan, /a\.md: se sustituyen sus trozos cambiados/);
  assert.doesNotMatch(plan, /sin nada en su lugar/);
});

test('what was migrated from the old header is not called withdrawn under another name', t => {
  const ws = setup(t, {'a.md': `# Caldera\n\n${BOILER}\n`});
  before(ws, 'a.md', 'Caldera', BOILER);
  ws.save();
  const plan = ws.preview('--name', 'otra');
  assert.doesNotMatch(plan, /No vuelven/);
  assert.match(plan, /Trozos a guardar: 1\. Trozos a retirar: 0\./);
});

test('an old copy of another file is not retired when its replacement is held', t => {
  const ws = setup(t, {'a.md': `# Caldera\n\n${BOILER}\n`});
  ws.save();
  revoke(ws, ws.records()[0].id);
  before(ws, 'viejo.md', 'Caldera', BOOTS);
  ws.write('a.md', `# Caldera\n\n${BOOTS}\n`);
  const plan = ws.preview();
  assert.match(plan, HELD);
  assert.match(plan, /Trozos a guardar: 0\. Trozos a retirar: 0\./);
  assert.deepEqual(copies(ws), [['md:notas/viejo.md', `# Caldera (viejo.md)\n\n${BOOTS}`]]);
});

test('what was withdrawn with the old header and is still found holds nothing back', t => {
  const ws = setup(t, {'a.md': sections('Caldera', {Uno: RIEGO, Dos: PODA})});
  revoke(ws, id(before(ws, 'a.md', 'Caldera › Uno', RIEGO)));
  const plan = ws.preview();
  assert.doesNotMatch(plan, /Sin guardar/);
  assert.match(plan, /No vuelven: 1\b/);
  assert.match(plan, /Trozos a guardar: 1\./);
});

test('a withdrawn file that is only renamed is not warned about', t => {
  const ws = setup(t, {'a.md': `# Caldera\n\n${BOILER}\n`});
  ws.save();
  revoke(ws, ws.records()[0].id);
  rmSync(join(ws.folder, 'a.md'));
  ws.write('b.md', `# Caldera\n\n${BOILER}\n`);
  ws.write('c.md', `${BOOTS}\n`);
  const plan = ws.preview();
  assert.match(plan, /No vuelven: 1\b/);
  assert.doesNotMatch(plan, /AVISO: retiraste/);
});

test('a renamed file that saved something under its new name is still warned about when it is re-cut', t => {
  const ws = setup(t, {'a.md': sections('Huerto', {Riego: RIEGO, Poda: PODA})});
  ws.save();
  revoke(ws, ws.records().find(record => record.text.startsWith('# Huerto › Riego'))!.id);
  rmSync(join(ws.folder, 'a.md'));
  ws.write('b.md', sections('Huerto', {Riego: RIEGO, Poda: PODA, Abono: 'Abono en marzo.'}));
  ws.save();
  ws.write('b.md', sections('Huerto', {Riego: RIEGO, Poda: 'Poda corta.'}));
  assert.match(ws.preview(), /AVISO: retiraste apartados de ficheros que ya no están: a\.md\./);
});

// --- Only a retirement the command wrote is the import's; any other key is the person's. ---

// Withdraws the section Riego under `key`, retitles the note and says yes to what is proposed.
function withdrawnUnder(t: TestContext, key: (own: string, other: string) => string) {
  const ws = setup(t, {'a.md': sections('Huerto', {Riego: RIEGO, Poda: PODA})});
  ws.save();
  const at = (head: string) => ws.records().find(record => record.text.startsWith(head))!.id;
  const own = at('# Huerto › Riego');
  ws.ok('revoke', {record_id: own, expected_version: 1, reason: 'no',
    idempotency_key: key(own, at('# Huerto › Poda'))});
  ws.write('a.md', sections('Huerta', {Riego: RIEGO, Poda: PODA}));
  const plan = ws.preview();
  if (/--confirm [0-9a-f]{16}/.test(plan)) ws.save();
  assert.equal(holding(ws, 'limonero').length, 0, plan);
  assert.match(plan, HELD);
}

test('a retirement keyed import-limpieza-1 is the person\'s', t => withdrawnUnder(t, () => 'import-limpieza-1'));

test('a retirement keyed importante-1 is the person\'s', t => withdrawnUnder(t, () => 'importante-1'));

test('a retirement keyed import:x is the person\'s', t => withdrawnUnder(t, () => 'import:x'));

test('a key shaped like the command\'s that names another record is the person\'s', t =>
  withdrawnUnder(t, (_own, other) => `import:0123456789abcdef:${other}`));

test('a key with no 16 hex digits is the person\'s, also when it names its own record', t => {
  for (const digits of ['algo', '0123456789abcde', '0123456789abcdef0', '0123456789ABCDEF']) {
    withdrawnUnder(t, own => `import:${digits}:${own}`);
  }
});

test('a retirement keyed import-header:x does not let the same section back', t => {
  const ws = setup(t, {'a.md': `# Caldera\n\n${BOILER}\n`});
  ws.save();
  ws.ok('revoke', {record_id: ws.records()[0].id, expected_version: 1, reason: 'no',
    idempotency_key: 'import-header:x'});
  const plan = ws.preview();
  assert.match(plan, /No vuelven: 1\b/);
  assert.match(plan, /No hay nada que guardar/);
});

test('the command that is proposed can be copied whatever the file is called', t => {
  const file = "mis notas; echo 'X'.md";
  const ws = setup(t, {[file]: sections('Huerto', {Riego: RIEGO, Poda: PODA})});
  ws.save();
  revoke(ws, ws.records().find(record => record.text.startsWith('# Huerto › Riego'))!.id);
  ws.write(file, sections('Huerta', {Riego: RIEGO, Poda: PODA}));
  const tail = /añadiendo (--despite-withdrawal .*)$/m.exec(ws.preview())?.[1];
  assert.ok(tail);
  // As a shell reads it.
  const read = spawnSync('sh', ['-c', `printf '%s\\0' ${tail}`], {encoding: 'utf8'});
  assert.equal(read.status, 0, read.stderr);
  const args = read.stdout.split('\0').slice(0, -1);
  assert.deepEqual(args, ['--despite-withdrawal', file]);
  assert.doesNotMatch(ws.preview(...args), /Sin guardar/);
});

test('a held file with a control character in its name is released as it is proposed, with "?"', t => {
  const file = 'mis\nnotas.md';
  const ws = setup(t, {[file]: sections('Huerto', {Riego: RIEGO, Poda: PODA})});
  ws.save();
  revoke(ws, ws.records().find(record => record.text.startsWith('# Huerto › Riego'))!.id);
  ws.write(file, sections('Huerta', {Riego: RIEGO, Poda: PODA}));
  assert.match(ws.preview(), /--despite-withdrawal 'mis\?notas\.md'$/m);
  assert.doesNotMatch(ws.preview('--despite-withdrawal', 'mis?notas.md'), /Sin guardar/);
});

// --- A withdrawn chunk that is nowhere as it was, while something enters: said, also if its file is there. ---

const ALTERED = /AVISO: retiraste apartados que ya no están como estaban en: a\.md\./;

test('a withdrawn section is warned about when another file took the old name', t => {
  const ws = setup(t, {'a.md': sections('Huerto', {Riego: RIEGO, Poda: PODA})});
  ws.save();
  rmSync(join(ws.folder, 'a.md'));
  ws.write('b.md', sections('Huerto', {Riego: RIEGO, Poda: PODA}));
  revoke(ws, ws.records().find(record => record.text.startsWith('# Huerto › Riego'))!.id);
  ws.write('a.md', `${BOOTS}\n`);
  ws.write('b.md', sections('Huerta', {Riego: RIEGO, Poda: PODA}));
  assert.match(ws.preview(), ALTERED);
});

test('a withdrawn section is warned about when it moves to another file and its own stays', t => {
  const ws = setup(t, {'a.md': sections('Huerto', {Riego: RIEGO, Poda: PODA})});
  ws.save();
  revoke(ws, ws.records().find(record => record.text.startsWith('# Huerto › Riego'))!.id);
  ws.write('a.md', sections('Huerto', {Poda: PODA}));
  // Nothing new enters yet: nothing to warn about.
  assert.doesNotMatch(ws.preview(), /AVISO: retiraste/);
  ws.write('b.md', sections('Riegos', {Limonero: RIEGO}));
  const plan = ws.preview();
  assert.match(plan, ALTERED);
  assert.doesNotMatch(plan, /ficheros que ya no están/);
});

test('with more records than a backup holds, import still reads what was there and warns first', t => {
  const ws = setup(t, {'a.md': 'La llave está en el tiesto azul.\n'});
  ws.save();
  const store = new Store(ws.database);
  try {
    for (let from = 0; from < 4100; from += 500) {
      runBatch(store, scope, parseBatch({schema_version: 1, retire: [], observe: Array.from({length: Math.min(500, 4100 - from)},
        (_, i) => ({idempotency_key: `n${from + i}`, source_ref: 'chat', observed_at: '2026-01-01T00:00:00Z',
          text: `Apunte inventado número ${from + i}.`}))}));
    }
  } finally {
    store.close();
  }
  ws.write('a.md', 'La llave está en el tiesto rojo.\n');
  const out = ws.preview();
  assert.match(out.split('\n')[0], /^AVISO: .*NO CABE en una copia de seguridad/);
  assert.match(out, /Trozos a guardar: 1\. Trozos a retirar: 0\./);
  assert.match(out, /quedará en 4102 de 4096 registros/);
});

// A query of its own would break with a change of the schema without anyone seeing it.
test('import reads through the public reads: no node:sqlite and no table named', () => {
  const source = readFileSync(new URL('../src/import.ts', import.meta.url), 'utf8');
  assert.doesNotMatch(source, /node:sqlite|DatabaseSync|\.prepare\(/);
  assert.doesNotMatch(source, /\b(FROM|JOIN|INTO|UPDATE)\s+\w+/);
});

test('notes that do not fit in one page of the read are all read', t => {
  const ws = setup(t, {'a.md': 'La llave está en el tiesto azul.\n'});
  ws.save();
  const store = new Store(ws.database);
  try {
    runBatch(store, scope, parseBatch({schema_version: 1, retire: [], observe: Array.from({length: 200}, (_, i) =>
      ({idempotency_key: `g${i}`, source_ref: `md:notas/g${i}.md`, observed_at: '2026-01-01T00:00:00Z',
        text: `${i} ` + 'x'.repeat(60_000)}))}));
  } finally {
    store.close();
  }
  assert.match(ws.preview('--keep-missing'), /Notas sin cambios: 1\./);
  assert.match(ws.preview(), /Desaparecidas: 200\b/);
});

// --- A retirement is a change of the memory too, although the number of records stays. ---

// `a.md` is gone and its sections are in another note under another title, which --keep-missing leaves beside the old
// ones. One section is withdrawn already, so that its file is warned about before the second retirement as after it.
function aboutToEnter(t: TestContext) {
  const ws = setup(t, {'a.md': sections('Huerto', {Riego: RIEGO, Poda: PODA, Abono: 'Abono en marzo.'.repeat(300)})});
  ws.save();
  const chunk = (head: string) => ws.records().find(record => record.text.startsWith(head))!.id;
  revoke(ws, chunk('# Huerto › Abono'));
  const poda = chunk('# Huerto › Poda');
  rmSync(join(ws.folder, 'a.md'));
  ws.write('b.md', sections('Huerta', {Riego: RIEGO, Poda: PODA}));
  return {ws, poda};
}
// A memory that no import made, with nothing to do with the folder.
function unrelated(ws: ReturnType<typeof setup>) {
  return id(ws.ok('observe', {source_ref: 'chat', observed_at: '2026-01-01T00:00:00Z',
    text: 'El contador está en el portal.', idempotency_key: 'chat'}));
}
const RETIRED: Array<[string, (t: TestContext) => {ws: ReturnType<typeof setup>; target: string}]> = [
  ['a section whose text is about to enter', t => {
    const {ws, poda} = aboutToEnter(t);
    return {ws, target: poda};
  }],
  ['a memory of another origin', t => {
    const {ws} = aboutToEnter(t);
    return {ws, target: unrelated(ws)};
  }],
];

for (const [what, prepare] of RETIRED) {
  test(`at a terminal, nothing is saved if ${what} is withdrawn before the yes`, async t => {
    const {ws, target} = prepare(t);
    let out = '', err = '', left: ReturnType<typeof ws.records> = [];
    await playing({out: text => { out += text; },
      err: text => { err += text; }, ask: async () => { revoke(ws, target); left = ws.records(); return 'sí'; }},
      () => importCommand([ws.folder, ws.scope, ws.database, '--keep-missing']));
    const code = process.exitCode;
    process.exitCode = 0;
    assert.equal(code, 1, out);
    assert.match(err, /No se ha guardado nada/);
    assert.doesNotMatch(out, /Guardado:/);
    assert.deepEqual(ws.records(), left);
  });

  test(`--confirm saves nothing if ${what} was withdrawn since the summary`, t => {
    const {ws, target} = prepare(t);
    const hash = ws.hashOf(ws.preview('--keep-missing'));
    revoke(ws, target);
    const left = ws.records();
    const done = ws.run('--keep-missing', '--confirm', hash);
    assert.equal(done.status, 1, done.stdout);
    assert.match(done.stderr, /No se ha guardado nada/);
    assert.deepEqual(ws.records(), left);
  });
}

// --- Reading through the public reads changes nothing that is shown or written, over a folder of 300 notes. ---

// Eight long notes, cut at their headings, and short ones up to 300.
const LONG = Array.from({length: 8}, (_, i) => `largas/${i}.md`);
const short = (i: number) => `cortas/${String(i).padStart(3, '0')}.md`;
const shorts = (from: number, count: number) => Array.from({length: count}, (_, i) => short(from + i));
const MANY: Record<string, string> = Object.fromEntries([
  ...LONG.map((file, i) => [file, long(`Cuaderno ${i}`, [`Antes ${i}`, `Durante ${i}`, `Después ${i}`])]),
  ...Array.from({length: 292}, (_, i) => [short(i), `# Apunte ${i}\n\nDato inventado número ${i}.\n`]),
]);

// What happens to the folder and to the memory between a first import and the next one.
type Folder = ReturnType<typeof setup>;
type Put = (file: string, content: string) => void;
const move = (ws: Folder, put: Put, from: string, to: string, content = MANY[from]!) => {
  rmSync(join(ws.folder, from));
  put(to, content);
};
const BETWEEN: Record<string, (ws: Folder, put: Put) => void> = {
  'new notes': (_, put) => {
    for (let i = 0; i < 12; i++) put(`nuevas/${i}.md`, `# Nueva ${i}\n\nTexto nuevo ${i}.\n`);
  },
  'changed notes': (_, put) => {
    for (const file of shorts(0, 12)) put(file, `${MANY[file]}Añadido después.\n`);
    put(LONG[0]!, MANY[LONG[0]!]!.replace('## Durante 0\n\n', '## Durante 0\n\nCorregido. '));
  },
  'renamed notes': (ws, put) => {
    for (const file of [...shorts(20, 12), LONG[1]!]) move(ws, put, file, `movidas/${file.replace('/', '-')}`);
  },
  'notes that are gone': ws => {
    for (const file of [...shorts(40, 12), LONG[2]!]) rmSync(join(ws.folder, file));
  },
  // Withdrawn and then left as they are, renamed, or retitled.
  'withdrawn memories': (ws, put) => {
    const records = ws.records();
    for (const file of [...shorts(60, 6), LONG[3]!]) {
      revoke(ws, records.find(record => record.source_ref === `md:notas/${file}`)!.id);
    }
    move(ws, put, short(61), 'movidas/retirada.md');
    for (const file of [short(62), LONG[3]!]) put(file, MANY[file]!.replace('# ', '# Otra vez: '));
  },
};

// Taken from the version that made SC-025 annex A1, alone and before it was joined to anything else, by running these tests over its
// src/: it says what was read and what was known by its hash, and an edited piece is replaced and kept as history. What the change
// of reads had to leave the same is in tests/import_compare.test.ts.
// The --confirm value is left out: SC-010-A1 puts in it how many records are no longer current.
const AS_BEFORE: Record<string, string> = {
  'new notes': '1cdc9c2a2347c5c1',
  'changed notes': '0405210f6acedeb7',
  'renamed notes': 'd80aafcd1ee75f13',
  'notes that are gone': '07409af09aa5e351',
  'withdrawn memories': '115dda7f74ffa2da',
};
// A record takes more of a copy since SC-006 annex A4 and SC-008 annex A5, and in these three that moves the one figure
// that the summary gives of its size. Everything else is what those hashes were taken from.
const LARGER_COPY = new Set(['renamed notes', 'notes that are gone', 'withdrawn memories']);

// What the memory holds without identifiers or dates: each text, where it came from and whether it is current.
function held(database: string) {
  const db = new DatabaseSync(database, {readOnly: true});
  try {
    const retired = new Set(db.prepare("SELECT json_extract(response,'$.record_id') AS id FROM receipts WHERE operation='revoke'")
      .all().map(row => String(row.id)));
    return db.prepare('SELECT id, source_ref, text FROM records WHERE version=1').all()
      .map(row => JSON.stringify([row.source_ref, retired.has(String(row.id)), row.text])).sort();
  } finally {
    db.close();
  }
}

for (const [what, change] of Object.entries(BETWEEN)) {
  test(`300 notes, ${what}: the same summary and the same memory as the version that made each change`, t => {
    const ws = setup(t, {});
    // The date of a note is part of what is stored.
    const date = new Date('2026-12-01T12:00:00Z');
    const put: Put = (file, content) => {
      ws.write(file, content);
      utimesSync(join(ws.folder, file), date, date);
    };
    for (const [file, content] of Object.entries(MANY)) put(file, content);
    ws.save('--all');
    change(ws, put);
    const stable = (out: string) => out.replaceAll(ws.dir, '<dir>')
      .replace(/--confirm [0-9a-f]{16}/g, '--confirm <valor>').replace(/(Marca de agua[^:]*): .*/g, '$1: <marca>');
    const summary = ws.preview('--all');
    const confirm = /--confirm ([0-9a-f]{16})/.exec(summary)?.[1];
    const saved = confirm ? ws.preview('--all', '--confirm', confirm) : '';
    const now = JSON.stringify([stable(summary), stable(saved), held(ws.database), stable(ws.preview('--all'))]);
    if (LARGER_COPY.has(what)) assert.match(now, /y unos 0,2 de 8,0 MiB/);
    const seen = LARGER_COPY.has(what) ? now.replaceAll('y unos 0,2 de 8,0 MiB', 'y unos 0,1 de 8,0 MiB') : now;
    assert.equal(createHash('sha256').update(seen).digest('hex').slice(0, 16), AS_BEFORE[what], seen);
  });
}
