import { HANG_MS } from './support/hang.ts';
// SC-025: the registry of sources. Which document a note came from, which version of it was read and whether it
// changed since. Invented data only.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test, type TestContext } from 'node:test';
import { parseBatch, runBatch } from '../src/batch.ts';
import { runSources } from '../src/sources.ts';
import { Store } from '../src/store.ts';
import { NODE_FLAGS, root, type Json } from './support/proposals.ts';

const scope = {principal: 'synthetic', namespace: 'alpha'};
const other = {principal: 'synthetic', namespace: 'beta'};
const AT = '2026-12-27T00:00:00Z';
const TEXT = 'El invernadero de prueba se riega los martes';
const DOC = 'Acta inventada del invernadero: riego los martes.';
const DOC2 = 'Acta inventada del invernadero: riego los jueves.';
const sha = (text: string) => createHash('sha256').update(text).digest('hex');
const TABLES = ['sources', 'source_revisions', 'source_notes'];

// Each test with its own database and its own state directory, where the withdrawal key lives.
function fixture(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'cortex-sources-'));
  const state = join(dir, 'state');
  const before = process.env.CORTEX_STATE_DIR;
  process.env.CORTEX_STATE_DIR = state;
  t.after(() => {
    process.env.CORTEX_STATE_DIR = before;
    rmSync(dir, {recursive: true, force: true});
  });
  const database = join(dir, 'cortex.sqlite');
  const scopePath = join(dir, 'scope.json');
  writeFileSync(scopePath, JSON.stringify(scope), {mode: 0o600});
  const open = <T>(use: (store: Store) => T, readOnly = false, path = database): T => {
    const store = new Store(path, readOnly);
    try { return use(store); } finally { store.close(); }
  };
  const run = (op: string, input: unknown, as = scope, path = database) =>
    open(store => runSources(store, as, op, input) as Json, op === 'list' || op === 'show', path);
  let keys = 0;
  const register = (resource: string, content: string | null, more: Json = {}, as = scope) => run('register', {
    domain: 'actas', resource, state: 'received', ...(content === null ? {} : {content_sha256: sha(content)}),
    idempotency_key: `k${++keys}`, ...more}, as);
  const save = (key: string, text: string, as = scope) => open(store => (store.execute(as, 'observe',
    {source_ref: `fixture:${key}`, observed_at: AT, text, idempotency_key: key}) as {record_id: string}).record_id);
  const link = (source: Json, ids: string[], as = scope) => run('link', {source_id: source.source_id, revision: source.revision,
    notes: ids.map(record_id => ({record_id, expected_version: 1})), idempotency_key: `k${++keys}`}, as);
  const revoke = (id: string) => open(store => store.execute(scope, 'revoke',
    {record_id: id, expected_version: 1, reason: 'sintético', idempotency_key: `r-${id}`}));
  const show = (source_id: string, as = scope) => run('show', {source_id}, as);
  const cli = (op: string, input: unknown, options: {path?: string; scopePath?: string} = {}) =>
    spawnSync(process.execPath, [...NODE_FLAGS, 'src/cli.ts', 'sources', op, options.scopePath ?? scopePath,
      options.path ?? database], {cwd: root, encoding: 'utf8', env: process.env, input: JSON.stringify(input), timeout: HANG_MS});
  return {dir, state, database, scopePath, open, run, register, save, link, revoke, show, cli};
}

// Whether any file beside the database, journals and ledger included, holds this very string.
const inFiles = (dir: string, value: string) => readdirSync(dir).filter(name => name.startsWith('cortex.sqlite'))
  .some(name => readFileSync(join(dir, name)).includes(value));
const revisions = (path: string) => {
  const db = new DatabaseSync(path, {readOnly: true});
  try { return db.prepare('SELECT * FROM source_revisions ORDER BY rowid').all() as Json[]; } finally { db.close(); }
};
const ids = (notes: Json[]) => notes.map(note => note.record_id);

