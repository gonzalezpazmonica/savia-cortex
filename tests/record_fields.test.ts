// SC-006 annex A4: kind, project and the door a note came in by are fields of the note, not labels inside its
// text. Invented data only.
import { HANG_MS } from './support/hang.ts';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test, type TestContext } from 'node:test';
import { parseBatch, runBatch } from '../src/batch.ts';
import { Store } from '../src/store.ts';
import { NODE_FLAGS, OBSERVED, observeInput, proposalsFixture, revokeInput, root, scope, type Json } from './support/proposals.ts';

const PHRASE = 'El invernadero de prueba se riega los martes';
const OTHER = 'El invernadero de prueba se riega los jueves';

type Fixture = ReturnType<typeof proposalsFixture>;
type Receipt = {proposal_id: string; payload_hash: string};
type Ended = {status: number | null; stdout: string; stderr: string};

const note = (key: string, text: string, fields: Json = {}): Json =>
  ({source_ref: `fixture:${key}`, observed_at: OBSERVED, text, idempotency_key: key, ...fields});
const save = (store: Store, key: string, text: string, fields: Json = {}) =>
  (store.execute(scope, 'observe', note(key, text, fields)) as {record_id: string}).record_id;
const revoke = (store: Store, id: string, version = 1) =>
  store.execute(scope, 'revoke', {record_id: id, expected_version: version, reason: 'sintético', idempotency_key: `r-${id}-${version}`});
const read = (store: Store, ...steps: Json[]) =>
  (store.reader(scope).batch({schema_version: 1, steps}) as {steps: Json[]}).steps;
const one = (store: Store, id: string) => read(store, {op: 'get', record_ids: [id]})[0].records[0] as Json;
const fields = ({kind, project, entered_via, principal}: Json) => ({kind, project, entered_via, principal});
const exported = (store: Store) => store.execute(scope, 'export', {}) as Json;
const memory = (t: TestContext) => {
  const store = new Store(':memory:');
  t.after(() => store.close());
  return store;
};
const invalid = {code: 'INVALID_INPUT'};
const sha = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');

const reply = (run: Ended) => {
  assert.equal(run.status, 0, run.stderr);
  return JSON.parse(run.stdout) as Json;
};
const propose = (f: Fixture, operation: string, input: Json): Receipt => f.propose(operation as 'observe', input);
const accept = (f: Fixture, p: Receipt, extra: string[] = []) =>
  f.cli('accept', [p.proposal_id, '--hash', p.payload_hash, '--json', ...extra]);
const correction = (record_id: string, text: string, key: string, more: Json = {}): Json => ({record_id, expected_version: 1, text,
  reason: 'cambió el turno', provenance: {source_ref: 'fixture:client', observed_at: OBSERVED}, idempotency_key: key, ...more});

// ── C1: kind and project ───────────────────────────────────────────────────

test('C1: observe and batch keep kind and project, and every read, the export and the count of its size carry them', t => {
  const store = memory(t);
  const given = {kind: 'decision', project: 'proyecto «ñ»'};
  const a = save(store, 'a', `amapola ${PHRASE}`, given);
  const b = runBatch(store, scope, parseBatch({schema_version: 1,
    observe: [note('b', `amapola ${OTHER}`, given), note('c', 'amapola sin nada')]})).observe.map(row => row.record_id);
  const door = {entered_via: 'direct', principal: scope.principal};
  const none = {kind: null, project: null};
  assert.deepEqual(fields(one(store, a)), {...given, ...door});
  assert.deepEqual(fields(one(store, b[0])), {...given, ...door});
  assert.deepEqual(fields(one(store, b[1])), {...none, ...door});
  const [list, search, find] = read(store, {op: 'list', limit: 5}, {op: 'search', query: 'amapola', limit: 5},
    {op: 'find', query: 'amapola', limit: 5, text: true});
  assert.deepEqual(list.records.map(fields), [{...given, ...door}, {...given, ...door}, {...none, ...door}]);
  for (const step of [search, find]) {
    const byId = new Map(step.hits.map((hit: Json) => [hit.record_id, {kind: hit.kind, project: hit.project}]));
    assert.deepEqual([a, ...b].map(id => byId.get(id)), [given, given, none]);
  }
  const bundle = exported(store);
  assert.deepEqual(new Map(bundle.records.map((row: Json) => [row.id, fields(row)])).get(a), {...given, ...door});
  assert.equal((store.execute(scope, 'status', {}) as Json).backup.bytes, Buffer.byteLength(JSON.stringify(bundle)));
});

