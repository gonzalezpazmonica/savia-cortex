import { HANG_MS } from './support/hang.ts';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test, type TestContext } from 'node:test';
import { Store } from '../src/store.ts';
import { NODE_FLAGS, proposalsFixture, revokeInput, root } from './support/proposals.ts';

// SC-007 annex A7: a note that is only in force while another one is. All data is invented.
type Dict = Record<string, any>;
const scope = {principal: 'fixture', namespace: 'alpha'};
const foreign = {principal: 'fixture', namespace: 'beta'};
const FORM = 'Los viernes se rellena el impreso R-7\ncon tinta azul  y sin prisa';
const CHANNEL = 'Los envíos van por el canal Tilo';
const SENTENCE = 'El impreso inventado sigue haciendo falta';

let counter = 0;
const key = () => `k-${++counter}`;

function world(t: TestContext, options: Dict = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'cortex-depends-'));
  const path = join(dir, 'store.db');
  const store = new Store(path, false, undefined, undefined, options);
  t.after(() => { store.close(); rmSync(dir, {recursive: true, force: true}); });
  const run = (op: string, input: Dict, at = scope) => store.execute(at, op as never, input) as Dict;
  const note = (text: string, extra: Dict = {}, at = scope) => run('observe', {idempotency_key: key(),
    source_ref: `synthetic:${counter}`, observed_at: '2026-12-20T10:00:00.000Z', text, ...extra}, at).record_id as string;
  const revoke = (record_id: string, at = scope) =>
    run('revoke', {record_id, expected_version: 1, reason: 'invented', idempotency_key: key()}, at);
  const correct = (id: string, text: string) => store.acceptProposal(scope, key(), {operation: 'correct', record_id: id,
    expected_version: 1, text, change_reason: 'invented', provenance: {source_ref: 'synthetic:new', observed_at: '2026-12-21T10:00:00Z'}},
  () => {}).record_id;
  const claim = (spec: Dict) => run('claim_add', {idempotency_key: key(), statement: SENTENCE, ...spec}).claim_id as string;
  const change = async (verb: string, input: Dict, at = scope) =>
    (await import('../src/dependencies_cli.ts')).depends(path, at, verb as never, input) as Dict;
  const link = (dependent_id: string, condition_id: string, group?: string, at = scope) =>
    change('add', {dependent_id, condition_id, ...(group === undefined ? {} : {group})}, at);
  const unlink = (dependent_id: string, condition_id: string) => change('remove', {dependent_id, condition_id});
  const list = (id: string, at = scope) => change('list', {id}, at);
  const read = (...steps: Dict[]) => (store.reader(scope).batch({schema_version: 1, steps}) as Dict).steps as Dict[];
  const one = (id: string) => read({op: 'get', record_ids: [id]})[0].records[0] as Dict;
  // The notes that every read gives as current.
  const current = (word: string) => {
    const input = {query: word, limit: 50};
    const ids = [run('search', input).hits, run('find', input).hits,
      ...read({op: 'search', ...input}, {op: 'find', ...input}).map(step => step.hits)].map(hits => hits.map((hit: Dict) => hit.record_id).sort());
    for (const other of ids) assert.deepEqual(other, ids[0]);
    const listed = read({op: 'list', limit: 100, text: true})[0];
    assert.equal(listed.total, listed.records.length);
    for (const id of ids[0]) assert.ok(listed.records.some((row: Dict) => row.record_id === id), id);
    return {found: ids[0] as string[], listed: listed.records.map((row: Dict) => row.record_id) as string[]};
  };
  const row = (id: string) => sql(path, 'SELECT rowid AS at, * FROM records WHERE id=?', id)[0];
  return {dir, path, store, run, note, revoke, correct, claim, link, unlink, list, read, one, current, row};
}

function sql(path: string, query: string, ...bind: string[]) {
  const db = new DatabaseSync(path, {readOnly: true});
  try { return db.prepare(query).all(...bind) as Dict[]; } finally { db.close(); }
}

const inForce = (w: ReturnType<typeof world>, id: string) => {
  const status = w.one(id).status;
  assert.ok(status === 'current' || status === 'condition_not_met', status);
  assert.equal(w.read({op: 'list', limit: 100})[0].records.some((row: Dict) => row.record_id === id), status === 'current');
  return status === 'current';
};

// ── C1 ─────────────────────────────────────────────────────────────────────

test('C1: a link is kept in a table of its own that holds no text', async t => {
  const w = world(t);
  const [form, channel] = [w.note(FORM), w.note(CHANNEL)];
  await w.link(form, channel, 'channel');
  assert.deepEqual(sql(w.path, "SELECT name FROM pragma_table_info('dependencies')").map(row => row.name),
    ['namespace', 'dependent_id', 'condition_id', 'condition_version', 'group_id', 'recorded_at']);
  const [row] = sql(w.path, 'SELECT * FROM dependencies');
  assert.deepEqual({...row, recorded_at: null}, {namespace: 'alpha', dependent_id: form, condition_id: channel,
    condition_version: 1, group_id: 'channel', recorded_at: null});
  assert.equal(sql(w.path, 'SELECT * FROM claim_refs').length + sql(w.path, 'SELECT * FROM statement_sources').length, 0);
  // A group is a name, not a place for a sentence.
  for (const group of [CHANNEL, '', 'a b', 'x'.repeat(65), 'unknown']) await assert.rejects(w.link(form, channel, group), {code: 'INVALID_INPUT'});
  const db = new DatabaseSync(w.path);
  t.after(() => db.close());
  assert.throws(() => db.exec(`UPDATE dependencies SET group_id='${CHANNEL}'`), /constraint/i);
});

