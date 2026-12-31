// SC-008 annex A3: correcting a note in one decision, and never keeping the same text twice. Invented data only.
import { HANG_MS } from './support/hang.ts';
import assert from 'node:assert/strict';
import { copyFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test, type TestContext } from 'node:test';
import { checkProposal } from '../src/proposal_store.ts';
import { revokeFields, Store } from '../src/store.ts';
import { OBSERVED, observeInput, proposalsFixture, revokeInput, scope, type Json } from './support/proposals.ts';

const OLD = 'El invernadero de prueba se riega los martes';
const NEW = 'El invernadero de prueba se riega los jueves';
const WHY = 'cambió el turno de riego';

const correction = (record_id: string, text = NEW, key = 'c1', reason = WHY): Json => ({
  record_id, expected_version: 1, text, reason,
  provenance: {source_ref: 'fixture:client', observed_at: OBSERVED}, idempotency_key: key,
});

type Fixture = ReturnType<typeof proposalsFixture>;
const live = (f: Fixture) => f.records().filter(row => row.text !== null).map(row => String(row.text)).sort();
const accept = (f: Fixture, receipt: {proposal_id: string; payload_hash: string}, extra: string[] = []) =>
  f.cli('accept', [receipt.proposal_id, '--hash', receipt.payload_hash, '--json', ...extra]);
const reply = (run: {status: number | null; stdout: string; stderr: string}) => {
  assert.equal(run.status, 0, run.stderr);
  return JSON.parse(run.stdout) as Json;
};
const history = (f: Fixture, id?: string) =>
  reply(f.cli('history', [...(id === undefined ? [] : [id]), '--json'])).supersessions as Json[];

function corrected(t: TestContext, text = NEW, seeded = OLD) {
  const f = proposalsFixture(t);
  const old = f.seed('old', seeded);
  const receipt = f.propose('correct', correction(old, text));
  return {f, old, receipt};
}

test('C1: accepting a correction retires the old note and saves the new one', t => {
  const {f, old, receipt} = corrected(t);
  assert.deepEqual(live(f), [OLD], 'proposing changes nothing');
  const outcome = reply(accept(f, receipt));
  assert.equal(outcome.outcome, 'accepted');
  assert.notEqual(outcome.applied.record_id, old);
  assert.match(outcome.watermark, /^1:[0-9a-f]{64}$/);
  assert.deepEqual(live(f), [NEW]);
  assert.equal(f.records().find(row => row.id === old)!.version, 2);
  // Repeating the yes applies nothing more.
  const again = reply(accept(f, receipt));
  assert.equal(again.already_decided, true);
  assert.equal(f.records().length, 2);
});

test('C1: a correction of a note that already changed changes nothing', t => {
  const {f, old, receipt} = corrected(t);
  f.main(store => store.execute(scope, 'revoke', {record_id: old, expected_version: 1, reason: 'x', idempotency_key: 'r'}));
  const run = accept(f, receipt);
  assert.equal(run.status, 1);
  assert.equal(JSON.parse(run.stdout).state, 'FAILED');
  assert.deepEqual(live(f), []);
  assert.equal(f.records().length, 1);
});

test('C1: a correction whose new text is the old one is closed without a change', t => {
  const {f, receipt} = corrected(t, OLD);
  const run = accept(f, receipt);
  assert.equal(run.status, 1);
  assert.equal(JSON.parse(run.stdout).error, 'SAME_TEXT');
  assert.deepEqual(live(f), [OLD]);
});

// The two halves of the change, read from the file itself.
function halves(database: string, old: string) {
  const db = new DatabaseSync(database);
  try {
    return {
      retired: db.prepare('SELECT count(*) AS n FROM records WHERE id=? AND version=2 AND text IS NULL').get(old)!.n as number,
      saved: db.prepare('SELECT count(*) AS n FROM records WHERE text=?').get(NEW)!.n as number,
      linked: db.prepare('SELECT count(*) AS n FROM supersessions WHERE old_id=?').get(old)!.n as number,
    };
  } finally { db.close(); }
}

