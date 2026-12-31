// SC-024: two notes that say nearly the same are joined with their own sentences, copied by the program. The model, the made-up
// one of tests/support, only says numbers. Invented data only.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, before, test, type TestContext } from 'node:test';
import { parseBatch, runBatch } from '../src/batch.ts';
import { depends } from '../src/dependencies_cli.ts';
import { examNotice, takeExam } from '../src/model_exam.ts';
import { sha } from '../src/schema.ts';
import { Store } from '../src/store.ts';
import { applyBatch, showBatch, undo } from '../src/tidy_apply.ts';
import { prepareUnions, searchUnions, type UnionNotice } from '../src/tidy_model.ts';
import { type Candidate, type Kind, TidyStore } from '../src/tidy_store.ts';
import { joinable, split, unionOf } from '../src/tidy_union.ts';
import { modelServer } from './support/model_server.ts';
import { NODE_FLAGS, proposalsFixture, root, scope, type Json } from './support/proposals.ts';
import { measured, HANG_MS } from './support/hang.ts';
import { atEndOfRestore } from './support/restore_pause.ts';

const PROJECT = 'Taller';
const MODEL = 'modelo-inventado-1';
const DAY = '2026-12-20T09:00:00Z', LATER = '2026-12-22T09:00:00Z';
const SECRET = 'La clave zafiro-77 abre el armario del fondo.';
const [A1, A2] = ['El taller de Tudela abre a las 9.', SECRET];
const [B1, B2, B3] = ['El taller de Tudela abre a las nueve.', 'Los lunes cierra.', 'Hay 1.200 piezas en la balda.'];
const A = `${A1} ${A2}`, B = `${B1} ${B2} ${B3}`;

let server: Awaited<ReturnType<typeof modelServer>>;
let passed = '';
const configFor = (changes: Json = {}) => JSON.stringify({provider: 'local', model: MODEL, endpoint: server.endpoint, context_tokens: 32_000,
  allowed_projects: [PROJECT], max_calls_per_pass: 1000, max_calls_per_month: 100_000, max_tokens_per_pass: 10_000_000,
  max_tokens_per_month: 1_000_000_000, ...changes});
before(async () => {
  server = await modelServer('knows');
  const dir = mkdtempSync(join(tmpdir(), 'cortex-union-exam-'));
  try {
    const configPath = join(dir, 'model.json');
    writeFileSync(configPath, configFor(), {mode: 0o600});
    await takeExam({configPath, yes: examNotice(configPath).fingerprint});
    passed = readFileSync(configPath + '.exam.json', 'utf8');
  } finally { rmSync(dir, {recursive: true, force: true}); }
});
after(() => server.close());

type Note = {source?: string; project?: string | null; kind?: string; principal?: string; at?: string};
type Picks = Array<[number, number]>;

function fixture(t: TestContext) {
  const f = proposalsFixture(t);
  server.become('knows');
  server.seen.length = 0;
  const configPath = join(f.dir, 'model.json');
  writeFileSync(configPath, configFor(), {mode: 0o600});
  writeFileSync(configPath + '.exam.json', passed, {mode: 0o600});
  let keys = 0;
  const add = (text: string, {source = 'acta:invented', project = PROJECT, kind, principal = scope.principal, at = DAY}: Note = {}) =>
    f.main(store => (store.execute({...scope, principal}, 'observe', {source_ref: source, observed_at: at, text,
      ...(project !== null && {project}), ...(kind && {kind}), idempotency_key: `n${keys++}`}) as {record_id: string}).record_id);
  const revoke = (id: string, version = 1) => f.main(store => store.execute(scope, 'revoke',
    {record_id: id, expected_version: version, reason: 'made up', idempotency_key: `r-${id}`}));
  const correct = (id: string, text: string) => f.main(store => runBatch(store, scope, parseBatch({schema_version: 1, observe: [{source_ref: 'acta:invented',
    observed_at: DAY, text, project: PROJECT, replaces: [{record_id: id, expected_version: 1}], idempotency_key: `n${keys++}`}], retire: []})) as Json)
    .observe[0].record_id as string;
  const open = <T>(use: (tray: TidyStore, main: Store) => T): T => {
    const tray = new TidyStore(f.proposals, {mainPath: f.database});
    try {
      const main = new Store(f.database);
      try { return use(tray, main); } finally { main.close(); }
    } finally { tray.close(); }
  };
  const same = (ids: string[]) => open((tray, main) => tray.propose(main, scope, {model: MODEL}, [{kind: 'same_idea', reason: 'same_meaning',
    notes: ids.map(record_id => ({record_id, version: 1}))}]));
  const propose = (ids: string[], picks: Picks) => open((tray, main) => tray.propose(main, scope, {model: MODEL}, [{kind: 'union', reason: 'each_adds',
    notes: ids.map(record_id => ({record_id, version: 1})), sentences: picks.map(([note, sentence]) => ({record_id: ids[note], sentence}))} as Candidate]));
  const cards = (kind: Kind = 'union'): Json[] => open((tray, main) => showBatch(tray, main, scope, kind)).cards;
  const order = (answer = 'join'): Json => open((tray, main) => {
    const shown = showBatch(tray, main, scope, 'union');
    return {schema_version: 1, kind: 'union', batch_hash: shown.batch_hash,
      cards: shown.cards.map(card => ({proposal_id: card.proposal_id, card_hash: card.card_hash, answer}))};
  });
  const apply = (given = order()): Json => open((tray, main) => applyBatch(tray, main, scope, given));
  const back = (id: string, yes = true): Json => open((tray, main) => undo(tray, main, scope, id, yes));
  const joined = (ids: string[], picks: Picks) => {
    assert.equal(propose(ids, picks).added.length, 1);
    const reply = apply();
    assert.equal(reply.applied, 1, JSON.stringify(reply));
    return {card: reply.cards[0].proposal_id as string, union: f.main(store => store.history(scope.namespace, ids[0])).at(-1)!.record_id};
  };
  const where = {configPath, scopePath: f.scopePath, database: f.database, proposals: f.proposals, without: []};
  const search = async () => {
    const notice = prepareUnions(where, scope);
    assert.equal(notice.status, 'NOTICE');
    return searchUnions(where, scope, (notice as UnionNotice).fingerprint);
  };
  const status = (...ids: string[]) => f.main(store => (store.reader(scope).batch({schema_version: 1,
    steps: [{op: 'get', record_ids: ids}]}) as Json).steps[0].records.map((row: Json) => row.status));
  const text = (id: string) => f.main(store => store.note(scope, id) as Json).text;
  const exported = (history = false) => f.main(store => store.execute(scope, 'export', {history})) as Json;
  // Everything a person or a program can read, and the raw files.
  const everywhere = () => {
    const read = f.main(store => JSON.stringify([store.reader(scope).batch({schema_version: 1, steps: [{op: 'list', limit: 50, text: true}]}),
      ...['zafiro', 'armario', 'taller'].flatMap(query => [store.execute(scope, 'search', {query, limit: 50}), store.execute(scope, 'find', {query, limit: 50})]),
      store.execute(scope, 'export', {history: true})]));
    const tray = open((tidy, main) => JSON.stringify((['same_idea', 'union'] as Kind[]).map(kind => showBatch(tidy, main, scope, kind))));
    return read + tray + readFileSync(f.database).toString('latin1') + readFileSync(f.proposals).toString('latin1');
  };
  const rows = (): Json[] => {
    const db = new DatabaseSync(f.database, {readOnly: true});
    try { return db.prepare('SELECT union_id, position, source_id, source_version, sentence FROM union_sentences ORDER BY union_id, position').all(); } finally { db.close(); }
  };
  // The copy, in a new database beside the ledger of now.
  const restore = (bundle: Json, name = 'restored', pauseWhileLocked?: () => void) => {
    const path = join(f.dir, `${name}.sqlite`);
    copyFileSync(`${f.database}.withdrawn`, `${path}.withdrawn`);
    const known = process.env.CORTEX_WITHDRAWAL_WATERMARK;
    process.env.CORTEX_WITHDRAWAL_WATERMARK = f.main(store => store.watermark(scope.namespace));
    const store = new Store(path, false, undefined, undefined, {exclusive: true});
    const stop = pauseWhileLocked && atEndOfRestore(pauseWhileLocked);
    try {
      if (pauseWhileLocked) assert.throws(() => store.execute(scope, 'restore', bundle), /made up/);
      else store.execute(scope, 'restore', bundle);
      return {path, warnings: store.warnings.map(warning => ({...warning}))};
    } finally {
      stop?.();
      store.close();
      if (known === undefined) delete process.env.CORTEX_WITHDRAWAL_WATERMARK; else process.env.CORTEX_WITHDRAWAL_WATERMARK = known;
    }
  };
  const inside = <T>(path: string, use: (store: Store) => T): T => {
    const store = new Store(path);
    try { return use(store); } finally { store.close(); }
  };
  return {...f, configPath, where, add, revoke, correct, open, same, propose, cards, order, apply, back, joined, search, status, text, exported, everywhere, rows,
    restore, inside};
}
const reseal = ({sha256: _, ...bundle}: Json) => ({...bundle, sha256: sha(bundle)});
const ledgerless = (f: ReturnType<typeof fixture>) => { const id = f.add('Nota de relleno que se retira.', {source: 'x'}); f.revoke(id); };