test('C1: itself, a circle, what was withdrawn or corrected and what is not there are refused, and nothing is written', async t => {
  const w = world(t);
  const [a, b, c, gone, old, other] = [w.note('a'), w.note('b'), w.note('c'), w.note('retirada'), w.note('vieja'), w.note('de otro', {}, foreign)];
  w.revoke(gone);
  w.correct(old, 'nueva');
  await w.link(a, b);
  await w.link(b, c);
  const before = sql(w.path, 'SELECT * FROM dependencies');
  await assert.rejects(w.link(a, a), {code: 'INVALID_INPUT', detail: /^SELF/});
  await assert.rejects(w.link(c, a), {code: 'INVALID_INPUT', detail: /^CIRCLE/});
  await assert.rejects(w.link(a, gone), {code: 'ALREADY_REVOKED'});
  await assert.rejects(w.link(gone, a), {code: 'ALREADY_REVOKED'});
  await assert.rejects(w.link(a, old), {code: 'STALE_VERSION'});
  const said = async (use: Promise<unknown>, id: string) => {
    const error = await use.then(() => assert.fail('not refused'), found => found as Dict);
    assert.equal(error.code, 'NOT_FOUND');
    return JSON.stringify([error.code, error.detail, error.message]).replaceAll(id, 'ID');
  };
  assert.equal(await said(w.link(a, other), other), await said(w.link(a, 'nobody'), 'nobody'));
  assert.equal(await said(w.link(other, a), other), await said(w.link('nobody', a), 'nobody'));
  assert.equal(await said(w.list(other), other), await said(w.list('nobody'), 'nobody'));
  // A circle that goes through a claim.
  const id = w.claim({support: [{record_id: c, group: 'g'}]});
  await assert.rejects(w.link(c, id), {code: 'INVALID_INPUT', detail: /^CIRCLE/});
  assert.deepEqual(sql(w.path, 'SELECT * FROM dependencies'), before);
});

test('C1: derived_from does what it did, and wins when both relations meet', async t => {
  const w = world(t);
  const [origin, copy, alone, base] = [w.note('origen amapola'), w.note('copia amapola'), w.note('otra amapola'), w.note('base')];
  w.claim({support: [{record_id: origin, group: 'g'}, {record_id: copy, derived_from: origin}]});
  await w.link(copy, origin);
  await w.link(alone, origin);
  await w.link(origin, base);
  // A condition that is not met retires nothing.
  w.revoke(base);
  assert.equal(w.one(origin).status, 'condition_not_met');
  assert.equal(w.row(copy).version, 1);
  const reply = w.revoke(origin);
  assert.deepEqual([w.row(copy).version, w.row(copy).text, w.row(alone).version], [2, null, 1]);
  assert.equal(w.one(copy).status, 'withdrawn');
  assert.ok(!JSON.stringify(reply.rested_on_it).includes(copy));
});

// ── C2 ─────────────────────────────────────────────────────────────────────

test('C2: when its condition falls a note keeps its text and no read gives it as current', async t => {
  const w = world(t);
  const [form, channel, free] = [w.note(FORM), w.note(CHANNEL), w.note('El impreso R-9 no pide nada')];
  await w.link(form, channel);
  assert.deepEqual(w.current('impreso').found, [form, free].sort());
  const before = w.row(form);
  w.revoke(channel);
  assert.deepEqual(w.current('impreso'), {found: [free], listed: [free]});
  assert.deepEqual(w.row(form), before);
  const said = w.one(form);
  assert.equal(said.status, 'condition_not_met');
  assert.equal(said.text, FORM);
  assert.deepEqual(said.conditions_not_met, [{condition_id: channel, group: null, reason: 'withdrawn'}]);
  assert.equal(w.store.note(scope, form).status, 'condition_not_met');
  // A reader that cannot write, which is what the MCP server has.
  const reader = new Store(w.path, true);
  t.after(() => reader.close());
  assert.deepEqual((reader.execute(scope, 'find', {query: 'impreso', limit: 5}) as Dict).hits.map((hit: Dict) => hit.record_id), [free]);
  assert.deepEqual((reader.execute(scope, 'search', {query: 'impreso', limit: 5}) as Dict).hits.map((hit: Dict) => hit.record_id), [free]);
});

test('C2: a note out of force does not help another of its document over the relevance floor', async t => {
  const w = world(t);
  const channel = w.note(CHANNEL);
  const half = w.note('almendra bellota', {source_ref: 'doc:x'});
  const rest = w.note('castaña dátil', {source_ref: 'doc:x'});
  const find = () => (w.run('find', {query: 'almendra bellota castaña dátil espelta fresno grosella', limit: 9}).hits as Dict[]).map(hit => hit.record_id).sort();
  await w.link(rest, channel);
  assert.deepEqual(find(), [half, rest].sort());
  w.revoke(channel);
  assert.deepEqual(find(), []);
});

test('C2: a claim whose condition falls does not give its conclusion', async t => {
  const w = world(t);
  const [source, channel] = [w.note('medida inventada'), w.note(CHANNEL)];
  const id = w.claim({support: [{record_id: source, group: 'g'}]});
  await w.link(id, channel);
  assert.equal(w.run('claim_view', {claim_id: id, view: 'status'}).conclusion, SENTENCE);
  w.revoke(channel);
  const reads = w.store.reader(scope) as unknown as {explain: (input: Dict) => Dict; claims: (input: Dict) => Dict};
  const said = reads.explain({claim_id: id});
  assert.deepEqual([said.state, said.statement], ['condition_not_met', null]);
  assert.deepEqual(said.conditions_not_met, [{condition_id: channel, group: null, reason: 'withdrawn'}]);
  assert.deepEqual([reads.claims({}).claims[0].state, reads.claims({}).claims[0].statement], ['condition_not_met', null]);
  for (const view of ['status', 'context', 'explanation', 'citations']) {
    const seen = w.run('claim_view', {claim_id: id, view});
    assert.equal(seen.state, 'condition_not_met', view);
    assert.ok(!JSON.stringify(seen).includes(SENTENCE), view);
  }
});

test('C2: a source out of force supports no claim, and its text is not given as support', async t => {
  const w = world(t);
  const [form, channel] = [w.note(FORM), w.note(CHANNEL)];
  const id = w.claim({support: [{record_id: form, group: 'g'}]});
  await w.link(form, channel);
  w.revoke(channel);
  assert.equal(w.run('claim_view', {claim_id: id, view: 'status'}).state, 'abstain');
  assert.ok(!JSON.stringify(w.run('claim_view', {claim_id: id, view: 'context'})).includes('impreso R-7'));
  await w.unlink(form, channel);
  assert.equal(w.run('claim_view', {claim_id: id, view: 'status'}).conclusion, SENTENCE);
});