test('C1: a value that is not a bounded text is refused everywhere, and none is needed', t => {
  const store = memory(t);
  for (const name of ['kind', 'project']) {
    for (const bad of ['', '  ', 'x'.repeat(129), 'ñ'.repeat(65), 'a\0b', null, 7, ['x']]) {
      assert.throws(() => store.execute(scope, 'observe', note('k', PHRASE, {[name]: bad})), invalid, `${name} ${bad}`);
      assert.throws(() => parseBatch({schema_version: 1, observe: [note('k', PHRASE, {[name]: bad})]}), invalid);
      for (const op of ['search', 'find']) {
        assert.throws(() => store.execute(scope, op as 'search', {query: 'martes', limit: 1, [name]: bad}), invalid);
        assert.throws(() => read(store, {op, query: 'martes', limit: 1, [name]: bad}), invalid);
      }
      assert.throws(() => read(store, {op: 'list', limit: 1, [name]: bad}), invalid);
    }
    save(store, name, `${PHRASE} ${name}`, {[name]: 'x'.repeat(128)});
  }
  assert.equal(exported(store).records.length, 2);
});

test('C1: labels inside the text are text: nothing is read from them and nothing is taken out', t => {
  const store = memory(t);
  const text = '[proyecto:alfa] [decision] #kind:rule project=beta amapola';
  const id = save(store, 'a', text);
  assert.deepEqual([one(store, id).text, one(store, id).kind, one(store, id).project], [text, null, null]);
  assert.deepEqual(read(store, {op: 'list', limit: 5, project: 'alfa'})[0].records, []);
});

test('C1: a key binds kind and project, and without them it answers as it did before', t => {
  const f = proposalsFixture(t);
  f.main(store => {
    const plain = store.execute(scope, 'observe', note('plain', PHRASE));
    const labelled = store.execute(scope, 'observe', note('labelled', OTHER, {project: 'alfa'}));
    assert.deepEqual(store.execute(scope, 'observe', note('plain', PHRASE)), plain);
    assert.deepEqual(store.execute(scope, 'observe', note('labelled', OTHER, {project: 'alfa'})), labelled);
    for (const changed of [{}, {project: 'beta'}, {kind: 'alfa'}, {project: 'alfa', kind: 'regla'}]) {
      assert.throws(() => store.execute(scope, 'observe', note('labelled', OTHER, changed)), {code: 'CONFLICT'});
    }
    assert.throws(() => store.execute(scope, 'observe', note('plain', PHRASE, {kind: 'regla'})), {code: 'CONFLICT'});
  });
  const db = new DatabaseSync(f.database, {readOnly: true});
  const stored = db.prepare("SELECT payload_hash FROM receipts WHERE request_key='plain'").get()!.payload_hash;
  db.close();
  assert.equal(stored, sha(['fixture:plain', '2026-12-20T09:00:00.000Z', PHRASE]));
});

test('C1: the person sees kind and project before the yes, and the yes is bound to them', t => {
  const f = proposalsFixture(t);
  const plain = propose(f, 'observe', observeInput('plain', PHRASE));
  const p = propose(f, 'observe', {...observeInput('p', PHRASE), kind: 'regla\u202e', project: 'alfa'});
  const q = propose(f, 'observe', {...observeInput('q', PHRASE), kind: 'regla\u202e', project: 'beta'});
  // A proposal without them keeps the hash it always had: one that was waiting is still accepted.
  assert.equal(plain.payload_hash, sha({operation: 'observe', text: PHRASE,
    provenance: {source_ref: 'fixture:client', observed_at: '2026-12-20T09:00:00.000Z'}, expected_version: 0}));
  assert.equal(new Set([plain, p, q].map(row => row.payload_hash)).size, 3);
  assert.throws(() => propose(f, 'observe', {...observeInput('p', PHRASE), kind: 'regla\u202e', project: 'beta'}), {code: 'CONFLICT'});
  const human = f.cli('show', [p.proposal_id]).stdout;
  assert.match(human, /Tipo: regla\\u\{202E\}/);
  assert.match(human, /Proyecto: alfa/);
  assert.match(human, /hay 1 carácter/);
  assert.doesNotMatch(f.cli('show', [plain.proposal_id]).stdout, /Tipo:|Proyecto:/);
  const data = reply(f.cli('show', [p.proposal_id, '--json'])).proposal;
  assert.deepEqual([data.kind, data.project], [{shown: 'regla\\u{202E}', exact: 'regla\u202e'}, {shown: 'alfa', exact: 'alfa'}]);
  assert.match(f.cli('accept', [p.proposal_id, '--hash', q.payload_hash]).stderr, /HASH_MISMATCH/);
  const id = reply(accept(f, p)).applied.record_id;
  assert.deepEqual(f.main(store => fields(one(store, id))),
    {kind: 'regla\u202e', project: 'alfa', entered_via: 'terminal', principal: scope.principal});
  for (const bad of ['', null, 'x'.repeat(129)]) {
    assert.throws(() => propose(f, 'observe', {...observeInput('bad', OTHER), project: bad}), invalid);
  }
  assert.throws(() => propose(f, 'revoke', {...revokeInput(id), project: 'alfa'}), invalid);
});