for (const when of ['CORTEX_KILL_AT', 'CORTEX_KILL_AFTER']) {
  test(`C1: killed ${when === 'CORTEX_KILL_AT' ? 'before' : 'after'} any step, the database holds both halves or neither`,
    {timeout: HANG_MS}, async t => {
      const cut = async (n: number) => {
        const {f, old, receipt} = corrected(t);
        const steps = join(f.dir, 'steps');
        const run = await f.launch('accept', [receipt.proposal_id, '--hash', receipt.payload_hash, '--json'],
          {hook: true, env: {[when]: String(n), CORTEX_STEPS: steps}});
        return {f, old, receipt, run, reached: existsSync(steps) ? readFileSync(steps, 'utf8').trim().split('\n').length : 0};
      };
      const all = (await cut(0)).reached;
      assert.ok(all > 5);
      let next = 1;
      await Promise.all(Array.from({length: 4}, async () => {
        while (next <= all) {
          const n = next++;
          const {f, old, receipt, run} = await cut(n);
          assert.equal(run.signal, 'SIGKILL', `step ${n} was not reached`);
          const state = halves(f.database, old);
          assert.ok(state.retired === state.saved && state.saved === state.linked, `step ${n}: ${JSON.stringify(state)}`);
          assert.equal(reply(accept(f, receipt)).outcome, 'accepted', `step ${n}`);
          assert.deepEqual(halves(f.database, old), {retired: 1, saved: 1, linked: 1}, `step ${n}`);
          assert.equal(f.records().length, 2, `step ${n}`);
        }
      }));
    });
}

test('C2: the view shows the old text, the new one and what changes, in plain words', t => {
  const {f, receipt} = corrected(t);
  const human = f.cli('show', [receipt.proposal_id]).stdout;
  assert.match(human, /corregir un recuerdo/);
  assert.match(human, /Ahora pone:\n  \| El invernadero de prueba se riega los martes/);
  assert.match(human, /Pasaría a poner:\n  \| El invernadero de prueba se riega los jueves/);
  assert.match(human, /Qué cambia:\n  \| «martes» pasa a ser «jueves»/);
  assert.match(human, new RegExp(WHY));
  assert.match(human, /las dos cosas a la vez/);
  const data = reply(f.cli('show', [receipt.proposal_id, '--json'])).proposal;
  assert.equal(data.previous_text.exact, OLD);
  assert.equal(data.text.exact, NEW);
  assert.deepEqual(data.changes, [{removed: 'martes', added: 'jueves'}]);
  assert.match(f.cli('list').stdout, /corregir un recuerdo/);
});

test('C2: added and removed words are named, and a change of accents alone is said', t => {
  const f = proposalsFixture(t);
  const one = f.propose('correct', correction(f.seed('a', 'riego el lunes'), 'riego solo el lunes de madrugada', 'a'));
  const human = f.cli('show', [one.proposal_id]).stdout;
  assert.match(human, /se añade «solo»/);
  assert.match(human, /se añade «de madrugada»/);
  const two = f.propose('correct', correction(f.seed('b', 'la cafeteria'), 'La cafetería', 'b'));
  assert.match(f.cli('show', [two.proposal_id]).stdout, /Solo cambian espacios, mayúsculas o acentos/);
});

test('C2: a hidden character in a correction is counted once', t => {
  const f = proposalsFixture(t);
  const receipt = f.propose('correct', correction(f.seed('old', OLD), 'El invernadero se riega los jue\u200Bves'));
  assert.equal(reply(f.cli('show', [receipt.proposal_id, '--json'])).proposal.hidden_characters, 1);
  assert.match(f.cli('show', [receipt.proposal_id]).stdout, /hay 1 carácter/);
});

test('C3: what replaced what, and why, is recorded and can be asked, through a chain, without the words of the reason', t => {
  const {f, old, receipt} = corrected(t);
  const second = reply(accept(f, receipt)).applied.record_id as string;
  const next = f.propose('correct', correction(second, 'El invernadero de prueba se riega los viernes', 'c2', 'otra vez'));
  const third = reply(accept(f, next)).applied.record_id as string;
  for (const id of [undefined, old, second, third]) {
    assert.deepEqual(history(f, id).map(row => [row.old_id, row.new_id, row.reason, row.reason_code]),
      [[old, second, null, 'other'], [second, third, null, 'other']], String(id));
  }
  assert.deepEqual(history(f, 'absent'), []);
  const human = f.cli('history', [old]).stdout;
  assert.match(human, new RegExp(`${old} se sustituyó por ${second}`));
  assert.doesNotMatch(human, new RegExp(`${WHY}|otra vez`));
  assert.deepEqual(f.main(store => store.supersessions('another')), []);
});

