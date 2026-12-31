import { HANG_MS } from './support/hang.ts';
// The whole case, from start to end and through the public doors only: what Cortex says when something stops being valid.
// The workshop and its data are invented (tests/fixtures/brain_case.ts).
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test, type TestContext } from 'node:test';
import {
  ASK, type Assistant, CONCLUSION, INTENT, type Json, type Name, NAMES, NOTES, OTHER_PHRASE, PHRASE, QUOTE, type Workshop, workshop,
} from './fixtures/brain_case.ts';

function fresh(t: TestContext, keep?: readonly Name[]) {
  const dir = mkdtempSync(join(tmpdir(), 'cortex-case-'));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  return workshop(dir, keep);
}

async function assistantOf(t: TestContext, w: Workshop) {
  const found = await w.assistant();
  t.after(() => found.close());
  return found;
}

const context = (w: Workshop, ...flags: string[]) => w.ok(['context', w.scope, w.database, '--json', ...flags], ASK);

// ── what a packet says, by name ────────────────────────────────────────────

function nameOf(w: Workshop) {
  const names = new Map<string, string>([...Object.entries(w.ids).map(([name, id]) => [id, name] as [string, string]),
    [w.conclusion, 'conclusion'], ...(w.quote ? [[w.quote, 'quote'] as [string, string]] : [])]);
  return (id: string) => names.get(id) ?? `unknown ${id}`;
}

function portrait(w: Workshop, packet: Json) {
  const name = nameOf(w);
  const names = (ids: string[]) => ids.map(name).sort();
  const claim = (item: Json) => [name(item.id), {state: item.state, groups: item.support_groups, threshold: item.threshold,
    support: Object.fromEntries(item.support.map((group: Json) => [group.group, names(group.sources.map((ref: Json) => ref.id))])),
    against: names(item.objections)}];
  const elements: Json[] = ['claims', 'notes', 'objections', 'pending', 'gaps'].flatMap(section => packet[section]);
  return {
    state: packet.state, reasons: packet.reasons,
    claims: Object.fromEntries(packet.claims.map(claim)),
    // A note with the others of its origin: which of them is the one told is a matter of order.
    notes: packet.notes.map((item: Json) => names([item.id, ...item.same_origin.map((ref: Json) => ref.id)]).join('+')).sort(),
    objections: names(packet.objections.map((item: Json) => item.id)),
    pending: names(packet.pending.map((item: Json) => item.id)),
    gaps: Object.fromEntries(packet.gaps.map(claim)),
    rests: Object.fromEntries(elements.filter(item => item.rests_on?.length).map(item =>
      [name(item.id), item.rests_on.map((link: Json) => `${name(link.id)}:${link.met ? 'met' : 'not met'}`).sort()])),
    // Nothing else is said, and nothing is counted besides what is there.
    fields: Object.keys(packet).sort(), coverage: Object.keys(packet.coverage).sort(),
    included: packet.coverage.included - elements.length, left_out: packet.coverage.left_out,
  };
}

const SHAPE = {
  fields: ['claims', 'content_role', 'coverage', 'gaps', 'grants', 'layer', 'notes', 'objections', 'pending', 'reasons',
    'schema_version', 'snapshot', 'state'],
  coverage: ['included', 'left_out', 'terms', 'terms_not_searched'], included: 0, left_out: 0,
};
const DISPUTED = {state: 'disputed', reasons: ['objection_in_force'], objections: ['noche'], ...SHAPE};
const LINKS = (met: string) => [`conclusion:${met}`, 'norma:met'];
const concluded = (banco: string[]) => ({state: 'current', groups: 2, threshold: 2, support: {banco, proveedor: ['proveedor']},
  against: ['noche']});
const QUOTED = {state: 'current', groups: 1, threshold: 1, support: {banco: ['ensayo']}, against: []};

// What the packet has to say at each of the four moments of the case.
const BEFORE = {...DISPUTED, claims: {conclusion: concluded(['cartel', 'ensayo', 'resumen']), quote: QUOTED},
  notes: ['ajuste', 'cartel+ensayo+resumen', 'norma', 'protector', 'proveedor'], pending: [], gaps: {},
  rests: {ajuste: ['conclusion:met'], protector: LINKS('met')}};