test('C1: a withdrawal shows the kind and project of the note it takes away', t => {
  const f = proposalsFixture(t);
  const id = f.main(store => save(store, 'a', PHRASE, {kind: 'regla', project: 'alfa'}));
  const p = propose(f, 'revoke', revokeInput(id));
  assert.match(f.cli('show', [p.proposal_id]).stdout, /Tipo: regla[^]*Proyecto: alfa/);
});

test('C1: a correction keeps, changes or takes away the fields; the old version keeps its own', t => {
  const f = proposalsFixture(t);
  const first = f.main(store => save(store, 'a', PHRASE, {kind: 'regla', project: 'alfa'}));
  // Said nothing: the new note has those of the one it corrects, and the person is told so.
  const keeps = propose(f, 'correct', correction(first, OTHER, 'keeps'));
  assert.match(f.cli('show', [keeps.proposal_id]).stdout, /Tipo: regla[^]*Proyecto: alfa/);
  const second = reply(accept(f, keeps)).applied.record_id;
  // The same text under another project is a correction too; null takes a field away.
  const moves = propose(f, 'correct', correction(second, OTHER, 'moves', {project: 'beta', kind: null}));
  const human = f.cli('show', [moves.proposal_id]).stdout;
  assert.match(human, /Tipo: regla → \(sin tipo\)/);
  assert.match(human, /Proyecto: alfa → beta/);
  assert.match(human, /El texto no cambia/);
  assert.doesNotMatch(human, /Solo cambian espacios/);
  const data = reply(f.cli('show', [moves.proposal_id, '--json'])).proposal;
  assert.deepEqual([data.kind, data.previous_kind.exact, data.project.exact, data.previous_project.exact, data.effect.code],
    [null, 'regla', 'beta', 'alfa', 'replaces']);
  const third = reply(accept(f, moves)).applied.record_id;
  const versions = reply(f.cli('history', [third, '--with-text', '--json'])).versions as Json[];
  assert.deepEqual(versions.map(v => [v.record_id, v.kind, v.project, v.entered_via, v.principal, v.text.exact]), [
    [first, 'regla', 'alfa', 'direct', scope.principal, PHRASE],
    [second, 'regla', 'alfa', 'terminal', scope.principal, OTHER],
    [third, null, 'beta', 'terminal', scope.principal, OTHER]]);
  assert.match(f.cli('history', [third, '--with-text']).stdout, /Tipo: regla[^]*Proyecto: alfa[^]*Proyecto: beta/);
  // Nothing at all to change is still refused.
  const same = propose(f, 'correct', correction(third, OTHER, 'same', {project: 'beta'}));
  assert.equal(reply(f.cli('show', [same.proposal_id, '--json'])).proposal.effect.code, 'nothing_same');
  assert.match(accept(f, same).stdout, /SAME_TEXT/);
});

test('C1: the same phrase kept under another project is not taken for this one: the person decides', t => {
  const f = proposalsFixture(t);
  const held = f.main(store => save(store, 'a', PHRASE, {project: 'alfa'}));
  const p = propose(f, 'observe', {...observeInput('p', PHRASE), project: 'beta'});
  const human = f.cli('show', [p.proposal_id]).stdout;
  assert.match(human, /este mismo texto con otro tipo o proyecto/);
  assert.match(human, /--keep-both/);
  assert.match(accept(f, p).stderr, /SIMILAR_EXISTS/);
  const both = reply(accept(f, p, ['--keep-both'])).applied.record_id;
  f.main(store => {
    assert.deepEqual(read(store, {op: 'list', limit: 5, project: 'beta'})[0].records.map((r: Json) => r.record_id), [both]);
    assert.deepEqual(read(store, {op: 'list', limit: 5, project: 'alfa'})[0].records.map((r: Json) => r.record_id), [held]);
  });
  // With the same fields it is the same note.
  const again = propose(f, 'observe', {...observeInput('again', PHRASE), project: 'alfa'});
  assert.deepEqual([reply(accept(f, again)).applied.record_id], [held]);
});

// ── C2: the withdrawal mark covers the phrase alone ────────────────────────

test('C2: a withdrawn phrase stops under any other kind or project, also that of an old version erased with it', t => {
  const f = proposalsFixture(t);
  const first = f.main(store => save(store, 'a', PHRASE, {kind: 'regla', project: 'alfa'}));
  const second = reply(accept(f, propose(f, 'correct', correction(first, OTHER, 'c')))).applied.record_id;
  f.main(store => {
    assert.equal(one(store, second).project, 'alfa', 'the fixture has fields');
    revoke(store, second);
    let n = 0;
    for (const [text, id] of [[PHRASE, first], [OTHER, second]]) {
      for (const given of [{}, {kind: 'regla', project: 'alfa'}, {kind: 'otra'}, {project: 'beta'}, {kind: 'otra', project: 'beta'}]) {
        assert.throws(() => save(store, `n${n++}`, text, given), {code: 'WITHDRAWN_BEFORE', recordIds: [id]});
        assert.throws(() => runBatch(store, scope, parseBatch({schema_version: 1, observe: [note(`n${n++}`, text, given)]})),
          {code: 'WITHDRAWN_BEFORE'});
      }
    }
  });
  const p = propose(f, 'observe', {...observeInput('p', PHRASE), project: 'beta'});
  assert.match(f.cli('show', [p.proposal_id]).stdout, /este mismo texto se retiró antes/);
  assert.match(accept(f, p).stderr, /WITHDRAWN_BEFORE/);
});