// ── C1: register, link, list and show ──────────────────────────────────────

test('C1: a source is its space, domain and resource, and registering it twice gives the same identifier', t => {
  const f = fixture(t);
  const a = f.register('acta-1', DOC);
  assert.deepEqual([a.revision, a.new_revision], [1, true]);
  assert.equal(f.register('acta-1', DOC).source_id, a.source_id);
  assert.notEqual(f.register('acta-2', DOC).source_id, a.source_id);
  assert.notEqual(f.register('acta-1', DOC, {domain: 'informes'}).source_id, a.source_id);
  assert.notEqual(f.register('acta-1', DOC, {}, other).source_id, a.source_id);
});

test('C1: each revision has number, hash, date, allowed scope and state, and what is not known stays unknown', t => {
  const f = fixture(t);
  const bare = f.register('acta-1', DOC);
  const {current_revision: {recorded_at, ...held}} = f.show(bare.source_id);
  assert.match(recorded_at, /^\d{4}-\d\d-\d\dT/);
  assert.deepEqual(held, {revision: 1, content_sha256: sha(DOC), content_date: null, allowed_scope: null, state: 'received'});
  const full = f.register('acta-2', DOC2, {content_date: AT, allowed_scope: 'equipo', state: 'partial'});
  const shown = f.show(full.source_id).current_revision;
  assert.deepEqual([shown.content_date, shown.allowed_scope, shown.state], ['2026-12-27T00:00:00.000Z', 'equipo', 'partial']);
  for (const state of ['rejected', 'no_access', 'partial']) {
    const unread = f.register(`sin-${state}`, null, {state});
    assert.equal(f.show(unread.source_id).current_revision.content_sha256, null);
  }
  for (const [name, input] of Object.entries({state: {state: 'leida'}, 'no state': {state: undefined},
    'received without content': {content_sha256: undefined}, 'no access with content': {state: 'no_access'},
    hash: {content_sha256: 'abc'}, text: {content: DOC}, date: {content_date: 'ayer'}, scope: {allowed_scope: ''}})) {
    assert.throws(() => f.register('mala', DOC, input), {code: 'INVALID_INPUT'}, name);
  }
});

test('C1: list and show answer through the command line, and list gives pages', t => {
  const f = fixture(t);
  const made = ['acta-1', 'acta-2', 'acta-3'].map(resource => f.register(resource, DOC));
  const reply = (op: string, input: unknown) => {
    const ran = f.cli(op, input);
    assert.equal(ran.status, 0, ran.stderr);
    return JSON.parse(ran.stdout) as Json;
  };
  const first = reply('list', {limit: 2});
  assert.deepEqual(first.sources.map((s: Json) => s.resource), ['acta-1', 'acta-2']);
  assert.deepEqual(first.sources[0], {source_id: made[0].source_id, domain: 'actas', resource: 'acta-1', revision: 1,
    state: 'received', notes: 0, earlier_notes: 0});
  const rest = reply('list', {limit: 2, after: first.next});
  assert.deepEqual([rest.sources.map((s: Json) => s.resource), rest.next], [['acta-3'], null]);
  assert.equal(reply('show', {domain: 'actas', resource: 'acta-2'}).source_id, made[1].source_id);
  const added = reply('register', {domain: 'actas', resource: 'acta-4', state: 'no_access', idempotency_key: 'cli'});
  const note = f.save('n', TEXT);
  assert.deepEqual(reply('link', {source_id: added.source_id, revision: 1, notes: [{record_id: note, expected_version: 1}],
    idempotency_key: 'cli-link'}), {source_id: added.source_id, revision: 1, linked: 1});
  assert.equal(f.cli('drop', {}).status, 2);
});

// ── C2: revisions and repeated commands ────────────────────────────────────

