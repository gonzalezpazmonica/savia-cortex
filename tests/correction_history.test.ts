// SC-008 annex A3: a corrected text is kept as history, only a withdrawal erases it, and neither is left halfway
// by a cut. Invented data only.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { appendFileSync, copyFileSync, existsSync, linkSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test, type TestContext } from 'node:test';
import { ProposalStore } from '../src/proposal_store.ts';
import { Store } from '../src/store.ts';
import { NODE_FLAGS, OBSERVED, observeInput, proposalsFixture, revokeInput, root, scope, type Json } from './support/proposals.ts';

const FIRST = 'El invernadero de prueba se riega los martes';
const SECOND = 'El invernadero de prueba se riega los jueves';
const THIRD = 'El invernadero de prueba se riega los viernes';

type Fixture = ReturnType<typeof proposalsFixture>;
type Receipt = {proposal_id: string; payload_hash: string};
type Ended = {status: number | null; stdout: string; stderr: string};

const reply = (run: Ended) => {
  assert.equal(run.status, 0, run.stderr);
  return JSON.parse(run.stdout) as Json;
};
const accept = (f: Fixture, p: Receipt, extra: string[] = []) =>
  f.cli('accept', [p.proposal_id, '--hash', p.payload_hash, '--json', ...extra]);
const correction = (record_id: string, text: string, key: string): Json => ({record_id, expected_version: 1, text,
  reason: 'cambió el turno', provenance: {source_ref: 'fixture:client', observed_at: OBSERVED}, idempotency_key: key});
// The key is kept with the proposal, so it never repeats the text.
const correct = (f: Fixture, id: string, text: string, key = `c-${id}`): string =>
  reply(accept(f, f.propose('correct' as 'observe', correction(id, text, key)))).applied.record_id;
const observe = (text: string, key: string) => ({source_ref: 'fixture:again', observed_at: OBSERVED, text, idempotency_key: key});
const revoke = (id: string, version: number, key = `r-${id}`) =>
  ({record_id: id, expected_version: version, reason: 'sintético', idempotency_key: key});

// A note corrected twice: the ids of its three versions, oldest first.
function chain(t: TestContext) {
  const f = proposalsFixture(t);
  const first = f.seed('first', FIRST);
  const second = correct(f, first, SECOND);
  const third = correct(f, second, THIRD);
  return {f, ids: [first, second, third]};
}

// What a reader without permission to write is given.
function reading<T>(f: Fixture, use: (store: Store) => T): T {
  const store = new Store(f.database, true);
  try { return use(store); } finally { store.close(); }
}
const current = (f: Fixture, id: string) =>
  reading(f, store => (store.execute(scope, 'get', {record_id: id}) as {text: string | null}).text);
const texts = (f: Fixture, id: string) => reading(f, store => store.history(scope.namespace, id).map(version => version.text));
const withText = (f: Fixture, id: string) => reply(f.cli('history', [id, '--with-text', '--json'])).versions as Json[];

const ledger = (f: Fixture) => readFileSync(f.database + '.withdrawn', 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line) as Json);
const marked = (f: Fixture) => ledger(f).filter(line => line.mark !== undefined).map(line => String(line.id)).sort();

// No file beside the database, the proposal store included, holds the bytes of the text.
function erased(f: Fixture, ...gone: string[]) {
  for (const name of readdirSync(f.dir).filter(name => name.includes('.sqlite'))) {
    const bytes = readFileSync(join(f.dir, name));
    for (const text of gone) assert.equal(bytes.includes(Buffer.from(text)), false, `${name} holds «${text}»`);
  }
}

test('C1: of the corrected note stay its text, its source, its dates and which one replaced it', t => {
  const f = proposalsFixture(t);
  const first = f.seed('first', FIRST);
  const before = f.main(store => store.execute(scope, 'get', {record_id: first})) as Json;
  const second = correct(f, first, SECOND);
  const [old, now] = withText(f, first);
  assert.deepEqual([old.record_id, old.state, old.text.exact, old.source_ref, old.observed_at, old.recorded_at, old.replaced_by],
    [first, 'replaced', FIRST, before.source_ref, before.observed_at, before.recorded_at, second]);
  assert.match(old.replaced_at, /^\d{4}-\d\d-\d\dT/);
  assert.deepEqual([now.record_id, now.state, now.text.exact, now.replaced_by, now.replaced_at],
    [second, 'current', SECOND, null, null]);
});

test('C1: before the yes, the view says that the old text is kept as history', t => {
  const f = proposalsFixture(t);
  const p = f.propose('correct' as 'observe', correction(f.seed('first', FIRST), SECOND, 'c'));
  const human = f.cli('show', [p.proposal_id]).stdout;
  assert.match(human, /se conserva como historia/);
  assert.doesNotMatch(human, /Se borra el texto|no se puede recuperar/);
  assert.match(f.cli('accept', [p.proposal_id, '--hash', p.payload_hash]).stdout, /se conserva como historia/);
});

test('C1: a ledger that could not take the line stops the correction before it changes anything', t => {
  const f = proposalsFixture(t);
  const first = f.seed('first', FIRST);
  const p = f.propose('correct' as 'observe', correction(first, SECOND, 'c'));
  linkSync(f.database + '.withdrawn', join(f.dir, 'other-name'));
  const run = accept(f, p);
  assert.equal(run.status, 1);
  assert.match(run.stderr, /WITHDRAWAL_LEDGER_LINKED/);
  assert.equal(current(f, first), FIRST);
  assert.deepEqual(texts(f, first), [FIRST]);
});

