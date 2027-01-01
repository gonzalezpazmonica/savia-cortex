// SC-035: the control questions of a person. Invented data only; every step is a public command or a tool of the conversation.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test, type TestContext } from 'node:test';
import { conversation } from './support/conversation.ts';
import { HANG_MS } from './support/hang.ts';
import type { Json } from './support/proposals.ts';
import { cli, observation, ok, revocation, workspace, type Workspace } from './support/sc014.ts';

const ASK = 'horario del taller';
const OPENS = 'El horario del taller inventado: abre a las 8.';

function world(t: TestContext, w: Workspace = workspace(t)) {
  let keys = 0;
  const note = (text: string, db = w.db): string => ok(w, 'observe', observation(`k${++keys}`, text), db).record_id;
  const controls = (verb: string, args: string[] = [], db = w.db) =>
    cli(w, ['controles', verb, w.scope, db, ...(verb === 'pasar' || verb === 'lista' ? [] : [w.proposals]), ...args], '');
  const done = (verb: string, args: string[] = [], db = w.db): Json => {
    const run = controls(verb, args, db);
    assert.equal(run.status, 0, run.stdout + run.stderr);
    return JSON.parse(run.stdout);
  };
  const keep = (args: string[], db = w.db): Json => {
    const draft = done('guardar', args, db);
    return done('aceptar', [draft.draft_id], db);
  };
  const run = (db = w.db): {status: number | null; report: Json; text: string} => {
    const json = controls('pasar', ['--json'], db);
    return {status: json.status, report: JSON.parse(json.stdout || 'null'), text: controls('pasar', [], db).stdout};
  };
  // A restore into a new path needs the withdrawal ledger of the source beside it.
  const beside = (name: string) => {
    const path = join(w.dir, name);
    copyFileSync(`${w.db}.withdrawn`, `${path}.withdrawn`);
    return path;
  };
  // And the watermark of the copy, as for any restore.
  const restore = (set: string, path: string, args: string[] = []) => cli(w, ['restore-set', w.scope, path, ...args], {directory: set},
    {CORTEX_WITHDRAWAL_WATERMARK: JSON.parse(readFileSync(join(set, 'manifest.json'), 'utf8')).watermark});
  return {w, note, controls, done, keep, run, beside, restore};
}

// The line that restore and join write at their end.
const reportIn = (stderr: string): Json | undefined =>
  stderr.split('\n').filter(line => line.startsWith('{')).map(line => JSON.parse(line) as Json).find(line => line.warning === 'CONTROL_QUESTIONS');

test('C1: a question is made from a real search, waits for a yes, and is not used before it', t => {
  const {note, done, run} = world(t);
  const opens = note(OPENS);
  note('La luz inventada se paga en enero.');
  const draft = done('guardar', ['--encontrar', ASK]);
  assert.equal(draft.state, 'PENDING');
  assert.deepEqual([draft.question, draft.read, draft.expected], [ASK, 'find', [opens]]);
  assert.equal(run().report.total, 0, 'nothing that waits for a yes is asked');
  assert.equal(done('pendientes').drafts.length, 1);
  done('aceptar', [draft.draft_id]);
  assert.equal(done('pendientes').drafts.length, 0);
  const [held] = done('lista').questions;
  assert.deepEqual([held.question, held.read, held.expected, held.absent], [ASK, 'find', [opens], []]);
  const {status, report} = run();
  assert.equal(status, 0);
  assert.deepEqual([report.total, report.changed, report.results[0].outcome], [1, 0, 'same']);
});

test('C2: each question is the same or different, with the reference that is missing or too many, and no text of a note', t => {
  const {note, keep, run} = world(t);
  const oldest = note('turno de guardia inventado, nota cero');
  const first = note('turno de guardia inventado, nota uno');
  for (let i = 2; i <= 10; i++) note(`turno de guardia inventado, nota ${i}`);
  // Ten come out, newest first: the oldest is left out, and must stay out.
  keep(['--buscar', 'turno de guardia', '--espera', first, '--sin', oldest]);
  assert.equal(run().status, 0);
  note('turno de guardia inventado, nota once');
  const missing = run();
  assert.equal(missing.status, 1);
  assert.deepEqual([missing.report.changed, missing.report.results[0].outcome], [1, 'changed']);
  assert.deepEqual([missing.report.results[0].missing, missing.report.results[0].extra], [[first], []]);
  assert.ok(missing.text.includes('turno de guardia') && missing.text.includes(first));
  assert.ok(!missing.text.includes('nota uno') && !JSON.stringify(missing.report).includes('nota uno'));
});