// ── C3 ─────────────────────────────────────────────────────────────────────

test('C3: a corrected condition is not met until the note is linked with the new version', async t => {
  const w = world(t);
  const [form, channel] = [w.note(FORM), w.note(CHANNEL)];
  await w.link(form, channel, 'channel');
  const before = w.row(form);
  const next = w.correct(channel, 'Los envíos van por el canal Tilo, de 9 a 12');
  assert.deepEqual(w.one(form).conditions_not_met, [{condition_id: channel, group: 'channel', reason: 'replaced'}]);
  const listed = (await w.list(form)).depends.conditions;
  assert.deepEqual([listed[0].reason, listed[0].current], ['replaced', next]);
  const reply = await w.link(form, next);
  assert.deepEqual(reply.relinked, [channel]);
  assert.deepEqual((await w.list(form)).depends.conditions.map((c: Dict) => [c.condition_id, c.group, c.reason]), [[next, 'channel', null]]);
  assert.equal(inForce(w, form), true);
  assert.deepEqual(w.row(form), before);
});

test('C3: chains are followed, up to a written limit, and past it the note is not accredited', async t => {
  const {MAX_CHAIN} = await import('../src/dependencies.ts');
  const w = world(t);
  const ids = Array.from({length: MAX_CHAIN + 3}, (_, i) => w.note(`eslabón ${i}`));
  for (let i = 1; i < ids.length; i++) await w.link(ids[i], ids[i - 1]);
  assert.deepEqual(ids.map(id => inForce(w, id)), ids.map((_, i) => i <= MAX_CHAIN));
  assert.deepEqual(w.one(ids[MAX_CHAIN + 1]).conditions_not_met, [{condition_id: ids[MAX_CHAIN], group: null, reason: 'not_accredited'}]);
  assert.deepEqual(w.one(ids[MAX_CHAIN + 2]).conditions_not_met, [{condition_id: ids[MAX_CHAIN + 1], group: null, reason: 'condition_not_met'}]);
  w.revoke(ids[0]);
  assert.deepEqual(ids.slice(1).map(id => inForce(w, id)), ids.slice(1).map(() => false));
  await w.unlink(ids[1], ids[0]);
  assert.equal(inForce(w, ids[MAX_CHAIN + 1]), true);
});

test('C3: a claim is a condition, and falls when it is no longer a conclusion', async t => {
  const w = world(t);
  const [form, first, second] = [w.note(FORM), w.note('medida uno'), w.note('medida dos')];
  const id = w.claim({threshold: 2, support: [{record_id: first, group: 'a'}, {record_id: second, group: 'b'}]});
  await w.link(form, id);
  assert.equal(inForce(w, form), true);
  const reply = w.revoke(second);
  assert.deepEqual(reply.rested_on_it.record_ids, [form]);
  assert.deepEqual(w.one(form).conditions_not_met, [{condition_id: id, group: null, reason: 'condition_not_met'}]);
});

test('C3: a claim falls as a condition when its source is out of force, and explain does not list that source', async t => {
  const w = world(t);
  const [form, source, base] = [w.note(FORM), w.note('medida inventada'), w.note('base')];
  const id = w.claim({support: [{record_id: source, group: 'g'}]});
  await w.link(form, id);
  await w.link(source, base);
  assert.equal(inForce(w, form), true);
  assert.deepEqual(w.revoke(base).rested_on_it.record_ids.toSorted(), [form, source].sort());
  assert.equal(inForce(w, form), false);
  const reads = w.store.reader(scope) as unknown as {explain: (input: Dict) => Dict; claims: (input: Dict) => Dict};
  const said = reads.explain({claim_id: id});
  assert.deepEqual([said.state, said.statement, said.support_groups, said.support], ['abstain', null, 0, []]);
  assert.equal(reads.claims({record_id: source}).total, 0);
});

test('C3: while a claim waits to be recomputed it accredits nothing, and the reply counts what is left at the end', async t => {
  let cut = true;
  const w = world(t, {afterWithdrawalRecorded: () => { if (cut) throw new Error('cut'); }});
  const [form, one, two, reason] = [w.note(FORM), w.note('medida uno'), w.note('medida dos'), w.note('motivo')];
  const id = w.claim({support: [{record_id: one, group: 'a'}, {record_id: two, group: 'b'}]});
  await w.link(form, id);
  const input = {record_ids: [one], reason_record_id: reason, idempotency_key: 'w'};
  assert.throws(() => w.run('withdraw', input), /cut/);
  assert.equal(inForce(w, form), false);
  cut = false;
  assert.deepEqual(w.run('withdraw', input).rested_on_it.record_ids, []);
  assert.equal(inForce(w, form), true);
});

test('C4: a corrected note keeps its alternatives as they were', async t => {
  const w = world(t);
  const [form, one, two] = [w.note(FORM), w.note('canal uno'), w.note('canal dos')];
  await w.link(form, one, 'one');
  await w.link(form, two, 'two');
  const next = w.correct(form, 'El impreso R-8');
  w.revoke(one);
  assert.equal(inForce(w, next), true);
});

test('C3: links that go in a circle in the file accredit nothing', async t => {
  const w = world(t);
  const [a, b, c] = [w.note('a'), w.note('b'), w.note('c')];
  await w.link(a, b);
  await w.link(c, a, 'one');
  await w.link(c, w.note('d'), 'two');
  const db = new DatabaseSync(w.path);
  db.prepare("INSERT INTO dependencies VALUES('alpha',?,?,1,NULL,'2026-12-20T10:00:00.000Z')").run(b, a);
  db.close();
  assert.deepEqual([a, b, c].map(id => inForce(w, id)), [false, false, true]);
});

