// SC-013 annex A2: the pieces of the memory together, and a copy that takes all of them. Invented data only; the format is
// docs/contracts/backup-set-v5.md.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import * as validity from '../src/validity.ts';
import { record } from '../src/review.ts';
import { runAgenda } from '../src/agenda.ts';
import { depends } from '../src/dependencies_cli.ts';
import { READS } from '../src/reads.ts';
import { runResearch } from '../src/research.ts';
import { recordImport, runSources } from '../src/sources.ts';
import { readRequest } from '../src/start.ts';
import { observeFields, type Store, type StoreOptions } from '../src/store.ts';
import { named } from './support/named.ts';
import { cli, observation, refused, revocation, saved, scope, type Workspace, workspace } from './support/sc014.ts';
import { tidied } from './support/tidied.ts';

const sha = (bytes: string | Buffer) => createHash('sha256').update(bytes).digest('hex');
const partFile = (index: number) => `part-${String(index).padStart(5, '0')}.json`;
const manifestOf = (dir: string): Record<string, any> => JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'));

const exported = (store: Store, directory: string) => store.execute(scope, 'export-set', {directory, history: true}) as {watermark: string};
let targets = 0;
// Another computer: the ledger that was kept, and no database. `watermark` is what the person kept.
function restored(w: Workspace, set: string, watermark: string = manifestOf(set).watermark, options: StoreOptions = {}): string {
  const path = join(w.dir, `target-${targets++}.sqlite`);
  copyFileSync(w.db + '.withdrawn', path + '.withdrawn');
  const before = process.env.CORTEX_WITHDRAWAL_WATERMARK;
  process.env.CORTEX_WITHDRAWAL_WATERMARK = watermark;
  let store: Store | undefined;
  try {
    store = w.open(path, {exclusive: true, ...options});
    store.execute(scope, 'restore-set', {directory: set});
  } finally {
    store?.close();
    if (before === undefined) delete process.env.CORTEX_WITHDRAWAL_WATERMARK;
    else process.env.CORTEX_WITHDRAWAL_WATERMARK = before;
  }
  return path;
}
function corrected(store: Store, key: string, old: string, text: string): string {
  return store.inBatch(scope, steps => {
    const {receipt} = steps.observe({...observeFields(observation(key, text)), replacing: {targets: [{record_id: old, expected_version: 1}], reason_code: 'outdated'}});
    steps.settle();
    return receipt.record_id;
  });
}
// The rows of a table that a copy carries, as they were written.
function rows(path: string, table: string): object[] {
  const db = new DatabaseSync(path, {readOnly: true});
  try { return db.prepare(`SELECT * FROM ${table} WHERE namespace=? ORDER BY rowid`).all(scope.namespace).map(row => ({...row})); } finally { db.close(); }
}
// What no command does: the guards of the tables are taken out first, and the next opening puts them back.
const damage = (path: string, sql: string) => {
  const db = new DatabaseSync(path);
  try {
    for (const {name} of db.prepare("SELECT name FROM sqlite_schema WHERE type='trigger' AND name LIKE 'guard_%'").all()) db.exec(`DROP TRIGGER ${name}`);
    db.exec(sql);
  } finally { db.close(); }
};

// C2

test('C2: conditions come back as they were, also those that a correction inherited and the person took away', t => {
  const w = workspace(t);
  const store = w.open();
  const [before, base, other] = ['before', 'base', 'other'].map(key => saved(store, key, `texto inventado ${key}`));
  const claim = (store.execute(scope, 'claim_add', {statement: 'una afirmación inventada', idempotency_key: 'c',
    support: [{record_id: other, group: 'g'}]}) as {claim_id: string}).claim_id;
  const link = (dependent_id: string, condition_id: string, group?: string) => depends(w.db, scope, 'add', {dependent_id, condition_id, group});
  link(before, base, 'one');
  link(before, other, 'two');
  const after = corrected(store, 'after', before, 'texto inventado after');
  // Writing the correction again would bring this one back.
  depends(w.db, scope, 'remove', {dependent_id: after, condition_id: base});
  link(base, claim);
  link(claim, after);
  store.execute(scope, 'revoke', revocation('r', other));
  const kept = rows(w.db, 'dependencies');
  assert.equal(kept.length, 5);
  const said = (path: string) => [before, base, other, after, claim].map(id => depends(path, scope, 'list', {id}).depends);
  const seen = said(w.db);
  const set = join(w.dir, 'set');
  exported(store, set);
  const path = restored(w, set);
  assert.deepEqual(rows(path, 'dependencies'), kept);
  assert.deepEqual(said(path), seen);
});

test('C2: a link to something that the copy does not have is named, and nothing is restored', t => {
  const w = workspace(t);
  const store = w.open();
  const [note, base] = ['note', 'base'].map(key => saved(store, key, `texto inventado ${key}`));
  depends(w.db, scope, 'add', {dependent_id: note, condition_id: base});
  store.close();
  const lost = '00000000-0000-4000-8000-000000000001';
  damage(w.db, `UPDATE dependencies SET condition_id='${lost}'`);
  const set = join(w.dir, 'set');
  exported(w.open(), set);
  const error = refused(() => restored(w, set), 'INVALID_BUNDLE', /^SET_LINKS_MISSING: /);
  assert.match(error.detail!, new RegExp(`dependencies: ${lost}`));
  assert.ok(!error.detail!.includes('inventado'));
  assert.deepEqual(rows(join(w.dir, `target-${targets - 1}.sqlite`), 'records'), []);
});

test('C2: notes and claims come back in the order in which they were saved', t => {
  const w = workspace(t);
  const store = w.open();
  const notes = Array.from({length: 12}, (_, i) => saved(store, `n${i}`, `texto inventado ${i}`));
  const claims = Array.from({length: 8}, (_, i) => (store.execute(scope, 'claim_add', {statement: `afirmación inventada ${i}`,
    idempotency_key: `c${i}`}) as {claim_id: string}).claim_id);
  const seen = (from: Store) => {
    const reader = from.reader(scope);
    const [{records}] = reader.batch({schema_version: 1, steps: [{op: 'list', limit: 50}]}).steps as unknown as Array<{records: Array<{record_id: string}>}>;
    return [records.map(note => note.record_id), reader.claims({}).claims.map(claim => claim.claim_id)];
  };
  assert.deepEqual(seen(store), [notes, claims]);
  const set = join(w.dir, 'set');
  exported(store, set);
  assert.deepEqual(seen(w.open(restored(w, set))), [notes, claims]);
});

// The bytes of a database and of what is beside it.
const inBytes = (path: string, text: string) => readdirSync(dirname(path)).filter(name => name.startsWith(basename(path)))
  .filter(name => readFileSync(join(dirname(path), name)).includes(text));
const SOURCES = ['sources', 'source_revisions', 'source_notes', 'source_reasons', 'source_seals'];

test('C2: sources come back with every revision, the notes of each, and why one was not taken whole', t => {
  const w = workspace(t);
  const store = w.open();
  const [first, second] = ['first', 'second'].map(key => saved(store, key, `texto inventado ${key}`));
  const register = (key: string, content: string, resource = 'acta-1') => runSources(store, scope, 'register', {domain: 'actas', resource,
    state: 'received', content_sha256: sha(content), content_date: '2026-01-02T03:04:05Z', allowed_scope: 'equipo', idempotency_key: key}) as {source_id: string; revision: number};
  const {source_id} = register('s1', 'primer contenido');
  const link = (key: string, revision: number, record_id: string) => runSources(store, scope, 'link',
    {source_id, revision, notes: [{record_id, expected_version: 1}], idempotency_key: key});
  link('l1', 1, first);
  register('s2', 'segundo contenido');
  link('l2', 2, second);
  runSources(store, scope, 'register', {domain: 'actas', resource: 'acta-2', state: 'no_access', idempotency_key: 's3'});
  const content = 'contenido con algo que quedó fuera';
  const db = new DatabaseSync(w.db);
  recordImport(db, scope.namespace, 'import:notas', [{resource: 'a.md', hash: sha(content), state: 'partial', reason: 'secret', notes: [second],
    content, told: {secrets: [{line: 3, kind: 'contraseña en una dirección'}], flags: ['secret'], recognised: []}}]);
  db.close();
  const seen = (from: Store) => {
    const list = runSources(from, scope, 'list', {}) as {sources: Array<{source_id: string}>};
    return [list, ...list.sources.map(({source_id}) => runSources(from, scope, 'show', {source_id}))];
  };
  const before = seen(store);
  const set = join(w.dir, 'set');
  exported(store, set);
  const path = restored(w, set);
  for (const table of SOURCES) assert.deepEqual([table, rows(path, table)], [table, rows(w.db, table)]);
  assert.deepEqual(seen(w.open(path)), before);
});

