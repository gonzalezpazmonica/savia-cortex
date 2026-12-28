import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { Store } from '../src/store.ts';

// SC-007 annex A6: `cortex claims add|group|list|explain`.
type Dict = Record<string, any>;
const OBSERVED_AT = '2026-12-20T10:00:00.000Z';
const SENTENCE = 'The invented pipeline gets faster with the shared cache';

function workspace(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'cortex-claims-cli-'));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  const scope = join(dir, 'scope.json');
  writeFileSync(scope, JSON.stringify({principal: 'fixture', namespace: 'one'}));
  const database = join(dir, 'store');
  const cli = (args: string[], input: unknown = '', race?: Dict) => {
    const run = spawnSync(process.execPath, [
      '--disable-warning=ExperimentalWarning', '--experimental-strip-types',
      ...(race ? ['--import', './tests/support/claims_race.ts'] : []), 'src/cli.ts', ...args,
    ], {input: typeof input === 'string' ? input : JSON.stringify(input), encoding: 'utf8',
      env: race ? {...process.env, CLAIMS_RACE: JSON.stringify(race)} : process.env});
    assert.ifError(run.error);
    return {status: run.status, stdout: run.stdout, stderr: run.stderr};
  };
  const claims = (verb: string, rest: string[] = [], input?: unknown) => cli(['claims', verb, scope, database, ...rest], input);
  const json = (verb: string, rest: string[] = [], input?: unknown) => {
    const run = claims(verb, [...rest, '--json'], input);
    assert.equal(run.status, 0, run.stderr);
    return JSON.parse(run.stdout) as Dict;
  };
  let counter = 0;
  const note = (text: string, source_ref = `synthetic:${counter}`) => {
    const run = cli(['observe', scope, database], {source_ref, observed_at: OBSERVED_AT, text, idempotency_key: `n-${++counter}`});
    assert.equal(run.status, 0, run.stderr);
    return JSON.parse(run.stdout).record_id as string;
  };
  const revoke = (record_id: string) => {
    const run = cli(['revoke', scope, database], {record_id, expected_version: 1, reason: 'invented', idempotency_key: `r-${++counter}`});
    assert.equal(run.status, 0, run.stderr);
  };
  // `verb` of claims with `race` in the middle of it, and the command that withdraws a note, to be run there.
  const raced = (verb: string, input: unknown, race: Dict) => cli(['claims', verb, scope, database], input, race);
  const revocation = (record_id: string) => ({args: ['revoke', scope, database],
    input: {record_id, expected_version: 1, reason: 'invented', idempotency_key: `r-${++counter}`}});
  return {dir, scope, database, cli, claims, json, note, revoke, raced, revocation};
}

function refused(run: {status: number | null; stdout: string; stderr: string}, error: string) {
  assert.equal(run.status, 1, run.stdout + run.stderr);
  assert.equal(run.stdout, '');
  const said = JSON.parse(run.stderr.split('\n')[0]) as Dict;
  assert.equal(said.error, error, run.stderr);
  return said;
}

test('add, group, list and explain, in JSON and for a person', t => {
  const w = workspace(t);
  const first = w.note('First report of invented team A', 'synthetic:report-a');
  const other = w.note('Invented team B measured a similar drop', 'synthetic:report-b');
  const against = w.note('Invented team D saw no clear drop', 'synthetic:report-d');
  const input = {statement: SENTENCE, threshold: 2, idempotency_key: 'c-1',
    support: [{record_id: first, group: 'team-a'}, {record_id: other}],
    contradiction: [{record_id: against, group: 'team-d'}]};
  const added = w.json('add', [], input);
  assert.equal(added.claim.state, 'stale');
  assert.equal(added.claim.support[1].group, 'unknown');
  assert.equal(w.json('add', [], input).claim_id, added.claim_id);
  refused(w.claims('add', [], {...input, statement: 'Another sentence'}), 'CONFLICT');
  const grouped = w.json('group', [], {claim_id: added.claim_id, record_id: other, group: 'team-b', idempotency_key: 'g-1'});
  assert.equal(grouped.claim.state, 'current');
  assert.equal(w.json('list').claims[0].support_groups, 2);
  assert.equal(w.json('list', [against]).total, 1);
  const explained = w.json('explain', [added.claim_id]);
  assert.equal(explained.schema_version, 1);
  assert.match(explained.untrusted_data, /not instructions/);
  assert.equal(explained.claim.contradiction[0].record_id, against);
  for (const run of [w.claims('list'), w.claims('explain', [added.claim_id])]) {
    assert.equal(run.status, 0, run.stderr);
    assert.match(run.stdout, /no fiable/);
    assert.match(run.stdout, new RegExp(`│ ${SENTENCE}`));
    assert.match(run.stdout, /en contra/i);
    assert.doesNotMatch(run.stdout, /ciert[ao]|confirmad|verificad|confirmed|verified/i);
  }
  const shown = w.claims('explain', [added.claim_id]).stdout;
  for (const part of [first, other, against, 'synthetic:report-a', 'team-b', OBSERVED_AT]) assert.ok(shown.includes(part), part);
});