test('C3: a reason that repeats the withdrawn text is not kept', t => {
  const f = proposalsFixture(t);
  const old = f.seed('old', OLD);
  reply(accept(f, f.propose('correct', correction(old, NEW, 'c', `ponía «${OLD.toUpperCase()}» y no es así`))));
  assert.equal(history(f)[0].reason, null);
  assert.match(f.cli('history').stdout, /no se guarda el motivo/);
});

test('C4: accepting the same text twice keeps one note and points to it', t => {
  const f = proposalsFixture(t);
  const first = reply(accept(f, f.propose('observe', observeInput('a', OLD)))).applied.record_id;
  const second = f.propose('observe', observeInput('b', OLD));
  const human = f.cli('show', [second.proposal_id]).stdout;
  assert.match(human, /ya está guardado/);
  assert.ok(human.includes(first));
  assert.match(human, /no se crea otro/);
  const outcome = reply(accept(f, second));
  assert.equal(outcome.applied.record_id, first);
  assert.equal(outcome.already_saved, true);
  assert.deepEqual(live(f), [OLD]);
  const third = f.propose('observe', observeInput('c', OLD));
  const said = f.cli('accept', [third.proposal_id, '--hash', third.payload_hash]).stdout;
  assert.match(said, /ya estaba guardado/);
  assert.ok(said.includes(first));
});

test('C4: a text that differs only in spaces, capitals or accents is decided by the person', t => {
  const f = proposalsFixture(t);
  const held = f.seed('held', 'La cafetería del año  cierra pronto');
  const receipt = f.propose('observe', observeInput('n', 'la cafeteria del año cierra pronto'));
  const human = f.cli('show', [receipt.proposal_id]).stdout;
  assert.match(human, /casi igual/);
  assert.ok(human.includes(held));
  assert.match(human, /La cafetería del año/);
  assert.match(human, /--keep-both/);
  const refused = accept(f, receipt);
  assert.equal(refused.status, 1, refused.stdout);
  const error = JSON.parse(refused.stderr.split('\n')[0]);
  assert.deepEqual([error.error, error.record_ids], ['SIMILAR_EXISTS', [held]]);
  assert.doesNotMatch(refused.stderr, /cafeter/i);
  assert.equal(live(f).length, 1);
  assert.equal(f.shown(receipt.proposal_id).state, 'PENDING');
  reply(accept(f, receipt, ['--keep-both']));
  assert.equal(live(f).length, 2);
});

test('C4: the receipt of a repeated text is keyed like any other when the note is withdrawn', t => {
  const f = proposalsFixture(t);
  const held = f.seed('held', OLD);
  const again = f.propose('observe', observeInput('again', OLD));
  reply(accept(f, again));
  f.main(store => store.execute(scope, 'revoke', {record_id: held, expected_version: 1, reason: 'x', idempotency_key: 'r'}));
  const db = new DatabaseSync(f.database, {readOnly: true});
  t.after(() => db.close());
  const stored = db.prepare("SELECT payload_hash FROM receipts WHERE operation='accept' AND request_key=?").get(again.proposal_id)!;
  assert.match(String(stored.payload_hash), /^h:/);
});

test('C4: ñ is a letter, not an accent, and a retired text does not count as saved', t => {
  const f = proposalsFixture(t);
  f.seed('held', 'el año');
  assert.deepEqual(f.main(store => store.sameText(scope.namespace, 'el ano')), {identical: [], similar: []});
  const gone = f.seed('gone', OLD);
  f.main(store => store.execute(scope, 'revoke', {record_id: gone, expected_version: 1, reason: 'x', idempotency_key: 'r'}));
  assert.deepEqual(f.main(store => store.sameText(scope.namespace, OLD)), {identical: [], similar: []});
  const readOnly = new Store(f.database, true);
  t.after(() => readOnly.close());
  assert.equal(readOnly.sameText(scope.namespace, 'EL AÑO').similar.length, 1);
});

