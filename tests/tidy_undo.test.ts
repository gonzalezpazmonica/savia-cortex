import { HANG_MS } from './support/hang.ts';
// SC-019: undoing one card of a tidy batch, or all of it. Invented data only.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { copyFileSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test, type TestContext } from 'node:test';
import { parseBatch, runBatch } from '../src/batch.ts';
import { Store } from '../src/store.ts';
import { applyBatch, showBatch, undo } from '../src/tidy_apply.ts';
import { type Candidate, type Kind, TidyStore } from '../src/tidy_store.ts';
import { NODE_FLAGS, OBSERVED, proposalsFixture, root, scope, type Json } from './support/proposals.ts';

const BRIDGE = ['El puente Norte tiene 40.000 euros de presupuesto.', 'El puente Norte tiene 55.000 euros de presupuesto.'];
const SIGNING = 'Hasta el 30 de junio, los pedidos los firma Luis.';

function tray(t: TestContext, f = proposalsFixture(t)) {
  const open = <T>(use: (tidy: TidyStore, main: Store) => T): T => {
    const tidy = new TidyStore(f.proposals, {mainPath: f.database});
    try {
      const main = new Store(f.database);
      try { return use(tidy, main); } finally { main.close(); }
    } finally { tidy.close(); }
  };
  // Proposes one card for each group of notes and gives the order that answers them all.
  const ask = (kind: Kind, groups: string[][], answer: (card: Json) => Json, reason: Candidate['reason']): Json => open((tidy, main) => {
    tidy.propose(main, scope, 'rule', groups.map(ids => ({kind, reason, notes: ids.map(record_id => ({record_id, version: 1}))})));
    const shown = showBatch(tidy, main, scope, kind);
    return {schema_version: 1, kind, batch_hash: shown.batch_hash,
      cards: shown.cards.map(card => ({proposal_id: card.proposal_id, card_hash: card.card_hash, ...answer(card)}))};
  });
  const apply = (order: Json): Json => open((tidy, main) => applyBatch(tidy, main, scope, order));
  const keep = (kept: string, left: string) => apply(ask('contradiction', [[left, kept]], () => ({answer: 'keep', record_id: kept}), 'conflict'));
  const aside = (id: string) => apply(ask('past_date', [[id]], () => ({answer: 'set_aside', record_id: id}), 'date_passed'));
  const back = (id: string, yes = true): Json => open((tidy, main) => undo(tidy, main, scope, id, yes));
  const batch = (observe: Json[], retire: Json[] = []) => f.main(store => runBatch(store, scope, parseBatch({schema_version: 1, observe, retire})));
  const correct = (id: string, text: string, key = `c-${id}`) => batch([{source_ref: 'fixture:c', observed_at: OBSERVED, text, idempotency_key: key,
    replaces: [{record_id: id, expected_version: 1}]}]).observe[0].record_id;
  const revoke = (id: string, version = 1) => f.main(store => store.execute(scope, 'revoke',
    {record_id: id, expected_version: version, reason: 'sintético', idempotency_key: `r-${id}`}));
  // All that is known of these notes, for comparing before and after.
  const all = (...ids: string[]) => f.main(store => JSON.stringify([(store.reader(scope).batch({schema_version: 1,
    steps: [{op: 'get', record_ids: ids}, {op: 'list', limit: 50, text: true}]}) as Json).steps, ids.map(id => store.history(scope.namespace, id)),
    ...['puente', 'pedidos firma'].flatMap(query => [store.execute(scope, 'search', {query, limit: 50}), store.execute(scope, 'find', {query, limit: 50})]),
    {...store.execute(scope, 'export', {history: true}) as Json, watermark: '', sha256: ''}]));
  const status = (...ids: string[]) => f.main(store => (store.reader(scope).batch({schema_version: 1,
    steps: [{op: 'get', record_ids: ids}]}) as Json).steps[0].records.map((row: Json) => row.status));
  return {...f, open, ask, apply, keep, aside, back, batch, correct, revoke, all, status};
}
type Tray = ReturnType<typeof tray>;
const outcomes = (reply: Json) => reply.cards.map((card: Json) => card.code ?? card.outcome);
const integrity = (f: Tray) => {
  const db = new DatabaseSync(f.database, {readOnly: true});
  try { return db.prepare('PRAGMA integrity_check').get()!.integrity_check; } finally { db.close(); }
};