test('C3: a corrected note keeps what it rested on, and one that takes in its condition does not wait for it', async t => {
  const w = world(t);
  const [form, channel] = [w.note(FORM), w.note(CHANNEL)];
  await w.link(form, channel);
  const next = w.correct(form, 'Los viernes se rellena el impreso R-8');
  assert.equal(inForce(w, next), true);
  w.revoke(channel);
  assert.equal(inForce(w, next), false);

  const [other, tilo] = [w.note('El impreso R-5 va con Tila'), w.note('Se usa el canal Tila')];
  await w.link(other, tilo);
  const merged = w.store.acceptProposal(scope, key(), {operation: 'correct', text: 'Se usa el canal Tila y el impreso R-5', change_reason: 'invented',
    replaces: [other, tilo].map(record_id => ({record_id, expected_version: 1})), provenance: {source_ref: 's', observed_at: '2026-12-21T10:00:00Z'}}, () => {}).record_id;
  assert.equal(inForce(w, merged), true);

  // Alternatives of two notes that become one are not alternatives of each other.
  const [p, q, x, y] = ['p', 'q', 'x', 'y'].map(name => w.note(`nota ${name}`));
  await w.link(p, x, 'gx');
  await w.link(q, y, 'gy');
  const both = w.store.acceptProposal(scope, key(), {operation: 'correct', text: 'nota p y q', change_reason: 'invented',
    replaces: [p, q].map(record_id => ({record_id, expected_version: 1})), provenance: {source_ref: 's', observed_at: '2026-12-21T10:00:00Z'}}, () => {}).record_id;
  assert.equal(inForce(w, both), true);
  w.revoke(x);
  assert.equal(inForce(w, both), false);
});

// ── C4 ─────────────────────────────────────────────────────────────────────

test('C4: an alternative counts only when it is known to be independent of the one that fell', async t => {
  const w = world(t);
  const outcome = async (groups: Array<string | undefined>) => {
    const [form, one, two] = [w.note(`impreso ${key()}`), w.note(`canal ${key()}`), w.note(`canal ${key()}`)];
    await w.link(form, one, groups[0]);
    await w.link(form, two, groups[1]);
    assert.equal(inForce(w, form), true);
    w.revoke(one);
    const half = inForce(w, form);
    w.revoke(two);
    assert.equal(inForce(w, form), false);
    return half;
  };
  assert.equal(await outcome(['tilo', 'fresno']), true, 'independent');
  assert.equal(await outcome(['tilo', 'tilo']), false, 'of one origin');
  assert.equal(await outcome([undefined, undefined]), false, 'not stated');
  assert.equal(await outcome(['tilo', undefined]), false, 'stated for one only');
  assert.equal(await outcome([undefined, 'tilo']), false, 'stated for one only');
});

test('C4: a copy is not independent of its origin, whatever group it was given', async t => {
  const w = world(t);
  const [form, origin, copy, base] = [w.note(FORM), w.note('origen'), w.note('copia'), w.note('base')];
  w.claim({support: [{record_id: origin, group: 'g'}, {record_id: copy, derived_from: origin}]});
  await w.link(origin, base);
  await w.link(form, origin, 'one');
  await w.link(form, copy, 'two');
  assert.equal(inForce(w, form), true);
  w.revoke(base);
  assert.equal(inForce(w, copy), true);
  assert.equal(inForce(w, form), false);
});

// Two alternatives, the first of which falls. `kept` says whether the other one, still met, is enough.
async function alternatives(w: ReturnType<typeof world>, one: string, two: string, fall: () => Dict | string) {
  const form = w.note(`impreso ${key()}`);
  await w.link(form, one, 'uno');
  await w.link(form, two, 'dos');
  assert.equal(inForce(w, form), true);
  const reply = fall();
  const listed = (await w.list(form)).depends.conditions as Dict[];
  assert.deepEqual(listed.map(item => item.reason === null), [false, true], 'only the first one fell');
  const kept = inForce(w, form);
  if (typeof reply !== 'string') assert.deepEqual(reply.rested_on_it.record_ids.filter((id: string) => id === form), kept ? [] : [form]);
  assert.equal(w.current('impreso').found.includes(form), kept);
  return kept;
}

test('C4: two notes that a claim holds in one group of origin are one alternative, whatever the links call them', async t => {
  const w = world(t);
  const [one, two, far] = [w.note('canal uno'), w.note('canal dos'), w.note('canal lejano')];
  w.claim({support: [{record_id: one, group: 'boletin'}, {record_id: two, group: 'boletin'}, {record_id: far, group: 'registro'}]});
  assert.equal(await alternatives(w, one, two, () => w.revoke(one)), false);
  const other = w.note('canal otro');
  w.claim({support: [{record_id: other, group: 'taller'}]});
  assert.equal(await alternatives(w, other, far, () => w.revoke(other)), true, 'of two groups');
});

test('C4: the group of origin also counts when two claims state it, and when a copy has it from its origin', async t => {
  const w = world(t);
  const [one, two] = [w.note('canal uno'), w.note('canal dos')];
  w.claim({support: [{record_id: one, group: 'boletin'}]});
  w.claim({contradiction: [{record_id: two, group: 'boletin'}]});
  assert.equal(await alternatives(w, one, two, () => w.revoke(one)), false);

  const [origin, copy, third] = [w.note('origen'), w.note('copia'), w.note('canal tres')];
  w.claim({support: [{record_id: origin, group: 'hoja'}, {record_id: copy, derived_from: origin}, {record_id: third, group: 'hoja'}]});
  assert.equal(await alternatives(w, copy, third, () => w.revoke(copy)), false);
});

test('C4: claims that share a source, its group or the note of their sentence are one alternative', async t => {
  const w = world(t);
  const [n1, n2, n3, n4, n5, n6] = [1, 2, 3, 4, 5, 6].map(i => w.note(`medida ${i}`));
  const two = (a: string, b: string, extra: Dict = {}) =>
    w.claim({threshold: 2, support: [{record_id: a, group: `g-${a}`}, {record_id: b, group: `g-${b}`}], ...extra});
  const single = (id: string, extra: Dict = {}) => w.claim({support: [{record_id: id, group: `g-${id}`}], ...extra});
  assert.equal(await alternatives(w, two(n1, n2), single(n1), () => w.revoke(n2)), false, 'a source');
  // A claim and the very note it rests on.
  assert.equal(await alternatives(w, two(n1, n3), n1, () => w.revoke(n3)), false, 'its source');
  assert.equal(await alternatives(w, two(n1, n4, {statement_from: [n5]}), single(n6, {statement_from: [n5]}), () => w.revoke(n4)), false, 'the sentence');
  const [n7, n8, n9] = [7, 8, 9].map(i => w.note(`medida ${i}`));
  const grouped = w.claim({threshold: 2, support: [{record_id: n7, group: 'boletin'}, {record_id: n8, group: 'otro'}]});
  assert.equal(await alternatives(w, grouped, w.claim({support: [{record_id: n9, group: 'boletin'}]}), () => w.revoke(n8)), false, 'the group of a source');
  // What only contradicts a claim is not what it rests on.
  const [a, b, c, against] = ['a', 'b', 'c', 'en contra'].map(name => w.note(`medida ${name}`));
  const contradiction = [{record_id: against}];
  assert.equal(await alternatives(w, two(a, b, {contradiction}), single(c, {contradiction}), () => w.revoke(b)), true, 'nothing shared');
});

