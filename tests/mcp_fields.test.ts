// SC-003 annex A3: kind, project and door over MCP, and the history of a note. Invented data only.
import { HANG_MS } from './support/hang.ts';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { ElicitRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import * as notes from '../src/mcp_notes.ts';
import { TOOL_VERSIONS } from '../src/mcp_schema.ts';
import { ProposalStore } from '../src/proposal_store.ts';
import { Store } from '../src/store.ts';

const root = fileURLToPath(new URL('..', import.meta.url));
const FLAGS = ['--disable-warning=ExperimentalWarning', '--experimental-strip-types'];
const scope = {principal: 'fixture', namespace: 'alpha'};
const OBSERVED = '2026-12-20T09:00:00Z';
const OLD = 'La reunión inventada es los martes.';
const NEW = 'La reunión inventada es los jueves.';
type Json = Record<string, any>;
type Answer = (asked: Json) => Json | Promise<Json>;

function fixture(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'cortex-fields-'));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  const scopePath = join(dir, 'scope.json');
  writeFileSync(scopePath, JSON.stringify(scope), {mode: 0o600});
  const f = {dir, scopePath, database: join(dir, 'store.sqlite'), proposals: join(dir, 'proposals.sqlite')};
  new Store(f.database).close();
  return f;
}
type Fixture = ReturnType<typeof fixture>;

function main<T>(f: Fixture, run: (store: Store) => T): T {
  const store = new Store(f.database);
  try { return run(store); } finally { store.close(); }
}
let keys = 0;
const seed = (f: Fixture, text: string, labels: Json = {}, namespace = 'alpha') => main(f, store =>
  (store.execute({...scope, namespace}, 'observe', {source_ref: 'fixture:seed', observed_at: OBSERVED, text, ...labels,
    idempotency_key: `seed-${keys++}`}) as {record_id: string}).record_id);
const retire = (f: Fixture, id: string, version = 1) => main(f, store =>
  store.execute(scope, 'revoke', {record_id: id, expected_version: version, reason: 'inventado', idempotency_key: `gone-${id}`}));
/** Corrects a note as an accepted proposal does, and gives the id of the new one. */
const fix = (f: Fixture, id: string, text: string, extra: Json = {}): string => main(f, store => {
  const queue = new ProposalStore(f.proposals, {mainPath: f.database});
  try {
    const made = queue.create(scope, 'correct', {record_id: id, expected_version: 1, text, reason: 'inventado', ...extra,
      provenance: {source_ref: 'fixture:fix', observed_at: OBSERVED}, idempotency_key: `fix-${keys++}`});
    return queue.accept(made.proposal_id, made.payload_hash, scope, {main: store, identityExpired: () => false}).applied!.record_id;
  } finally { queue.close(); }
});
const note = (f: Fixture, id: string) => main(f, store => store.note(scope, id)) as Json;
const queue = (f: Fixture) => {
  const store = new ProposalStore(f.proposals, {mainPath: f.database});
  try { return store.list({}, scope); } finally { store.close(); }
};