test('C5: undoing a card gives back both notes as they were, with their history, and leaves nothing in that of the other', t => {
  const f = tray(t);
  const [first, b] = [f.seed('a', 'El puente Norte tiene 30.000 euros.'), f.seed('b', BRIDGE[1])];
  const a = f.correct(first, BRIDGE[0]);
  const before = f.all(first, a, b);
  const reply = f.keep(b, a);
  assert.deepEqual(f.status(first, a, b), ['replaced', 'replaced', 'current']);
  assert.notEqual(f.all(first, a, b), before);
  assert.deepEqual(outcomes(f.back(reply.cards[0].proposal_id, false)), ['would_undo']);
  assert.deepEqual(f.status(a, b), ['replaced', 'current']);
  assert.deepEqual(outcomes(f.back(reply.cards[0].proposal_id)), ['undone']);
  assert.equal(f.all(first, a, b), before);
  assert.equal(f.main(store => store.history(scope.namespace, b)).length, 1);
  assert.deepEqual(outcomes(f.back(reply.cards[0].proposal_id)), ['already_undone']);
  assert.equal(f.all(first, a, b), before);
  // Withdrawing the one that had been its history does not touch the other, nor the other way round.
  f.revoke(a);
  assert.deepEqual(f.status(first, a, b), ['withdrawn', 'withdrawn', 'current']);
  assert.equal(integrity(f), 'ok');
});

test('C5: one card is undone and the others of the batch stay; then the whole batch', t => {
  const f = tray(t);
  const ids = Array.from({length: 6}, (_, i) => f.seed(`n${i}`, `El puente número ${i}.`));
  const before = f.all(...ids);
  const reply = f.apply(f.ask('contradiction', [[ids[0], ids[1]], [ids[2], ids[3]], [ids[4], ids[5]]],
    card => card.notes[0].record_id === ids[4] ? {answer: 'neither'} : {answer: 'keep', record_id: card.notes[0].record_id}, 'conflict'));
  f.back(reply.cards[1].proposal_id);
  assert.deepEqual(f.status(...ids), ['current', 'replaced', 'current', 'current', 'set_aside', 'set_aside']);
  assert.deepEqual(outcomes(f.back(reply.batch_id)), ['undone', 'already_undone', 'undone']);
  assert.equal(f.all(...ids), before);
});

test('C5: a batch whose cards share a note is undone from the last to the first', t => {
  const f = tray(t);
  const [a, b, c] = ['a', 'b', 'c'].map(key => f.seed(key, `El puente ${key}.`));
  const before = f.all(a, b, c);
  // The first keeps a over b, and the second keeps c over a.
  const reply = f.apply(f.ask('contradiction', [[a, b], [c, a]], card => ({answer: 'keep', record_id: card.notes[0].record_id}), 'conflict'));
  assert.deepEqual([outcomes(reply), f.status(a, b, c)], [['applied', 'applied'], ['replaced', 'replaced', 'current']]);
  assert.deepEqual(outcomes(f.back(reply.batch_id)), ['undone', 'undone']);
  assert.equal(f.all(a, b, c), before);
});

test('C5: of two notes that one took in, undoing one card leaves the other where it is', t => {
  const f = tray(t);
  const [a, b, c] = ['a', 'b', 'c'].map(key => f.seed(key, `El puente ${key}.`));
  const reply = f.apply(f.ask('contradiction', [[a, b], [a, c]], card => ({answer: 'keep', record_id: a}), 'conflict'));
  assert.deepEqual(f.status(a, b, c), ['current', 'replaced', 'replaced']);
  f.back(reply.cards[0].proposal_id);
  assert.deepEqual(f.status(a, b, c), ['current', 'current', 'replaced']);
  assert.deepEqual(f.main(store => store.history(scope.namespace, a)).map(v => v.record_id), [c, a]);
});

