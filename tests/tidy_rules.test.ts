import { HANG_MS, measured } from './support/hang.ts';
// SC-020: what the rules find to tidy, with no model and no network. Invented data only.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { test, type TestContext } from 'node:test';
import { Store } from '../src/store.ts';
import { applyBatch, showBatch } from '../src/tidy_apply.ts';
import { limitPassed, remarks, searchNotes } from '../src/tidy_rules.ts';
import { type Kind, TidyStore } from '../src/tidy_store.ts';
import { NODE_FLAGS, OBSERVED, proposalsFixture, root, scope, type Json } from './support/proposals.ts';

const TUDELA = 'Las entregas a Tudela son los martes.';
const NOW = new Date(2026, 8, 15, 12);

type Note = {source?: string; project?: string; kind?: string; principal?: string};

function rules(t: TestContext) {
  const f = proposalsFixture(t);
  let keys = 0;
  const add = (text: string, {source = 'acta:invented', project, kind, principal = scope.principal}: Note = {}) =>
    f.main(store => (store.execute({...scope, principal}, 'observe', {source_ref: source, observed_at: OBSERVED, text,
      ...(project && {project}), ...(kind && {kind}), idempotency_key: `n${keys++}`}) as {record_id: string}).record_id);
  // As if a person had said yes to this note in the form.
  const approved = (id: string) => {
    const db = new DatabaseSync(f.database);
    db.prepare("UPDATE records SET entered_via='form' WHERE id=?").run(id);
    db.close();
  };
  const open = <T>(use: (tidy: TidyStore, main: Store) => T): T => {
    const tidy = new TidyStore(f.proposals, {mainPath: f.database});
    try {
      const main = new Store(f.database);
      try { return use(tidy, main); } finally { main.close(); }
    } finally { tidy.close(); }
  };
  const look = (now = NOW) => open((tidy, main) => searchNotes(tidy, main, scope, now));
  const show = (kind: Kind) => open((tidy, main) => showBatch(tidy, main, scope, kind));
  // The note ids of what waits of one kind, card by card.
  const cards = (kind: Kind) => show(kind).cards.map(card => card.notes.map(note => note.record_id));
  const answer = (kind: Kind, how: (card: Json) => Json) => open((tidy, main) => {
    const shown = showBatch(tidy, main, scope, kind) as Json;
    return applyBatch(tidy, main, scope, {schema_version: 1, kind, batch_hash: shown.batch_hash,
      cards: shown.cards.map((card: Json) => ({proposal_id: card.proposal_id, card_hash: card.card_hash, ...how(card)}))});
  });
  const said = (kind: Kind) => show(kind).cards.map(card => remarks(card).map(line => `${line.says} ${line.words ?? ''}`).join('\n'));
  const records = () => f.main(store => JSON.stringify(store.execute(scope, 'export', {history: true})));
  const cli = (args: string[], flags: string[] = []) => spawnSync(process.execPath, [...NODE_FLAGS, ...flags, 'src/cli.ts', 'ordenar', args[0],
    f.scopePath, f.database, f.proposals, ...args.slice(1)], {cwd: root, encoding: 'utf8', timeout: HANG_MS});
  // «buscar» through the command, with the CPU time of its own process: the clock on the wall counts whatever else runs.
  const timed = () => {
    const run = cli(['buscar', '--json'], ['--import',
      'data:text/javascript,process.on("exit",()=>process.stderr.write("CPU="+JSON.stringify(process.cpuUsage())))']);
    assert.equal(run.status, 0, run.stderr);
    const {user, system} = JSON.parse(run.stderr.split('CPU=')[1]);
    return {report: JSON.parse(run.stdout), seconds: (user + system) / 1e6};
  };
  return {...f, add, approved, open, look, show, cards, answer, said, records, rulesCli: cli, timed};
}

// ── C1: the very same note ─────────────────────────────────────────────────