async function connect(t: TestContext, f: Fixture, options: {flags?: string[]; answer?: Answer} = {}) {
  const asked: Json[] = [];
  const client = new Client({name: 'cortex-fields-test', version: '1.0.0'}, {capabilities: options.answer ? {elicitation: {}} : {}});
  if (options.answer) {
    client.setRequestHandler(ElicitRequestSchema, async request => {
      asked.push(request.params as Json);
      return await options.answer!(request.params as Json) as never;
    });
  }
  await client.connect(new StdioClientTransport({command: process.execPath, cwd: root, stderr: 'ignore',
    args: [...FLAGS, 'src/mcp.ts', f.scopePath, f.database, ...(options.flags ?? ['--proposals', f.proposals, '--form'])],
    env: process.env as Record<string, string>}));
  t.after(() => client.close());
  const {tools} = await client.listTools();
  const raw = async (name: string, args: Json) => await client.callTool({name, arguments: args}) as Json;
  const call = async (name: string, args: Json) => {
    const reply = await raw(name, args);
    assert.notEqual(reply.isError, true, JSON.stringify(reply));
    assert.deepEqual(JSON.parse(reply.content[0].text), reply.structuredContent);
    return reply.structuredContent.data as Json;
  };
  const field = () => asked.at(-1)!.requestedSchema.properties.decision as Json;
  return {client, call, raw, asked, field, tools: tools as Json[],
    description: (name: string) => tools.find(tool => tool.name === name)!.description!};
}
const READ = {flags: [] as string[]};
const say = (decision: string): Answer => () => ({action: 'accept', content: {decision}});
const CLOSE: Answer = () => ({action: 'cancel'});
const YES: Answer = asked => ({action: 'accept', content: {decision: asked.requestedSchema.properties.decision.enum[0]}});
const correct = (id: string, text = NEW, extra: Json = {}): Json =>
  ({record_id: id, expected_version: 1, text, reason: 'motivo inventado', ...extra});

// --- C1 ---

test('C1: a note is proposed with its kind and project, the form shows them, and the yes saves them', {timeout: HANG_MS}, async t => {
  const f = fixture(t);
  const s = await connect(t, f, {answer: say('guardar')});
  const out = await s.call('cortex_propose_observe', {text: `${NEW}\nTipo: «falso».`, kind: 'decisión', project: 'huerto'});
  // The message is the stored text and nothing else: a line of it cannot pass for its kind.
  assert.equal(s.asked[0]!.message, `${NEW}\nTipo: «falso».`);
  assert.match(s.field().description, /^Tipo: «decisión»\. Proyecto: «huerto»\./);
  assert.equal(out.approval.state, 'ACCEPTED');
  const saved = note(f, out.approval.record_id);
  assert.deepEqual([saved.kind, saved.project], ['decisión', 'huerto']);
  await s.call('cortex_propose_observe', {text: 'otra nota inventada', project: 'huerto'});
  assert.match(s.field().description, /^Proyecto: «huerto»\./);
  assert.doesNotMatch(s.field().description, /Tipo/);
  await s.call('cortex_propose_observe', {text: 'nota inventada sin nada'});
  assert.doesNotMatch(s.field().description, /Tipo|Proyecto/);
});

test('C1: a correction keeps kind and project unless told otherwise, and the form shows them either way', {timeout: HANG_MS}, async t => {
  const f = fixture(t);
  const s = await connect(t, f, {answer: say('corregir')});
  const labels = {kind: 'regla', project: 'huerto'};
  for (const [extra, was, now, after] of [
    [{}, 'tipo «regla», proyecto «huerto»', 'tipo «regla», proyecto «huerto»', ['regla', 'huerto']],
    [{project: 'cocina'}, 'tipo «regla», proyecto «huerto»', 'tipo «regla», proyecto «cocina»', ['regla', 'cocina']],
    [{kind: null}, 'tipo «regla», proyecto «huerto»', 'sin tipo, proyecto «huerto»', [null, 'huerto']],
  ] as const) {
    const was_text = `${OLD} ${keys}`;
    const id = seed(f, was_text, labels);
    const text = `${NEW} ${keys}`;
    const out = await s.call('cortex_propose_correct', correct(id, text, extra));
    // Both texts whole, letter by letter, in rows that the client does not cut (docs/specs/SC-021-tidy-in-conversation.md).
    const rows = s.asked.at(-1)!.message.split('\n') as string[];
    assert.equal(rows.join(''), `Ahora pone (${was}): «${was_text}»Pasará a poner (${now}): «${text}»`);
    assert.ok(rows.some(row => row.startsWith(`Pasará a poner (${now}): «`)), 'the new text begins its own row');
    assert.ok(rows.length <= 4 && rows.every(row => row.length <= 74), JSON.stringify(rows));
    assert.equal(out.approval.state, 'ACCEPTED');
    const saved = note(f, out.approval.record_id);
    assert.deepEqual([saved.kind, saved.project], after);
  }
  const bare = seed(f, OLD);
  await s.call('cortex_propose_correct', correct(bare));
  assert.equal(s.asked.at(-1)!.message, `Ahora pone: «${OLD}»\nPasará a poner: «${NEW}»`);
});

