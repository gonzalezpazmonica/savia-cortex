import * as validity from '../src/validity.ts';
import { record } from '../src/review.ts';
import { HANG_MS } from './support/hang.ts';
// SC-013 annex A1: coming back from a copy in parts, whole or not at all. Invented data only; the format and what the
// restore has to keep to are in docs/contracts/backup-set-v5.md.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test, type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import { insert, runAgenda } from '../src/agenda.ts';
import { SECTIONS } from '../src/bundle_set.ts';
import { save } from '../src/control.ts';
import { depends } from '../src/dependencies_cli.ts';
import { ProposalStore } from '../src/proposal_store.ts';
import { runResearch } from '../src/research.ts';
import { recordImport } from '../src/sources.ts';
import { observeFields, type Store, type StoreOptions, WithdrawnBefore } from '../src/store.ts';
import { named } from './support/named.ts';
import { cli, lines, observation, proposal, refused, revocation, saved, scope, type Workspace, workspace } from './support/sc014.ts';
import { tidied } from './support/tidied.ts';
import { watching } from './support/steps.ts';

const STORE = new URL('../src/store.ts', import.meta.url).href;
const sha = (bytes: string | Buffer) => createHash('sha256').update(bytes).digest('hex');
const partFile = (index: number) => `part-${String(index).padStart(5, '0')}.json`;
const read = (path: string) => readFileSync(fileURLToPath(new URL(`../${path}`, import.meta.url)), 'utf8');

type Part = {index: number; section: string; items: number; bytes: number; sha256: string};
const manifestOf = (dir: string): {parts: Part[]; watermark: string; [name: string]: any} => JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'));
const sectionsOf = (dir: string): Record<string, any[]> => {
  const found: Record<string, any[]> = Object.fromEntries(SECTIONS.map(({name}) => [name, []]));
  for (const part of manifestOf(dir).parts) found[part.section].push(...JSON.parse(readFileSync(join(dir, partFile(part.index)), 'utf8')).items);
  return found;
};

function fill(store: Store, count: number, text = (i: number) => `nota inventada ${i}`) {
  store.inBatch(scope, steps => { for (let i = 0; i < count; i++) steps.observe(observeFields(observation(`k${i}`, text(i)))); });
}
function replaced(store: Store, key: string, old: string, reason_code: 'outdated' | 'wrong', text = `texto inventado ${key}`): string {
  return store.inBatch(scope, steps => {
    const {receipt} = steps.observe({...observeFields(observation(key, text)), replacing: {targets: [{record_id: old, expected_version: 1}], reason_code}});
    steps.settle();
    return receipt.record_id;
  });
}
const claimed = (store: Store, key: string, statement: string, extra: object) =>
  (store.execute(scope, 'claim_add', {statement, idempotency_key: key, ...extra}) as {claim_id: string}).claim_id;
const exported = (store: Store, directory: string, history = true) =>
  store.execute(scope, 'export-set', {directory, history}) as {watermark: string; records: number; history_left_out: number};

// Everything a namespace holds that a copy carries: what it is called and the hash of all of it, table by table and in
// the order that counts. The statement of a claim that no reader is given is not compared: a copy does not have it.
function contents(path: string): Record<string, string[]> {
  const db = new DatabaseSync(path);
  try {
    return Object.fromEntries(SECTIONS.map(({name, table, columns, key}) => {
      const shown = columns.map(name => name !== 'statement' ? name : `CASE WHEN EXISTS (SELECT 1 FROM statement_sources s JOIN records r
        ON r.namespace=s.namespace AND r.id=s.record_id WHERE s.claim_id=claims.id AND r.version<>1) THEN NULL ELSE statement END AS statement`);
      if (table === 'claims') shown.push('state', 'pending');
      const rows = db.prepare(`SELECT ${shown.join()} FROM ${table} WHERE namespace=? ORDER BY ${key ? columns.slice(0, 2).join() : 'rowid'}`).all(scope.namespace);
      // Two sections come from the notes: what they are, and their order.
      return [name === 'saved_order' ? name : table, rows.map(row => `${row[columns[0]]} ${sha(JSON.stringify(Object.values(row)))}`)];
    }));
  } finally { db.close(); }
}

function count(path: string): {records: number; receipts: number} {
  if (!existsSync(path)) return {records: 0, receipts: 0};
  const db = new DatabaseSync(path);
  try {
    const held = (table: string) => db.prepare("SELECT 1 FROM sqlite_schema WHERE name=?").get(table) === undefined ? 0 :
      Number(db.prepare(`SELECT count(*) AS n FROM ${table}`).get()!.n);
    return {records: held('records'), receipts: held('receipts')};
  } finally { db.close(); }
}
const EMPTY = {records: 0, receipts: 0};