test('C2: a revision or a note that the sources speak of and the copy does not have is named', t => {
  const w = workspace(t);
  const store = w.open();
  const note = saved(store, 'n', 'texto inventado');
  const {source_id} = runSources(store, scope, 'register', {domain: 'actas', resource: 'acta-1', state: 'no_access', idempotency_key: 's'}) as {source_id: string};
  runSources(store, scope, 'link', {source_id, revision: 1, notes: [{record_id: note, expected_version: 1}], idempotency_key: 'l'});
  store.close();
  const lost = '00000000-0000-4000-8000-000000000002';
  for (const [sql, named] of [[`UPDATE source_notes SET record_id='${lost}'`, `source_notes: ${lost}`],
    [`UPDATE source_notes SET record_id='${note}', revision=7`, `source_notes: ${source_id}`],
    [`UPDATE source_notes SET revision=1; UPDATE sources SET id='${lost}'`, `source_revisions: ${source_id}`]]) {
    damage(w.db, sql);
    const set = join(w.dir, `set-${named.slice(-3)}-${targets}`);
    exported(w.open(), set);
    const error = refused(() => restored(w, set), 'INVALID_BUNDLE', /^SET_LINKS_MISSING: /);
    assert.ok(error.detail!.includes(named), error.detail);
  }
});

test('C6: the hash of a source does not come back in plain from a copy older than the withdrawal of its note, and its content is still known', t => {
  const w = workspace(t);
  const store = w.open();
  const text = 'la frase inventada del faro violeta';
  const note = saved(store, 'n', text);
  const register = (from: Store, key: string, resource: string) => runSources(from, scope, 'register',
    {domain: 'actas', resource, state: 'received', content_sha256: sha(text), idempotency_key: key}) as {source_id: string; revision: number; new_revision: boolean};
  const {source_id} = register(store, 's1', 'acta-1');
  register(store, 's2', 'acta-2');
  runSources(store, scope, 'link', {source_id, revision: 1, notes: [{record_id: note, expected_version: 1}], idempotency_key: 'l'});
  const set = join(w.dir, 'set');
  const {watermark} = exported(store, set);
  // The copy was made before, and holds it.
  assert.ok(readdirSync(set).some(name => readFileSync(join(set, name)).includes(sha(text))));
  // A database beside a ledger that already knows of the withdrawal gives none of it to a new copy either.
  const behind = join(w.dir, 'behind.sqlite');
  copyFileSync(w.db, behind);
  store.execute(scope, 'revoke', revocation('r', note));
  copyFileSync(w.db + '.withdrawn', behind + '.withdrawn');
  const late = join(w.dir, 'late');
  exported(w.open(behind), late);
  for (const directory of [set, late]) {
    if (directory === late) assert.deepEqual(readdirSync(late).filter(name => readFileSync(join(late, name)).includes(sha(text))), []);
    const path = restored(w, directory, watermark);
    assert.deepEqual([inBytes(path, sha(text)), inBytes(path, text)], [[], []]);
    const back = w.open(path);
    for (const resource of ['acta-1', 'acta-2']) {
      const shown = runSources(back, scope, 'show', {domain: 'actas', resource}) as {current_revision: {content_sha256: string | null}; notes: object[]};
      assert.deepEqual([shown.current_revision.content_sha256, shown.notes], [null, []]);
      assert.equal(register(back, `again-${resource}`, resource).new_revision, false);
    }
  }
});

test('C6: a source whose name is a withdrawn text stops the restore until the person says so', t => {
  const w = workspace(t);
  const store = w.open();
  const text = 'la frase inventada del faro violeta';
  const note = saved(store, 'n', text);
  const {source_id} = runSources(store, scope, 'register', {domain: 'actas', resource: text, state: 'no_access', idempotency_key: 's'}) as {source_id: string};
  const set = join(w.dir, 'set');
  const {watermark} = exported(store, set);
  store.execute(scope, 'revoke', revocation('r', note));
  assert.throws(() => restored(w, set, watermark), (error: any) => error.code === 'WITHDRAWN_BEFORE' && error.recordIds.includes(source_id));
  restored(w, set, watermark, {keep: [source_id]});
});

const NOW = Date.now();
const day = (days: number) => new Date(NOW + days * 86_400_000).toISOString();
const DAY = {clock: () => NOW + 3 * 86_400_000};

test('C2: the agenda comes back with its conditions, its closings and what was put off, and asks for the same', t => {
  const w = workspace(t);
  const store = w.open(w.db, DAY);
  const [base, proof] = ['base', 'proof'].map(key => saved(store, key, `texto inventado ${key}`));
  const claim = (store.execute(scope, 'claim_add', {statement: 'una afirmación inventada', idempotency_key: 'c',
    support: [{record_id: base, group: 'g'}]}) as {claim_id: string}).claim_id;
  const add = (key: string, conditions: object[], extra: object = {}) => (runAgenda(store, scope, 'add', {...observation(key, `tarea inventada ${key}`),
    type: 'intention', match: 'any', conditions, expires_at: day(200), project: 'faro', ...extra}) as {agenda_id: string}).agenda_id;
  const [first, second, third, fourth] = [add('a1', [{on: 'date', at: day(1)}]), add('a2', [{on: 'note_changed', record_id: base}, {on: 'claim_state', claim_id: claim, state: 'current'}]),
    add('a3', [{on: 'note_added', project: 'faro', kind: 'dato'}]), add('a4', [{on: 'date', at: day(100)}])];
  // What enters is known by the order in which notes were saved.
  saved(store, 'entered', 'texto inventado que entra', {project: 'faro', kind: 'dato'});
  saved(store, 'late', 'texto inventado de otra clase', {project: 'faro', kind: 'idea'});
  const fifth = add('a5', [{on: 'note_added', project: 'faro', kind: 'dato'}]);
  corrected(store, 'a3-bis', third, 'tarea inventada a3, corregida');
  runAgenda(store, scope, 'defer', {agenda_id: first, until: day(50), idempotency_key: 'd1'});
  runAgenda(store, scope, 'defer', {agenda_id: second, until: day(50), idempotency_key: 'd2'});
  runAgenda(store, scope, 'resolve', {agenda_id: fourth, proof_record_id: proof, idempotency_key: 'r4'});
  runAgenda(store, scope, 'abandon', {agenda_id: second, reason_code: 'mistaken', idempotency_key: 'r2'});
  runAgenda(store, scope, 'reopen', {agenda_id: second, idempotency_key: 'o2'});
  const seen = (from: Store) => [runAgenda(from, scope, 'list', {}), runAgenda(from, scope, 'due', {}), runAgenda(from, scope, 'show', {agenda_id: fifth})];
  const before = seen(store);
  assert.deepEqual((before[0] as {intentions: Array<{attention: string}>}).intentions.map(one => one.attention), ['due', 'due', 'due', 'none', 'not_yet']);
  const set = join(w.dir, 'set');
  exported(store, set);
  const path = restored(w, set);
  for (const table of ['agenda', 'agenda_outcomes', 'agenda_deferrals']) assert.deepEqual([table, rows(path, table)], [table, rows(w.db, table)]);
  assert.deepEqual(seen(w.open(path, DAY)), before);
});

