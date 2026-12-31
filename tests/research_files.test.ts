import { HANG_MS } from './support/hang.ts';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { copyFileSync, mkdirSync, readFileSync, readdirSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, test, type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import type { CortexError, Store } from '../src/store.ts';
import { assertNoNetworkAttempts, denyNetwork } from './fixtures/sc007_a1_scene.ts';
import { cli, observation, revocation, saved, scope, workspace, type Workspace } from './support/sc014.ts';

// SC-028: the file of an inquiry (docs/contracts/research-files-v0.md). Invented data only: a bakery whose rye
// bread does not rise.
denyNetwork();
after(assertNoNetworkAttempts);

type Json = Record<string, any>;
const root = fileURLToPath(new URL('..', import.meta.url));
const QUESTION = '¿por qué el pan de centeno de la panadería no sube?';

// Loaded by each test, so that each one fails on its own while the module is not there.
async function run(store: Store, operation: string, input: Json = {}, owner = scope): Promise<Json> {
  const {runResearch} = await import('../src/research.ts');
  return runResearch(store, owner, operation as never, input) as Json;
}
let serial = 0;
const link = (store: Store, research_id: string, role: string, input: Json, key = `l${serial++}`) =>
  run(store, 'link', {research_id, role, idempotency_key: key, ...input});
const reopen = (store: Store, research_id: string, claim_id: string, record_id: string, key = `r${serial++}`) =>
  run(store, 'reopen', {research_id, claim_id, record_id, idempotency_key: key});
const show = (store: Store, research_id: string, extra: Json = {}) => run(store, 'show', {research_id, ...extra});
const note = (store: Store, text: string, extra: Json = {}) => saved(store, `n${serial++}`, text, extra);
const revoke = (store: Store, id: string) => store.execute(scope, 'revoke', revocation(`x${serial++}`, id));
const refused = (code: string) => (error: unknown) => (error as CortexError).code === code;
const open = async (store: Store, text = QUESTION, key = `o${serial++}`) => {
  const question = note(store, text);
  return {question, ...await run(store, 'open', {question_record_id: question, idempotency_key: key}) as {research_id: string; similar: Json[]}};
};
const hypothesis = async (store: Store, research: string, statement: string, support: string[] = []) =>
  (await link(store, research, 'hypothesis', {statement, support: support.map((record_id, i) => ({record_id, group: `g${i}`}))})).claim_id as string;
const of = (shown: Json, claim_id: string) => shown.hypotheses.find((item: Json) => item.claim_id === claim_id);

// The whole invented case: two hypotheses, one refuted, a test that ran and one that did not, and something to do.
async function bakery(store: Store) {
  const {question, research_id} = await open(store);
  const fridge = note(store, 'la nevera de la masa madre marcaba dos grados');
  const flour = note(store, 'el saco de harina nuevo es de otro molino');
  const cold = await hypothesis(store, research_id, 'la masa madre pasa demasiado frío', [fridge]);
  const mill = await hypothesis(store, research_id, 'la harina nueva tiene menos fuerza', [flour]);
  const plan = note(store, 'hacer una hornada con la harina del molino de antes');
  await link(store, research_id, 'test', {record_id: plan, about: mill});
  const outcome = note(store, 'con la harina de antes el pan tampoco subió');
  await link(store, research_id, 'result', {record_id: outcome, about: mill, says: 'against', test: plan});
  await link(store, research_id, 'refutation', {record_id: outcome, about: mill, test: plan});
  const warm = note(store, 'probar la masa madre a veinticuatro grados');
  await link(store, research_id, 'test', {record_id: warm, about: cold});
  const vague = note(store, 'el horno se abrió a media cocción y no se puede saber nada');
  await link(store, research_id, 'result', {record_id: vague, about: cold, says: 'unclear'});
  const {runAgenda} = await import('../src/agenda.ts');
  const agenda_id = (runAgenda(store, scope, 'add', {type: 'intention', text: 'comprar un termómetro para la nevera',
    source_ref: 'fixture:todo', observed_at: '2026-01-01T00:00:00Z', conditions: [{on: 'date', at: '2026-06-01T00:00:00Z'}],
    expires_at: '2099-01-01T00:00:00Z', idempotency_key: 'todo'}) as Json).agenda_id;
  await link(store, research_id, 'pending', {agenda_id});
  return {research_id, question, fridge, flour, cold, mill, plan, outcome, warm, vague, agenda_id};
}

// ── C1 ─────────────────────────────────────────────────────────────────────

test('C1: the tables hold references with version, role and date, and no text', async t => {
  const w = workspace(t);
  const store = w.open();
  const b = await bakery(store);
  const db = new DatabaseSync(w.db, {readOnly: true});
  t.after(() => db.close());
  for (const table of ['research', 'research_links']) {
    const rows = JSON.stringify(db.prepare(`SELECT * FROM ${table}`).all());
    assert.ok(rows.includes(b.research_id), table);
    assert.doesNotMatch(rows, /harina|masa|centeno|termómetro/, table);
  }
  assert.ok(db.prepare('SELECT version, recorded_at FROM research_links').all().every(row => row.version === 1 && typeof row.recorded_at === 'string'));
  assert.throws(() => new DatabaseSync(w.db).exec('DELETE FROM research_links'), /impossible/);
});

test('C1: what is of another namespace, withdrawn or not there is refused alike, and nothing is written', async t => {
  const store = workspace(t).open();
  const {research_id} = await open(store);
  const gone = note(store, 'nota que se retira');
  revoke(store, gone);
  const foreign = (store.execute({...scope, namespace: 'other'}, 'observe', observation('f', 'de otro')) as Json).record_id;
  const claim = await hypothesis(store, research_id, 'una hipótesis');
  const answers = new Set<string>();
  const attempt = async (action: Promise<unknown>) => {
    await assert.rejects(action, (error: CortexError) => { answers.add(`${error.code} ${error.detail}`); return true; });
  };
  for (const record_id of [gone, foreign, 'nobody']) {
    await attempt(link(store, research_id, 'test', {record_id}));
    await attempt(link(store, research_id, 'result', {record_id, about: claim, says: 'for'}));
    await attempt(link(store, research_id, 'refutation', {record_id, about: claim}));
    await attempt(link(store, research_id, 'hypothesis', {statement: 's', support: [{record_id, group: 'g'}]}));
    await attempt(run(store, 'open', {question_record_id: record_id, idempotency_key: `o${serial++}`}));
  }
  await attempt(link(store, research_id, 'hypothesis', {claim_id: 'nobody'}));
  await attempt(link(store, research_id, 'pending', {agenda_id: 'nobody'}));
  await attempt(link(store, 'nobody', 'test', {record_id: note(store, 'vigente')}));
  await attempt(show(store, 'nobody'));
  await attempt(run(store, 'show', {research_id}, {...scope, namespace: 'other'}));
  assert.equal(answers.size, 1, [...answers].join(' | '));
  assert.match([...answers][0], /^NOT_FOUND /);
  const shown = await show(store, research_id);
  assert.deepEqual([shown.tests, shown.results, shown.pending, shown.hypotheses.length], [[], [], [], 1]);
});

test('C1: roles and shapes are closed, and a key answers the same and refuses something else', async t => {
  const store = workspace(t).open();
  const {research_id} = await open(store);
  const fact = note(store, 'un hecho');
  for (const [role, input] of [['proof', {record_id: fact}], ['test', {record_id: fact, command: 'x'}],
    ['result', {record_id: fact}], ['refutation', {record_id: fact}], ['pending', {}]] as Array<[string, Json]>) {
    await assert.rejects(link(store, research_id, role, input), refused('INVALID_INPUT'), role);
  }
  const first = await link(store, research_id, 'test', {record_id: fact}, 'same');
  assert.deepEqual(await link(store, research_id, 'test', {record_id: fact}, 'same'), first);
  await assert.rejects(link(store, research_id, 'test', {record_id: note(store, 'otro')}, 'same'), refused('CONFLICT'));
  await assert.rejects(link(store, research_id, 'test', {record_id: fact}), refused('CONFLICT'));
  assert.equal(first.authorizes_action, false);
});

// ── C2 ─────────────────────────────────────────────────────────────────────

test('C2: a new process that has only the output of show answers five questions about the case', async t => {
  const w = workspace(t);
  const store = w.open();
  const b = await bakery(store);
  store.close();
  const out = cli(w, ['research', 'show', w.scope, w.db, b.research_id, '--json'], {});
  assert.equal(out.status, 0, out.stderr);
  assert.ok(Buffer.byteLength(out.stdout) <= 12_000);
  const s = JSON.parse(out.stdout);
  assert.equal(s.authorizes_action, false);
  // 1. What is asked?
  assert.equal(s.question.text, QUESTION);
  // 2. Which hypotheses are there, in what state, and what supports each?
  assert.deepEqual(s.hypotheses.map((h: Json) => [h.statement, h.status, h.support_state, h.support.map((x: Json) => x.text)]), [
    ['la masa madre pasa demasiado frío', 'open', 'current', ['la nevera de la masa madre marcaba dos grados']],
    ['la harina nueva tiene menos fuerza', 'refuted', 'current', ['el saco de harina nuevo es de otro molino']]]);
  // 3. What was refuted, and with what?
  assert.deepEqual(s.hypotheses.filter((h: Json) => h.status === 'refuted').flatMap((h: Json) => h.refutations.map((r: Json) => [h.claim_id, r.text])),
    [[b.mill, 'con la harina de antes el pan tampoco subió']]);
  // 4. What was tested, and what came out?
  assert.deepEqual(s.results.map((r: Json) => [r.test ?? null, r.says, r.text]), [
    [b.plan, 'against', 'con la harina de antes el pan tampoco subió'],
    [null, 'unclear', 'el horno se abrió a media cocción y no se puede saber nada']]);
  assert.deepEqual(of(s, b.cold).results, {for: 0, against: 0, unclear: 1});
  // 5. What is left?
  assert.deepEqual([s.missing.tests_without_result, s.missing.hypotheses_without_result, s.pending.map((p: Json) => [p.text, p.state, p.attention])],
    [[b.warm], [b.cold], [['comprar un termómetro para la nevera', 'open', 'due']]]);
  assert.deepEqual(s.omitted, {});
  const human = cli(w, ['research', 'show', w.scope, w.db, b.research_id], {});
  assert.match(human.stdout, /refutada/);
  assert.match(human.stdout, /no autoriza a hacer nada/);
  assert.doesNotMatch(human.stdout + out.stdout, /demostrad|proven/i);
});

test('C2: what does not fit under the cap is said, and the cap is kept', async t => {
  const w = workspace(t);
  const store = w.open();
  const b = await bakery(store);
  for (let i = 0; i < 40; i++) await link(store, b.research_id, 'test', {record_id: note(store, `prueba larga ${i} `.repeat(30))});
  store.close();
  for (const [max, flags] of [[2048, ['--json']], [2048, []], [6000, ['--json']]] as Array<[number, string[]]>) {
    const out = cli(w, ['research', 'show', w.scope, w.db, b.research_id, '--max-bytes', String(max), ...flags], {});
    assert.equal(out.status, 0, out.stderr);
    assert.ok(Buffer.byteLength(out.stdout) <= max, `${Buffer.byteLength(out.stdout)} > ${max}`);
    if (flags.length === 0) { assert.match(out.stdout, /No cabe/); continue; }
    const s = JSON.parse(out.stdout);
    assert.equal(s.tests.length + s.omitted.tests, 42);
    assert.ok(s.question.text.startsWith('¿por qué'));
  }
  assert.equal(cli(w, ['research', 'show', w.scope, w.db, b.research_id, '--max-bytes', '100'], {}).status, 1);
});

test('C6: a hypothesis cannot bring back a withdrawn text, and the refusal names no note', async t => {
  const store = workspace(t).open();
  const {research_id} = await open(store);
  const gone = note(store, `la masa ${'xilófono-retirado-91ab'} no sube`);
  revoke(store, gone);
  await assert.rejects(link(store, research_id, 'hypothesis', {statement: 'la masa xilófono-retirado-91ab no sube'}),
    (error: CortexError) => error.code === 'WITHDRAWN_BEFORE' && !String(error.detail).includes(gone));
  assert.deepEqual((await show(store, research_id)).hypotheses, []);
});

// ── C3 ─────────────────────────────────────────────────────────────────────

test('C3: a refuted hypothesis is reopened only with a note saved after the refutation, of another source', async t => {
  const store = workspace(t).open();
  const before = note(store, 'una nota anterior', {source_ref: 'fixture:before'});
  const b = await bakery(store);
  assert.equal(of(await show(store, b.research_id), b.mill).status, 'refuted');
  const try_ = (record_id: string) => reopen(store, b.research_id, b.mill, record_id);
  // Saved before the refutation.
  await assert.rejects(try_(before), refused('CONFLICT'));
  await assert.rejects(try_(b.outcome), refused('CONFLICT'));
  // Another copy of the same text, or of the same source.
  await assert.rejects(try_(note(store, 'Con la harina de antes, el pan tampoco subió'.replace(',', ''))), refused('CONFLICT'));
  await assert.rejects(try_(note(store, 'dicho de otra manera', {source_ref: (store.note(scope, b.flour) as Json).source_ref})), refused('CONFLICT'));
  // The same test run again.
  const again = note(store, 'repetida la hornada, igual que antes');
  await link(store, b.research_id, 'result', {record_id: again, about: b.mill, says: 'for', test: b.plan});
  await assert.rejects(try_(again), refused('CONFLICT'));
  // A note that only corrects an earlier one is not new.
  const {parseBatch, runBatch} = await import('../src/batch.ts');
  const corrected = runBatch(store, scope, parseBatch({schema_version: 1, observe: [{...observation('c', 'una nota anterior corregida'),
    replaces: [{record_id: before, expected_version: 1}]}]})).observe[0].record_id;
  await assert.rejects(try_(corrected), refused('CONFLICT'));
  const fresh = note(store, 'el análisis del molino dice que la harina era de trigo blando');
  await try_(fresh);
  const h = of(await show(store, b.research_id), b.mill);
  assert.deepEqual([h.status, h.refutations.map((r: Json) => r.record_id), h.reopenings.map((r: Json) => r.record_id)],
    ['reopened', [b.outcome], [fresh]]);
  await assert.rejects(try_(note(store, 'más')), refused('CONFLICT'));
});

// ── C4 ─────────────────────────────────────────────────────────────────────

test('C4: an unclear result adds to neither side, and results of one origin count once', async t => {
  const store = workspace(t).open();
  const {research_id} = await open(store);
  const h = await hypothesis(store, research_id, 'una hipótesis');
  const result = async (text: string, says: string, source_ref: string) =>
    link(store, research_id, 'result', {record_id: note(store, text, {source_ref}), about: h, says});
  await result('hornada uno subió', 'for', 'fixture:cuaderno');
  await result('hornada dos subió', 'for', 'fixture:cuaderno');
  await result('hornada tres subió', 'for', 'fixture:otra');
  // The same words from somewhere else are a copy.
  await result('Hornada tres, subió', 'for', 'fixture:copia');
  await result('no se ve nada', 'unclear', 'fixture:foto');
  assert.deepEqual(of(await show(store, research_id), h).results, {for: 2, against: 0, unclear: 1});
  await result('hornada cuatro no subió', 'against', 'fixture:cuaderno');
  assert.deepEqual(of(await show(store, research_id), h).results, {for: 1, against: 0, unclear: 2});
});

test('C4: no text of the program says that something is proven', () => {
  for (const name of ['research.ts', 'research_cli.ts']) {
    assert.doesNotMatch(readFileSync(join(root, 'src', name), 'utf8'), /demostrad|\bproven\b/i, name);
  }
});

// ── C5 ─────────────────────────────────────────────────────────────────────

test('C5: opening shows those there are with similar words, and whether they ended refuted, and goes on', async t => {
  const store = workspace(t).open();
  const first = await bakery(store);
  await open(store, '¿qué pintura aguanta mejor en la puerta del jardín?');
  const again = await open(store, '¿por qué no sube el pan de centeno los lunes?');
  assert.deepEqual(again.similar.map((item: Json) => [item.research_id, item.question, item.refuted]),
    [[first.research_id, QUESTION, 'some']]);
  assert.equal((await run(store, 'list')).total, 3);
  revoke(store, first.question);
  assert.deepEqual((await open(store, 'el pan de centeno de la panadería no sube nada')).similar.map((item: Json) => item.research_id),
    [again.research_id]);
});

// ── C6 ─────────────────────────────────────────────────────────────────────

const SECRET = 'xilófono-retirado-91ab';

test('C6: what is withdrawn leaves no text, identifier or count, and support is worked out again', async t => {
  const w = workspace(t);
  const store = w.open();
  const b = await bakery(store);
  const test_ = note(store, `prueba ${SECRET}`);
  await link(store, b.research_id, 'test', {record_id: test_});
  const extra = note(store, `resultado ${SECRET}`);
  await link(store, b.research_id, 'result', {record_id: extra, about: b.cold, says: 'for'});
  assert.equal(of(await show(store, b.research_id), b.cold).results.for, 1);
  for (const id of [test_, extra, b.fridge, b.warm]) revoke(store, id);
  const shown = await show(store, b.research_id);
  const h = of(shown, b.cold);
  assert.deepEqual([h.support, h.support_state, h.results.for, shown.tests.length, shown.omitted], [[], 'abstain', 0, 1, {}]);
  const said = JSON.stringify(shown);
  for (const gone of [SECRET, test_, extra, b.fridge, b.warm]) assert.ok(!said.includes(gone), gone);
});

test('C6: a hypothesis whose refutation is withdrawn does not revive: it is to be reviewed, and what left is not said', async t => {
  const store = workspace(t).open();
  const b = await bakery(store);
  revoke(store, b.outcome);
  const shown = await show(store, b.research_id);
  const h = of(shown, b.mill);
  assert.deepEqual([h.status, h.refutations, h.results], ['review', [], {for: 0, against: 0, unclear: 0}]);
  assert.ok(!JSON.stringify(shown).includes(b.outcome));
  assert.doesNotMatch(JSON.stringify(shown), /withdr|retir|revok/i);
  await reopen(store, b.research_id, b.mill, note(store, 'una comprobación nueva del molino'));
  assert.equal(of(await show(store, b.research_id), b.mill).status, 'reopened');
});

test('C6: withdrawing the question closes the file to reading and erases nothing else; a correction is followed', async t => {
  const w = workspace(t);
  const store = w.open();
  const b = await bakery(store);
  const {parseBatch, runBatch} = await import('../src/batch.ts');
  const corrected = runBatch(store, scope, parseBatch({schema_version: 1, observe: [{...observation('q', '¿por qué el centeno no sube?'),
    replaces: [{record_id: b.question, expected_version: 1}]}]})).observe[0].record_id;
  assert.equal((await show(store, b.research_id)).question.record_id, corrected);
  revoke(store, corrected);
  await assert.rejects(show(store, b.research_id), refused('NOT_FOUND'));
  await assert.rejects(link(store, b.research_id, 'test', {record_id: note(store, 'x')}), refused('NOT_FOUND'));
  assert.equal((await run(store, 'list')).total, 0);
  assert.equal((store.note(scope, b.flour) as Json).status, 'current');
});

test('C6: with the withdrawal in the ledger and an older database, the file does not give it', async t => {
  const w = workspace(t);
  const store = w.open();
  const b = await bakery(store);
  store.close();
  copyFileSync(w.db, w.db + '.old');
  const next = w.open();
  revoke(next, b.flour);
  revoke(next, b.outcome);
  next.close();
  copyFileSync(w.db + '.old', w.db);
  const shown = await show(w.open(w.db, {}, true), b.research_id);
  const said = JSON.stringify(shown);
  for (const gone of [b.flour, b.outcome, 'otro molino', 'tampoco subió']) assert.ok(!said.includes(gone), gone);
  assert.equal(of(shown, b.mill).status, 'review');
});

// ── C7 ─────────────────────────────────────────────────────────────────────

const version = (path: string, sql?: string) => {
  const db = new DatabaseSync(path);
  try { if (sql === undefined) return Number(db.prepare('PRAGMA user_version').get()!.user_version); db.exec(sql); return 0; } finally { db.close(); }
};

test('C7: a database from before is read as it is, and brought up to date whatever its number says', async t => {
  const {SCHEMA_VERSION} = await import('../src/schema.ts');
  assert.ok(SCHEMA_VERSION >= 5);
  for (const before of [4, SCHEMA_VERSION]) {
    const w = workspace(t);
    const first = w.open();
    const question = note(first, QUESTION);
    first.close();
    version(w.db, `DROP TABLE research_reopenings; DROP TABLE research_links; DROP TABLE research; PRAGMA user_version = ${before}`);
    const bytes = readFileSync(w.db);
    const reader = w.open(w.db, {}, true);
    assert.equal((await run(reader, 'list')).total, 0);
    await assert.rejects(show(reader, 'x'), refused('NOT_FOUND'));
    reader.close();
    assert.deepEqual(readFileSync(w.db), bytes);
    const store = w.open();
    await run(store, 'open', {question_record_id: question, idempotency_key: 'o'});
    store.close();
    assert.equal(version(w.db), SCHEMA_VERSION);
    const current = readFileSync(w.db);
    w.open().close();
    assert.deepEqual(readFileSync(w.db), current);
  }
});

async function cuts(t: TestContext, w: Workspace, input: Json) {
  const attempt = (name: string, env: Json) => new Promise<{path: string; status: number | null}>(resolve => {
    const dir = join(w.dir, name);
    mkdirSync(dir);
    const path = join(dir, 'store.sqlite');
    for (const file of readdirSync(w.dir).filter(file => file.startsWith('store.sqlite'))) copyFileSync(join(w.dir, file), join(dir, file));
    const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', '--experimental-strip-types', '--import',
      './tests/support/accept_hook.ts', 'src/cli.ts', 'research', 'link', w.scope, path], {cwd: root, stdio: ['pipe', 'ignore', 'ignore'],
      env: {...process.env, CORTEX_STATE_DIR: join(dir, 'state'), ...env}, timeout: HANG_MS});
    child.stdin.on('error', () => {});
    child.stdin.end(JSON.stringify(input));
    child.on('close', status => resolve({path, status}));
  });
  const steps = join(w.dir, 'steps');
  assert.equal((await attempt('whole', {CORTEX_STEPS: steps})).status, 0);
  const labels = readFileSync(steps, 'utf8').trim().split('\n');
  const written = labels.findIndex(label => label.startsWith('run INSERT INTO research_links'));
  const commit = labels.indexOf('exec COMMIT', written);
  assert.ok(written >= 0 && commit > written, labels.join(', '));
  const seen: number[] = [];
  for (let step = written; step <= commit + 1; step++) {
    const {path, status} = await attempt(`cut${step}`, {CORTEX_KILL_AFTER: String(step + 1)});
    assert.equal(status, null);
    const count = () => {
      w.open(path).close();
      const db = new DatabaseSync(path, {readOnly: true});
      try {
        return [db.prepare('SELECT count(*) AS n FROM research_links').get()!.n,
          db.prepare("SELECT count(*) AS n FROM receipts WHERE operation='research_link'").get()!.n].map(Number);
      } finally { db.close(); }
    };
    const [links, receipts] = count();
    assert.equal(links, receipts);
    seen.push(links);
    const store = w.open(path);
    await run(store, 'link', input);
    store.close();
    assert.deepEqual(count(), [1, 1]);
  }
  assert.deepEqual([seen[0], seen.at(-1)], [0, 1]);
}