test('C2: a note that must not come out and does is said', t => {
  const {w, note, keep, run} = world(t);
  const oldest = note('turno de guardia inventado, nota cero');
  const newer: string[] = [];
  for (let i = 1; i <= 10; i++) newer.push(note(`turno de guardia inventado, nota ${i}`));
  keep(['--buscar', 'turno de guardia', '--espera', newer[9]!, '--sin', oldest]);
  ok(w, 'revoke', revocation('out', newer[0]!));
  const {status, report} = run();
  assert.equal(status, 1);
  assert.deepEqual([report.results[0].missing, report.results[0].extra], [[], [oldest]]);
});

test('C3: restoring an old copy says which question no longer answers, and what is missing', t => {
  const {w, note, keep, beside, restore} = world(t);
  note('La luz inventada se paga en enero.');
  const old = join(w.dir, 'copia-vieja');
  ok(w, 'export-set', {directory: old});
  const opens = note(OPENS);
  keep(['--encontrar', ASK]);
  const back = beside('back.sqlite');
  const restored = restore(old, back, ['--compare-with', w.db]);
  assert.equal(restored.status, 0, restored.stderr);
  const report = reportIn(restored.stderr)!;
  assert.deepEqual([report.compared, report.changed], [true, 1]);
  const [result] = report.results;
  assert.deepEqual([result.question, result.before, result.outcome, result.missing], [ASK, 'same', 'changed', [opens]]);
  assert.ok(!restored.stderr.includes('abre a las 8'));
});

test('C3: a restore compares the questions of the copy, and says that it could not when it fails', t => {
  const {w, note, keep, beside, restore} = world(t);
  note(OPENS);
  keep(['--encontrar', ASK]);
  const set = join(w.dir, 'copia');
  ok(w, 'export-set', {directory: set});
  const good = restore(set, beside('good.sqlite'));
  assert.deepEqual([good.status, reportIn(good.stderr)?.compared, reportIn(good.stderr)?.changed], [0, true, 0]);
  const part = join(set, readdirSync(set).find(name => name.startsWith('part-'))!);
  writeFileSync(part, readFileSync(part, 'utf8').replace('abre', 'cierra'));
  const bad = restore(set, beside('bad.sqlite'));
  assert.equal(bad.status, 1);
  assert.equal(reportIn(bad.stderr)?.compared, false);
  // A refusal goes on being one line.
  assert.equal(JSON.parse(bad.stderr).error, 'INVALID_BUNDLE');
});

test('C3: a migration of the schema asks them before and after, and says when it could not', t => {
  const {w, note, keep} = world(t);
  const opens = note(OPENS);
  keep(['--buscar', 'horario del taller']);
  const old = (sql: string) => {
    const db = new DatabaseSync(w.db);
    try { db.exec(`PRAGMA user_version = 9; DELETE FROM cortex_meta WHERE key='restore_mark'; ${sql}`); } finally { db.close(); }
  };
  // A migration that stops half way.
  old("CREATE TRIGGER broken BEFORE INSERT ON cortex_meta BEGIN SELECT RAISE(ABORT, 'invented fault'); END");
  const failed = cli(w, ['observe', w.scope, w.db], observation('after', 'otra nota inventada'));
  assert.equal(failed.status, 1);
  assert.equal(reportIn(failed.stderr)?.compared, false);
  // One that spoils a note.
  old(`DROP TRIGGER broken; CREATE TRIGGER spoils AFTER INSERT ON cortex_meta BEGIN UPDATE records SET text='otra cosa' WHERE id='${opens}'; END`);
  const migrated = cli(w, ['observe', w.scope, w.db], observation('after', 'otra nota inventada'));
  assert.equal(migrated.status, 0, migrated.stderr);
  const report = reportIn(migrated.stderr)!;
  assert.deepEqual([report.operation, report.compared, report.changed, report.results[0].missing], ['migrate', true, 1, [opens]]);
});