test('C2: no read of today gives the old text', t => {
  const {f, ids} = chain(t);
  const claim = f.main(store => store.execute(scope, 'claim_add', {statement: 'riego', idempotency_key: 'k',
    support: [{record_id: ids[2], group: 'g'}]})) as {claim_id: string};
  for (const readOnly of [true, false]) {
    const store = new Store(f.database, readOnly);
    try {
      const all: unknown[] = [store.execute(scope, 'export', {}), store.sameText(scope.namespace, FIRST),
        store.supersessions(scope.namespace), store.execute(scope, 'status', {})];
      for (const word of ['martes', 'jueves']) {
        assert.deepEqual((store.execute(scope, 'search', {query: word, limit: 5}) as Json).hits, []);
        assert.deepEqual((store.execute(scope, 'find', {query: word, limit: 5}) as Json).hits, []);
      }
      for (const id of ids) all.push(store.execute(scope, 'get', {record_id: id}));
      for (const view of ['status', 'context', 'explanation', 'citations']) {
        all.push(store.execute(scope, 'claim_view', {claim_id: claim.claim_id, view}));
      }
      assert.doesNotMatch(JSON.stringify(all), /martes|jueves/);
      const got = store.execute(scope, 'get', {record_id: ids[0]}) as Json;
      assert.deepEqual([got.version, got.text], [2, null]);
    } finally { store.close(); }
  }
  for (const extra of [[], [ids[0]], ['--json'], [ids[0], '--json']]) {
    assert.doesNotMatch(f.cli('history', extra).stdout, /martes|jueves/);
  }
});

test('C2: asked for with an identifier and the option, the chain goes from the oldest to the one in force', t => {
  const {f, ids} = chain(t);
  for (const id of ids) {
    const versions = withText(f, id);
    assert.deepEqual(versions.map(version => [version.record_id, version.state, version.text.exact]),
      [[ids[0], 'replaced', FIRST], [ids[1], 'replaced', SECOND], [ids[2], 'current', THIRD]]);
  }
  const human = f.cli('history', [ids[2], '--with-text']).stdout;
  assert.ok(human.indexOf('martes') > 0 && human.indexOf('martes') < human.indexOf('jueves') &&
    human.indexOf('jueves') < human.indexOf('viernes'), human);
  assert.match(human, /2026-12-20/);
  // The option alone, or on another command, is not a request for one note.
  assert.equal(f.cli('history', ['--with-text']).status, 2);
  assert.equal(f.cli('list', ['--with-text']).status, 2);
  // A note never corrected is its own chain; one that is not there has none.
  assert.deepEqual(withText(f, f.seed('own', 'otra nota')).map(version => version.state), ['current']);
  assert.deepEqual(withText(f, 'absent'), []);
});

test('C2: hidden characters of an old text are shown escaped', t => {
  const f = proposalsFixture(t);
  const first = f.seed('first', 'riego los mar\u202Etes');
  correct(f, first, SECOND);
  assert.equal(withText(f, first)[0].text.shown, 'riego los mar\\u{202E}tes');
  for (const extra of [[], ['--json']]) {
    const {stdout} = f.cli('history', [first, '--with-text', ...extra]);
    assert.equal(stdout.includes('\u202E'), false);
    assert.match(stdout, /u\{202E\}/);
  }
});

test('C2: saving a replaced text again is not stopped: it was not withdrawn', t => {
  const {f, ids} = chain(t);
  assert.deepEqual(marked(f), []);
  assert.deepEqual(ledger(f).map(line => [line.id, line.superseded_by]), [[ids[0], ids[1]], [ids[1], ids[2]]]);
  f.main(store => assert.doesNotThrow(() => store.execute(scope, 'observe', observe(FIRST, 'again'))));
  // Nor is correcting back to it.
  assert.equal(current(f, correct(f, ids[2], SECOND, 'back')), SECOND);
});

const RETIRE: Array<[string, (f: Fixture, id: string) => void]> = [
  ['revoke', (f, id) => { f.main(store => store.execute(scope, 'revoke', revoke(id, 1))); }],
  ['a proposal', (f, id) => { reply(accept(f, f.propose('revoke', revokeInput(id)))); }],
  ['a batch', (f, id) => { f.main(store => store.inBatch(scope, steps => {
    steps.retire({...revoke(id, 1), reason: 'sintético'} as Parameters<typeof steps.retire>[0]);
    assert.equal(steps.withdrawnCount(), 3);
    steps.settle();
    steps.watermark();
  })); }],
  ['withdraw', (f, id) => {
    const why = f.seed('why', 'el motivo');
    f.main(store => store.execute(scope, 'withdraw', {record_ids: [id], reason_record_id: why, idempotency_key: 'w'}));
  }],
];
for (const [name, retire] of RETIRE) {
  test(`C3: ${name} erases the note and every text it replaced, with their marks, and none can be saved again unasked`, t => {
    const {f, ids} = chain(t);
    retire(f, ids[2]);
    assert.deepEqual(texts(f, ids[0]), [null, null, null]);
    assert.deepEqual(marked(f), [...ids].sort());
    erased(f, FIRST, SECOND, THIRD);
    f.main(store => {
      for (const text of [FIRST, SECOND, THIRD]) {
        assert.throws(() => store.execute(scope, 'observe', observe(text, text)), {code: 'WITHDRAWN_BEFORE'});
      }
    });
  });
}