test('C2: what the agenda names and the copy does not have is said, also inside a condition', t => {
  const w = workspace(t);
  const store = w.open(w.db, DAY);
  const [base, proof] = ['base', 'proof'].map(key => saved(store, key, `texto inventado ${key}`));
  const {agenda_id} = runAgenda(store, scope, 'add', {...observation('a', 'tarea inventada'), type: 'intention', match: 'any',
    conditions: [{on: 'note_changed', record_id: base}, {on: 'date', at: day(1)}], expires_at: day(200)}) as {agenda_id: string};
  runAgenda(store, scope, 'defer', {agenda_id, until: day(50), idempotency_key: 'd'});
  runAgenda(store, scope, 'resolve', {agenda_id, proof_record_id: proof, idempotency_key: 'r'});
  store.close();
  const lost = '00000000-0000-4000-8000-000000000003';
  for (const [sql, table] of [[`UPDATE agenda SET conditions=replace(conditions, '${base}', '${lost}')`, 'agenda'],
    [`UPDATE agenda SET record_id='${lost}'`, 'agenda'], [`UPDATE agenda_outcomes SET proof_id='${lost}'`, 'agenda_outcomes'],
    [`UPDATE agenda_deferrals SET id='${lost}'`, 'agenda_deferrals']]) {
    const broken = join(w.dir, `broken-${targets}.sqlite`);
    copyFileSync(w.db, broken);
    copyFileSync(w.db + '.withdrawn', broken + '.withdrawn');
    damage(broken, sql);
    const set = join(w.dir, `set-${targets}`);
    exported(w.open(broken, DAY), set);
    const error = refused(() => restored(w, set), 'INVALID_BUNDLE', /^SET_LINKS_MISSING: /);
    assert.ok(error.detail!.includes(`${table}: ${lost}`), error.detail);
  }
});

// A question with a hypothesis that was refuted, reopened, and what is left to do.
function inquiry(store: Store) {
  const note = (key: string, text = `texto inventado ${key}`) => saved(store, key, text);
  const question = note('question', '¿por qué gotea el depósito inventado?');
  const {research_id} = runResearch(store, scope, 'open', {question_record_id: question, idempotency_key: 'open'}) as {research_id: string};
  const link = (key: string, fields: object) => runResearch(store, scope, 'link', {research_id, idempotency_key: key, ...fields}) as {claim_id: string};
  const support = note('support', 'la junta inventada está seca');
  const {claim_id} = link('h', {role: 'hypothesis', statement: 'la junta está rota', support: [{record_id: support, group: 'g'}]});
  const trial = note('test', 'mirar la junta con tinta');
  link('t', {role: 'test', record_id: trial, about: claim_id});
  link('r', {role: 'result', record_id: note('result', 'la tinta no pasa'), about: claim_id, says: 'against', test: trial});
  link('f', {role: 'refutation', record_id: note('against', 'la junta aguanta la presión'), about: claim_id});
  const proof = note('proof', 'con frío la junta sí deja pasar agua');
  runResearch(store, scope, 'reopen', {research_id, claim_id, record_id: proof, idempotency_key: 'reopen'});
  link('c', {role: 'conclusion', claim_id});
  const {agenda_id} = runAgenda(store, scope, 'add', {...observation('todo', 'cambiar la junta inventada'), type: 'commitment', match: 'all',
    conditions: [{on: 'date', at: day(1)}], expires_at: day(200)}) as {agenda_id: string};
  link('p', {role: 'pending', agenda_id});
  return {research_id, question, claim_id, support, proof, agenda_id};
}
const RESEARCH = ['research', 'research_links', 'research_reopenings'];

test('C2: the file of an inquiry comes back with its links, what refuted a hypothesis and what opened it again', t => {
  const w = workspace(t);
  const store = w.open(w.db, DAY);
  const {research_id, claim_id, proof} = inquiry(store);
  const seen = (from: Store) => [runResearch(from, scope, 'list', {}), runResearch(from, scope, 'show', {research_id, max_bytes: 100_000})];
  const before = seen(store);
  assert.deepEqual((before[1] as {hypotheses: Array<{status: string}>}).hypotheses.map(one => one.status), ['reopened']);
  const set = join(w.dir, 'set');
  exported(store, set);
  const path = restored(w, set);
  for (const table of RESEARCH) assert.deepEqual([table, rows(path, table)], [table, rows(w.db, table)]);
  const back = w.open(path, DAY);
  assert.deepEqual(seen(back), before);
  // What was weighed before the copy still was: the proof does not open it again.
  const link = (key: string, fields: object) => runResearch(back, scope, 'link', {research_id, idempotency_key: key, ...fields});
  link('f2', {role: 'refutation', record_id: saved(back, 'again', 'tampoco con frío deja pasar agua'), about: claim_id});
  refused(() => runResearch(back, scope, 'reopen', {research_id, claim_id, record_id: proof, idempotency_key: 'reopen-2'}), 'CONFLICT');
});

test('C2: what the file of an inquiry names and the copy does not have is said', t => {
  const w = workspace(t);
  const store = w.open(w.db, DAY);
  inquiry(store);
  store.close();
  const lost = '00000000-0000-4000-8000-000000000004';
  const of = (role: string) => `UPDATE research_links SET ref_id='${lost}' WHERE role='${role}'`;
  for (const [sql, table] of [[`UPDATE research SET question_id='${lost}'`, 'research'],
    ...['hypothesis', 'conclusion', 'test', 'result', 'refutation', 'pending'].map(role => [of(role), 'research_links']),
    ...['research_id', 'about', 'test_id', 'after_id'].map(column => [`UPDATE research_links SET ${column}='${lost}' WHERE ${column} IS NOT NULL`, 'research_links']),
    ...['research_id', 'claim_id', 'record_id'].map(column => [`UPDATE research_reopenings SET ${column}='${lost}'`, 'research_reopenings'])]) {
    const broken = join(w.dir, `broken-${targets}.sqlite`);
    copyFileSync(w.db, broken);
    copyFileSync(w.db + '.withdrawn', broken + '.withdrawn');
    damage(broken, sql);
    const set = join(w.dir, `set-${targets}`);
    exported(w.open(broken, DAY), set);
    const error = refused(() => restored(w, set), 'INVALID_BUNDLE', /^SET_LINKS_MISSING: /);
    assert.ok(error.detail!.includes(`${table}: ${lost}`), `${sql}: ${error.detail}`);
  }
});

// C3

test('C3: importing a folder again knows a note whose condition is not met: it is not saved twice, and an edit replaces it', t => {
  const w = workspace(t);
  const folder = join(w.dir, 'notas');
  mkdirSync(folder);
  const load = () => {
    const run = (...flags: string[]) => {
      const done = cli(w, ['import', folder, w.scope, w.db, ...flags], '');
      assert.equal(done.status, 0, done.stderr);
      return done.stdout;
    };
    const plan = run();
    const yes = /--confirm ([0-9a-f]{16})/.exec(plan)?.[1];
    if (yes) run('--confirm', yes);
    return yes !== undefined;
  };
  writeFileSync(join(folder, 'a.md'), 'Texto inventado que descansa en otro.\n');
  assert.equal(load(), true);
  const store = w.open();
  const notes = () => store.reader(scope).batch({schema_version: 1, steps: [{op: 'list', limit: 9}]}).steps[0] as unknown as {records: Array<{record_id: string}>};
  const [{record_id}] = notes().records;
  const base = saved(store, 'base', 'texto inventado base');
  depends(w.db, scope, 'add', {dependent_id: record_id, condition_id: base});
  store.execute(scope, 'revoke', revocation('r', base));
  assert.deepEqual(notes().records, []);
  assert.equal(load(), false, 'nothing changed in the folder');
  // Also when the file has to be read again.
  writeFileSync(join(folder, 'a.md'), 'Texto  inventado que descansa en otro.\n');
  load();
  assert.deepEqual(notes().records, []);
  writeFileSync(join(folder, 'a.md'), 'Texto inventado que descansa en otro, corregido.\n');
  assert.equal(load(), true);
  assert.deepEqual(store.history(scope.namespace, record_id).length, 2);
  assert.deepEqual(notes().records, [], 'the correction inherits the condition');
});