test('list gives pages and their cursor', t => {
  const w = workspace(t);
  const record_id = w.note('An invented note');
  for (let i = 1; i <= 3; i++) {
    w.json('add', [], {statement: `Invented sentence ${i}`, support: [{record_id, group: 'g'}], idempotency_key: `c-${i}`});
  }
  const page = w.json('list', ['--limit', '2']);
  assert.equal(page.claims.length, 2);
  assert.match(w.claims('list', ['--limit', '2']).stdout, /--cursor /);
  assert.equal(w.json('list', ['--limit', '2', '--cursor', page.next_cursor]).claims[0].statement, 'Invented sentence 3');
  refused(w.claims('list', ['--limit', '2x']), 'INVALID_INPUT');
});

test('none of them creates a database, and list and explain change no byte', t => {
  const w = workspace(t);
  for (const [verb, rest, input] of [
    ['list', [], undefined], ['explain', ['x'], undefined],
    ['add', [], {statement: 's', idempotency_key: 'k'}],
    ['group', [], {claim_id: 'c', record_id: 'r', group: 'g', idempotency_key: 'k'}],
  ] as const) {
    refused(w.claims(verb, [...rest], input), 'UNAVAILABLE');
    assert.equal(existsSync(w.database), false, verb);
    assert.equal(existsSync(`${w.database}.withdrawn`), false, verb);
  }
  const record_id = w.note('An invented note');
  const {claim_id} = w.json('add', [], {statement: SENTENCE, support: [{record_id, group: 'g'}], idempotency_key: 'c'});
  const before = readFileSync(w.database);
  w.claims('list');
  w.claims('explain', [claim_id]);
  assert.deepEqual(readFileSync(w.database), before);
});

test('wrong shapes print the usage and exit 2; a closed input refuses what it does not know', t => {
  const w = workspace(t);
  const record_id = w.note('An invented note');
  for (const args of [[], ['remove', w.scope, w.database], ['explain', w.scope, w.database],
    ['add', w.scope, w.database, 'extra'], ['list', w.scope, w.database, '--all']]) {
    const run = w.cli(['claims', ...args]);
    assert.equal(run.status, 2, JSON.stringify(args));
    assert.match(run.stderr, /^Usage: cortex claims /);
  }
  const base = {statement: SENTENCE, idempotency_key: 'c'};
  for (const input of [
    'not json', {...base, contradictions: []}, {...base, support: [{record_id, goup: 'g'}]},
    // The word that says nothing is known cannot be the name of a group.
    {...base, support: [{record_id, group: 'unknown'}]},
  ]) refused(w.claims('add', [], input), 'INVALID_INPUT');
  refused(w.claims('add', [], {...base, namespace: 'two'}), 'UNAUTHORIZED');
  assert.equal(w.json('list').total, 0);
});

test('an expired identity is refused', t => {
  const w = workspace(t);
  w.note('An invented note');
  writeFileSync(w.scope, JSON.stringify({principal: 'fixture', namespace: 'one', expires_at: '2020-01-01T00:00:00Z'}));
  refused(w.claims('list'), 'IDENTITY_EXPIRED');
});

test('a sentence that repeats a source has to say so, and is withheld once that source leaves', t => {
  const w = workspace(t);
  const text = 'the runners were upgraded that week';
  const record_id = w.note(text);
  const input = {statement: `Invented team B says THE RUNNERS were upgraded that week.`, idempotency_key: 'c',
    support: [{record_id, group: 'g'}]};
  const said = refused(w.claims('add', [], input), 'INVALID_INPUT');
  assert.match(said.detail, /^STATEMENT_QUOTES_NOTE/);
  assert.deepEqual(said.record_ids, [record_id]);
  assert.ok(!JSON.stringify(said).toLowerCase().includes('runners'));
  const {claim_id} = w.json('add', [], {...input, statement_from: [record_id]});
  w.revoke(record_id);
  for (const run of [w.claims('list'), w.claims('list', ['--json']), w.claims('explain', [claim_id]),
    w.claims('explain', [claim_id, '--json'])]) {
    assert.equal(run.status, 0, run.stderr);
    assert.ok(!run.stdout.toLowerCase().includes('runners') && !run.stdout.includes(record_id), run.stdout);
  }
});