test('C3: long texts leave no bytes behind either', t => {
  const f = proposalsFixture(t);
  const long = (word: string) => Array.from({length: 900}, (_, i) => `${word}${i}`).join(' ');
  for (let i = 0; i < 40; i++) f.seed(`fill-${i}`, `relleno ${i} ${'x'.repeat(i * 40)}`);
  const second = correct(f, f.seed('first', long('martes')), long('jueves'), 'long');
  f.main(store => store.execute(scope, 'revoke', revoke(second, 1)));
  erased(f, ...['martes', 'jueves'].flatMap(word => [0, 450, 899].map(i => `${word}${i}`)));
});

test('C3: withdrawing an old version erases it and the ones before, and leaves the one in force', t => {
  const {f, ids} = chain(t);
  const p = f.propose('revoke', revokeInput(ids[1], 'r', 2));
  const human = f.cli('show', [p.proposal_id]).stdout;
  assert.match(human, /versión anterior/);
  assert.match(human, /El recuerdo vigente no cambia/);
  assert.doesNotMatch(human, /martes|jueves/);
  reply(accept(f, p));
  assert.deepEqual(texts(f, ids[2]), [null, null, THIRD]);
  assert.equal(current(f, ids[2]), THIRD);
  assert.deepEqual(marked(f), [ids[0], ids[1]].sort());
  erased(f, FIRST, SECOND);
  // Withdrawn already: there is nothing more to withdraw.
  f.main(store => assert.throws(() => store.execute(scope, 'revoke', revoke(ids[0], 2, 'more')), {code: 'ALREADY_REVOKED'}));
});

test('C3: the view says how many earlier versions a yes erases', t => {
  const {f, ids} = chain(t);
  const p = f.propose('revoke', revokeInput(ids[2]));
  assert.match(f.cli('show', [p.proposal_id]).stdout, /2 versiones anteriores/);
  assert.equal(reply(f.cli('show', [p.proposal_id, '--json'])).proposal.previous_versions, 2);
  const plain = f.propose('revoke', revokeInput(f.seed('plain', 'sin historia'), 'plain'));
  assert.doesNotMatch(f.cli('show', [plain.proposal_id]).stdout, /versi[oó]n(es)? anterior/);
});

test('C3: nothing withdrawn comes back with an older database or an older bundle', t => {
  const f = proposalsFixture(t);
  const first = f.seed('first', FIRST);
  const bundles = [f.main(store => store.execute(scope, 'export', {})) as Json];
  const second = correct(f, first, SECOND);
  bundles.push(f.main(store => store.execute(scope, 'export', {})) as Json);
  const before = join(f.dir, 'kept-copy');
  copyFileSync(f.database, before);
  const {watermark} = f.main(store => store.execute(scope, 'revoke', revoke(second, 1))) as Json;
  // The copy still holds the history: it is not shown, and the person is told.
  copyFileSync(before, f.database);
  assert.deepEqual(texts(f, first), [null, null]);
  const run = f.cli('history', [first, '--with-text']);
  assert.doesNotMatch(run.stdout, /martes|jueves/);
  assert.match(run.stderr, /WITHDRAWN_BY_LEDGER/);
  f.main(store => assert.throws(() => store.execute(scope, 'observe', observe(FIRST, 'x')), {code: 'WITHDRAWN_BEFORE'}));
  process.env.CORTEX_WITHDRAWAL_WATERMARK = watermark;
  t.after(() => { delete process.env.CORTEX_WITHDRAWAL_WATERMARK; });
  bundles.forEach((bundle, i) => {
    const target = join(f.dir, `target-${i}.sqlite`);
    writeFileSync(target + '.withdrawn', readFileSync(f.database + '.withdrawn'), {mode: 0o600});
    const store = new Store(target, false, undefined, undefined, {exclusive: true});
    try { store.execute(scope, 'restore', bundle); } finally { store.close(); }
    assert.equal(readFileSync(target).includes(Buffer.from('se riega los')), false, `bundle ${i}`);
  });
});

test('C3: only one old version withdrawn, and its database put back: that text alone is not shown', t => {
  const {f, ids} = chain(t);
  copyFileSync(f.database, join(f.dir, 'kept-copy'));
  f.main(store => store.execute(scope, 'revoke', revoke(ids[0], 2)));
  copyFileSync(join(f.dir, 'kept-copy'), f.database);
  assert.deepEqual(texts(f, ids[2]), [null, SECOND, THIRD]);
  const run = f.cli('history', [ids[2], '--with-text']);
  assert.match(run.stderr, /WITHDRAWN_BY_LEDGER/);
  // Asked for again, it is erased there too.
  f.main(store => store.execute(scope, 'revoke', revoke(ids[0], 2, 'again')));
  erased(f, FIRST);
});