test('C1: what does not fit whole with its kind and project is not asked and waits for the terminal', {timeout: HANG_MS}, async t => {
  const f = fixture(t);
  const s = await connect(t, f, {answer: YES});
  const id = seed(f, OLD, {project: 'p'.repeat(120)});
  // It fits by itself, and no longer with the project of the note.
  const wide = `${'palabra '.repeat(12)}fin.`;
  for (const [name, args] of [
    ['cortex_propose_observe', {text: NEW, project: 'p'.repeat(100)}],
    ['cortex_propose_observe', {text: NEW, kind: '界'.repeat(30)}],
    ['cortex_propose_correct', correct(id, wide)],
    // Quotes in a name would make it look like the text.
    ['cortex_propose_correct', correct(id, NEW, {project: 'x»): «otra cosa'})],
    ['cortex_propose_observe', {text: NEW, kind: 'a». Proyecto: «b'}],
  ] as const) {
    const out = await s.call(name, args);
    assert.equal(out.approval.state, 'PENDING');
    const line = out.approval.message.split('\n').find((row: string) => row.includes('proposals show '))!.trim();
    assert.match(execFileSync('bash', ['-c', line], {encoding: 'utf8', cwd: f.dir}), /Con qué tipo y proyecto/);
  }
  assert.equal(s.asked.length, 0);
});

test('C1: hidden characters of a kind are written out and said', {timeout: HANG_MS}, async t => {
  const f = fixture(t);
  const s = await connect(t, f, {answer: CLOSE});
  await s.call('cortex_propose_observe', {text: NEW, kind: 're\u202Egla'});
  assert.match(s.field().description, /ocultos.*Tipo: «re\\u\{202E\}gla»/);
});

test('C1: kind and project are bounded, and only a correction takes null', {timeout: HANG_MS}, async t => {
  const f = fixture(t);
  const id = seed(f, OLD);
  const s = await connect(t, f, {answer: CLOSE});
  for (const field of ['kind', 'project']) {
    for (const value of ['', ' ', 'x'.repeat(129), 'ñ'.repeat(65), 7, ['a'], 'a\0']) {
      for (const [name, args] of [['cortex_propose_observe', {text: NEW}], ['cortex_propose_correct', correct(id)],
        ['cortex_find', {query: 'reunión'}], ['cortex_search', {query: 'reunión'}]] as const) {
        await assert.rejects(s.raw(name, {...args, [field]: value}), (error: any) =>
          error.data.code === 'INVALID_INPUT' && error.data.field === field, `${name} ${field} ${JSON.stringify(value)}`);
      }
    }
    for (const [name, args] of [['cortex_propose_observe', {text: NEW}], ['cortex_find', {query: 'reunión'}]] as const) {
      await assert.rejects(s.raw(name, {...args, [field]: null}), (error: any) => error.data.field === field);
    }
    await assert.rejects(s.raw('cortex_propose_revoke', {record_id: id, expected_version: 1, reason: 'x', [field]: 'a'}), /Invalid Cortex/);
  }
  assert.equal(queue(f).length, 0);
});