let targets = 0;
// A path with the ledger of the source and no database, as whoever moves to another computer has it.
function target(w: Workspace, ledger: string | null = w.db + '.withdrawn'): string {
  const path = join(w.dir, `target-${targets++}.sqlite`);
  if (ledger !== null) copyFileSync(ledger, path + '.withdrawn');
  return path;
}
// `watermark` is what the person kept: that of the copy unless another is given.
function restore(w: Workspace, path: string, directory: string, options: StoreOptions = {}, watermark?: string): any {
  const before = process.env.CORTEX_WITHDRAWAL_WATERMARK;
  process.env.CORTEX_WITHDRAWAL_WATERMARK = watermark ?? manifestOf(directory).watermark;
  let store: Store | undefined;
  try {
    store = w.open(path, {exclusive: true, ...options});
    return store.execute(scope, 'restore-set', {directory});
  } finally {
    store?.close();
    if (before === undefined) delete process.env.CORTEX_WITHDRAWAL_WATERMARK;
    else process.env.CORTEX_WITHDRAWAL_WATERMARK = before;
  }
}
// Refused, and the target is as it was: nothing in it, its ledger untouched and no other file of ledgers made.
function stopped(w: Workspace, path: string, action: () => unknown, code: string, detail?: RegExp) {
  const state = () => existsSync(join(w.state, 'withdrawn')) ? readdirSync(join(w.state, 'withdrawn')).sort() : [];
  const ledger = () => existsSync(path + '.withdrawn') ? readFileSync(path + '.withdrawn', 'utf8') : undefined;
  const before = [state(), ledger()];
  const error = refused(action, code, detail);
  assert.deepEqual(count(path), EMPTY);
  assert.deepEqual([state(), ledger()], before);
  assert.ok(!/inventad|texto/.test(error.detail ?? ''), error.detail);
  return error;
}

type Ids = Record<string, string>;
// Notes that left in each way, claims with supports, contradictions and a withheld statement, a withdrawal, and one of
// everything else that a copy carries.
function scene(store: Store, w: Workspace): Ids {
  const ids: Ids = {};
  for (const key of ['kept', 'derived', 'reason', 'gone', 'old', 'wrong']) ids[key] = saved(store, key, `texto inventado ${key}`, {kind: 'idea', project: 'faro'});
  ids.middle = replaced(store, 'middle', ids.old, 'outdated');
  ids.new = replaced(store, 'new', ids.middle, 'wrong');
  ids.right = replaced(store, 'right', ids.wrong, 'wrong');
  store.execute(scope, 'revoke', revocation('r-right', ids.right));
  ids.claim = claimed(store, 'claim', 'una afirmación inventada', {threshold: 2, statement_from: [ids.kept], contradiction: [{record_id: ids.new}],
    support: [{record_id: ids.kept, group: 'g1'}, {record_id: ids.derived, derived_from: ids.kept}, {record_id: ids.gone, group: 'g2'}]});
  ids.firm = claimed(store, 'firm', 'otra afirmación inventada', {support: [{record_id: ids.derived, group: 'g3'}]});
  ids.withheld = claimed(store, 'withheld', 'una conclusión inventada', {statement_from: [ids.gone], support: [{record_id: ids.kept, group: 'g1'}]});
  store.execute(scope, 'withdraw', {record_ids: [ids.gone], reason_record_id: ids.reason, reason_code: 'private', idempotency_key: 'withdraw'});
  linked(w.db, ids);
  asked(store, w.db, ids.reason);
  inquired(store, w.db, ids);
  // SC-035.
  store.inControls(db => save(db, scope.namespace, {id: 'control-1', question: 'una pregunta de control inventada', read: 'find',
    expected: [ids.kept], absent: [], principal: scope.principal, recorded_at: new Date().toISOString()}));
  Object.assign(ids, tidied(store));
  named(store, ids.kept);
  return ids;
}

// Conditions of a note and of a claim, one met and one that is not, and a file that was not taken whole.
function linked(database: string, ids: Ids) {
  const db = new DatabaseSync(database);
  try {
    validity.write(db, scope.namespace, ids.kept, {scope: {origin: 'A'}, use: 'person'});
    record(db, scope.namespace, ids.kept, {valid_until: '2041-06-30'}, 'terminal');
    recordImport(db, scope.namespace, 'import:notas', [{resource: 'a.md', hash: sha('contenido inventado'), state: 'partial', reason: 'secret',
      notes: [ids.kept], content: 'contenido inventado', told: {secrets: [{line: 1, kind: 'contraseña en una dirección'}], flags: ['secret'], recognised: []}}]);
  } finally { db.close(); }
  depends(database, scope, 'add', {dependent_id: ids.derived, condition_id: ids.new, group: 'by-hand'});
  depends(database, scope, 'add', {dependent_id: ids.withheld, condition_id: ids.claim});
}

// A note that is an intention: put off, closed and open again.
function asked(store: Store, database: string, id: string) {
  const db = new DatabaseSync(database);
  try {
    insert(db, scope.namespace, id, {type: 'commitment', match: 'any', conditions: [{on: 'date', at: '2020-01-01T00:00:00.000Z'}],
      expires_at: '2099-01-01T00:00:00.000Z'}, new Date().toISOString());
  } finally { db.close(); }
  runAgenda(store, scope, 'defer', {agenda_id: id, until: '2098-01-01T00:00:00Z', idempotency_key: 'a-defer'});
  runAgenda(store, scope, 'abandon', {agenda_id: id, reason_code: 'mistaken', idempotency_key: 'a-abandon'});
  runAgenda(store, scope, 'reopen', {agenda_id: id, idempotency_key: 'a-reopen'});
}

// The file of a question, with a hypothesis that was refuted and opened again.
function inquired(store: Store, database: string, ids: Ids) {
  const {research_id} = runResearch(store, scope, 'open', {question_record_id: ids.kept, idempotency_key: 'i-open'}) as {research_id: string};
  const link = (key: string, fields: object) => runResearch(store, scope, 'link', {research_id, idempotency_key: key, ...fields});
  link('i-hypothesis', {role: 'hypothesis', claim_id: ids.firm});
  link('i-refutation', {role: 'refutation', record_id: ids.new, about: ids.firm});
  const db = new DatabaseSync(database);
  try { db.prepare('INSERT INTO research_reopenings VALUES(?,?,3,?,?,1,?)').run(scope.namespace, research_id, ids.firm, ids.derived, new Date().toISOString()); } finally { db.close(); }
}