// ── C3: filters before ranking and cutting ─────────────────────────────────

test('C3: thirty better matches of another project do not cover the own one, by project or by kind', t => {
  const store = memory(t);
  const own = save(store, 'own', 'Notas varias\nentre otras cosas, amapola y riego', {project: 'alfa', kind: 'regla'});
  for (let i = 0; i < 30; i++) save(store, `x${i}`, `Amapola riego ${i}\namapola riego amapola`, {project: 'beta', kind: 'dato'});
  const bare = save(store, 'bare', 'amapola y riego sin campos');
  for (const filter of [{project: 'alfa'}, {kind: 'regla'}, {project: 'alfa', kind: 'regla'}]) {
    for (const [op, query] of [['search', 'amapola'], ['search', 'am'], ['find', 'riego de la amapola']]) {
      const plain = store.execute(scope, op as 'search', {query, limit: 5}) as Json;
      assert.equal(plain.truncated, true);
      assert.equal(plain.hits.some((hit: Json) => hit.record_id === own), false, 'the others do match better');
      const answers = [store.execute(scope, op as 'search', {query, limit: 5, ...filter}) as Json, read(store, {op, query, limit: 5, ...filter})[0]];
      for (const answer of answers) {
        assert.deepEqual([answer.hits.map((hit: Json) => hit.record_id), answer.truncated], [[own], false]);
      }
    }
    const [list] = read(store, {op: 'list', limit: 5, ...filter});
    assert.deepEqual([list.total, list.next_cursor, list.records.map((r: Json) => r.record_id)], [1, null, [own]]);
  }
  for (const filter of [{project: 'gamma'}, {project: 'Alfa'}, {project: 'alfa', kind: 'dato'}]) {
    for (const step of read(store, {op: 'search', query: 'amapola', limit: 5, ...filter},
      {op: 'find', query: 'amapola', limit: 5, ...filter})) assert.deepEqual([step.hits, step.truncated], [[], false]);
  }
  assert.equal((store.execute(scope, 'find', {query: 'amapola riego campos', limit: 50}) as Json).hits.length, 32, bare);
});

test('C3: the filter leaves the order and the terms of find as they are', t => {
  const store = memory(t);
  for (let i = 0; i < 12; i++) {
    save(store, `n${i}`, `${i % 3 ? 'Amapola' : 'Notas'} ${i}\n${'riego '.repeat(1 + i % 4)}${i % 2 ? 'amapola' : 'semilla'}`,
      {project: i % 2 ? 'alfa' : 'beta'});
  }
  const query = {op: 'find', query: 'amapola riego semilla', limit: 50};
  const all = read(store, query)[0].hits as Json[];
  const alfa = read(store, {...query, project: 'alfa'})[0].hits as Json[];
  assert.ok(alfa.length > 3 && alfa.length < all.length);
  assert.deepEqual(alfa, all.filter(hit => hit.project === 'alfa'));
});

test('C3: a cursor of list belongs to its filter', t => {
  const store = memory(t);
  const ids = [1, 2, 3, 4].map(i => save(store, `n${i}`, `amapola ${i}`, {project: i % 2 ? 'alfa' : 'beta', kind: 'dato'}));
  const [first] = read(store, {op: 'list', limit: 1, project: 'alfa'});
  assert.deepEqual([first.total, first.records[0].record_id], [2, ids[0]]);
  const next = {op: 'list', limit: 1, cursor: first.next_cursor};
  assert.equal(read(store, {...next, project: 'alfa'})[0].records[0].record_id, ids[2]);
  for (const other of [{}, {project: 'beta'}, {kind: 'alfa'}, {project: 'alfa', kind: 'dato'}, {project: 'alfa', source_ref: 'x'}]) {
    assert.throws(() => read(store, {...next, ...other}), invalid);
  }
});

test('C3: a replaced note comes out of no search, find, list or export, with a filter or without', t => {
  const f = proposalsFixture(t);
  const given = {kind: 'regla', project: 'alfa'};
  const old = f.main(store => save(store, 'a', PHRASE, given));
  const now = reply(accept(f, propose(f, 'correct', correction(old, OTHER, 'c')))).applied.record_id;
  for (const readOnly of [false, true]) {
    const store = new Store(f.database, readOnly);
    try {
      for (const filter of [{}, given, {project: 'alfa'}, {kind: 'regla'}]) {
        const [search, find, list] = read(store, {op: 'search', query: 'invernadero', limit: 5, text: true, ...filter},
          {op: 'find', query: 'invernadero martes', limit: 5, text: true, ...filter}, {op: 'list', limit: 5, text: true, ...filter});
        for (const rows of [search.hits, find.hits, list.records]) assert.deepEqual(rows.map((r: Json) => r.record_id), [now]);
        assert.equal(list.total, 1);
        assert.doesNotMatch(JSON.stringify([search.hits, find.hits, list]), /martes/);
      }
      const bundle = exported(store);
      assert.doesNotMatch(JSON.stringify(bundle), /martes/);
      assert.deepEqual(bundle.records.filter((r: Json) => r.text !== null).map((r: Json) => r.id), [now]);
    } finally { store.close(); }
  }
});