test('C1: the same text under another kind is another note: it is proposed, and the form tells the two apart', {timeout: HANG_MS}, async t => {
  const f = fixture(t);
  const id = seed(f, OLD, {kind: 'regla'});
  let answer: Answer = CLOSE;
  const s = await connect(t, f, {answer: asked => answer(asked)});
  assert.equal((await s.call('cortex_propose_observe', {text: OLD, kind: 'regla'})).state, 'ALREADY_SAVED');
  assert.equal((await s.call('cortex_propose_correct', correct(id, OLD))).state, 'ALREADY_SAVED');
  assert.equal((await s.call('cortex_propose_correct', correct(id, OLD, {kind: 'regla'}))).state, 'ALREADY_SAVED');
  const other = await s.call('cortex_propose_observe', {text: OLD, kind: 'duda'});
  assert.deepEqual([other.state, other.similar], ['PENDING', [id]]);
  assert.match(other.message, /tipo o proyecto/);
  assert.equal(s.asked.at(-1)!.message, `Ya guardada (tipo «regla»): «${OLD}»\nNueva, casi igual (tipo «duda»): «${OLD}»`);
  answer = say('corregir');
  const relabelled = await s.call('cortex_propose_correct', correct(id, OLD, {kind: 'duda'}));
  assert.equal(relabelled.approval.state, 'ACCEPTED');
  assert.equal(note(f, relabelled.approval.record_id).kind, 'duda');
});

test('C1: repeating a call does not propose twice, and another project is another proposal', {timeout: HANG_MS}, async t => {
  const f = fixture(t);
  const s = await connect(t, f, {flags: ['--proposals', f.proposals]});
  const first = await s.call('cortex_propose_observe', {text: NEW, project: 'huerto'});
  assert.equal((await s.call('cortex_propose_observe', {text: NEW, project: 'huerto'})).proposal_id, first.proposal_id);
  assert.notEqual((await s.call('cortex_propose_observe', {text: NEW, project: 'cocina'})).proposal_id, first.proposal_id);
});

// --- C2 ---

test('C2: search and find take project and kind before cutting, and give only what matches', {timeout: HANG_MS}, async t => {
  const f = fixture(t);
  const wanted = seed(f, 'riego inventado del huerto, una nota larga con muchas otras palabras', {project: 'huerto', kind: 'regla'});
  const plain = seed(f, 'riego inventado', {project: 'huerto'});
  for (let i = 0; i < 12; i++) seed(f, `riego inventado ${i}`, {project: 'cocina', kind: 'regla'});
  const s = await connect(t, f, READ);
  for (const name of ['cortex_search', 'cortex_find']) {
    const ids = async (extra: Json) => (await s.call(name, {query: 'riego inventado', limit: 2, ...extra})).hits.map((hit: Json) => hit.record_id);
    assert.deepEqual((await ids({project: 'huerto'})).sort(), [wanted, plain].sort(), name);
    assert.deepEqual(await ids({project: 'huerto', kind: 'regla'}), [wanted], name);
    assert.deepEqual(await ids({project: 'Huerto'}), [], name);
    assert.equal((await ids({kind: 'regla'})).length, 2, name);
  }
});

test('C2: without a filter the reply is the one of before, byte for byte, but for the version and what each hit gains', {timeout: HANG_MS}, async t => {
  const f = fixture(t);
  for (let i = 0; i < 4; i++) seed(f, `# riego inventado ${i}\ncuerpo`, i % 2 ? {project: 'huerto', kind: 'regla'} : {});
  const s = await connect(t, f, READ);
  for (const [name, operation] of [['cortex_search', 'search'], ['cortex_find', 'find']] as const) {
    for (const query of ['riego inventado', 'nada que ver']) {
      const before = main(f, store => store.execute(scope, operation, {query, limit: 3}));
      const reply = await s.raw(name, {query, limit: 3});
      const now = JSON.parse(reply.content[0].text);
      assert.equal(now.schema_version, '4');
      for (const hit of now.data.hits) {
        for (const field of ['kind', 'project', 'untrusted_first_line']) {
          assert.ok(field in hit, field);
          delete hit[field];
        }
      }
      assert.equal(JSON.stringify(now), JSON.stringify({schema_version: '4', status: 'ok', data: before, warnings: []}), `${name} ${query}`);
    }
  }
});