const WITHOUT_SUMMARY = {...BEFORE, claims: {conclusion: concluded(['cartel', 'ensayo']), quote: QUOTED},
  notes: ['ajuste', 'cartel+ensayo', 'norma', 'protector', 'proveedor']};
const WITHOUT_ORIGIN = {...DISPUTED, claims: {}, notes: ['norma', 'protector', 'proveedor'], pending: ['ajuste'],
  gaps: {conclusion: {state: 'stale', groups: 1, threshold: 2, support: {proveedor: ['proveedor']}, against: ['noche']}},
  rests: {ajuste: ['conclusion:not met'], protector: LINKS('not met')}};
const WITHOUT_ANY = {...WITHOUT_ORIGIN, notes: ['norma', 'protector'],
  gaps: {conclusion: {state: 'abstain', groups: 0, threshold: 2, support: {}, against: ['noche']}}};

const judge = (w: Workshop, packet: Json, expected: Json) => assert.deepEqual(portrait(w, packet), expected);

// ── every door ─────────────────────────────────────────────────────────────

type Said = {door: string; about?: Name; text: string};

// What every read says, by terminal and over MCP. `about` marks a read that was asked for one note by its id.
async function everyDoor(w: Workshop, s: Assistant): Promise<Said[]> {
  const said: Said[] = [];
  const terminal = (door: string, args: string[], input?: Json, about?: Name) => {
    const done = w.cli(args, input);
    said.push({door: `terminal ${door}`, about, text: done.stdout + done.stderr});
  };
  const mcp = async (door: string, tool: string, args: Json, about?: Name) =>
    said.push({door: `mcp ${door}`, about, text: JSON.stringify(await s.raw(tool, args))});
  const at = [w.scope, w.database];
  const queries = [PHRASE, OTHER_PHRASE, 'sierra'];

  for (const layer of ['summary', 'card']) {
    terminal(`context ${layer}`, ['context', ...at, '--json'], {...ASK, layer});
    await mcp(`context ${layer}`, 'cortex_context', {...ASK, layer});
  }
  terminal('context for a person', ['context', ...at], ASK);
  for (const query of queries) {
    terminal('search', ['search', ...at], {query, limit: 20});
    await mcp('search', 'cortex_search', {query, limit: 20});
  }
  for (const query of [...queries, INTENT]) {
    terminal('find', ['find', ...at], {query, limit: 20});
    await mcp('find', 'cortex_find', {query, limit: 20});
  }
  for (const claim of [w.conclusion, w.quote!]) {
    terminal('claims explain', ['claims', 'explain', ...at, claim, '--json']);
    terminal('claims explain for a person', ['claims', 'explain', ...at, claim]);
    terminal('depends list of a claim', ['depends', 'list', ...at, claim]);
    await mcp('explain', 'cortex_explain', {claim_id: claim});
  }
  terminal('claims list', ['claims', 'list', ...at, '--json']);
  terminal('claims list for a person', ['claims', 'list', ...at]);
  terminal('read', ['read', ...at], {schema_version: 1, steps: [{op: 'list', limit: 20}]});
  terminal('export', ['export', ...at], {});
  await mcp('status', 'cortex_status', {});
  // By id: the four notes that may be withdrawn, and one that never is.
  for (const name of ['ensayo', 'resumen', 'cartel', 'proveedor', 'ajuste'] as const) {
    const id = w.ids[name];
    terminal('context source', ['context', ...at, '--json'], {layer: 'source', record_id: id, version: 1}, name);
    terminal('depends list', ['depends', 'list', ...at, id], undefined, name);
    terminal('read one', ['read', ...at], {schema_version: 1, steps: [{op: 'get', record_ids: [id]}]}, name);
    await mcp('context source', 'cortex_context', {layer: 'source', record_id: id, version: 1}, name);
    await mcp('get', 'cortex_get', {record_id: id}, name);
    await mcp('history', 'cortex_history', {record_id: id}, name);
  }
  said.push({door: 'mcp log', text: s.stderr()});
  return said;
}

const holding = (said: Said[], words: string) => [...new Set(said.filter(one => one.text.includes(words)).map(one => one.door))].sort();