// ── C4: the door ───────────────────────────────────────────────────────────

test('C4: each door is said by who accepts, and one that nobody declares is unknown', t => {
  const f = proposalsFixture(t);
  const take = (key: string, options: Json) => {
    const p = propose(f, 'observe', observeInput(key, `amapola ${key}`));
    return f.main(main => f.queue(queue => queue.accept(p.proposal_id, p.payload_hash, scope,
      {main, identityExpired: () => false, ...options}).applied!.record_id));
  };
  const ids = {form: take('uno', {door: 'form'}), terminal: take('dos', {door: 'terminal'}), unknown: take('tres', {}),
    direct: f.main(store => save(store, 'cuatro', 'amapola cuatro'))};
  f.main(store => {
    const listed = new Map(read(store, {op: 'list', limit: 9})[0].records.map((r: Json) => [r.record_id, r]));
    const copied = new Map(exported(store).records.map((r: Json) => [r.id, r]));
    for (const [door, id] of Object.entries(ids)) {
      for (const row of [one(store, id), listed.get(id), copied.get(id)] as Json[]) {
        assert.deepEqual([row.entered_via, row.principal], [door, scope.principal]);
      }
    }
  });
  // A proposal cannot be accepted as something it is not, and nothing is decided by trying.
  const p = propose(f, 'observe', observeInput('otra', PHRASE));
  for (const door of ['direct', 'person', '']) {
    assert.throws(() => f.main(main => f.queue(queue => queue.accept(p.proposal_id, p.payload_hash, scope,
      {main, identityExpired: () => false, door: door as 'form'}))), invalid);
  }
  assert.equal(f.shown(p.proposal_id).state, 'PENDING');
});

test('C4: nobody declares its own door, and observe refuses a field it does not know, as batch does', t => {
  const f = proposalsFixture(t);
  const extras: Json[] = [{entered_via: 'form'}, {principal: 'otra'}, {proyect: 'alfa'}, {door: 'terminal'}];
  for (const extra of extras) {
    f.main(store => {
      assert.throws(() => store.execute(scope, 'observe', note('k', PHRASE, extra)), invalid);
      assert.throws(() => parseBatch({schema_version: 1, observe: [note('k', PHRASE, extra)]}), invalid);
      assert.deepEqual(exported(store).records, []);
    });
    assert.throws(() => propose(f, 'observe', {...observeInput(), ...extra}), invalid);
    assert.throws(() => propose(f, 'correct', correction('x', PHRASE, 'c', extra)), invalid);
  }
  const refused = spawnSync(process.execPath, [...NODE_FLAGS, 'src/cli.ts', 'observe', f.scopePath, join(f.dir, 'new.sqlite')],
    {cwd: root, encoding: 'utf8', input: JSON.stringify(note('k', PHRASE, {proyect: 'alfa'}))});
  assert.deepEqual([refused.status, refused.stdout, refused.stderr], [1, '', '{"error":"INVALID_INPUT"}\n']);
  // The fields it did know, the namespace among them, go on being taken.
  f.main(store => save(store, 'k', PHRASE, {namespace: scope.namespace}));
});

// ── C5: the schema ─────────────────────────────────────────────────────────

const FIELDS = ['kind', 'project', 'entered_via', 'principal'];
const TABLES = ['records', 'superseded_texts', 'supersessions', 'claims', 'claim_refs', 'statement_sources', 'withdrawals',
  'withdrawal_sources', 'receipts', 'withdrawal_overrides', 'dependencies'];