// Two memories of a person, each with its state directory.
function joined(t: TestContext) {
  const main = world(t);
  const other = world(t);
  const script = (verb: string, ...more: string[]) => spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', '--experimental-strip-types',
    join(import.meta.dirname, '..', 'scripts/join_stores.ts'), verb, '--to', main.w.scope, main.w.db, main.w.state, '--from', other.w.scope, other.w.db,
    other.w.state, ...more], {encoding: 'utf8', timeout: HANG_MS, env: {...process.env, CORTEX_STATE_DIR: main.w.state}});
  const apply = () => {
    const summary = JSON.parse(script('summary', '--json').stdout);
    const backup = join(main.w.dir, 'copies');
    mkdirSync(backup, {mode: 0o700});
    return script('apply', '--confirm', summary.fingerprint, '--backup', backup, '--json');
  };
  return {main, other, script, apply};
}

test('C3, C6: joining carries the questions of the source and says how every one answers after it', t => {
  const {main, other, apply} = joined(t);
  main.note('La luz inventada la paga el taller.');
  main.keep(['--buscar', 'paga el taller']);
  const opens = other.note(OPENS);
  other.keep(['--encontrar', ASK]);
  const done = apply();
  assert.equal(done.status, 0, done.stdout + done.stderr);
  const report = reportIn(done.stderr)!;
  assert.deepEqual([report.operation, report.compared, report.total, report.changed], ['join', true, 2, 0]);
  const {report: after} = main.run();
  assert.deepEqual(after.results.map((row: Json) => [row.question, row.outcome]).sort(), [['horario del taller', 'same'], ['paga el taller', 'same']]);
  assert.deepEqual(main.done('lista').questions.find((row: Json) => row.question === ASK).expected, [opens]);
});

test('C3: a join that fails half way says that it could not compare', t => {
  const {main, other, apply} = joined(t);
  main.note('La luz inventada la paga el taller.');
  main.keep(['--buscar', 'paga el taller']);
  other.note(OPENS);
  const db = new DatabaseSync(main.w.db);
  db.exec("CREATE TRIGGER broken BEFORE INSERT ON records BEGIN SELECT RAISE(ABORT, 'invented fault'); END");
  db.close();
  const failed = apply();
  assert.equal(failed.status, 1);
  assert.equal(reportIn(failed.stderr)?.compared, false);
});

test('C4: a note that was withdrawn or set aside on purpose does not break the question, which offers to update what it expects', t => {
  const {w, note, keep, run, done} = world(t);
  const opens = note(OPENS);
  const closes = note('El horario del taller inventado: cierra los lunes.');
  const kept = keep(['--encontrar', ASK]);
  ok(w, 'revoke', revocation('gone', opens));
  assert.equal(cli(w, ['set-aside', w.scope, w.db, closes, '--version', '1', '--yes'], '').status, 0);
  const {status, report, text} = run();
  assert.equal(status, 0);
  assert.equal(report.changed, 0);
  assert.equal(report.results[0].outcome, 'expected_left');
  assert.deepEqual(report.results[0].left.map((row: Json) => row.how).sort(), ['set_aside', 'withdrawn']);
  assert.ok(text.includes('la nota esperada se retiró') && text.includes(`controles actualizar`) && text.includes(kept.id), text);
  for (const word of ['abre a las 8', 'cierra los lunes']) assert.ok(!text.includes(word) && !JSON.stringify(report).includes(word));
  // The update is a proposal too.
  const opensAgain = note('El horario del taller inventado: abre a las 9.');
  const draft = done('actualizar', [kept.id]);
  assert.deepEqual([draft.state, draft.expected], ['PENDING', [opensAgain]]);
  assert.equal(run().report.results[0].outcome, 'expected_left');
  done('aceptar', [draft.draft_id]);
  assert.equal(run().report.results[0].outcome, 'same');
});