// A workspace with that scene, copied with its history, and the store closed.
function copied(t: TestContext, history = true) {
  const w = workspace(t);
  const store = w.open();
  const ids = scene(store, w);
  const set = join(w.dir, 'set');
  exported(store, set, history);
  store.close();
  return {w, ids, set, before: contents(w.db)};
}

// C1

test('C1: more than 4096 notes come back with their history, claims, supports, contradictions and reasons', t => {
  const w = workspace(t);
  const store = w.open();
  fill(store, 5000);
  const ids = scene(store, w);
  const set = join(w.dir, 'set');
  assert.equal(exported(store, set).records, 5013);
  const views = (from: Store) => ['claim', 'firm', 'withheld'].flatMap(name => ['status', 'context', 'explanation', 'citations']
    .map(view => from.execute(scope, 'claim_view', {claim_id: ids[name], view})));
  const seen = (from: Store) => [views(from), from.history(scope.namespace, ids.new), from.supersessions(scope.namespace),
    from.execute(scope, 'search', {query: 'texto inventado', limit: 50}), from.execute(scope, 'find', {query: 'nota inventada 4321', limit: 5})];
  const before = seen(store);
  store.close();
  const list = contents(w.db);
  assert.deepEqual(Object.values(list).map(rows => rows.length > 0), SECTIONS.map(() => true));

  const path = target(w);
  const reply = restore(w, path, set);
  assert.deepEqual([reply.set_id, reply.restored, reply.history, reply.claims], [manifestOf(set).set_id, 5013, 4, 3]);
  assert.deepEqual(contents(path), list);
  const back = w.open(path);
  assert.deepEqual(seen(back), before);
  assert.deepEqual(back.warnings, []);
  // And a copy of what came back is the copy it came from.
  const again = join(w.dir, 'again');
  assert.equal(exported(back, again).watermark, manifestOf(set).watermark);
  assert.deepEqual(sectionsOf(again), sectionsOf(set));
  saved(back, 'after', 'una nota inventada después');
});

test('C1: without the history it comes back as the copy says, and the replaced notes are known as such', t => {
  const {w, ids, set, before} = copied(t, false);
  const path = target(w);
  assert.equal(restore(w, path, set).history, 0);
  assert.deepEqual(contents(path), {...before, superseded_texts: []});
  // Both indexes are in step: the next command does not make them again, which takes minutes when there are many notes.
  const db = new DatabaseSync(path, {readOnly: true});
  assert.deepEqual(db.prepare('SELECT namespace FROM relevance_synced').all().map(row => row.namespace), [scope.namespace]);
  db.close();
  const back = w.open(path);
  assert.deepEqual(back.history(scope.namespace, ids.new).map(({state, text}) => [state, text]),
    [['replaced', null], ['replaced', null], ['current', 'texto inventado new']]);
  assert.equal(exported(back, join(w.dir, 'again'), false).history_left_out, 4);
});

test('C1: the state of a claim is worked out again, and a copy that brings one is not valid', t => {
  const w = workspace(t);
  const store = w.open();
  const ids = scene(store, w);
  store.close();
  const right = contents(w.db).claims;
  // The database that is copied has it wrong, and half way.
  const db = new DatabaseSync(w.db);
  db.prepare("UPDATE claims SET state='current', pending=1").run();
  db.close();
  const set = join(w.dir, 'set');
  exported(w.open(), set);
  const path = target(w);
  restore(w, path, set);
  assert.deepEqual(contents(path).claims, right);
  assert.deepEqual(['claim', 'firm'].map(name => (w.open(path).execute(scope, 'claim_view', {claim_id: ids[name], view: 'status'}) as {state: string}).state),
    ['stale', 'current']);
  remade(set, sections => { for (const claim of sections.claims) claim.state = 'current'; });
  const other = target(w);
  stopped(w, other, () => restore(w, other, set), 'INVALID_BUNDLE', /^SET_PART_INVALID: /);
});

test('C1: an empty namespace comes back empty, and a target with something in it is refused', t => {
  const w = workspace(t);
  const set = join(w.dir, 'set');
  exported(w.open(), set);
  const path = target(w);
  assert.equal(restore(w, path, set).restored, 0);
  assert.equal(restore(w, path, set).restored, 0);
  saved(w.open(path), 'a', 'una nota inventada');
  const before = contents(path);
  refused(() => restore(w, path, set), 'TARGET_NOT_EMPTY');
  assert.deepEqual(contents(path), before);
  // Also one that holds only a claim that came from a copy, which no note and no receipt gives away.
  const source = w.open(join(w.dir, 'claims.sqlite'));
  claimed(source, 'c', 'una afirmación suelta', {});
  const only = join(w.dir, 'only');
  exported(source, only);
  const second = target(w);
  restore(w, second, only);
  refused(() => restore(w, second, only), 'TARGET_NOT_EMPTY');
});