for (const which of ['the one that left', 'the one that stayed'] as const) {
  test(`C5: with ${which} withdrawn since, it says so without the text and brings nothing back`, t => {
    const f = tray(t);
    const [a, b] = [f.seed('a', BRIDGE[0]), f.seed('b', BRIDGE[1])];
    const reply = f.keep(b, a);
    if (which === 'the one that left') f.revoke(a, 2); else f.revoke(b);
    const before = f.all(a, b);
    for (const yes of [false, true]) {
      const said = f.back(reply.cards[0].proposal_id, yes);
      assert.deepEqual(outcomes(said), ['WITHDRAWN']);
      assert.doesNotMatch(JSON.stringify(said), /euros/);
    }
    assert.equal(f.all(a, b), before);
    assert.equal(f.status(a)[0], 'withdrawn');
  });
}

test('C5: a note set aside and withdrawn since stays withdrawn, and the other one of its card is not moved', t => {
  const f = tray(t);
  const [a, b] = [f.seed('a', BRIDGE[0]), f.seed('b', BRIDGE[1])];
  const reply = f.apply(f.ask('contradiction', [[a, b]], () => ({answer: 'neither'}), 'conflict'));
  f.revoke(a);
  assert.deepEqual(outcomes(f.back(reply.batch_id)), ['WITHDRAWN']);
  assert.deepEqual(f.status(a, b), ['withdrawn', 'set_aside']);
});

test('C5: a text that was withdrawn in another note does not come back by undoing', t => {
  const f = tray(t);
  const [a, b, c] = [f.seed('a', BRIDGE[0]), f.seed('b', BRIDGE[1]), f.seed('c', SIGNING)];
  const twin = f.seed('t', BRIDGE[0].toUpperCase());
  const kept = f.keep(b, a);
  const other = f.seed('u', SIGNING.toUpperCase());
  const set = f.aside(c);
  f.revoke(twin);
  f.revoke(other);
  for (const reply of [kept, set]) {
    const said = f.back(reply.batch_id);
    assert.deepEqual(outcomes(said), ['TEXT_WITHDRAWN']);
    assert.doesNotMatch(JSON.stringify(said), /euros|pedidos/i);
  }
  assert.deepEqual(f.status(a, b, c), ['replaced', 'current', 'set_aside']);
});

test('C5: if the note that stayed was corrected or set aside since, both things are shown and nothing changes', t => {
  const f = tray(t);
  const [a, b, c, d] = [f.seed('a', BRIDGE[0]), f.seed('b', BRIDGE[1]), f.seed('c', SIGNING), f.seed('d', 'Los pedidos los firma Ana.')];
  const first = f.keep(b, a), second = f.keep(d, c);
  const now = f.correct(b, 'El puente Norte tiene 60.000 euros.');
  f.main(store => store.setAside(scope, 'set_aside', {record_id: d, expected_version: 1}, true));
  const before = f.all(a, b, c, d, now);
  const [card] = f.back(first.batch_id).cards;
  assert.equal(card.code, 'CHANGED_SINCE');
  assert.deepEqual(card.notes.map((note: Json) => [note.record_id, note.text]), [[a, BRIDGE[0]], [b, BRIDGE[1]]]);
  assert.deepEqual([card.now.record_id, card.now.text], [now, 'El puente Norte tiene 60.000 euros.']);
  const [other] = f.back(second.batch_id).cards;
  assert.deepEqual([other.code, other.now.record_id, other.now.text, other.now.state], ['CHANGED_SINCE', d, 'Los pedidos los firma Ana.', 'set_aside']);
  assert.equal(f.all(a, b, c, d, now), before);
});

test('C5: a note set aside comes back as it was; recovered by hand, there is nothing left to do', t => {
  const f = tray(t);
  const [a, b] = [f.seed('a', SIGNING), f.seed('b', 'Hasta el 3 de mayo, firma Ana los pedidos.')];
  const before = f.all(a, b);
  const first = f.aside(a), second = f.aside(b);
  f.main(store => store.setAside(scope, 'recover', {record_id: b, expected_version: 1}, true));
  assert.deepEqual([outcomes(f.back(first.batch_id)), outcomes(f.back(second.batch_id))], [['undone'], ['undone']]);
  assert.equal(f.all(a, b), before);
});