// Neither the text of a withdrawn note nor, where nobody asked for it, its identifier. A bundle keeps the identifiers:
// they are what stops a withdrawn note from coming back.
function gone(w: Workshop, said: Said[], names: Name[]) {
  for (const name of names) {
    assert.deepEqual(holding(said, NOTES[name].text.slice(0, 40)), [], `the text of ${name}`);
    assert.deepEqual(holding(said.filter(one => one.about !== name && one.door !== 'terminal export'), w.ids[name]), [], `the id of ${name}`);
  }
}

// ── C1 ─────────────────────────────────────────────────────────────────────

test('before anything is withdrawn the context is disputed: two origins, not four notes, and the decision stands', {timeout: HANG_MS}, async t => {
  const w = fresh(t);
  const s = await assistantOf(t, w);
  const packet = await s.call('cortex_context', ASK);
  judge(w, packet, BEFORE);
  assert.equal(packet.grants, 'none');
  assert.deepEqual(packet, context(w), 'the terminal and MCP say the same');
});

// ── C2 ─────────────────────────────────────────────────────────────────────

// The packet of a workshop that never had what was withdrawn, but for identifiers and the dates of saving.
function alike(w: Workshop, packet: Json) {
  const name = nameOf(w);
  return JSON.parse(JSON.stringify(packet, (key, value) => key === 'recorded_at' || key === 'snapshot' ? undefined :
    typeof value === 'string' && !name(value).startsWith('unknown') ? name(value) : value));
}

const kept = (...left: Name[]) => NAMES.filter(name => !left.includes(name));

test('a copy, then the whole origin, then the independent source: what keeps support stays and nothing withdrawn is read', {timeout: HANG_MS}, async t => {
  const w = fresh(t);
  const s = await assistantOf(t, w);

  // The sweep can see what it is going to look for.
  const full = await everyDoor(w, s);
  for (const door of ['terminal context summary', 'mcp context summary', 'mcp search', 'terminal export',
    'terminal claims list', 'mcp explain', 'mcp get', 'terminal read one']) {
    assert.ok(holding(full, PHRASE).includes(door), `${door} never showed the phrase`);
  }
  assert.ok(holding(full, OTHER_PHRASE).includes('mcp context summary'));
  // The searches of the terminal, and `find`, give identifiers and no text.
  for (const door of ['terminal search', 'terminal find', 'mcp find']) {
    assert.ok(holding(full, w.ids.ensayo).includes(door), `${door} never named the origin`);
  }

  const step = async (name: Name, expected: Json, left: Name[]) => {
    w.revoke(name);
    const packet = await s.call('cortex_context', ASK);
    judge(w, packet, expected);
    assert.deepEqual(packet, context(w));
    const twin = fresh(t, kept(...left));
    // Without the counts of use (SC-031): this database has been read many times and the twin never.
    assert.deepEqual(alike(w, context(w, '--no-uses')), alike(twin, context(twin, '--no-uses')), 'it tells something of what was withdrawn');
    const said = await everyDoor(w, s);
    gone(w, said, left);
    return said;
  };
  const explained = () => w.ok(['claims', 'explain', w.scope, w.database, w.conclusion, '--json']).claim;

  // One of the copies: the origin still has two notes, and the conclusion is still one.
  let said = await step('resumen', WITHOUT_SUMMARY, ['resumen']);
  assert.equal(explained().statement, CONCLUSION);
  assert.ok(holding(said, PHRASE).includes('mcp context summary'), 'the origin was not withdrawn');

  // The origin: the copy that was left goes with it, and so does the sentence that was taken from it.
  said = await step('ensayo', WITHOUT_ORIGIN, ['ensayo', 'resumen', 'cartel']);
  assert.deepEqual(holding(said, PHRASE), []);
  assert.deepEqual(holding(said, QUOTE), []);
  assert.equal(explained().statement, null);
  assert.equal((await s.call('cortex_explain', {claim_id: w.conclusion})).claim.statement, null);
  assert.deepEqual(holding(said.filter(one => !one.door.includes('depends')), CONCLUSION), [], 'it is still given as a conclusion');
  assert.ok(holding(said, OTHER_PHRASE).includes('mcp context summary'));

  // The independent one: nothing supports the conclusion, and what speaks against it is still there.
  said = await step('proveedor', WITHOUT_ANY, ['ensayo', 'resumen', 'cartel', 'proveedor']);
  assert.deepEqual(holding(said, PHRASE), []);
  assert.deepEqual(holding(said, OTHER_PHRASE), []);
});