test('C1: the same text, kind, project and identity go together, and the one a person approved stays', t => {
  const f = rules(t);
  const first = f.add(TUDELA);
  const second = f.add(TUDELA.normalize('NFD'));
  const yes = f.add(TUDELA);
  f.approved(yes);
  const report = f.look();
  assert.equal(report.kinds.repeated, 2);
  assert.deepEqual(f.cards('repeated'), [[yes, first], [yes, second]]);
  assert.ok(f.show('repeated').cards.every(card => card.stays === yes));
  for (const line of f.said('repeated')) assert.match(line, /aprobó una persona/);
});

test('C1: with nobody having approved any, the oldest stays and the card says so; one yes takes them all', t => {
  const f = rules(t);
  const ids = [f.add(TUDELA), f.add(TUDELA), f.add(TUDELA)];
  f.look();
  assert.deepEqual(f.cards('repeated'), [[ids[0], ids[1]], [ids[0], ids[2]]]);
  for (const line of f.said('repeated')) assert.match(line, /más antigua/);
  const reply = f.open((tidy, main) => {
    const shown = showBatch(tidy, main, scope, 'repeated');
    return applyBatch(tidy, main, scope, {schema_version: 1, kind: 'repeated', all: 'keep_first', batch_hash: shown.batch_hash,
      cards: shown.cards.map(({proposal_id, card_hash}) => ({proposal_id, card_hash}))});
  });
  assert.equal(reply.applied, 2);
});

test('C1: another project, kind or identity is not in the group', t => {
  const f = rules(t);
  f.add(TUDELA);
  f.add(TUDELA, {project: 'huerta'});
  f.add(TUDELA, {kind: 'regla'});
  f.add(TUDELA, {principal: 'berta'});
  const report = f.look();
  assert.equal(report.kinds.repeated, 0);
  assert.equal(report.kinds.similar, 0);
  // None of the six pairs: five are of another person or project, and one only of another kind.
  assert.equal(report.apart + report.other_kind, 6);
  assert.deepEqual([report.apart, report.other_kind], [5, 1]);
});

// ── C2: almost the same ────────────────────────────────────────────────────

test('C2: spaces, capitals, accents and a final full stop; «ñ» is a letter, not an accent', t => {
  const f = rules(t);
  const a = f.add('El vivero abre los lunes por la tarde.');
  const b = f.add('EL  VIVERO abre los lúnes por la tarde');
  const c = f.add('Cumple un año la huerta');
  const d = f.add('Cumple un ano la huerta');
  f.look();
  assert.deepEqual(f.cards('similar'), [[a, b], [c, d]]);
  assert.deepEqual(f.show('similar').cards.map(card => card.reason), ['spacing_or_accents', 'few_words']);
});

test('C2: «pago» and «pagó» are one card, one at a time, with nothing chosen and the change of sense said', t => {
  const f = rules(t);
  const ids = [f.add('Ana pago la cuota del huerto'), f.add('Ana pagó la cuota del huerto')];
  f.look();
  assert.deepEqual(f.cards('similar'), [ids]);
  assert.equal(f.show('similar').cards[0].stays, null);
  const [line] = f.said('similar');
  assert.match(line, /pago → pagó/);
  assert.match(line, /puede cambiar el sentido/i);
});

test('C2: an added «no» is pointed at and warned of', t => {
  const f = rules(t);
  f.add('El puente del río se cierra en verano');
  f.add('El puente del río no se cierra en verano');
  f.look();
  assert.equal(f.show('similar').cards[0].reason, 'few_words');
  const [line] = f.said('similar');
  assert.match(line, /solo en la segunda.* no/i);
  assert.match(line, /puede cambiar el sentido/i);
});