test('C4: a database from before the correction, beside the ledger of today, does not serve the old text and says so', t => {
  const f = proposalsFixture(t);
  const first = f.seed('first', FIRST);
  copyFileSync(f.database, join(f.dir, 'kept-copy'));
  correct(f, first, SECOND);
  copyFileSync(join(f.dir, 'kept-copy'), f.database);
  for (const readOnly of [true, false]) {
    const store = new Store(f.database, readOnly);
    try {
      const got = store.execute(scope, 'get', {record_id: first}) as Json;
      assert.deepEqual([got.version, got.text], [2, null]);
      assert.deepEqual((store.execute(scope, 'search', {query: 'martes', limit: 5}) as Json).hits, []);
      assert.deepEqual((store.execute(scope, 'find', {query: 'martes', limit: 5}) as Json).hits, []);
      assert.doesNotMatch(JSON.stringify(store.execute(scope, 'export', {})), /martes/);
      const said = store.warnings.filter(warning => warning.warning === 'WITHDRAWN_BY_LEDGER');
      assert.deepEqual(said.map(warning => warning.record_ids), [[first]]);
    } finally { store.close(); }
  }
});

test('C4: a line of a correction cut short does not stop the reads once the next write has completed it', t => {
  const f = proposalsFixture(t);
  const first = f.seed('first', FIRST);
  copyFileSync(f.database + '.withdrawn', join(f.dir, 'ledger-before'));
  const second = correct(f, first, SECOND);
  const mirror = readdirSync(join(process.env.CORTEX_STATE_DIR!, 'withdrawn')).map(name => join(process.env.CORTEX_STATE_DIR!, 'withdrawn', name))
    .find(path => readFileSync(path, 'utf8').includes(first))!;
  for (const path of [f.database + '.withdrawn', mirror]) {
    copyFileSync(join(f.dir, 'ledger-before'), path);
    appendFileSync(path, `{"namespace":"alpha","id":"${first}","superseded_b`);
  }
  f.main(() => {});
  assert.equal(current(f, second), SECOND);
  assert.equal(current(f, first), null);
});

// Writes both ledger files as a write that died in the middle of a line leaves them: `lines` in the sibling, and in
// the mirror too when `both`; else nothing in the mirror.
function tornLedgers(f: Fixture, id: string) {
  const dir = join(process.env.CORTEX_STATE_DIR!, 'withdrawn');
  const mirror = readdirSync(dir).map(name => join(dir, name)).find(path => readFileSync(path, 'utf8').includes(id))!;
  return (lines: string, both: boolean) => {
    writeFileSync(f.database + '.withdrawn', lines);
    writeFileSync(mirror, both ? lines : '');
  };
}

test('C4: the line of a correction cut at any length: the next command that writes completes it and the notes are read', t => {
  const f = proposalsFixture(t);
  const first = f.seed('first', FIRST);
  const second = correct(f, first, SECOND);
  const line = readFileSync(f.database + '.withdrawn', 'utf8').trim();
  const tear = tornLedgers(f, first);
  const stopped: string[] = [];
  for (const both of [false, true]) {
    for (let length = 1; length < line.length; length++) {
      tear(line.slice(0, length), both);
      f.main(() => {});
      try {
        assert.deepEqual([current(f, second), current(f, first), texts(f, second)], [SECOND, null, [FIRST, SECOND]]);
      } catch (error) { stopped.push(`${length}${both ? ' in both' : ''}: ${(error as Error).message.slice(0, 40)}`); }
    }
  }
  assert.deepEqual(stopped, []);
});

test('C4: a cut line that the next one does not complete as a correction still stops the reads', t => {
  const f = proposalsFixture(t);
  const first = f.seed('first', FIRST);
  const second = correct(f, first, SECOND);
  const line = readFileSync(f.database + '.withdrawn', 'utf8');
  const tear = tornLedgers(f, first);
  const cut = `{"namespace":"alpha","id":"${first.slice(0, 20)}`;
  const withdrawal = `{"namespace":"alpha","id":"${first}"}\n`;
  for (const lines of [
    // What it names is not what the correction after it names.
    `{"namespace":"alpha","id":"${second.slice(0, 20)}\n${line}`,
    // The one that completes it is a withdrawal without mark, or comes before it, or is not the next one.
    `${cut}\n${withdrawal}${line}`, `${line}${cut}`, `${cut}\n{"namespace":"alpha","id":"other"}\n${line}`,
  ]) {
    tear(lines, false);
    f.main(() => {});
    assert.throws(() => current(f, second), {code: 'UNAVAILABLE'}, lines);
  }
});

// Every cut of a command from its first ledger line on: before that nothing has left the transaction.
async function cuts(make: () => {f: Fixture; run: (env: Json) => Promise<{signal: NodeJS.Signals | null; stderr: string}>; check: (n: number, step: string) => void}) {
  const whole = make();
  const steps = join(whole.f.dir, 'steps');
  await whole.run({CORTEX_STEPS: steps});
  const all = readFileSync(steps, 'utf8').trim().split('\n');
  const from = all.indexOf('ledger');
  assert.ok(from > 0, all.join(' | '));
  let next = from;
  await Promise.all(Array.from({length: 4}, async () => {
    while (next < all.length) {
      const n = ++next;
      const one = make();
      const ended = await one.run({CORTEX_KILL_AT: String(n)});
      assert.equal(ended.signal, 'SIGKILL', `step ${n} was not reached: ${ended.stderr}`);
      one.check(n, all[n - 1]);
    }
  }));
}