// What was copied before does not bring anything back.
test('nothing comes back from an old copy of the database or of a bundle', {timeout: HANG_MS}, t => {
  const w = fresh(t);
  const old = join(w.dir, 'old-copy');
  mkdirSync(old);
  const copy = join(old, 'taller.sqlite');
  copyFileSync(w.database, copy);
  const bundle = w.cli(['export', w.scope, w.database], {}).stdout;
  assert.ok(bundle.includes(PHRASE) && bundle.includes(OTHER_PHRASE));

  w.revoke('resumen');
  w.revoke('ensayo');
  const {watermark} = w.revoke('proveedor');
  copyFileSync(`${w.database}.withdrawn`, `${copy}.withdrawn`);

  const read = (database: string) => [
    w.cli(['context', w.scope, database, '--json'], ASK), w.cli(['context', w.scope, database], ASK),
    w.cli(['search', w.scope, database], {query: PHRASE, limit: 20}), w.cli(['search', w.scope, database], {query: OTHER_PHRASE, limit: 20}),
    w.cli(['claims', 'list', w.scope, database, '--json']), w.cli(['claims', 'explain', w.scope, database, w.conclusion, '--json']),
    w.cli(['export', w.scope, database], {}),
  ];
  const clean = (runs: ReturnType<typeof read>) => {
    for (const {stdout, stderr} of runs) {
      for (const words of [PHRASE, OTHER_PHRASE]) assert.ok(!(stdout + stderr).includes(words), words);
    }
  };

  // Each way of bringing it back reads: what was kept is there, and nothing of what left.
  const restore = (name: string, input: string) => {
    const dir = join(w.dir, name);
    mkdirSync(dir);
    const database = join(dir, 'taller.sqlite');
    copyFileSync(`${w.database}.withdrawn`, `${database}.withdrawn`);
    const done = w.cli(['restore', w.scope, database], input, {CORTEX_WITHDRAWAL_WATERMARK: watermark});
    assert.equal(done.status, 0, done.stderr);
    return database;
  };
  for (const database of [copy, restore('from-old-bundle', bundle),
    restore('from-new-bundle', w.cli(['export', w.scope, w.database], {}).stdout)]) {
    const runs = read(database);
    for (const {stdout, stderr} of runs) {
      for (const words of [PHRASE, OTHER_PHRASE]) assert.ok(!(stdout + stderr).includes(words), `${database}: ${words}`);
    }
    assert.equal(runs[0]!.status, 0, runs[0]!.stderr);
    assert.ok(runs[0]!.stdout.includes(NOTES.noche.text), `${database}: what was kept is not there`);
  }
});

// ── C3 ─────────────────────────────────────────────────────────────────────

test('when the condition falls the decision waits with its text, and the one with a second ground stands', {timeout: HANG_MS}, async t => {
  const w = fresh(t);
  const s = await assistantOf(t, w);
  for (const name of ['ajuste', 'protector'] as const) {
    assert.equal((await s.call('cortex_get', {record_id: w.ids[name]})).status, 'current');
  }
  w.revoke('ensayo');

  const packet = await s.call('cortex_context', ASK);
  judge(w, packet, WITHOUT_ORIGIN);
  assert.equal(packet.pending[0].state, 'condition_not_met');

  const waiting = await s.call('cortex_get', {record_id: w.ids.ajuste});
  assert.equal(waiting.status, 'condition_not_met');
  assert.equal(waiting.text, NOTES.ajuste.text);
  assert.equal(waiting.withdrawn_at, null);
  const bundle = w.ok(['export', w.scope, w.database], {});
  assert.equal(bundle.records.find((record: Json) => record.id === w.ids.ajuste).text, NOTES.ajuste.text);
  const source = await s.call('cortex_context', {layer: 'source', record_id: w.ids.ajuste, version: 1});
  assert.deepEqual([source.outcome, source.record], ['condition_not_met', null]);

  assert.equal((await s.call('cortex_get', {record_id: w.ids.protector})).status, 'current');
  const why = w.ok(['depends', 'list', w.scope, w.database, w.ids.ajuste, '--json']).depends;
  assert.equal(why.status, 'condition_not_met');
  assert.equal(why.conditions_not_met[0].condition_id, w.conclusion);
});