test('C4: a corrected note keeps its origin, by derivation and by group', async t => {
  const w = world(t);
  const [origin, copy] = [w.note('origen'), w.note('copia')];
  w.claim({support: [{record_id: origin, group: 'g'}, {record_id: copy, derived_from: origin}]});
  const next = w.correct(w.correct(copy, 'copia corregida'), 'copia corregida otra vez');
  assert.equal(await alternatives(w, next, origin, () => w.revoke(next)), false);

  const [one, two] = [w.note('canal uno'), w.note('canal dos')];
  w.claim({support: [{record_id: one, group: 'boletin'}, {record_id: two, group: 'boletin'}]});
  const fixed = w.correct(one, 'canal uno, corregido');
  assert.equal(await alternatives(w, fixed, two, () => w.correct(fixed, 'canal uno, otra vez')), false);
});

// ── C5 ─────────────────────────────────────────────────────────────────────

test('C5: withdrawing says which notes are no longer current, and a repeat says the same', async t => {
  const w = world(t);
  const [channel, form, second, already, other] = [w.note(CHANNEL), w.note(FORM), w.note('segunda'), w.note('ya caída'), w.note('otra')];
  await w.link(form, channel);
  await w.link(second, form);
  await w.link(already, channel);
  await w.link(already, other);
  w.revoke(other);
  const input = {record_id: channel, expected_version: 1, reason: 'invented', idempotency_key: 'same'};
  const reply = w.run('revoke', input);
  assert.deepEqual({...reply.rested_on_it, record_ids: reply.rested_on_it.record_ids.toSorted()},
    {declared: 2, no_longer_current: 2, record_ids: [form, second].sort(), claim_ids: []});
  assert.deepEqual(w.run('revoke', input), reply);
  assert.doesNotMatch(JSON.stringify(reply), /impreso|Tilo|segunda|withdraw them|revoke/);
});

test('C5: correcting a note that was not in force does not count its new version as one more that falls', async t => {
  const w = world(t);
  const [form, channel] = [w.note(FORM), w.note(CHANNEL)];
  await w.link(form, channel);
  w.revoke(channel);
  const said = w.store.acceptProposal(scope, key(), {operation: 'correct', record_id: form, expected_version: 1, text: 'El impreso R-8',
    change_reason: 'invented', provenance: {source_ref: 's', observed_at: '2026-12-21T10:00:00Z'}}, () => {}) as Dict;
  assert.equal(inForce(w, said.record_id), false);
  assert.deepEqual(said.rested_on_it.record_ids, []);
});

test('C5: without links it says that nobody declared one, not that nothing rested on it', t => {
  const w = world(t);
  const reply = w.revoke(w.note(CHANNEL)).rested_on_it;
  assert.deepEqual({...reply, detail: null}, {declared: 0, no_longer_current: 0, record_ids: [], claim_ids: [], detail: null});
  assert.match(reply.detail, /^NONE_DECLARED: nobody declared/);
  assert.match(reply.detail, /does not (say|mean)/);
});

test('C5: a link to a version before a correction is a declared one, and depends list says that it waits', async t => {
  const f = proposalsFixture(t);
  const {depends} = await import('../src/dependencies_cli.ts');
  const [channel, form] = [f.seed('c', CHANNEL), f.seed('f', FORM)];
  await depends(f.database, scope, 'add', {dependent_id: form, condition_id: channel});
  const store = new Store(f.database);
  t.after(() => store.close());
  const next = store.acceptProposal(scope, key(), {operation: 'correct', record_id: channel, expected_version: 1, text: 'Los envíos van por Tilo',
    change_reason: 'invented', provenance: {source_ref: 's', observed_at: '2026-12-21T10:00:00Z'}}, () => {}).record_id;
  const listed = (await depends(f.database, scope, 'list', {id: next})).depends as Dict;
  assert.deepEqual([listed.dependents, listed.waiting], [[], [{id: form, kind: 'note', group: null, condition_id: channel}]]);
  assert.match(listed.detail, /^LINKED_TO_EARLIER_VERSION/);
  const dir = mkdtempSync(join(tmpdir(), 'cortex-depends-'));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  writeFileSync(join(dir, 'scope.json'), JSON.stringify(scope));
  const shown = spawnSync(process.execPath, [...NODE_FLAGS, 'src/cli.ts', 'depends', 'list', join(dir, 'scope.json'), f.database, next],
    {cwd: root, encoding: 'utf8', env: process.env});
  assert.equal(shown.status, 0, shown.stderr);
  assert.doesNotMatch(shown.stdout, /Nadie declaró/);
  assert.ok(shown.stdout.includes(`- nota ${form}: enlazada con ${channel}`), shown.stdout);
  const p = f.propose('revoke', revokeInput(next)) as Dict;
  const run = f.cli('accept', [p.proposal_id, '--hash', p.payload_hash]);
  assert.equal(run.status, 0, run.stderr);
  assert.doesNotMatch(run.stdout, /Nadie declaró/);
  assert.match(run.stdout, /Ningún recuerdo deja por ello de presentarse como vigente/);
  const {rested_on_it} = JSON.parse(f.cli('accept', [p.proposal_id, '--hash', p.payload_hash, '--json']).stdout);
  assert.deepEqual(rested_on_it, {declared: 1, no_longer_current: 0, record_ids: [], claim_ids: []});
});

