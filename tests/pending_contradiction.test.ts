// A hit of `search` or `find` that is in a detected contradiction nobody has answered says so. Invented data only.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { test, type TestContext } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { parseBatch, runBatch } from '../src/batch.ts';
import { Store } from '../src/store.ts';
import { applyBatch, showBatch, undo } from '../src/tidy_apply.ts';
import { type Candidate, TidyStore } from '../src/tidy_store.ts';
import { NODE_FLAGS, OBSERVED, proposalsFixture, root, scope, type Json } from './support/proposals.ts';

const AT_8 = 'El taller de bicicletas abre a las 8.';
const AT_9 = 'El taller de bicicletas abre a las 9.';
const MESSAGE = 'Hay otra nota que dice otra cosa; está en la bandeja.';

function workshop(t: TestContext) {
  const f = proposalsFixture(t);
  const open = <T>(use: (tidy: TidyStore, main: Store) => T): T => {
    const tidy = new TidyStore(f.proposals, {mainPath: f.database});
    try { return f.main(main => use(tidy, main)); } finally { tidy.close(); }
  };
  const detect = (ids: string[], kind: 'contradiction' | 'union' = 'contradiction', sentences?: Candidate['sentences']) =>
    open((tidy, main) => tidy.propose(main, scope, 'rule', [{kind, reason: kind === 'union' ? 'each_adds' : 'conflict',
      notes: ids.map(record_id => ({record_id, version: 1})), ...(sentences && {sentences})}]));
  const answer = (given: (card: Json) => Json, kind: 'contradiction' | 'union' = 'contradiction') => open((tidy, main) => {
    const shown = showBatch(tidy, main, scope, kind);
    return applyBatch(tidy, main, scope, {schema_version: 1, kind, batch_hash: shown.batch_hash,
      cards: shown.cards.map(card => ({proposal_id: card.proposal_id, card_hash: card.card_hash, ...given(card)}))}) as Json;
  });
  const waiting = () => open((tidy, main) => tidy.waiting(main, scope, 'contradiction').map(row => row.proposal_id));
  // A reader as the MCP server and the command line open it: read-only, told where the tray is.
  const reading = <T>(use: (store: Store) => T, tray: string | undefined = f.proposals): T => {
    const store = new Store(f.database, true, undefined, undefined, {tray} as never);
    try { return use(store); } finally { store.close(); }
  };
  const search = (query = 'taller de bicicletas', tray?: string) =>
    reading(store => store.execute(scope, 'search', {query, limit: 50}) as Json, tray);
  const find = (query = 'taller bicicletas', tray?: string) =>
    reading(store => store.execute(scope, 'find', {query, limit: 50}) as Json, tray);
  return {...f, open, detect, answer, waiting, reading, search, find};
}
type Workshop = ReturnType<typeof workshop>;

const flags = (reply: Json) => Object.fromEntries(reply.hits.filter((hit: Json) => hit.conflict).map((hit: Json) => [hit.record_id, hit.conflict]));
const ids = (reply: Json) => reply.hits.map((hit: Json) => hit.record_id);
const flagged = (proposal: string) => ({code: 'PENDING_CONTRADICTION', message: MESSAGE, proposal_ids: [proposal]});
const bare = (reply: Json) => ({...reply, hits: reply.hits.map(({conflict: _, ...hit}: Json) => hit)});

// Two notes that clash, both already in the tray.
function clash(t: TestContext) {
  const f = workshop(t);
  const [a, b] = [f.seed('a', AT_8), f.seed('b', AT_9)];
  const [proposal] = f.detect([a, b]).added;
  return {...f, a, b, proposal};
}

test('C1: search and find mark every hit that is in a pending contradiction, with a fixed message and the proposal', t => {
  const f = clash(t);
  for (const reply of [f.search(), f.find()]) {
    assert.deepEqual(flags(reply), {[f.a]: flagged(f.proposal), [f.b]: flagged(f.proposal)});
    assert.doesNotMatch(JSON.stringify(reply.hits.map((hit: Json) => hit.conflict)), /taller|abre/);
  }
  const only = f.search('a las 8');
  assert.deepEqual(flags(only), {[f.a]: flagged(f.proposal)});
});