// A database with every kind of note, taken back to what the version before this one wrote: `records` without the
// new columns, no guard and number 1.
function before(t: TestContext) {
  const f = proposalsFixture(t);
  const live = f.main(store => save(store, 'live', 'amapola vigente'));
  const gone = f.main(store => save(store, 'gone', 'amapola retirada'));
  const first = f.main(store => save(store, 'first', PHRASE));
  const second = reply(accept(f, propose(f, 'correct', correction(first, OTHER, 'c1')))).applied.record_id;
  const third = reply(accept(f, propose(f, 'correct', correction(second, `${OTHER} y viernes`, 'c2')))).applied.record_id;
  f.main(store => {
    revoke(store, gone);
    const [source, derived] = ['s', 'd'].map(key => save(store, key, `amapola fuente ${key}`));
    store.execute(scope, 'claim_add', {statement: 'amapola fuente s', idempotency_key: 'claim', support: [
      {record_id: source, group: 'g'}, {record_id: derived, derived_from: source}, {record_id: live, group: 'h'}]});
  });
  const db = new DatabaseSync(f.database);
  const names = db.prepare("SELECT name FROM sqlite_schema WHERE type='trigger' AND name LIKE 'guard_%'").all().map(row => row.name);
  for (const name of names) db.exec(`DROP TRIGGER ${name}`);
  const columns = db.prepare("SELECT name FROM pragma_table_info('records')").all().map(row => String(row.name));
  for (const name of FIELDS.filter(field => columns.includes(field))) db.exec(`ALTER TABLE records DROP COLUMN ${name}`);
  db.exec('DROP TABLE departures; PRAGMA user_version = 1');
  assert.deepEqual(db.prepare("SELECT name FROM pragma_table_info('records')").all().map(row => row.name),
    ['namespace', 'id', 'version', 'source_ref', 'observed_at', 'recorded_at', 'text', 'withdrawn_at']);
  db.close();
  return {f, live, gone, chain: [first, second, third]};
}

// Every row of every table that holds something of a note, with its place; of `records`, what the old version knew.
function rows(path: string) {
  const db = new DatabaseSync(path, {readOnly: true});
  try {
    return Object.fromEntries(TABLES.map(name => [name, db.prepare(`SELECT rowid AS at, * FROM ${name} ORDER BY rowid`).all()
      .map(({kind, project, entered_via, principal, ...row}) => name === 'records' ? {...row} :
        {...row, ...(principal === undefined ? {} : {principal})})]));
  } finally { db.close(); }
}
const shape = (path: string) => {
  const db = new DatabaseSync(path, {readOnly: true});
  try {
    const columns = db.prepare("SELECT name FROM pragma_table_info('records')").all().map(row => String(row.name));
    return {number: Number(db.prepare('PRAGMA user_version').get()!.user_version), fields: FIELDS.filter(f => columns.includes(f)).length,
      guards: db.prepare("SELECT count(*) AS n FROM sqlite_schema WHERE type='trigger' AND name LIKE 'guard_%'").get()!.n};
  } finally { db.close(); }
};

test('C5: a database of the version before is read as it is, and opening it to write changes no note and no old version', t => {
  const {f, live, gone, chain} = before(t);
  const held = rows(f.database);
  assert.deepEqual([held.records.length, held.superseded_texts.length, held.claims.length], [7, 2, 1]);
  const answers = (store: Store) => [exported(store).records, read(store, {op: 'get', record_ids: [live, gone, ...chain]},
    {op: 'list', limit: 9, text: true}, {op: 'search', query: 'amapola', limit: 9}, {op: 'find', query: 'amapola', limit: 9}),
  store.history(scope.namespace, chain[2])];
  const reader = new Store(f.database, true);
  const seen = answers(reader);
  assert.deepEqual(read(reader, {op: 'list', limit: 9, project: 'alfa'}, {op: 'search', query: 'amapola', limit: 9, kind: 'regla'},
    {op: 'find', query: 'amapola', limit: 9, kind: 'regla'}).map(step => step.records ?? step.hits), [[], [], []]);
  reader.close();
  assert.deepEqual(rows(f.database), held);
  f.main(store => {
    assert.deepEqual(answers(store), seen);
    assert.deepEqual(fields(one(store, live)), {kind: null, project: null, entered_via: 'unknown', principal: null});
    assert.deepEqual(store.history(scope.namespace, chain[0]).map(v => [v.record_id, v.text, v.entered_via]),
      [[chain[0], PHRASE, 'unknown'], [chain[1], OTHER, 'unknown'], [chain[2], `${OTHER} y viernes`, 'unknown']]);
    // The marks and receipts of before are still good.
    assert.throws(() => save(store, 'back', 'amapola retirada', {project: 'alfa'}), {code: 'WITHDRAWN_BEFORE'});
    assert.equal(save(store, 'live', 'amapola vigente'), live);
  });
  assert.deepEqual(rows(f.database), held);
  assert.equal(shape(f.database).number, 10);
});