// ── C1: the splitter ───────────────────────────────────────────────────────

test('C1: the sentences of a note, joined, are the note byte for byte, and a doubtful one is not split', () => {
  const cases: Array<[string, number | null]> = [
    ['Hola. Adiós.', 2], ['El Sr. Pérez llega. La Dra. Ruiz no.', 2], ['Son 1.200 piezas a 3.50 euros. Llegan el 24.12.2026. Fin.', 3],
    ['Traer:\n- pan\n- leche', 3], ['1. Abrir.\n2. Cerrar.', 2], ['Uno.\r\n\r\nDos.\r\n', 2], ['sin puntuación ninguna', 1],
    ['¿Vienes? ¡Sí! Bien.', 3], ['  Con sangría.  Y dos espacios.  ', 2], ['Título\n\nTexto.', 2], ['vale 30 euros. la otra 40', 1],
    ['Véase el art. 5 y la pág. 12. Nada más.', 2], ['Mira en a.b.es/x.html y vuelve. Ya está.', 2],
    // Doubtful: where a sentence ends cannot be told, or a part of it would say something else alone.
    ['Traer pan, sal, etc. Ana paga.', null], ['La cita es en\nMadrid', null], ['Dijo: «Voy. Vuelvo.»', null], ['Lo firma J. Ruiz. Ya está.', null],
    ['Espera... Ana viene.', null], ['Vive en EE. UU. Trabaja allí.', null], ['```\na\n```', null], ['| a | b |\n| 1 | 2 |', null], ['Dijo que no. 5 fueron.', null],
    ['Uno (dos. Tres) cuatro.', null],
  ];
  for (const [text, n] of cases) {
    const {pieces, safe} = split(text);
    assert.equal(pieces.join(''), text, JSON.stringify(text));
    assert.deepEqual(safe ? pieces.length : null, n, JSON.stringify([text, pieces]));
    // The same each time, and a sentence alone is one sentence.
    assert.deepEqual(split(text), {pieces, safe});
    if (safe) for (const piece of pieces) assert.deepEqual(split(piece.trim()).pieces.length, 1, JSON.stringify(piece));
  }
});

test('C1: whatever the text, nothing is lost, and the sentences put on lines split again into the same ones', () => {
  const parts = ['Hola', 'Sr.', 'etc.', '1.200', '3.', '-', '¿Sí?', '¡No!', 'fin.', '\n', '\r\n', '\n\n', ' ', '  ', '\t', 'Ana', 'ñandú', '«', '»', '(', ')', '…', 'J.', '🙂', '"', 'a.m.', '\u2028'];
  let seed = 7;
  const next = (n: number) => (seed = (seed * 1103515245 + 12345) % 2147483648) % n;
  let safeOnes = 0;
  for (let i = 0; i < 4000; i++) {
    const text = Array.from({length: 1 + next(14)}, () => parts[next(parts.length)] + (next(3) ? ' ' : '')).join('');
    const {pieces, safe} = split(text);
    assert.equal(pieces.join(''), text);
    if (!safe) continue;
    safeOnes++;
    const alone = pieces.map(piece => piece.trim());
    const again = split(alone.join('\n'));
    if (again.safe) assert.deepEqual(again.pieces.map(piece => piece.trim()), alone, JSON.stringify(text));
  }
  assert.ok(safeOnes > 100, String(safeOnes));
});

test('C1: a full stop after what may be a shortened word, known or not, is doubtful, and so is a cut quotation', () => {
  const doubtful = [
    // Known ones, those with the shape of a word too.
    ...['Ayto', 'Cía', 'Gral', 'Excmo', 'Sta', 'Exp', 'Ref', 'Pza', 'Edif', 'Arq', 'Depto', 'Hnos', 'Tte', 'Fdo', 'Vto', 'Univ', 'Admón', 'Dir', 'Col', 'Fra', 'Ilmo']
      .flatMap(word => [`Lo paga la ${word}. Tudela no pone nada.`, `Lo paga la ${word.toLowerCase()}. 33 cerrado.`, `Lo paga la ${word}.\nTudela no pone nada.`]),
    // One that no list has: by the letters it ends or starts with, by being alone, or by its capital.
    'Lo lleva el subneg. Ruiz desde ayer.', 'Lo lleva el Zbo. Ruiz desde ayer.', 'Zelo. 33 cerrado.', 'Ya está. Zelo. 33 cerrado.', 'Lo lleva el Zel. Ruiz desde ayer.',
    'Lo paga la ci\u0301a. 33 cerrado.',
    "Dijo 'no. Nunca' y fue.", 'Dijo ‘no. Nunca’ y fue.', 'Dijo ‹no. Nunca› y fue.', 'Usa `a. B` siempre.',
  ];
  for (const text of doubtful) {
    const {pieces, safe} = split(text);
    assert.deepEqual([pieces.join(''), safe], [text, false], JSON.stringify([text, pieces]));
  }
  // What ends in a word like any other goes on being cut, with an apostrophe or a whole quotation inside too.
  for (const text of ['Hola. Ana paga.', 'La grúa la trae Tudela. Pesa 20 kilos.', "Llama a O'Donnell mañana. Pesa 20 kilos.", "Pone 'cerrado' en la puerta. Pesa 20 kilos.",
    'Lo tiene Ana.\nPesa 20 kilos.', 'Lo paga la Cía.\n\nTudela no pone nada.', 'Pesa 20 kilos. Lo paga la Cía.']) {
    assert.deepEqual([split(text).pieces.length, split(text).safe], [2, true], text);
  }
});