test('C5: set aside again by hand since, undoing the old card does not decide over it', t => {
  const f = tray(t);
  const a = f.seed('a', SIGNING);
  const reply = f.aside(a);
  for (const action of ['recover', 'set_aside'] as const) f.main(store => store.setAside(scope, action, {record_id: a, expected_version: 1}, true));
  assert.deepEqual(outcomes(f.back(reply.batch_id)), ['CHANGED_SINCE']);
  assert.deepEqual(f.status(a), ['set_aside']);
});

test('C5: only what a tidy put away can be given back while the other note is in force', t => {
  const f = tray(t);
  const [a, b] = [f.seed('a', BRIDGE[0]), f.seed('b', BRIDGE[1])];
  const now = f.correct(a, 'Corregida a mano.');
  f.keep(now, b);
  const db = new DatabaseSync(f.database);
  t.after(() => db.close());
  // Corrected by hand: the tables do not let it back, as before.
  assert.throws(() => db.exec(`UPDATE records SET version=1, text='${BRIDGE[0]}', withdrawn_at=NULL WHERE id='${a}'`), /impossible/);
  assert.throws(() => db.exec(`UPDATE records SET version=1, text='otro', withdrawn_at=NULL WHERE id='${b}'`), /impossible/);
});

test('C5: a base of the number before gets the rule that lets a note come back', t => {
  const f = tray(t);
  const [a, b] = [f.seed('a', BRIDGE[0]), f.seed('b', BRIDGE[1])];
  const db = new DatabaseSync(f.database);
  db.exec(`DROP TRIGGER guard_records_update; CREATE TRIGGER guard_records_update BEFORE UPDATE ON records
    WHEN OLD.version<>1 AND NEW.version=1 BEGIN SELECT RAISE(ABORT, 'impossible'); END; PRAGMA user_version = 5`);
  db.close();
  const reply = f.keep(b, a);
  assert.deepEqual(outcomes(f.back(reply.batch_id)), ['undone']);
  assert.deepEqual(f.status(a, b), ['current', 'current']);
});

// ── Applying again, and what the ledger says of it ─────────────────────────

test('C5: put away, given back and put away again by another kind of card, withdrawing the one that stays takes both', t => {
  const f = tray(t);
  const [a, b] = [f.seed('a', BRIDGE[0]), f.seed('b', BRIDGE[1])];
  f.back(f.keep(b, a).batch_id);
  const again = f.apply(f.ask('same_idea', [[b, a]], () => ({answer: 'keep', record_id: b}), 'same_meaning'));
  assert.deepEqual([outcomes(again), f.status(a, b)], [['applied'], ['replaced', 'current']]);
  assert.deepEqual(f.main(store => store.history(scope.namespace, b)).map(v => v.record_id), [a, b]);
  f.revoke(b);
  assert.deepEqual(f.status(a, b), ['withdrawn', 'withdrawn']);
});

// ── Copies ─────────────────────────────────────────────────────────────────

test('C5: after a copy is restored, undoing says that it can no longer do it, and a copy from before an undo keeps what was undone', t => {
  const f = tray(t);
  const [a, b, c, d] = [f.seed('a', BRIDGE[0]), f.seed('b', BRIDGE[1]), f.seed('c', SIGNING), f.seed('d', 'Los pedidos los firma Ana.')];
  const kept = f.keep(b, a), undone = f.keep(d, c);
  const bundle = f.main(store => store.execute(scope, 'export', {history: true})) as Json;
  f.back(undone.batch_id);
  const watermark = (f.main(store => store.execute(scope, 'export', {})) as Json).watermark;
  rmSync(f.database);
  process.env.CORTEX_WITHDRAWAL_WATERMARK = watermark;
  const target = new Store(f.database, false, undefined, undefined, {exclusive: true});
  try { target.execute(scope, 'restore', bundle); } finally { target.close(); delete process.env.CORTEX_WITHDRAWAL_WATERMARK; }
  assert.deepEqual(f.status(a, b, c, d), ['replaced', 'current', 'current', 'current']);
  const before = f.all(a, b, c, d);
  for (const reply of [kept, undone]) for (const yes of [false, true]) {
    assert.deepEqual(outcomes(f.back(reply.batch_id, yes)), [reply === kept ? 'NOT_IN_DATABASE' : 'already_undone']);
  }
  assert.equal(f.all(a, b, c, d), before);
});