test('C5: a yes in the terminal to a withdrawal says it too', async t => {
  const f = proposalsFixture(t);
  const [channel, form] = [f.seed('c', CHANNEL), f.seed('f', FORM)];
  const {depends} = await import('../src/dependencies_cli.ts');
  await depends(f.database, scope, 'add', {dependent_id: form, condition_id: channel});
  const p = f.propose('revoke', revokeInput(channel)) as Dict;
  const run = f.cli('accept', [p.proposal_id, '--hash', p.payload_hash]);
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /1 recuerdo deja de presentarse como vigente/);
  assert.ok(run.stdout.includes(form));
  assert.doesNotMatch(run.stdout, /impreso|ret[ií]ral/i);
  const again = JSON.parse(f.cli('accept', [p.proposal_id, '--hash', p.payload_hash, '--json']).stdout);
  assert.deepEqual(again.rested_on_it.record_ids, [form]);
  // The history of the note does not call it current, nor withdrawn.
  assert.match(f.cli('history', [form, '--with-text']).stdout, /guardado, pero su condición no se cumple[\s\S]*impreso R-7/);
});

test('C5: cortex depends add, remove and list, for a person and in JSON, also for a withdrawn condition', async t => {
  const w = world(t);
  const [form, channel, alone] = [w.note(FORM), w.note(CHANNEL), w.note('suelta')];
  const file = join(w.dir, 'scope.json');
  writeFileSync(file, JSON.stringify(scope));
  const cli = (verb: string, ...rest: string[]) => spawnSync(process.execPath, [...NODE_FLAGS, 'src/cli.ts', 'depends', verb, file, w.path, ...rest],
    {cwd: root, encoding: 'utf8', env: process.env});
  const ok = (run: ReturnType<typeof cli>) => { assert.equal(run.status, 0, run.stderr); return run.stdout; };
  assert.match(ok(cli('add', form, channel, '--group', 'tilo')), new RegExp(channel));
  w.revoke(channel);
  const text = ok(cli('list', channel));
  assert.ok(text.includes(form) && /retirad/.test(text) && !/impreso|Tilo/.test(text), text);
  const said = JSON.parse(ok(cli('list', channel, '--json')));
  assert.deepEqual([said.schema_version, said.depends.status, said.depends.dependents.map((d: Dict) => [d.id, d.met])], [1, 'withdrawn', [[form, false]]]);
  assert.match(ok(cli('list', alone)), /Nadie declaró/);
  assert.match(JSON.parse(ok(cli('list', alone, '--json'))).depends.detail, /^NONE_DECLARED/);
  ok(cli('remove', form, channel));
  assert.equal(inForce(w, form), true);
  const refused = cli('remove', form, channel);
  assert.deepEqual([refused.status, refused.stdout, JSON.parse(refused.stderr).error], [1, '', 'NOT_FOUND']);
  for (const args of [['add', form], ['list'], ['drop', form, channel], ['list', form, '--group', 'x'], ['remove', form, channel, '--group', 'x']]) {
    const run = cli(args[0], ...args.slice(1));
    assert.equal(run.status, 2, args.join(' '));
    assert.match(run.stderr, /^Usage: cortex depends /);
  }
  const absent = spawnSync(process.execPath, [...NODE_FLAGS, 'src/cli.ts', 'depends', 'add', file, `${w.path}-none`, 'a', 'b'], {cwd: root, encoding: 'utf8', env: process.env});
  assert.equal(JSON.parse(absent.stderr).error, 'UNAVAILABLE');
  assert.equal(existsSync(`${w.path}-none`), false);
});

// ── C6 ─────────────────────────────────────────────────────────────────────

test('C6: what was withdrawn is not in what depends says, nor is anything of another namespace counted', async t => {
  const w = world(t);
  const [form, channel, gone] = [w.note(FORM), w.note(CHANNEL), w.note('secreto inventado')];
  await w.link(form, channel);
  await w.link(gone, channel);
  const raw = new DatabaseSync(w.path);
  raw.prepare("INSERT INTO dependencies VALUES('beta','x',?,1,NULL,'2026-12-20T10:00:00.000Z')").run(channel);
  raw.close();
  w.revoke(gone);
  const said = JSON.stringify(await w.list(channel));
  assert.ok(!said.includes(gone) && !said.includes('"x"'), said);
  const {rested_on_it} = w.revoke(channel);
  assert.deepEqual([rested_on_it.declared, rested_on_it.record_ids], [1, [form]]);
  const after = JSON.stringify([await w.list(channel), await w.list(form), w.one(form)]);
  assert.ok(!after.includes('Tilo') && !after.includes('secreto'), after);
});

test('C6: in a database older than its ledger, what rests on a note that the ledger names is not current either', async t => {
  const w = world(t);
  const [form, channel, free] = [w.note(FORM), w.note(CHANNEL), w.note('El impreso R-9 no pide nada')];
  await w.link(form, channel);
  const path = join(w.dir, 'older.db');
  copyFileSync(w.path, path);
  w.revoke(channel);
  copyFileSync(`${w.path}.withdrawn`, `${path}.withdrawn`);
  const store = new Store(path, true);
  t.after(() => store.close());
  for (const op of ['search', 'find'] as const) {
    assert.deepEqual((store.execute(scope, op, {query: 'impreso', limit: 9}) as Dict).hits.map((hit: Dict) => hit.record_id), [free], op);
  }
  assert.deepEqual((store.reader(scope).depends({id: form}) as Dict).conditions_not_met, [{condition_id: channel, group: null, reason: 'withdrawn'}]);
  const {depends} = await import('../src/dependencies_cli.ts');
  assert.throws(() => depends(path, scope, 'add', {dependent_id: free, condition_id: channel}), {code: 'ALREADY_REVOKED'});
});