test('C2: another figure is pointed at and warned of; another word is pointed at without the warning', t => {
  const f = rules(t);
  f.add('El puente Norte tiene 40.000 euros de presupuesto');
  f.add('El puente Norte tiene 55.000 euros de presupuesto');
  f.add('La llave del almacén está en recepción');
  f.add('La llave del almacén está en conserjería');
  f.look();
  const lines = f.said('similar');
  assert.equal(lines.length, 2);
  const figure = lines.find(line => line.includes('40.000'))!;
  assert.match(figure, /40\.000 → 55\.000/);
  assert.match(figure, /puede cambiar el sentido/i);
  const word = lines.find(line => line.includes('recepción'))!;
  assert.match(word, /recepción → conserjería/);
  assert.doesNotMatch(word, /puede cambiar el sentido/i);
});

test('C2: three words changed, or notes with little in common, are not proposed', t => {
  const f = rules(t);
  f.add('Las entregas a Tudela son los martes por la mañana');
  f.add('Las recogidas a Lerín son los jueves por la mañana');
  f.add('Llamar a Ana');
  f.add('Comprar pan integral');
  const report = f.look();
  assert.equal(report.kinds.similar, 0);
  assert.equal(report.possible, 6);
  assert.ok(report.compared <= report.possible);
});

test('C2: copies of one note do not multiply the almost equal ones', t => {
  const f = rules(t);
  const a = f.add('La llave del almacén está en recepción');
  f.add('La llave del almacén está en recepción');
  const c = f.add('La llave del almacén está en conserjería');
  f.look();
  assert.deepEqual(f.cards('similar'), [[a, c]]);
});

test('C2: of many notes made from one mould, each is in a few cards only', t => {
  const f = rules(t);
  for (let i = 0; i < 20; i++) f.add(`El pedido ${i} del vivero sale el lunes`);
  f.look();
  const seen = new Map<string, number>();
  const all = f.open((tidy, main) => tidy.waiting(main, scope, 'similar'));
  for (const row of all) for (const note of row.notes) seen.set(note.record_id, (seen.get(note.record_id) ?? 0) + 1);
  assert.ok(all.length > 0 && all.length <= 50);
  assert.ok(Math.max(...seen.values()) <= 5);
});

// ── C3: a date that has passed ─────────────────────────────────────────────

test('C3: the day before and the same day are not past; the next one is', () => {
  const text = 'Hasta el 30 de junio de 2026, los pedidos los firma Luis.';
  assert.equal(limitPassed(text, new Date(2026, 5, 29, 23, 59)), false);
  assert.equal(limitPassed(text, new Date(2026, 5, 30, 23, 59)), false);
  assert.equal(limitPassed(text, new Date(2026, 6, 1, 0, 0)), true);
});

test('C3: the ways of saying a limit and of writing a date', () => {
  for (const text of ['El permiso vence el 3/2/2026.', 'La oferta caduca el 03-02-2026', 'Carné válido hasta 2026-02-03.',
    'Valida hasta el 1 de setiembre del 2025', 'Abierto el plazo hasta el día 1º de mayo de 2026', 'HASTA  EL lunes, 2 de marzo de 2026']) {
    assert.equal(limitPassed(text, NOW), true, text);
  }
});

test('C3: without a year, a past fact, a live limit, a negated one or a date that does not exist: nothing', () => {
  for (const text of ['Hasta el 30 de junio, los pedidos los firma Luis.', 'El 3 de marzo de 2026 se firmó el acuerdo.',
    'Desde el 3 de marzo de 2026 firma Luis.', 'Válido hasta el 30 de junio de 2027.', 'Hasta el 1/1/2026 el primero y hasta el 1/1/2027 el resto.',
    'El vivero no abre hasta el 3 de marzo de 2026.', 'Vence el 1/1/2026; la prórroga vence el 5 de mayo.', 'Vence el 31/02/2026.',
    'Hasta el final de la obra.', 'Se firmó el 2 de enero de 2026.']) {
    assert.equal(limitPassed(text, NOW), false, text);
  }
});

test('C3: it proposes to set aside, never to withdraw nor to replace', t => {
  const f = rules(t);
  const id = f.add('Hasta el 30 de junio de 2026, los pedidos los firma Luis.');
  assert.equal(f.look(new Date(2026, 5, 30)).kinds.past_date, 0);
  assert.equal(f.look(new Date(2026, 6, 1)).kinds.past_date, 1);
  assert.deepEqual(f.cards('past_date'), [[id]]);
  assert.deepEqual(f.show('past_date').cards[0].answers, ['set_aside', 'reject', 'later']);
});