test('C1: the command asks for what restore asks, ends the pending proposals and makes no database for a copy that is not there', t => {
  const {w, set, before} = copied(t);
  const env = {CORTEX_WITHDRAWAL_WATERMARK: manifestOf(set).watermark};
  const path = target(w);
  const run = (directory: string, extra: Record<string, string> = env, config = w.scope) => cli(w, ['restore-set', config, path], {directory}, extra);
  for (const [directory, detail] of [[join(w.dir, 'nowhere'), /^SET_MISSING: /], [w.state, /^SET_MANIFEST_MISSING: /]] as const) {
    const failed = run(directory);
    assert.deepEqual([failed.status, JSON.parse(failed.stderr).error], [1, 'INVALID_BUNDLE']);
    assert.match(JSON.parse(failed.stderr).detail, detail);
  }
  const elsewhere = join(w.dir, 'elsewhere.json');
  writeFileSync(elsewhere, JSON.stringify({...scope, namespace: 'two'}), {mode: 0o600});
  const foreign = JSON.parse(run(set, env, elsewhere).stderr);
  assert.deepEqual([foreign.error, foreign.detail.split(':')[0]], ['UNAUTHORIZED', 'SET_OF_ANOTHER_NAMESPACE']);
  assert.equal(JSON.parse(cli(w, ['restore-set', w.scope, path], {directory: set, extra: 1}, env).stderr).error, 'INVALID_INPUT');
  assert.equal(existsSync(path), false);
  assert.match(JSON.parse(run(set, {CORTEX_WITHDRAWAL_WATERMARK: ''}).stderr).detail, /^WITHDRAWAL_WATERMARK_MISSING: /);
  assert.deepEqual(count(path), EMPTY);

  const queue = new ProposalStore(w.proposals, {mainPath: path});
  const made = queue.create(scope, 'observe', proposal('p', 'una propuesta inventada'));
  queue.close();
  const done = run(set, {...env, CORTEX_PROPOSALS_DB: w.proposals});
  // SC-035: the copy has a control question, and the restore says how it answers.
  const {warning, compared, changed} = JSON.parse(done.stderr);
  assert.deepEqual([done.status, warning, compared, changed], [0, 'CONTROL_QUESTIONS', true, 0], done.stderr);
  assert.deepEqual(contents(path), before);
  const after = new ProposalStore(w.proposals, {mainPath: path});
  t.after(() => after.close());
  assert.equal(after.show(made.proposal_id).state, 'FAILED');
});

// C2

test('C2: a copy with any part missing, damaged, of another copy, repeated or in excess restores nothing', t => {
  const {w, set} = copied(t);
  const other = join(w.dir, 'other');
  exported(w.open(), other);
  const parts = manifestOf(set).parts.length;
  assert.equal(parts, SECTIONS.length);
  const damaged = (damage: (dir: string) => void, detail: RegExp) => {
    const dir = join(w.dir, 'damaged');
    cpSync(set, dir, {recursive: true});
    damage(dir);
    const path = target(w);
    stopped(w, path, () => restore(w, path, dir, {}, manifestOf(set).watermark), 'INVALID_BUNDLE', detail);
    rmSync(dir, {recursive: true});
  };
  for (let index = 1; index <= parts; index++) {
    const file = (dir: string, at = index) => join(dir, partFile(at));
    const named = (code: string) => new RegExp(`^${code}: part ${index} `);
    const bytes = readFileSync(file(set));
    damaged(dir => rmSync(file(dir)), named('SET_PART_MISSING'));
    damaged(dir => writeFileSync(file(dir), bytes.subarray(0, bytes.length - 7)), named('SET_PART_ALTERED'));
    damaged(dir => { const copy = Buffer.from(bytes); copy[bytes.length - 9] ^= 1; writeFileSync(file(dir), copy); }, named('SET_PART_ALTERED'));
    damaged(dir => copyFileSync(file(other), file(dir)), named('SET_PART_OF_ANOTHER_SET'));
    damaged(dir => copyFileSync(file(set, index % parts + 1), file(dir)), named('SET_PART_REPEATED'));
    damaged(dir => { rmSync(file(dir)); symlinkSync(file(set), file(dir)); }, named('SET_PART_NOT_A_FILE'));
  }
  damaged(dir => copyFileSync(join(dir, partFile(1)), join(dir, partFile(parts + 1))), /^SET_PART_NOT_LISTED: /);
  damaged(dir => rmSync(join(dir, 'manifest.json')), /^SET_MANIFEST_MISSING: /);
  damaged(dir => copyFileSync(join(other, 'manifest.json'), join(dir, 'manifest.json')), /^SET_PART_OF_ANOTHER_SET: /);
});

test('C2: a file changed while the copy is being read puts nothing else in the database', t => {
  const {w, set, before} = copied(t);
  const good = join(w.dir, 'good');
  cpSync(set, good, {recursive: true});
  const last = manifestOf(set).parts.length;
  const change = (name: string) => writeFileSync(join(set, name), readFileSync(join(set, name), 'utf8').replaceAll('inventad', 'cambiado'));
  // A part that has not been read yet: what counts is what is read then.
  let steps = 0;
  const path = target(w);
  stopped(w, path, () => watching(step => {
    if (step === 'read' && steps++ === 0) writeFileSync(join(set, partFile(1)), readFileSync(join(set, partFile(1)), 'utf8').replace('inventad', 'cambiado'));
  }, () => restore(w, path, set)), 'INVALID_BUNDLE', /^SET_PART_ALTERED: part 1 /);
  assert.equal(steps > 0 && steps < last, true);
  rmSync(set, {recursive: true});
  cpSync(good, set, {recursive: true});
  // And everything changed once it has been read: it is not looked at again.
  steps = 0;
  watching(step => {
    if (step === 'read' && ++steps === last) for (const name of readdirSync(set)) change(name);
  }, () => restore(w, path, set));
  assert.equal(steps, last);
  assert.deepEqual(contents(path), before);
});