test('C4: a correction to a text another note already holds retires the old one and creates nothing', t => {
  const f = proposalsFixture(t);
  const old = f.seed('old', OLD);
  const other = f.seed('other', NEW);
  const receipt = f.propose('correct', correction(old));
  assert.match(f.cli('show', [receipt.proposal_id]).stdout, /ya está guardado/);
  assert.equal(reply(accept(f, receipt)).applied.record_id, other);
  assert.deepEqual(live(f), [NEW]);
  assert.equal(f.records().length, 2);
  assert.equal(history(f, old)[0].new_id, other);
});

test('C5: an export from before the correction does not bring the old text back', t => {
  const {f, receipt} = corrected(t);
  const bundle = f.main(store => store.execute(scope, 'export', {})) as Json;
  const before = join(f.dir, 'old.sqlite');
  copyFileSync(f.database, before);
  const {watermark} = reply(accept(f, receipt));
  const target = join(f.dir, 'target.sqlite');
  writeFileSync(target + '.withdrawn', readFileSync(f.database + '.withdrawn'), {mode: 0o600});
  process.env.CORTEX_WITHDRAWAL_WATERMARK = watermark;
  t.after(() => { delete process.env.CORTEX_WITHDRAWAL_WATERMARK; });
  const store = new Store(target, false, undefined, undefined, {exclusive: true});
  try { store.execute(scope, 'restore', bundle); } finally { store.close(); }
  const restored = new Store(target);
  t.after(() => restored.close());
  assert.doesNotMatch(JSON.stringify(restored.execute(scope, 'export', {})), /martes/);
  // Saving it again is not stopped: it was replaced, not withdrawn.
  assert.doesNotThrow(() => restored.execute(scope, 'observe',
    {source_ref: 'f', observed_at: OBSERVED, text: OLD, idempotency_key: 'again'}));
  // And a database file put back from before the correction does not show it.
  copyFileSync(before, f.database);
  assert.doesNotMatch(JSON.stringify(f.records()), /martes/);
});

test('C5: correcting only capitals leaves a copy of the new note restorable', t => {
  const {f, receipt} = corrected(t, OLD.toUpperCase());
  const {watermark} = reply(accept(f, receipt));
  const bundle = f.main(store => store.execute(scope, 'export', {})) as Json;
  const target = join(f.dir, 'target.sqlite');
  writeFileSync(target + '.withdrawn', readFileSync(f.database + '.withdrawn'), {mode: 0o600});
  process.env.CORTEX_WITHDRAWAL_WATERMARK = watermark;
  t.after(() => { delete process.env.CORTEX_WITHDRAWAL_WATERMARK; });
  const store = new Store(target, false, undefined, undefined, {exclusive: true});
  try { assert.doesNotThrow(() => store.execute(scope, 'restore', bundle)); } finally { store.close(); }
});

test('C5: a new text that was withdrawn before needs the express answer, and the old note stays', t => {
  const f = proposalsFixture(t);
  const gone = f.seed('gone', NEW);
  f.main(store => store.execute(scope, 'revoke', {record_id: gone, expected_version: 1, reason: 'x', idempotency_key: 'r'}));
  const old = f.seed('old', OLD);
  const receipt = f.propose('correct', correction(old));
  assert.match(f.cli('show', [receipt.proposal_id]).stdout, /se retiró/);
  const refused = accept(f, receipt);
  assert.match(refused.stderr, /WITHDRAWN_BEFORE/);
  assert.deepEqual(live(f), [OLD]);
  reply(accept(f, receipt, ['--despite-withdrawal', gone]));
  assert.deepEqual(live(f), [NEW]);
});

// The stores and databases made before this change.
const COLUMNS = `id, principal, namespace, operation, idempotency_key, state, payload_hash, payload, proposed_at,
  expires_at, decided_at, failure_code, client_name, client_version, receipt, record_id, record_version, apply_receipt`;