test('C3: a refuted hypothesis stays refuted when the test of an unrelated note was withdrawn', async t => {
  const store = workspace(t).open();
  const b = await bakery(store);
  const other = note(store, 'otra prueba');
  await link(store, b.research_id, 'test', {record_id: other, about: b.mill});
  const fresh = note(store, 'un informe posterior del molino');
  await link(store, b.research_id, 'result', {record_id: fresh, about: b.mill, says: 'for', test: other});
  revoke(store, other);
  revoke(store, b.plan);
  await reopen(store, b.research_id, b.mill, fresh);
  assert.equal(of(await show(store, b.research_id), b.mill).status, 'reopened');
});

test('C7: a cut at any step leaves a link whole or absent, and repeating it ends the work', async t => {
  const w = workspace(t);
  const store = w.open();
  const {research_id} = await open(store);
  const fact = note(store, 'un hecho');
  store.close();
  await cuts(t, w, {research_id, role: 'test', record_id: fact, idempotency_key: 'cut'});
});

// ── Review 1 ───────────────────────────────────────────────────────────────

const correct = async (store: Store, key: string, text: string, record_id: string) => {
  const {parseBatch, runBatch} = await import('../src/batch.ts');
  return runBatch(store, scope, parseBatch({schema_version: 1,
    observe: [{...observation(key, text), replaces: [{record_id, expected_version: 1}]}]})).observe[0].record_id as string;
};

