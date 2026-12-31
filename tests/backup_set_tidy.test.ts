// A copy in parts carries what the tidy leaves (SC-017, SC-024, SC-029): what is set aside comes back so, a union keeps where each of its
// sentences comes from or is not used, one undone since the copy gives its notes back, and a criterion comes back unless it
// names a text that was withdrawn. Invented data only.
import assert from 'node:assert/strict';
import { copyFileSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { ruleFrom } from '../src/criteria.ts';
import type { Store } from '../src/store.ts';
import { refused, revocation, saved, scope, type Workspace, workspace } from './support/sc014.ts';
import { setAside, tidied, unite } from './support/tidied.ts';

const exported = (store: Store, directory: string, history = true) => store.execute(scope, 'export-set', {directory, history}) as {watermark: string};
const bytes = (dir: string) => readdirSync(dir).map(name => readFileSync(join(dir, name), 'utf8')).join('\n');
const section = (dir: string, name: string): any[] => (JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8')).parts as Array<{index: number; section: string}>)
  .filter(part => part.section === name).flatMap(part => JSON.parse(readFileSync(join(dir, `part-${String(part.index).padStart(5, '0')}.json`), 'utf8')).items);
const rows = (path: string, sql: string) => {
  const db = new DatabaseSync(path, {readOnly: true});
  try { return db.prepare(sql).all().map(row => Object.values(row)); } finally { db.close(); }
};

let targets = 0;
// Back in a new database, with the ledger and the watermark of now.
function restored(w: Workspace, set: string, watermark: string): Store {
  const path = join(w.dir, `target-${targets++}.sqlite`);
  copyFileSync(w.db + '.withdrawn', path + '.withdrawn');
  const before = process.env.CORTEX_WITHDRAWAL_WATERMARK;
  process.env.CORTEX_WITHDRAWAL_WATERMARK = watermark;
  const store = w.open(path, {exclusive: true});
  try { store.execute(scope, 'restore-set', {directory: set}); } finally {
    if (before === undefined) delete process.env.CORTEX_WITHDRAWAL_WATERMARK; else process.env.CORTEX_WITHDRAWAL_WATERMARK = before;
  }
  return store;
}
const states = (store: Store, ...ids: string[]) => (store.reader(scope).batch({schema_version: 1, steps: [{op: 'get', record_ids: ids}]})
  .steps[0] as unknown as {records: Array<{status: string}>}).records.map(note => note.status);
const found = (store: Store, query: string, ...ids: string[]) => {
  const said = JSON.stringify(store.execute(scope, 'find', {query, limit: 9}));
  return ids.filter(id => said.includes(id));
};
const listed = (store: Store) => (store.reader(scope).batch({schema_version: 1, steps: [{op: 'list', limit: 50}]})
  .steps[0] as unknown as {records: Array<{record_id: string}>}).records.map(note => note.record_id).sort();

test('what is set aside comes back so, and with it what derives from it', t => {
  const w = workspace(t);
  const store = w.open();
  const [aside, below, other] = ['aside', 'below', 'other'].map(key => saved(store, key, `texto inventado ${key}`));
  store.execute(scope, 'claim_add', {statement: 'una afirmación inventada', idempotency_key: 'c',
    support: [{record_id: aside, group: 'g'}, {record_id: below, derived_from: aside}, {record_id: other, group: 'h'}]});
  setAside(store, aside);
  assert.deepEqual(listed(store), [other]);
  const set = join(w.dir, 'set');
  const {watermark} = exported(store, set);
  // The texts are in the copy: a note set aside is not withdrawn.
  assert.ok(bytes(set).includes('texto inventado aside') && bytes(set).includes('texto inventado below'));
  const back = restored(w, set, watermark);
  assert.deepEqual([listed(back), states(back, aside, below, other)], [[other], ['set_aside', 'set_aside', 'current']]);
  assert.deepEqual(found(back, 'texto inventado', aside, below, other), [other]);
  back.setAside(scope, 'recover', {record_id: aside, expected_version: 1}, true);
  assert.deepEqual(states(back, aside, below), ['current', 'current']);

  // Withdrawn since the copy, neither it nor what derives from it comes back.
  store.execute(scope, 'revoke', revocation('r', aside));
  const late = restored(w, set, store.watermark(scope.namespace));
  assert.deepEqual(states(late, aside, below, other), ['withdrawn', 'withdrawn', 'current']);
  assert.deepEqual(rows(late.path, 'SELECT id FROM set_aside'), []);
});

test('a union undone since the copy gives its notes back, set aside if the union was', t => {
  for (const put of [false, true]) {
    const w = workspace(t);
    const store = w.open();
    const {first, second, union, card} = tidied(store);
    if (put) setAside(store, union);
    const [set, bare] = [join(w.dir, 'set'), join(w.dir, 'bare')];
    const {watermark} = exported(store, set);
    exported(store, bare, false);
    assert.deepEqual(section(set, 'unions').map(row => [row.record_id, row.sentences.length]), [[union, 4]]);
    const same = restored(w, set, watermark);
    assert.deepEqual(states(same, first, second, union), ['replaced', 'replaced', put ? 'set_aside' : 'current']);
    assert.deepEqual(rows(same.path, 'SELECT source_id, sentence FROM union_sentences ORDER BY position'), [[first, 1], [first, 2], [second, 1], [second, 2]]);

    if (put) store.setAside(scope, 'recover', {record_id: union, expected_version: 1}, true);
    assert.equal(store.undoTidy(scope, card, true).outcome, 'undone');
    assert.deepEqual(states(store, first, second, union), ['current', 'current', 'withdrawn']);
    const back = restored(w, set, store.watermark(scope.namespace));
    assert.deepEqual(states(back, first, second, union), [...put ? ['set_aside', 'set_aside'] : ['current', 'current'], 'withdrawn']);
    assert.deepEqual([rows(back.path, 'SELECT * FROM union_sentences'), rows(back.path, 'SELECT * FROM supersessions')], [[], []]);
    if (!put) assert.deepEqual(found(back, 'molino inventado', first, second, union), [first, second]);
    // Without the history the copy does not have their text: they stay as replaced, and are not said to be withdrawn.
    assert.deepEqual(states(restored(w, bare, store.watermark(scope.namespace)), first, second, union), ['replaced', 'replaced', 'withdrawn']);
  }
});

test('a union whose sentences the database lost is named in the copy and comes back unused, and the person is told', t => {
  const w = workspace(t);
  const store = w.open();
  const {first, second, union} = tidied(store);
  const db = new DatabaseSync(w.db);
  db.exec('DROP TRIGGER guard_union_delete; DELETE FROM union_sentences');
  db.close();
  const set = join(w.dir, 'set');
  const {watermark} = exported(store, set);
  assert.deepEqual(section(set, 'unions'), [{record_id: union, sentences: []}]);
  const back = restored(w, set, watermark);
  assert.deepEqual(states(back, first, second, union), ['replaced', 'replaced', 'set_aside']);
  assert.deepEqual(back.warnings.filter(row => row.warning === 'UNION_NOT_CHECKED').map(row => row.record_ids), [[union]]);
  // One written by hand has no sentences to say, and is served.
  const hand = w.open(join(w.dir, 'hand.sqlite'));
  const [a, b] = ['a', 'b'].map(key => saved(hand, key, `texto inventado ${key}`));
  unite(hand, 'card', [a, b]);
  const other = new DatabaseSync(join(w.dir, 'hand.sqlite'));
  other.exec("DROP TRIGGER guard_union_delete; DELETE FROM union_sentences; DELETE FROM receipts WHERE operation='tidy'");
  other.close();
  exported(hand, join(w.dir, 'by-hand'));
  assert.deepEqual(section(join(w.dir, 'by-hand'), 'unions').map(row => row.sentences), [null]);
});

test('a criterion comes back, and one that names a withdrawn text is in no copy nor comes out of one', t => {
  const w = workspace(t);
  const store = w.open();
  const {criterion} = tidied(store);
  const NAME = 'zumaque inventado';
  const note = saved(store, 'n', NAME);
  store.addCriterion(scope, 'named', ruleFrom({kind: 'repeated', action: 'keep_oldest', project: NAME}), 'terminal', null);
  const kept = (from: Store) => from.criteria(scope).map(row => row.criterion_id);
  const set = join(w.dir, 'set');
  const {watermark} = exported(store, set);
  assert.deepEqual(kept(restored(w, set, watermark)), [criterion, 'named']);

  store.execute(scope, 'revoke', revocation('r', note));
  const back = restored(w, set, store.watermark(scope.namespace));
  assert.deepEqual(kept(back), [criterion]);
  assert.ok(!readFileSync(back.path).includes('zumaque'));
  const late = join(w.dir, 'late');
  exported(store, late);
  assert.ok(!bytes(late).includes('zumaque'));
  assert.deepEqual(section(late, 'criteria').map(row => row.criterion_id), [criterion]);
});

test('a copy that sets aside a note it does not have restores nothing and names it', t => {
  const w = workspace(t);
  const store = w.open();
  tidied(store);
  const lost = '00000000-0000-4000-8000-000000000004';
  const db = new DatabaseSync(w.db);
  db.exec(`DROP TRIGGER guard_set_aside_insert; INSERT INTO set_aside VALUES('ns','${lost}','${lost}','terminal','2026-01-01T00:00:00.000Z')`);
  db.close();
  const set = join(w.dir, 'set');
  const {watermark} = exported(store, set);
  assert.ok(refused(() => restored(w, set, watermark), 'INVALID_BUNDLE', /^SET_LINKS_MISSING: /).detail!.includes(`set_aside: ${lost}`));
});