test('C6: the questions travel in the copy in parts, not in the one file, and not when asked to leave them out', t => {
  const {w, note, keep, done, run, beside, restore} = world(t);
  note(OPENS);
  // A question that no note says word for word, so that finding it in a file means the question is there.
  const asked = 'taller, horario';
  keep(['--encontrar', asked]);
  assert.ok(!JSON.stringify(ok(w, 'export', {history: true})).includes(asked));
  const without = join(w.dir, 'sin');
  ok(w, 'export-set', {directory: without, control_questions: false});
  const bytes = (dir: string) => readdirSync(dir).map(name => readFileSync(join(dir, name), 'utf8')).join('');
  assert.ok(!bytes(without).includes(asked) && !bytes(without).includes('control_questions'));
  const set = join(w.dir, 'copia');
  ok(w, 'export-set', {directory: set});
  assert.equal(JSON.parse(cli(w, ['check-set', w.scope], {directory: set}).stdout).sections.control_questions, 1);
  const back = beside('back.sqlite');
  const restored = restore(set, back);
  assert.equal(restored.status, 0, restored.stderr);
  assert.deepEqual(done('lista', [], back).questions, done('lista').questions);
  assert.equal(run(back).status, 0);
});

test('C6: a question that says what was withdrawn keeps its references and loses its text, also in the copy', t => {
  const {w, note, keep, run, done} = world(t);
  const secret = note('la zarzaparrilla cobalto');
  note('El sótano inventado guarda la zarzaparrilla cobalto, junto a la puerta.');
  keep(['--buscar', 'la zarzaparrilla cobalto']);
  ok(w, 'revoke', revocation('gone', secret));
  const {report, text} = run();
  assert.ok(!text.includes('zarzaparrilla') && !JSON.stringify(report).includes('zarzaparrilla'));
  assert.ok(!JSON.stringify(done('lista')).includes('zarzaparrilla'));
  const set = join(w.dir, 'copia');
  ok(w, 'export-set', {directory: set});
  assert.equal(JSON.parse(cli(w, ['check-set', w.scope], {directory: set}).stdout).sections.control_questions, undefined);
});

test('the health check names a question that is not well formed', t => {
  const {w, note, keep} = world(t);
  note(OPENS);
  const {id} = keep(['--encontrar', ASK]);
  assert.equal(cli(w, ['check', w.scope, w.db], '').status, 0);
  const db = new DatabaseSync(w.db);
  db.exec("UPDATE control_questions SET expected='not a list'");
  db.close();
  const bad = cli(w, ['check', w.scope, w.db], '');
  assert.equal(bad.status, 1);
  assert.deepEqual(JSON.parse(bad.stdout).problems.map((row: Json) => [row.code, row.record_id]), [['CONTROL_QUESTION_INVALID', id]]);
});

test('C7: by MCP the questions are run, and making one only leaves it in the tray', async t => {
  const {w, note, done, run} = world(t);
  const opens = note(OPENS);
  const s = await conversation(t, {scopePath: w.scope, database: w.db, proposals: w.proposals}, {flags: ['--controls']});
  const draft = await s.call('cortex_control_propose', {question: ASK, read: 'find'});
  assert.deepEqual([draft.state, draft.expected], ['PENDING', [opens]]);
  assert.equal((await s.call('cortex_control_check')).total, 0);
  assert.equal(run().report.total, 0);
  done('aceptar', [draft.draft_id]);
  const checked = await s.call('cortex_control_check');
  assert.deepEqual([checked.total, checked.changed, checked.results[0].outcome], [1, 0, 'same']);
  assert.ok(!JSON.stringify(checked).includes('abre a las 8'));
  const remove = await s.call('cortex_control_propose', {replaces: checked.results[0].id, remove: true});
  assert.equal(remove.state, 'PENDING');
  assert.equal((await s.call('cortex_control_check')).total, 1);
});