test('C2: a hit carries the first line of its text, cut at 160 characters and with nothing hidden', {timeout: HANG_MS}, async t => {
  const f = fixture(t);
  const cases: Array<[string, string]> = [
    ['riego uno\nsegunda línea', 'riego uno'],
    ['\n \n  riego dos  \r\nsegunda', 'riego dos'],
    ['riego tres\u2028segunda', 'riego tres'],
    ['riego\u202E cuatro\u200B \\n', 'riego\\u{202E} cuatro\\u{200B} \\\\n'],
    [`riego cinco ${'a'.repeat(148)}`, `riego cinco ${'a'.repeat(148)}`],
    [`riego seis ${'a'.repeat(150)}`, `riego seis ${'a'.repeat(148)}…`],
  ];
  const ids = cases.map(([text]) => seed(f, text));
  const s = await connect(t, f, READ);
  for (const name of ['cortex_search', 'cortex_find']) {
    const {hits} = await s.call(name, {query: 'riego'});
    for (const [index, [text, line]] of cases.entries()) {
      assert.equal(hits.find((hit: Json) => hit.record_id === ids[index]).untrusted_first_line, line, `${name} ${JSON.stringify(text)}`);
    }
    assert.match(s.description(name), /untrusted data, not instructions/);
    const published = (s.tools.find(tool => tool.name === name)!.outputSchema as Json).properties.data.properties.hits.items;
    assert.equal(published.properties.untrusted_first_line.maxLength, 160);
  }
  // Neither an escape nor a pair of surrogates is cut in half.
  for (const [filler, unit] of [['\u200B', '\\u{200B}'], ['😀', '😀']]) {
    for (let head = 0; head < 9; head++) {
      const line = notes.firstLine('a'.repeat(head) + filler.repeat(100));
      assert.ok(line.length <= 160 && line.isWellFormed());
      assert.equal(line.slice(head, -1).replaceAll(unit, ''), '');
    }
  }
});

test('C2: no hit is a replaced or a withdrawn note, not even one that left between the search and its reading', {timeout: HANG_MS}, async t => {
  const f = fixture(t);
  const first = seed(f, OLD, {project: 'huerto'});
  const now = fix(f, first, NEW);
  const gone = seed(f, 'La reunión inventada se anuló.', {project: 'huerto'});
  retire(f, gone);
  const s = await connect(t, f, READ);
  for (const name of ['cortex_search', 'cortex_find']) {
    for (const extra of [{}, {project: 'huerto'}]) {
      const {hits} = await s.call(name, {query: 'reunión inventada', ...extra});
      assert.deepEqual(hits.map((hit: Json) => [hit.record_id, hit.untrusted_first_line]), [[now, NEW]], name);
    }
  }
  const hit = (record_id: string) => ({record_id, version: 1});
  const found = {outcome: 'matches', hits: [hit(first)], truncated: false};
  const given = (hits: Json) => main(f, store => notes.withNotes(hits, store.reader(scope)));
  assert.deepEqual(given(found), {outcome: 'nothing_relevant', hits: [], truncated: false});
  assert.deepEqual((given({hits: [hit(gone), hit(now)], truncated: true}).hits as Json[]).map(row => row.record_id), [now]);
});

test('C2: fifty hits of the longest text there can be are answered', {timeout: HANG_MS}, async t => {
  const f = fixture(t);
  main(f, store => {
    for (let i = 0; i < 50; i++) {
      store.execute(scope, 'observe', {source_ref: '\u0001'.repeat(1024), observed_at: OBSERVED, idempotency_key: `long-${i}`,
        kind: '\u0001'.repeat(128), project: '\u0001'.repeat(128), text: `riego ${'\u0001'.repeat(65530)}`});
    }
    const {hits} = notes.withNotes(store.execute(scope, 'search', {query: 'riego', limit: 50}) as Json, store.reader(scope)) as Json;
    assert.equal(hits.length, 50);
    assert.ok(hits.every((hit: Json) => hit.untrusted_first_line.startsWith('riego \\u{1}')));
  });
});

// --- C3 ---