test('C1: the steps of a batch of reads carry the same mark', t => {
  const f = clash(t);
  const reply = f.reading(store => store.reader(scope).batch({schema_version: 1, steps: [
    {op: 'search', query: 'a las 9', limit: 5}, {op: 'find', query: 'taller bicicletas', limit: 5, text: true}]}) as Json);
  assert.deepEqual(flags(reply.steps[0]), {[f.b]: flagged(f.proposal)});
  assert.deepEqual(flags(reply.steps[1]), {[f.a]: flagged(f.proposal), [f.b]: flagged(f.proposal)});
});

test('C1: the command line marks them when CORTEX_PROPOSALS_DB names the tray', t => {
  const f = clash(t);
  const run = (command: string, input: Json, env: Json) => {
    const done = spawnSync(process.execPath, [...NODE_FLAGS, 'src/cli.ts', command, f.scopePath, f.database],
      {cwd: root, encoding: 'utf8', input: JSON.stringify(input), env: {...process.env, ...env}});
    assert.equal(done.status, 0, done.stderr);
    return JSON.parse(done.stdout);
  };
  const named = {CORTEX_PROPOSALS_DB: f.proposals};
  assert.deepEqual(flags(run('search', {query: 'a las 8', limit: 5}, named)), {[f.a]: flagged(f.proposal)});
  assert.deepEqual(Object.keys(flags(run('find', {query: 'taller bicicletas', limit: 5}, named))).sort(), [f.a, f.b].sort());
  const read = run('read', {schema_version: 1, steps: [{op: 'search', query: 'a las 9', limit: 5}]}, named);
  assert.deepEqual(flags(read.steps[0]), {[f.b]: flagged(f.proposal)});
  assert.deepEqual(flags(run('search', {query: 'a las 8', limit: 5}, {CORTEX_PROPOSALS_DB: ''})), {});
});

test('C2: the mark changes neither which notes come nor their order, and does not bring the other one', t => {
  const f = workshop(t);
  const [a, b, c] = [f.seed('a', AT_8), f.seed('b', AT_9), f.seed('c', 'El taller de bicicletas cierra los lunes.')];
  const before = [f.search(), f.find(), f.search('a las 8')];
  const [proposal] = f.detect([a, b]).added;
  const after = [f.search(), f.find(), f.search('a las 8')];
  // Both sides go through `bare`, which also makes plain objects of the rows.
  assert.deepEqual(after.map(bare), before.map(bare));
  assert.deepEqual(ids(after[2]), [a]);
  assert.doesNotMatch(JSON.stringify(after[2]), new RegExp(b));
  assert.deepEqual(flags(after[0]), {[a]: flagged(proposal), [b]: flagged(proposal)});
  assert.equal(after[0].hits.find((hit: Json) => hit.record_id === c).conflict, undefined);
});

test('C2: a note in two contradictions names both, and each of the others its own', t => {
  const f = clash(t);
  const c = f.seed('c', 'El taller de bicicletas abre a las 10.');
  const [second] = f.detect([f.a, c]).added;
  const found = flags(f.search());
  assert.deepEqual(found[f.a].proposal_ids, [f.proposal, second]);
  assert.deepEqual([found[f.b].proposal_ids, found[c].proposal_ids], [[f.proposal], [second]]);
});

// Retired or set aside after the contradiction was detected: nobody has looked at the tray since.
const leave = {
  retired: (f: Workshop, id: string) => f.main(store => store.execute(scope, 'revoke',
    {record_id: id, expected_version: 1, reason: 'dato sintético', idempotency_key: `r-${id}`})),
  'set aside': (f: Workshop, id: string) => f.main(store => store.setAside(scope, 'set_aside', {record_id: id, expected_version: 1}, true)),
};
for (const [how, away] of Object.entries(leave)) {
  test(`C3: when the other note is ${how} after the detection, nothing is said and nothing names it`, t => {
    for (const gone of ['a', 'b'] as const) {
      const f = clash(t);
      const [out, stays] = gone === 'a' ? [f.a, f.b] : [f.b, f.a];
      assert.deepEqual(Object.keys(flags(f.search())).sort(), [f.a, f.b].sort());
      away(f, out);
      for (const reply of [f.search(), f.find()]) {
        assert.deepEqual(ids(reply), [stays]);
        assert.deepEqual(flags(reply), {});
        assert.doesNotMatch(JSON.stringify(reply), new RegExp(`${out}|${f.proposal}`));
      }
    }
  });
}