test('C6: a hypothesis or conclusion that repeats a text withdrawn after it was linked is not given', async t => {
  const w = workspace(t);
  const store = w.open();
  const {research_id} = await open(store);
  const h = await hypothesis(store, research_id, 'dato secreto uno');
  revoke(store, note(store, 'dato secreto uno'));
  const fact = note(store, 'un hecho que apoya');
  await link(store, research_id, 'conclusion', {statement: 'dato secreto seis', support: [{record_id: fact, group: 'g'}]});
  revoke(store, note(store, 'dato secreto seis'));
  const spaced = note(store, 'Dato  secreto\ncinco');
  const five = await hypothesis(store, research_id, 'dato secreto cinco');
  revoke(store, spaced);
  const shown = await show(store, research_id);
  assert.deepEqual([of(shown, h).statement, of(shown, five).statement, shown.conclusions.map((c: Json) => c.conclusion)], [null, null, [null]]);
  assert.doesNotMatch(JSON.stringify(shown), /dato\s+secreto/i);
  store.close();
  for (const flags of [['--json'], []]) {
    const out = cli(w, ['research', 'show', w.scope, w.db, research_id, ...flags], {});
    assert.equal(out.status, 0, out.stderr);
    assert.doesNotMatch(out.stdout, /dato\s+secreto/i);
  }
});

test('C6: a claim added with a withdrawn text is not linked by its identifier', async t => {
  const store = workspace(t).open();
  const {research_id} = await open(store);
  revoke(store, note(store, 'dato secreto ocho'));
  const {claim_id} = store.execute(scope, 'claim_add', {statement: 'dato secreto ocho', idempotency_key: 'c8'}) as Json;
  for (const role of ['hypothesis', 'conclusion']) {
    await assert.rejects(link(store, research_id, role, {claim_id}), refused('NOT_FOUND'), role);
  }
  const shown = await show(store, research_id);
  assert.deepEqual([shown.hypotheses, shown.conclusions], [[], []]);
});

test('C6: a group label that repeats a withdrawn text is not given', async t => {
  const store = workspace(t).open();
  const {research_id} = await open(store);
  const fact = note(store, 'un hecho que apoya');
  const h = (await link(store, research_id, 'hypothesis', {statement: 'una hipótesis', support: [{record_id: fact, group: 'dato secreto nueve'}]})).claim_id as string;
  revoke(store, note(store, 'dato secreto nueve'));
  const shown = await show(store, research_id);
  assert.deepEqual(of(shown, h).support.map((x: Json) => x.group), [null]);
  assert.doesNotMatch(JSON.stringify(shown), /secreto/);
});

test('C6: without the key that recognises withdrawn texts, show refuses and list still answers', async t => {
  const w = workspace(t);
  const store = w.open();
  const {research_id} = await open(store);
  await hypothesis(store, research_id, 'una hipótesis');
  revoke(store, note(store, 'algo que se retira'));
  renameSync(w.key, w.key + '.away');
  await assert.rejects(show(store, research_id), (error: CortexError) => error.detail?.startsWith('WITHDRAWAL_KEY_MISSING') === true);
  assert.equal((await run(store, 'list')).total, 1);
});

test('C3: a copy of the note that already reopened a hypothesis does not reopen it again', async t => {
  const store = workspace(t).open();
  const b = await bakery(store);
  await reopen(store, b.research_id, b.mill, note(store, 'informe del molino', {source_ref: 'fixture:molino'}));
  await link(store, b.research_id, 'refutation', {record_id: note(store, 'el molino se desdijo'), about: b.mill});
  for (const [text, source_ref] of [['Informe del molino.', 'fixture:molino'], ['otra cosa', 'fixture:molino'], ['Informe, del molino', 'fixture:copia']]) {
    await assert.rejects(reopen(store, b.research_id, b.mill, note(store, text, {source_ref})), refused('CONFLICT'), text);
  }
  assert.equal(of(await show(store, b.research_id), b.mill).status, 'refuted');
});

test('C4: results of one group of the claim count once', async t => {
  const store = workspace(t).open();
  const {research_id} = await open(store);
  const [first, second] = [note(store, 'la primera medida'), note(store, 'la segunda medida')];
  const h = (await link(store, research_id, 'hypothesis', {statement: 'una hipótesis',
    support: [first, second].map(record_id => ({record_id, group: 'lab'}))})).claim_id as string;
  for (const record_id of [first, second]) await link(store, research_id, 'result', {record_id, about: h, says: 'for'});
  assert.deepEqual(of(await show(store, research_id), h).results, {for: 1, against: 0, unclear: 0});
});