const LAPSED = 'el zumaque inventado crece en la ladera', TASK = 'podar el zumaque inventado', PLAIN = 'el zumaque inventado da sombra';
// A note whose condition is not met, the note of an intention that is not due, and one in force, that say the same words.
// All three are of one project, kind and source; the first two are also where a claim, a source and an inquiry name them.
function three(w: Workspace) {
  const store = w.open(w.db, DAY);
  const fields = {project: 'faro', kind: 'dato'};
  const [base, lapsed, plain] = [['base', 'texto inventado base'], ['lapsed', LAPSED], ['plain', PLAIN]].map(([key, text]) => saved(store, key, text, fields));
  const task = (runAgenda(store, scope, 'add', {...observation('task', TASK), ...fields, type: 'intention', match: 'all',
    conditions: [{on: 'date', at: day(100)}], expires_at: day(200)}) as {agenda_id: string}).agenda_id;
  const {claim_id} = store.execute(scope, 'claim_add', {statement: 'una afirmación inventada', idempotency_key: 'c',
    support: [{record_id: lapsed, group: 'g1'}, {record_id: plain, group: 'g2'}]}) as {claim_id: string};
  const {source_id} = runSources(store, scope, 'register', {domain: 'actas', resource: 'acta-1', state: 'no_access', idempotency_key: 's'}) as {source_id: string};
  runSources(store, scope, 'link', {source_id, revision: 1, notes: [lapsed, plain, task].map(record_id => ({record_id, expected_version: 1})), idempotency_key: 'l'});
  const {research_id} = runResearch(store, scope, 'open', {question_record_id: plain, idempotency_key: 'o'}) as {research_id: string};
  runResearch(store, scope, 'link', {research_id, role: 'test', record_id: lapsed, idempotency_key: 'rt'});
  runResearch(store, scope, 'link', {research_id, role: 'test', record_id: plain, idempotency_key: 'rp'});
  depends(w.db, scope, 'add', {dependent_id: lapsed, condition_id: base});
  store.execute(scope, 'revoke', revocation('r', base));
  return {store, lapsed, plain, task, claim_id, source_id, research_id};
}

test('C3: no published read that looks for notes gives, names or counts one whose condition is not met or an intention', async t => {
  const w = workspace(t);
  const {store, lapsed, plain, task, claim_id, source_id, research_id} = three(w);
  const reader = store.reader(scope);
  const step = (steps: object[]) => (reader.batch({schema_version: 1, steps}).steps as unknown as Array<Record<string, any>>);
  const read = (steps: object[]) => (readRequest(store, scope, {schema_version: 1, steps}) as {steps: Array<Record<string, any>>}).steps;
  const ask = {op: 'start', project: 'faro', kinds: ['dato'], max_bytes: 50_000};
  // What each read says, without the place where it says of its own that something waits or is still to be done.
  const reads: Record<keyof typeof READS | 'withStart', () => unknown> = {
    search: () => reader.search({query: 'zumaque', limit: 10}),
    find: () => reader.find({query: 'zumaque inventado', limit: 10}),
    batch: () => step([{op: 'list', limit: 10, text: true}, {op: 'list', limit: 10, project: 'faro', kind: 'dato'},
      {op: 'search', query: 'zumaque', limit: 10}, {op: 'find', query: 'zumaque inventado', limit: 10}]),
    withStart: () => read([ask, {...ask, all: true}, {op: 'list', limit: 10}]),
    context: () => ['card', 'summary'].map(layer => ({...reader.context({intent: 'zumaque inventado', project: 'faro', layer}), pending: []})),
    claims: () => [lapsed, task].map(record_id => reader.claims({record_id})),
    explain: () => reader.explain({claim_id}),
    usage: () => [reader.usage({}), reader.usage({project: 'faro'})],
    sources: () => [reader.sources({op: 'list'}), reader.sources({op: 'show', source_id})],
    research: () => [reader.research({op: 'list'}), reader.research({op: 'show', research_id}), reader.research({op: 'similar', research_id})],
    // Those that ask for one by its identifier, or for the agenda.
    history: () => [], depends: () => [], agenda: () => [], retired: () => [],
    set_aside: () => reader.set_aside({}),
    about: () => reader.about({name: 'zumaque'}), name_candidates: () => reader.name_candidates({}), name_count: () => reader.name_count({name: 'zumaque'}),
    review: () => reader.review({all: true}),
    usable: () => [],
  };
  assert.deepEqual(Object.keys(reads).sort(), Object.keys(READS).sort(), 'a read that nobody said here how it treats them');
  for (const [name, answer] of Object.entries(reads)) {
    const said = JSON.stringify(answer());
    for (const hidden of [lapsed, task, LAPSED, TASK]) assert.ok(!said.includes(hidden), `${name} gives ${hidden}: ${said}`);
    if (['search', 'find', 'batch', 'withStart', 'context', 'explain', 'sources', 'research', 'usage'].includes(name)) assert.ok(said.includes(plain), name);
  }
  // The counts.
  const [all, mine] = step([{op: 'list', limit: 10}, {op: 'list', limit: 10, project: 'faro', kind: 'dato'}]);
  const [start] = read([ask]);
  assert.deepEqual([all.total, mine.total, start.total, start.totals[0].total], [1, 1, 1, 1]);
  assert.deepEqual(reader.claims({record_id: lapsed}).total + reader.claims({record_id: task}).total, 0);
  const [{notes}] = (reader.sources({op: 'list'}) as {sources: Array<{notes: number}>}).sources;
  assert.equal(notes, 1);
  // Neither has left: an import does not take them for withdrawn.
  const left = reader.retired({source_prefix: 'fixture:', key_prefix: 'import'});
  assert.deepEqual([left.records.length, left.not_current], [1, 1]);
  // Asked by its own identifier each gives its text, which whoever corrects or withdraws it has to read.
  const [{records}] = step([{op: 'get', record_ids: [lapsed, task]}]);
  assert.deepEqual(records.map((note: {status: string; text: string}) => [note.status, note.text]), [['condition_not_met', LAPSED], ['current', TASK]]);
  assert.deepEqual([lapsed, task].map(id => reader.history({record_id: id}).versions[0].text), [LAPSED, TASK]);
  // Neither serves as a fact of an intention or of an inquiry.
  for (const [i, record_id] of [lapsed, task].entries()) {
    refused(() => runAgenda(store, scope, 'resolve', {agenda_id: task, proof_record_id: record_id, idempotency_key: `p${i}`}), 'NOT_FOUND');
    refused(() => runAgenda(store, scope, 'add', {...observation(`t${i}`, `otra tarea ${i}`), type: 'intention', match: 'all',
      conditions: [{on: 'note_changed', record_id}], expires_at: day(200)}), 'NOT_FOUND');
    refused(() => runResearch(store, scope, 'open', {question_record_id: record_id, idempotency_key: `o${i}`}), 'NOT_FOUND');
    refused(() => runResearch(store, scope, 'link', {research_id, role: 'result', record_id, about: claim_id, says: 'for', idempotency_key: `q${i}`}), 'NOT_FOUND');
  }
  store.close();

  const client = new Client({name: 'cortex-cycle-test', version: '1.0.0'});
  await client.connect(new StdioClientTransport({command: process.execPath, stderr: 'ignore', cwd: join(import.meta.dirname, '..'),
    args: ['--disable-warning=ExperimentalWarning', '--experimental-strip-types', 'src/mcp.ts', w.scope, w.db], env: {...process.env as Record<string, string>}}));
  t.after(() => client.close());
  const call = async (name: string, args: object) => {
    const reply = await client.callTool({name, arguments: args as Record<string, unknown>}) as Record<string, any>;
    assert.notEqual(reply.isError, true, JSON.stringify(reply));
    return reply.structuredContent.data;
  };
  const tools: Record<string, () => Promise<any>> = {
    cortex_status: () => call('cortex_status', {}),
    cortex_search: () => call('cortex_search', {query: 'zumaque'}),
    cortex_find: () => call('cortex_find', {query: 'zumaque inventado'}),
    cortex_context: async () => ({...await call('cortex_context', {intent: 'zumaque inventado', project: 'faro'}), pending: []}),
    cortex_explain: () => call('cortex_explain', {claim_id}),
    cortex_get: async () => [], cortex_history: async () => [],
    cortex_usable: () => call('cortex_usable', {record_id: 'absent', expected_version: 1}),
  };
  assert.deepEqual((await client.listTools()).tools.map(tool => tool.name).sort(), Object.keys(tools).sort());
  for (const [name, answer] of Object.entries(tools)) {
    const said = JSON.stringify(await answer());
    for (const hidden of [lapsed, task, LAPSED, TASK]) assert.ok(!said.includes(hidden), `${name}: ${said}`);
    if (name === 'cortex_status') assert.match(said, /"(records|notes|current_notes|notes_in_force|record_count)":1\b/);
  }
});

// C4

const context = (store: Store, extra: object = {}) => store.reader(scope).context({intent: 'pintar la verja inventada', ...extra}) as Record<string, any>;

