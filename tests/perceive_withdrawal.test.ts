// SC-030: a sentence of a note that is withdrawn does not come back as a proposal, whenever the withdrawal happens and
// whatever is busy then. The model is the made-up one of tests/support. Invented data only.
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, before, test, type TestContext } from 'node:test';
import { examNotice, takeExam } from '../src/model_exam.ts';
import { perceive, preparePerceive } from '../src/perceive.ts';
import { ProposalStore } from '../src/proposal_store.ts';
import { Store } from '../src/store.ts';
import { HANG_MS } from './support/hang.ts';
import { modelServer } from './support/model_server.ts';
import { proposalsFixture, scope, type Json } from './support/proposals.ts';

const PROJECT = 'Taller';
const DELIVERY = 'El proveedor entrega los martes.';
const KEY = 'La llave del almacén la tiene Ría.';
const NOTE = `Apunte del almacén. ${DELIVERY} Siempre por la mañana.`;

let server: Awaited<ReturnType<typeof modelServer>>;
let config = '', passed = '';
before(async () => {
  server = await modelServer('knows');
  config = JSON.stringify({provider: 'local', model: 'modelo-inventado-1', endpoint: server.endpoint, context_tokens: 32_000,
    allowed_projects: [PROJECT], max_calls_per_pass: 1000, max_calls_per_month: 100_000, max_tokens_per_pass: 10_000_000,
    max_tokens_per_month: 1_000_000_000});
  const dir = mkdtempSync(join(tmpdir(), 'cortex-perceive-withdrawal-'));
  try {
    const configPath = join(dir, 'model.json');
    writeFileSync(configPath, config, {mode: 0o600});
    await takeExam({configPath, yes: examNotice(configPath).fingerprint});
    passed = readFileSync(configPath + '.exam.json', 'utf8');
  } finally { rmSync(dir, {recursive: true, force: true}); }
});
after(() => server.close());

function fixture(t: TestContext) {
  const f = proposalsFixture(t);
  const configPath = join(f.dir, 'model.json');
  writeFileSync(configPath, config, {mode: 0o600});
  writeFileSync(configPath + '.exam.json', passed, {mode: 0o600});
  const file = join(f.dir, 'acta.txt');
  writeFileSync(file, `Acta del taller\n\n${DELIVERY}\n${KEY}\n`);
  server.seen.length = 0;
  server.become('say:' + JSON.stringify({sentences: [DELIVERY, KEY]}));
  const where = {configPath, scopePath: f.scopePath, database: f.database, proposals: f.proposals, file, project: PROJECT, max: 5};
  const pass = () => perceive(where, preparePerceive(where).notice.fingerprint);
  let keys = 0;
  const add = (text: string) => f.main(store => (store.execute(scope, 'observe', {source_ref: 'fixture:seed',
    observed_at: '2026-12-20T09:00:00Z', text, project: PROJECT, idempotency_key: `n${keys++}`}) as Json).record_id as string);
  const revoke = (id: string) => f.main(store => store.execute(scope, 'revoke',
    {record_id: id, expected_version: 1, reason: 'made up', idempotency_key: `r-${id}`}));
  // Runs `use` when the next request reaches the model, before it is answered.
  const onRequest = (use: () => void) => {
    const listener = () => { server.server.off('request', listener); use(); };
    server.server.prependListener('request', listener);
    t.after(() => { server.server.off('request', listener); });
  };
  const all = () => f.queue(store => store.list().map(item => store.show(item.proposal_id)));
  const pending = () => all().filter(item => item.state === 'PENDING').map(item => item.payload!.text as string);
  return {...f, where, pass, add, revoke, onRequest, all, pending};
}

test('C6: a sentence of a note that is withdrawn while the model answers is not proposed', {timeout: HANG_MS}, async t => {
  const f = fixture(t);
  const id = f.add(NOTE);
  f.onRequest(() => { f.revoke(id); });
  const done = await f.pass();
  assert.deepEqual(f.pending(), [KEY]);
  assert.equal(done.out.withdrawn, 1);
});

test('C6: a note saved and withdrawn while the model answers cannot be told apart: nothing is proposed, and the pass may be made again',
  {timeout: HANG_MS}, async t => {
    const f = fixture(t);
    f.onRequest(() => { f.revoke(f.add(NOTE)); });
    const done = await f.pass();
    assert.deepEqual(f.pending(), []);
    assert.equal(done.out.withdrawn, 2);
    assert.equal((await f.pass()).added, 2);
  });

test('C6: nothing can be withdrawn between the last look and the proposals', {timeout: HANG_MS}, async t => {
  const f = fixture(t);
  const id = f.add(NOTE);
  const create = ProposalStore.prototype.create;
  const tried: string[] = [];
  t.mock.method(ProposalStore.prototype, 'create', function (this: ProposalStore, ...args: Parameters<typeof create>) {
    if (tried.length === 0) {
      const other = new DatabaseSync(f.database);
      try {
        other.exec('BEGIN IMMEDIATE');
        other.exec('ROLLBACK');
        tried.push('a writer got in');
      } catch { tried.push('held'); } finally { other.close(); }
    }
    return create.apply(this, args);
  });
  await f.pass();
  assert.deepEqual(tried, ['held']);
  // And what was proposed goes with the note.
  f.revoke(id);
  assert.deepEqual(f.pending(), [KEY]);
});

