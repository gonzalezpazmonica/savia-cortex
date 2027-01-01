// What a yes will do is a datum, not a sentence: `effect.code` in `proposals show` and `list`. Each code is
// taken from a real proposal, and accepting it must do what the code said. Invented data only.
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { describe, EFFECT_PHRASES } from '../src/proposal_view.ts';
import { observeInput, OBSERVED, proposalsFixture, revokeInput, scope, TEXT, type Json } from './support/proposals.ts';

const OLD = 'El invernadero de prueba se riega los martes';
const NEW = 'El invernadero de prueba se riega los jueves';

const correction = (record_id: string, text = NEW, key = 'c1', expected_version = 1): Json => ({
  record_id, expected_version, text, reason: 'cambió el turno de riego',
  provenance: {source_ref: 'fixture:client', observed_at: OBSERVED}, idempotency_key: key,
});

type Fixture = ReturnType<typeof proposalsFixture>;
type Receipt = {proposal_id: string; payload_hash: string};
type Env = {env?: Json};

const parsed = (run: {status: number | null; stdout: string; stderr: string}) => {
  assert.equal(run.status, 0, run.stderr);
  return JSON.parse(run.stdout) as Json;
};
const shown = (f: Fixture, p: Receipt, options: Env = {}) =>
  parsed(f.cli('show', [p.proposal_id, '--json'], options)).proposal as Json;
const listed = (f: Fixture, p: Receipt, options: Env = {}) =>
  (parsed(f.cli('list', ['--all', '--json'], options)).proposals as Json[]).find(entry => entry.proposal_id === p.proposal_id)!;
// Both commands say the same code.
function code(f: Fixture, p: Receipt, options: Env = {}): string {
  const one = shown(f, p, options);
  assert.deepEqual(listed(f, p, options).effect, one.effect, 'list and show disagree');
  return one.effect.code;
}
const accept = (f: Fixture, p: Receipt, extra: string[] = [], options: Env = {}) =>
  f.cli('accept', [p.proposal_id, '--hash', p.payload_hash, '--json', ...extra], options);
const live = (f: Fixture) => f.records().filter(row => row.text !== null).map(row => String(row.text)).sort();
const retire = (f: Fixture, record_id: string) =>
  f.main(store => store.execute(scope, 'revoke', {record_id, expected_version: 1, reason: 'x', idempotency_key: 'x'}));
// Accepting ends the proposal as not applied, and no note changes.
function refused(f: Fixture, p: Receipt, failure: string) {
  const before = live(f);
  const run = accept(f, p);
  assert.equal(run.status, 1, run.stdout);
  assert.equal((JSON.parse(run.stdout) as Json).error, failure);
  assert.deepEqual(live(f), before);
}

test('saves: a new note, and accepting keeps it', t => {
  const f = proposalsFixture(t);
  const p = f.propose('observe', observeInput());
  assert.equal(code(f, p), 'saves');
  assert.equal(parsed(accept(f, p)).outcome, 'accepted');
  assert.deepEqual(live(f), [TEXT]);
});

test('erases: a withdrawal, and accepting removes the text', t => {
  const f = proposalsFixture(t);
  const p = f.propose('revoke', revokeInput(f.seed('old', OLD)));
  assert.equal(code(f, p), 'erases');
  assert.equal(parsed(accept(f, p)).outcome, 'accepted');
  assert.deepEqual(live(f), []);
});

test('replaces: a correction, and accepting swaps one text for the other', t => {
  const f = proposalsFixture(t);
  const p = f.propose('correct', correction(f.seed('old', OLD)));
  assert.equal(code(f, p), 'replaces');
  assert.equal(parsed(accept(f, p)).outcome, 'accepted');
  assert.deepEqual(live(f), [NEW]);
});

test('replaces: a correction to a text another note holds still erases the old one', t => {
  const f = proposalsFixture(t);
  const old = f.seed('old', OLD);
  f.seed('other', NEW);
  const p = f.propose('correct', correction(old));
  assert.equal(code(f, p), 'replaces');
  assert.equal(parsed(accept(f, p)).already_saved, true);
  assert.deepEqual(live(f), [NEW]);
});