test('C6: a sentence that quotes a note out of force is asked to say so, not told that it was withdrawn', async t => {
  const w = world(t);
  const [form, channel] = [w.note('el impreso R-7 va con tinta azul'), w.note(CHANNEL)];
  await w.link(form, channel);
  w.revoke(channel);
  const file = join(w.dir, 'scope.json');
  writeFileSync(file, JSON.stringify(scope));
  const claims = (verb: string, rest: string[], input?: Dict) => spawnSync(process.execPath, [...NODE_FLAGS, 'src/cli.ts', 'claims', verb, file, w.path, ...rest],
    {cwd: root, encoding: 'utf8', env: process.env, input: JSON.stringify(input ?? {})});
  const input = {statement: 'Dicen que el impreso R-7 va con tinta azul', idempotency_key: 'q'};
  const said = JSON.parse(claims('add', [], input).stderr);
  assert.match(said.detail, /^STATEMENT_QUOTES_NOTE/);
  assert.deepEqual(said.record_ids, [form]);
  const id = w.claim({support: [{record_id: w.note('medida'), group: 'g'}]});
  const other = w.note('otra condición');
  await w.link(id, other);
  w.revoke(other);
  const text = claims('explain', [id]).stdout;
  assert.match(text, /condition_not_met, guardada, pero su condición no se cumple/);
  assert.ok(text.includes(`falta ${other}: se retiró`), text);
});

const UNIQUE = 'zarzamora irrepetible del turno inventado';
const inBytes = (dir: string, text: string) => readdirSync(dir).filter(name => name.startsWith('store.db') && readFileSync(join(dir, name)).includes(text));

test('C6: the sentence taken from a source is erased with it, and is not left in the file', t => {
  const w = world(t);
  const [source, other] = [w.note('fuente inventada'), w.note('otra fuente')];
  const input = {statement: UNIQUE, support: [{record_id: other, group: 'g'}], statement_from: [source], idempotency_key: 'c'};
  const id = w.run('claim_add', input).claim_id;
  const kept = w.claim({support: [{record_id: other, group: 'g'}]});
  assert.equal(inBytes(w.dir, UNIQUE).length, 1);
  w.revoke(source);
  assert.deepEqual(inBytes(w.dir, UNIQUE), []);
  assert.deepEqual(sql(w.path, 'SELECT id, statement FROM claims ORDER BY rowid').map(row => [row.id, row.statement]), [[id, ''], [kept, SENTENCE]]);
  const seen = w.run('claim_view', {claim_id: id, view: 'status'});
  assert.deepEqual([seen.state, seen.conclusion, seen.conclusion_withheld], ['current', undefined, 'derived from a withdrawn source']);
  // The receipt still answers a repeat, and its hash no longer lets anybody try sentences.
  assert.match(String(sql(w.path, "SELECT payload_hash FROM receipts WHERE request_key='c'")[0].payload_hash), /^h:/);
  assert.equal(w.run('claim_add', input).claim_id, id);
});

test('C6: the sentence goes in the transaction of the withdrawal, and a correction does not erase it', t => {
  const w = world(t, {afterWithdrawalRecorded: () => { throw new Error('cut'); }});
  const [source, reason, copy] = [w.note('fuente inventada'), w.note('motivo'), w.note('copia')];
  w.claim({statement: UNIQUE, statement_from: [copy], support: [{record_id: source, group: 'g'}, {record_id: copy, derived_from: source}]});
  const next = w.correct(copy, 'copia corregida');
  assert.equal(sql(w.path, 'SELECT statement FROM claims')[0].statement, UNIQUE);
  assert.throws(() => w.run('withdraw', {record_ids: [source, next], reason_record_id: reason, idempotency_key: 'w'}), /cut/);
  assert.deepEqual(inBytes(w.dir, UNIQUE), []);
});

test('C6: a sentence cannot be taken from a note that was withdrawn, and nothing of it is written', t => {
  const w = world(t);
  const [gone, live] = [w.note('fuente inventada'), w.note('medida')];
  const input = (from: string, idempotency_key: string) =>
    ({statement: UNIQUE, support: [{record_id: live, group: 'g'}], statement_from: [from], idempotency_key});
  w.revoke(gone);
  assert.throws(() => w.run('claim_add', input(gone, 'a')), {code: 'ALREADY_REVOKED'});
  assert.deepEqual(sql(w.path, "SELECT id FROM claims UNION ALL SELECT request_key FROM receipts WHERE operation='claim_add'"), []);
  assert.deepEqual(inBytes(w.dir, UNIQUE), []);
  // One that was only corrected can still be withdrawn, with its note, and the sentence goes then.
  const old = w.note('fuente que se corrige');
  const next = w.correct(old, 'fuente corregida');
  w.run('claim_add', input(old, 'b'));
  assert.equal(inBytes(w.dir, UNIQUE).length, 1);
  w.revoke(next);
  assert.deepEqual(inBytes(w.dir, UNIQUE), []);
  assert.throws(() => w.run('claim_add', input(old, 'c')), {code: 'ALREADY_REVOKED'});
});

test('C6: nor from one that only the ledger knows as withdrawn', t => {
  const w = world(t);
  const [gone, live] = [w.note('fuente inventada'), w.note('medida')];
  const path = join(w.dir, 'older.db');
  copyFileSync(w.path, path);
  w.revoke(gone);
  copyFileSync(`${w.path}.withdrawn`, `${path}.withdrawn`);
  const store = new Store(path);
  t.after(() => store.close());
  assert.throws(() => store.execute(scope, 'claim_add', {statement: UNIQUE, support: [{record_id: live, group: 'g'}], statement_from: [gone],
    idempotency_key: 'a'}), {code: 'ALREADY_REVOKED'});
  assert.deepEqual(sql(path, 'SELECT id FROM claims'), []);
});

test('C6: nor from one that the database holds as withdrawn when its ledger is lost', t => {
  const w = world(t);
  const [gone, live] = [w.note('fuente inventada'), w.note('medida')];
  w.revoke(gone);
  const before = process.env.CORTEX_STATE_DIR;
  t.after(() => { process.env.CORTEX_STATE_DIR = before; });
  process.env.CORTEX_STATE_DIR = join(w.dir, 'empty');
  rmSync(`${w.path}.withdrawn`);
  assert.throws(() => w.run('claim_add', {statement: UNIQUE, support: [{record_id: live, group: 'g'}], statement_from: [gone],
    idempotency_key: 'a'}), {code: 'ALREADY_REVOKED'});
  assert.deepEqual(inBytes(w.dir, UNIQUE), []);
});