// The set written again from its sections, with every hash right: what only a program that wrote it wrong could give.
function remade(set: string, change: (sections: Record<string, any[]>, manifest: Record<string, any>) => void) {
  const {sha256: _, ...manifest} = manifestOf(set);
  const sections = sectionsOf(set);
  change(sections, manifest);
  for (const part of manifest.parts) rmSync(join(set, partFile(part.index)));
  manifest.parts = [];
  for (const [section, items] of Object.entries(sections)) {
    manifest.sections[section] = items.length;
    if (items.length === 0) continue;
    const index = manifest.parts.length + 1;
    const text = JSON.stringify({schema_version: 5, kind: 'part', set_id: manifest.set_id, index, section, namespace: manifest.namespace, items}) + '\n';
    writeFileSync(join(set, partFile(index)), text);
    manifest.parts.push({index, section, items: items.length, bytes: Buffer.byteLength(text), sha256: sha(text)});
  }
  writeFileSync(join(set, 'manifest.json'), JSON.stringify({...manifest, sha256: sha(JSON.stringify(manifest))}) + '\n');
}

test('C2: a copy whose sections do not fit each other restores nothing', t => {
  const {w, ids, set, before} = copied(t);
  const byId = (key: string) => (a: any, b: any) => a[key] < b[key] ? -1 : 1;
  const wrong: Record<string, (sections: Record<string, any[]>, manifest: Record<string, any>) => void> = {
    'a replacement by a note that is not there': s => { s.replacements[0].replaced_by = 'nowhere'; },
    'a replacement of a note that is not there': s => { s.replacements[0].record_id = 'nowhere'; },
    'a note replaced by itself': s => { s.replacements[0].replaced_by = s.replacements[0].record_id; },
    'notes that replace each other': s => { s.replacements[1].replaced_by = s.replacements[0].record_id; },
    'a note replaced twice': s => { s.replacements.push({...s.replacements[0], replaced_by: ids.kept}); },
    'a replacement of a note in force': s => { s.replacements.push({...s.replacements[0], record_id: ids.kept}); },
    'a departure of a note in force': s => { s.departures.push({...s.departures[0], record_id: ids.kept}); s.departures.sort(byId('record_id')); },
    'a departure of a note that is not there': s => { s.departures.push({...s.departures[0], record_id: 'nowhere'}); s.departures.sort(byId('record_id')); },
    'a note that left and nothing says how': s => { s.departures = s.departures.filter(way => way.record_id !== ids.gone); },
    'the old text of a note in force': s => { s.history.push({record_id: ids.kept, text: 'x'}); s.history.sort(byId('record_id')); },
    'the old text of a withdrawn note': s => { s.history.push({record_id: ids.wrong, text: 'x'}); s.history.sort(byId('record_id')); },
    'the old text of a note that is not there': s => { s.history.push({record_id: 'zz', text: 'x'}); },
    'more old texts left out than it says': (_, m) => { m.history_left_out++; },
    'a support that is not there': s => { s.claim_refs[0].record_id = 'nowhere'; },
    'a support of a claim that is not there': s => { s.claim_refs[0].claim_id = 'nowhere'; },
    'the same support twice': s => { s.claim_refs.push(s.claim_refs[0]); },
    'an origin that is not there': s => { s.claim_refs[1].derived_from = 'nowhere'; },
    'a statement that came out of a note that is not there': s => { s.statement_sources[0].record_id = 'nowhere'; },
    'a statement withheld for no reason': s => { s.claims.find(claim => claim.claim_id === ids.claim)!.statement = null; },
    'a reason that is not there': s => { s.withdrawals[0].reason_record_id = 'nowhere'; },
    'a source of a withdrawal that is not there': s => { s.withdrawal_sources[0].record_id = 'nowhere'; },
    'a source of no withdrawal': s => { s.withdrawal_sources[0].withdrawal_id = 'nowhere'; },
  };
  const dir = join(w.dir, 'remade');
  const make = (change: Parameters<typeof remade>[1]) => { rmSync(dir, {recursive: true, force: true}); cpSync(set, dir, {recursive: true}); remade(dir, change); };
  for (const [name, change] of Object.entries(wrong)) {
    make(change);
    const path = target(w);
    try { stopped(w, path, () => restore(w, path, dir), 'INVALID_BUNDLE', /^SET_SECTIONS_DISAGREE: /); } catch (error) { throw new Error(name, {cause: error}); }
  }
  // What the helper writes is a good copy when nothing is changed.
  make(() => {});
  const path = target(w);
  restore(w, path, dir);
  assert.deepEqual(contents(path), before);
});

// C3

const PHRASE = 'frase inventada única 7f3c91';

// The phrase in a note, in one derived from it, in its old version and in two claims that came out of it. All of it in
// force when the copy is made; `free` rests on the note and does not repeat it.
function told(store: Store) {
  const old = saved(store, 'old', `${PHRASE} versión vieja`);
  const source = replaced(store, 'source', old, 'outdated', PHRASE);
  const derived = saved(store, 'derived', `resumen: ${PHRASE}`);
  const [reason, kept] = [saved(store, 'reason', 'un motivo inventado'), saved(store, 'kept', 'otra nota inventada')];
  const refs = {threshold: 2, contradiction: [], support: [{record_id: source, group: 'g'}, {record_id: derived, derived_from: source}, {record_id: kept, group: 'h'}]};
  return {old, source, derived, reason, kept, same: claimed(store, 'same', PHRASE.toUpperCase(), refs),
    named: claimed(store, 'named', `se concluye que ${PHRASE}`, {statement_from: [derived]}), free: claimed(store, 'free', 'una conclusión libre', refs)};
}