// Whole, or withdrawn with its history: `true` when it is whole.
function wholeOrWithdrawn(f: Fixture, id: string, step: string): boolean {
  const state = JSON.stringify([current(f, id), texts(f, id)]);
  assert.ok([JSON.stringify([SECOND, [FIRST, SECOND]]), JSON.stringify([null, [null, null]])].includes(state), `${step}: ${state}`);
  return current(f, id) !== null;
}

test('C5: a withdrawal cut at any step leaves the note whole or withdrawn with its history, and a no does not lie', {timeout: 600_000}, async t => {
  await cuts(() => {
    const f = proposalsFixture(t);
    const id = correct(f, f.seed('first', FIRST), SECOND);
    const p = f.propose('revoke', revokeInput(id));
    return {f, run: env => f.launch('accept', [p.proposal_id, '--hash', p.payload_hash, '--json'], {hook: true, env}), check: (n, label) => {
      const step = `step ${n} ${label}`;
      const whole = wholeOrWithdrawn(f, id, step);
      const said = f.cli('reject', [p.proposal_id]);
      assert.equal(wholeOrWithdrawn(f, id, step), whole, step);
      if (whole) assert.match(said.stdout, /No se ha cambiado ningún recuerdo/, step);
      else assert.doesNotMatch(said.stdout, /No se ha cambiado ningún recuerdo/, step);
      // Cut before the commit: the text is still in the file, and the person is told how to finish.
      const db = new DatabaseSync(f.database);
      const {version} = db.prepare('SELECT version FROM records WHERE id=?').get(id) as {version: number};
      db.close();
      if (!whole && version === 1) {
        assert.equal(said.status, 0, `${step}: ${said.stderr}`);
        assert.match(said.stdout, /consta como retirad/, step);
        assert.deepEqual(reply(f.cli('list', ['--all', '--json'])).proposals.map((entry: Json) => entry.state).at(-1), 'REJECTED');
        f.main(store => store.execute(scope, 'revoke', revoke(id, 1)));
      } else if (whole) f.main(store => store.execute(scope, 'revoke', revoke(id, 1)));
      erased(f, FIRST, SECOND);
    }};
  });
});

test('C5: the withdrawal of an old version cut at any step: a no names what stays withheld and how to finish', {timeout: 600_000}, async t => {
  let told = 0;
  await cuts(() => {
    const {f, ids} = chain(t);
    const p = f.propose('revoke', revokeInput(ids[1], 'r', 2));
    return {f, run: env => f.launch('accept', [p.proposal_id, '--hash', p.payload_hash, '--json'], {hook: true, env}), check: (n, label) => {
      const step = `step ${n} ${label}`;
      const read = texts(f, ids[2]);
      const whole = read[0] !== null;
      assert.deepEqual(read, whole ? [FIRST, SECOND, THIRD] : [null, null, THIRD], step);
      const said = f.cli('reject', [p.proposal_id]);
      assert.deepEqual(texts(f, ids[2]), read, step);
      assert.equal(/No se ha cambiado ningún recuerdo/.test(said.stdout), whole, step);
      const db = new DatabaseSync(f.database);
      const {held} = db.prepare('SELECT count(*) AS held FROM superseded_texts').get() as {held: number};
      db.close();
      if (!whole && held > 0) {
        told++;
        assert.equal(said.status, 0, `${step}: ${said.stderr}`);
        for (const id of ids.slice(0, 2)) assert.ok(said.stdout.includes(id), step);
        assert.equal(said.stdout.includes(ids[2]), false, step);
        assert.match(said.stdout, /expected_version 2/, step);
        assert.match(said.stderr, /WITHDRAWN_BY_LEDGER.*expected_version 2/, step);
        assert.doesNotMatch(said.stdout + said.stderr, /martes|jueves/, step);
      }
      if (whole || held > 0) f.main(store => store.execute(scope, 'revoke', revoke(ids[1], 2)));
      assert.equal(current(f, ids[2]), THIRD, step);
      erased(f, FIRST, SECOND);
    }};
  });
  assert.ok(told > 0, 'no cut fell between the ledger and the commit');
});

test('C5: a no beside an older database names the note in force and its old versions, each with how to erase it', t => {
  const {f, ids} = chain(t);
  const other = f.propose('observe', observeInput('o', 'otra cosa'));
  copyFileSync(f.database, join(f.dir, 'kept-copy'));
  f.main(store => store.execute(scope, 'revoke', revoke(ids[2], 1)));
  copyFileSync(join(f.dir, 'kept-copy'), f.database);
  const run = f.cli('reject', [other.proposal_id, '--json']);
  assert.deepEqual([...reply(run).withdrawn_by_ledger].sort(), [...ids].sort());
  const warned = run.stderr.trim().split('\n').map(line => JSON.parse(line) as Json);
  assert.deepEqual(warned.map(warning => [warning.record_ids, warning.detail.match(/expected_version \d/)[0]]),
    [[[ids[2]], 'expected_version 1'], [[ids[0], ids[1]], 'expected_version 2']]);
});

