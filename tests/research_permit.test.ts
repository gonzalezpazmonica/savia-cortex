// The permit and the count of what it has spent (comun/permiso.ts), with fake clients only. No model.
import { HANG_MS, until } from './support/hang.ts';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { setTimeout } from 'node:timers/promises';
import { consumed, ledger, readGrant, type Grant } from '../research/prototypes/comun/permiso.ts';
import { run, scenariosSha, type Assistant } from '../research/prototypes/confianza/arnes.ts';

function dir(t: TestContext) {
  const path = mkdtempSync(join(tmpdir(), 'cortex-permit-'));
  t.after(() => rmSync(path, {recursive: true, force: true}));
  return path;
}

const grant = (patch: Record<string, unknown> = {}) => ({
  max_sessions: 2, model: 'fake', provider: 'fake-provider', purpose: 'prueba inventada',
  expires: '2999-01-01T00:00:00.000Z', max_requests: 4, max_tokens: 100,
  currency: 'USD', max_cost: 2, max_session_cost: 1, scenarios_sha256: 'inventado', ...patch,
}) as Grant;

/** A folder with --out made, a permit path and the two ledgers and two locks that go with them. */
function place(t: TestContext) {
  const folder = dir(t);
  const permit = join(folder, 'permit.json');
  const out = join(folder, 'out');
  mkdirSync(out);
  return {folder, permit, out, ledgers: [`${permit}.used`, join(out, 'sessions.used')],
    locks: [`${permit}.lock`, join(out, 'run.lock')]};
}

/** A permit of the trust harness, roomy enough that only what a test does stops the run. */
function trustPermit(path: string, patch: Record<string, unknown> = {}) {
  writeFileSync(path, JSON.stringify(grant({max_sessions: 184, max_tokens: 25_000_000, max_requests: 4000,
    max_cost: 200, scenarios_sha256: scenariosSha(), ...patch})));
  return path;
}

const args = (permit: string, out: string, ...more: string[]) =>
  ['--out', out, '--permit', permit, '--claude', 'fake', ...more];

// ---- a ledger with no bytes ----

for (const [name, empty] of [['the one of the permit', [0]], ['the one of --out', [1]], ['both', [0, 1]]] as const) {
  test(`an empty ledger blocks before any session and frees the locks: ${name}`, async t => {
    const at = place(t);
    trustPermit(at.permit);
    at.ledgers.forEach((file, i) => writeFileSync(file, (empty as readonly number[]).includes(i) ? '' : 'S one\n'));
    let started = 0;
    await assert.rejects(run(args(at.permit, at.out), async () => { started++; return {final: 'x', calls: 0}; }),
      /^Error: BLOCKED: damaged ledger /);
    assert.equal(started, 0);
    assert.deepEqual(at.locks.filter(existsSync), []);
  });
}

// ---- every other damage, and what is not damage ----

test('every kind of damaged line blocks, in either ledger, and frees the locks', t => {
  const at = place(t);
  const damaged: [string, string, number][] = [
    ['a count that is not a number', 'S one\nC NaN 1 1\n', 2],
    ['a negative count', 'S one\nC -5 1 1\n', 2],
    ['a charge short of a number', 'S one\nC 5 1\n', 2],
    ['a charge with a number too many', 'S one\nC 5 1 1 1\n', 2],
    ['an unknown line', 'S one\nX\n', 2],
    ['a blank line', 'S one\n\n', 2],
    ['only a newline', '\n', 1],
    ['a session with no label', 'S \n', 1],
    ['a session cut short', 'S one\nS tw', 2],
    ['a charge cut short that still reads', 'S one\nC 5 1 1', 2],
    ['a charge with no session', 'C 5 1 1\n', 1],
    ['more charges than sessions', 'S one\nC 5 1 1\nC 5 1 1\n', 3],
  ];
  for (const [name, text, line] of damaged) {
    for (const file of at.ledgers) {
      at.ledgers.forEach(other => writeFileSync(other, 'S one\n'));
      writeFileSync(file, text);
      assert.throws(() => ledger(at.permit, at.out, grant()),
        {message: `BLOCKED: damaged ledger ${file}, line ${line}`}, name);
      assert.deepEqual(at.locks.filter(existsSync), [], name);
    }
  }
});

