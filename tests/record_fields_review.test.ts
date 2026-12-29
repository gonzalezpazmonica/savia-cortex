// SC-006 annex A4, what an independent review of it found. Invented data only.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test, type TestContext } from 'node:test';
import { Store } from '../src/store.ts';
import { OBSERVED, observeInput, proposalsFixture, revokeInput, root, scope, type Json } from './support/proposals.ts';

const PHRASE = 'El invernadero de prueba se riega los martes';
const OTHER = 'El invernadero de prueba se riega los jueves';

type Fixture = ReturnType<typeof proposalsFixture>;
type Receipt = {proposal_id: string; payload_hash: string};

const save = (store: Store, key: string, text: string, fields: Json = {}) => (store.execute(scope, 'observe',
  {source_ref: `fixture:${key}`, observed_at: OBSERVED, text, idempotency_key: key, ...fields}) as {record_id: string}).record_id;
const propose = (f: Fixture, operation: string, input: Json): Receipt => f.propose(operation as 'observe', input);
const accept = (f: Fixture, p: Receipt) => {
  const run = f.cli('accept', [p.proposal_id, '--hash', p.payload_hash, '--json']);
  assert.equal(run.status, 0, run.stderr);
  return (JSON.parse(run.stdout) as Json).applied.record_id as string;
};
const correction = (record_id: string, text: string, key: string, more: Json = {}): Json => ({record_id, expected_version: 1, text,
  reason: 'cambió el turno', provenance: {source_ref: 'fixture:client', observed_at: OBSERVED}, idempotency_key: key, ...more});
const doc = (path: string) => readFileSync(join(root, path), 'utf8');

test('P2-1: no annex tells a decision as taken by somebody on a date', () => {
  for (const name of readdirSync(join(root, 'docs/specs'))) {
    assert.doesNotMatch(doc(`docs/specs/${name}`), /Decision of the operator, 20\d\d/i, name);
  }
});

test('P2-3: the view says the kind and project are in the hash only when the content names them', t => {
  const f = proposalsFixture(t);
  const [a, b] = ['a', 'b'].map(key => f.main(store => save(store, key, `amapola ${key}`, {kind: 'regla', project: 'alfa'})));
  const shown = (p: Receipt) => f.cli('show', [p.proposal_id]).stdout;
  const named = propose(f, 'observe', {...observeInput('p', PHRASE), kind: 'regla'});
  assert.match(shown(named), /Con qué tipo y proyecto \(también entran en la huella\):/);
  const whole = propose(f, 'correct', correction(a, OTHER, 'whole', {kind: null, project: 'beta'}));
  assert.match(shown(whole), /Con qué tipo y proyecto \(también entran en la huella\):/);
  for (const p of [propose(f, 'revoke', revokeInput(b)), propose(f, 'correct', correction(a, OTHER, 'keeps')),
    propose(f, 'correct', correction(a, OTHER, 'half', {project: 'beta'}))]) {
    assert.match(shown(p), /Con qué tipo y proyecto:/);
    assert.doesNotMatch(shown(p), /entran en la huella/);
  }
});

test('P2-4: a correction that changes only the project, or only the kind, is applied', t => {
  const f = proposalsFixture(t);
  const first = f.main(store => save(store, 'a', PHRASE, {kind: 'regla', project: 'alfa'}));
  const second = accept(f, propose(f, 'correct', correction(first, PHRASE, 'moves', {project: 'beta'})));
  const third = accept(f, propose(f, 'correct', correction(second, PHRASE, 'turns', {kind: 'dato'})));
  f.main(store => assert.deepEqual(store.history(scope.namespace, third).map(v => [v.record_id, v.kind, v.project]),
    [[first, 'regla', 'alfa'], [second, 'regla', 'beta'], [third, 'dato', 'beta']]));
});

test('P2-5: withdrawing a phrase in one project leaves the same phrase of another, and the annex says it', t => {
  const f = proposalsFixture(t);
  f.main(store => {
    const alfa = save(store, 'a', PHRASE, {project: 'alfa'});
    const beta = save(store, 'b', PHRASE, {project: 'beta'});
    store.execute(scope, 'revoke', {record_id: alfa, expected_version: 1, reason: 'sintético', idempotency_key: 'r'});
    assert.equal((store.execute(scope, 'get', {record_id: beta}) as Json).text, PHRASE);
  });
  assert.match(doc('docs/specs/SC-006-A4-record-fields.md'), /other projects stay in force/);
});

test('P2-6: the annex of the bundle says which version is written today, and A4 names what it amends', () => {
  assert.match(doc('docs/specs/SC-007-A5-withdrawal-manifest-restore.md'), /\(SC-006-A4-record-fields\.md\)[^\n]*`schema_version` 3/);
  assert.match(doc('docs/specs/SC-006-A4-record-fields.md'), /^\*\*Status:\*\*.*SC-007-A5-withdrawal-manifest-restore\.md/m);
});