test('C5: a file of the database from before the undo, put back by hand, is undone again', t => {
  const f = tray(t);
  const [a, b] = [f.seed('a', BRIDGE[0]), f.seed('b', BRIDGE[1])];
  const reply = f.keep(b, a);
  const file = join(f.dir, 'before.sqlite');
  copyFileSync(f.database, file);
  f.back(reply.batch_id);
  const before = f.all(a, b);
  copyFileSync(file, f.database);
  assert.deepEqual(f.status(a, b), ['replaced', 'current']);
  assert.deepEqual(outcomes(f.back(reply.batch_id)), ['undone']);
  assert.equal(f.all(a, b), before);
});

// ── Cuts ───────────────────────────────────────────────────────────────────

// Every step of one order of the terminal, killed just before it, and the same order sent again.
async function cuts(make: () => {f: Tray; args: string[]; input: string; check: (label: string, ended: boolean) => void}) {
  const run = (f: Tray, [verb, ...more]: string[], input: string, env: Json) => new Promise<{signal: NodeJS.Signals | null; status: number | null; stdout: string; stderr: string}>(resolve => {
    const child = spawn(process.execPath, [...NODE_FLAGS, '--import', './tests/support/accept_hook.ts', 'src/cli.ts', 'ordenar', verb,
      f.scopePath, f.database, f.proposals, ...more, '--json'], {cwd: root, env: {...process.env, ...env}, timeout: HANG_MS});
    let stdout = '', stderr = '';
    child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk; });
    child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
    child.stdin.on('error', () => {});
    child.stdin.end(input);
    child.on('close', (status, signal) => resolve({signal, status, stdout, stderr}));
  });
  const whole = make();
  const file = join(whole.f.dir, 'steps');
  await run(whole.f, whole.args, whole.input, {CORTEX_STEPS: file});
  const all = readFileSync(file, 'utf8').trim().split('\n');
  assert.ok(all.filter(step => step === 'exec COMMIT').length >= 2, all.join(' | '));
  let next = 0;
  await Promise.all(Array.from({length: 4}, async () => {
    while (next < all.length) {
      const n = ++next;
      const one = make();
      const ended = await run(one.f, one.args, one.input, {CORTEX_KILL_AT: String(n)});
      assert.equal(ended.signal, 'SIGKILL', `step ${n} was not reached: ${ended.stderr}`);
      one.check(`step ${n} ${all[n - 1]}`, false);
      const again = await run(one.f, one.args, one.input, {});
      assert.equal(again.status, 0, `after step ${n} ${all[n - 1]}: ${again.stdout}${again.stderr}`);
      one.check(`after step ${n} ${all[n - 1]}, sent again`, true);
    }
  }));
}

test('C4: applying, killed at any step, leaves each card whole or not at all, and the same order ends it', async t => {
  await cuts(() => {
    const f = tray(t);
    const [a, b, c] = [f.seed('a', BRIDGE[0]), f.seed('b', BRIDGE[1]), f.seed('c', SIGNING)];
    const order = f.ask('contradiction', [[b, a], [b, c]], card => card.notes[1].record_id === a ? {answer: 'keep', record_id: b} :
      {answer: 'set_aside', record_id: c}, 'conflict');
    return {f, args: ['aplicar'], input: JSON.stringify(order), check: (label, ended) => {
      const [x, y, z] = f.status(a, b, c);
      assert.equal(y, 'current', label);
      if (!ended) return assert.ok(['current', 'replaced'].includes(x) && ['current', 'set_aside'].includes(z), `${label}: ${x} ${z}`);
      assert.deepEqual([x, z], ['replaced', 'set_aside'], label);
      assert.deepEqual(f.main(store => store.history(scope.namespace, b)).map(v => v.record_id), [a, b], label);
      const summary = f.open((tidy, main) => tidy.summary(main, scope));
      assert.deepEqual([summary.waiting, summary.batches.length, summary.batches[0].cards.length], [0, 1, 2], label);
    }};
  });
});