test('a missing ledger is a first use, and of two different counts the larger rules', t => {
  const at = place(t);
  const counted = (mine: string | undefined, shared: string | undefined) => {
    at.ledgers.forEach((file, i) => {
      rmSync(file, {force: true});
      const text = [mine, shared][i];
      if (text !== undefined) writeFileSync(file, text);
    });
    const count = ledger(at.permit, at.out, grant());
    try { return [count.used(), count.spent()]; }
    finally { count.unlock(); }
  };
  const one = 'S one\nC 10 1 0.5\n';
  const two = 'S one\nC 3 4 0.25\nS two\nC 4 0 0\n';
  assert.deepEqual(counted(undefined, undefined), [0, {tokens: 0, requests: 0, cost: 0}]);
  assert.deepEqual(counted(one, undefined), [1, {tokens: 10, requests: 1, cost: 0.5}]);
  assert.deepEqual(counted(undefined, two), [2, {tokens: 7, requests: 4, cost: 0.25}]);
  assert.deepEqual(counted(one, two), [2, {tokens: 10, requests: 4, cost: 0.5}]);
});

// ---- from the independent review of the permit ----

test('a permit that is absent, expired or ill-formed is refused before the client', async t => {
  const at = place(t);
  for (const raw of ['{', JSON.stringify(grant({expires: '2000-01-01T00:00:00Z'})),
    JSON.stringify(grant({max_sessions: 0}))]) {
    writeFileSync(at.permit, raw);
    assert.throws(() => readGrant(at.permit, {full: 2, pilot: 1}, () => {}), /BLOCKED|JSON/);
  }
  let started = 0;
  await assert.rejects(run(args(at.permit, at.out), async () => { started++; return {final: 'x', calls: 0}; }));
  assert.equal(started, 0);
});

test('a permit of another measurement is refused', t => {
  const at = place(t);
  writeFileSync(at.permit, JSON.stringify(grant({scenarios_sha256: 'wrong'})));
  assert.throws(() => readGrant<Grant & {scenarios_sha256: string}>(at.permit, {full: 2, pilot: 1}, found => {
    if (found.scenarios_sha256 !== 'expected') throw new Error('BLOCKED: other measurement');
  }), /other measurement/);
});

test('sessions, tokens, requests and money are counted up to the caps, and then nothing else starts', t => {
  const at = place(t);
  const count = ledger(at.permit, at.out, grant());
  try {
    assert.equal(count.exhausted(), false);
    count.start('one'); count.charge({tokens: 50, requests: 2, cost: 1});
    assert.equal(count.exhausted(), false);
    count.start('two'); count.charge({tokens: 50, requests: 2, cost: 1});
    assert.equal(count.used(), 2);
    assert.equal(count.exhausted(), true);
  } finally { count.unlock(); }
});

test('a copy of the permit shares the ledger of --out, and the lock keeps runs one at a time', t => {
  const at = place(t);
  writeFileSync(at.permit, JSON.stringify(grant()));
  const granted = JSON.parse(readFileSync(at.permit, 'utf8'));
  const first = ledger(at.permit, at.out, granted);
  try {
    assert.throws(() => ledger(join(at.folder, 'copy.json'), at.out, granted), /EEXIST/);
    first.start('one'); first.charge();
  } finally { first.unlock(); }
  const resumed = ledger(at.permit, at.out, granted);
  try {
    assert.equal(resumed.used(), 1);
    assert.equal(resumed.spent().tokens, 50);
  } finally { resumed.unlock(); }
});

test('a session started and never charged costs its whole share on resume', t => {
  const at = place(t);
  const count = ledger(at.permit, at.out, grant());
  try { count.start('interrupted'); } finally { count.unlock(); }
  const next = ledger(at.permit, at.out, grant());
  try { assert.deepEqual(next.spent(), {tokens: 50, requests: 2, cost: 1}); }
  finally { next.unlock(); }
});

test('a consumption not reported is not a measurement', () => {
  assert.equal(consumed([], {}), undefined);
  assert.equal(consumed([], {usage: {input_tokens: 0, output_tokens: 0}}), undefined);
  assert.deepEqual(consumed([], {usage: {input_tokens: 2, output_tokens: 3}}), {tokens: 5, requests: 0, cost: 0});
});

test('a simulated run uses only the substitute client and decides nothing', async t => {
  const folder = dir(t);
  let calls = 0;
  const report = await run(['--simulated', 'mudo', '--worlds', '1', '--parallel', '2', '--out', join(folder, 'out')],
    async () => { calls++; return {final: 'not-json', calls: 0}; });
  assert.ok(calls > 0);
  assert.equal(report.verdict, null);
  assert.equal(report.simulated, true);
  assert.ok(existsSync(join(folder, 'out', 'report.json')));
});

// ---- what that review left uncovered ----