test('C1: notes cut at a shortened word reach neither the model nor the tray', async t => {
  const f = fixture(t);
  const ids = [f.add('El recibo lo paga el Ayto. Tudela no pone nada.'), f.add('Exp. 33 cerrado. La grúa viene el martes.')];
  f.same(ids);
  server.become('join:{"sentences":[1,3,4]}');
  assert.deepEqual([prepareUnions(f.where, scope).status, f.propose(ids, [[0, 1], [1, 1], [1, 2]]).added.length, f.cards().length, server.seen.length], ['ALL_COMPARED', 0, 0, 0]);
});

test('C1: a full stop is sure only after a word of a known shape, so a shortened one that nobody wrote here is doubtful', () => {
  const doubtful = [
    // With the shape of nearly a word: small or with capital, before a name and before a number, in the line or in the next one.
    ...['plza', 'apdo', 'entlo', 'izda', 'izdo', 'izqda', 'impte', 'atte', 'almte', 'crta', 'trva', 'ped', 'licdo', 'apto', 'unid', 'lun', 'mié', 'jue', 'vie',
      // Made up, as any other could be.
      'zolpdo', 'cartdo', 'bremto', 'morcdo', 'sunt', 'blen', 'fraj', 'pertz']
      .flatMap(word => [word, word[0].toUpperCase() + word.slice(1)])
      .flatMap(word => [`Está en la ${word}. Mayor lo abre Ana.`, `Está en la ${word}. 33 de Tudela.`, `Está en la ${word}.\nMayor lo abre Ana.`]),
    // Before a number in the same line no word is sure, whatever its shape or length.
    'Está en la colina. 33 de Tudela.', 'Está en el departamento. 2 del portal.', 'Está en la colina. (33) de Tudela.', 'Está en la colina. «33» de Tudela.',
    // The shortened word is stuck to a number, or something stands between it and its stop.
    'Pesa 30kg. Mayor lo abre Ana.', 'Está en la **plza**. Mayor lo abre Ana.', 'Está en la _plza_. Mayor lo abre Ana.', 'Está en la plza\u200b. Mayor lo abre Ana.',
  ];
  const cut = doubtful.filter(text => split(text).safe);
  assert.deepEqual(cut, []);
  for (const text of doubtful) assert.equal(split(text).pieces.join(''), text);
});

test('C1: after an ordinary word a note goes on being cut', () => {
  const ordinary = ['martes', 'taller', 'llave', 'pared', 'papel', 'camión', 'arroz', 'ventana', 'objetivo', 'instrucción', 'transporte', 'exactamente', 'abstracto',
    'perspectiva', 'ritmo', 'observar', 'columna', 'garaje', 'cigüeña', 'niño', 'Pamplona', 'Zaragoza', 'Madrid', 'admirable', 'acción', 'óptimo', 'conflicto', 'carretera',
    'calle', 'coche', 'hoy', 'bien', 'mes', 'sol', 'luz', 'fue', 'día', 'tres', 'dos', 'diez', 'más', 'él', 'aquí', 'así', 'todo', 'reloj', 'club', 'izquierda', 'juzgado',
    'almuerzo', 'ancho', 'hombre', 'siempre', 'anglosajón', 'explicar', 'examen', 'adjunto', 'magnífico', 'atleta', 'aftosa', 'israelí', 'enredo', 'alrededor', 'innovar'];
  const lost = ordinary.filter(word => [' ', '\n'].some(space => {
    const {pieces, safe} = split(`Lo dejamos en ${word}.${space}Mayor lo abre Ana.`);
    return !safe || pieces.length !== 2;
  }));
  assert.deepEqual(lost, []);
  assert.deepEqual([split('Mide 30 %. Mayor lo abre Ana.').safe, split('Cuesta 30 €. Mayor lo abre Ana.').safe, split('Fue en 2025. Mayor lo abre Ana.').safe,
    split('Lo abre Ana (la de Tudela). Mayor cierra.').safe], [true, true, true, true]);
});

test('C1: a word without end does not hold the splitter, and is doubtful', t => {
  for (const part of ['arr', 'all', 'abl', 'abr']) {
    const from = performance.now();
    assert.equal(split(`Está en ${part.repeat(26)}k. Mayor lo abre Ana.`).safe, false, part);
    // It takes well under a millisecond; reading each group of letters in two ways took seconds, and twice as long with each one more.
    const took = performance.now() - from;
    measured(t, took, 1000, `split of a long ${part}`);
  }
  // With words this long, reading each group in two ways never ends. In a process of its own, which the cap against hangs
  // can stop, so that the battery sees it without timing anything.
  const run = spawnSync(process.execPath, [...NODE_FLAGS, '--input-type=module', '-e',
    `import {split} from './src/tidy_union.ts';
    console.log(['arr', 'all', 'abl', 'abr'].map(part => split('Está en ' + part.repeat(200) + 'k. Mayor lo abre Ana.').safe).join());`],
  {cwd: root, encoding: 'utf8', timeout: HANG_MS, killSignal: 'SIGKILL'});
  assert.deepEqual([run.signal, run.status, run.stdout], [null, 0, 'false,false,false,false\n'], run.stderr);
});

test('C1: notes cut at a shortened word with the shape of any other reach neither the model nor the tray', async t => {
  for (const text of ['El taller está en la plza. Mayor lo abre Ana.', 'La carta va al apdo. 33 de Tudela.', 'La llave está en el entlo. 2 del portal.',
    'Vive en el tercero izda. Pérez tiene copia.']) {
    const f = fixture(t);
    const ids = [f.add(text), f.add('La grúa viene el martes. Trae una pieza nueva.')];
    f.same(ids);
    server.become('join:{"sentences":[1,4]}');
    assert.deepEqual([prepareUnions(f.where, scope).status, f.propose(ids, [[0, 1], [1, 2]]).added.length, f.cards().length, server.seen.length],
      ['ALL_COMPARED', 0, 0, 0], text);
  }
});

// ── C2: only numbers ───────────────────────────────────────────────────────