test('C5: a no names only the old version that was withdrawn, not the history that is still given', t => {
  const {f, ids} = chain(t);
  const other = f.propose('observe', observeInput('o', 'otra cosa'));
  copyFileSync(f.database, join(f.dir, 'kept-copy'));
  f.main(store => store.execute(scope, 'revoke', revoke(ids[0], 2)));
  copyFileSync(join(f.dir, 'kept-copy'), f.database);
  assert.deepEqual(reply(f.cli('reject', [other.proposal_id, '--json'])).withdrawn_by_ledger, [ids[0]]);
  assert.deepEqual(texts(f, ids[2]), [null, SECOND, THIRD]);
});

// More hidden notes than the 100 that the warning lists: an older database beside the ledger that names them all.
function manyHidden(t: TestContext) {
  const f = proposalsFixture(t);
  const ids = f.main(store => Array.from({length: 105}, (_, i) =>
    (store.execute(scope, 'observe', observe(`nota de prueba ${i}`, `many-${i}`)) as {record_id: string}).record_id));
  copyFileSync(f.database, join(f.dir, 'kept-copy'));
  f.main(store => { for (const id of ids) store.execute(scope, 'revoke', revoke(id, 1)); });
  copyFileSync(join(f.dir, 'kept-copy'), f.database);
  return {f, ids};
}

test('C5: a no counts every hidden note, also those that the warning leaves out of its list', t => {
  const {f, ids} = manyHidden(t);
  const [one, two] = ['one', 'two'].map(key => f.propose('observe', observeInput(key, `otra cosa ${key}`)));
  const run = f.cli('reject', [one.proposal_id, '--json']);
  assert.deepEqual([...reply(run).withdrawn_by_ledger].sort(), [...ids].sort());
  // The warning keeps its bound and says the whole number.
  const warning = JSON.parse(run.stderr.trim()) as Json;
  assert.equal(warning.record_ids.length, 100);
  assert.match(warning.detail, /names 105 record/);
  const human = f.cli('reject', [two.proposal_id]).stdout;
  assert.match(human, /hay 105 recuerdos/);
  assert.match(human, /… y 95 más/);
});

test('C5: the view of a withdrawal says the same of a hidden note that the warning leaves out of its list', t => {
  const {f, ids} = manyHidden(t);
  const proposals = f.queue(store => ids.map(id => store.create(scope, 'revoke', revokeInput(id, `r-${id}`)) as Receipt));
  const listed = (JSON.parse(f.cli('show', [proposals[0].proposal_id, '--json']).stderr.trim()) as Json).record_ids as string[];
  const views = [ids.findIndex(id => listed.includes(id)), ids.findIndex(id => !listed.includes(id))].map(i => {
    assert.ok(i >= 0);
    const {target_changed, effect} = reply(f.cli('show', [proposals[i].proposal_id, '--json'])).proposal;
    return {target_changed, code: effect.code};
  });
  assert.equal(views[0].target_changed, false);
  assert.deepEqual(views[1], views[0]);
});

test('C5: list --json gives every hidden note the effect that show gives, also past the list of the warning', t => {
  const {f, ids} = manyHidden(t);
  const proposals = f.queue(store => ids.map(id => store.create(scope, 'revoke', revokeInput(id, `r-${id}`)) as Receipt));
  const run = f.cli('list', ['--json']);
  const listed = reply(run).proposals as Json[];
  const warned = (JSON.parse(run.stderr.trim()) as Json).record_ids as string[];
  assert.equal(warned.length, 100);
  assert.deepEqual(listed.map(entry => entry.record_id).sort(), [...ids].sort());
  const seen = (entry: Json) => [entry.target_changed, entry.effect.code, entry.effects.if_accepted, entry.previous_versions];
  const shown = (record: string) =>
    seen(reply(f.cli('show', [proposals[ids.indexOf(record)].proposal_id, '--json'])).proposal);
  const inside = ids.find(id => warned.includes(id))!;
  const outside = ids.find(id => !warned.includes(id))!;
  for (const id of [inside, outside]) assert.deepEqual(seen(listed.find(entry => entry.record_id === id)!), shown(id));
  // The five the warning leaves out are answered like the other hundred.
  for (const entry of listed) assert.deepEqual([entry.target_changed, entry.effect.code], [false, 'erases'], entry.record_id);
});

test('C5: a batch cut at any step gives the same guarantee, and sending it again finishes it', {timeout: 600_000}, async t => {
  await cuts(() => {
    const f = proposalsFixture(t);
    const id = correct(f, f.seed('first', FIRST), SECOND);
    const input = JSON.stringify({schema_version: 1, observe: [observe(THIRD, 'new')], retire: [revoke(id, 1)]});
    const run = (env: Json) => new Promise<{signal: NodeJS.Signals | null; stderr: string}>(resolve => {
      const child = spawn(process.execPath, [...NODE_FLAGS, '--import', './tests/support/accept_hook.ts', 'src/cli.ts', 'batch',
        f.scopePath, f.database], {cwd: root, env: {...process.env, ...env}, timeout: 120_000});
      let stderr = '';
      child.stdout.resume();
      child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
      child.on('close', (_, signal) => resolve({signal, stderr}));
      child.stdin.end(input);
    });
    return {f, run, check: (n, label) => {
      wholeOrWithdrawn(f, id, `step ${n} ${label}`);
      const again = f.main(store => {
        const {observe: observed = [], retire = []} = JSON.parse(input) as Json;
        store.execute(scope, 'observe', observed[0]);
        return store.execute(scope, 'revoke', retire[0]);
      }) as Json;
      assert.equal(again.record_id, id);
      assert.deepEqual([current(f, id), texts(f, id)], [null, [null, null]]);
      erased(f, FIRST, SECOND);
    }};
  });
});