// ── C4: from whom and from where ───────────────────────────────────────────

test('C4: notes of other persons or projects are not offered to keep one, and it is counted', t => {
  const f = rules(t);
  f.add('La llave del almacén está en recepción');
  f.add('La llave del almacén está en conserjería', {principal: 'berta'});
  f.add('El tractor pasa la revisión en otoño');
  f.add('El tractor pasa la revisión en otoño', {project: 'huerta'});
  const report = f.look();
  assert.deepEqual([report.kinds.repeated, report.kinds.similar, report.apart], [0, 0, 2]);
});

test('C4: a note whose author is not known is not offered either', t => {
  const f = rules(t);
  f.add(TUDELA);
  f.add(TUDELA);
  const db = new DatabaseSync(f.database);
  db.exec('UPDATE records SET principal=NULL');
  db.close();
  const report = f.look();
  assert.deepEqual([report.kinds.repeated, report.apart], [0, 1]);
});

test('C4: two that copy one source say «misma fuente», and nothing says a fact is confirmed', t => {
  const f = rules(t);
  f.add(TUDELA, {source: 'acta:3'});
  f.add(TUDELA, {source: 'acta:3'});
  f.add('La llave del almacén está en recepción', {source: 'acta:4'});
  f.add('La llave del almacén está en conserjería', {source: 'acta:5'});
  f.look();
  assert.match(f.said('repeated')[0], /misma fuente/);
  assert.doesNotMatch(f.said('similar')[0], /misma fuente/);
  const screens = ['repeated', 'similar'].map(kind => f.rulesCli(['ver', kind]).stdout).join('');
  assert.doesNotMatch(screens, /confirmad/i);
});

// ── C5: only notes in force ────────────────────────────────────────────────

test('C5: nothing withdrawn, replaced or set aside is in a proposal or in the count', t => {
  const f = rules(t);
  const gone = [f.add(TUDELA), f.add('La llave del almacén está en recepción'), f.add('El tractor pasa la revisión en otoño')];
  f.add(TUDELA);
  f.add('La llave del almacén está en conserjería');
  f.add('El tractor pasa la revisión en otoño');
  f.main(store => {
    store.execute(scope, 'revoke', {record_id: gone[0], expected_version: 1, reason: 'sintético', idempotency_key: 'r0'});
    store.setAside(scope, 'set_aside', {record_id: gone[1], expected_version: 1}, true);
    store.setAside(scope, 'set_aside', {record_id: gone[2], expected_version: 1}, true);
  });
  const report = f.look();
  assert.deepEqual([report.notes, report.possible, report.kinds.repeated, report.kinds.similar], [3, 3, 0, 0]);
});

test('C5: a note with something new and a withdrawn text inside is left as it is, and not offered', t => {
  const f = rules(t);
  const withdrawn = 'El portón se abre con la clave azul.';
  const mixed = `${withdrawn} El horario del vivero cambia en mayo.`;
  const id = f.add(withdrawn);
  f.add(mixed);
  f.add(mixed);
  f.add(`${withdrawn} El horario del vivero cambia en junio.`);
  f.add('El horario del vivero cambia en mayo. Hasta el 1/1/2026.');
  f.add(`${withdrawn} Vence el 1/1/2026.`);
  f.main(store => store.execute(scope, 'revoke', {record_id: id, expected_version: 1, reason: 'sintético', idempotency_key: 'r0'}));
  const before = f.records();
  const report = f.look();
  assert.deepEqual([report.kinds.repeated, report.kinds.similar, report.kinds.past_date, report.apart, report.other_kind], [0, 0, 1, 0, 0]);
  assert.equal(f.records(), before);
});