test('C3: the note that reopened is not linked afterwards as the same test run again or as an unclear result', async t => {
  const store = workspace(t).open();
  const b = await bakery(store);
  const fresh = note(store, 'repetida la hornada del molino');
  await reopen(store, b.research_id, b.mill, fresh);
  const as = (says: string, test_?: string) => link(store, b.research_id, 'result', {record_id: fresh, about: b.mill, says, ...(test_ && {test: test_})});
  await assert.rejects(as('for', b.plan), refused('CONFLICT'));
  await assert.rejects(as('unclear'), refused('CONFLICT'));
  const other = note(store, 'una prueba distinta');
  await link(store, b.research_id, 'test', {record_id: other, about: b.mill});
  await as('for', other);
  assert.equal(of(await show(store, b.research_id), b.mill).status, 'reopened');
});

test('C1: a question that was corrected has one file, whichever of its notes is named', async t => {
  const store = workspace(t).open();
  const {question} = await open(store);
  const corrected = await correct(store, 'q2', '¿por qué el centeno no sube?', question);
  for (const question_record_id of [corrected, question]) {
    await assert.rejects(run(store, 'open', {question_record_id, idempotency_key: `o${serial++}`}), refused('CONFLICT'));
  }
  assert.equal((await run(store, 'list')).total, 1);
});

test('C6: the cursor of a closed file is refused like one that never was', async t => {
  const store = workspace(t).open();
  const {question, research_id} = await open(store);
  await open(store, '¿qué pintura aguanta mejor en la puerta del jardín?');
  revoke(store, question);
  for (const cursor of [research_id, 'nobody']) await assert.rejects(run(store, 'list', {cursor}), refused('INVALID_INPUT'), cursor);
});

// ── The command ────────────────────────────────────────────────────────────

test('the command: five verbs, a closed shape, and no database is created', t => {
  const w = workspace(t);
  const research = (args: string[], input: unknown = {}) => cli(w, ['research', ...args], input);
  for (const args of [[], ['prove'], ['list', w.scope], ['show', w.scope, w.db], ['open', w.scope, w.db, 'x'], ['list', w.scope, w.db, '--limit']]) {
    const bad = research(args);
    assert.deepEqual([bad.status, bad.stdout], [2, ''], args.join(' '));
    assert.match(bad.stderr, /^Usage: cortex research /);
  }
  assert.equal(research(['list', w.scope, w.db]).status, 1);
  assert.equal(readdirSync(w.dir).some(name => name.startsWith('store.sqlite')), false);
  const store = w.open();
  const question = note(store, `${QUESTION}\n\u001b[2Jfin`);
  store.close();
  const done = (args: string[], input?: unknown) => {
    const result = research(args, input);
    assert.equal(result.status, 0, result.stderr);
    return result.stdout;
  };
  const id = JSON.parse(done(['open', w.scope, w.db, '--json'], {question_record_id: question, idempotency_key: 'o'})).research_id;
  for (const said of [done(['list', w.scope, w.db]), done(['show', w.scope, w.db, id])]) assert.doesNotMatch(said, /\u001b/);
  assert.equal(JSON.parse(done(['list', w.scope, w.db, '--json', '--limit', '1'])).research[0].research_id, id);
});

// ── Review 2 ───────────────────────────────────────────────────────────────

// A correction by batch, which may join several notes into one and change the source.
const rewrite = async (store: Store, ids: string[], text: string, source_ref: string) => {
  const {parseBatch, runBatch} = await import('../src/batch.ts');
  return runBatch(store, scope, parseBatch({schema_version: 1, observe: [{...observation(`w${serial++}`, text), source_ref,
    replaces: ids.map(record_id => ({record_id, expected_version: 1}))}]})).observe[0].record_id as string;
};
const reopens = async (store: Store, b: {research_id: string; mill: string}, text: string, source_ref: string) =>
  reopen(store, b.research_id, b.mill, note(store, text, {source_ref}));

// The hypothesis of the mill, refuted by a note with its own source.
async function refutedByLab(store: Store) {
  const b = await bakery(store);
  await reopen(store, b.research_id, b.mill, note(store, 'informe previo', {source_ref: 'fixture:previo'}));
  const refutation = note(store, 'salió mal', {source_ref: 'fixture:lab'});
  await link(store, b.research_id, 'refutation', {record_id: refutation, about: b.mill});
  return {...b, refutation};
}

test('C3: correcting the note that refuted does not make a copy of the original new', async t => {
  for (const [name, text, source, copy, from] of [
    ['both corrected', 'salió regular', 'fixture:otro', 'salió mal', 'fixture:lab'],
    ['text corrected', 'salió regular', 'fixture:lab', 'salió mal', 'fixture:copia'],
    ['source corrected', 'salió mal', 'fixture:otro', 'otras palabras', 'fixture:lab']]) {
    const store = workspace(t).open();
    const b = await refutedByLab(store);
    await rewrite(store, [b.refutation], text, source);
    await assert.rejects(reopens(store, b, copy, from), refused('CONFLICT'), name);
  }
});

test('C3: correcting the note that reopened does not make a copy of it new, and what was withdrawn is not weighed', async t => {
  const store = workspace(t).open();
  const b = await bakery(store);
  const first = note(store, 'informe del molino', {source_ref: 'fixture:molino'});
  const second = await rewrite(store, [first], 'informe revisado', 'fixture:revisado');
  await reopen(store, b.research_id, b.mill, second);
  await rewrite(store, [second], 'informe corregido', 'fixture:otro');
  await link(store, b.research_id, 'refutation', {record_id: note(store, 'se desdijo', {source_ref: 'fixture:dos'}), about: b.mill});
  await assert.rejects(reopens(store, b, 'informe del molino', 'fixture:copia'), refused('CONFLICT'), 'words');
  await assert.rejects(reopens(store, b, 'otra cosa', 'fixture:molino'), refused('CONFLICT'), 'source');
  store.execute(scope, 'revoke', {...revocation(`x${serial++}`, first), expected_version: 2});
  await reopens(store, b, 'un tercer informe', 'fixture:molino');
});

test('C3: what was weighed before the refutation stays weighed when it is corrected afterwards', async t => {
  for (const what of ['support', 'result'] as const) {
    const store = workspace(t).open();
    const {research_id} = await open(store);
    const before = note(store, 'la medida de antes', {source_ref: 'fixture:antes'});
    const h = what === 'support' ? await hypothesis(store, research_id, 'una hipótesis', [before]) :
      await hypothesis(store, research_id, 'una hipótesis');
    if (what === 'result') await link(store, research_id, 'result', {record_id: before, about: h, says: 'for'});
    await link(store, research_id, 'refutation', {record_id: note(store, 'no', {source_ref: 'fixture:no'}), about: h});
    await rewrite(store, [before], 'corregida', 'fixture:otra');
    for (const [text, source_ref] of [['la medida de antes', 'fixture:copia'], ['otra', 'fixture:antes']]) {
      await assert.rejects(reopen(store, research_id, h, note(store, text, {source_ref})), refused('CONFLICT'), `${what}: ${text}`);
    }
  }
});

test('C3: the same test is the same after its note or the one of its old result is corrected, and also withdrawn', async t => {
  for (const which of ['result', 'test'] as const) {
    const store = workspace(t).open();
    const b = await bakery(store);
    let test_ = b.plan;
    if (which === 'result') await rewrite(store, [b.outcome], 'tampoco subió, corregido', 'fixture:corregido');
    else test_ = await rewrite(store, [b.plan], 'la hornada, mejor escrita', 'fixture:plan2');
    const again = note(store, 'repetida la hornada');
    await link(store, b.research_id, 'result', {record_id: again, about: b.mill, says: 'for', test: test_});
    if (which === 'test') revoke(store, test_);
    await assert.rejects(reopen(store, b.research_id, b.mill, again), refused('CONFLICT'), which);
  }
});

test('C4: correcting a note of a group of the claim does not make two origins of one', async t => {
  for (const corrected of ['after', 'before'] as const) {
    const store = workspace(t).open();
    const {research_id} = await open(store);
    const ids = [note(store, 'la primera medida'), note(store, 'la segunda medida')];
    const h = (await link(store, research_id, 'hypothesis', {statement: 'una hipótesis',
      support: ids.map(record_id => ({record_id, group: 'lab'}))})).claim_id as string;
    if (corrected === 'before') for (const i of [0, 1]) ids[i] = await rewrite(store, [ids[i]], `medida corregida ${i}`, `fixture:c${i}`);
    for (const record_id of ids) await link(store, research_id, 'result', {record_id, about: h, says: 'for'});
    if (corrected === 'after') await rewrite(store, [ids[0]], 'la primera, corregida', 'fixture:nueva');
    assert.deepEqual(of(await show(store, research_id), h).results, {for: 1, against: 0, unclear: 0}, corrected);
  }
});

test('C3: the note that reopened one hypothesis is not the result of a test that had run, for another either', async t => {
  const store = workspace(t).open();
  const b = await bakery(store);
  const fresh = note(store, 'un informe nuevo');
  await reopen(store, b.research_id, b.mill, fresh);
  await assert.rejects(link(store, b.research_id, 'result', {record_id: fresh, about: b.cold, says: 'for', test: b.plan}),
    refused('CONFLICT'));
  await assert.rejects(link(store, b.research_id, 'refutation', {record_id: fresh, about: b.cold, test: b.plan}), refused('CONFLICT'));
  await link(store, b.research_id, 'result', {record_id: fresh, about: b.cold, says: 'unclear'});
});