test('C5: a correction cut at any step serves one of the two; a derived note it had listed is told by the no', {timeout: 600_000}, async t => {
  let told = 0;
  await cuts(() => {
    const f = proposalsFixture(t);
    const first = f.seed('first', FIRST);
    const derived = f.seed('derived', 'resumen del riego');
    f.main(store => store.execute(scope, 'claim_add', {idempotency_key: 'k', statement: 'riego',
      support: [{record_id: first, group: 'g'}, {record_id: derived, derived_from: first}]}));
    const p = f.propose('correct' as 'observe', correction(first, SECOND, 'c'));
    return {f, run: env => f.launch('accept', [p.proposal_id, '--hash', p.payload_hash, '--json'], {hook: true, env}), check: (n, label) => {
      const step = `step ${n} ${label}`;
      const saved = reading(f, store => store.sameText(scope.namespace, SECOND).identical.length);
      assert.equal(Number(current(f, first) !== null) + saved, 1, step);
      const kept = current(f, derived) !== null;
      const said = f.cli('reject', [p.proposal_id]);
      if (saved === 1) return;
      assert.equal(said.status, 0, `${step}: ${said.stderr}`);
      assert.equal(/No se ha cambiado ningún recuerdo/.test(said.stdout), kept, step);
      if (!kept) { told++; assert.ok(said.stdout.includes(derived), step); }
      assert.equal(current(f, first), FIRST, step);
    }};
  });
  assert.ok(told > 0, 'no cut fell between the ledger and the commit');
});

test('C5: a no, when nothing was cut, says that no note changed', t => {
  const f = proposalsFixture(t);
  const p = f.propose('revoke', revokeInput(f.seed('first', FIRST)));
  const run = f.cli('reject', [p.proposal_id]);
  assert.match(run.stdout, /No se ha cambiado ningún recuerdo/);
  assert.equal(existsSync(f.database + '.withdrawing'), false);
});


// Two commands, each with its own proposal store or both on one, correct the same note at once.
for (const [name, stores] of [['one proposal store', 1], ['two proposal stores', 2]] as const) {
  test(`C1: two corrections of one note at once, from ${name}: one is saved, the other is told of the newer version`,
    {timeout: 600_000}, async t => {
    for (let round = 0; round < 6; round++) {
      const f = proposalsFixture(t);
      const second = correct(f, f.seed('first', FIRST), SECOND);
      const texts2 = [THIRD, 'El invernadero de prueba se riega los sábados'];
      const paths = texts2.map((_, i) => stores === 1 ? f.proposals : join(f.dir, `queue-${i}.sqlite`));
      const sent = texts2.map((text, i) => {
        const store = new ProposalStore(paths[i], {mainPath: f.database});
        try { return store.create(scope, 'correct', correction(second, text, `both-${i}`)) as Receipt; } finally { store.close(); }
      });
      const args = (i: number) => ['proposals', 'accept', f.scopePath, f.database, paths[i], sent[i].proposal_id,
        '--hash', sent[i].payload_hash, '--json'];
      const run = (i: number) => new Promise<Ended>(resolve => {
        const child = spawn(process.execPath, [...NODE_FLAGS, 'src/cli.ts', ...args(i)], {cwd: root, timeout: 120_000});
        let stdout = '', stderr = '';
        child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk; });
        child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
        child.on('close', status => resolve({status, stdout, stderr}));
      });
      // Both commands are started while another writer holds the database, so that they meet on it.
      const gate = new DatabaseSync(f.database);
      gate.exec('PRAGMA busy_timeout = 10000; BEGIN IMMEDIATE');
      const both = [run(0), run(1)];
      await new Promise(resolve => setTimeout(resolve, 500));
      gate.exec('COMMIT');
      gate.close();
      const ended = await Promise.all(both);
      // A command that could not get its turn says so and leaves its proposal waiting: it is sent again.
      const answered = ended.map((end, i) => {
        if (end.stdout !== '') return end;
        assert.equal(end.status, 1, end.stderr);
        assert.match(end.stderr, /"error":"UNAVAILABLE"/);
        return spawnSync(process.execPath, [...NODE_FLAGS, 'src/cli.ts', ...args(i)], {cwd: root, encoding: 'utf8', timeout: 120_000});
      });
      const step = `round ${round}: ${JSON.stringify(answered)}`;
      const replies = answered.map(end => JSON.parse(end.stdout) as Json);
      const winner = replies.findIndex(said => said.state === 'ACCEPTED');
      assert.ok(winner >= 0, step);
      const loser = 1 - winner;
      assert.deepEqual([answered[winner].status, answered[loser].status, replies[loser].state, replies[loser].error,
        replies[loser].applied], [0, 1, 'FAILED', 'STALE_VERSION', null], step);
      const saved = replies[winner].applied.record_id;
      assert.deepEqual([current(f, second), current(f, saved)], [null, texts2[winner]], step);
      assert.deepEqual(texts2.map(text => reading(f, store => store.sameText(scope.namespace, text).identical.length)),
        winner === 0 ? [1, 0] : [0, 1], step);
      assert.deepEqual(withText(f, saved).map(version => version.text.exact), [FIRST, SECOND, texts2[winner]], step);
      f.main(store => assert.equal(store.supersessions(scope.namespace).length, 2, step));
    }
  });
}