// ── C7 ─────────────────────────────────────────────────────────────────────

test('C7: get of the store does not give the text of a note whose condition fell, nor calls it withdrawn', async t => {
  const w = world(t);
  const [form, channel] = [w.note(FORM), w.note(CHANNEL)];
  await w.link(form, channel);
  assert.equal(w.run('get', {record_id: form}).text, FORM);
  w.revoke(channel);
  const said = w.run('get', {record_id: form});
  assert.deepEqual([said.text, said.version, said.withdrawn_at], [null, 1, null]);
  assert.deepEqual(Object.keys(said), ['record_id', 'version', 'source_ref', 'observed_at', 'recorded_at', 'text', 'withdrawn_at']);
});

// ── C8 ─────────────────────────────────────────────────────────────────────

// A database as the version before left it, with a sentence whose source had been withdrawn. `number` is what it carries.
function old(t: TestContext, number: number) {
  const w = world(t);
  const [source, live, text] = [w.note('fuente'), w.note('viva'), w.note('corregida')];
  const claim = w.claim({statement: UNIQUE, statement_from: [source]});
  const other = w.claim({statement: SENTENCE, statement_from: [text]});
  w.correct(text, 'corregida ya');
  w.revoke(source);
  const db = new DatabaseSync(w.path);
  for (const {name} of db.prepare("SELECT name FROM sqlite_schema WHERE type='trigger' AND sql LIKE '%dependencies%'").all()) db.exec(`DROP TRIGGER ${name}`);
  db.exec(`DROP TABLE IF EXISTS dependencies; PRAGMA user_version = ${number}`);
  db.prepare('UPDATE claims SET statement=? WHERE id=?').run(UNIQUE, claim);
  db.close();
  return {w, live, claim, other};
}
const state = (path: string) => {
  const names = sql(path, "SELECT name FROM sqlite_schema WHERE name LIKE 'dependencies%' ORDER BY name").map(row => row.name).join(' ');
  return {number: sql(path, 'PRAGMA user_version')[0].user_version, names,
    statements: sql(path, 'SELECT statement FROM claims ORDER BY rowid').map(row => row.statement)};
};

test('C8: the number goes up, also from a 4 that another program wrote, and it can be repeated', t => {
  for (const number of [3, 4]) {
    const {w} = old(t, number);
    const records = sql(w.path, 'SELECT rowid AS at, * FROM records');
    new Store(w.path, true).close();
    assert.deepEqual(state(w.path), {number, names: '', statements: [UNIQUE, SENTENCE]});
    for (let i = 0; i < 2; i++) {
      new Store(w.path).close();
      const found = state(w.path);
      assert.deepEqual([found.number, found.statements], [11, ['', SENTENCE]]);
      assert.match(found.names, /^dependencies dependencies_by_condition dependencies_follow/);
    }
    assert.deepEqual(sql(w.path, 'SELECT rowid AS at, * FROM records'), records);
    assert.deepEqual(inBytes(w.dir, UNIQUE), []);
  }
});

test('C8: the receipt of a sentence erased by bringing the database up to date keeps only a keyed hash', t => {
  const {w, claim, other} = old(t, 3);
  const receipt = (id: string) => String(sql(w.path, "SELECT payload_hash FROM receipts WHERE operation='claim_add' AND json_extract(response,'$.record_id')=?", id)[0].payload_hash);
  const plain = 'a'.repeat(64);
  const db = new DatabaseSync(w.path);
  db.prepare("UPDATE receipts SET payload_hash=? WHERE operation='claim_add' AND json_extract(response,'$.record_id')=?").run(plain, claim);
  db.close();
  const kept = receipt(other);
  new Store(w.path).close();
  assert.match(receipt(claim), /^h:/);
  assert.equal(receipt(other), kept);
  const once = receipt(claim);
  new Store(w.path).close();
  assert.equal(receipt(claim), once);
});

test('C8: cut at each step, the database is the one of before or the whole new one', {timeout: HANG_MS}, async t => {
  const {w} = old(t, 3);
  const file = join(w.dir, 'scope.json');
  writeFileSync(file, JSON.stringify(scope));
  const run = (n: number, steps?: string) => new Promise<{path: string; signal: string | null; stderr: string}>(resolve => {
    const dir = join(w.dir, `cut-${n}`);
    mkdirSync(dir);
    const path = join(dir, 'store.db');
    for (const suffix of ['', '.withdrawn']) copyFileSync(w.path + suffix, path + suffix);
    const child = spawn(process.execPath, [...NODE_FLAGS, '--import', './tests/support/accept_hook.ts', 'src/cli.ts', 'search', file, path],
      {cwd: root, stdio: ['pipe', 'ignore', 'pipe'], env: {...process.env, CORTEX_KILL_AT: String(n), ...(steps ? {CORTEX_STEPS: steps} : {})}});
    child.stdin.on('error', () => {}).end(JSON.stringify({query: 'viva', limit: 9}));
    let stderr = '';
    child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
    child.on('close', (_, signal) => resolve({path, signal, stderr}));
  });
  const before = state(w.path);
  const log = join(w.dir, 'steps');
  writeFileSync(log, '');
  const whole = state((await run(0, log)).path);
  assert.deepEqual([whole.number, whole.statements], [11, ['', SENTENCE]]);
  const commit = readFileSync(log, 'utf8').trim().split('\n').indexOf('exec COMMIT') + 1;
  assert.ok(commit > 5);
  const seen = {before: 0, after: 0};
  const cuts = Array.from({length: commit + 1}, (_, i) => i + 1);
  while (cuts.length > 0) {
    for (const {path, signal, stderr} of await Promise.all(cuts.splice(0, 4).map(n => run(n)))) {
      assert.equal(signal, 'SIGKILL', stderr);
      const db = new DatabaseSync(path);
      db.exec('BEGIN IMMEDIATE; ROLLBACK');
      db.close();
      const found = state(path);
      if (found.number === 3) { assert.deepEqual(found, before); seen.before++; } else { assert.deepEqual(found, whole); seen.after++; }
      new Store(path).close();
      assert.deepEqual(state(path), whole);
    }
  }
  assert.deepEqual(seen, {before: commit, after: 1});
});