test('C2: notes that a correction joined are given once', async t => {
  const store = workspace(t).open();
  const {research_id} = await open(store);
  const h = await hypothesis(store, research_id, 'una hipótesis');
  const pair = (a: string) => [note(store, `${a} uno`), note(store, `${a} dos`)];
  const [tests, refutations, results] = [pair('prueba'), pair('no'), pair('dato')];
  for (const record_id of tests) await link(store, research_id, 'test', {record_id});
  for (const record_id of refutations) await link(store, research_id, 'refutation', {record_id, about: h});
  for (const record_id of results) await link(store, research_id, 'result', {record_id, about: h, says: 'for'});
  const test_ = await rewrite(store, tests, 'las dos pruebas', 'fixture:p');
  const no = await rewrite(store, refutations, 'las dos refutaciones', 'fixture:r');
  const data = await rewrite(store, results, 'los dos datos', 'fixture:d');
  const reopening = [note(store, 'vuelve uno')];
  await reopen(store, research_id, h, reopening[0]);
  await link(store, research_id, 'refutation', {record_id: note(store, 'otra vez no'), about: h});
  reopening.push(note(store, 'vuelve dos'));
  await reopen(store, research_id, h, reopening[1]);
  const back = await rewrite(store, reopening, 'las dos vueltas', 'fixture:v');
  const shown = await show(store, research_id);
  const ids = (list: Json[]) => list.map(item => item.record_id);
  assert.deepEqual([ids(shown.tests), ids(shown.results), ids(of(shown, h).reopenings), shown.missing.tests_without_result],
    [[test_], [data], [back], [test_]]);
  assert.equal(ids(of(shown, h).refutations).filter(id => id === no).length, 1);
  // Two tests of which only one was said to be about the hypothesis stay two entries, and one test without result.
  const two = pair('otra prueba');
  await link(store, research_id, 'test', {record_id: two[0]});
  await link(store, research_id, 'test', {record_id: two[1], about: h});
  const joined = await rewrite(store, two, 'las otras dos', 'fixture:o');
  const after = await show(store, research_id);
  assert.deepEqual([ids(after.tests), after.missing.tests_without_result], [[test_, joined, joined], [test_, joined]]);
});

test('C1: a link names the note in force, not the one it corrected', async t => {
  const store = workspace(t).open();
  const {research_id} = await open(store);
  const h = await hypothesis(store, research_id, 'una hipótesis');
  const old = note(store, 'dato viejo');
  const current = await rewrite(store, [old], 'dato nuevo', 'fixture:n');
  for (const [role, input] of [['test', {record_id: old}], ['result', {record_id: old, about: h, says: 'for'}],
    ['refutation', {record_id: old, about: h}]] as Array<[string, Json]>) {
    await assert.rejects(link(store, research_id, role, input), refused('NOT_FOUND'), role);
  }
  await link(store, research_id, 'test', {record_id: current});
  const outcome = note(store, 'salió');
  const before = note(store, 'plan viejo');
  await link(store, research_id, 'test', {record_id: await rewrite(store, [before], 'plan nuevo', 'fixture:pn')});
  await assert.rejects(link(store, research_id, 'result', {record_id: outcome, about: h, says: 'for', test: before}),
    refused('NOT_FOUND'));
  const question = note(store, 'una pregunta por corregir');
  await rewrite(store, [question], 'la pregunta corregida', 'fixture:q');
  await assert.rejects(run(store, 'open', {question_record_id: question, idempotency_key: 'viejo'}), refused('NOT_FOUND'));
});

// ── Review 3 ───────────────────────────────────────────────────────────────

const PLAN = 'hacer una hornada con la harina del molino de antes';

// The test of the bakery saved as another note, with a result of its own.
async function runAgain(store: Store, b: {research_id: string; mill: string}, text: string, source_ref: string) {
  const copy = note(store, text, {source_ref});
  await link(store, b.research_id, 'test', {record_id: copy, about: b.mill});
  const outcome = note(store, 'la segunda hornada salió bien', {source_ref: 'fixture:segunda'});
  await link(store, b.research_id, 'result', {record_id: outcome, about: b.mill, says: 'for', test: copy});
  return {copy, outcome};
}
const sourceOf = (store: Store, record_id: string) => (store.note(scope, record_id) as Json).source_ref as string;

test('C3: the same test saved again, with the same words and source, does not reopen', async t => {
  const store = workspace(t).open();
  const b = await bakery(store);
  const {outcome} = await runAgain(store, b, PLAN, sourceOf(store, b.plan));
  await assert.rejects(reopen(store, b.research_id, b.mill, outcome), refused('CONFLICT'));
  assert.equal(of(await show(store, b.research_id), b.mill).status, 'refuted');
});

test('C3: the same test saved again under another source does not reopen', async t => {
  const store = workspace(t).open();
  const b = await bakery(store);
  const {outcome} = await runAgain(store, b, 'Hacer una hornada, con la harina del molino de antes.', 'fixture:copia');
  await assert.rejects(reopen(store, b.research_id, b.mill, outcome), refused('CONFLICT'));
});

test('C3: from the terminal, the same test saved again does not reopen', async t => {
  const w = workspace(t);
  const store = w.open();
  const b = await bakery(store);
  store.close();
  const done = (args: string[], input: unknown) => {
    const out = cli(w, args, input);
    assert.equal(out.status, 0, out.stderr);
    return JSON.parse(out.stdout);
  };
  const observe = (key: string, text: string) =>
    done(['observe', w.scope, w.db], {...observation(key, text), source_ref: `fixture:${key}`}).record_id as string;
  const linkIt = (input: Json) => done(['research', 'link', w.scope, w.db, '--json'], {research_id: b.research_id, ...input});
  const copy = observe('copia', PLAN);
  linkIt({role: 'test', record_id: copy, idempotency_key: 't'});
  const outcome = observe('salida', 'la segunda hornada salió bien');
  linkIt({role: 'result', record_id: outcome, about: b.mill, says: 'for', test: copy, idempotency_key: 'r'});
  const out = cli(w, ['research', 'reopen', w.scope, w.db, '--json'],
    {research_id: b.research_id, claim_id: b.mill, record_id: outcome, idempotency_key: 'again'});
  assert.equal(out.status, 1, out.stdout);
  assert.match(out.stdout + out.stderr, /CONFLICT/);
});

test('C3: after a valid reopening, its note is not linked as the result of the same test saved again', async t => {
  const store = workspace(t).open();
  const b = await bakery(store);
  const fresh = note(store, 'un informe nuevo del molino');
  await reopen(store, b.research_id, b.mill, fresh);
  const copy = note(store, PLAN);
  await link(store, b.research_id, 'test', {record_id: copy, about: b.mill});
  await assert.rejects(link(store, b.research_id, 'result', {record_id: fresh, about: b.mill, says: 'for', test: copy}),
    refused('CONFLICT'));
});

test('C3: saving the new note twice does not turn the old test into a new one', async t => {
  for (const [says, test_] of [['for', true], ['unclear', false]] as const) {
    const store = workspace(t).open();
    const b = await bakery(store);
    const text = 'repetida la hornada, volvió a subir';
    const [twin, fresh] = [note(store, text), note(store, text)];
    await link(store, b.research_id, 'result', {record_id: twin, about: b.mill, says, ...(test_ && {test: b.plan})});
    await assert.rejects(reopen(store, b.research_id, b.mill, fresh), refused('CONFLICT'), `${says} before`);
  }
  const store = workspace(t).open();
  const b = await bakery(store);
  const text = 'un informe que luego resulta ser la misma hornada';
  await reopen(store, b.research_id, b.mill, note(store, text));
  await assert.rejects(link(store, b.research_id, 'result', {record_id: note(store, text), about: b.mill, says: 'for', test: b.plan}),
    refused('CONFLICT'), 'after');
});

// Controls: what has to go on working.
test('C3: two different tests of one source are two, the second may reopen, and so does a later new note', async t => {
  const store = workspace(t).open();
  const b = await bakery(store);
  const other = note(store, 'hacer una hornada con agua mineral', {source_ref: sourceOf(store, b.plan)});
  await link(store, b.research_id, 'test', {record_id: other, about: b.mill});
  assert.deepEqual((await show(store, b.research_id)).missing.tests_without_result, [b.warm, other]);
  const outcome = note(store, 'con agua mineral el pan sí subió', {source_ref: 'fixture:agua'});
  await link(store, b.research_id, 'result', {record_id: outcome, about: b.mill, says: 'for', test: other});
  await reopen(store, b.research_id, b.mill, outcome);
  assert.equal(of(await show(store, b.research_id), b.mill).status, 'reopened');
  await link(store, b.research_id, 'refutation', {record_id: note(store, 'otra vez no'), about: b.mill});
  await reopen(store, b.research_id, b.mill, note(store, 'el laboratorio mide ahora la humedad'));
  assert.equal(of(await show(store, b.research_id), b.mill).status, 'reopened');
});

test('C3: the new note that reopened one hypothesis may be linked to another as the result of its own test', async t => {
  for (const role of ['result', 'refutation']) {
    const store = workspace(t).open();
    const b = await bakery(store);
    const other = note(store, 'medir la humedad de la harina');
    await link(store, b.research_id, 'test', {record_id: other, about: b.mill});
    const fresh = note(store, 'la harina está húmeda');
    await link(store, b.research_id, 'result', {record_id: fresh, about: b.mill, says: 'for', test: other});
    await reopen(store, b.research_id, b.mill, fresh);
    await link(store, b.research_id, role, {record_id: fresh, about: b.cold, test: other, ...(role === 'result' && {says: 'for'})});
  }
});