function asBefore(f: Fixture) {
  const queue = new DatabaseSync(f.proposals);
  const sql = String(queue.prepare("SELECT sql FROM sqlite_schema WHERE name='proposals'").get()!.sql);
  const trigger = String(queue.prepare("SELECT sql FROM sqlite_schema WHERE type='trigger'").get()!.sql);
  queue.exec(`DROP TRIGGER proposals_immutable; DROP INDEX proposals_pending;
    ALTER TABLE proposals RENAME TO newer; ${sql.replace(",'correct'", '')};
    INSERT INTO proposals(rowid, ${COLUMNS}) SELECT rowid, ${COLUMNS} FROM newer; DROP TABLE newer;
    CREATE INDEX proposals_pending ON proposals(principal, namespace, state); ${trigger}; PRAGMA user_version = 1;`);
  queue.close();
  const db = new DatabaseSync(f.database);
  db.exec('DROP TABLE supersessions');
  db.close();
}

const version = (path: string) => {
  const db = new DatabaseSync(path);
  try { return Number(db.prepare('PRAGMA user_version').get()!.user_version); } finally { db.close(); }
};

test('C6: a database and a proposal store made before this change open, keep their queue and take a correction', t => {
  const f = proposalsFixture(t);
  const old = f.seed('old', OLD);
  const waiting = f.propose('observe', observeInput('w', 'una nota pendiente'));
  const leaving = f.propose('revoke', revokeInput(f.seed('x', 'otra nota')));
  asBefore(f);
  assert.equal(version(f.proposals), 1);
  const readOnly = new Store(f.database, true);
  assert.deepEqual(readOnly.supersessions(scope.namespace), []);
  readOnly.close();
  assert.deepEqual(reply(f.cli('list', ['--json'])).proposals.map((p: Json) => p.proposal_id),
    [waiting.proposal_id, leaving.proposal_id]);
  assert.equal(version(f.proposals), 2);
  reply(accept(f, waiting));
  reply(accept(f, leaving));
  reply(accept(f, f.propose('correct', correction(old))));
  assert.deepEqual(live(f), [NEW, 'una nota pendiente'].sort());
});

test('C6: the migration of the proposal store, killed at each step, is finished by the next command', {timeout: HANG_MS}, async t => {
  for (let n = 1; ; n++) {
    const f = proposalsFixture(t);
    const waiting = f.propose('observe', observeInput());
    asBefore(f);
    const run = await f.launch('list', [], {hook: true, env: {CORTEX_KILL_AT: String(n)}});
    if (run.signal !== 'SIGKILL') { assert.ok(n > 3, run.stderr); break; }
    assert.equal(f.shown(waiting.proposal_id).state, 'PENDING', `step ${n}`);
    assert.equal(version(f.proposals), 2, `step ${n}`);
  }
});

test('C6: a version that knows no corrections cannot turn one into a mere withdrawal', () => {
  // Before this change every proposal that was not `observe` was read with `revokeFields`.
  const {payload, key} = checkProposal('correct', correction('some-record'));
  assert.throws(() => revokeFields({...payload, idempotency_key: key}), {code: 'INVALID_INPUT'});
});

test('a correction has exactly its fields, and its key binds them', t => {
  const f = proposalsFixture(t);
  const id = f.seed('old', OLD);
  for (const broken of [{...correction(id), text: ' '}, {...correction(id), extra: 1}, {...correction(id), reason: undefined}]) {
    assert.throws(() => checkProposal('correct', broken), {code: 'INVALID_INPUT'});
  }
  const first = f.propose('correct', correction(id));
  assert.deepEqual(f.propose('correct', correction(id)), first);
  assert.throws(() => f.propose('correct', correction(id, 'otro texto')), {code: 'CONFLICT'});
});

// What a reader is served, without a write that could repair anything first.
function served(database: string, old: string) {
  const store = new Store(database, true);
  try {
    return {
      old: (store.execute(scope, 'get', {record_id: old}) as {text: string | null}).text,
      saved: store.sameText(scope.namespace, NEW).identical.length,
    };
  } finally { store.close(); }
}