// A note in force, a withdrawn one, a replaced one with its history, and the database open for direct writes.
function direct(t: TestContext) {
  const f = proposalsFixture(t);
  const [live, gone, old, other] = ['live', 'gone', 'old', 'other'].map(key => f.main(store => save(store, key, `amapola ${key}`)));
  const now = accept(f, propose(f, 'correct', correction(old, 'amapola nueva', 'c')));
  f.main(store => store.execute(scope, 'revoke', {record_id: gone, expected_version: 1, reason: 'sintético', idempotency_key: 'r'}));
  const db = new DatabaseSync(f.database);
  t.after(() => db.close());
  const all = () => ['records', 'superseded_texts', 'supersessions'].map(name =>
    db.prepare(`SELECT rowid AS at, * FROM ${name} ORDER BY rowid`).all().map(row => ({...row})));
  const rowid = (table: string, column: string, id: string) =>
    Number(db.prepare(`SELECT rowid AS at FROM ${table} WHERE ${column}=?`).get(id)!.at);
  return {f, db, all, rowid, live, gone, old, other, now};
}

test('P2-7: no direct write takes a row out by colliding with it', t => {
  const {db, all, rowid, live, gone, old, other, now} = direct(t);
  const held = all();
  const columns = 'records(rowid,namespace,id,version,source_ref,observed_at,recorded_at,text,withdrawn_at)';
  const values = (at: number) => `VALUES(${at},'alpha','n',1,'f','${OBSERVED}','${OBSERVED}','x',NULL)`;
  const writes: Array<[string, string]> = [
    ['over a withdrawal by its place', `INSERT OR REPLACE INTO ${columns} ${values(rowid('records', 'id', gone))}`],
    ['over a replacement by its place', `INSERT OR REPLACE INTO ${columns} ${values(rowid('records', 'id', now))}`],
    ['a note moved onto a withdrawal', `UPDATE OR REPLACE records SET rowid=${rowid('records', 'id', gone)} WHERE id='${live}'`],
    ['a link written over another', `INSERT OR REPLACE INTO supersessions VALUES('alpha','${old}','${other}',NULL,'${OBSERVED}')`],
    ['a link over another by its place', `INSERT OR REPLACE INTO supersessions(rowid,namespace,old_id,new_id,recorded_at)
      VALUES(${rowid('supersessions', 'old_id', old)},'alpha','${live}','${other}','${OBSERVED}')`],
    ['a history over another by its place', `INSERT INTO supersessions VALUES('alpha','${live}','${other}',NULL,'${OBSERVED}');
      INSERT OR REPLACE INTO superseded_texts(rowid,namespace,id,text)
      VALUES(${rowid('superseded_texts', 'id', old)},'alpha','${live}','amapola live')`],
  ];
  for (const [name, sql] of writes) {
    db.exec('BEGIN');
    assert.throws(() => db.exec(sql), /impossible state/, name);
    db.exec('ROLLBACK');
    assert.deepEqual(all(), held, name);
  }
  // Moving a link is refused too: two links are needed for one to land on the other.
  db.exec('BEGIN');
  db.exec(`INSERT INTO supersessions VALUES('alpha','${live}','${other}',NULL,'${OBSERVED}')`);
  assert.throws(() => db.exec(`UPDATE OR REPLACE supersessions SET rowid=${rowid('supersessions', 'old_id', old)}
    WHERE old_id='${live}'`), /impossible state/);
  db.exec('ROLLBACK');
  assert.deepEqual(all(), held);
});

test('P2-7: a note that is linked as replaced is not left in force: its text goes to the history with the link', t => {
  const {f, db, live, other} = direct(t);
  db.exec(`INSERT INTO supersessions VALUES('alpha','${live}','${other}',NULL,'${OBSERVED}')`);
  assert.deepEqual({...db.prepare('SELECT version, text, withdrawn_at FROM records WHERE id=?').get(live)},
    {version: 2, text: null, withdrawn_at: OBSERVED});
  assert.equal(db.prepare('SELECT text FROM superseded_texts WHERE id=?').get(live)?.text, 'amapola live');
  // The pair is what a correction leaves: the history gives it.
  f.main(store => assert.deepEqual(store.history(scope.namespace, live).map(v => [v.record_id, v.state]),
    [[live, 'replaced'], [other, 'current']]));
});

test('P2-8: the list of proposals shows the kind and project each one names', t => {
  const f = proposalsFixture(t);
  const note = f.main(store => save(store, 'a', PHRASE, {kind: 'regla', project: 'alfa'}));
  propose(f, 'observe', {...observeInput('p', OTHER), project: 'alfa', kind: 'dato\u202e'});
  propose(f, 'observe', {...observeInput('q', OTHER), project: 'beta'});
  propose(f, 'correct', correction(note, OTHER, 'c', {kind: null, project: 'gamma'}));
  propose(f, 'revoke', revokeInput(note));
  const [p, q, c, r] = f.cli('list').stdout.trimEnd().split('\n\n');
  assert.match(p, /\| Tipo: dato\\u\{202E\}\n {2}\| Proyecto: alfa\n/);
  assert.match(q, /\| Proyecto: beta\n/);
  assert.doesNotMatch(q, /Tipo:/);
  assert.match(c, /\| Tipo: \(sin tipo\)\n {2}\| Proyecto: gamma\n/);
  assert.doesNotMatch(r, /Tipo:|Proyecto:/);
});