// Annex A3, «After a cut»: a yes cut after its commit and before the ledger line. `old` is the database as it was
// before the correction, put back beside the ledger of today.
async function cutBeforeTheLine(t: TestContext, then: (f: Fixture, p: Receipt, ids: [string, string], old: () => void) => void) {
  let windows = 0;
  await cuts(() => {
    const f = proposalsFixture(t);
    const first = f.seed('first', FIRST);
    const copy = join(f.dir, 'kept-copy');
    copyFileSync(f.database, copy);
    const p = f.propose('correct' as 'observe', correction(first, SECOND, 'c'));
    return {f, run: env => f.launch('accept', [p.proposal_id, '--hash', p.payload_hash, '--json'], {hook: true, env}), check: () => {
      // Read without opening to write, which would add the line.
      if (current(f, first) !== null || ledger(f).some(line => line.superseded_by !== undefined)) return;
      windows++;
      const second = reading(f, store => store.sameText(scope.namespace, SECOND).identical[0]);
      then(f, p, [first, second], () => copyFileSync(copy, f.database));
    }};
  });
  assert.ok(windows > 0, 'no cut fell between the commit and the ledger line');
}

test('C4: cut before the ledger line, repeating the same yes finishes it and an older database stays hidden', {timeout: 600_000}, async t => {
  await cutBeforeTheLine(t, (f, p, [first, second], old) => {
    // The limit the guide states: put back before anything is written again, the older copy shows the text it had.
    // It was replaced, not withdrawn.
    const now = readFileSync(f.database);
    old();
    assert.equal(current(f, first), FIRST);
    assert.deepEqual(marked(f), []);
    writeFileSync(f.database, now);
    reply(accept(f, p));
    assert.deepEqual(ledger(f).map(line => [line.id, line.superseded_by]), [[first, second]]);
    assert.deepEqual(texts(f, second), [FIRST, SECOND]);
    old();
    assert.equal(current(f, first), null);
  });
});

for (const [name, version, target] of [['the new note', 1, 1], ['the old version', 2, 0]] as const) {
  test(`C4: cut before the ledger line, then ${name} withdrawn: no older database serves what was withdrawn`, {timeout: 600_000}, async t => {
    await cutBeforeTheLine(t, (f, p, ids, old) => {
      f.main(store => store.execute(scope, 'revoke', revoke(ids[target], version)));
      // The cut left the proposal waiting with the new text in its own file: no `proposals` command shows it, and
      // the first one ends it and erases that copy. The same yes, repeated, answers that it was done.
      for (const extra of [['list', '--all', '--json'], ['show', p.proposal_id, '--json'], ['show', p.proposal_id]]) {
        const run = f.cli(extra[0]!, extra.slice(1));
        if (target === 1) assert.doesNotMatch(run.stdout + run.stderr, /jueves/, extra.join(' '));
      }
      assert.equal(reply(accept(f, p)).already_decided, true);
      erased(f, ...(target === 1 ? [FIRST, SECOND] : [FIRST]));
      old();
      assert.equal(current(f, ids[0]), null);
      assert.deepEqual(texts(f, ids[0]), [null]);
    });
  });
}

test('C4: a corrected note, its withdrawal cut at any step: the old text is never served and the same yes finishes it', {timeout: 600_000}, async t => {
  await cuts(() => {
    const f = proposalsFixture(t);
    const first = f.seed('first', FIRST);
    const copy = join(f.dir, 'kept-copy');
    copyFileSync(f.database, copy);
    const second = correct(f, first, SECOND);
    const p = f.propose('revoke', revokeInput(second));
    return {f, run: env => f.launch('accept', [p.proposal_id, '--hash', p.payload_hash, '--json'], {hook: true, env}), check: (n, label) => {
      const step = `step ${n} ${label}`;
      const whole = wholeOrWithdrawn(f, second, step);
      const now = readFileSync(f.database);
      copyFileSync(copy, f.database);
      assert.equal(current(f, first), null, step);
      writeFileSync(f.database, now);
      assert.equal(wholeOrWithdrawn(f, second, step), whole, step);
      reply(accept(f, p));
      assert.deepEqual(texts(f, second), [null, null], step);
      erased(f, FIRST, SECOND);
      copyFileSync(copy, f.database);
      assert.equal(current(f, first), null, step);
    }};
  });
});

test('C4: the guide and the annex tell the cut before the ledger line, what stays hidden and how to finish it', () => {
  const read = (path: string) => readFileSync(join(root, path), 'utf8');
  const guide = read('docs/guides/local-claude-code.md');
  const annex = read('docs/specs/SC-008-A3-correction-and-duplicates.md');
  for (const told of [guide.split('\n').find(line => line.startsWith('**A correction cut half way.**')),
    annex.split('## After a cut')[1]!.split('\n## ')[0]!.split('\n').find(line => line.startsWith('- **Correction, after the commit:**'))]) {
    assert.ok(told, 'not told');
    assert.match(told, /before the withdrawal ledger got its line/);
    assert.match(told, /replaced, not withdrawn/);
    assert.match(told, /same `proposals accept` command again/);
    assert.match(told, /[Ww]ithdrawing the note/);
  }
});
