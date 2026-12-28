import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';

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
  const cli = (args: string[], input: unknown = '') => {
    const run = spawnSync(process.execPath, [
      '--disable-warning=ExperimentalWarning', '--experimental-strip-types', 'src/cli.ts', ...args,
    ], {input: typeof input === 'string' ? input : JSON.stringify(input), encoding: 'utf8'});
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
  return {dir, scope, database, cli, claims, json, note, revoke};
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