test('C4: an intention of the asked project that is due is among what is pending, as an intention and not as a permission', t => {
  const w = workspace(t);
  const time = {now: NOW + 3 * 86_400_000};
  const store = w.open(w.db, {clock: () => time.now});
  saved(store, 'note', 'la verja inventada se pinta de verde', {project: 'faro'});
  const base = saved(store, 'base', 'texto inventado base');
  const add = (key: string, extra: object = {}, when = 1) => (runAgenda(store, scope, 'add', {...observation(key, `llamar al taller inventado ${key}\nsegunda línea`), project: 'faro',
    type: 'commitment', match: 'all', conditions: [{on: 'date', at: day(when)}], expires_at: day(200), ...extra}) as {agenda_id: string}).agenda_id;
  const task = add('uno');
  add('otro proyecto', {project: 'muelle'});
  add('sin proyecto', {project: undefined});
  add('todavía no', {}, 100);
  const [closed, later, waits] = [add('cerrada'), add('aplazada'), add('caída')];
  runAgenda(store, scope, 'abandon', {agenda_id: closed, reason_code: 'mistaken', idempotency_key: 'x'});
  runAgenda(store, scope, 'defer', {agenda_id: later, until: day(50), idempotency_key: 'y'});
  depends(w.db, scope, 'add', {dependent_id: waits, condition_id: base});
  store.execute(scope, 'revoke', revocation('r', base));
  for (const layer of ['card', 'summary']) {
    const reply = context(store, {project: 'faro', layer});
    assert.deepEqual(reply.pending.map((item: any) => [item.id, item.kind, item.state, item.first_line]),
      [[task, 'intention', 'due', 'llamar al taller inventado uno']], layer);
    assert.deepEqual([reply.grants, reply.state, reply.reasons, reply.notes.length], ['none', 'sufficient', [], 1]);
  }
  // It is named by the note that holds its text now, which is what a reader can ask for.
  const again = store.inBatch(scope, steps => {
    const {receipt} = steps.observe({...observeFields({...observation('uno-bis', 'llamar al otro taller inventado'), project: 'faro'}),
      replacing: {targets: [{record_id: task, expected_version: 1}], reason_code: 'outdated'}});
    steps.settle();
    return receipt.record_id;
  });
  assert.deepEqual(context(store, {project: 'faro'}).pending.map((item: any) => [item.id, item.first_line]), [[again, 'llamar al otro taller inventado']]);
  // It is said whatever the words, and it does not make up for having found nothing.
  const other = context(store, {project: 'faro', intent: 'palabra ajena'});
  assert.deepEqual([other.pending.map((item: any) => item.id), other.state, other.reasons], [[again], 'insufficient', ['nothing_relevant']]);
  // Only when its project is asked for.
  assert.deepEqual(context(store).pending, []);
  // A clock that decides nothing says nothing of the agenda.
  time.now = Date.parse('2001-01-01T00:00:00Z');
  assert.deepEqual(context(store, {project: 'faro'}).pending, []);
});

test('C4: many intentions leave room for what the task asks, and what does not fit is counted', t => {
  const w = workspace(t);
  const store = w.open(w.db, DAY);
  for (let i = 0; i < 4; i++) saved(store, `n${i}`, `la verja inventada ${i} ${'se pinta de verde. '.repeat(12)}`, {project: 'faro'});
  for (let i = 0; i < 60; i++) runAgenda(store, scope, 'add', {...observation(`t${i}`, `tarea inventada ${i} ${'x'.repeat(150)}`), project: 'faro',
    type: 'intention', match: 'all', conditions: [{on: 'date', at: day(1)}], expires_at: day(200)});
  const alone = context(store, {max_bytes: 4096, layer: 'card'});
  const reply = context(store, {max_bytes: 4096, layer: 'card', project: 'faro'});
  assert.ok(Buffer.byteLength(JSON.stringify(reply)) < 4096);
  assert.deepEqual(reply.notes.length, alone.notes.length);
  assert.ok(reply.pending.length > 0);
  assert.deepEqual([reply.pending.length + reply.coverage.left_out, reply.reasons], [60, ['did_not_fit']]);
});

test('C4: a conclusion and a note whose condition is not met wait for attention at the start, without saying what is not met', t => {
  const w = workspace(t);
  const store = w.open(w.db, DAY);
  const save = (key: string, extra: object = {}) => saved(store, key, `texto inventado ${key}`, {project: 'faro', ...extra});
  const [base, note, elsewhere, source, plain, held] = [save('base'), save('note'), save('elsewhere', {project: 'muelle'}), save('source'), save('plain'), save('held')];
  const claim = (key: string, record_id: string) => (store.execute(scope, 'claim_add', {statement: `afirmación inventada ${key}`, idempotency_key: key,
    support: [{record_id, group: key}]}) as {claim_id: string}).claim_id;
  const [direct, through] = [claim('direct', plain), claim('through', source)];
  const add = (key: string, when: number) => (runAgenda(store, scope, 'add', {...observation(key, `tarea inventada ${key}`), project: 'faro', type: 'intention',
    match: 'all', conditions: [{on: 'date', at: day(when)}], expires_at: day(200)}) as {agenda_id: string}).agenda_id;
  const [dueTask, laterTask] = [add('due', 1), add('later', 100)];
  const attention = () => (readRequest(store, scope, {schema_version: 1, steps: [{op: 'start', project: 'faro', kinds: ['dato'], max_bytes: 50_000,
    attention: {max_bytes: 30_000}}]}) as {steps: any[]}).steps[0].attention;
  assert.deepEqual(attention().items.map((item: any) => item.kind), ['due']);
  for (const id of [note, elsewhere, source, direct, dueTask, laterTask]) depends(w.db, scope, 'add', {dependent_id: id, condition_id: base});
  store.execute(scope, 'revoke', revocation('r', base));
  const reply = attention();
  const of = (kind: string) => reply.items.filter((item: any) => item.kind === kind).map((item: any) => item.claim_id ?? item.agenda_id ?? item.record_id).sort();
  assert.deepEqual([of('condition'), of('claim'), of('due')], [[note, source, direct, dueTask, laterTask].sort(), [through], []]);
  assert.deepEqual([reply.counts.condition, reply.total, reply.authorizes_action], [5, 6, false]);
  for (const item of reply.items) if (item.kind === 'condition') assert.deepEqual(item.changes.at(0), {on: 'condition_not_met'});
  const said = JSON.stringify(reply);
  assert.ok(!said.includes(base) && !said.includes('afirmación inventada') && !said.includes(elsewhere) && !said.includes(held));
  assert.equal(reply.items.find((item: any) => item.record_id === note).untrusted_text, 'texto inventado note');
  // A conclusion can be put off, and asks again when something else of it falls; linked with what holds now, it stops asking.
  runAgenda(store, scope, 'defer', {claim_id: direct, until: day(50), idempotency_key: 'd'});
  assert.ok(attention().items.every((item: any) => item.claim_id !== direct));
  depends(w.db, scope, 'remove', {dependent_id: note, condition_id: base});
  assert.ok(attention().items.every((item: any) => item.record_id !== note));
  // The command says the same to the person.
  const shown = cli(w, ['agenda', 'due', w.scope, w.db, '--project', 'faro'], {}).stdout;
  assert.match(shown, new RegExp(`Nota ${source}: `));
  assert.ok(!shown.includes('undefined') && !shown.includes(base), shown);
});

// C5