test('C2: the same content makes no revision, one other byte does, and going back is a new one', t => {
  const f = fixture(t);
  const a = f.register('acta-1', DOC);
  assert.deepEqual(f.register('acta-1', DOC), {source_id: a.source_id, revision: 1, new_revision: false, updated: []});
  assert.deepEqual(f.register('acta-1', `${DOC} `), {source_id: a.source_id, revision: 2, new_revision: true, updated: []});
  assert.deepEqual(f.register('acta-1', DOC), {source_id: a.source_id, revision: 3, new_revision: true, updated: []});
  assert.deepEqual(revisions(f.database).map(row => row.content_hash), [sha(DOC), sha(`${DOC} `), sha(DOC)]);
});

test('C2: the same content with another state changes the revision in force and says what changed', t => {
  const f = fixture(t);
  const a = f.register('acta-1', DOC, {state: 'partial', allowed_scope: 'equipo'});
  assert.deepEqual(f.register('acta-1', DOC, {content_date: AT}),
    {source_id: a.source_id, revision: 1, new_revision: false, updated: ['content_date', 'state']});
  const {state, allowed_scope} = f.show(a.source_id).current_revision;
  assert.deepEqual([state, allowed_scope], ['received', 'equipo']);
  // Content that could not be read is not the content of before.
  assert.equal(f.register('acta-1', null, {state: 'no_access'}).revision, 2);
  assert.equal(f.register('acta-1', null, {state: 'no_access'}).revision, 2);
});

test('C2: a repeated command with its key does nothing twice, and the key with other data conflicts', t => {
  const f = fixture(t);
  const input = {domain: 'actas', resource: 'acta-1', state: 'received', content_sha256: sha(DOC), idempotency_key: 'uno'};
  const made = f.run('register', input);
  f.register('acta-1', DOC2);
  assert.deepEqual(f.run('register', input), made);
  assert.equal(revisions(f.database).length, 2);
  for (const changed of [{content_sha256: sha(DOC2)}, {resource: 'acta-9'}, {state: 'partial'}, {content_date: AT},
    {content_sha256: undefined, state: 'rejected'}]) {
    assert.throws(() => f.run('register', {...input, ...changed}), {code: 'CONFLICT'}, JSON.stringify(changed));
  }
  const note = f.save('n', TEXT);
  const linking = {source_id: made.source_id, revision: 1, notes: [{record_id: note, expected_version: 1}], idempotency_key: 'dos'};
  const linked = f.run('link', linking);
  assert.deepEqual(f.run('link', linking), linked);
  assert.throws(() => f.run('link', {...linking, revision: 2}), {code: 'CONFLICT'});
  assert.equal(revisions(f.database).length, 2);
});

// ── C3: the notes of a source ──────────────────────────────────────────────

test('C3: show says which notes in force came from the current revision and which from an earlier one', t => {
  const f = fixture(t);
  const first = f.register('acta-1', DOC);
  const [a, b] = [f.save('a', TEXT), f.save('b', 'La llave del invernadero de prueba es verde')];
  assert.deepEqual(f.link(first, [a, b]).linked, 2);
  assert.deepEqual(f.link(first, [a]).linked, 0, 'linked already');
  const second = f.register('acta-1', DOC2);
  const c = f.save('c', 'El invernadero de prueba se riega los jueves');
  f.link(second, [c, b]);
  const shown = f.show(first.source_id);
  assert.equal(shown.current_revision.revision, 2);
  assert.deepEqual(ids(shown.notes).sort(), [b, c].sort());
  assert.deepEqual(shown.earlier_notes, [{record_id: a, version: 1, revision: 1}]);
  const [listed] = f.run('list', {}).sources;
  assert.deepEqual([listed.notes, listed.earlier_notes], [2, 1]);
});