for (const when of ['CORTEX_KILL_AT', 'CORTEX_KILL_AFTER']) {
  test(`C1: killed ${when === 'CORTEX_KILL_AT' ? 'before' : 'after'} any step, a reader is served exactly one of the two, ` +
    'also after a no', {timeout: HANG_MS}, async t => {
    let next = 1, ended = false;
    await Promise.all(Array.from({length: 4}, async () => {
      while (!ended) {
        const n = next++;
        const {f, old, receipt} = corrected(t);
        const run = await f.launch('accept', [receipt.proposal_id, '--hash', receipt.payload_hash, '--json'],
          {hook: true, env: {[when]: String(n)}});
        if (run.signal !== 'SIGKILL') { ended = true; assert.ok(n > 5, run.stderr); break; }
        const state = served(f.database, old);
        assert.equal(Number(state.old !== null) + state.saved, 1, `step ${n}: ${JSON.stringify(state)}`);
        if (state.saved === 0) {
          // Half the cuts answer no, the other half let the proposal expire.
          if (n % 2 === 0) assert.equal(f.cli('reject', [receipt.proposal_id]).status, 0, `step ${n}`);
          else f.queue(store => store.list(), {now: () => Date.now() + 8 * 86_400_000});
          assert.deepEqual(served(f.database, old), {old: OLD, saved: 0}, `step ${n}`);
          assert.deepEqual(live(f), [OLD], `step ${n}`);
        } else {
          // The next command that writes finishes the ledger. The old text was replaced, not withdrawn: it can be saved.
          assert.doesNotThrow(() => f.main(store => store.execute(scope, 'observe',
            {source_ref: 'f', observed_at: OBSERVED, text: OLD, idempotency_key: 'again'})), `step ${n}`);
          assert.match(readFileSync(f.database + '.withdrawn', 'utf8'), new RegExp(`"id":"${old}","superseded_by"`), `step ${n}`);
        }
      }
    }));
  });
}

// The old note is in force, alone, its text never left it and the yes that comes late saves nothing.
function stillOld(f: Fixture, old: string, receipt: {proposal_id: string; payload_hash: string}, step: string) {
  assert.deepEqual(served(f.database, old), {old: OLD, saved: 0}, step);
  const late = f.cli('accept', [receipt.proposal_id, '--hash', receipt.payload_hash, '--json']);
  assert.equal(late.status, 1, `${step}: ${late.stderr}`);
  const said = JSON.parse(late.stdout) as Json;
  assert.deepEqual([said.state, said.applied], ['EXPIRED', null], step);
  assert.deepEqual(live(f), [OLD], step);
  f.main(store => {
    assert.deepEqual(store.history(scope.namespace, old).map(entry => [entry.state, entry.text]), [['current', OLD]], step);
    assert.deepEqual(store.supersessions(scope.namespace), [], step);
  });
}

// Runs the yes of a correction killed at each step in turn, until it runs to its end.
async function killedYes(t: TestContext, when: string, make: () => ReturnType<typeof corrected>,
                         check: (one: ReturnType<typeof corrected>, n: number) => void) {
  let next = 1, ended = false;
  await Promise.all(Array.from({length: 4}, async () => {
    while (!ended) {
      const n = next++;
      const one = make();
      const run = await one.f.launch('accept', [one.receipt.proposal_id, '--hash', one.receipt.payload_hash, '--json'],
        {hook: true, env: {[when]: String(n)}});
      if (run.signal !== 'SIGKILL') { ended = true; assert.ok(n > 3, run.stderr); break; }
      check(one, n);
    }
  }));
}

for (const when of ['CORTEX_KILL_AT', 'CORTEX_KILL_AFTER']) {
  const side = when === 'CORTEX_KILL_AT' ? 'before' : 'after';
  test(`C1: a yes killed ${side} any step, whose proposal then expires, leaves the old note in force`,
    {timeout: HANG_MS}, async t => {
    let expired = 0;
    await killedYes(t, when, () => corrected(t), ({f, old, receipt}, n) => {
      // Past the commit the correction is done: there is nothing left to expire.
      if (served(f.database, old).saved === 1) return;
      expired++;
      f.queue(store => store.list(), {now: () => Date.now() + 8 * 86_400_000});
      stillOld(f, old, receipt, `step ${n}`);
    });
    assert.ok(expired > 0);
  });

  test(`C1: a yes that comes after the proposal expired, killed ${side} any step, leaves the old note in force`,
    {timeout: HANG_MS}, async t => {
    // Proposed eight days ago: the command finds it expired and is the one that records it.
    const late = () => {
      const f = proposalsFixture(t);
      const old = f.seed('old', OLD);
      const receipt = f.propose('correct', correction(old), {now: () => Date.now() - 8 * 86_400_000});
      return {f, old, receipt};
    };
    await killedYes(t, when, late, ({f, old, receipt}, n) => stillOld(f, old, receipt, `step ${n}`));
  });
}