test('C3: a copy saved with the new note is that note, also after the hypothesis is refuted again', async t => {
  const store = workspace(t).open();
  const b = await bakery(store);
  const other = note(store, 'medir la humedad de la harina');
  await link(store, b.research_id, 'test', {record_id: other, about: b.mill});
  const [twin, fresh] = [note(store, 'la harina está húmeda'), note(store, 'la harina está húmeda')];
  await link(store, b.research_id, 'result', {record_id: twin, about: b.mill, says: 'for', test: other});
  await reopen(store, b.research_id, b.mill, fresh);
  await link(store, b.research_id, 'refutation', {record_id: note(store, 'se secó y tampoco'), about: b.mill});
  await link(store, b.research_id, 'result', {record_id: fresh, about: b.cold, says: 'for', test: other});
});

test('C3: an old result corrected into the words of the new note is still an earlier run of its test', async t => {
  const store = workspace(t).open();
  const b = await bakery(store);
  const fresh = note(store, 'la hornada salió otra vez igual');
  await reopen(store, b.research_id, b.mill, fresh);
  await rewrite(store, [b.outcome], 'la hornada salió otra vez igual', 'fixture:corregido');
  await assert.rejects(link(store, b.research_id, 'result', {record_id: fresh, about: b.mill, says: 'for', test: b.plan}),
    refused('CONFLICT'));
});

// What is the same, for every role that weighs, in every way of coming back and at every moment it is asked.
const FORMS = ['same identifier', 'exact copy', 'copy under another source', 'copy of a corrected version',
  'copy of a withdrawn version'] as const;
const OLD = 'la medida que ya se pesó';
const OLD_SOURCE = 'fixture:cuaderno';
type Role = 'test' | 'test run after the refutation' | 'result' | 'refutation' | 'reopening';
type Moment = 'reopen' | 'later' | 'count';

// One cell: a note is weighed as `role`, comes back as `form`, and is asked about at `moment`. What the product answers.
async function cell(t: TestContext, role: Role, form: typeof FORMS[number], moment: Moment): Promise<unknown> {
  const store = workspace(t).open();
  const {research_id} = await open(store);
  const h = await hypothesis(store, research_id, 'una hipótesis');
  const say = (kind: string, record_id: string, extra: Json = {}) => link(store, research_id, kind, {record_id, about: h, ...extra});
  const refutation = () => say('refutation', note(store, `no ${serial}`, {source_ref: `fixture:no${serial++}`}));
  const another = () => note(store, `algo nuevo ${serial}`, {source_ref: `fixture:nuevo${serial++}`});
  const tried = async (action: Promise<unknown>) => action.then(() => 'accepted', (error: CortexError) => error.code);
  // The note that is weighed. To be withdrawn later, its first version has to be corrected before it is used.
  let original = '';
  let first = '';
  const make = async () => {
    original = first = note(store, OLD, {source_ref: OLD_SOURCE});
    if (form === 'copy of a withdrawn version') first = await rewrite(store, [original], 'escrita de otra forma', 'fixture:corregida');
  };
  // The test that ran, for the two roles that need one.
  let plan = '';
  const ran = async () => {
    const outcome = note(store, 'salió mal', {source_ref: 'fixture:lab'});
    await link(store, research_id, 'test', {record_id: plan});
    await say('result', outcome, {says: 'against', test: plan});
    await say('refutation', outcome, {test: plan});
  };
  if (role === 'test') { await make(); plan = first; await ran(); }
  if (role === 'test run after the refutation') {
    await refutation();
    await make();
    plan = first;
    await link(store, research_id, 'test', {record_id: plan});
    await say('result', note(store, 'salió mal', {source_ref: 'fixture:lab'}), {says: 'against', test: plan});
  }
  if (role === 'result') { await make(); await say('result', first, {says: 'for'}); await refutation(); }
  if (role === 'refutation') { await make(); await say('refutation', first); }
  if (role === 'reopening') {
    if (moment === 'later') { plan = note(store, 'la prueba de siempre'); await ran(); } else await refutation();
    await make();
    await reopen(store, research_id, h, first);
    await refutation();
  }
  // It comes back.
  if (form === 'copy of a corrected version') await rewrite(store, [first], 'escrita de otra forma', 'fixture:corregida');
  const back = form === 'same identifier' ? first :
    note(store, OLD, {source_ref: form === 'copy under another source' ? 'fixture:otro' : OLD_SOURCE});
  if (form === 'copy of a withdrawn version') {
    store.execute(scope, 'revoke', {...revocation(`x${serial++}`, original), expected_version: 2});
  }
  const state = async () => of(await show(store, research_id), h);
  if (role === 'test' || role === 'test run after the refutation') {
    if (form !== 'same identifier') await link(store, research_id, 'test', {record_id: back});
    if (moment === 'count') return (await show(store, research_id)).missing.tests_without_result.length;
    const report = another();
    if (moment === 'reopen') {
      await say('result', report, {says: 'for', test: back});
      return tried(reopen(store, research_id, h, report));
    }
    await reopen(store, research_id, h, report);
    return tried(say('result', report, {says: 'for', test: back}));
  }
  if (moment === 'reopen') return tried(reopen(store, research_id, h, back));
  if (role === 'result') {
    if (moment === 'count') { await tried(say('result', back, {says: 'for'})); return (await state()).results.for; }
    await reopen(store, research_id, h, another());
    const answer = await tried(say('result', back, {says: 'for'}));
    return `${answer} ${(await state()).status}`;
  }
  if (role === 'refutation') {
    if (moment === 'count') { await tried(say('refutation', back)); return (await state()).refutations.length; }
    await reopen(store, research_id, h, another());
    const answer = await tried(say('refutation', back));
    return `${answer} ${(await state()).status}`;
  }
  if (moment === 'count') {
    await say('result', form === 'copy of a corrected version' ? (await show(store, research_id)).hypotheses[0].reopenings[0].record_id : first,
      {says: 'for'});
    await tried(say('result', back, {says: 'for'}));
    return (await state()).results.for;
  }
  await reopen(store, research_id, h, another());
  return tried(say('result', back, {says: 'for', test: plan}));
}

// The expected answers, in the order of FORMS.
const NO = 'CONFLICT';
const YES = 'accepted';
const TABLE: Record<Role, Record<Moment, unknown[]>> = {
  test: {
    reopen: [NO, NO, NO, NO, YES],
    later: [NO, NO, NO, NO, YES],
    count: [0, 0, 0, 0, 1],
  },
  'test run after the refutation': {
    reopen: [NO, NO, NO, NO, YES],
    later: [NO, NO, NO, NO, YES],
    count: [0, 0, 0, 0, 1],
  },
  result: {
    reopen: [NO, NO, NO, NO, YES],
    later: [`${NO} reopened`, `${YES} reopened`, `${YES} reopened`, `${YES} reopened`, `${YES} reopened`],
    count: [1, 1, 1, 1, 2],
  },
  refutation: {
    reopen: [NO, NO, NO, NO, YES],
    later: [`${NO} reopened`, `${YES} refuted`, `${YES} refuted`, `${YES} refuted`, `${YES} refuted`],
    count: [1, 2, 2, 2, 2],
  },
  reopening: {
    reopen: [NO, NO, NO, NO, YES],
    later: [NO, NO, NO, NO, YES],
    count: [1, 1, 1, 1, 2],
  },
};

test('C3 C4: what is the same, by role, form and moment', async t => {
  const found: Record<string, unknown[]> = {};
  const expected: Record<string, unknown[]> = {};
  for (const [role, moments] of Object.entries(TABLE) as Array<[Role, Record<Moment, unknown[]>]>) {
    for (const [moment, answers] of Object.entries(moments) as Array<[Moment, unknown[]]>) {
      expected[`${role} ${moment}`] = answers;
      found[`${role} ${moment}`] = [];
      for (const form of FORMS) found[`${role} ${moment}`].push(await cell(t, role, form, moment));
    }
  }
  assert.deepEqual(found, expected);
});

// ── Review 4 ───────────────────────────────────────────────────────────────

const MOISTURE = 'medir la humedad de la harina';

test('C3: a test first run after the refutation is not run again until it comes out well, in either order', async t => {
  for (const says of ['against', 'for', 'unclear']) {
    for (const savedAgain of [false, true]) {
      for (const order of ['link, then reopen', 'reopen, then link']) {
        const name = `${says} first, ${savedAgain ? 'the test saved again' : 'the same identifier'}: ${order}`;
        const store = workspace(t).open();
        const b = await bakery(store);
        const tried = async (record_id: string) => link(store, b.research_id, 'test', {record_id, about: b.mill});
        let again = note(store, MOISTURE);
        await tried(again);
        await link(store, b.research_id, 'result', {record_id: note(store, 'la primera medida'), about: b.mill, says, test: again});
        if (savedAgain) await tried(again = note(store, MOISTURE, {source_ref: 'fixture:otra-vez'}));
        const second = note(store, 'la segunda medida dio la razón', {source_ref: 'fixture:segunda'});
        const result = () => link(store, b.research_id, 'result', {record_id: second, about: b.mill, says: 'for', test: again});
        const reopening = () => reopen(store, b.research_id, b.mill, second);
        const [before, refusedOne] = order === 'link, then reopen' ? [result, reopening] : [reopening, result];
        await before();
        await assert.rejects(refusedOne(), refused('CONFLICT'), name);
      }
    }
  }
});

test('C3 C6: a withdrawn result is not an earlier run of its test, in either order', async t => {
  for (const order of ['link, then reopen', 'reopen, then link']) {
    const store = workspace(t).open();
    const b = await bakery(store);
    revoke(store, b.outcome);
    const report = note(store, 'repetida la hornada, ahora subió');
    const result = () => link(store, b.research_id, 'result', {record_id: report, about: b.mill, says: 'for', test: b.plan});
    const reopening = () => reopen(store, b.research_id, b.mill, report);
    const [one, two] = order === 'link, then reopen' ? [result, reopening] : [reopening, result];
    await one();
    await assert.doesNotReject(two(), order);
    assert.equal(of(await show(store, b.research_id), b.mill).status, 'reopened', order);
  }
});