test('C3: link takes a note by identifier and version, in the same space', t => {
  const f = fixture(t);
  const source = f.register('acta-1', DOC);
  const note = f.save('a', TEXT);
  const foreign = f.save('b', TEXT, other);
  const link = (changed: Json) => f.run('link', {source_id: source.source_id, revision: 1,
    notes: [{record_id: note, expected_version: 1}], idempotency_key: JSON.stringify(changed), ...changed});
  assert.throws(() => link({notes: [{record_id: note, expected_version: 2}]}), {code: 'STALE_VERSION'});
  assert.throws(() => link({notes: [{record_id: foreign, expected_version: 1}]}), {code: 'NOT_FOUND'});
  assert.throws(() => link({notes: [{record_id: note, expected_version: 1}, {record_id: 'nadie', expected_version: 1}]}),
    {code: 'NOT_FOUND'});
  assert.throws(() => link({revision: 2}), {code: 'NOT_FOUND'});
  assert.throws(() => link({source_id: 'nadie'}), {code: 'NOT_FOUND'});
  assert.throws(() => link({notes: []}), {code: 'INVALID_INPUT'});
  assert.deepEqual(f.show(source.source_id).notes, [], 'a refused link writes nothing');
  f.revoke(note);
  assert.throws(() => link({notes: [{record_id: note, expected_version: 2}]}), {code: 'ALREADY_REVOKED'});
});

test('C3: the new tables hold no text of a note or of a document', t => {
  const f = fixture(t);
  const source = f.register('acta-1', DOC);
  f.link(source, [f.save('a', TEXT)]);
  const db = new DatabaseSync(f.database, {readOnly: true});
  t.after(() => db.close());
  const held = JSON.stringify(TABLES.map(name => db.prepare(`SELECT * FROM ${name}`).all()));
  assert.ok(!held.includes(TEXT) && !held.includes('invernadero') && !held.includes('riego'), held);
});

// ── C4: what was withdrawn does not come out here ──────────────────────────

// A source with one note that is withdrawn and one that stays.
function withdrawnFrom(t: TestContext) {
  const f = fixture(t);
  const source = f.register('acta-1', DOC);
  const [gone, kept] = [f.save('gone', TEXT), f.save('kept', 'La llave del invernadero de prueba es verde')];
  f.link(source, [gone, kept]);
  return {f, source, gone, kept};
}

test('C4: a withdrawn note is not named or counted, and the hash of its revision takes the keyed form', t => {
  const {f, source, gone, kept} = withdrawnFrom(t);
  assert.ok(inFiles(f.dir, sha(DOC)));
  f.revoke(gone);
  const shown = f.show(source.source_id);
  assert.deepEqual([ids(shown.notes), shown.earlier_notes, shown.current_revision.content_sha256], [[kept], [], null]);
  assert.deepEqual(f.run('list', {}).sources.map((s: Json) => [s.notes, s.earlier_notes]), [[1, 0]]);
  assert.ok(!JSON.stringify([shown, f.run('list', {})]).includes(gone));
  assert.match(revisions(f.database)[0].content_hash, /^h:[0-9a-f]{16}:[0-9a-f]{64}$/);
  assert.ok(!inFiles(f.dir, sha(DOC)), 'no byte of the files says which document it was');
  // With the key, the same content is still recognised.
  assert.deepEqual(f.register('acta-1', DOC), {source_id: source.source_id, revision: 1, new_revision: false, updated: []});
});

test('C4: the withdrawn content does not come back in the plain form, by a later revision or by another source', t => {
  const {f, source, gone} = withdrawnFrom(t);
  const twin = f.register('copia-del-acta', DOC);
  f.revoke(gone);
  assert.ok(!inFiles(f.dir, sha(DOC)), 'the other source that held it too');
  assert.equal(f.register('acta-1', DOC2).revision, 2);
  assert.equal(f.register('acta-1', DOC).revision, 3);
  assert.equal(f.register('tercera', DOC).new_revision, true);
  assert.deepEqual(f.register('copia-del-acta', DOC), {source_id: twin.source_id, revision: 1, new_revision: false, updated: []});
  assert.ok(!inFiles(f.dir, sha(DOC)));
  assert.equal(f.show(source.source_id).current_revision.content_sha256, null);
  // Another space is not touched by this withdrawal.
  const theirs = f.register('acta-1', DOC, {}, other);
  assert.equal(f.show(theirs.source_id, other).current_revision.content_sha256, sha(DOC));
});