test('C5: a card that already waits goes when a text inside its notes is withdrawn later', t => {
  const f = rules(t);
  const withdrawn = 'El portón se abre con la clave azul.';
  const mixed = `${withdrawn} El horario del vivero cambia en mayo.`;
  const id = f.add(withdrawn);
  f.add(mixed);
  f.add(mixed);
  assert.equal(f.look().kinds.repeated, 1);
  f.main(store => store.execute(scope, 'revoke', {record_id: id, expected_version: 1, reason: 'sintético', idempotency_key: 'r0'}));
  assert.equal(f.look().waiting, 0);
});

// ── C6: not asked twice ────────────────────────────────────────────────────

test('C6: a second pass adds nothing, and what was answered is not asked again while its notes do not change', t => {
  const f = rules(t);
  f.add(TUDELA);
  f.add(TUDELA);
  f.add('La llave del almacén está en recepción');
  f.add('La llave del almacén está en conserjería');
  f.add('Vence el 1/1/2026.');
  assert.equal(f.look().added, 3);
  assert.equal(f.look().added, 0);
  f.answer('repeated', () => ({answer: 'reject'}));
  f.answer('similar', () => ({answer: 'both'}));
  f.answer('past_date', () => ({answer: 'reject'}));
  const report = f.look();
  assert.deepEqual([report.added, report.waiting], [0, 0]);
});

test('C6: at most 50 wait, the clearest first, and what is left out is said', t => {
  const f = rules(t);
  for (let i = 0; i < 40; i++) {
    f.add(`Ficha número ${i} del archivo del vivero de arriba con sus datos`, {project: `p${i}`});
    f.add(`Aviso ${i}: vence el 1/1/2026.`, {project: `q${i}`});
  }
  for (let i = 0; i < 20; i++) { f.add(`Copia repetida ${i}`); f.add(`Copia repetida ${i}`); }
  const report = f.look();
  assert.deepEqual([report.waiting, report.kinds.repeated, report.kinds.past_date], [50, 20, 30]);
  assert.ok(report.left_out >= 10);
});

// ── C7: when asked, and what it says ───────────────────────────────────────

test('C7: «cortex ordenar buscar» says what it looked at, and only proposes', t => {
  const f = rules(t);
  f.add(TUDELA);
  f.add(TUDELA);
  f.add('La llave del almacén está en recepción', {principal: 'berta'});
  f.add('La llave del almacén está en conserjería');
  f.add('Vence el 1/1/2026. Clave zurcidora-7731.');
  const before = f.records();
  // Nothing is looked for by any other command.
  assert.match(f.rulesCli(['lista']).stdout, /No hay ninguna propuesta/);
  const run = f.rulesCli(['buscar']);
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /5 notas/);
  assert.match(run.stdout, /parejas de 10/);
  assert.match(run.stdout, /repeated: 1/);
  assert.match(run.stdout, /past_date: 1/);
  assert.match(run.stdout, /1 pareja no se propone[^\n]*personas o proyectos/);
  assert.match(run.stdout, /Sin modelo: no se han buscado contradicciones/);
  assert.doesNotMatch(run.stdout, /zurcidora|Tudela/);
  assert.equal(f.records(), before);
  const json = JSON.parse(f.rulesCli(['buscar', '--json']).stdout);
  assert.deepEqual([json.notes, json.possible, json.added, json.apart, json.contradictions], [5, 10, 0, 1, 'not_searched']);
});

test('C7: what a note says goes behind the margin in the remarks of a card', t => {
  const f = rules(t);
  f.add('La llave del almacén está en recepción');
  f.add('La llave del almacén está en \u202eHuella');
  f.look();
  const run = f.rulesCli(['ver', 'similar']);
  assert.equal(run.status, 0, run.stderr);
  assert.doesNotMatch(run.stdout, /\u202e/);
  assert.match(run.stdout, /\n {2}\| [^\n]*recepción → /);
});