function silent(w: Workspace, path: string, ids: ReturnType<typeof told>) {
  for (const name of readdirSync(w.dir)) {
    if (name.startsWith(path.slice(w.dir.length + 1))) assert.ok(!/7f3c91/i.test(readFileSync(join(w.dir, name), 'latin1')), name);
  }
  const back = w.open(path);
  for (const id of [ids.old, ids.source, ids.derived]) assert.equal((back.execute(scope, 'get', {record_id: id}) as {text: null}).text, null);
  assert.deepEqual(back.history(scope.namespace, ids.source).map(({state, text}) => [state, text]), [['withdrawn', null], ['withdrawn', null]]);
  for (const operation of ['search', 'find'] as const) {
    assert.deepEqual((back.execute(scope, operation, {query: '7f3c91', limit: 5}) as {hits: unknown[]}).hits, []);
  }
  const view = (claim_id: string, name = 'status') => back.execute(scope, 'claim_view', {claim_id, view: name}) as any;
  // It had two groups of support and is left with one.
  assert.deepEqual([view(ids.free).state, view(ids.free).support, view(ids.free).unknown_independence], ['stale', {count: 1, groups: ['h']}, []]);
  assert.deepEqual(view(ids.free, 'context').support.map((found: {record_id: string}) => found.record_id), [ids.kept]);
  for (const id of [ids.same, ids.named]) assert.ok(view(id).conclusion === undefined && view(id).conclusion_withheld !== undefined);
  // Nor does a copy of what came back hold it.
  const again = join(w.dir, 'again');
  exported(back, again);
  for (const name of readdirSync(again)) assert.ok(!/7f3c91/i.test(readFileSync(join(again, name), 'utf8')));
}

for (const [name, whole] of [['every note that went with it', true], ['only the note that was withdrawn', false]] as const) {
  test(`C3: what was withdrawn after the copy comes back in no section, with a ledger that names ${name}`, t => {
    const w = workspace(t);
    const store = w.open();
    const ids = told(store);
    const set = join(w.dir, 'set');
    exported(store, set);
    assert.ok(sectionsOf(set).history[0].text.includes(PHRASE) && sectionsOf(set).claims.some(claim => claim.statement === PHRASE.toUpperCase()));
    assert.equal((store.execute(scope, 'claim_view', {claim_id: ids.free, view: 'status'}) as {state: string}).state, 'current');
    let {watermark} = store.execute(scope, 'withdraw', {record_ids: [ids.source], reason_record_id: ids.reason, idempotency_key: 'w'}) as {watermark: string};
    store.close();
    const path = target(w);
    if (!whole) {
      // That of the note replaced before the copy stays: the copy was made knowing it.
      const [first, ...later] = lines(path + '.withdrawn');
      const line = later.find(entry => entry.id === ids.source)!;
      writeFileSync(path + '.withdrawn', [first, line].map(entry => JSON.stringify(entry) + '\n').join(''));
      watermark = `2:${sha(`${first.id}\n${line.id}\n`)}`;
    }
    const reply = restore(w, path, set, {}, watermark);
    assert.equal(reply.restored, 5);
    silent(w, path, ids);
    const db = new DatabaseSync(path, {readOnly: true});
    t.after(() => db.close());
    assert.deepEqual(db.prepare("SELECT id FROM departures WHERE how='withdrawn' ORDER BY id").all().map(row => row.id), [ids.old, ids.source, ids.derived].sort());
    // The ledger beside the new database names them all from now on.
    const named = new Set(lines(path + '.withdrawn').map(entry => entry.id));
    for (const id of [ids.old, ids.source, ids.derived]) assert.ok(named.has(id));
  });
}

test('C3: a note corrected after the copy does not come back as the one in force', t => {
  const w = workspace(t);
  const store = w.open();
  const [old, below] = [saved(store, 'old', 'texto inventado viejo'), saved(store, 'below', 'texto inventado derivado')];
  const claim = claimed(store, 'c', 'texto inventado viejo', {support: [{record_id: old, group: 'g'}, {record_id: below, derived_from: old}]});
  const set = join(w.dir, 'set');
  exported(store, set);
  replaced(store, 'new', old, 'wrong');
  const watermark = store.watermark(scope.namespace);
  store.close();
  // As the ledger names it, and also when it names only the correction and not what derives from the note.
  for (const only of [false, true]) {
    const path = target(w);
    if (only) writeFileSync(path + '.withdrawn', JSON.stringify(lines(path + '.withdrawn').find(entry => entry.id === old)) + '\n');
    restore(w, path, set, {}, only ? `1:${sha(old + '\n')}` : watermark);
    assert.ok(!readFileSync(path, 'latin1').includes('inventado'));
    const back = w.open(path);
    assert.deepEqual([old, below].map(id => back.note(scope, id).status), ['replaced', 'withdrawn']);
    const view = back.execute(scope, 'claim_view', {claim_id: claim, view: 'status'}) as any;
    assert.deepEqual([view.state, view.conclusion], ['abstain', undefined]);
  }
});