test('C4: the receipts of register keep nothing to check a document against, and still answer', t => {
  const f = fixture(t);
  const input = {domain: 'actas', resource: 'acta-1', state: 'received', content_sha256: sha(DOC), idempotency_key: 'uno'};
  const made = f.run('register', input);
  const note = f.save('a', TEXT);
  f.link(made, [note]);
  f.revoke(note);
  const db = new DatabaseSync(f.database, {readOnly: true});
  t.after(() => db.close());
  const hashes = db.prepare("SELECT payload_hash FROM receipts WHERE operation='source_register'").all().map(row => row.payload_hash);
  const guess = createHash('sha256').update(JSON.stringify(['actas', 'acta-1', 'received', null, null, true])).digest('hex');
  assert.deepEqual(hashes, [guess], 'the hash of the command is made without the content');
  assert.deepEqual(f.run('register', input), made);
  assert.throws(() => f.run('register', {...input, content_sha256: sha(DOC2)}), {code: 'CONFLICT'});
});

test('C4: every way of withdrawing takes the hash with it: a batch, a claim and the successor of a corrected note', t => {
  const f = fixture(t);
  const docs = ['uno', 'dos', 'tres'].map(name => `documento inventado ${name}`);
  const [one, two, three] = docs.map((doc, i) => {
    const note = f.save(`n${i}`, `nota inventada ${i}`);
    f.link(f.register(`acta-${i}`, doc), [note]);
    return note;
  });
  f.open(store => {
    runBatch(store, scope, parseBatch({schema_version: 1,
      retire: [{record_id: one, expected_version: 1, reason: 'sintético', idempotency_key: 'b1'}]}));
    const reason = (store.execute(scope, 'observe', {source_ref: 'f', observed_at: AT, text: 'motivo inventado',
      idempotency_key: 'motivo'}) as {record_id: string}).record_id;
    store.execute(scope, 'withdraw', {record_ids: [two], reason_record_id: reason, idempotency_key: 'w'});
    const successor = runBatch(store, scope, parseBatch({schema_version: 1, observe: [{source_ref: 'f', observed_at: AT,
      text: 'nota inventada corregida', idempotency_key: 'c', replaces: [{record_id: three, expected_version: 1}]}]}))
      .observe[0].record_id;
    store.execute(scope, 'revoke', {record_id: successor, expected_version: 1, reason: 'sintético', idempotency_key: 'r'});
  });
  for (const doc of docs) assert.ok(!inFiles(f.dir, sha(doc)), doc);
  assert.deepEqual(f.run('list', {}).sources.map((s: Json) => s.notes + s.earlier_notes), [0, 0, 0]);
});

test('C4: a note that a correction replaced is not in force, and its source keeps its hash', t => {
  const {f, source, gone, kept} = withdrawnFrom(t);
  f.open(store => runBatch(store, scope, parseBatch({schema_version: 1, observe: [{source_ref: 'f', observed_at: AT,
    text: 'nota inventada corregida', idempotency_key: 'c', replaces: [{record_id: gone, expected_version: 1}]}]})));
  const shown = f.show(source.source_id);
  assert.deepEqual([ids(shown.notes), shown.current_revision.content_sha256], [[kept], sha(DOC)]);
});

test('C4: beside a ledger newer than the database, the note is not named and the hash is not given', t => {
  const {f, source, gone, kept} = withdrawnFrom(t);
  const copy = join(f.dir, 'old.sqlite');
  copyFileSync(f.database, copy);
  f.revoke(gone);
  copyFileSync(copy, f.database);
  const shown = f.show(source.source_id);
  assert.deepEqual([ids(shown.notes), shown.current_revision.content_sha256], [[kept], null]);
  assert.equal(f.run('list', {}).sources[0].notes, 1);
  assert.throws(() => f.link(source, [gone]), {code: 'ALREADY_REVOKED'});
});