test('C7: a thousand notes in under ten seconds', t => {
  const f = rules(t);
  const places = ['Tudela', 'Lerín', 'Olite', 'Sesma', 'Falces', 'Peralta', 'Cascante', 'Corella'];
  f.main(store => {
    for (let i = 0; i < 1000; i++) {
      const text = i % 10 === 0 ? `Copia del aviso ${Math.floor(i / 100)} para el almacén` :
        i % 10 === 1 ? `Permiso ${i} del vivero: vence el 1/1/2026.` :
        `El pedido ${i} para ${places[i % 8]} sale el día ${i % 28 + 1} con la furgoneta del vivero`;
      store.execute(scope, 'observe', {source_ref: 'carga:invented', observed_at: OBSERVED, text, idempotency_key: `k${i}`});
    }
    const id = (store.execute(scope, 'observe', {source_ref: 'carga:invented', observed_at: OBSERVED,
      text: 'La clave del portón es azul.', idempotency_key: 'w'}) as {record_id: string}).record_id;
    store.execute(scope, 'revoke', {record_id: id, expected_version: 1, reason: 'sintético', idempotency_key: 'rw'});
  });
  const {report, seconds} = f.timed();
  t.diagnostic(`${seconds.toFixed(2)} s of CPU, ${report.compared} of ${report.possible} pairs, ${report.left_out} left out`);
  assert.equal(report.notes, 1000);
  assert.equal(report.waiting, 50);
  measured(t, seconds * 1000, 10_000, 'processor time of buscar, short notes');
});

test('C7: a thousand notes of some 300 words in under ten seconds', t => {
  const f = rules(t);
  // Invented words drawn by a fixed series, so that the notes are the same every time and no two are alike.
  let seed = 7;
  const word = () => `w${(seed = (seed * 48271) % 2147483647) % 20000}`;
  f.main(store => {
    for (let i = 0; i < 1000; i++) {
      store.execute(scope, 'observe', {source_ref: 'carga:invented', observed_at: OBSERVED,
        text: Array.from({length: 300}, word).join(' '), idempotency_key: `k${i}`});
    }
  });
  const {report, seconds} = f.timed();
  t.diagnostic(`${seconds.toFixed(2)} s of CPU, ${report.compared} of ${report.possible} pairs`);
  assert.deepEqual([report.notes, report.waiting], [1000, 0]);
  measured(t, seconds * 1000, 10_000, 'processor time of buscar, notes of 300 words');
});

// Long notes are compared as short ones: two words far apart are still found, and three are still too many.
test('C2: in notes of 300 words, two words far apart are found and three are not', t => {
  const f = rules(t);
  const words = (prefix: string) => Array.from({length: 300}, (_, i) => `${prefix}${i}`);
  const changed = (all: string[], at: number[]) => all.map((word, i) => at.includes(i) ? `otra${i}` : word).join(' ');
  const two = words('a'), three = words('b'), moved = words('c');
  const ids = [f.add(two.join(' ')), f.add(changed(two, [0, 299]))];
  f.add(three.join(' '));
  f.add(changed(three, [0, 150, 299]));
  // One taken out near the start and one added near the end.
  const shifted = [f.add(moved.join(' ')), f.add([...moved.slice(0, 5), ...moved.slice(6, 290), 'nueva', ...moved.slice(290)].join(' '))];
  // Two taken out, far apart: every word after the first sits one or two places away from where it was.
  const fewer = words('d');
  const short = [f.add(fewer.join(' ')), f.add(fewer.filter((_, i) => i !== 3 && i !== 296).join(' '))];
  f.look();
  assert.deepEqual(f.cards('similar'), [shifted, ids, short]);
});

// ── What the tests above let through ───────────────────────────────────────

test('C1: the same accented text written in two Unicode forms is the very same note', t => {
  const f = rules(t);
  const text = 'La reunión de Lerín es el miércoles.';
  f.add(text);
  f.add(text.normalize('NFD'));
  const report = f.look();
  assert.deepEqual([report.kinds.repeated, report.kinds.similar], [1, 0]);
});