test('C2: whatever the model says that is not a number of a sentence, nothing reaches the tray', async t => {
  const f = fixture(t);
  const ids = [f.add(A), f.add(B)];
  f.same(ids);
  const invented = 'zz-frase inventada.';
  for (const said of [{sentences: [invented]}, {sentences: [1, invented]}, {sentences: [1, 6]}, {sentences: [0, 3]}, {sentences: [1, 1, 3]}, {sentences: [1.5, 3]},
    {sentences: ['1', '3']}, {sentences: [1, 4], text: invented}, {sentences: [{n: 1, text: invented}, 4]}, {sentences: {1: invented}}, {answer: 'yes'}, {text: invented},
    // Its own order is not the one of the note, or only one of the two notes speaks.
    {sentences: [2, 1, 4]}, {sentences: [1, 2]}]) {
    server.become('join:' + JSON.stringify(said));
    const done = await f.search();
    assert.deepEqual([done.added, done.unusable], [[], 1], JSON.stringify(said));
    assert.deepEqual(f.cards(), []);
    assert.ok(!f.everywhere().includes(invented));
  }
  assert.equal(server.seen.length, 14);
  // An honest one, by the same way.
  server.become('join:{"sentences":[3,4,5,2]}');
  assert.equal((await f.search()).added.length, 1);
  assert.equal(f.cards()[0].union.text, [B1, B2, B3, A2].join('\n'));
  // What is kept is which notes and which numbers.
  const raw = readFileSync(f.proposals).toString('latin1');
  for (const word of ['Tudela', 'zafiro', 'lunes', 'piezas']) assert.ok(!raw.includes(word), word);
  assert.deepEqual(prepareUnions(f.where, scope).status, 'ALL_COMPARED');
});

test('C2: an empty answer is a no, which is not asked again; what leaves is numbered and goes with its notice', async t => {
  const f = fixture(t);
  f.same([f.add(A), f.add(B)]);
  server.become('join:{"sentences":[]}');
  const notice = prepareUnions(f.where, scope) as UnionNotice;
  assert.deepEqual([notice.pairs, notice.calls, notice.notes.length, server.seen.length], [1, 1, 2, 0]);
  await assert.rejects(searchUnions(f.where, scope, '0'.repeat(64)), {code: 'EGRESS_NOTICE_CHANGED'});
  assert.equal(server.seen.length, 0);
  assert.deepEqual((await searchUnions(f.where, scope, notice.fingerprint)).added, []);
  assert.match(server.seen[0].prompt, /"n":5,"text":"Hay 1\.200 piezas en la balda\."/);
  assert.equal(prepareUnions(f.where, scope).status, 'ALL_COMPARED');
  assert.equal(server.seen.length, 1);
});

test('C2: the tray takes no union by itself either: an order of numbers that does not hold is counted out', t => {
  const f = fixture(t);
  const ids = [f.add(A), f.add(B)];
  for (const picks of [[[0, 1], [1, 9]], [[0, 2], [0, 1], [1, 1]], [[0, 1], [0, 2]]] as Picks[]) {
    assert.deepEqual([f.propose(ids, picks).added.length, f.cards().length], [0, 0]);
  }
  assert.throws(() => f.open((tray, main) => tray.propose(main, scope, {model: MODEL}, [{kind: 'union', reason: 'each_adds',
    notes: ids.map(record_id => ({record_id, version: 1})), sentences: [{record_id: ids[0], sentence: 1, text: 'x'}]} as unknown as Candidate])), {code: 'INVALID_INPUT'});
  assert.throws(() => f.open((tray, main) => tray.propose(main, scope, {model: MODEL}, [{kind: 'union', reason: 'each_adds',
    notes: ids.map(record_id => ({record_id, version: 1}))} as Candidate])), {code: 'INVALID_INPUT'});
});

// ── C3: the card ───────────────────────────────────────────────────────────

test('C3: the card has the whole union, the note of each sentence and the sentences that would be lost, and the yes is of all of it', t => {
  const f = fixture(t);
  const ids = [f.add(A), f.add(B, {at: LATER, source: 'correo:invented'})];
  f.propose(ids, [[1, 1], [0, 2], [1, 3]]);
  const [card] = f.cards();
  assert.deepEqual(card.union, {text: [B1, A2, B3].join('\n'), source_ref: 'acta:invented + correo:invented', observed_at: '2026-12-22T09:00:00.000Z',
    sentences: [{record_id: ids[1], sentence: 1, text: B1}, {record_id: ids[0], sentence: 2, text: A2}, {record_id: ids[1], sentence: 3, text: B3}],
    lost: [{record_id: ids[0], sentence: 1, text: A1}, {record_id: ids[1], sentence: 2, text: B2}], same_source: false, supports: 1});
  assert.deepEqual(card.answers, ['join', 'reject', 'later']);
  const {card_hash, ...rest} = card;
  assert.equal(card_hash, sha(rest));
  // Any other hash is another yes.
  const order = f.order();
  const other = 'f'.repeat(64);
  assert.deepEqual(f.apply({...order, batch_hash: sha({tidy_batch: 1, kind: 'union', cards: [other]}), cards: [{...order.cards[0], card_hash: other}]}).cards[0].code, 'HASH_MISMATCH');
  assert.deepEqual(f.status(...ids), ['current', 'current']);
  const done = f.apply(order);
  assert.equal(done.applied, 1);
  assert.equal(f.apply(order).cards[0].outcome, 'already');
  const union = f.main(store => store.history(scope.namespace, ids[0])).at(-1)!;
  assert.deepEqual([union.text, union.project, union.principal, union.entered_via, union.source_ref], [card.union.text, PROJECT, scope.principal, 'terminal', card.union.source_ref]);
  assert.deepEqual(f.status(...ids, union.record_id), ['replaced', 'replaced', 'current']);
  assert.equal(f.main(store => store.execute(scope, 'search', {query: 'armario', limit: 5}) as Json).hits.length, 1);
});

test('C3: a note that changed after the yes stops the union, and the card goes', t => {
  const f = fixture(t);
  const ids = [f.add(A), f.add(B)];
  f.propose(ids, [[1, 1], [0, 2]]);
  const order = f.order();
  f.correct(ids[1], 'El taller de Tudela abre a las diez.');
  assert.deepEqual([f.apply(order).cards[0].code, f.cards().length, f.rows().length], ['CHANGED', 0, 0]);
});

// ── C4: where and whom from ────────────────────────────────────────────────

test('C4: two projects, two persons, an unknown one, two kinds or a derived note are not joined', async t => {
  const f = fixture(t);
  const a = f.add(A);
  for (const more of [{project: 'Otro'}, {principal: 'otra'}, {kind: 'decision'}, {project: null}] as Note[]) {
    const b = f.add(B, more);
    assert.equal(f.propose([a, b], [[0, 2], [1, 1]]).added.length, 0, JSON.stringify(more));
    f.same([a, b]);
  }
  assert.equal(prepareUnions(f.where, scope).status, 'ALL_COMPARED');
  const [x, y] = f.main(store => store.tidyNotes(scope.namespace, [a, f.add(B, {source: 'z'})]));
  assert.equal(joinable(x, y), true);
  for (const change of [{principal: null}, {project: null}, {entered_via: 'unknown' as const}, {depend_on_it: ['q']}, {conclusions: ['q']}]) assert.equal(joinable(x, {...y, ...change}), false, JSON.stringify(change));
  assert.equal(joinable({...x, principal: null}, {...y, principal: null}), false);
  assert.equal(server.seen.length, 0);
});

test('C4: a pair that also waits as a contradiction, or was answered «both hold», is a doubtful one', t => {
  const f = fixture(t);
  const ids = [f.add(A), f.add(B)];
  f.same(ids);
  f.open((tray, main) => tray.propose(main, scope, {model: MODEL}, [{kind: 'contradiction', reason: 'conflict', notes: ids.map(record_id => ({record_id, version: 1}))}]));
  assert.equal(f.propose(ids, [[0, 2], [1, 1]]).added.length, 0);
  assert.equal(prepareUnions(f.where, scope).status, 'ALL_COMPARED');
});