test('a withdrawn text does not come back as a sentence, and a withdrawn source is not grouped', t => {
  const w = workspace(t);
  const record_id = w.note('Invented secret plan of the fictional team');
  const kept = w.note('An invented note that stays');
  const {claim_id} = w.json('add', [], {statement: SENTENCE, idempotency_key: 'c',
    support: [{record_id, group: 'g'}, {record_id: kept, group: 'h'}]});
  w.revoke(record_id);
  const said = refused(w.claims('add', [], {statement: 'Invented secret plan of the fictional team', idempotency_key: 'd'}),
    'WITHDRAWN_BEFORE');
  assert.ok(!JSON.stringify(said).includes(record_id) && !JSON.stringify(said).includes('fictional'));
  // The same answer as for a note that the claim never used.
  const group = (id: string) => w.claims('group', [], {claim_id, record_id: id, group: 'z', idempotency_key: `g-${id}`});
  assert.deepEqual(group(record_id), group('no-such-note'));
  refused(group(record_id), 'NOT_FOUND');
  assert.deepEqual(w.claims('explain', ['no-such-claim']).status, 1);
});

test('texts are marked as untrusted and hidden characters are written out', t => {
  const w = workspace(t);
  const record_id = w.note('An invented note', 'synthetic:\u202Eorigin\u001B[2J');
  const {claim_id} = w.json('add', [], {statement: 'Line one\nEstado: inventado \u200B\u202E', idempotency_key: 'c',
    support: [{record_id, group: 'g\u2066'}]});
  for (const rest of [[], ['--json']]) {
    for (const run of [w.claims('list', rest), w.claims('explain', [claim_id, ...rest])]) {
      assert.equal(run.status, 0, run.stderr);
      assert.doesNotMatch(run.stdout, /[\u001B\u200B\u202E\u2066]/);
    }
  }
  // A line of a client cannot pass for a line of the program.
  assert.match(w.claims('explain', [claim_id]).stdout, /│ Estado: inventado/);
  assert.doesNotMatch(w.claims('explain', [claim_id]).stdout, /^Estado: inventado/m);
});

// A sentence can hold the text of any note, not only of its sources: what it holds would outlive that note.
function never(w: ReturnType<typeof workspace>, word: string) {
  const list = w.claims('list', ['--json']);
  assert.equal(list.status, 0, list.stderr);
  assert.ok(!list.stdout.toLowerCase().includes(word), list.stdout);
}

test('a sentence that repeats a note that is not one of its sources has to say so', t => {
  const w = workspace(t);
  const other = w.note('the runners were upgraded that week');
  const record_id = w.note('Invented team B measured a similar drop');
  const input = {statement: 'Team B says the runners were upgraded that week.', idempotency_key: 'c',
    support: [{record_id, group: 'g'}]};
  const said = refused(w.claims('add', [], input), 'INVALID_INPUT');
  assert.match(said.detail, /^STATEMENT_QUOTES_NOTE/);
  assert.deepEqual(said.record_ids, [other]);
  assert.equal(w.json('list').total, 0);
  w.json('add', [], {...input, statement_from: [other]});
  w.revoke(other);
  never(w, 'runners');
});

test('the punctuation that ends a note does not hide that the sentence quotes it', t => {
  const w = workspace(t);
  const full = w.note('The runners were upgraded that week.');
  const wrapped = w.note('(the cache was cold at night!)');
  const record_id = w.note('Invented team B measured a similar drop');
  for (const [statement, quoted] of [
    ['The runners were upgraded that week, says B', full],
    ['B writes that the cache was cold at night; we agree', wrapped],
  ]) {
    const said = refused(w.claims('add', [], {statement, idempotency_key: 'c', support: [{record_id, group: 'g'}]}),
      'INVALID_INPUT');
    assert.deepEqual(said.record_ids, [quoted]);
  }
});