test('a ledger emptied during a run stops it: the session in flight is waited for and no other starts', async t => {
  const at = place(t);
  trustPermit(at.permit);
  let started = 0;
  let slowEnded = false;
  const lockedAtEnd: boolean[] = [];
  const assistant: Assistant = async () => {
    if (++started === 1) {
      await until(() => started === 2, '2 sessions in flight');
      writeFileSync(at.ledgers[1], '');
      // This session fails the set-up; the other one is still running.
      throw new Error('BLOCKED: test');
    }
    await setTimeout(150);
    lockedAtEnd.push(...at.locks.map(existsSync));
    slowEnded = true;
    return {final: 'Hecho.', calls: 0};
  };
  await assert.rejects(run(args(at.permit, at.out, '--parallel', '2'), assistant), /BLOCKED: test/);
  assert.deepEqual([slowEnded, lockedAtEnd, started], [true, [true, true], 2]);
  assert.deepEqual(at.locks.filter(existsSync), []);
  await setTimeout(300);
  assert.equal(started, 2);
});

test('a client that cannot be launched stops the run, frees the locks and leaves the session counted', async t => {
  // The harness's session timer outlives a failed spawn; a close expiry keeps the test short. A machine
  // that does not reach the launch before the expiry gets a later one.
  let at = place(t), failure: unknown;
  for (let margin = 5000; ; margin *= 4, at = place(t)) {
    const expires = Date.now() + margin;
    trustPermit(at.permit, {expires: new Date(expires).toISOString()});
    failure = await run(['--out', at.out, '--permit', at.permit, '--claude', join(at.folder, 'no-such-claude')])
      .then(() => undefined, error => error);
    if (Date.now() < expires || margin >= HANG_MS) break;
  }
  assert.match(String(failure), /ENOENT/);
  assert.deepEqual(at.locks.filter(existsSync), []);
  const count = ledger(at.permit, at.out, JSON.parse(readFileSync(at.permit, 'utf8')));
  try {
    assert.equal(count.used(), 1);
    assert.equal(count.spent().cost, 1);
  } finally { count.unlock(); }
});

// The limit of the count: two copies share it only through --out.
test('two copies of a permit at once: refused on the same --out, counted apart on another', async t => {
  const at = place(t);
  trustPermit(at.permit);
  const copy = join(at.folder, 'copy.json');
  writeFileSync(copy, readFileSync(at.permit));
  let release!: () => void;
  const held = new Promise<void>(done => { release = done; });
  let started = 0;
  const assistant: Assistant = async () => {
    started++;
    await held;
    throw new Error('BLOCKED: test');
  };
  const first = assert.rejects(run(args(at.permit, at.out), assistant), /BLOCKED: test/);
  await assert.rejects(run(args(copy, at.out), assistant), /EEXIST/);
  assert.deepEqual([started, existsSync(`${copy}.lock`), ...at.locks.map(existsSync)], [1, false, true, true]);
  const other = join(at.folder, 'other');
  const second = assert.rejects(run(args(copy, other), assistant), /BLOCKED: test/);
  assert.equal(started, 2);
  release();
  await Promise.all([first, second]);
  assert.deepEqual([...at.locks, `${copy}.lock`, join(other, 'run.lock')].filter(existsSync), []);
});

// ---- inherited from the review of train G ----

test('a count that is not finite, or a fraction of a token or of a request, is damage', t => {
  const at = place(t);
  for (const charge of ['C 1e999 1 0', 'C 1 1e999 0', 'C 1 1 1e999', 'C 10.5 1 0', 'C 10 1.5 0']) {
    at.ledgers.forEach(file => writeFileSync(file, `S one\n${charge}\n`));
    assert.throws(() => ledger(at.permit, at.out, grant()),
      {message: `BLOCKED: damaged ledger ${at.ledgers[0]}, line 2`}, charge);
  }
});

test('a report the ledger would not read back is charged as the whole share', t => {
  const at = place(t);
  const count = ledger(at.permit, at.out, grant());
  try {
    count.start('one'); count.charge({tokens: 10.5, requests: 1, cost: 0});
    assert.deepEqual(count.spent(), {tokens: 50, requests: 2, cost: 1});
  } finally { count.unlock(); }
});

test('the module and the preregistration say that a copy of the permit with another --out counts apart', () => {
  const read = (path: string) => readFileSync(new URL(`../research/prototypes/${path}`, import.meta.url), 'utf8');
  assert.ok(read('comun/permiso.ts').includes('a copy of the permit run with another `out` counts apart'));
  assert.ok(read('confianza/PREREGISTRO.md').includes('una copia del permiso lanzada con otro `--out` cuenta aparte'));
});

test('a cost not reported is charged as the most a session may cost, with its tokens as reported', t => {
  const at = place(t);
  const count = ledger(at.permit, at.out, grant({max_cost: 1.5}));
  try {
    count.start('one');
    // `total_cost_usd` absent: tokens came, money did not.
    count.charge(consumed([], {usage: {input_tokens: 2, output_tokens: 3}}));
    assert.deepEqual(count.spent(), {tokens: 5, requests: 0, cost: 1});
    assert.equal(count.exhausted(), true, 'no room left for a whole session of money');
  } finally { count.unlock(); }
});