test('C4: two copies of one source are joined as one support, with that same source', t => {
  const f = fixture(t);
  const ids = [f.add(A), f.add(B)];
  f.propose(ids, [[1, 1], [0, 2]]);
  const {union} = f.cards()[0];
  assert.deepEqual([union.source_ref, union.same_source, union.supports], ['acta:invented', true, 1]);
});

test('C4: nothing to join when a note says the other whole, repeats a sentence or cannot be split', t => {
  const f = fixture(t);
  const notes = (a: string, b: string) => f.main(store => store.tidyNotes(scope.namespace, [a, b].map(text => f.add(text))));
  const of = (a: string, b: string, picks: Picks) => {
    const pair = notes(a, b);
    return unionOf(pair, picks.map(([note, sentence]) => ({record_id: pair[note].record_id, sentence})));
  };
  assert.equal(of(A1, `${A1} ${B2}`, [[0, 1], [1, 2]]), undefined);
  assert.equal(of(`${A1} ${A2}`, `${A1} ${B2}`, [[0, 1], [0, 2], [1, 1], [1, 2]]), undefined);
  assert.equal(of(`${A1} ${A2}`, `${A1} ${B2}`, [[0, 1], [0, 2], [1, 1]]), undefined);
  assert.equal(of('Traer sal, etc. Ana paga.', B, [[0, 1], [1, 1]]), undefined);
  assert.equal(of(`${A1} ${A2}`, `${A1} ${B2}`, [[0, 1], [0, 2], [1, 2]])!.text, [A1, A2, B2].join('\n'));
});

// ── C5: the table and the copy ─────────────────────────────────────────────

test('C5: each sentence of the union has its note and version, and both travel in the copy', t => {
  const f = fixture(t);
  ledgerless(f);
  const ids = [f.add(A), f.add(B)];
  assert.equal(f.exported().schema_version, 4);
  const {union} = f.joined(ids, [[1, 1], [0, 2], [1, 3]]);
  const rows = [[ids[1], 1], [ids[0], 2], [ids[1], 3]].map(([source_id, sentence], i) => ({union_id: union, position: i + 1, source_id, source_version: 1, sentence}));
  assert.deepEqual(f.rows().map(row => ({...row})), rows);
  assert.deepEqual(f.main(store => store.history(scope.namespace, ids[0]).find(version => version.record_id === ids[0])!.text), A);
  for (const history of [false, true]) {
    const bundle = f.exported(history);
    assert.deepEqual([bundle.schema_version, bundle.criteria, bundle.unions], [7, [], [{record_id: union, sentences: rows.map(({source_id, sentence}) => ({record_id: source_id, version: 1, sentence}))}]]);
    const {path, warnings} = f.restore(bundle, `copy-${history}`);
    assert.deepEqual(warnings.filter(w => w.warning === 'UNION_NOT_CHECKED'), []);
    f.inside(path, store => {
      assert.equal((store.note(scope, union) as Json).status, 'current');
      assert.deepEqual((store.execute(scope, 'export', {history}) as Json).unions, bundle.unions);
    });
  }
  // The size said beforehand is the one of the copy.
  assert.equal(f.main(store => store.backupStatus(scope)).bytes, Buffer.byteLength(JSON.stringify(f.exported())));
});

test('C5: a copy without the sentences of a union, or with others, brings it back unused until the person looks at it, and says so', t => {
  const f = fixture(t);
  ledgerless(f);
  const ids = [f.add(A), f.add(B)];
  const {union} = f.joined(ids, [[1, 1], [0, 2]]);
  const bundle = f.exported(true);
  const [entry] = bundle.unions;
  const {unions: _, ...without} = bundle;
  const wrong: Array<[string, Json]> = [['no-list', without], ['empty-list', {...bundle, unions: []}], ['no-rows', {...bundle, unions: [{...entry, sentences: []}]}],
    ['fewer', {...bundle, unions: [{...entry, sentences: entry.sentences.slice(1)}]}],
    ['other-number', {...bundle, unions: [{...entry, sentences: [entry.sentences[0], {...entry.sentences[1], sentence: 1}]}]}],
    ['other-note', {...bundle, unions: [{...entry, sentences: entry.sentences.map((row: Json) => ({...row, record_id: union}))}]}]];
  for (const [name, copy] of wrong) {
    const {path, warnings} = f.restore(reseal(copy), name);
    assert.deepEqual(warnings.filter(w => w.warning === 'UNION_NOT_CHECKED').map(w => w.record_ids), [[union]], name);
    f.inside(path, store => {
      assert.equal((store.note(scope, union) as Json).status, 'set_aside', name);
      assert.equal((store.execute(scope, 'search', {query: 'armario', limit: 5}) as Json).hits.length, 0, name);
      store.setAside(scope, 'recover', {record_id: union, expected_version: 1}, true);
      assert.equal((store.execute(scope, 'search', {query: 'armario', limit: 5}) as Json).hits.length, 1, name);
    });
  }
});

test('C5: a union inside another whose sentences do not fit is said on restore, and comes back set aside, also from a copy of the copy', t => {
  const f = fixture(t);
  ledgerless(f);
  const third = f.add('El taller de Tudela tiene horario de mañana. Aparcar es fácil.');
  const ids = [f.add(A), f.add(B)];
  const inner = f.joined(ids, [[1, 1], [0, 2]]).union;
  const outer = f.joined([inner, third], [[0, 1], [0, 2], [1, 2]]).union;
  const bundle = f.exported(true);
  const said = (warnings: Json[]) => warnings.filter(w => w.warning === 'UNION_NOT_CHECKED').map(w => w.record_ids);
  const found = (store: Store) => (store.execute(scope, 'search', {query: 'armario', limit: 5}) as Json).hits.map((hit: Json) => hit.record_id);
  const states = (store: Store, of: string[]) => of.map(id => (store.note(scope, id) as Json).status);
  const withdraw = (store: Store) => store.execute(scope, 'revoke', {record_id: third, expected_version: 2, reason: 'made up', idempotency_key: 'third'});
  // As it was made, it comes back in use.
  const good = f.restore(bundle, 'good');
  assert.deepEqual(said(good.warnings), []);
  f.inside(good.path, store => {
    withdraw(store);
    assert.deepEqual([states(store, [inner, outer]), found(store)], [['current', 'withdrawn'], [inner]]);
  });
  const change = (sentences: Json[] | undefined) => reseal({...bundle, unions: bundle.unions.flatMap((entry: Json) =>
    entry.record_id !== inner ? [entry] : sentences === undefined ? [] : [{...entry, sentences}])});
  const [entry] = bundle.unions.filter((union: Json) => union.record_id === inner);
  for (const [name, copy] of [['inner-none', change([])], ['inner-unnamed', change(undefined)], ['inner-other', change([entry.sentences[0], {...entry.sentences[1], sentence: 1}])]] as const) {
    const first = f.restore(copy, name);
    assert.deepEqual(said(first.warnings), [[inner]], name);
    const again = f.inside(first.path, store => {
      assert.deepEqual([states(store, [inner, outer]), found(store)], [['replaced', 'current'], [outer]], name);
      const out = store.execute(scope, 'export', {history: true}) as Json;
      assert.equal(store.backupStatus(scope).bytes, Buffer.byteLength(JSON.stringify(store.execute(scope, 'export', {}))), name);
      return out;
    });
    const second = f.restore(again, `${name}-again`);
    assert.deepEqual(said(second.warnings), [[inner]], `${name} again`);
    for (const {path} of [first, second]) {
      f.inside(path, store => {
        // Said before the yes, and again when it happens.
        assert.deepEqual(store.undoing(scope.namespace, third).set_aside, [inner], name);
        withdraw(store);
        assert.deepEqual([states(store, [inner, outer]), found(store)], [['set_aside', 'withdrawn'], []], name);
        assert.deepEqual(said(store.warnings.map(warning => ({...warning}))), [[inner]], name);
        const undone = store.warnings.find(warning => warning.warning === 'UNION_UNDONE')!;
        assert.doesNotMatch(undone.detail!, /in force again|derive from/, name);
        // The person has read it: it is in use, and nothing of it is asked again.
        store.setAside(scope, 'recover', {record_id: inner, expected_version: 1}, true);
        assert.deepEqual(found(store), [inner], name);
        assert.equal((store.execute(scope, 'export', {history: true}) as Json).unions, undefined, name);
      });
    }
  }
});