test('C3: a contradiction with a note that was already retired never enters, and says nothing', t => {
  const f = workshop(t);
  const [a, b] = [f.seed('a', AT_8), f.seed('b', AT_9)];
  leave.retired(f, b);
  assert.equal(f.detect([a, b]).not_in_force, 1);
  assert.deepEqual(flags(f.search()), {});
});

test('C4: keeping one, or neither, or setting one aside, takes the mark away', t => {
  for (const given of [(card: Json) => ({answer: 'keep', record_id: card.notes[0].record_id}),
    (card: Json) => ({answer: 'set_aside', record_id: card.notes[1].record_id}), () => ({answer: 'neither'})]) {
    const f = clash(t);
    assert.notDeepEqual(flags(f.search()), {});
    assert.equal(f.answer(given).applied, 1);
    assert.deepEqual([flags(f.search()), flags(f.find())], [{}, {}]);
  }
});

test('C4: joining the two takes the mark away', t => {
  const f = workshop(t);
  // Only notes of one known project are joined.
  const add = (key: string, text: string) => f.main(store => (store.execute(scope, 'observe',
    {source_ref: `fixture:${key}`, observed_at: OBSERVED, text, project: 'taller', idempotency_key: key}) as Json).record_id as string);
  const [a, b] = [add('a', 'El taller abre a las 8. El taller tiene banco de trabajo.'),
    add('b', 'El taller abre a las 9. El taller presta herramientas.')];
  assert.equal(f.detect([a, b], 'union', [{record_id: a, sentence: 1}, {record_id: a, sentence: 2}, {record_id: b, sentence: 2}]).added.length, 1);
  f.detect([a, b]);
  assert.notDeepEqual(flags(f.search('taller')), {});
  assert.equal(f.answer(() => ({answer: 'join'}), 'union').applied, 1);
  assert.deepEqual(flags(f.search('taller')), {});
});

for (const no of ['both', 'reject']) {
  test(`C4: «${no}» is remembered until one of the two notes changes`, t => {
    const f = clash(t);
    f.answer(() => ({answer: no}));
    assert.deepEqual(flags(f.search()), {});
    assert.equal(f.detect([f.b, f.a]).answered_before, 1);
    assert.deepEqual(flags(f.search()), {});
    const changed = f.main(store => runBatch(store, scope, parseBatch({schema_version: 1, retire: [], observe: [{source_ref: 'fixture:c',
      observed_at: OBSERVED, text: 'El taller de bicicletas abre a las 10.', idempotency_key: 'c',
      replaces: [{record_id: f.b, expected_version: 1}]}]}))).observe[0].record_id as string;
    const [proposal] = f.detect([f.a, changed]).added;
    assert.deepEqual(flags(f.search()), {[f.a]: flagged(proposal), [changed]: flagged(proposal)});
  });
}

test('C4: undoing the answer brings the mark back, with a card that waits and can be answered', t => {
  const f = clash(t);
  const reply = f.answer(card => ({answer: 'keep', record_id: card.notes[0].record_id}));
  assert.deepEqual(flags(f.search()), {});
  assert.equal(f.open((tidy, main) => undo(tidy, main, scope, reply.batch_id, true)).cards[0].outcome, 'undone');
  const [again, ...more] = f.waiting();
  assert.deepEqual(more, []);
  assert.deepEqual(flags(f.search()), {[f.a]: flagged(again), [f.b]: flagged(again)});
  assert.equal(f.open((tidy, main) => undo(tidy, main, scope, reply.batch_id, true)).cards[0].outcome, 'already_undone');
  assert.deepEqual(f.waiting(), [again]);
  assert.equal(f.answer(() => ({answer: 'both'})).cards[0].outcome, 'recorded');
  assert.deepEqual(flags(f.search()), {});
});

test('C5: nothing relevant, an answer and an answer with a pending contradiction differ, and none grades it', t => {
  const f = clash(t);
  f.seed('c', 'La biblioteca presta libros los martes.');
  const nothing = f.find('submarinos amarillos'), plain = f.find('biblioteca libros'), disputed = f.find();
  assert.deepEqual([nothing.outcome, nothing.hits], ['nothing_relevant', []]);
  assert.deepEqual([plain.outcome, flags(plain)], ['matches', {}]);
  assert.deepEqual([disputed.outcome, Object.keys(flags(disputed)).length], ['matches', 2]);
  const said = JSON.stringify([nothing, plain, disputed, f.search(), f.search('submarinos')]);
  assert.doesNotMatch(said, /%|por ciento|percent|seguridad|seguro|confianza|confidence|probab|certeza|certain|fiab|reliab|\b(alt[ao]|medi[ao]|baj[ao]|high|medium|low)\b/i);
});