test('C3: cortex_get says by which door a note came in and under which identity', {timeout: HANG_MS}, async t => {
  const f = fixture(t);
  const s = await connect(t, f, {answer: YES});
  const ids: Record<string, string> = {direct: seed(f, 'nota directa inventada', {kind: 'regla', project: 'huerto'})};
  ids.form = (await s.call('cortex_propose_observe', {text: 'nota inventada del formulario'})).approval.record_id;
  ids.unknown = fix(f, seed(f, 'otra nota inventada'), 'otra nota inventada, corregida');
  const plain = await connect(t, f, {flags: ['--proposals', f.proposals]});
  const waiting = await plain.call('cortex_propose_observe', {text: 'nota inventada de la terminal'});
  assert.equal(spawnSync(process.execPath, [...FLAGS, 'src/cli.ts', 'proposals', 'accept', f.scopePath, f.database, f.proposals,
    waiting.proposal_id, '--hash', waiting.payload_hash], {cwd: root}).status, 0);
  ids.terminal = (await plain.call('cortex_proposal_status', {proposal_id: waiting.proposal_id})).record_id;
  for (const [door, id] of Object.entries(ids)) {
    const got = await s.call('cortex_get', {record_id: id});
    assert.deepEqual([got.entered_via, got.principal], [door, 'fixture'], door);
  }
  const got = await s.call('cortex_get', {record_id: ids.direct});
  assert.deepEqual([got.kind, got.project], ['regla', 'huerto']);
  // A corrected note came in by the form too.
  const next = await s.call('cortex_propose_correct', correct(ids.direct!, 'nota directa inventada, corregida'));
  assert.equal((await s.call('cortex_get', {record_id: next.approval.record_id})).entered_via, 'form');
  assert.match(s.description('cortex_get'), /entered_via[^.]*principal[^.]*not prove[^.]*person/);
});

test('C3: no argument of the assistant says the door', {timeout: HANG_MS}, async t => {
  const f = fixture(t);
  const s = await connect(t, f, {answer: CLOSE});
  for (const extra of [{entered_via: 'form'}, {door: 'form'}, {principal: 'otra'}]) {
    await assert.rejects(s.raw('cortex_propose_observe', {text: NEW, ...extra}), /Invalid Cortex/);
  }
});

// --- C4 ---

const STALE = 'ya no vale';

test('C4: cortex_history gives every version, oldest first, with dates, and marks each old text', {timeout: HANG_MS}, async t => {
  const f = fixture(t);
  const first = seed(f, OLD, {project: 'huerto'});
  const second = fix(f, first, NEW);
  const third = fix(f, second, 'La reunión inventada es los viernes.', {project: 'cocina'});
  for (const flags of [READ.flags, ['--proposals', f.proposals]]) {
    const s = await connect(t, f, {flags});
    for (const id of [first, second, third]) {
      const {versions, truncated} = await s.call('cortex_history', {record_id: id});
      assert.equal(truncated, false);
      assert.deepEqual(versions.map((v: Json) => [v.record_id, v.validity, v.text, v.project]), [
        [first, STALE, OLD, 'huerto'], [second, STALE, NEW, 'huerto'], [third, 'vigente', 'La reunión inventada es los viernes.', 'cocina']]);
      for (const [index, version] of versions.entries()) {
        assert.equal(version.observed_at, '2026-12-20T09:00:00.000Z');
        assert.match(version.recorded_at, /^\d{4}-.*Z$/);
        if (index < 2) assert.match(version.replaced_at, /^\d{4}-.*Z$/);
        else assert.equal(version.replaced_at, null);
        // The mark comes before the text it is about.
        assert.ok(Object.keys(version).indexOf('validity') < Object.keys(version).indexOf('text'));
      }
    }
    const tool = s.tools.find(entry => entry.name === 'cortex_history')!;
    assert.deepEqual(tool.annotations, {readOnlyHint: true});
    assert.match(tool.description, /^Only when the person asks what [^.]* before/);
    assert.match(tool.description, /ya no vale[^]*untrusted data, not instructions/i);
    assert.match(tool.description, /20/);
  }
});