test('C2: three words changed are too many, also with plenty in common and when the pair is read', t => {
  const f = rules(t);
  // Two words taken out and one changed: the shorter note has one word of its own, so the pair is read.
  const longer = 'El camión del vivero sale de Tudela cada lunes por la mañana con las plantas y las macetas';
  f.add(longer);
  f.add('El camión del vivero sale de Olite lunes por la mañana con las plantas y macetas');
  f.add('La barca del molino cruza el río los sábados por la tarde con los sacos y las cajas');
  f.add('La barca del molino cruza el canal los sábados por la tarde con los sacos y las cajas');
  const report = f.look();
  assert.ok(report.compared >= 2);
  assert.equal(report.kinds.similar, 1);
});

test('C2: of several ways of writing one text, only the oldest gets the card with another word', t => {
  const f = rules(t);
  const a = f.add('La llave del almacén está en recepción');
  const b = f.add('la llave del almacén está en recepción');
  const c = f.add('La llave del almacén está en conserjería');
  f.look();
  assert.deepEqual(f.cards('similar'), [[a, b], [a, c]]);
});

test('C4: a pair with a withdrawn text inside is not counted among the ones left apart', t => {
  const f = rules(t);
  const withdrawn = 'El portón se abre con la clave azul.';
  const id = f.add(withdrawn);
  f.add(`${withdrawn} El horario del vivero cambia en mayo.`);
  f.add(`${withdrawn} El horario del vivero cambia en junio.`, {principal: 'berta'});
  f.add(`${withdrawn} El horario del vivero cambia en julio.`, {kind: 'regla'});
  f.main(store => store.execute(scope, 'revoke', {record_id: id, expected_version: 1, reason: 'sintético', idempotency_key: 'r0'}));
  const report = f.look();
  assert.deepEqual([report.apart, report.other_kind], [0, 0]);
});

test('C5: a note that was replaced is not in a proposal or in the count', t => {
  const f = rules(t);
  const old = f.add(TUDELA);
  f.add(TUDELA);
  const {proposal_id, payload_hash} = f.queue(store => store.create(scope, 'correct', {record_id: old, expected_version: 1,
    text: 'La llave del almacén está en recepción.', reason: 'sintético', provenance: {source_ref: 'acta:invented', observed_at: OBSERVED},
    idempotency_key: 'c0'}));
  f.main(main => f.queue(store => store.accept(proposal_id, payload_hash, scope, {main, identityExpired: () => false})));
  const report = f.look();
  assert.deepEqual([report.notes, report.possible, report.kinds.repeated, report.kinds.similar], [2, 1, 0, 0]);
});

test('C6: when not all fit, passed dates go before notes with a few words changed', t => {
  const f = rules(t);
  for (let i = 0; i < 30; i++) {
    f.add(`Ficha ${i} del archivo del vivero de arriba`, {project: `p${i}`});
    f.add(`Ficha ${i} del archivo del vivero de abajo`, {project: `p${i}`});
    f.add(`Aviso ${i}: vence el 1/1/2026.`, {project: `q${i}`});
  }
  const report = f.look();
  assert.deepEqual([report.waiting, report.kinds.past_date, report.kinds.similar], [50, 30, 20]);
});

// ── Cards that stop being so ───────────────────────────────────────────────

test('C1: when a copy a person approved arrives, the cards of the group that waited give way to the new ones', t => {
  const f = rules(t);
  const a = f.add(TUDELA), b = f.add(TUDELA);
  f.look();
  assert.deepEqual(f.cards('repeated'), [[a, b]]);
  const c = f.add(TUDELA);
  f.approved(c);
  f.look();
  assert.deepEqual(f.cards('repeated'), [[c, a], [c, b]]);
  // And when one already in the card is the one approved, it goes to the front.
  const d = f.add('Vence el aviso del molino en mayo'), e = f.add('Vence el aviso del molino en mayo');
  f.look();
  f.approved(e);
  f.look();
  assert.deepEqual(f.cards('repeated').filter(card => card.includes(d)), [[e, d]]);
});

