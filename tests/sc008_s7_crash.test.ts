import { HANG_MS } from './support/hang.ts';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test, type TestContext } from 'node:test';
import { observeInput, proposalsFixture, revokeInput, scope, TEXT, type Json } from './support/proposals.ts';

// S7: the local command is killed with SIGKILL before and after every write step it takes
// (tests/support/accept_hook.ts). After each cut: nothing was applied twice, nothing is reported as
// accepted that is not in the database, and repeating the command finishes the job.

type Fixture = ReturnType<typeof proposalsFixture>;
type Case = {f: Fixture; id: string; hash: string; target?: string};

function observeCase(t: TestContext): Case {
  const f = proposalsFixture(t);
  const receipt = f.propose('observe', observeInput());
  return {f, id: receipt.proposal_id, hash: receipt.payload_hash};
}
function revokeCase(t: TestContext): Case {
  const f = proposalsFixture(t);
  const target = f.seed('target', 'nota que se va a retirar');
  const receipt = f.propose('revoke', revokeInput(target));
  return {f, id: receipt.proposal_id, hash: receipt.payload_hash, target};
}

// Whether the database holds the change. A withdrawal is read from the file itself: a cut between the ledger
// and COMMIT leaves a record that readers already hide (SC-014 rule 8) although nothing is committed.
const applied = ({f, target}: Case) => {
  if (target === undefined) return f.records().filter(row => row.text === TEXT).length;
  const db = new DatabaseSync(f.database);
  try { return db.prepare('SELECT count(*) AS n FROM records WHERE id=? AND version=2').get(target)!.n as number; } finally { db.close(); }
};

type When = 'CORTEX_KILL_AT' | 'CORTEX_KILL_AFTER';

// Runs `verb` cut at step n (before or after it) and returns the steps it reached and whether it was killed.
async function cutAt(run: Case, verb: string, extra: string[], when: When, n: number) {
  const steps = join(run.f.dir, 'steps');
  const result = await run.f.launch(verb, extra, {hook: true, env: {[when]: String(n), CORTEX_STEPS: steps}});
  const reached = existsSync(steps) ? readFileSync(steps, 'utf8').trim().split('\n') : [];
  if (result.signal !== 'SIGKILL') assert.equal(result.status, 0, `uncut run: ${result.stderr}`);
  return {reached, killed: result.signal === 'SIGKILL'};
}

// One fresh case per step: first an uncut run to count them, then every cut, a few at a time.
async function everyStep(make: () => Case, verb: string, extra: (run: Case) => string[], when: When,
  check: (run: Case, n: number, step: string) => Promise<void> | void): Promise<string[]> {
  const whole = make();
  const all = (await cutAt(whole, verb, extra(whole), when, 0)).reached;
  const cuts: string[] = [];
  let next = 1;
  await Promise.all(Array.from({length: 4}, async () => {
    while (next <= all.length) {
      const n = next++;
      const run = make();
      const {reached, killed} = await cutAt(run, verb, extra(run), when, n);
      assert.ok(killed, `${verb} step ${n} was not reached`);
      cuts[n - 1] = reached.at(-1)!;
      await check(run, n, cuts[n - 1]);
    }
  }));
  return cuts;
}

const hashed = (run: Case) => [run.id, '--hash', run.hash, '--json'];

for (const [name, make] of [['observe', observeCase], ['revoke', revokeCase]] as const) {
  for (const when of ['CORTEX_KILL_AT', 'CORTEX_KILL_AFTER'] as const) {
    test(`accept ${name}, killed ${when === 'CORTEX_KILL_AT' ? 'before' : 'after'} each step, applies once`, {timeout: HANG_MS}, async t => {
      const cuts = await everyStep(() => make(t), 'accept', hashed, when, async (run, n, step) => {
        // What the store says matches what the database holds, whichever side of the commit the cut fell.
        const before = applied(run);
        assert.ok(before === 0 || before === 1, `step ${n}`);
        assert.equal(run.f.shown(run.id).state, before ? 'ACCEPTED' : 'PENDING', `step ${n} ${step}`);

        const again = await run.f.launch('accept', hashed(run));
        assert.equal(again.status, 0, `step ${n}: ${again.stderr}`);
        const reply = JSON.parse(again.stdout) as Json;
        assert.equal(reply.outcome, 'accepted', `step ${n}`);
        assert.equal(reply.already_decided, before === 1, `step ${n}`);
        assert.equal(applied(run), 1, `step ${n}`);
        const third = JSON.parse((await run.f.launch('accept', hashed(run))).stdout) as Json;
        assert.deepEqual(third.applied, reply.applied, `step ${n}`);
        assert.equal(applied(run), 1, `step ${n}`);
        assert.equal(run.f.records().length, 1, `step ${n}`);
        const view = run.f.shown(run.id);
        assert.equal(view.state, 'ACCEPTED', `step ${n}`);
        assert.equal(view.payload, null, `step ${n}`);
      });
      // The cuts really went through both databases: the change, its receipt and both commits.
      for (const step of ['run INSERT INTO receipts', 'run UPDATE proposals SET', 'output',
        name === 'revoke' ? 'ledger' : 'run INSERT INTO records']) {
        assert.ok(cuts.some(cut => cut.startsWith(step)), `no cut at ${step}: ${cuts.join(' | ')}`);
      }
      assert.ok(cuts.filter(cut => cut === 'exec COMMIT').length >= 2, cuts.join(' | '));
      t.diagnostic(`${cuts.length} cuts: ${cuts.join(' | ')}`);
    });
  }

  test(`accept ${name}, cut after the change and then expired, rejected and restored, reads accepted (G15)`, {timeout: HANG_MS}, async t => {
    let checked = 0;
    await everyStep(() => make(t), 'accept', hashed, 'CORTEX_KILL_AT', run => {
      // Only the cuts that left the change in the database, whether or not the proposal got marked.
      if (applied(run) !== 1) return;
      checked++;
      const later = Date.now() + 30 * 86_400_000;
      // Nothing reads it first: the rejection, after the expiry, is what touches the store.
      assert.throws(() => run.f.queue(store => store.reject(run.id), {now: () => later}), {code: 'NOT_PENDING'});
      run.f.queue(store => store.invalidateNamespace(scope.namespace), {now: () => later});
      assert.equal(run.f.shown(run.id).state, 'ACCEPTED');
      assert.equal(applied(run), 1);
    });
    assert.ok(checked > 1, 'there are cuts between the two commits');
  });
}