test('C6: a store that cannot even be read while a note is withdrawn lets nothing of that space be accepted', {timeout: HANG_MS}, async t => {
  const f = fixture(t);
  const id = f.add(NOTE);
  await f.pass();
  const proposal = f.all().find(item => item.payload?.text === DELIVERY)!;
  const busy = new DatabaseSync(f.proposals);
  busy.exec('BEGIN EXCLUSIVE');
  try { f.revoke(id); } finally { busy.exec('ROLLBACK'); busy.close(); }
  const accepted = f.cli('accept', [proposal.proposal_id, '--hash', proposal.payload_hash]);
  assert.match(accepted.stdout, /SOURCE_WITHDRAWN/, accepted.stdout + accepted.stderr);
  assert.ok(!f.main(store => JSON.stringify(store.execute(scope, 'search', {query: 'proveedor', limit: 5}))).includes(DELIVERY));
  // What could not be told apart goes too, and without its text; a new pass brings it back.
  assert.deepEqual(f.all().map(item => [item.state, item.failure_code, item.payload]),
    [['FAILED', 'SOURCE_WITHDRAWN', null], ['FAILED', 'SOURCE_WITHDRAWN', null]]);
  assert.equal((await f.pass()).added, 2);
  assert.equal(f.pending().length, 2);
});

test('C6: a note withdrawn after the yes to a proposal was read, and before it is saved, stops it', {timeout: HANG_MS}, async t => {
  const f = fixture(t);
  const id = f.add(NOTE);
  await f.pass();
  const proposal = f.all().find(item => item.payload?.text === DELIVERY)!;
  const main = new Store(f.database);
  t.after(() => main.close());
  const apply = main.acceptProposal.bind(main);
  // The proposal store is held by the yes: the withdrawal can read it and not write in it.
  t.mock.method(main, 'acceptProposal', (...args: Parameters<typeof apply>) => { f.revoke(id); return apply(...args); });
  const queue = new ProposalStore(f.proposals, {mainPath: f.database});
  t.after(() => queue.close());
  const outcome = queue.accept(proposal.proposal_id, proposal.payload_hash, scope, {main, identityExpired: () => false});
  assert.deepEqual([outcome.state, outcome.failure_code, outcome.applied], ['FAILED', 'SOURCE_WITHDRAWN', null]);
});

test('C6: a record of the stores that cannot be read lets nothing proposed from a text be accepted', {timeout: HANG_MS}, async t => {
  const f = fixture(t);
  await f.pass();
  const folder = join(process.env.CORTEX_STATE_DIR!, 'perceived');
  const mine = readdirSync(folder).map(name => join(folder, name)).filter(path => readFileSync(path, 'utf8').includes(f.proposals));
  assert.equal(mine.length, 1);
  writeFileSync(mine[0]!, '{half');
  assert.deepEqual(f.pending(), []);
});

test('two writers of the record of the stores take turns: it is written with the database held', {timeout: HANG_MS}, async t => {
  const f = fixture(t);
  const folder = join(process.env.CORTEX_STATE_DIR!, 'perceived');
  const written = () => existsSync(folder) &&
    readdirSync(folder).some(name => readFileSync(join(folder, name), 'utf8').includes(f.proposals));
  const yes = preparePerceive(f.where).notice.fingerprint;
  const writer = new DatabaseSync(f.database);
  writer.exec('BEGIN IMMEDIATE');
  try {
    await assert.rejects(perceive(f.where, yes), {code: 'UNAVAILABLE'});
  } finally { writer.exec('ROLLBACK'); writer.close(); }
  assert.ok(!written());
  assert.equal(server.seen.length, 0);
});

test('C6: a clock set back between the proposals and the withdrawal does not leave them waiting', {timeout: HANG_MS}, async t => {
  const f = fixture(t);
  const id = f.add(NOTE);
  await f.pass();
  const busy = new DatabaseSync(f.proposals);
  busy.exec('BEGIN EXCLUSIVE');
  try {
    // Only while the note is withdrawn: five minutes before the proposals were made.
    t.mock.timers.enable({apis: ['Date'], now: Date.now() - 5 * 60_000});
    f.revoke(id);
  } finally { t.mock.timers.reset(); busy.exec('ROLLBACK'); busy.close(); }
  assert.deepEqual(f.pending(), []);
});

test('C6: after a pass with the clock ahead and a withdrawal that could not read the store, what is proposed again waits',
  {timeout: HANG_MS}, async t => {
    const f = fixture(t);
    const [first, second] = [f.add(NOTE), f.add('Apunte de la llave. Nada más que contar.')];
    const unread = (id: string) => {
      const busy = new DatabaseSync(f.proposals);
      busy.exec('BEGIN EXCLUSIVE');
      try { f.revoke(id); } finally { busy.exec('ROLLBACK'); busy.close(); }
    };
    // Only while the first pass runs: five minutes ahead.
    const real = Date.now.bind(Date);
    t.mock.timers.enable({apis: ['Date'], now: real() + 5 * 60_000});
    try { await f.pass(); } finally { t.mock.timers.reset(); }
    unread(first);
    assert.deepEqual(f.pending(), []);
    assert.equal((await f.pass()).added, 2);
    assert.equal(f.pending().length, 2);
    // A later withdrawal that cannot read the store ends those too.
    unread(second);
    assert.deepEqual(f.pending(), []);
  });

test('SC-030 and the guide say that a sentence of a note withdrawn before the pass is proposed', () => {
  for (const file of ['specs/SC-030-perceive.md', 'guides/perceive.md']) {
    assert.match(readFileSync(new URL(`../docs/${file}`, import.meta.url), 'utf8'),
      /note of several sentences (was )?withdrawn before the pass/, file);
  }
});