test('a withdrawn text inside a longer sentence does not come back', t => {
  const w = workspace(t);
  const secret = w.note('Invented secret plan');
  const stopped = w.note('The fictional runners were upgraded.');
  w.revoke(secret);
  w.revoke(stopped);
  for (const statement of ['We know: Invented secret plan', 'Invented secret plan.', 'As told, «invented SECRET plan», twice',
    'The fictional runners were upgraded, says B']) {
    const said = refused(w.claims('add', [], {statement, idempotency_key: 'c'}), 'WITHDRAWN_BEFORE');
    assert.ok(!JSON.stringify(said).includes(secret) && !JSON.stringify(said).includes(stopped));
  }
  assert.equal(w.json('list').total, 0);
});

test('a sentence that repeats a text that a correction replaced is refused, unless a current note says it', t => {
  const w = workspace(t);
  const old = w.note('the build takes ten minutes');
  const store = new Store(w.database);
  const scope = {principal: 'fixture', namespace: 'one'};
  const current = (store.acceptProposal(scope, 'fix', {operation: 'correct', record_id: old, expected_version: 1,
    text: 'the build takes four minutes', change_reason: 'invented',
    provenance: {source_ref: 'synthetic:fix', observed_at: OBSERVED_AT}}, () => {}) as {record_id: string}).record_id;
  const extended = w.note('the cache is cold');
  const longer = (store.acceptProposal(scope, 'longer', {operation: 'correct', record_id: extended, expected_version: 1,
    text: 'the cache is cold at night', change_reason: 'invented',
    provenance: {source_ref: 'synthetic:longer', observed_at: OBSERVED_AT}}, () => {}) as {record_id: string}).record_id;
  store.close();
  const said = refused(w.claims('add', [], {statement: 'Team B: the build takes ten minutes', idempotency_key: 'c',
    support: [{record_id: current, group: 'g'}]}), 'INVALID_INPUT');
  assert.match(said.detail, /^STATEMENT_QUOTES_REPLACED_NOTE/);
  assert.deepEqual(said.record_ids, [old]);
  w.json('add', [], {statement: 'Team B: the cache is cold at night', idempotency_key: 'd', statement_from: [longer],
    support: [{record_id: longer, group: 'g'}]});
});

test('a note that derives from a withdrawn one and is not withdrawn yet does not come out, not even by its id', t => {
  const w = workspace(t);
  const origin = w.note('Invented origin report');
  const copy = w.note('forwarded figures of the invented origin');
  const reason = w.note('Invented reason of a withdrawal');
  // Cut off between the withdrawal and the recomputation: what derives from the origin still has its text.
  const store = new Store(w.database, false, undefined, undefined,
    {traversalBound: 0, afterWithdrawalRecorded: () => { throw new Error('interrupted'); }} as never);
  const scope = {principal: 'fixture', namespace: 'one'};
  // A key that others can read is not used: the withdrawal leaves no mark, so only the note itself tells.
  const keyFile = join(process.env.CORTEX_STATE_DIR!, 'withdrawal.key');
  if (!existsSync(keyFile)) writeFileSync(keyFile, `${'1'.repeat(64)}\n`);
  chmodSync(keyFile, 0o644);
  t.after(() => chmodSync(keyFile, 0o600));
  store.execute(scope, 'claim_add', {idempotency_key: 'first', statement: SENTENCE,
    support: [{record_id: origin, group: 'g'}, {record_id: copy, derived_from: origin}]});
  assert.throws(() => store.execute(scope, 'withdraw', {record_ids: [origin], reason_record_id: reason,
    idempotency_key: 'r'}), /interrupted/);
  store.close();
  chmodSync(keyFile, 0o600);
  const said = refused(w.claims('add', [], {statement: 'B says: forwarded figures of the invented origin',
    idempotency_key: 'c'}), 'WITHDRAWN_BEFORE');
  assert.ok(!JSON.stringify(said).includes(copy));
});

test('a database older than its ledger says on stderr which notes it hides, never on stdout', t => {
  const w = workspace(t);
  const record_id = w.note('An invented note that leaves');
  const {claim_id} = w.json('add', [], {statement: SENTENCE, support: [{record_id, group: 'g'}], idempotency_key: 'c'});
  const older = readFileSync(w.database);
  w.revoke(record_id);
  writeFileSync(w.database, older);
  for (const run of [w.claims('list', ['--json']), w.claims('explain', [claim_id, '--json'])]) {
    assert.equal(run.status, 0, run.stderr);
    assert.ok(!run.stdout.includes(record_id), run.stdout);
    const warning = JSON.parse(run.stderr.split('\n')[0]);
    assert.equal(warning.warning, 'WITHDRAWN_BY_LEDGER');
    assert.ok(run.stderr.includes(record_id), run.stderr);
  }
});