test('the daily copy brings the questions back and says how they answer', t => {
  const {w, note, keep} = world(t);
  note(OPENS);
  keep(['--encontrar', ASK]);
  const daily = join(w.dir, 'copias');
  mkdirSync(daily, {mode: 0o700});
  const script = (...args: string[]) => spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', '--experimental-strip-types',
    join(import.meta.dirname, '..', 'scripts/copia_diaria.ts'), ...args, '--destino', daily], {encoding: 'utf8', timeout: HANG_MS,
    env: {...process.env, CORTEX_STATE_DIR: w.state}});
  assert.equal(script('copiar', w.scope, w.db).status, 0);
  const back = script('recuperar', w.scope, join(w.dir, 'back.sqlite'), '--compare-with', w.db);
  assert.equal(back.status, 0, back.stdout + back.stderr);
  assert.deepEqual([reportIn(back.stderr)?.compared, reportIn(back.stderr)?.changed], [true, 0]);
});

// SC-014 rule 5: the tools that propose answer for a withdrawn text as for any other.
test('B1: by MCP a proposal answers the same for a withdrawn text as for one never saved', async t => {
  const {w, note, keep} = world(t);
  const secret = note('la zarzaparrilla cobalto');
  const cellar = note('El sótano inventado guarda la zarzaparrilla cobalto, junto a la puerta.');
  const {id} = keep(['--buscar', 'la zarzaparrilla cobalto']);
  ok(w, 'revoke', revocation('gone', secret));
  const s = await conversation(t, {scopePath: w.scope, database: w.db, proposals: w.proposals}, {flags: ['--controls']});
  const said = async (question: string) => {
    const draft = await s.call('cortex_control_propose', {question, read: 'search', expect: [], absent: [cellar]});
    return [draft.state, draft.question === question, Object.keys(draft).sort()];
  };
  assert.deepEqual(await said('la zarzaparrilla cobalto'), await said('la zarzaparrilla verde'));
  // The text of a stored question is another matter: whoever asks did not give it.
  const remove = await s.call('cortex_control_propose', {replaces: id, remove: true});
  assert.deepEqual([remove.state, remove.question], ['PENDING', null]);
  const change = await s.call('cortex_control_propose', {replaces: id});
  assert.deepEqual([change.state, change.question], ['PENDING', null]);
});

// A report written after an operation says no text that any database that took part knows as withdrawn.
test('B2: a restore with an old ledger writes no text that the database to compare with knows as withdrawn', t => {
  const {w, note, keep, done, beside, restore} = world(t);
  const secret = note('la zarzaparrilla cobalto');
  const cellar = note('El sótano inventado guarda la zarzaparrilla cobalto, junto a la puerta.');
  const {id} = keep(['--buscar', 'la zarzaparrilla cobalto', '--espera', cellar]);
  // Ten newer notes: the expected one is past what is looked at, so the question is in the report.
  for (let i = 1; i <= 10; i++) note(`Estante ${i} inventado de la zarzaparrilla cobalto, vacío.`);
  const set = join(w.dir, 'copia');
  ok(w, 'export-set', {directory: set});
  // The ledger of the day of the copy, before anything was withdrawn.
  const kept = beside('kept.sqlite');
  const gone = beside('gone.sqlite');
  ok(w, 'revoke', revocation('gone', secret));
  const check = (path: string) => {
    const restored = restore(set, path, ['--compare-with', w.db]);
    assert.equal(restored.status, 0, restored.stderr);
    const report = reportIn(restored.stderr)!;
    assert.deepEqual(report.results.map((row: Json) => [row.question, row.outcome]), [[null, 'changed']]);
    assert.ok(!restored.stderr.includes('zarzaparrilla'), restored.stderr);
  };
  // The database to compare with asks the question.
  check(kept);
  // And it does not have it any more: it is only in the copy.
  done('aceptar', [done('borrar', [id]).draft_id]);
  check(gone);
});