test('already_saved: the same text again, and accepting creates nothing', t => {
  const f = proposalsFixture(t);
  f.seed('own', TEXT);
  const p = f.propose('observe', observeInput());
  assert.equal(code(f, p), 'already_saved');
  assert.equal(parsed(accept(f, p)).already_saved, true);
  assert.deepEqual(live(f), [TEXT]);
});

test('similar_exists: a yes without keeping both does nothing, for a new note and for a correction', t => {
  const f = proposalsFixture(t);
  f.seed('own', 'la cafeteria');
  const old = f.seed('old', OLD);
  const near = [f.propose('observe', observeInput('k1', 'La cafetería')),
    f.propose('correct', correction(old, 'La Cafeteria'))];
  for (const p of near) {
    const before = live(f);
    assert.equal(code(f, p), 'similar_exists');
    const run = accept(f, p);
    assert.equal(run.status, 1);
    assert.match(run.stderr, /SIMILAR_EXISTS/);
    assert.deepEqual(live(f), before);
    assert.equal(shown(f, p).state, 'PENDING');
  }
  assert.equal(parsed(accept(f, near[0]!, ['--keep-both'])).outcome, 'accepted');
});

test('nothing_changed: the note changed after the proposal, or is not there', t => {
  const f = proposalsFixture(t);
  const old = f.seed('old', OLD);
  const all = [f.propose('revoke', revokeInput(old)), f.propose('correct', correction(old))];
  retire(f, old);
  for (const p of all) {
    assert.equal(code(f, p), 'nothing_changed');
    refused(f, p, 'STALE_VERSION');
  }
  const missing = f.propose('revoke', revokeInput('no-such-record', 'r2'));
  assert.equal(code(f, missing), 'nothing_changed');
  refused(f, missing, 'NOT_FOUND');
});

test('nothing_gone: the note was already withdrawn when it was proposed', t => {
  const f = proposalsFixture(t);
  const old = f.seed('old', OLD);
  retire(f, old);
  for (const p of [f.propose('revoke', revokeInput(old, 'r1', 2)), f.propose('correct', correction(old, NEW, 'c1', 2))]) {
    assert.equal(code(f, p), 'nothing_gone');
    refused(f, p, 'ALREADY_REVOKED');
  }
});

test('nothing_same: a correction to the text it already has', t => {
  const f = proposalsFixture(t);
  const p = f.propose('correct', correction(f.seed('old', OLD), OLD));
  assert.equal(code(f, p), 'nothing_same');
  refused(f, p, 'SAME_TEXT');
});

// A database with a withdrawal, read from a state directory that does not have its key.
function keyless(f: Fixture) {
  retire(f, f.seed('gone', 'nota que se retira'));
  const dir = mkdtempSync(join(f.dir, 'state-'));
  return {env: {CORTEX_STATE_DIR: dir}};
}

test('unknown: without the withdrawal key a new text cannot be judged, and a yes changes nothing', t => {
  const f = proposalsFixture(t);
  const old = f.seed('old', OLD);
  const options = keyless(f);
  for (const p of [f.propose('observe', observeInput()), f.propose('correct', correction(old))]) {
    const before = live(f);
    assert.equal(code(f, p, options), 'unknown');
    assert.equal(accept(f, p, [], options).status, 1);
    assert.deepEqual(live(f), before);
    assert.equal(shown(f, p, options).state, 'PENDING');
  }
  // A withdrawal does not need the key: it goes on saying what it does.
  const p = f.propose('revoke', revokeInput(old));
  assert.equal(code(f, p, options), 'erases');
  assert.equal(parsed(accept(f, p, [], options)).outcome, 'accepted');
});

test('unknown: a text withheld because the clock is behind', t => {
  const f = proposalsFixture(t);
  const p = f.propose('observe', observeInput(), {now: () => Date.now() + 3_600_000});
  assert.deepEqual(listed(f, p).effect, {code: 'unknown'});
  assert.equal(accept(f, p).status, 1);
  assert.deepEqual(live(f), []);
});

test('a decided proposal has no effect', t => {
  const f = proposalsFixture(t);
  const p = f.propose('observe', observeInput());
  parsed(accept(f, p));
  assert.equal(shown(f, p).effect, null);
  assert.equal(listed(f, p).effect, null);
});