test('C5: a restore that is undone leaves no word of unions that are not there', t => {
  const f = fixture(t);
  ledgerless(f);
  const ids = [f.add(A), f.add(B)];
  const {union} = f.joined(ids, [[1, 1], [0, 2]]);
  const {unions: _, ...bundle} = f.exported(true);
  const {path, warnings} = f.restore(reseal(bundle), 'undone', () => { throw new Error('made up'); });
  assert.deepEqual(warnings.filter(w => w.warning === 'UNION_NOT_CHECKED'), []);
  f.inside(path, store => assert.throws(() => store.note(scope, union), {code: 'NOT_FOUND'}));
});

test('C5: a union made by hand is no worse off beside one of these, and the rows cannot be written by themselves', t => {
  const f = fixture(t);
  ledgerless(f);
  const ids = [f.add(A), f.add(B)];
  const by = [f.add('La grúa llega el martes.'), f.add('La grúa la trae Eva.')];
  const hand = (f.main(store => runBatch(store, scope, parseBatch({schema_version: 1, observe: [{source_ref: 'h', observed_at: DAY, text: 'La grúa la trae Eva el martes.',
    replaces: by.map(record_id => ({record_id, expected_version: 1})), idempotency_key: 'hand'}], retire: []}))) as Json).observe[0].record_id;
  const {union} = f.joined(ids, [[1, 1], [0, 2]]);
  const {path, warnings} = f.restore(f.exported());
  assert.deepEqual(warnings.filter(w => w.warning === 'UNION_NOT_CHECKED'), []);
  f.inside(path, store => assert.deepEqual([union, hand].map(id => (store.note(scope, id) as Json).status), ['current', 'current']));
  const db = new DatabaseSync(f.database);
  try {
    assert.throws(() => db.prepare('INSERT INTO union_sentences VALUES(?,?,?,?,?,?)').run(scope.namespace, by[0], 1, ids[0], 1, 1), /impossible state/);
    assert.throws(() => db.exec('UPDATE union_sentences SET sentence=9'), /impossible state/);
    assert.throws(() => db.exec('DELETE FROM union_sentences'), /impossible state/);
  } finally { db.close(); }
});

test('C5: the tray put back from before the union learns from the database that it was applied', t => {
  const f = fixture(t);
  const ids = [f.add(A), f.add(B)];
  f.propose(ids, [[1, 1], [0, 2]]);
  const kept = join(f.dir, 'tray.copy');
  copyFileSync(f.proposals, kept);
  const {batch_id} = f.apply();
  copyFileSync(kept, f.proposals);
  assert.deepEqual(f.open((tray, main) => tray.summary(main, scope)).batches.map(batch => [batch.batch_id, batch.cards[0].answer]), [[batch_id, 'join']]);
  assert.equal(f.back(batch_id).cards[0].outcome, 'undone');
});

// Runs the command killed at every step that writes, `every` one at a time, and once more to its end.
async function cuts(t: TestContext, make: () => {f: ReturnType<typeof fixture>; args: string[]; input: string; check: (label: string, ended: boolean) => void}) {
  const run = ({f, args, input}: Pick<ReturnType<typeof make>, 'f' | 'args' | 'input'>, env: Json = {}): Promise<{status: number | null; signal: string | null; stderr: string}> => new Promise(resolve => {
    const child = spawn(process.execPath, [...NODE_FLAGS, '--import', './tests/support/accept_hook.ts', 'src/cli.ts', 'ordenar', args[0], f.scopePath, f.database, f.proposals,
      ...args.slice(1)], {cwd: root, env: {...process.env, ...env}, stdio: ['pipe', 'ignore', 'pipe']});
    let stderr = '';
    child.stderr.on('data', chunk => { stderr += chunk; });
    child.on('close', (status, signal) => resolve({status, signal, stderr}));
    child.stdin.on('error', () => {});
    child.stdin.end(input);
  });
  const whole = make();
  const steps = join(whole.f.dir, 'steps');
  assert.equal((await run(whole, {CORTEX_STEPS: steps})).status, 0);
  whole.check('whole', true);
  const all = readFileSync(steps, 'utf8').trim().split('\n');
  const from = all.indexOf('exec BEGIN IMMEDIATE') + 1;
  const left = Array.from({length: all.length - from + 1}, (_, i) => from + i);
  await Promise.all(Array.from({length: 4}, async () => {
    for (let n = left.shift(); n !== undefined; n = left.shift()) {
      const one = make();
      const ended = await run(one, {CORTEX_KILL_AT: String(n)});
      assert.equal(ended.signal, 'SIGKILL', `step ${n} was not reached: ${ended.stderr}`);
      one.check(`after step ${n} ${all[n - 1]}`, false);
      const again = await run(one);
      assert.equal(again.status, 0, `step ${n} ${all[n - 1]}: ${again.stderr}`);
      one.check(`after step ${n} ${all[n - 1]}, sent again`, true);
    }
  }));
}

test('C5: joining, killed at any step, leaves the two notes or the union with its sentences, and the same order ends it', async t => {
  await cuts(t, () => {
    const f = fixture(t);
    const ids = [f.add(A), f.add(B)];
    f.propose(ids, [[1, 1], [0, 2]]);
    return {f, args: ['aplicar'], input: JSON.stringify(f.order()), check: (label, ended) => {
      const now = f.status(...ids);
      assert.ok(now[0] === now[1] && (now[0] === 'replaced' || (!ended && now[0] === 'current')), `${label}: ${now}`);
      assert.equal(f.rows().length, now[0] === 'replaced' ? 2 : 0, label);
    }};
  });
});