test('B3: a join names the questions of the source that do not enter, in the summary and in the report', t => {
  const {main, other, script, apply} = joined(t);
  // The same note in both: a question that expects it asks the same once its identifier is that of the destination.
  main.note(OPENS);
  other.note(OPENS);
  main.note('La luz inventada se paga en enero.');
  other.note('La luz inventada se paga en enero.');
  main.keep(['--buscar', 'luz inventada']);
  other.keep(['--buscar', 'luz inventada']);
  // The same question, with other notes expected.
  const mine = main.keep(['--encontrar', ASK]);
  other.note('El horario del taller inventado: cierra los lunes.');
  const theirs = other.keep(['--encontrar', ASK]);
  // And one whose text the source withdrew.
  const secret = other.note('la zarzaparrilla cobalto');
  other.note('El sótano inventado guarda la zarzaparrilla cobalto, junto a la puerta.');
  const withheld = other.keep(['--buscar', 'la zarzaparrilla cobalto']);
  ok(other.w, 'revoke', revocation('gone', secret));
  const left = [{id: theirs.id, why: 'asked_with_other_notes', kept: mine.id}, {id: withheld.id, why: 'says_withdrawn'}];
  const summary = JSON.parse(script('summary', '--json').stdout);
  assert.deepEqual(summary.control_questions_left_out, left);
  const text = script('summary').stdout;
  assert.ok(text.includes('Preguntas de control del origen que no entran: 2') && text.includes(theirs.id) && text.includes(mine.id), text);
  const done = apply();
  assert.equal(done.status, 0, done.stdout + done.stderr);
  assert.deepEqual(reportIn(done.stderr)?.left_out, left);
  assert.ok(!done.stderr.includes('zarzaparrilla') && !text.includes('zarzaparrilla'));
});

const SECRET = 'la zarzaparrilla cobalto';
const MENTIONS = 'El sótano inventado guarda la zarzaparrilla cobalto, junto a la puerta.';
// What the table holds, as `lista` hides the text of a question that says something withdrawn.
const questionsIn = (path: string) => {
  const db = new DatabaseSync(path, {readOnly: true});
  try { return db.prepare('SELECT question FROM control_questions').all().map(row => String(row.question)); } finally { db.close(); }
};

test('B4: restoring a copy made before a withdrawal does not bring back a question that says it', t => {
  const {w, note, keep, beside, restore} = world(t);
  const secret = note(SECRET);
  note(MENTIONS);
  note(OPENS);
  keep(['--buscar', SECRET]);
  keep(['--encontrar', ASK]);
  const set = join(w.dir, 'copia');
  ok(w, 'export-set', {directory: set});
  ok(w, 'revoke', revocation('gone', secret));
  const back = beside('back.sqlite');
  const restored = restore(set, back);
  assert.equal(restored.status, 0, restored.stderr);
  assert.deepEqual(questionsIn(back), [ASK]);
});

test('B4: a join takes no question that says what the source or the destination withdrew', t => {
  for (const who of ['source', 'destination'] as const) {
    const {main, other, apply} = joined(t);
    main.note('La luz inventada se paga en enero.');
    other.note(MENTIONS);
    other.note(OPENS);
    const withdrawing = who === 'source' ? other : main;
    const secret = withdrawing.note(SECRET);
    other.keep(['--buscar', SECRET]);
    other.keep(['--encontrar', ASK]);
    ok(withdrawing.w, 'revoke', revocation('gone', secret));
    const done = apply();
    assert.equal(done.status, 0, done.stdout + done.stderr);
    assert.deepEqual(questionsIn(main.w.db), [ASK], who);
  }
});

test('B4: a proposal is not accepted once its text was withdrawn, or a note it expects is not in use', t => {
  const {w, note, controls, done} = world(t);
  const secret = note(SECRET);
  note(MENTIONS);
  const quoting = done('guardar', ['--buscar', SECRET]);
  const opens = note(OPENS);
  const stale = done('guardar', ['--encontrar', ASK]);
  ok(w, 'revoke', revocation('gone', secret));
  ok(w, 'revoke', revocation('away', opens));
  for (const [draft, code] of [[quoting, 'WITHDRAWN_BEFORE'], [stale, 'STALE_VERSION']] as const) {
    const run = controls('aceptar', [draft.draft_id]);
    assert.equal(run.status, 1, run.stdout);
    assert.equal(JSON.parse(run.stderr.trim().split('\n').at(-1)!).error, code);
  }
  assert.deepEqual(questionsIn(w.db), []);
});