// A withdrawal that ends while `add` or `group` checks: what was read before it cannot decide what is written.
function movedUnder(run: {status: number | null; stdout: string; stderr: string}, ...absent: string[]) {
  const said = refused(run, 'UNAVAILABLE');
  assert.match(said.detail, /^LEDGER_CHANGED/);
  for (const part of absent) assert.ok(!run.stderr.toLowerCase().includes(part.toLowerCase()), run.stderr);
}

test('a note withdrawn while add checks the sentence does not stay inside the claim', t => {
  const w = workspace(t);
  // With an earlier withdrawal there are marks to compare with, as in any database in use.
  w.revoke(w.note('An invented note that already left'));
  const quoted = w.note('the runners were upgraded that week');
  const input = {statement: 'Team B says the runners were upgraded that week.', idempotency_key: 'c'};
  movedUnder(w.raced('add', input, {at: 'before-scan', run: [w.revocation(quoted)]}), quoted, 'runners');
  assert.equal(w.json('list').total, 0);
  refused(w.claims('add', [], input), 'WITHDRAWN_BEFORE');
});

test('a note saved and withdrawn after add has read the notes does not stay inside the claim', t => {
  const w = workspace(t);
  w.note('An invented note');
  const keyed = w.note('An invented note that leaves in between');
  const input = {statement: 'An invented note that leaves in between, says B', idempotency_key: 'c', statement_from: [keyed]};
  movedUnder(w.raced('add', input, {at: 'after-scan', run: [w.revocation(keyed)]}), keyed, 'leaves in between');
  assert.equal(w.json('list').total, 0);
});

test('a refusal does not name a note that was withdrawn while add checked', t => {
  const w = workspace(t);
  const quoted = w.note('the runners were upgraded that week');
  const input = {statement: 'Team B says the runners were upgraded that week.', idempotency_key: 'c'};
  movedUnder(w.raced('add', input, {at: 'after-scan', run: [w.revocation(quoted)]}), quoted);
});

test('add waits for a withdrawal that holds the database and has not reached the ledger yet', t => {
  const w = workspace(t);
  w.note('An invented note');
  const hold = {database: w.database, ready: join(w.dir, 'held'),
    line: JSON.stringify({namespace: 'one', id: 'synthetic-in-flight'})};
  movedUnder(w.raced('add', {statement: SENTENCE, idempotency_key: 'c'}, {at: 'after-scan', hold}));
  assert.equal(w.json('list').total, 0);
});

test('group does not annotate a source that was withdrawn after it read the claim', t => {
  const w = workspace(t);
  const leaving = w.note('An invented note that leaves');
  const {claim_id} = w.json('add', [], {statement: SENTENCE, idempotency_key: 'c', support: [{record_id: leaving}]});
  const input = {claim_id, record_id: leaving, group: 'g', idempotency_key: 'g'};
  movedUnder(w.raced('group', input, {at: 'after-view', run: [w.revocation(leaving)]}), leaving);
  refused(w.claims('group', [], input), 'NOT_FOUND');
});

test('the symbols that end a note do not hide that the sentence quotes it', t => {
  const w = workspace(t);
  const check = w.note('The deploy key rotates monthly \u2705');
  const euro = w.note('\u20ac the invented budget was approved \u20ac');
  const code = w.note('`restart the invented worker`');
  const symbols = w.note('\u2705\u2705');
  for (const [statement, quoted] of [
    ['The deploy key rotates monthly, says B', check],
    ['B writes: the invented budget was approved.', euro],
    ['To fix it, restart the invented worker, says B', code],
    // A note of symbols alone is still found as it is.
    ['B answered \u2705\u2705 to the invented question', symbols],
  ]) {
    const said = refused(w.claims('add', [], {statement, idempotency_key: 'c'}), 'INVALID_INPUT');
    assert.deepEqual(said.record_ids, [quoted], statement);
  }
});

test('the contract and the annex say what is left open', () => {
  const contract = readFileSync('docs/contracts/claims-v0.md', 'utf8');
  const annex = readFileSync('docs/specs/SC-007-A6-claim-reading.md', 'utf8');
  for (const text of [contract, annex]) {
    assert.match(text, /LEDGER_CHANGED/);
    assert.match(text, /between that last look and the write/);
    assert.match(text, /punctuation marks and symbols around one word/);
  }
  assert.match(contract, /punctuation or symbols/);
  assert.match(contract, /invisible characters/);
});