test('C3: without the ledger, or with one older than the watermark, nothing is restored', t => {
  const {w, ids, set} = copied(t);
  copyFileSync(w.db + '.withdrawn', w.db + '.old');
  const {watermark} = w.open().execute(scope, 'revoke', revocation('later', ids.kept)) as {watermark: string};
  const old = manifestOf(set).watermark;
  const none = target(w, null);
  stopped(w, none, () => restore(w, none, set, {}, watermark), 'UNAVAILABLE', /^WITHDRAWAL_LEDGER_MISSING: /);
  assert.equal(existsSync(none + '.withdrawn'), false);
  const stale = target(w, w.db + '.old');
  stopped(w, stale, () => restore(w, stale, set, {}, watermark), 'UNAVAILABLE', /^WITHDRAWAL_LEDGER_STALE: /);
  // One that does not reach the mark of the copy itself, whatever the person gives.
  const empty = target(w);
  writeFileSync(empty + '.withdrawn', '');
  stopped(w, empty, () => restore(w, empty, set, {}, `0:${sha('')}`), 'UNAVAILABLE', /^WITHDRAWAL_LEDGER_STALE: /);
  const path = target(w);
  stopped(w, path, () => restore(w, path, set, {}, 'x'), 'UNAVAILABLE', /^WITHDRAWAL_WATERMARK_INVALID: /);
  assert.ok(old !== watermark);
  restore(w, path, set, {}, watermark);
  assert.equal(w.open(path).note(scope, ids.kept).status, 'withdrawn');
});

// C4

test('C4: a withdrawn text under another identifier stops the restore, in a note, in the history and in a claim', t => {
  const w = workspace(t);
  const store = w.open();
  // The statement was there before the note: nothing ties them but the text.
  const claim = claimed(store, 'c', PHRASE, {});
  const gone = saved(store, 'gone', PHRASE);
  const twin = saved(store, 'twin', PHRASE.toUpperCase());
  const old = saved(store, 'old', `${PHRASE} `);
  replaced(store, 'new', old, 'wrong');
  const set = join(w.dir, 'set');
  exported(store, set);
  const {watermark} = store.execute(scope, 'revoke', revocation('r', gone)) as {watermark: string};
  store.close();
  const path = target(w);
  const error = stopped(w, path, () => restore(w, path, set, {}, watermark), 'WITHDRAWN_BEFORE', /--keep/) as WithdrawnBefore;
  assert.deepEqual([...error.recordIds].sort(), [claim, twin, old].sort());
  const partial = stopped(w, path, () => restore(w, path, set, {keep: [twin, old]}, watermark), 'WITHDRAWN_BEFORE') as WithdrawnBefore;
  assert.deepEqual(partial.recordIds, [claim]);
  // A damaged copy is said first: there is nothing to answer about it.
  const damaged = join(w.dir, 'damaged');
  cpSync(set, damaged, {recursive: true});
  rmSync(join(damaged, partFile(manifestOf(set).parts.length)));
  stopped(w, path, () => restore(w, path, damaged, {}, watermark), 'INVALID_BUNDLE', /^SET_PART_MISSING: /);

  const run = cli(w, ['restore-set', w.scope, path, ...[twin, old, claim].flatMap(id => ['--keep', id])], {directory: set}, {CORTEX_WITHDRAWAL_WATERMARK: watermark});
  assert.equal(run.status, 0, run.stderr);
  const back = w.open(path);
  assert.equal(back.note(scope, gone).text, null);
  assert.deepEqual(back.answers(scope.namespace).map(({record_id, withdrawn_id, operation, answer}) => [record_id, withdrawn_id, operation, answer].join()).sort(),
    [twin, old, claim].map(id => [id, gone, 'restore', 'kept'].join()).sort());
  // Without its key nothing can be compared, and nothing is restored; skipping the check is said by name, as in restore.
  const other = target(w);
  renameSync(w.key, w.key + '.away');
  stopped(w, other, () => restore(w, other, set, {keep: [twin, old, claim]}, watermark), 'UNAVAILABLE', /^WITHDRAWAL_KEY_MISSING: /);
  const skipped = cli(w, ['restore-set', w.scope, other, '--skip-withdrawal-check'], {directory: set}, {CORTEX_WITHDRAWAL_WATERMARK: watermark});
  assert.equal(skipped.status, 0, skipped.stderr);
  assert.equal(JSON.parse(skipped.stderr).warning, 'WITHDRAWAL_CHECK_SKIPPED');
  assert.equal(w.open(other).note(scope, gone).text, null);
});

// C5

// Counts what a restore asks of SQLite and kills its own process at the one it is told, before or after it is done. With
// so small a cache the pages go to the file long before the end, as they do with a big copy.
const CHILD = `
  import { DatabaseSync, StatementSync } from 'node:sqlite';
  const spec = JSON.parse(process.env.CORTEX_CUT_SPEC);
  const { Store } = await import(spec.store);
  let steps = 0;
  const step = () => {
    if (++steps !== spec.at) return;
    process.kill(process.pid, 'SIGKILL');
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5000);
  };
  for (const [prototype, name] of [[DatabaseSync.prototype, 'exec'], [StatementSync.prototype, 'run'], [StatementSync.prototype, 'get'], [StatementSync.prototype, 'all']]) {
    const real = prototype[name];
    prototype[name] = function (...args) {
      step();
      if (name === 'exec') args[0] = args[0].replace(/cache_size\\s*=\\s*-\\d+/, 'cache_size=-64');
      const value = real.apply(this, args);
      step();
      return value;
    };
  }
  const store = new Store(spec.database, false, undefined, undefined, {exclusive: true});
  store.execute(spec.scope, 'restore-set', {directory: spec.directory});
  const total = steps;
  store.close();
  console.log(total);
`;