test('C5: with the public commands, the context after losing the folder and bringing the copy back is the one there was before', t => {
  const w = workspace(t);
  const home = join(w.dir, 'memoria'), away = join(w.dir, 'otro-disco'), folder = join(w.dir, 'notas');
  for (const dir of [home, away, folder]) mkdirSync(dir, {mode: 0o700});
  const db = join(home, 'cortex.sqlite'), key = join(w.state, 'withdrawal.key');
  // What a person writes in a terminal. Each command is a process of its own.
  const run = (args: string[], input: unknown = '', env: Record<string, string> = {}) => {
    const done = cli(w, args, input, env);
    assert.equal(done.status, 0, `${args[0]}: ${done.stderr}`);
    return done.stdout;
  };
  const json = (args: string[], input: unknown = '', env: Record<string, string> = {}) => JSON.parse(run(args, input, env));

  // Ingest.
  writeFileSync(join(folder, 'junta.md'), '# Depósito inventado\n\nLa junta del depósito inventado está seca.\n');
  writeFileSync(join(folder, 'tinta.md'), '# Prueba inventada\n\nLa tinta no pasa por la junta del depósito inventado.\n');
  const load = ['import', folder, w.scope, db];
  run([...load, '--confirm', /--confirm ([0-9a-f]{16})/.exec(run(load))![1]]);
  const [{records}] = json(['read', w.scope, db], {schema_version: 1, steps: [{op: 'list', limit: 9, text: true}]}).steps;
  const [dry, ink] = ['seca', 'tinta'].map(word => records.find((note: {text: string}) => note.text.includes(word)).record_id);
  const observe = (name: string, text: string) => json(['observe', w.scope, db], {...observation(name, text), project: 'taller'}).record_id;
  const [question, sealed, unwanted] = [observe('q', '¿por qué gotea el depósito inventado?'), observe('s', 'el depósito inventado se selló en enero'),
    observe('u', 'una nota inventada que ya no se quiere')];
  json(['revoke', w.scope, db], revocation('r', unwanted));
  // Claim.
  const claim = (name: string, statement: string, record_id: string, contradiction: object[] = []) => json(['claims', 'add', w.scope, db, '--json'],
    {statement, support: [{record_id, group: name}], contradiction, idempotency_key: name}).claim_id;
  const cause = claim('c1', 'el depósito inventado gotea por la junta', dry, [{record_id: ink, group: 'c3'}]);
  const plan = claim('c2', 'conviene cambiar la junta del depósito inventado', question);
  // Link: one condition holds, and the other does not any more.
  run(['depends', 'add', w.scope, db, plan, cause]);
  run(['depends', 'add', w.scope, db, sealed, dry]);
  // An inquiry.
  const {research_id} = json(['research', 'open', w.scope, db, '--json'], {question_record_id: question, idempotency_key: 'o'});
  json(['research', 'link', w.scope, db, '--json'], {research_id, role: 'hypothesis', claim_id: cause, idempotency_key: 'h'});
  json(['research', 'link', w.scope, db, '--json'], {research_id, role: 'test', record_id: ink, about: cause, idempotency_key: 't'});
  // An intention, that is due since a note of the project was saved.
  const {agenda_id} = json(['agenda', 'add', w.scope, db, '--json'], {...observation('a', 'llamar al taller inventado por la junta'), project: 'taller',
    type: 'intention', match: 'all', conditions: [{on: 'note_added', project: 'taller', kind: 'dato'}], expires_at: day(200)});
  json(['observe', w.scope, db], {...observation('n', 'el taller inventado abre los lunes'), project: 'taller', kind: 'dato'});
  json(['research', 'link', w.scope, db, '--json'], {research_id, role: 'pending', agenda_id, idempotency_key: 'p'});

  const ask = ['card', 'summary'].flatMap(layer => [{intent: 'cambiar la junta del depósito inventado', layer, max_bytes: 32_768},
    {intent: 'cambiar la junta del depósito inventado', project: 'taller', layer, max_bytes: 32_768}]);
  const contexts = () => ask.map(request => {
    const {snapshot, ...rest} = json(['context', w.scope, db, '--json'], request);
    assert.equal(typeof snapshot, 'string');
    return rest;
  });
  const files = () => [json(['research', 'show', w.scope, db, research_id, '--json']), json(['agenda', 'due', w.scope, db, '--json']),
    json(['sources', 'list', w.scope, db], {}), json(['depends', 'list', w.scope, db, plan, '--json'])];
  const [before, seen] = [contexts(), files()];
  const ids = (list: Array<{id: string}>) => list.map(item => item.id);
  assert.deepEqual(ids(before[2].claims).sort(), [cause, plan].sort());
  assert.ok(ids(before[2].objections).includes(ink));
  assert.ok(ids(before[3].pending).includes(agenda_id));

  // Copy, and keep it with the ledger, the key and the watermark in another place.
  const set = join(away, 'copia');
  const {watermark} = json(['export-set', w.scope, db], {directory: set, history: true});
  copyFileSync(db + '.withdrawn', join(away, 'withdrawn'));
  copyFileSync(key, join(away, 'withdrawal.key'));

  // The computer is lost: the database, all that was beside it and the state of the program.
  rmSync(home, {recursive: true});
  rmSync(w.state, {recursive: true});
  for (const dir of [home, w.state]) mkdirSync(dir, {mode: 0o700});
  copyFileSync(join(away, 'withdrawn'), db + '.withdrawn');
  copyFileSync(join(away, 'withdrawal.key'), key);

  assert.equal(json(['check-set', w.scope], {directory: set}).complete, true);
  json(['restore-set', w.scope, db], {directory: set}, {CORTEX_WITHDRAWAL_WATERMARK: watermark});
  assert.deepEqual(contexts(), before);
  assert.deepEqual(files(), seen);
  // The folder is known: importing it again saves nothing.
  assert.doesNotMatch(run(load), /--confirm/);
});

// C6