test('C6: the tray is read once for each reply, however many hits, and nothing is written', t => {
  const f = workshop(t);
  const notes = Array.from({length: 30}, (_, i) => f.seed(`n${i}`, `El taller de bicicletas tiene el banco ${i}.`));
  for (let i = 0; i < 30; i += 2) f.detect([notes[i], notes[i + 1]]);
  let reads = 0;
  const prepare = DatabaseSync.prototype.prepare;
  t.mock.method(DatabaseSync.prototype, 'prepare', function (this: DatabaseSync, sql: string) {
    if (sql.includes('tidy_proposals')) reads++;
    return prepare.call(this, sql);
  });
  const files = () => [f.database, f.proposals].map(path => readFileSync(path).toString('base64'));
  f.reading(store => {
    // The first reads of a store may compare its index; what is counted and compared is what comes after.
    const before = files();
    for (const operation of ['search', 'find'] as const) {
      reads = 0;
      // `search` is literal and `find` goes by words.
      const reply = store.execute(scope, operation, {query: operation === 'search' ? 'taller de bicicletas' : 'taller bicicletas', limit: 50}) as Json;
      assert.deepEqual([reply.hits.length, Object.keys(flags(reply)).length, reads], [30, 30, 1]);
    }
    reads = 0;
    store.reader(scope).batch({schema_version: 1, steps: [{op: 'search', query: 'banco', limit: 50}, {op: 'find', query: 'taller bicicletas', limit: 50}]});
    assert.equal(reads, 1);
    assert.deepEqual(files(), before);
  });
});

test('a tray that is not there says nothing and is not created; one that cannot be read is said on standard error', t => {
  const f = clash(t);
  const missing = `${f.dir}/none.sqlite`;
  assert.deepEqual(flags(f.search(undefined, missing)), {});
  assert.equal(existsSync(missing), false);
  const written: string[] = [];
  t.mock.method(process.stderr, 'write', (line: string) => { written.push(line); return true; });
  chmodSync(f.proposals, 0o644);
  const reply = f.search();
  assert.deepEqual([ids(reply).length, flags(reply)], [2, {}]);
  assert.deepEqual(written, ['{"warning":"CONTRADICTIONS_NOT_CHECKED"}\n']);
});

test('the tray of another person or namespace marks nothing', t => {
  const f = clash(t);
  const reply = f.reading(store => store.execute({...scope, principal: 'other'}, 'search', {query: 'taller', limit: 5}) as Json);
  assert.deepEqual([ids(reply).length, flags(reply)], [2, {}]);
});

test('C7: over MCP the mark is an optional field of the published schema, in the same version', async t => {
  const f = clash(t);
  const connect = async (extra: string[]) => {
    const client = new Client({name: 'cortex-conflict-test', version: '1.0.0'});
    t.after(() => client.close());
    await client.connect(new StdioClientTransport({command: process.execPath, cwd: root, stderr: 'pipe',
      env: {...process.env} as Record<string, string>, args: [...NODE_FLAGS, 'src/mcp.ts', f.scopePath, f.database, ...extra]}));
    return client;
  };
  const withTray = await connect(['--proposals', f.proposals]);
  const {tools} = await withTray.listTools();
  for (const [name, query] of [['cortex_search', 'a las 8'], ['cortex_find', 'taller bicicletas']]) {
    const schema = tools.find(tool => tool.name === name)!.outputSchema as Json;
    const hit = schema.properties.data.properties.hits.items;
    assert.deepEqual(Object.keys(hit.properties.conflict.properties).sort(), ['code', 'message', 'proposal_ids']);
    assert.ok(!hit.required.includes('conflict'));
    // The client validates the reply against the schema it was given.
    const reply = await withTray.callTool({name, arguments: {query, limit: 5}}) as Json;
    assert.equal(reply.structuredContent.schema_version, '1');
    assert.deepEqual(flags(reply.structuredContent.data)[f.a], flagged(f.proposal));
  }
  const without = await connect([]);
  await without.listTools();
  const reply = await without.callTool({name: 'cortex_search', arguments: {query: 'a las 8', limit: 5}}) as Json;
  assert.deepEqual(flags(reply.structuredContent.data), {});
});