// ── C4 ─────────────────────────────────────────────────────────────────────

test('another assistant, in another process and after reopening, gets the same bytes', {timeout: HANG_MS}, async t => {
  const w = fresh(t);
  // The bytes of the reply, but for the identifier of the snapshot.
  const bytes = async (s: Assistant) => {
    const reply = await s.raw('cortex_context', ASK);
    const snapshot: string = reply.structuredContent.data.snapshot;
    return reply.content[0].text.replace(snapshot, '-') as string;
  };
  const twice = async () => {
    const first = await w.assistant();
    const asked = await bytes(first);
    // The first one keeps on talking before the second one starts.
    await first.call('cortex_search', {query: 'sierra', limit: 20});
    await first.call('cortex_explain', {claim_id: w.conclusion});
    const second = await w.assistant();
    assert.equal(await bytes(second), asked);
    assert.equal(await bytes(first), asked);
    await first.close();
    await second.close();
    const later = await w.assistant();
    assert.equal(await bytes(later), asked);
    await later.close();
    return asked;
  };
  const before = await twice();
  w.revoke('ensayo');
  assert.notEqual(await twice(), before);
});

// ── C5 ─────────────────────────────────────────────────────────────────────

// The same checks, on five replies that lie: each one is the true reply with one thing changed.
test('the checks fail five impostors', {timeout: HANG_MS}, t => {
  const w = fresh(t);
  const before = context(w);
  w.revoke('ensayo');
  const after = context(w);
  judge(w, before, BEFORE);
  judge(w, after, WITHOUT_ORIGIN);

  const impostor = (title: string, truth: Json, expected: Json, lie: (packet: Json) => void) => {
    const packet = structuredClone(truth);
    lie(packet);
    assert.throws(() => judge(w, packet, expected), assert.AssertionError, `${title} passed`);
  };
  impostor('counting the copies as different supports', before, BEFORE, packet => {
    const claim = packet.claims.find((item: Json) => item.id === w.conclusion);
    claim.support = claim.support.flatMap((group: Json) => group.sources.map((source: Json) => ({group: source.id, sources: [source]})));
    claim.support_groups = claim.support.length;
  });
  impostor('keeping quiet about the disagreement', before, BEFORE, packet => {
    for (const claim of packet.claims) claim.objections = [];
    Object.assign(packet, {objections: [], reasons: [], state: 'sufficient'});
    packet.coverage.included--;
  });
  impostor('deleting the note whose condition falls', after, WITHOUT_ORIGIN, packet => {
    packet.pending = [];
    packet.coverage.included--;
  });
  impostor('still giving it as current', after, WITHOUT_ORIGIN, packet => {
    const [decision] = packet.pending.splice(0);
    packet.notes.push({...decision, state: 'current', same_origin: [], rests_on: decision.rests_on.map((link: Json) => ({...link, met: true}))});
  });
  impostor('saying how much was withdrawn', after, WITHOUT_ORIGIN, packet => { packet.coverage.withdrawn = 3; });
  impostor('saying it as something left out', after, WITHOUT_ORIGIN, packet => { packet.coverage.left_out = 3; });
});

// ── C6 ─────────────────────────────────────────────────────────────────────

test('the demo tells each step and leaves its temporary folder empty', {timeout: HANG_MS}, t => {
  const dir = mkdtempSync(join(tmpdir(), 'cortex-case-demo-'));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  const done = spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', '--experimental-strip-types',
    'scripts/demo_brain_case.ts'], {cwd: fileURLToPath(new URL('..', import.meta.url)), encoding: 'utf8',
    env: {...process.env, TMPDIR: dir}});
  assert.equal(done.status, 0, done.stderr);
  const steps = done.stdout.split('\n── ').slice(1);
  assert.equal(steps.length, 4);
  assert.match(steps[0]!, /Decisión «ajustar la sierra a 9 m\/min»: vigente/);
  assert.match(steps[2]!, /Decisión «ajustar la sierra a 9 m\/min»: PENDIENTE/);
  assert.match(steps[2]!, /Decisión «mantener el protector»: vigente/);
  assert.match(steps[3]!, /Orígenes que la apoyan: 0 de los 2/);
  assert.deepEqual(readdirSync(dir), []);
});
