// SC-013 annex A2: the pieces of the memory together, and a copy that takes all of them. Invented data only; the format is
// docs/contracts/backup-set-v5.md.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { runAgenda } from '../src/agenda.ts';
import { SECTIONS } from '../src/bundle_set.ts';
import { depends } from '../src/dependencies_cli.ts';
import { runResearch } from '../src/research.ts';
import { recordImport, runSources } from '../src/sources.ts';
import { observeFields, type Store, type StoreOptions } from '../src/store.ts';
import { cli, observation, refused, revocation, saved, scope, type Workspace, workspace } from './support/sc014.ts';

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