test('C1: a proposal that expires while the yes is being applied leaves the old note in force', t => {
  const {f, old, receipt} = corrected(t);
  // The clock jumps once the change has begun: the check inside its transaction is the one that sees it.
  const main = new Store(f.database);
  let jumped = 0;
  const accept = main.acceptProposal.bind(main);
  main.acceptProposal = ((...args: Parameters<typeof accept>) => {
    jumped = 8 * 86_400_000;
    return accept(...args);
  }) as typeof accept;
  try {
    const outcome = f.queue(store => store.accept(receipt.proposal_id, receipt.payload_hash, scope,
      {main, identityExpired: () => false}), {now: () => Date.now() + jumped});
    assert.ok(jumped > 0);
    assert.deepEqual([outcome.state, outcome.applied], ['EXPIRED', null]);
  } finally { main.close(); }
  stillOld(f, old, receipt, 'expired inside');
});

test('C2: a copy of the new text that derives from the corrected note is not announced as kept', t => {
  const f = proposalsFixture(t);
  const old = f.seed('old', OLD);
  const copy = f.seed('copy', NEW);
  f.main(store => store.execute(scope, 'claim_add', {idempotency_key: 'claim', statement: 'riego del invernadero',
    support: [{record_id: old, group: 'g'}, {record_id: copy, derived_from: old}]}));
  const receipt = f.propose('correct', correction(old));
  assert.doesNotMatch(f.cli('show', [receipt.proposal_id]).stdout, /ya está guardado|no se crea otro/);
  assert.equal(reply(f.cli('show', [receipt.proposal_id, '--json'])).proposal.already_saved, undefined);
  const applied = reply(accept(f, receipt)).applied.record_id;
  assert.notEqual(applied, copy);
  assert.deepEqual(live(f), [NEW]);
});

// The reason of a correction is the words of who proposes it, and may quote a text that is withdrawn. `quoted` prepares
// the fixture, corrects the note and returns the correction and what its reason quotes.
const QUOTED = 'la amapola inventada se planta en marzo';
const quoting = `antes ponía «${QUOTED.toUpperCase()}», y no`;
for (const [label, quoted] of [
  ['of a note already withdrawn', (f: ReturnType<typeof proposalsFixture>, old: string) => {
    const gone = f.seed('gone', QUOTED);
    f.main(store => store.execute(scope, 'revoke',
      {record_id: gone, expected_version: 1, reason: 'sintético', idempotency_key: 'r'}));
    reply(accept(f, f.propose('correct', correction(old, NEW, 'c', quoting))));
  }],
  ['of a derived note that the same correction withdraws', (f: ReturnType<typeof proposalsFixture>, old: string) => {
    const derived = f.seed('derived', QUOTED);
    f.main(store => store.execute(scope, 'claim_add', {idempotency_key: 'claim', statement: 'riego del invernadero',
      support: [{record_id: old, group: 'g'}, {record_id: derived, derived_from: old}]}));
    reply(accept(f, f.propose('correct', correction(old, NEW, 'c', quoting))));
    assert.equal((f.main(store => store.execute(scope, 'get', {record_id: derived})) as Json).text, null);
  }],
] as const) {
  test(`C3: proposals history does not give the text ${label}, quoted in a reason`, t => {
    const f = proposalsFixture(t);
    const old = f.seed('old', OLD);
    quoted(f, old);
    const said = () => ['', old].flatMap(id => [[], ['--json'], ...(id ? [['--with-text'], ['--with-text', '--json']] : [])]
      .map(more => {
        const run = f.cli('history', [...(id ? [id] : []), ...more]);
        assert.equal(run.status, 0, run.stderr);
        return run.stdout + run.stderr;
      })).join('\n');
    assert.match(said(), new RegExp(old));
    assert.doesNotMatch(said(), /amapola/i);
    // A reason kept by a version of before, which wrote the words beside the link.
    const db = new DatabaseSync(f.database);
    db.prepare('UPDATE supersessions SET reason=? WHERE old_id=?').run(quoting, old);
    db.exec("DELETE FROM cortex_meta WHERE key='reasons_checked'");
    db.close();
    assert.doesNotMatch(said(), /amapola/i);
  });
}