test('B4: a question that joins expects its notes under the identifiers they have in the destination', t => {
  const {main, other, apply} = joined(t);
  const here = main.note(OPENS);
  const there = other.note(OPENS);
  assert.notEqual(here, there);
  other.keep(['--encontrar', ASK]);
  const done = apply();
  assert.equal(done.status, 0, done.stdout + done.stderr);
  assert.deepEqual(main.done('lista').questions.map((row: Json) => row.expected), [[here]]);
  assert.equal(main.run().report.results[0].outcome, 'same');
});

test('B5: the order that the contract of the copy says for the control questions is the one they are written in', t => {
  const {w, note, keep} = world(t);
  note(OPENS);
  // Enough of them that their random identifiers do not come out sorted by chance.
  const kept = ['taller', 'horario', 'inventado', 'abre', 'taller, horario', 'horario inventado'].map(asked => keep(['--encontrar', asked]).id);
  const set = join(w.dir, 'copia');
  ok(w, 'export-set', {directory: set});
  const written = readdirSync(set).filter(name => name.startsWith('part-')).sort()
    .map(name => JSON.parse(readFileSync(join(set, name), 'utf8'))).filter(part => part.section === 'control_questions')
    .flatMap(part => part.items.map((item: Json) => item.id));
  const row = readFileSync(join(import.meta.dirname, '../docs/contracts/backup-set-v5.md'), 'utf8')
    .split('\n').find(line => line.startsWith('| `control_questions` |'))!;
  const order = row.split('|').at(-2)!.trim();
  assert.ok(order === 'When it was written' || order === '`id`', order);
  assert.deepEqual(written, order === '`id`' ? [...kept].sort() : kept);
});

test('N1: export-set says how many control questions the copy carries', t => {
  const {w, note, keep} = world(t);
  note(OPENS);
  keep(['--encontrar', ASK]);
  assert.equal(ok(w, 'export-set', {directory: join(w.dir, 'copia')}).control_questions, 1);
  assert.equal(ok(w, 'export-set', {directory: join(w.dir, 'sin'), control_questions: false}).control_questions, undefined);
});

test('N2: naming too many notes for a question is an invalid argument, in the terminal and by MCP', async t => {
  const {w, note, controls} = world(t);
  note(OPENS);
  const many = Array.from({length: 11}, (_, i) => `invented-${i}`);
  const run = controls('guardar', ['--encontrar', ASK, ...many.flatMap(id => ['--espera', id])]);
  assert.equal(run.status, 1);
  assert.equal(JSON.parse(run.stderr.trim().split('\n').at(-1)!).error, 'INVALID_INPUT');
  const s = await conversation(t, {scopePath: w.scope, database: w.db, proposals: w.proposals}, {flags: ['--controls']});
  await assert.rejects(s.call('cortex_control_propose', {question: ASK, read: 'find', expect: many}), /Invalid Cortex tool arguments/);
});

test('N3: a restore refused before it starts says that the questions could not be compared', t => {
  const {w, note, keep, beside, restore} = world(t);
  note(OPENS);
  keep(['--encontrar', ASK]);
  const set = join(w.dir, 'copia');
  ok(w, 'export-set', {directory: set});
  const back = beside('back.sqlite');
  const manifest = readFileSync(join(set, 'manifest.json'), 'utf8');
  writeFileSync(join(set, 'manifest.json'), manifest.replace('"kind":"set"', '"kind":"sat"'));
  const refused = restore(set, back, ['--compare-with', w.db]);
  assert.equal(refused.status, 1);
  const said = JSON.parse(refused.stderr);
  assert.deepEqual([said.error, said.warning, said.compared], ['INVALID_BUNDLE', 'CONTROL_QUESTIONS', false]);
});