test('C4: cut at any step of a withdrawal, the note is in force with its hash, or withdrawn without it', async t => {
  const {f, gone} = withdrawnFrom(t);
  const run = (n: number, log?: string) => new Promise<{dir: string; signal: string | null; stderr: string}>(resolve => {
    const dir = join(f.dir, `cut-${n}`);
    mkdirSync(dir);
    const path = join(dir, 'cortex.sqlite');
    for (const suffix of ['', '.withdrawn']) if (existsSync(f.database + suffix)) copyFileSync(f.database + suffix, path + suffix);
    const child = spawn(process.execPath, [...NODE_FLAGS, '--import', './tests/support/accept_hook.ts', 'src/cli.ts', 'revoke',
      f.scopePath, path], {cwd: root, stdio: ['pipe', 'ignore', 'pipe'],
      env: {...process.env, CORTEX_KILL_AT: String(n), ...(log ? {CORTEX_STEPS: log} : {})}});
    child.stdin.on('error', () => {}).end(JSON.stringify({record_id: gone, expected_version: 1, reason: 'sintético', idempotency_key: 'x'}));
    let stderr = '';
    child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
    child.on('close', (_, signal) => resolve({dir, signal, stderr}));
  });
  const log = join(f.dir, 'steps');
  writeFileSync(log, '');
  const whole = await run(0, log);
  assert.equal(whole.signal, null, whole.stderr);
  const commit = readFileSync(log, 'utf8').trim().split('\n').lastIndexOf('exec COMMIT') + 1;
  const seen = {live: 0, gone: 0};
  const cuts = Array.from({length: commit + 1}, (_, i) => i + 1);
  while (cuts.length > 0) {
    for (const {dir, signal, stderr} of await Promise.all(cuts.splice(0, 4).map(n => run(n)))) {
      assert.equal(signal, 'SIGKILL', stderr);
      const db = new DatabaseSync(join(dir, 'cortex.sqlite'));
      db.exec('BEGIN IMMEDIATE; ROLLBACK');
      const text = db.prepare('SELECT text FROM records WHERE id=?').get(gone)!.text;
      const hash = String(db.prepare('SELECT content_hash FROM source_revisions').get()!.content_hash);
      db.close();
      if (text === null) assert.deepEqual([hash.startsWith('h:'), inFiles(dir, sha(DOC)), ++seen.gone > 0], [true, false, true]);
      else assert.deepEqual([hash, ++seen.live > 0], [sha(DOC), true]);
    }
  }
  assert.ok(seen.live > 0 && seen.gone > 0, JSON.stringify(seen));
});

test('C4: without the withdrawal key the note is withdrawn, its hash is erased and no content is registered', t => {
  const {f, source, gone} = withdrawnFrom(t);
  // A mark in the ledger: the key has existed, so no new one is made.
  const earlier = f.save('earlier', 'otra nota inventada');
  f.revoke(earlier);
  const key = join(f.state, 'withdrawal.key');
  renameSync(key, `${key}.away`);
  const warnings = f.open(store => {
    store.execute(scope, 'revoke', {record_id: gone, expected_version: 1, reason: 'sintético', idempotency_key: 'sin-clave'});
    return store.warnings.map(warning => warning.warning);
  });
  assert.ok(warnings.includes('WITHDRAWAL_NOT_MARKED'), String(warnings));
  assert.equal(revisions(f.database)[0].content_hash, null);
  assert.ok(!inFiles(f.dir, sha(DOC)));
  assert.equal(f.show(source.source_id).current_revision.content_sha256, null);
  assert.throws(() => f.register('acta-1', DOC), {code: 'UNAVAILABLE', detail: /^WITHDRAWAL_KEY_MISSING/});
  assert.throws(() => f.register('nueva', DOC2), {detail: /^WITHDRAWAL_KEY_MISSING/});
  // What has no content, and another space, go on.
  assert.equal(f.register('nueva', null, {state: 'no_access'}).revision, 1);
  assert.equal(f.register('acta-1', DOC, {}, other).revision, 1);
  renameSync(`${key}.away`, key);
  // The erased hash cannot be compared with anything: it is a new revision.
  assert.equal(f.register('acta-1', DOC).revision, 2);
});