test('C5: cut at each step, the database is the one of before or the new one, and the next command finishes it', {timeout: HANG_MS}, async t => {
  const {f} = before(t);
  const held = rows(f.database);
  const run = (n: number, steps?: string) => new Promise<{path: string; signal: string | null; stderr: string}>(resolve => {
    const dir = join(f.dir, `cut-${n}`);
    mkdirSync(dir);
    const path = join(dir, 'cortex.sqlite');
    for (const suffix of ['', '.withdrawn']) copyFileSync(f.database + suffix, path + suffix);
    const child = spawn(process.execPath, [...NODE_FLAGS, '--import', './tests/support/accept_hook.ts', 'src/cli.ts', 'search',
      f.scopePath, path], {cwd: root, stdio: ['pipe', 'ignore', 'pipe'],
      env: {...process.env, CORTEX_KILL_AT: String(n), ...(steps ? {CORTEX_STEPS: steps} : {})}});
    child.stdin.on('error', () => {}).end(JSON.stringify({query: 'amapola', limit: 9}));
    let stderr = '';
    child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
    child.on('close', (_, signal) => resolve({path, signal, stderr}));
  });
  const log = join(f.dir, 'steps');
  writeFileSync(log, '');
  const whole = await run(0, log);
  assert.equal(whole.signal, null, whole.stderr);
  const after = shape(whole.path);
  assert.deepEqual([after.number, after.fields], [11, 4]);
  assert.ok(Number(after.guards) > 0);
  const steps = readFileSync(log, 'utf8').trim().split('\n');
  const commit = steps.indexOf('exec COMMIT') + 1;
  assert.ok(steps.filter(step => step === 'exec ALTER TABLE').length === 4 && commit > 8, steps.join('\n'));
  const seen = {before: 0, after: 0};
  // One step past the commit too. A few at a time: each one is a process.
  const cuts = Array.from({length: commit + 1}, (_, i) => i + 1);
  while (cuts.length > 0) {
    for (const {path, signal, stderr} of await Promise.all(cuts.splice(0, 4).map(n => run(n)))) {
      assert.equal(signal, 'SIGKILL', stderr);
      // A writer recovers the journal of the cut before anything is looked at.
      new DatabaseSync(path).exec('BEGIN IMMEDIATE; ROLLBACK');
      const found = shape(path);
      if (found.number === 1) assert.deepEqual([found.fields, found.guards, ++seen.before], [0, 0, seen.before]);
      else assert.deepEqual([found, ++seen.after], [after, seen.after]);
      assert.deepEqual(rows(path), held);
      new Store(path).close();
      assert.deepEqual([shape(path), rows(path)], [after, held]);
    }
  }
  assert.deepEqual(seen, {before: commit, after: 1});
});

test('C5: two programs that bring the same database up to date at once both work', async t => {
  const {f} = before(t);
  const held = rows(f.database);
  const runs = await Promise.all([1, 2, 3].map(() => new Promise<string>(resolve => {
    const child = spawn(process.execPath, [...NODE_FLAGS, 'src/cli.ts', 'search', f.scopePath, f.database], {cwd: root, env: process.env});
    child.stdin.end(JSON.stringify({query: 'amapola', limit: 9}));
    let stderr = '';
    child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
    child.on('close', status => resolve(`${status} ${stderr}`));
  })));
  assert.deepEqual(runs, ['0 ', '0 ', '0 ']);
  assert.deepEqual(rows(f.database), held);
});

test('C5: the tables refuse every impossible state, whoever writes', t => {
  const {f, live, gone, chain} = before(t);
  const [first, second, third] = chain;
  f.main(store => revoke(store, second, 2));
  // `first` and `second` are withdrawn now, `third` is in force; one more note replaced and still with its history.
  const kept = f.main(store => save(store, 'kept', 'amapola con historia'));
  const next = reply(accept(f, propose(f, 'correct', correction(kept, 'amapola con sustituta', 'c3')))).applied.record_id;
  const held = rows(f.database);
  const db = new DatabaseSync(f.database);
  t.after(() => db.close());
  const insert = (id: string, version: number, text: string, at: string, verb = 'INSERT') =>
    `${verb} INTO records(namespace,id,version,source_ref,observed_at,recorded_at,text,withdrawn_at)
      VALUES('alpha','${id}',${version},'f','${OBSERVED}','${OBSERVED}',${text},${at})`;
  const link = (old: string, by: string) => `INSERT INTO supersessions VALUES('alpha','${old}','${by}',NULL,'${OBSERVED}')`;
  const history = (id: string, text: string) => `INSERT INTO superseded_texts VALUES('alpha','${id}','${text}')`;
  const at = `'${OBSERVED}'`;
  const impossible: Array<[string, string]> = [
    ['live without text', insert('n', 1, 'NULL', 'NULL')],
    ['live and withdrawn', insert('n', 1, "'x'", at)],
    ['withdrawn with text', insert('n', 2, "'x'", at)],
    ['withdrawn without a date', insert('n', 2, 'NULL', 'NULL')],
    ['version 0', insert('n', 0, "'x'", 'NULL')],
    ['version 3', insert('n', 3, 'NULL', at)],
    ['live left without text', `UPDATE records SET text=NULL WHERE id='${live}'`],
    ['withdrawn given a text', `UPDATE records SET text='x' WHERE id='${gone}'`],
    ['a version of 3', `UPDATE records SET version=3 WHERE id='${gone}'`],
    ['a withdrawal that revives', `UPDATE records SET version=1, text='x', withdrawn_at=NULL WHERE id='${gone}'`],
    ['a replaced note that revives', `UPDATE records SET version=1, text='x', withdrawn_at=NULL WHERE id='${kept}'`],
    ['a withdrawal written over', insert(gone, 1, "'x'", 'NULL', 'INSERT OR REPLACE')],
    ['a withdrawal taken out', `DELETE FROM records WHERE id='${gone}'`],
    ['another identifier', `UPDATE records SET id='n' WHERE id='${gone}'`],
    ['a door that is none', `UPDATE records SET entered_via='person' WHERE id='${live}'`],
    ['withdrawn with history', history(gone, 'x')],
    ['withdrawn with history, linked first', `${link(gone, live)}; ${history(gone, 'x')}`],
    ['an erased history that comes back', history(first, PHRASE)],
    ['live with history of another text', `${link(live, third)}; ${history(live, 'x')}`],
    ['replaced by nothing', history(live, 'amapola vigente')],
    ['replaced by a note that is not there', link(live, 'nobody')],
    ['replaced by itself', link(live, live)],
    ['a note that is not there, replaced', link('nobody', live)],
    ['a replaced note that loses its replacement', `DELETE FROM supersessions WHERE old_id='${kept}'`],
    ['a replaced note pointed at nothing', `UPDATE supersessions SET new_id='nobody' WHERE old_id='${kept}'`],
    ['the replacement taken out', `DELETE FROM records WHERE id='${next}'`],
    ['a history that changes', `UPDATE superseded_texts SET text='x' WHERE id='${kept}'`],
  ];
  for (const [name, sql] of impossible) {
    db.exec('BEGIN');
    assert.throws(() => db.exec(sql), /impossible|constraint/i, name);
    db.exec('ROLLBACK');
    assert.deepEqual(rows(f.database), held, name);
  }
});