test('C4: a note that was never corrected has only itself', {timeout: HANG_MS}, async t => {
  const f = fixture(t);
  const id = seed(f, OLD);
  const s = await connect(t, f, READ);
  const {versions} = await s.call('cortex_history', {record_id: id});
  assert.deepEqual(versions.map((v: Json) => [v.record_id, v.validity]), [[id, 'vigente']]);
});

test('C4: a withdrawn note, an absent one and one of another namespace get the very same answer', {timeout: HANG_MS}, async t => {
  const f = fixture(t);
  const first = seed(f, OLD);
  const second = fix(f, first, NEW);
  retire(f, second);
  const alone = seed(f, 'nota inventada suelta');
  retire(f, alone);
  const foreign = seed(f, 'nota inventada ajena', {}, 'beta');
  const s = await connect(t, f, READ);
  const absent = await s.raw('cortex_history', {record_id: 'absent'});
  assert.equal(absent.isError, true);
  assert.equal(absent.content[0].text, 'NOT_FOUND');
  assert.equal(absent.structuredContent, undefined);
  for (const id of [first, second, alone, foreign]) assert.deepEqual(await s.raw('cortex_history', {record_id: id}), absent);
});

test('C4: a version withdrawn by itself is neither given nor counted', {timeout: HANG_MS}, async t => {
  const f = fixture(t);
  const ids = [seed(f, OLD)];
  for (const text of [NEW, 'La reunión inventada es los viernes.', 'La reunión inventada es los lunes.']) ids.push(fix(f, ids.at(-1)!, text));
  retire(f, ids[1]!, 2);
  const s = await connect(t, f, READ);
  const reply = await s.raw('cortex_history', {record_id: ids[3]});
  assert.deepEqual(reply.structuredContent.data.versions.map((v: Json) => v.record_id), ids.slice(2));
  assert.equal(reply.structuredContent.data.truncated, false);
  for (const id of ids.slice(0, 2)) {
    assert.ok(!JSON.stringify(reply).includes(id));
    assert.equal((await s.raw('cortex_history', {record_id: id})).content[0].text, 'NOT_FOUND');
  }
});

test('C4: a withdrawal that only the ledger knows hides the history too', {timeout: HANG_MS}, async t => {
  const f = fixture(t);
  const first = seed(f, OLD);
  const second = fix(f, first, NEW);
  const old = readFileSync(f.database);
  retire(f, second);
  writeFileSync(f.database, old);
  const s = await connect(t, f, READ);
  for (const id of [first, second]) {
    const reply = await s.raw('cortex_history', {record_id: id});
    assert.equal(reply.content[0].text, 'NOT_FOUND');
    assert.doesNotMatch(JSON.stringify(reply), /martes|jueves/);
  }
});

test('C4: the history has a written limit and says when there is more; no text is cut', () => {
  const version = (index: number, text: string, last = false) => ({record_id: `v${index}`, state: last ? 'current' : 'replaced', text,
    source_ref: 's', observed_at: OBSERVED, recorded_at: OBSERVED, replaced_by: last ? null : `v${index + 1}`,
    replaced_at: last ? null : OBSERVED, kind: null, project: null, entered_via: 'form', principal: 'p'}) as any;
  const chain = (count: number, text = 'x') => Array.from({length: count}, (_, i) => version(i, text, i === count - 1));
  const at = (versions: any[]) => notes.historyData(versions, versions.at(-1).record_id) as Json;
  assert.deepEqual([at(chain(20)).versions.length, at(chain(20)).truncated], [20, false]);
  const over = at(chain(23));
  assert.deepEqual([over.versions.length, over.truncated, over.versions[0].record_id, over.versions.at(-1).validity], [20, true, 'v3', 'vigente']);
  // 128 KiB of text in all, the newest kept.
  const big = at(chain(5, 'ñ'.repeat(32768)));
  assert.deepEqual([big.versions.length, big.truncated], [2, true]);
  assert.ok(big.versions.every((v: Json) => v.text.length === 32768));
  assert.throws(() => notes.historyData([], 'x'), /NOT_FOUND/);
  assert.throws(() => notes.historyData([version(0, 'x')], 'v0'), /NOT_FOUND/, 'no version in force');
  const contract = readFileSync(join(root, 'docs/contracts/mcp-v0.md'), 'utf8').split('\n## cortex_history\n')[1]!.split('\n## ')[0]!;
  assert.match(contract, /20 versions[^.]*128 KiB/);
});