test('C4: after a cut between the database and the tray, only looking puts the tray right, and what was done can be undone', t => {
  const f = tray(t);
  const [a, b] = [f.seed('a', BRIDGE[0]), f.seed('b', BRIDGE[1])];
  const order = f.ask('contradiction', [[b, a]], () => ({answer: 'keep', record_id: b}), 'conflict');
  // The database has the change; the tray does not get to write it.
  const cutting = (name: 'applyTidy' | 'undoTidy', use: (tidy: TidyStore, main: Store) => unknown) => f.open((tidy, main) => {
    const whole = (main[name] as (...args: unknown[]) => unknown).bind(main);
    Object.assign(main, {[name]: (...args: unknown[]) => { whole(...args); throw new Error('cut'); }});
    assert.throws(() => use(tidy, main), {code: 'UNAVAILABLE'});
  });
  const states = () => f.open((tidy, main) => tidy.summary(main, scope)).batches.map(batch => batch.cards.map(card => card.state));
  cutting('applyTidy', (tidy, main) => applyBatch(tidy, main, scope, order));
  assert.deepEqual(states(), [['applied']]);
  cutting('undoTidy', (tidy, main) => undo(tidy, main, scope, order.cards[0].proposal_id, true));
  assert.deepEqual([states(), f.status(a, b)], [[['undone']], ['current', 'current']]);
  assert.equal(f.open((tidy, main) => tidy.propose(main, scope, 'rule', [{kind: 'contradiction', reason: 'conflict',
    notes: [a, b].map(record_id => ({record_id, version: 1}))}])).answered_before, 1);
});

test('C5: undoing, killed at any step, ends with the same order, and nothing is lost in between', async t => {
  await cuts(() => {
    const f = tray(t);
    const [a, b, c] = [f.seed('a', BRIDGE[0]), f.seed('b', BRIDGE[1]), f.seed('c', SIGNING)];
    const reply = f.apply(f.ask('contradiction', [[b, a], [b, c]], card => card.notes[1].record_id === a ? {answer: 'keep', record_id: b} :
      {answer: 'set_aside', record_id: c}, 'conflict'));
    return {f, args: ['deshacer', reply.batch_id, '--yes'], input: '', check: (label, ended) => {
      const [x, y, z] = f.status(a, b, c);
      assert.equal(y, 'current', label);
      if (!ended) return assert.ok(['current', 'replaced'].includes(x) && ['current', 'set_aside'].includes(z), `${label}: ${x} ${z}`);
      assert.deepEqual([x, z], ['current', 'current'], label);
      assert.deepEqual(f.main(store => store.history(scope.namespace, b)).map(v => v.record_id), [b], label);
    }};
  });
});

test('C4: applying again what was undone, killed at any step, ends with the same order and leaves no way back for a withdrawn text', async t => {
  await cuts(() => {
    const f = tray(t);
    const [a, b] = [f.seed('a', BRIDGE[0]), f.seed('b', BRIDGE[1])];
    f.back(f.keep(b, a).batch_id);
    const order = f.ask('same_idea', [[b, a]], () => ({answer: 'keep', record_id: b}), 'same_meaning');
    return {f, args: ['aplicar'], input: JSON.stringify(order), check: (label, ended) => {
      if (!ended) return assert.equal(f.status(b)[0], 'current', label);
      assert.deepEqual(f.status(a, b), ['replaced', 'current'], label);
      f.revoke(b);
      assert.deepEqual(f.status(a, b), ['withdrawn', 'withdrawn'], label);
    }};
  });
});