// B6. A question kept for a text that is then withdrawn, and two more notes that the same words find. By MCP, what is
// said of a guess must be the same whether the guess is that text or another that the same notes answer.
const OTHER = 'zarzaparrilla cobalto';
async function guessing(t: TestContext, expect: 'all' | 'one' = 'all') {
  const {w, note, keep, done} = world(t);
  const secret = note(SECRET);
  const cellar = note(MENTIONS);
  const shelf = note('Estante inventado de la zarzaparrilla cobalto, vacío.');
  const {id} = keep(['--buscar', SECRET, ...(expect === 'one' ? ['--espera', cellar] : [])]);
  const withdraw = () => ok(w, 'revoke', revocation('gone', secret));
  const server = () => conversation(t, {scopePath: w.scope, database: w.db, proposals: w.proposals}, {flags: ['--controls']});
  const waiting = (): Json[] => done('pendientes').drafts;
  // What a reply to a guess says and what it leaves waiting, without what is drawn at random in each memory.
  const said = async (s: Awaited<ReturnType<typeof server>>, args: Json) => {
    const before = waiting();
    const result = await s.raw('cortex_control_propose', args);
    const added = waiting().length - before.length;
    if (result.isError) return {error: result.content, added};
    const {draft_id, id: question_id, expires_at, question, message, ...rest} = result.structuredContent.data;
    const named = JSON.parse(JSON.stringify(rest).replaceAll(cellar, 'cellar').replaceAll(shelf, 'shelf'));
    return {...named, message: message.split(':')[0], echoed: question === args.question,
      reused: before.some(draft => draft.draft_id === draft_id), kept: question_id === id, added};
  };
  return {w, note, done, id, cellar, shelf, withdraw, server, waiting, said};
}

test('B6: a draft made from a stored question is not handed to whoever guesses its text', async t => {
  const replies = [];
  for (const question of [SECRET, OTHER]) {
    const {id, withdraw, server, said} = await guessing(t);
    withdraw();
    const s = await server();
    assert.equal((await s.call('cortex_control_propose', {replaces: id})).question, null);
    replies.push(await said(s, {question, read: 'search'}));
  }
  assert.deepEqual(replies[0], replies[1]);
});

test('B6: what a stored question expects is not handed on to whoever guesses its text with replaces', async t => {
  const replies = [];
  for (const question of [SECRET, OTHER]) {
    const {id, withdraw, server, said} = await guessing(t, 'one');
    withdraw();
    replies.push(await said(await server(), {replaces: id, question, read: 'search'}));
  }
  assert.deepEqual(replies[0], replies[1]);
});

test('B6: a draft that the person left in the terminal is not handed to whoever guesses its text', async t => {
  const replies = [];
  for (const question of [SECRET, OTHER]) {
    const {done, cellar, withdraw, server, said} = await guessing(t);
    done('guardar', ['--buscar', SECRET, '--espera', cellar]);
    withdraw();
    replies.push(await said(await server(), {question, read: 'search', expect: [cellar]}));
  }
  assert.deepEqual(replies[0], replies[1]);
});

test('B6: with no room for another draft, a guess is refused whether or not it is the stored text', async t => {
  const replies = [];
  for (const question of [SECRET, OTHER]) {
    const {done, cellar, withdraw, server, said} = await guessing(t);
    done('guardar', ['--buscar', SECRET, '--espera', cellar]);
    withdraw();
    const s = await server();
    // Fifty wait, which is all that fit: the one of the terminal and others, told apart by a note not to come out.
    for (let i = 1; i < 50; i++) await s.call('cortex_control_propose', {question: OTHER, read: 'search', absent: [`invented-${i}`]});
    replies.push(await said(s, {question, read: 'search', expect: [cellar]}));
  }
  assert.deepEqual(replies[0], replies[1]);
});

// With the list of what a withheld text brings out today, a client would have something to hold its guesses against.
test('B6: a change that brings no text does not say what comes out of a withheld question', async t => {
  const {id, cellar, shelf, withdraw, server} = await guessing(t, 'one');
  withdraw();
  const s = await server();
  for (const read of [undefined, 'find']) {
    const change = await s.call('cortex_control_propose', {replaces: id, ...(read && {read})});
    assert.deepEqual([change.state, change.question, change.expected], ['PENDING', null, [cellar]], read);
  }
  await assert.rejects(s.call('cortex_control_propose', {replaces: id, expect: [shelf]}), (error: Error) =>
    /Invalid Cortex tool arguments/.test(error.message) && !error.message.includes(cellar));
});