test('reject, killed before and after each step, ends rejected or still pending, never applied', {timeout: HANG_MS}, async t => {
  for (const when of ['CORTEX_KILL_AT', 'CORTEX_KILL_AFTER'] as const) {
    await everyStep(() => observeCase(t), 'reject', run => [run.id], when, async (run, n) => {
      const state = run.f.shown(run.id).state;
      assert.ok(state === 'PENDING' || state === 'REJECTED', `step ${n}: ${state}`);
      const again = await run.f.launch('reject', [run.id]);
      assert.equal(again.status, state === 'PENDING' ? 0 : 1, `step ${n}: ${again.stderr}`);
      assert.equal(run.f.shown(run.id).state, 'REJECTED');
      assert.equal(run.f.records().length, 0);
    });
  }
});

test('list and show, killed at each step, change no record and leave the proposal pending', {timeout: HANG_MS}, async t => {
  for (const verb of ['list', 'show']) {
    await everyStep(() => observeCase(t), verb, run => verb === 'show' ? [run.id] : [], 'CORTEX_KILL_AT', run => {
      assert.equal(run.f.shown(run.id).state, 'PENDING');
      assert.equal(run.f.records().length, 0);
    });
  }
});

// The store as S5 and S6 left it, plus one ended proposal that still holds its text.
function downgrade(run: Case): Case {
  const db = new DatabaseSync(run.f.proposals);
  db.exec(`DROP TRIGGER proposals_immutable; DROP TABLE binding;
    ALTER TABLE proposals DROP COLUMN record_id; ALTER TABLE proposals DROP COLUMN record_version;
    ALTER TABLE proposals DROP COLUMN apply_receipt; PRAGMA user_version = 0;
    INSERT INTO proposals VALUES('old-failed','fixture','alpha','observe','old','FAILED','h','{"text":"texto antiguo"}',
      '2026-12-01T00:00:00.000Z','2026-12-08T00:00:00.000Z','2026-12-02T00:00:00.000Z','STALE_VERSION',NULL,NULL,'{}')`);
  db.close();
  return run;
}

test('the migration of an S5 store, killed at each step, is finished by the next command', {timeout: HANG_MS}, async t => {
  await everyStep(() => downgrade(observeCase(t)), 'accept', hashed, 'CORTEX_KILL_AT', async (run, n) => {
    const again = await run.f.launch('accept', hashed(run));
    assert.equal(again.status, 0, `step ${n}: ${again.stderr}`);
    assert.equal(applied(run), 1, `step ${n}`);
    assert.equal(run.f.shown(run.id).state, 'ACCEPTED');
    assert.equal(run.f.shown('old-failed').payload, null, 'an S5 store loses the text of its ended proposals (G2)');
  });
});

test('a database moved away between the proposal and the acceptance changes nothing', t => {
  const run = observeCase(t);
  renameSync(run.f.database, run.f.database + '.moved');
  const result = run.f.cli('accept', [run.id, '--hash', run.hash]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /UNAVAILABLE/);
  assert.equal(existsSync(run.f.database), false, 'a mistyped path creates no database');
  const moved = run.f.cli('accept', [run.id, '--hash', run.hash], {database: run.f.database + '.moved'});
  assert.match(moved.stderr, /PROPOSAL_STORE_MISMATCH/);
  renameSync(run.f.database + '.moved', run.f.database);
  assert.equal(run.f.shown(run.id).state, 'PENDING');
  assert.equal(run.f.records().length, 0);
});