// Control: what is declared after a reopening does not undo it.
test('C3: a result of the test declared after the reopening does not make its note an old one', async t => {
  const store = workspace(t).open();
  const b = await bakery(store);
  const test_ = note(store, MOISTURE);
  await link(store, b.research_id, 'test', {record_id: test_, about: b.mill});
  const report = note(store, 'un informe nuevo del molino');
  await reopen(store, b.research_id, b.mill, report);
  await link(store, b.research_id, 'result', {record_id: note(store, 'medida más tarde'), about: b.mill, says: 'for', test: test_});
  await assert.doesNotReject(link(store, b.research_id, 'result', {record_id: report, about: b.mill, says: 'for', test: test_}));
});

// An earlier run is one saved before the proof: what is linked first says nothing about which run came first.
test('C3 N4: the first result of a new test reopens, whatever later results of it are linked before', async t => {
  for (const says of ['for', 'against', 'unclear']) {
    for (const other of [false, true]) {
      const name = `a later ${says} result of the test, about ${other ? 'another' : 'the same'} hypothesis`;
      const store = workspace(t).open();
      const b = await bakery(store);
      const test_ = note(store, MOISTURE);
      await link(store, b.research_id, 'test', {record_id: test_, about: b.mill});
      const first = note(store, 'la primera medida dio la razón', {source_ref: 'fixture:primera'});
      const second = note(store, 'la segunda medida, otro día', {source_ref: 'fixture:segunda'});
      const about = other ?
        (await link(store, b.research_id, 'hypothesis', {statement: 'el horno pierde calor'})).claim_id as string : b.mill;
      await link(store, b.research_id, 'result', {record_id: first, about: b.mill, says: 'for', test: test_});
      await link(store, b.research_id, 'result', {record_id: second, about, says, test: test_});
      // The later run is still not a new one.
      await assert.rejects(reopen(store, b.research_id, b.mill, second), refused('CONFLICT'), name);
      await assert.doesNotReject(reopen(store, b.research_id, b.mill, first), name);
      assert.equal(of(await show(store, b.research_id), b.mill).status, 'reopened', name);
    }
  }
});

// The same without a model: a set of commands is taken whole in every order, or in none. Refutations stay out, as they
// close a hypothesis and are answered only by what is saved after them.
test('C3: results and a reopening are all accepted in every order, or in none', async t => {
  let store!: Store;
  let cases = 0;
  const differ: string[] = [];
  for (const saved of ['before the refutation', 'before the proof', 'after the proof']) {
    for (const shape of ['new', 'same words', 'same source']) {
      for (const says of ['for', 'against', 'unclear']) {
        for (const other of [false, true]) {
          for (const tested of [false, true]) {
            const name = [saved, shape, says, other ? 'another hypothesis' : 'the same', tested ? 'with the test' : 'no test'].join(', ');
            const whole: string[] = [];
            for (const order of ['abc', 'acb', 'bac', 'bca', 'cab', 'cba']) {
              if (cases++ % 100 === 0) {
                store = workspace(t).open();
                (store as unknown as {db: DatabaseSync}).db.exec('PRAGMA synchronous=OFF');
              }
              const owner = {...scope, namespace: `p${cases}`};
              const save = (words: string, source: string) => (store.execute(owner, 'observe',
                {...observation(`${owner.namespace}-${words}-${source}`, words), source_ref: source}) as Json).record_id as string;
              const write = async (operation: string, input: Json, key: string) =>
                run(store, operation, {idempotency_key: `${owner.namespace}-${key}`, ...input}, owner) as Promise<Json>;
              const {research_id} = await write('open', {question_record_id: save('una pregunta', 'fixture:q')}, 'o');
              const add = async (role: string, input: Json, key: string) => write('link', {research_id, role, ...input}, key);
              const h = (await add('hypothesis', {statement: 'una hipótesis'}, 'h')).claim_id;
              const about = other ? (await add('hypothesis', {statement: 'otra hipótesis'}, 'i')).claim_id : h;
              const test_ = save(MOISTURE, 'fixture:plan');
              await add('test', {record_id: test_}, 't');
              const x = () => save(shape === 'same words' ? 'la medida' : 'otra medida', shape === 'same source' ? 'fixture:medida' : 'fixture:x');
              let second = saved === 'before the refutation' ? x() : '';
              await add('refutation', {record_id: save('salió mal', 'fixture:no'), about: h}, 'r');
              if (saved === 'before the proof') second = x();
              const proof = save('la medida', 'fixture:medida');
              if (saved === 'after the proof') second = x();
              const commands: Record<string, () => Promise<Json>> = {
                a: () => add('result', {record_id: second, about, says, ...(tested && {test: test_})}, 'a'),
                b: () => write('reopen', {research_id, claim_id: h, record_id: proof}, 'b'),
                c: () => add('result', {record_id: proof, about: h, says: 'for', test: test_}, 'c'),
              };
              let taken = 'all';
              for (const command of order) {
                try {
                  await commands[command]();
                } catch (error) {
                  if ((error as CortexError).code !== 'CONFLICT') throw error;
                  taken = 'not all';
                }
              }
              whole.push(taken);
            }
            if (new Set(whole).size > 1) differ.push(`${name}: ${whole.join(' ')}`);
          }
        }
      }
    }
  }
  assert.deepEqual(differ, []);
});

// An earlier run declared as the refutation is an earlier run; without the test it only closes again.
test('C3: a refutation after a reopening is accepted, unless it declares an earlier run of the test of the proof', async t => {
  const store = workspace(t).open();
  const b = await bakery(store);
  const test_ = note(store, MOISTURE);
  await link(store, b.research_id, 'test', {record_id: test_, about: b.mill});
  const earlier = note(store, 'una medida que salió mal', {source_ref: 'fixture:primera'});
  const proof = note(store, 'otra medida que dio la razón', {source_ref: 'fixture:segunda'});
  await link(store, b.research_id, 'result', {record_id: proof, about: b.mill, says: 'for', test: test_});
  await reopen(store, b.research_id, b.mill, proof);
  await assert.rejects(link(store, b.research_id, 'refutation', {record_id: earlier, about: b.mill, test: test_}), refused('CONFLICT'));
  await link(store, b.research_id, 'refutation', {record_id: earlier, about: b.mill});
  assert.equal(of(await show(store, b.research_id), b.mill).status, 'refuted');
});

// Counted and not timed: each reopening is weighed again on every link, and what that reads is asked for once.
test('C2: what a link asks of the database does not grow with reopenings times notes', async t => {
  const store = workspace(t).open();
  const db = (store as unknown as {db: DatabaseSync}).db;
  db.exec('PRAGMA synchronous=OFF');
  const b = await bakery(store);
  const say = (role: string, name: string) =>
    link(store, b.research_id, role, {record_id: note(store, name, {source_ref: `fixture:${name}`}), about: b.mill,
      ...(role === 'result' && {says: 'for'})});
  for (let r = 0; r < 5; r++) {
    for (let i = 0; i < 8; i++) await say('result', `medida ${r} ${i}`);
    await reopen(store, b.research_id, b.mill, note(store, `informe ${r}`, {source_ref: `fixture:informe ${r}`}));
    await say('refutation', `no ${r}`);
  }
  let asked = 0;
  const prepare = db.prepare.bind(db);
  db.prepare = sql => { asked++; return prepare(sql); };
  await say('result', 'una más');
  assert.ok(asked < 600, `${asked} statements for one link in a file of 50 notes and 5 reopenings`);
});

// ── Every order ────────────────────────────────────────────────────────────

// The invariant of the contract: a refuted hypothesis is only reopened with a proof that had not been weighed before,
// in whatever order things are written. The model below says that with words, sources and two moments (when a note was
// first saved, when it was linked), and asks nothing of the program. After a `reopen` that is accepted, its note has
// nothing weighed before; an accepted `link` adds nothing weighed to any reopening there already is. And the other way
// round, as the control: what is refused is what the model would not accept, so that refusing more does not pass.
const FACTS = ['save', 'twin', 'copy', 'like support', 'like earlier', 'like refutation', 'like old result', 'stale',
  'correct stale', 'words of the stale one', 'correct', 'for', 'against', 'unclear', 'earlier', 'later', 'refute', 'refute with it', 'reopen', 'withdraw',
  'retest'] as const;
type Fact = typeof FACTS[number];
const PREFIXES = ['test never run', 'reopened and refuted again', 'test run before the refutation'] as const;

type Held = {id: string; words: Set<string>; sources: Set<string>; saved: number; gone: boolean};
type Weight = {kind: 'support' | 'result' | 'refutation' | 'reopening'; note: Held; at: number; says?: string; test?: true;
  elsewhere?: true};

const shares = (a: Set<string>, b: Set<string>) => [...a].some(item => b.has(item));

// What had been weighed before of the reopening `links[index]`, one name for each thing.
function weighedIn(links: Weight[], index: number): string[] {
  const {note: proof, at} = links[index];
  if (proof.gone) return [];
  const mark = Math.max(...links.filter(link => link.kind === 'refutation' && link.at < at).map(link => link.at));
  const found = proof.saved < mark ? ['saved before the refutation'] : [];
  const copy = (note: Held) => !note.gone && shares(note.words, proof.words);
  for (const link of links) {
    const before = link.note.saved < mark || ((link.kind === 'refutation' || link.kind === 'reopening') && link.at < at);
    if (link.note !== proof && !link.note.gone && !link.elsewhere && before &&
      (shares(link.note.words, proof.words) || shares(link.note.sources, proof.sources))) found.push(`origin ${link.note.id}`);
    if (link.says === 'unclear' && !link.elsewhere && copy(link.note)) found.push(`unclear ${link.note.id}`);
  }
  if (!links.some(link => link.test && copy(link.note))) return found;
  for (const link of links) {
    const itself = link.note === proof || (copy(link.note) && link.note.saved > mark && link.says !== 'against');
    if (link.test && !link.note.gone && !itself && link.note.saved < proof.saved) found.push(`run ${link.note.id}`);
  }
  return found;
}