test('C6: a phrase withdrawn after the copy comes out of nothing, nor is in the bytes, once the copy is restored with the ledger of today', async t => {
  const w = workspace(t);
  const store = w.open(w.db, DAY);
  const PHRASE = 'zarzaparrilla cobalto inventada';
  const NOTE = `la ${PHRASE} se guarda en el sótano`;
  const note = saved(store, 'n', NOTE, {project: 'faro', kind: 'dato'});
  const plain = saved(store, 'plain', 'una nota inventada que se queda', {project: 'faro', kind: 'dato'});
  // SC-011 annex A2: one that stays and was declared to rest on the one that is withdrawn, for the expansion to follow.
  const leaning = saved(store, 'leaning', 'la chuleta inventada del desván', {project: 'faro', kind: 'dato'});
  depends(w.db, scope, 'add', {dependent_id: leaning, condition_id: note});
  const WIDE = {intent: 'chuleta inventada desván', expand: true};
  const {claim_id} = store.execute(scope, 'claim_add', {statement: `consta que ${NOTE}`, statement_from: [note], idempotency_key: 'c',
    support: [{record_id: note, group: 'g'}, {record_id: plain, group: 'h'}]}) as {claim_id: string};
  const {agenda_id} = runAgenda(store, scope, 'add', {...observation('task', `comprar la ${PHRASE}`), project: 'faro', type: 'intention', match: 'all',
    conditions: [{on: 'date', at: day(1)}], expires_at: day(200)}) as {agenda_id: string};
  const question = saved(store, 'q', `¿dónde está la ${PHRASE}?`, {project: 'faro'});
  // SC-011 annex A3: notes without a project, one that is withdrawn and one that stays and is given with the project's.
  const common = saved(store, 'common', `en el desván compartido consta que ${NOTE}`);
  const kept = saved(store, 'kept', 'el desván compartido inventado se barre');
  const SHARED = {intent: `desván compartido ${PHRASE}`, project: 'faro', include_projectless: true};
  // Both annexes at once: a note without a project that stays and is only there because one of them rests on it.
  const shelf = saved(store, 'shelf', 'en el trastero hay un estante');
  const BOTH = {...SHARED, intent: `chuleta desván compartido ${PHRASE}`, expand: true};
  const {research_id} = runResearch(store, scope, 'open', {question_record_id: question, idempotency_key: 'o'}) as {research_id: string};
  // Another inquiry, whose question stays, that names the claim, the intention and the note.
  const {research_id: other} = runResearch(store, scope, 'open', {question_record_id: plain, idempotency_key: 'o2'}) as {research_id: string};
  for (const id of [research_id, other]) {
    runResearch(store, scope, 'link', {research_id: id, role: 'hypothesis', claim_id, idempotency_key: `h-${id}`});
    runResearch(store, scope, 'link', {research_id: id, role: 'test', record_id: note, about: claim_id, idempotency_key: `t-${id}`});
    runResearch(store, scope, 'link', {research_id: id, role: 'pending', agenda_id, idempotency_key: `p-${id}`});
  }
  // One source whose content is the phrase, one whose content is the text of the note, and one with the content of the first
  // that no note ties to it.
  const [source_id, second] = [PHRASE, NOTE, PHRASE].map((content, i) => (runSources(store, scope, 'register', {domain: 'actas', resource: `acta-${i}`,
    state: 'received', content_sha256: sha(content), idempotency_key: `s${i}`}) as {source_id: string}).source_id);
  for (const id of [source_id, second]) runSources(store, scope, 'link', {source_id: id, revision: 1, notes: [{record_id: note, expected_version: 1}],
    idempotency_key: `l-${id}`});
  depends(w.db, scope, 'add', {dependent_id: claim_id, condition_id: plain});
  // The shared note that stays rests on the one that is withdrawn: no reply may name it as its condition.
  depends(w.db, scope, 'add', {dependent_id: kept, condition_id: common});
  depends(w.db, scope, 'add', {dependent_id: kept, condition_id: shelf});
  const set = join(w.dir, 'set');
  exported(store, set);
  const copied = readdirSync(set).map(name => readFileSync(join(set, name), 'utf8')).join('\n');
  for (const inside of [NOTE, `consta que ${NOTE}`, `comprar la ${PHRASE}`, `¿dónde está la ${PHRASE}?`, sha(PHRASE), sha(NOTE)]) assert.ok(copied.includes(inside), inside);

  for (const id of [note, agenda_id, question, common]) store.execute(scope, 'revoke', revocation(`r-${id}`, id));
  const {watermark} = store.execute(scope, 'status', {}) as {watermark: string};
  store.close();
  const path = restored(w, set, watermark, DAY);
  const back = w.open(path, DAY);

  // Every published read, asked by the phrase and by each identifier.
  const reader = back.reader(scope);
  const said: Record<string, string> = {};
  const keep = (name: string, answer: () => unknown) => {
    try { said[name] = JSON.stringify(answer()); } catch (error) { said[name] = `${(error as {code?: string}).code} ${(error as {detail?: string}).detail ?? ''} ${String(error)}`; }
  };
  const all = [note, agenda_id, question, claim_id, common];
  const step = (steps: object[]) => readRequest(back, scope, {schema_version: 1, steps});
  const reads: Record<keyof typeof READS, () => unknown> = {
    search: () => reader.search({query: 'zarzaparrilla', limit: 10}),
    find: () => reader.find({query: PHRASE, limit: 10}),
    batch: () => reader.batch({schema_version: 1, steps: [{op: 'list', limit: 10, text: true}, {op: 'get', record_ids: [note, agenda_id, question]},
      {op: 'search', query: 'zarzaparrilla', limit: 10}, {op: 'find', query: PHRASE, limit: 10}]}),
    withStart: () => step([{op: 'start', project: 'faro', kinds: ['dato'], max_bytes: 50_000, attention: {max_bytes: 30_000}}]),
    context: () => ['card', 'summary'].flatMap(layer => [...['faro', undefined].flatMap(project => [reader.context({intent: PHRASE, project, layer}),
      reader.context({...WIDE, project, layer})]), reader.context({...SHARED, layer}), reader.context({...BOTH, layer})]),
    claims: () => [reader.claims({}), ...all.map(record_id => reader.claims({record_id}))],
    explain: () => reader.explain({claim_id}),
    usage: () => [reader.usage({}), reader.usage({project: 'faro'})],
    sources: () => [reader.sources({op: 'list'}), ...[source_id, second].map(id => reader.sources({op: 'show', source_id: id}))],
    research: () => [reader.research({op: 'list'}), reader.research({op: 'show', research_id: other}), reader.research({op: 'similar', research_id: other})],
    history: () => reader.history({record_id: note}),
    depends: () => depends(path, scope, 'list', {id: claim_id}),
    agenda: () => ['list', 'due'].map(op => runAgenda(back, scope, op as 'list', {})),
    retired: () => reader.retired({source_prefix: 'fixture:', key_prefix: 'import'}),
    set_aside: () => reader.set_aside({}),
    usable: () => reader.usable({record_id: note, expected_version: 1}),
    about: () => reader.about({name: PHRASE}), name_candidates: () => reader.name_candidates({}), name_count: () => reader.name_count({name: PHRASE}),
    review: () => reader.review({all: true}),
  };
  assert.deepEqual(Object.keys(reads).sort(), Object.keys(READS).sort());
  // Only the history of a withdrawn note may be refused: any other read has to answer, and to answer without it.
  for (const [name, answer] of Object.entries(reads)) name === 'history' ? keep(name, answer) : said[name] = JSON.stringify(answer());
  for (const op of ['show', 'similar']) keep(`research ${op}`, () => reader.research({op, research_id}));
  for (const id of all) {
    keep(`history ${id}`, () => reader.history({record_id: id}));
    keep(`agenda show ${id}`, () => runAgenda(back, scope, 'show', {agenda_id: id}));
    keep(`source layer ${id}`, () => reader.context({layer: 'source', record_id: id, version: 1}));
  }
  assert.match(said.batch, /una nota inventada que se queda/, 'what was not withdrawn came back');
  // A copy made from what came back.
  const late = join(w.dir, 'late');
  keep('export-set', () => exported(back, late));
  for (const name of readdirSync(late)) said[`copy ${name}`] = readFileSync(join(late, name), 'utf8');
  keep('export', () => back.execute(scope, 'export', {}));
  back.close();

  // The commands, in the words that a person reads and as JSON.
  const command = (args: string[], input: unknown = '') => {
    const done = cli(w, args, input);
    said[args.slice(0, 2).join(' ') + (args.includes('--json') ? ' --json' : '')] = done.stdout + done.stderr;
  };
  for (const json of [[], ['--json']]) {
    command(['agenda', 'list', w.scope, path, ...json]);
    command(['agenda', 'due', w.scope, path, ...json]);
    command(['research', 'list', w.scope, path, ...json]);
    command(['research', 'show', w.scope, path, other, ...json]);
    command(['claims', 'list', w.scope, path, ...json]);
    command(['claims', 'explain', w.scope, path, claim_id, ...json]);
    command(['depends', 'list', w.scope, path, claim_id, ...json]);
    command(['context', w.scope, path, ...json], {intent: PHRASE, project: 'faro'});
    const wide = cli(w, ['context', w.scope, path, ...json], WIDE);
    said[`context expand ${json.join('')}`] = wide.stdout + wide.stderr;
    assert.ok(wide.stdout.includes(leaning), 'the expansion had something to follow');
    const shared = cli(w, ['context', w.scope, path, ...json], SHARED);
    said[`context projectless ${json.join('')}`] = shared.stdout + shared.stderr;
    assert.ok(shared.stdout.includes(kept), 'what has no project and stays is given');
    assert.ok(!shared.stdout.includes(common), 'a withdrawn shared condition is not named');
    const both = cli(w, ['context', w.scope, path, ...json], BOTH);
    said[`context both ${json.join('')}`] = both.stdout + both.stderr;
    assert.ok(both.stdout.includes(shelf), 'the expansion followed a note without a project');
    assert.ok(!both.stdout.includes(common), 'nor with the expansion');
  }
  command(['sources', 'list', w.scope, path], {});
  command(['sources', 'show', w.scope, path], {source_id});
  command(['check', w.scope, path]);
  command(['status', w.scope, path], {});

  const client = new Client({name: 'cortex-cycle-test', version: '1.0.0'});
  await client.connect(new StdioClientTransport({command: process.execPath, stderr: 'ignore', cwd: join(import.meta.dirname, '..'),
    args: ['--disable-warning=ExperimentalWarning', '--experimental-strip-types', 'src/mcp.ts', w.scope, path], env: {...process.env as Record<string, string>}}));
  t.after(() => client.close());
  const calls: Record<string, object[]> = {cortex_status: [{}], cortex_search: [{query: 'zarzaparrilla'}], cortex_find: [{query: PHRASE}],
    cortex_context: [{intent: PHRASE, project: 'faro'}, WIDE, SHARED, BOTH], cortex_explain: [{claim_id}], cortex_get: all.map(record_id => ({record_id})),
    cortex_history: all.map(record_id => ({record_id})),
    cortex_usable: all.map(record_id => ({record_id, expected_version: 1}))};
  assert.deepEqual((await client.listTools()).tools.map(tool => tool.name).sort(), Object.keys(calls).sort());
  for (const [name, list] of Object.entries(calls)) for (const [i, args] of list.entries()) {
    said[`${name} ${i}`] = JSON.stringify(await client.callTool({name, arguments: args as Record<string, unknown>}));
  }

  for (const name of ['context', 'cortex_context 0', 'cortex_context 1', 'cortex_context 2', 'cortex_context 3']) assert.ok(!said[name].includes(common), name);

  // The words that were asked for come back in some replies, one by one: what may not is the phrase, or a text that held it.
  for (const [name, text] of Object.entries(said)) {
    assert.ok(text.length > 0, name);
    for (const hidden of [PHRASE, 'se guarda en el sótano', sha(PHRASE), sha(NOTE)]) assert.ok(!text.includes(hidden), `${name}: ${text.slice(0, 400)}`);
  }
  for (const hidden of [PHRASE, 'zarzaparrilla', 'cobalto', sha(PHRASE), sha(NOTE)]) assert.deepEqual([hidden, inBytes(path, hidden)], [hidden, []]);
  // Nor in the state that the program keeps.
  const state = readdirSync(w.state, {recursive: true, withFileTypes: true}).filter(entry => entry.isFile());
  assert.ok(state.length > 0);
  // SC-033: the list of unanswered questions holds the words asked for above, after the withdrawal. What it may not hold
  // is a text that was withdrawn, or its hash.
  for (const entry of state) {
    const held = readFileSync(join(entry.parentPath, entry.name));
    for (const hidden of entry.name === 'questions.sqlite' ? [NOTE, sha(PHRASE), sha(NOTE)] : ['zarzaparrilla']) {
      assert.ok(!held.includes(hidden), `${entry.name}: ${hidden}`);
    }
  }
});