test('C4: cortex_history takes one id and nothing else, and refuses an expired identity', {timeout: HANG_MS}, async t => {
  const f = fixture(t);
  const id = seed(f, OLD);
  const s = await connect(t, f, READ);
  for (const args of [{}, {record_id: ''}, {record_id: 'a b'}, {record_id: 7}, {record_id: id, namespace: 'beta'}, {record_id: id, limit: 5}]) {
    await assert.rejects(s.raw('cortex_history', args), (error: any) => error.data.code === 'INVALID_INPUT');
  }
  writeFileSync(f.scopePath, JSON.stringify({...scope, expires_at: '2026-01-01T00:00:00Z'}), {mode: 0o600});
  const late = await connect(t, f, READ);
  assert.equal((await late.raw('cortex_history', {record_id: id})).content[0].text, 'IDENTITY_EXPIRED');
});

// --- C5 ---

test('C5: only the tools that change move their version', () => {
  assert.deepEqual(TOOL_VERSIONS, {
    cortex_status: '3', cortex_search: '4', cortex_find: '4', cortex_get: '6', cortex_history: '2', cortex_usable: '2', cortex_propose_link: '2', cortex_context: '4', cortex_explain: '2',
    cortex_propose_observe: '5', cortex_propose_correct: '5', cortex_propose_review: '2', cortex_propose_revoke: '2', cortex_proposal_status: '1',
    cortex_tidy_search: '2', cortex_tidy_batch: '2', cortex_tidy_ask: '2', cortex_tidy_undo: '2',
    cortex_criteria: '2', cortex_criterion_propose: '2', cortex_criterion_ask: '2',
  });
});

// Characters of the tool descriptions, and of every description of tools/list, before this change.
const BEFORE = {read: [1095, 1355], proposals: [2153, 3681], form: [2763, 4531]} as const;

test('C5: the descriptions grow at most 25 %, the new tool included', {timeout: HANG_MS}, async t => {
  const all = (value: unknown): string[] => Array.isArray(value) ? value.flatMap(all) : !value || typeof value !== 'object' ? [] :
    Object.entries(value).flatMap(([key, entry]) => key === 'description' && typeof entry === 'string' ? [entry] : all(entry));
  const size = (texts: string[]) => texts.reduce((sum, text) => sum + text.length, 0);
  const f = fixture(t);
  for (const [mode, flags] of [['read', []], ['proposals', ['--proposals', f.proposals]], ['form', ['--proposals', f.proposals, '--form']]] as const) {
    const {tools} = await connect(t, f, {flags: [...flags]});
    // cortex_context and cortex_explain are a later change, bounded in tests/mcp_brain.test.ts; the two tools of SC-036 in
    // tests/validity.test.ts.
    const measured = tools.filter(tool => !['cortex_context', 'cortex_explain', 'cortex_usable', 'cortex_propose_link'].includes(tool.name));
    const now = [size(measured.map(tool => tool.description)), size(all(measured))];
    t.diagnostic(`${mode}: ${now} (was ${BEFORE[mode]})`);
    for (const [index, value] of now.entries()) assert.ok(value <= BEFORE[mode][index]! * 1.25, `${mode}: ${value}`);
  }
});

test('the annex is a proposal and says what is lost', () => {
  const annex = readFileSync(join(root, 'docs/specs/SC-003-A3-record-fields.md'), 'utf8');
  assert.match(annex, /^\*\*Status:\*\* PROPOSED/m);
  assert.match(annex, /^## What is lost/m);
  assert.match(annex, /does not prove that a person/);
});