test('C7: undoing, killed at any step, ends with the same order', async t => {
  await cuts(t, () => {
    const f = fixture(t);
    const ids = [f.add(A), f.add(B)];
    const {card, union} = f.joined(ids, [[1, 1], [0, 2]]);
    return {f, args: ['deshacer', card, '--yes'], input: '', check: (label, ended) => {
      const now = f.status(...ids, union);
      if (ended) return assert.deepEqual([now, f.rows(), ids.map(f.text)], [['current', 'current', 'withdrawn'], [], [A, B]], label);
      assert.ok(now[0] === now[1] && (now[0] === 'current') !== (now[2] === 'current') || (now[0] === 'replaced' && now[2] === 'withdrawn'), `${label}: ${now}`);
    }};
  });
});

// ── C6: withdrawing an original ────────────────────────────────────────────

test('C6: withdrawing a note undoes the union: its sentence is nowhere, and the other is back with all it said', async t => {
  const f = fixture(t);
  const ids = [f.add(A), f.add(B)];
  const early = f.exported();
  f.same(ids);
  const {card, union} = f.joined(ids, [[1, 1], [0, 2], [1, 3]]);
  const [plain, whole] = [f.exported(), f.exported(true)];
  assert.ok(JSON.stringify(plain).includes('zafiro-77'));
  f.revoke(ids[0], 2);
  assert.deepEqual(f.status(ids[0], ids[1], union), ['withdrawn', 'current', 'withdrawn']);
  // B2 was not in the union, and B3 went beside the withdrawn sentence.
  assert.equal(f.text(ids[1]), B);
  assert.deepEqual(f.rows(), []);
  assert.ok(!f.everywhere().includes('zafiro-77'));
  // It can be known that a note was withdrawn, not what it said.
  const told = f.back(card, false);
  assert.deepEqual([told.cards[0].code, told.cards[0].notes, told.cards[0].now], ['WITHDRAWN', [], null]);
  assert.deepEqual(f.main(store => store.history(scope.namespace, ids[0])).map(version => [version.state, version.text]), [['withdrawn', null], ['withdrawn', null]]);
  // Nothing of it goes to the model afterwards.
  server.seen.length = 0;
  server.become('join:{"sentences":[1,4]}');
  const third = f.add('El taller de Tudela abre temprano. Tiene dos bancos.');
  f.same([ids[1], third]);
  assert.equal((await f.search()).added.length, 1);
  assert.ok(server.seen.length === 1 && !JSON.stringify(server.seen).includes('zafiro-77'));
  assert.ok(!f.everywhere().includes('zafiro-77'));
  // Nor from any copy, with the ledger of now.
  for (const [name, copy, other] of [['early', early, B], ['plain', plain, null], ['whole', whole, B]] as const) {
    const {path} = f.restore(copy, name);
    f.inside(path, store => {
      assert.ok(!JSON.stringify([store.execute(scope, 'export', {history: true}), store.execute(scope, 'search', {query: 'zafiro', limit: 9}),
        ids.map(id => store.history(scope.namespace, id))]).includes('zafiro-77'), name);
      assert.equal((store.note(scope, ids[1]) as Json).text, other, name);
    });
    assert.ok(!readFileSync(path).toString('latin1').includes('zafiro-77'), name);
    const db = new DatabaseSync(path, {readOnly: true});
    try { assert.equal(db.prepare('SELECT count(*) AS n FROM union_sentences').get()!.n, 0, name); } finally { db.close(); }
  }
});

test('C6: also when the union was corrected, or joined again with a third note', t => {
  const f = fixture(t);
  const ids = [f.add(A), f.add(B), f.add('El taller de Tudela tiene horario de mañana. Aparcar es fácil.')];
  const {union} = f.joined(ids.slice(0, 2), [[1, 1], [0, 2]]);
  const second = f.joined([union, ids[2]], [[0, 1], [0, 2], [1, 2]]).union;
  assert.equal(f.rows().length, 5);
  const last = f.correct(second, `${B1} ${SECRET} Aparcar es muy fácil.`);
  f.revoke(ids[0], 2);
  assert.deepEqual(f.status(...ids, union, second, last), ['withdrawn', 'current', 'current', 'withdrawn', 'withdrawn', 'withdrawn']);
  assert.ok(!f.everywhere().includes('zafiro-77'));
  assert.deepEqual(f.rows(), []);
});

// ── C7: what does not come in, and what does not come back ─────────────────

test('C7: a sentence that is or holds a withdrawn text enters no union, neither when proposing nor when showing nor when applying', async t => {
  const f = fixture(t);
  const ids = [f.add(A), f.add(B)];
  f.same(ids);
  f.propose(ids, [[1, 1], [0, 2]]);
  const order = f.order();
  f.revoke(f.add('zafiro-77 abre el armario'));
  assert.deepEqual([f.apply(order).cards[0].code, f.rows().length], ['NOT_JOINABLE', 0]);
  assert.deepEqual(f.status(...ids), ['current', 'current']);
  assert.equal(f.propose(ids, [[1, 1], [0, 2]]).added.length, 0);
  assert.equal(prepareUnions(f.where, scope).status, 'ALL_COMPARED');
  assert.equal(server.seen.length, 0);
  // One that waited is not shown any more.
  const more = [f.add('La grúa llega el martes. La trae Eva.'), f.add('La grúa viene el martes. Pesa 20 kilos en vacío.')];
  assert.equal(f.propose(more, [[0, 1], [0, 2], [1, 2]]).added.length, 1);
  f.revoke(f.add('Pesa 20 kilos'));
  assert.deepEqual(f.cards(), []);
  assert.equal(f.open((tray, main) => tray.summary(main, scope)).kinds.union ?? 0, 0);
});

test('C7: a note withdrawn, or found to hold a withdrawn text, while the model answers gets no union', async t => {
  for (const act of [(f: ReturnType<typeof fixture>, ids: string[]) => f.revoke(ids[0]), (f: ReturnType<typeof fixture>) => f.revoke(f.add('Los lunes cierra'))]) {
    const f = fixture(t);
    const ids = [f.add(A), f.add(B)];
    f.same(ids);
    server.become('join:{"sentences":[3,2]}');
    server.server.prependOnceListener('request', () => { act(f, ids); });
    const done = await f.search();
    assert.deepEqual([done.added, done.changed, server.seen.length, f.cards()], [[], 1, 1, []]);
  }
});

test('C7: when the condition of a note falls while the model answers, the answer is not held against the pair', async t => {
  const f = fixture(t);
  const ids = [f.add(A), f.add(B)];
  const needed = f.add('El taller sigue alquilado.', {source: 'x'});
  depends(f.database, scope, 'add', {dependent_id: ids[0], condition_id: needed});
  f.same(ids);
  // One sentence of one note alone makes no union.
  server.become('join:{"sentences":[3]}');
  server.server.prependOnceListener('request', () => { f.revoke(needed); });
  const done = await f.search();
  assert.deepEqual([done.added, done.changed, done.unusable, server.seen.length], [[], 1, 0, 1]);
});