test('C5: the new copy carries the fields and brings them back; those of versions 1, 2 and 3 are still restored', t => {
  const f = proposalsFixture(t);
  const ids = f.main(store => [save(store, 'a', PHRASE, {kind: 'regla', project: 'alfa'}), save(store, 'b', OTHER, {project: 'beta'}),
    save(store, 'c', 'amapola')]);
  const p = propose(f, 'observe', {...observeInput('p', 'amapola aprobada'), kind: 'dato'});
  ids.push(reply(accept(f, p)).applied.record_id);
  f.main(store => revoke(store, ids[1]));
  const bundle = f.main(exported);
  assert.equal(bundle.schema_version, 4);
  const plain = bundle.records.map(({kind, project, entered_via, principal, ...row}: Json) => row);
  const seal = (body: Json) => ({...body, sha256: sha(body)});
  const base = {namespace: scope.namespace, records: plain, record_hashes: plain.map(sha)};
  const {departures, history: texts, history_left_out, sha256: whole, schema_version, ...third} = bundle;
  const copies: Array<[Json, boolean]> = [[bundle, true], [seal({schema_version: 3, ...third}), true],
    [seal({schema_version: 2, ...base, withdrawals: bundle.withdrawals, withdrawal_hashes: bundle.withdrawal_hashes, watermark: bundle.watermark}), false],
    [seal({schema_version: 1, ...base}), false]];
  const restore = (name: string, copy: Json) => {
    const path = join(f.dir, `${name}.sqlite`);
    copyFileSync(f.database + '.withdrawn', path + '.withdrawn');
    return spawnSync(process.execPath, [...NODE_FLAGS, 'src/cli.ts', 'restore', f.scopePath, path], {cwd: root, encoding: 'utf8',
      input: JSON.stringify(copy), env: {...process.env, CORTEX_WITHDRAWAL_WATERMARK: bundle.watermark}});
  };
  for (const [copy, carries] of copies) {
    const name = `v${copy.schema_version}`;
    assert.deepEqual(reply(restore(name, copy)), {restored: 4});
    const store = new Store(join(f.dir, `${name}.sqlite`), true);
    try {
      assert.deepEqual(exported(store).records, carries ? bundle.records :
        plain.map((row: Json) => ({...row, kind: null, project: null, entered_via: 'unknown', principal: null})));
      assert.equal(read(store, {op: 'find', query: 'invernadero', limit: 5, project: 'alfa'})[0].hits.length, carries ? 1 : 0);
    } finally { store.close(); }
  }
  // The fields are sealed and checked like the rest.
  const altered = (change: Json, sealed = true) => {
    const records = bundle.records.map((row: Json, i: number) => i === 0 ? {...row, ...change} : row);
    const {sha256, ...body} = bundle;
    return sealed ? seal({...body, records, record_hashes: records.map(sha)}) : {...bundle, records};
  };
  const bad: Json[] = [altered({project: 'otro'}, false), altered({entered_via: 'person'}), altered({entered_via: undefined}),
    altered({kind: ''}), altered({project: 'x'.repeat(129)}), altered({principal: 7})];
  bad.forEach((copy, i) => assert.match(restore(`bad${i}`, copy).stderr, /INVALID_BUNDLE/, String(i)));
});