// C7

const LINKED = ['dependencies'], REGISTRY = ['sources', 'source_revisions', 'source_notes'], IMPORTED = ['source_reasons', 'source_seals'];
const AGENDA = ['agenda', 'agenda_outcomes'], DEFERRED = ['agenda_deferrals'];
const TIDY = ['set_aside', 'union_sentences', 'criteria'];
const NAMED = ['entities', 'entity_names', 'entity_exclusions'];
const REVIEWS = ['note_reviews'];
const VALIDITY = ['note_validity'];
// SC-035: empty here; tests/control_questions.test.ts fills it.
const NEW_TABLES = [...TIDY, ...LINKED, ...REGISTRY, ...IMPORTED, ...AGENDA, ...DEFERRED, ...RESEARCH, ...NAMED, ...REVIEWS, ...VALIDITY, 'control_questions'];

test('C7: a database of main, and one of each line of work with its own number and tables, comes up to date and loses nothing', async t => {
  const {SCHEMA_VERSION, TABLES} = await import('../src/schema.ts');
  const w = workspace(t);
  const store = w.open(w.db, DAY);
  const {question, claim_id, support, agenda_id} = inquiry(store);
  store.execute(scope, 'claim_add', {statement: 'una afirmación inventada', statement_from: [support], idempotency_key: 'c'});
  const gone = saved(store, 'gone', 'texto inventado que se retira');
  store.execute(scope, 'revoke', revocation('gone', gone));
  corrected(store, 'bis', saved(store, 'uno', 'texto inventado uno'), 'texto inventado uno, corregido');
  depends(w.db, scope, 'add', {dependent_id: question, condition_id: support});
  const {source_id} = runSources(store, scope, 'register', {domain: 'actas', resource: 'acta-1', state: 'received', content_sha256: sha('x'), idempotency_key: 's'}) as {source_id: string};
  runSources(store, scope, 'link', {source_id, revision: 1, notes: [{record_id: support, expected_version: 1}], idempotency_key: 'l'});
  runAgenda(store, scope, 'defer', {agenda_id, until: day(50), idempotency_key: 'd'});
  runAgenda(store, scope, 'abandon', {agenda_id, reason_code: 'mistaken', idempotency_key: 'x'});
  tidied(store);
  named(store, support);
  store.close();
  const db = new DatabaseSync(w.db);
  validity.write(db, scope.namespace, support, {scope: {origin: 'A'}});
  record(db, scope.namespace, support, {review_on: '2041-06-30'}, 'terminal');
  recordImport(db, scope.namespace, 'import:notas', [{resource: 'a.md', hash: sha('y'), state: 'partial', reason: 'secret', notes: [support],
    content: 'y', told: {secrets: [{line: 3, kind: 'contraseña en una dirección'}], flags: ['secret'], recognised: []}}]);
  db.close();

  const tables = (path: string) => {
    const db = new DatabaseSync(path, {readOnly: true});
    try { return db.prepare("SELECT name FROM sqlite_schema WHERE type='table' ORDER BY name").all().map(row => String(row.name)); } finally { db.close(); }
  };
  const triggers = (path: string) => {
    const db = new DatabaseSync(path, {readOnly: true});
    try { return db.prepare("SELECT name, sql FROM sqlite_schema WHERE type='trigger'").all().map(row => ({name: String(row.name), sql: String(row.sql)})); } finally { db.close(); }
  };
  const declared = [...TABLES.join('\n').matchAll(/CREATE TABLE IF NOT EXISTS (\w+)/g)].map(found => found[1]).filter(name => name !== 'cortex_meta');
  assert.deepEqual(NEW_TABLES.filter(name => !declared.includes(name)), []);
  // What SQLite takes in a column is what the table says, in all of them.
  const loose = (path: string) => {
    const db = new DatabaseSync(path, {readOnly: true});
    try { return db.prepare('SELECT name FROM pragma_table_list WHERE strict=0').all().map(row => String(row.name)).filter(name => declared.includes(name)); } finally { db.close(); }
  };
  assert.deepEqual(loose(w.db), []);
  const number = (path: string) => {
    const db = new DatabaseSync(path, {readOnly: true});
    try { return db.prepare('PRAGMA user_version').get()!.user_version; } finally { db.close(); }
  };
  for (const [line, version, own] of [['main', 3, []], ['dependencies', 4, LINKED], ['sources', 4, REGISTRY], ['sources, used by an import', 4, [...REGISTRY, ...IMPORTED]],
    ['agenda', 4, AGENDA], ['agenda, with something put off', 4, [...AGENDA, ...DEFERRED]], ['inquiries', 5, [...AGENDA, ...DEFERRED, ...RESEARCH]],
    ['notes set aside', 5, ['set_aside']], ['unions of sentences', 6, ['set_aside', 'union_sentences']],
    ['criteria', 7, ['set_aside', 'criteria']], ['the tidy, together', 8, TIDY], ['names, dates and control questions', 11, NEW_TABLES.filter(name => !VALIDITY.includes(name))],
    ['all of them', SCHEMA_VERSION, NEW_TABLES]] as const) {
    const path = join(w.dir, `${line.replaceAll(/\W+/g, '-')}.sqlite`);
    copyFileSync(w.db, path);
    copyFileSync(w.db + '.withdrawn', path + '.withdrawn');
    const missing = NEW_TABLES.filter(name => !(own as readonly string[]).includes(name));
    const guards = triggers(path).filter(({sql}) => missing.some(name => new RegExp(`\\b${name}\\b`).test(sql)));
    damage(path, `${guards.map(({name}) => `DROP TRIGGER IF EXISTS ${name};`).join('')} ${missing.map(name => `DROP TABLE ${name};`).join('')} PRAGMA user_version = ${version}`);
    const held = declared.filter(name => !missing.includes(name));
    const before = held.map(name => [name, rows(path, name)] as const);
    for (const [name, list] of before) if (!['control_questions', 'proposal_outcomes', 'withdrawal_overrides', 'withdrawals', 'withdrawal_sources'].includes(name)) assert.ok(list.length > 0, `${line}: ${name}`);
    const opened = w.open(path, DAY);
    assert.equal(number(path), SCHEMA_VERSION, line);
    assert.deepEqual(declared.filter(name => !tables(path).includes(name)), [], line);
    assert.deepEqual(held.map(name => [name, rows(path, name)]), before, line);
    for (const name of missing) assert.deepEqual([line, name, rows(path, name)], [line, name, []]);
    // Coming up to date again changes nothing: not a byte.
    opened.close();
    const settled = sha(readFileSync(path));
    w.open(path, DAY).close();
    assert.equal(sha(readFileSync(path)), settled, line);
    const again = w.open(path, DAY);
    // And everything can be used on it, and copied.
    const note = saved(again, 'later', 'texto inventado que llega después');
    depends(path, scope, 'add', {dependent_id: claim_id, condition_id: note});
    runSources(again, scope, 'register', {domain: 'actas', resource: 'acta-2', state: 'no_access', idempotency_key: 's2'});
    runAgenda(again, scope, 'add', {...observation('t2', 'otra tarea inventada'), type: 'intention', match: 'all', conditions: [{on: 'date', at: day(1)}], expires_at: day(200)});
    runResearch(again, scope, 'open', {question_record_id: note, idempotency_key: 'o2'});
    const set = join(w.dir, `set-${line.replaceAll(/\W+/g, '-')}`);
    exported(again, set);
    again.close();
    assert.deepEqual(rows(restored({...w, db: path}, set), 'records'), rows(path, 'records'), line);
  }
});