test('C5: a restore killed at any moment leaves the target empty or complete, and the same command ends the work', {timeout: HANG_MS}, async t => {
  const w = workspace(t);
  const store = w.open();
  fill(store, 300, i => `nota inventada ${i} ${'relleno '.repeat(200)}`);
  scene(store, w);
  const set = join(w.dir, 'set');
  exported(store, set);
  store.close();
  const list = contents(w.db);
  const {watermark} = manifestOf(set);
  const run = (path: string, at: number) => new Promise<{signal: string | null; out: string}>(done => {
    const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', '--experimental-strip-types', '--input-type=module', '-e', CHILD],
      {stdio: ['ignore', 'pipe', 'inherit'], env: {...process.env, CORTEX_WITHDRAWAL_WATERMARK: watermark,
        CORTEX_CUT_SPEC: JSON.stringify({store: STORE, database: path, scope, directory: set, at})}});
    let out = '';
    child.stdout.on('data', chunk => { out += chunk; });
    child.once('close', (_, signal) => done({signal, out}));
  });
  const whole = target(w);
  const total = Number((await run(whole, 0)).out);
  assert.ok(total > 1000, String(total));
  assert.deepEqual(contents(whole), list);

  const moments = [...Array.from({length: 20}, () => 1 + Math.floor(Math.random() * total)), ...[0, 1, 2, 3].map(back => total - back)];
  const seen = {empty: 0, complete: 0, spilled: 0};
  const cut = async (at: number) => {
    const path = target(w);
    assert.equal((await run(path, at)).signal, 'SIGKILL', `moment ${at} of ${total}`);
    // Part of it was in the file already: it is the journal beside it that takes it back.
    if (existsSync(path + '-journal') && readFileSync(path).includes('relleno')) seen.spilled++;
    const {records} = count(path);
    if (records === 0) {
      seen.empty++;
      assert.deepEqual(count(path), EMPTY);
      restore(w, path, set);
    } else {
      seen.complete++;
      refused(() => restore(w, path, set), 'TARGET_NOT_EMPTY');
    }
    assert.deepEqual(contents(path), list, `moment ${at} of ${total}`);
    const back = w.open(path);
    assert.equal((back.execute(scope, 'search', {query: 'nota inventada 299', limit: 5}) as {hits: unknown[]}).hits.length, 1);
    back.close();
  };
  // A few at a time.
  await Promise.all([0, 1, 2, 3].map(async lane => { for (let i = lane; i < moments.length; i += 4) await cut(moments[i]); }));
  assert.ok(seen.empty > 0 && seen.complete > 0 && seen.spilled > 0, JSON.stringify(seen));
});

// C7

const spawnShell = (w: Workspace, script: string) => spawnSync('bash', ['-euo', 'pipefail', '-c', script], {encoding: 'utf8', timeout: HANG_MS,
  cwd: fileURLToPath(new URL('..', import.meta.url)), env: {...process.env, HOME: w.dir, CORTEX_STATE_DIR: w.state}});

test('C7: restore goes on refusing a part and a manifest, and the refusal of export names restore-set', t => {
  const {w, set} = copied(t);
  const path = target(w);
  for (const name of readdirSync(set)) {
    const run = cli(w, ['restore', w.scope, path], JSON.parse(readFileSync(join(set, name), 'utf8')), {CORTEX_WITHDRAWAL_WATERMARK: manifestOf(set).watermark});
    assert.deepEqual([run.status, JSON.parse(run.stderr).error], [1, 'INVALID_BUNDLE'], name);
  }
  assert.deepEqual(count(path), EMPTY);
  const store = w.open();
  fill(store, 4100);
  // A memory with a scope is refused by export before its size is looked at (SC-036): here it is the size that is asked.
  const unscoped = new DatabaseSync(w.db);
  unscoped.exec('DELETE FROM note_validity');
  unscoped.close();
  const {detail} = refused(() => store.execute(scope, 'export', {}), 'LIMIT_EXCEEDED');
  assert.match(detail!, /restore-set/);
  assert.doesNotMatch(detail!, /cannot restore/);
});

test('C7: the guide works as written, and says what a copy lacks and what an old one keeps', t => {
  const guide = read('docs/guides/backup-sets.md');
  for (const command of ['export-set', 'check-set', 'restore-set']) assert.match(guide, new RegExp(`npm run --silent cortex -- ${command} `), command);
  for (const said of [/CORTEX_WITHDRAWAL_WATERMARK/, /\.withdrawn/, /withdrawal\.key/, /--keep/, /not in a copy/i, /older copy keeps/i, /TARGET_NOT_EMPTY/]) assert.match(guide, said);
  // Its commands, one after another, in a home of their own.
  const w = workspace(t);
  const blocks = [...guide.matchAll(/```sh\n([\s\S]*?)```/g)].map(found => found[1]).join('\n');
  const run = spawnShell(w, blocks);
  assert.equal(run.status, 0, run.stderr + run.stdout);
  assert.match(run.stdout, /"complete":true/);
  assert.match(run.stdout, /"restored":2/);
  assert.match(run.stdout, /The lighthouse demo lamp is changed every spring/);
  assert.doesNotMatch(run.stdout, /The demo door code is 0000/);
});