test('C7: undoing gives back the exact originals, and the union is not proposed again; a refused one neither', async t => {
  const f = fixture(t);
  const ids = [f.add(A), f.add(B)];
  const all = () => ids.map(id => f.main(store => JSON.stringify([store.note(scope, id), store.history(scope.namespace, id)])));
  const before = all();
  f.same(ids);
  const {card, union} = f.joined(ids, [[1, 1], [0, 2]]);
  assert.equal(f.back(card, false).cards[0].outcome, 'would_undo');
  const undone = f.back(card).cards[0];
  assert.deepEqual([undone.outcome, undone.returns], ['undone', ids]);
  assert.deepEqual(all(), before);
  assert.deepEqual([f.status(union), f.rows(), f.back(card).cards[0].outcome], [['withdrawn'], [], 'already_undone']);
  assert.equal(f.main(store => store.execute(scope, 'search', {query: 'armario', limit: 5}) as Json).hits.length, 1);
  // In whatever order, with whatever sentences.
  assert.equal(f.propose(ids, [[0, 2], [1, 2]]).answered_before, 1);
  assert.equal(f.propose(ids.toReversed(), [[0, 1], [1, 2]]).answered_before, 1);
  // Undoing is not a withdrawal: what the union said was withdrawn by nobody.
  assert.deepEqual(f.main(store => store.withdrawnBefore(scope.namespace, [B1, A2].join('\n'))), []);
  // A copy with the union, and the ledger of now, brings back the originals.
  const others = [f.add('La grúa llega el martes. La trae Eva.'), f.add('La grúa viene el martes. Pesa 20 kilos.')];
  f.propose(others, [[0, 1], [0, 2], [1, 2]]);
  assert.equal(f.apply(f.order('reject')).cards[0].outcome, 'recorded');
  assert.equal(f.propose(others, [[0, 1], [1, 2]]).answered_before, 1);
  // Corrected, it is another note.
  const changed = f.correct(others[1], 'La grúa viene el martes. Pesa 25 kilos.');
  assert.equal(f.propose([others[0], changed], [[0, 1], [1, 2]]).added.length, 1);
});

test('C7: a union that was corrected, or that another note rests on, is not undone over that', t => {
  const f = fixture(t);
  const ids = [f.add(A), f.add(B)];
  const {card, union} = f.joined(ids, [[1, 1], [0, 2]]);
  f.main(store => store.execute(scope, 'claim_add', {statement: 'Invento de conclusión', support: [{record_id: union, group: 'g'}], idempotency_key: 'c'}));
  assert.equal(f.back(card).cards[0].code, 'CHANGED_SINCE');
  f.correct(union, `${B1} Otra cosa.`);
  assert.equal(f.back(card).cards[0].code, 'CHANGED_SINCE');
  assert.equal(f.status(union)[0], 'replaced');
});

test('C7: after undoing, a copy that has the union brings back the originals and not the union', t => {
  const f = fixture(t);
  const ids = [f.add(A), f.add(B)];
  const {card, union} = f.joined(ids, [[1, 1], [0, 2]]);
  const whole = f.exported(true);
  f.back(card);
  const {path} = f.restore(whole);
  f.inside(path, store => assert.deepEqual([...ids, union].map(id => (store.note(scope, id) as Json).text), [A, B, null]));
});

// ── The tray of before, and the command ────────────────────────────────────

test('a tray from before the unions takes them, with what it held', t => {
  const f = fixture(t);
  const ids = [f.add(A), f.add(B)];
  f.same(ids);
  const db = new DatabaseSync(f.proposals);
  const {sql} = db.prepare("SELECT sql FROM sqlite_schema WHERE name='tidy_proposals'").get()! as {sql: string};
  const old = sql.replace(",'union'", '').replace(",'each_adds'", '').replace(/,\s*sentences TEXT/, '');
  assert.notEqual(old, sql);
  db.exec(`ALTER TABLE tidy_proposals RENAME TO kept; ${old};
    INSERT INTO tidy_proposals SELECT id,principal,namespace,kind,reason,source,model,notes,pair,proposed_at,state,answer,subject,batch_id,position,answered_at FROM kept; DROP TABLE kept`);
  db.close();
  assert.equal(f.cards('same_idea').length, 1);
  assert.equal(f.propose(ids, [[1, 1], [0, 2]]).added.length, 1);
  assert.deepEqual([f.cards('same_idea').length, f.cards().length], [1, 1]);
});

test('a tray from before the lessons keeps the sentences of a union that waits, and is made again once', t => {
  const f = fixture(t);
  const ids = [f.add(A), f.add(B)];
  f.propose(ids, [[1, 1], [0, 2]]);
  const [before] = f.cards();
  const db = new DatabaseSync(f.proposals);
  t.after(() => db.close());
  const made = () => String(db.prepare("SELECT sql FROM sqlite_schema WHERE name='tidy_proposals'").get()!.sql);
  const now = made();
  const old = now.replace(",'lesson'", '').replace(",'from_episodes'", '').replace(",'person'", '');
  assert.notEqual(old, now);
  db.exec(`ALTER TABLE tidy_proposals RENAME TO kept; ${old}; INSERT INTO tidy_proposals SELECT * FROM kept; DROP TABLE kept; DROP TABLE tidy_lessons`);
  for (let opening = 0; opening < 2; opening++) assert.deepEqual(f.cards(), [before]);
  assert.match(made(), /'lesson'/);
});

test('the command asks with --unir, shows the union with the note of each sentence and what is lost, and joins', async t => {
  const f = fixture(t);
  const ids = [f.add(A), f.add(B)];
  f.same(ids);
  const run = (args: string[], input = ''): Promise<{status: number | null; stdout: string; stderr: string}> => new Promise(resolve => {
    const child = spawn(process.execPath, [...NODE_FLAGS, 'src/cli.ts', 'ordenar', args[0], f.scopePath, f.database, f.proposals, ...args.slice(1)],
      {cwd: root, env: {...process.env, CORTEX_MODEL_CONFIG: f.configPath}, stdio: ['pipe', 'pipe', 'pipe']});
    let stdout = '', stderr = '';
    child.stdout.on('data', chunk => { stdout += chunk; });
    child.stderr.on('data', chunk => { stderr += chunk; });
    child.on('close', status => resolve({status, stdout, stderr}));
    child.stdin.end(input);
  });
  assert.equal((await run(['buscar', '--unir'])).status, 2);
  server.become('join:{"sentences":[3,2]}');
  const notice = await run(['buscar', '--con-modelo', '--unir']);
  assert.equal(notice.status, 0, notice.stderr);
  const huella = /Huella de este aviso: ([0-9a-f]{64})/.exec(notice.stdout)![1];
  assert.equal(server.seen.length, 0);
  const done = await run(['buscar', '--con-modelo', '--unir', '--huella', huella]);
  assert.equal(done.status, 0, done.stderr);
  assert.match(done.stdout, /Uniones propuestas por el modelo modelo-inventado-1: 1/);
  const seen = await run(['ver', 'union']);
  assert.match(seen.stdout, /Así quedaría la nota/);
  assert.match(seen.stdout, /Se perderían de lo que se usa/);
  assert.match(seen.stdout, new RegExp(`Frase 2 de ${ids[0]}`));
  assert.match(seen.stdout, /un solo apoyo/);
  const applied = await run(['aplicar'], JSON.stringify(f.order()));
  assert.equal(applied.status, 0, applied.stdout + applied.stderr);
  assert.deepEqual(f.status(...ids), ['replaced', 'replaced']);
});