const weighedAll = (links: Weight[]) => links.flatMap((link, i) =>
  link.kind === 'reopening' ? weighedIn(links, i).map(what => `${link.at}: ${what}`) : []);

// One file in a namespace of its own, taken to where `prefix` says, and then the facts one by one.
// `broken` keeps the first sequence that breaks the invariant in each way: by the write and by what had been weighed.
async function sequence(store: Store, namespace: string, prefix: typeof PREFIXES[number], facts: Fact[], accepted: {n: number},
  broken: Map<string, string>) {
  const owner = {...scope, namespace};
  let clock = 0;
  let key = 0;
  const links: Weight[] = [];
  const save = (words: string, source: string): Held => ({
    id: (store.execute(owner, 'observe', {...observation(`${namespace}-${key++}`, words), source_ref: source}) as Json).record_id,
    words: new Set([words]), sources: new Set([source]), saved: ++clock, gone: false});
  const fresh = (words = `nota ${++key}`, source = `fixture:s${++key}`) => save(words, source);
  const question = save('una pregunta', 'fixture:q');
  const {research_id} = await run(store, 'open', {question_record_id: question.id, idempotency_key: `${namespace}-o`}, owner) as Json;
  const write = async (operation: string, input: Json) =>
    run(store, operation, {research_id, idempotency_key: `${namespace}-w${key++}`, ...input}, owner);

  const support = fresh('el apoyo', 'fixture:apoyo');
  const h = (await write('link', {role: 'hypothesis', statement: 'una hipótesis', support: [{record_id: support.id, group: 'g'}]})).claim_id;
  links.push({kind: 'support', note: support, at: ++clock});
  const stale = fresh('una nota de antes', 'fixture:antes');
  let test = fresh('la prueba', 'fixture:plan');
  await write('link', {role: 'test', record_id: test.id, about: h});

  // An accepted write goes into the model. A refused one leaves nothing, and the model has to say why.
  const tried = async (operation: 'link' | 'reopen', weight: Weight, input: Json, name: string) => {
    weight.at = ++clock;
    const before = new Set(weighedAll(links));
    const after = [...links, weight];
    const added = operation === 'reopen' ? weighedIn(after, links.length) : weighedAll(after).filter(what => !before.has(what));
    const broke = (way: string) => { if (!broken.has(way)) broken.set(way, facts.join(', ')); };
    try {
      await write(operation, input);
    } catch (error) {
      const {code} = error as CortexError;
      if (code !== 'CONFLICT' && code !== 'NOT_FOUND') throw error;
      const reopened = Math.max(0, ...links.filter(link => link.kind === 'reopening' && !link.note.gone).map(link => link.at));
      const why = weight.note.gone || added.length > 0 || (operation === 'reopen' ?
        !links.some(link => link.kind === 'refutation' && link.at > reopened) :
        links.some(link => link.kind === weight.kind && link.note === weight.note && !link.elsewhere));
      if (!why) broke(`refused ${name}: nothing was weighed before`);
      return;
    }
    links.push(weight);
    for (const what of added) {
      broke(`${operation === 'reopen' ? 'reopen' : `link ${name}`}: ${what.replace(/^\d+: /, '').replace(/ [0-9a-f]{8}-.*/, '')}`);
    }
    if (operation === 'reopen') accepted.n++;
  };
  const result = (note: Held, says: string, name: string) => tried('link', {kind: 'result', note, at: 0, says, ...(says !== 'unclear' && {test: true as const})},
    {role: 'result', record_id: note.id, about: h, says, ...(says !== 'unclear' && {test: test.id})}, name);
  const refute = (note = fresh(undefined, undefined), withTest = false) => tried('link',
    {kind: 'refutation', note, at: 0, ...(withTest && {test: true as const})},
    {role: 'refutation', record_id: note.id, about: h, ...(withTest && {test: test.id})}, 'refute');
  const reopening = (note: Held) => tried('reopen', {kind: 'reopening', note, at: 0}, {claim_id: h, record_id: note.id}, 'reopen');

  let old: Held | undefined;
  const refutation = fresh('salió mal', 'fixture:no');
  if (prefix === 'test run before the refutation') {
    old = fresh('el resultado de antes', 'fixture:lab');
    await result(old, 'against', 'old result');
    await refute(refutation, true);
  } else await refute(refutation);
  const earlier = fresh('la medida temprana', 'fixture:temprana');
  const first = fresh('la medida', 'fixture:medida');
  let latest = first;
  if (prefix === 'reopened and refuted again') {
    await reopening(first);
    await refute();
    // The test had also run for another hypothesis: its note weighs nothing about this one, but it is a run.
    const other = (await write('link', {role: 'hypothesis', statement: 'otra hipótesis'})).claim_id;
    await write('link', {role: 'result', record_id: stale.id, about: other, says: 'for', test: test.id});
    links.push({kind: 'result', note: stale, at: ++clock, says: 'for', test: true, elsewhere: true});
  }

  const correct = async (note: Held) => {
    if (note.gone) return;
    const words = `corregida ${++key}`;
    const source = `fixture:c${key++}`;
    const {parseBatch, runBatch} = await import('../src/batch.ts');
    note.id = runBatch(store, owner, parseBatch({schema_version: 1, observe: [{...observation(`${namespace}-c${key}`, words),
      source_ref: source, replaces: [{record_id: note.id, expected_version: 1}]}]})).observe[0].record_id as string;
    note.words.add(words);
    note.sources.add(source);
    clock++;
  };
  const last = <T>(set: Set<T>) => [...set].at(-1)!;
  for (const fact of facts) {
    if (fact === 'save') latest = fresh();
    else if (fact === 'twin') latest = fresh(last(latest.words), last(latest.sources));
    else if (fact === 'copy') latest = fresh([...first.words][0]);
    else if (fact === 'like support') latest = fresh(undefined, 'fixture:apoyo');
    else if (fact === 'like earlier') latest = fresh(undefined, 'fixture:temprana');
    else if (fact === 'like refutation') latest = fresh(undefined, 'fixture:no');
    else if (fact === 'like old result') latest = fresh(undefined, 'fixture:lab');
    else if (fact === 'stale') latest = stale;
    else if (fact === 'correct stale') { await correct(stale); latest = stale; }
    else if (fact === 'words of the stale one') latest = fresh([...stale.words][0]);
    else if (fact === 'correct') await correct(first);
    else if (fact === 'for' || fact === 'against' || fact === 'unclear') await result(latest, fact, fact);
    else if (fact === 'earlier') await result(earlier, 'against', fact);
    else if (fact === 'later') await result(fresh(), 'against', fact);
    else if (fact === 'refute') await refute();
    else if (fact === 'refute with it') await refute(latest);
    else if (fact === 'reopen') await reopening(latest);
    else if (fact === 'withdraw') {
      const note = old ?? earlier;
      if (!note.gone) store.execute(owner, 'revoke', revocation(`${namespace}-x${key++}`, note.id));
      note.gone = true;
    } else {
      test = fresh('la prueba', `fixture:otra-vez-${key}`);
      await write('link', {role: 'test', record_id: test.id, about: h});
    }
  }
}

// Only a `reopen` or a note linked can break it, so a sequence is run when it has a `reopen` and ends in one of those:
// any other says nothing that a shorter one does not. All of those of three facts after each prefix are run (728), and
// with them all the shorter ones, which are their beginnings. Of the longer ones a sample with a fixed seed: 100 of the
// 18 088 of four facts and 100 of the 435 848 of five, so 453 736 are left out after each prefix.
const CHECKED: Fact[] = ['for', 'against', 'unclear', 'earlier', 'later', 'refute', 'refute with it', 'reopen'];
const SAMPLE: Record<number, number> = {4: 100, 5: 100};
function* sequences(length: number): Generator<Fact[]> {
  if (length === 0) { yield []; return; }
  for (const head of sequences(length - 1)) for (const fact of FACTS) yield [...head, fact];
}
const runs = (facts: Fact[]) => facts.includes('reopen') && CHECKED.includes(facts.at(-1)!);
function sampled(length: number, count: number, seed: number): Fact[][] {
  let state = seed;
  const next = (n: number) => { state = (Math.imul(state, 1664525) + 1013904223) >>> 0; return Math.floor(state / 2 ** 32 * n); };
  const drawn: Fact[][] = [];
  while (drawn.length < count) {
    const list = Array.from({length}, () => FACTS[next(FACTS.length)]);
    if (runs(list)) drawn.push(list);
  }
  return drawn;
}

for (const [i, prefix] of PREFIXES.entries()) {
  test(`C3: a hypothesis is only reopened with a proof not weighed before, in any order: ${prefix}`, async t => {
    const list = [...[...sequences(3)].filter(runs),
      ...Object.entries(SAMPLE).flatMap(([length, count]) => sampled(Number(length), count, 20261229 + i))];
    const accepted = {n: 0};
    const broken = new Map<string, string>();
    let store!: Store;
    for (const [n, facts] of list.entries()) {
      // A new database now and then: a namespace per sequence, and none of them large.
      if (n % 100 === 0) {
        store = workspace(t).open();
        // Nothing here has to outlive the process: without waiting for the disk this takes a tenth of the time.
        (store as unknown as {db: DatabaseSync}).db.exec('PRAGMA synchronous=OFF');
      }
      await sequence(store, `s${n}`, prefix, facts, accepted, broken);
    }
    assert.deepEqual(Object.fromEntries(broken), {});
    // Refusing everything would keep the invariant too.
    assert.ok(accepted.n > list.length / 10, `${accepted.n} reopenings accepted of ${list.length} sequences`);
    t.diagnostic(`${list.length} sequences, ${accepted.n} reopenings accepted`);
  });
}