test('C2: a card of almost equal ones built on a copy that no longer stays gives way too', t => {
  const f = rules(t);
  const a = f.add('La llave del almacén está en recepción');
  const x = f.add('La llave del almacén está en conserjería');
  f.look();
  assert.deepEqual(f.cards('similar'), [[a, x]]);
  const c = f.add('La llave del almacén está en recepción');
  f.approved(c);
  f.look();
  assert.deepEqual(f.cards('similar'), [[x, c]]);
});

test('C5: at no moment does a card with a withdrawn text inside wait, not even between two writes', t => {
  const f = rules(t);
  const withdrawn = 'El portón se abre con la clave azul.';
  const mixed = `${withdrawn} El horario del vivero cambia en mayo.`;
  const id = f.add(withdrawn);
  const held = [f.add(mixed), f.add(mixed)];
  f.main(store => store.execute(scope, 'revoke', {record_id: id, expected_version: 1, reason: 'sintético', idempotency_key: 'r0'}));
  const seen: string[] = [];
  f.open((tidy, main) => {
    const write = tidy.transaction.bind(tidy);
    // What a cut right after this write would leave.
    tidy.transaction = <T>(apply: () => T): T => {
      const value = write(apply);
      const db = new DatabaseSync(f.proposals);
      seen.push(...db.prepare("SELECT notes FROM tidy_proposals WHERE state='waiting'").all().map(row => String(row.notes)));
      db.close();
      return value;
    };
    searchNotes(tidy, main, scope, NOW);
  });
  assert.deepEqual(seen.filter(notes => held.some(note => notes.includes(note))), []);
});

test('C6: with more candidates than one call takes, «lista» says as many left out as «buscar»', t => {
  const f = rules(t);
  f.main(store => {
    // Four thousand writes waiting for the disk each would take a minute, and nothing here is about the disk.
    (store as unknown as {db: DatabaseSync}).db.exec('PRAGMA synchronous=OFF');
    for (let i = 0; i < 4150; i++) {
      store.execute(scope, 'observe', {source_ref: 'carga:invented', observed_at: OBSERVED, text: TUDELA, idempotency_key: `k${i}`});
    }
  });
  const report = f.look();
  assert.deepEqual([report.waiting, report.left_out], [50, 4099]);
  assert.equal(f.open((tidy, main) => tidy.summary(main, scope)).left_out, 4099);
});

test('C2: words that change places may change the sense, and it is said', t => {
  const f = rules(t);
  f.add('Desde mayo Ana debe veinte euros del vivero a Luis');
  f.add('Desde mayo Luis debe veinte euros del vivero a Ana');
  f.add('La reunión del vivero es siempre aquí los lunes');
  f.add('La reunión del vivero es aquí siempre los lunes');
  f.look();
  const lines = f.said('similar');
  assert.equal(lines.length, 2);
  for (const line of lines) assert.match(line, /puede cambiar el sentido[^\n]*orden/i);
});

test('C3: a later limit written with dots or with a time is not overlooked', () => {
  for (const text of ['Vence el 1/1/2026, prorrogado hasta el 1.1.2027.', 'Vence el 1/1/2026 y la prórroga vence el 2027-06-30T10:00.',
    'Caduca el 1/1/2026; el nuevo es válido hasta el 2027/06/30.']) {
    assert.equal(limitPassed(text, NOW), false, text);
  }
});

test('C6: a card of a model about a copy stays, since the rules would not make it again', t => {
  const f = rules(t);
  f.add(TUDELA);
  const copy = f.add(TUDELA);
  const other = f.add('Las entregas a Tudela son ahora los jueves por la mañana.');
  f.open((tidy, main) => tidy.propose(main, scope, {model: 'invented-1'},
    [{kind: 'contradiction', reason: 'conflict', notes: [{record_id: copy, version: 1}, {record_id: other, version: 1}]}]));
  f.look();
  assert.deepEqual(f.cards('contradiction'), [[copy, other]]);
});