test('what changes between looking and accepting is still checked at acceptance', t => {
  const f = proposalsFixture(t);
  const old = f.seed('old', OLD);
  const p = f.propose('correct', correction(old));
  assert.equal(code(f, p), 'replaces');
  retire(f, old);
  refused(f, p, 'STALE_VERSION');
});

test('the sentence is chosen from the code: other words, same code', t => {
  const f = proposalsFixture(t);
  const id = f.seed('old', OLD);
  const view = f.shown(f.propose('revoke', revokeInput(id)).proposal_id);
  const target = () => ({version: 1, text: OLD, source_ref: 'fixture:old', dependents: 0});
  const original = EFFECT_PHRASES.erases;
  t.after(() => { EFFECT_PHRASES.erases = original; });
  EFFECT_PHRASES.erases = () => 'Otras palabras.';
  const described = describe(view, target);
  assert.deepEqual(described.data.effect, {code: 'erases'});
  assert.equal(described.data.effects!.if_accepted, 'Otras palabras.');
  assert.match(described.text({accept: 'a', reject: 'r'}), /Si dices que SÍ: Otras palabras\./);
});

// SC-006 annex A4 adds these.
const FIELDS = ['kind', 'project'];
test('the fields that were there stay, and only the effect, the kind and the project are added', t => {
  const f = proposalsFixture(t);
  const p = f.propose('observe', observeInput());
  const before = ['proposal_id', 'operation', 'state', 'state_text', 'failure_code', 'payload_hash', 'proposed_at',
    'expires_at', 'decided_at', 'proposer', 'provenance', 'record_id', 'expected_version', 'text', 'reason',
    'record_source_ref', 'target_changed', 'dependents', 'hidden_characters', 'effects', 'withdrawn_before'];
  for (const entry of [shown(f, p), listed(f, p)]) {
    assert.deepEqual(Object.keys(entry).filter(key => key !== 'effect' && !FIELDS.includes(key)), before);
    for (const key of FIELDS) assert.ok(key in entry, key);
    assert.match(entry.effects.if_accepted, /^Se guarda este texto como un recuerdo nuevo/);
  }
});

// Withdraws a note that holds `text`, so that proposing it again meets a withdrawn text.
function withdrawnText(f: Fixture, text: string) {
  const id = f.seed('gone', text);
  retire(f, id);
  return id;
}
// A yes that says nothing about the withdrawal stores nothing and leaves the proposal to be decided.
function plainYesRefused(f: Fixture, p: Receipt, failure: string, extra: string[] = []) {
  const before = live(f);
  const run = accept(f, p, extra);
  assert.equal(run.status, 1, run.stdout);
  assert.ok(run.stderr.includes(`"error":"${failure}"`), run.stderr);
  assert.deepEqual(live(f), before);
  assert.equal(shown(f, p).state, 'PENDING');
}

for (const operation of ['observe', 'correct'] as const) {
  test(`withdrawn_before: a plain yes to ${operation} stores nothing, and list says so too`, t => {
    const f = proposalsFixture(t);
    const gone = withdrawnText(f, NEW);
    const p = operation === 'observe' ? f.propose('observe', observeInput('k1', NEW)) :
      f.propose('correct', correction(f.seed('old', OLD)));
    assert.equal(code(f, p), 'withdrawn_before');
    for (const entry of [shown(f, p), listed(f, p)]) {
      assert.deepEqual(entry.withdrawn_before.map((found: Json) => found.record_id), [gone]);
      assert.match(entry.effects.if_accepted, /se retiró antes.*--despite-withdrawal/);
      assert.doesNotMatch(entry.effects.if_accepted, /--keep-both/);
    }
    plainYesRefused(f, p, 'WITHDRAWN_BEFORE');
    assert.equal(parsed(accept(f, p, ['--despite-withdrawal', gone])).outcome, 'accepted');
    assert.deepEqual(live(f), [NEW]);
  });
}