test('C4: a keyed hash is not compared without its key', t => {
  const {f, gone} = withdrawnFrom(t);
  f.revoke(gone);
  const key = join(f.state, 'withdrawal.key');
  const held = readFileSync(key);
  rmSync(key);
  assert.throws(() => f.register('acta-1', DOC), {detail: /^WITHDRAWAL_KEY_MISSING/});
  writeFileSync(key, `${'ab'.repeat(32)}\n`, {mode: 0o600});
  assert.throws(() => f.register('acta-1', DOC), {detail: /^WITHDRAWAL_KEY_CHANGED/});
  writeFileSync(key, held, {mode: 0o600});
  assert.equal(f.register('acta-1', DOC).new_revision, false);
});

// ── C5: a resource is an opaque text ───────────────────────────────────────

test('C5: a web address, a path or ".." is neither opened nor followed, and no error names it', async t => {
  const f = fixture(t);
  let asked = 0;
  const server = createServer((_, response) => { asked++; response.end(); });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const address = `http://127.0.0.1:${(server.address() as {port: number}).port}/marca-secreta`;
  const path = join(f.dir, 'marca-secreta');
  for (const resource of [address, path, '../../marca-secreta', '..']) {
    const source = f.register(resource, DOC);
    assert.equal(f.show(source.source_id).resource, resource);
    for (const [op, input] of [['register', {domain: 'actas', resource, state: 'leida', idempotency_key: 'e'}],
      ['register', {domain: 'actas', resource: resource.repeat(2000), state: 'rejected', idempotency_key: 'e'}],
      ['show', {domain: 'otro', resource}]] as const) {
      const ran = f.cli(op, input);
      assert.equal(ran.status, 1);
      assert.ok(!ran.stderr.includes('secreta') && !ran.stderr.includes('..') && !ran.stdout, ran.stderr);
    }
  }
  const broken = spawnSync(process.execPath, [...NODE_FLAGS, 'src/cli.ts', 'sources', 'register', f.scopePath, f.database],
    {cwd: root, encoding: 'utf8', input: `{"resource": "${address}`, timeout: HANG_MS});
  assert.deepEqual([broken.status, broken.stderr], [1, '{"error":"INVALID_INPUT"}\n']);
  assert.equal(asked, 0);
  assert.equal(existsSync(path), false);
  for (const name of ['sources', 'sources_cli']) {
    assert.doesNotMatch(readFileSync(join(root, `src/${name}.ts`), 'utf8'), /node:(fs|http|https|net|tls|dns|child_process)|fetch\(/);
  }
});

test('C5: another space with the same resource is neither seen nor noticed', t => {
  const {f, source, gone} = withdrawnFrom(t);
  const absent = (use: () => unknown) => assert.throws(use, {code: 'NOT_FOUND', detail: undefined});
  absent(() => f.show(source.source_id, other));
  absent(() => f.run('show', {domain: 'actas', resource: 'acta-1'}, other));
  absent(() => f.run('list', {after: source.source_id}, other));
  assert.deepEqual(f.run('list', {}, other), {sources: [], next: null});
  f.revoke(gone);
  const theirs = f.register('acta-1', DOC, {}, other);
  assert.deepEqual([theirs.revision, theirs.new_revision], [1, true]);
  assert.throws(() => f.run('show', {source_id: theirs.source_id, namespace: 'beta'}), {code: 'UNAUTHORIZED'});
});

// ── C6: the schema ─────────────────────────────────────────────────────────

// A database as the version before left it: no source tables and its number.
function before(t: TestContext) {
  const f = fixture(t);
  const note = f.save('a', TEXT);
  const db = new DatabaseSync(f.database);
  for (const name of [...TABLES].reverse()) db.exec(`DROP TABLE ${name}`);
  db.exec('PRAGMA user_version = 3');
  db.close();
  return {f, note};
}
const shape = (path: string) => {
  const db = new DatabaseSync(path, {readOnly: true});
  try {
    return {number: Number(db.prepare('PRAGMA user_version').get()!.user_version),
      tables: db.prepare('SELECT count(*) AS n FROM sqlite_schema WHERE type=\'table\' AND name IN (?,?,?)').get(...TABLES)!.n};
  } finally { db.close(); }
};

test('C6: a database of the version before is read as it is, and opening it to write adds the tables once', t => {
  const {f, note} = before(t);
  const bytes = readFileSync(f.database);
  assert.deepEqual(f.run('list', {}), {sources: [], next: null});
  assert.throws(() => f.run('show', {source_id: 'nadie'}), {code: 'NOT_FOUND'});
  assert.equal(f.open(store => (store.execute(scope, 'get', {record_id: note}) as Json).text, true), TEXT);
  assert.deepEqual(readFileSync(f.database), bytes, 'a reader writes nothing');
  f.open(() => {});
  assert.deepEqual(shape(f.database), {number: 10, tables: 3});
  f.open(() => {});
  assert.deepEqual(shape(f.database), {number: 10, tables: 3});
});

test('C6: a database that another change already numbered gets the tables all the same', t => {
  const {f} = before(t);
  const db = new DatabaseSync(f.database);
  db.exec('PRAGMA user_version = 4');
  db.close();
  f.open(() => {});
  assert.deepEqual(shape(f.database), {number: 10, tables: 3});
});

test('C6: cut at each step, the database is the one of before or the complete one', async t => {
  const {f} = before(t);
  const run = (n: number, log?: string) => new Promise<{path: string; signal: string | null; stderr: string}>(resolve => {
    const path = join(f.dir, `cut-${n}.sqlite`);
    copyFileSync(f.database, path);
    const child = spawn(process.execPath, [...NODE_FLAGS, '--import', './tests/support/accept_hook.ts', 'src/cli.ts', 'sources',
      'register', f.scopePath, path], {cwd: root, stdio: ['pipe', 'ignore', 'pipe'],
      env: {...process.env, CORTEX_KILL_AT: String(n), ...(log ? {CORTEX_STEPS: log} : {})}});
    child.stdin.on('error', () => {}).end(JSON.stringify({domain: 'actas', resource: 'acta-1', state: 'no_access', idempotency_key: 'x'}));
    let stderr = '';
    child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
    child.on('close', (_, signal) => resolve({path, signal, stderr}));
  });
  const log = join(f.dir, 'steps');
  writeFileSync(log, '');
  const whole = await run(0, log);
  assert.equal(whole.signal, null, whole.stderr);
  assert.deepEqual(shape(whole.path), {number: 10, tables: 3});
  const commit = readFileSync(log, 'utf8').trim().split('\n').indexOf('exec COMMIT') + 1;
  const cuts = Array.from({length: commit + 1}, (_, i) => i + 1);
  let unchanged = 0;
  while (cuts.length > 0) {
    for (const {path, signal, stderr} of await Promise.all(cuts.splice(0, 4).map(n => run(n)))) {
      assert.equal(signal, 'SIGKILL', stderr);
      const db = new DatabaseSync(path);
      db.exec('BEGIN IMMEDIATE; ROLLBACK');
      db.close();
      const found = shape(path);
      if (found.number === 3) assert.deepEqual([found.tables, ++unchanged > 0], [0, true]);
      else assert.deepEqual(found, {number: 10, tables: 3});
      // And the next command finishes it.
      f.run('register', {domain: 'actas', resource: 'acta-1', state: 'no_access', idempotency_key: 'x'}, scope, path);
      assert.deepEqual(shape(path), {number: 10, tables: 3});
    }
  }
  assert.equal(unchanged, commit);
});