test('withdrawn_before: said over similar_exists, and the sentence names both answers', t => {
  const f = proposalsFixture(t);
  const gone = withdrawnText(f, 'La cafetería');
  f.seed('own', 'la cafeteria');
  const p = f.propose('observe', observeInput('k1', 'La cafetería'));
  assert.equal(code(f, p), 'withdrawn_before');
  assert.match(shown(f, p).effects.if_accepted, /--despite-withdrawal y --keep-both/);
  plainYesRefused(f, p, 'SIMILAR_EXISTS');
  plainYesRefused(f, p, 'WITHDRAWN_BEFORE', ['--keep-both']);
  assert.equal(parsed(accept(f, p, ['--keep-both', '--despite-withdrawal', gone])).outcome, 'accepted');
});

test('the sentence of every code is the one chosen by it', t => {
  const f = proposalsFixture(t);
  const id = f.seed('old', OLD);
  const view = {
    observe: f.shown(f.propose('observe', observeInput('k1', NEW)).proposal_id),
    revoke: f.shown(f.propose('revoke', revokeInput(id)).proposal_id),
    correct: f.shown(f.propose('correct', correction(id)).proposal_id),
    link: f.shown(f.propose('link', {record_id: id, expected_version: 1, condition_id: f.seed('spec', 'una especificación inventada'),
      condition_version: 1, provenance: observeInput('link').provenance, idempotency_key: 'link-1'}).proposal_id),
    review: f.shown(f.propose('review', {record_id: id, expected_version: 1, valid_until: '2041-06-30',
      provenance: {source_ref: 'fixture:review', observed_at: '2026-01-01T00:00:00Z'}, idempotency_key: 'k-review'}).proposal_id),
  };
  const at = (version: number, text = OLD) => () => ({version, text, source_ref: 'fixture:old', dependents: 0});
  const none = {identical: [], similar: []};
  const near = {identical: [], similar: [{record_id: 'n', text: NEW}]};
  const gone = [{record_id: 'g', withdrawn_at: null}];
  const expected = 2; // A proposal made against version 2 of a note: already withdrawn.
  const late = {...view.revoke, payload: {...view.revoke.payload as Json, expected_version: expected}};
  const cases = {
    saves: () => describe(view.observe, at(1)),
    dates: () => describe(view.review, at(1)),
    erases: () => describe(view.revoke, at(1)),
    replaces: () => describe(view.correct, at(1)),
    already_saved: () => describe(view.observe, at(1), [], undefined, {identical: ['n'], similar: []}),
    similar_exists: () => describe(view.observe, at(1), [], undefined, near),
    withdrawn_before: () => describe(view.observe, at(1), gone, undefined, none),
    nothing_changed: () => describe(view.revoke, at(2)),
    nothing_gone: () => describe(late, at(expected)),
    nothing_same: () => describe(view.correct, at(1, NEW)),
    target_set_aside: () => describe(view.correct, () => ({...at(1)(), aside: true})),
    unknown: () => describe(view.observe, at(1), [], 'WITHDRAWAL_KEY_MISSING'),
    // SC-036: a link is described apart and its sentence is its own; here only the choice of each code is asked.
    links: () => describe(view.link, at(1)),
    scope_withdrawn: () => describe({...view.observe, payload: {...view.observe.payload as Json, scope: {origin: '(hidden)'}}}, at(1)),
    // Two notes to be replaced that hold in different places, and a proposal that does not say where the new one holds.
    scopes_differ: () => describe({...view.correct, payload: {...view.correct.payload as Json,
      replaces: ['a', 'b'].map(record_id => ({record_id, expected_version: 1}))}}, record => ({...at(1)(), scope: {origin: String(record)}})),
  };
  assert.deepEqual(Object.keys(EFFECT_PHRASES).sort(), Object.keys(cases).sort());
  const phrases = {...EFFECT_PHRASES};
  t.after(() => { Object.assign(EFFECT_PHRASES, phrases); });
  for (const key of Object.keys(phrases) as Array<keyof typeof phrases>) EFFECT_PHRASES[key] = () => `frase de ${key}`;
  for (const [key, run] of Object.entries(cases)) {
    const {data} = run();
    assert.deepEqual(data.effect, {code: key});
    assert.equal(data.effects!.if_accepted, `frase de ${key}`);
  }
});
