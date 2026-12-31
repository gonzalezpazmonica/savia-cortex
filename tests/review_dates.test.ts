import { HANG_MS } from './support/hang.ts';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, test, type TestContext } from 'node:test';
import type { CortexError, Store } from '../src/store.ts';
import { assertNoNetworkAttempts, denyNetwork } from './fixtures/sc007_a1_scene.ts';
import { timed } from './support/clock.ts';
import { conversation } from './support/conversation.ts';
import { NODE_FLAGS, proposalsFixture, root } from './support/proposals.ts';

// SC-034: notes with a date to check them again (docs/specs/SC-034-review-dates.md). Invented data only.
denyNetwork();
after(assertNoNetworkAttempts);

type Json = Record<string, any>;
// Later than anything the machine running this writes down by itself.
const NOW = Date.parse('2041-07-15T12:00:00.000Z');
const LAST_DAY = '2041-06-30';
const TEXT = 'El taller de bicicletas del ejemplo cobra 40 la hora';
const scope = {principal: 'fixture', namespace: 'alpha'};
const origin = {source_ref: 'fixture:review', observed_at: '2026-01-01T00:00:00Z'};
const refused = (code: string) => (error: unknown) => (error as CortexError).code === code;

function fixture(t: TestContext) {
  const f = proposalsFixture(t);
  const time = {now: NOW};
  const read = async <T>(use: (store: Store) => T): Promise<T> => {
    const {Store} = await import('../src/store.ts');
    const store = timed(() => time.now, () => new Store(f.database, true));
    try { return use(store); } finally { store.close(); }
  };
  let keys = 0;
  const propose = (operation: string, input: Json) => f.queue(queue =>
    queue.create(scope, operation, {...input, provenance: origin, idempotency_key: `k${++keys}`}));
  const accept = (proposal: {proposal_id: string; payload_hash: string}) => f.main(main => f.queue(queue =>
    queue.accept(proposal.proposal_id, proposal.payload_hash, scope, {main, identityExpired: () => false, door: 'terminal'})));
  const yes = (operation: string, input: Json) => {
    const done = accept(propose(operation, input));
    assert.equal(done.state, 'ACCEPTED', done.failure_code ?? '');
    return done.applied!.record_id;
  };
  const note = (text = TEXT, extra: Json = {}) => yes('observe', {text, expected_version: 0, ...extra});
  const answer = (record_id: string, extra: Json, version = 1) => yes('review', {record_id, expected_version: version, ...extra});
  const due = (input: Json = {}) => read(store => (store.reader(scope) as any).review(input) as Json);
  const get = (id: string) => read(store => store.note(scope, id) as Json);
  return {...f, time, read, propose, accept, yes, note, answer, due, get};
}

// ── C1 ─────────────────────────────────────────────────────────────────────

test('C1: a date is proposed with the note or afterwards, and nothing has it until a yes', async t => {
  const f = fixture(t);
  const proposal = f.propose('observe', {text: TEXT, expected_version: 0, valid_until: LAST_DAY});
  assert.equal((await f.due({all: true})).total, 0);
  const id = f.accept(proposal).applied!.record_id;
  assert.deepEqual((await f.due()).items, [{record_id: id, version: 1, reason: 'valid_until_passed', date: LAST_DAY}]);

  const later = f.note('El horario del taller del ejemplo es de 9 a 14');
  const after = f.propose('review', {record_id: later, expected_version: 1, review_on: LAST_DAY});
  assert.equal((await f.due()).total, 1);
  f.accept(after);
  assert.deepEqual((await f.due()).items.map((item: Json) => [item.record_id, item.reason]),
    [[id, 'valid_until_passed'], [later, 'review_on_reached']]);
});

test('C1: only a whole date that exists is taken, and the refusal says so', t => {
  const f = fixture(t);
  const id = f.seed();
  for (const bad of ['2041-06', '2041', '30/06/2041', '2041-6-3', '2041-02-30', '2041-13-01', '2041-06-30T00:00:00Z', '', 3]) {
    for (const [operation, input] of [['observe', {text: TEXT, expected_version: 0, valid_until: bad}],
      ['review', {record_id: id, expected_version: 1, review_on: bad}]] as const) {
      assert.throws(() => f.propose(operation, input), (error: any) => error.code === 'INVALID_INPUT' &&
        /year-month-day/.test(error.detail), `${operation} ${JSON.stringify(bad)}`);
    }
  }
  assert.throws(() => f.propose('observe', {text: TEXT, expected_version: 0, valid_until: LAST_DAY, review_on: LAST_DAY}), refused('INVALID_INPUT'));
  assert.throws(() => f.propose('review', {record_id: id, expected_version: 1}), refused('INVALID_INPUT'));
  assert.throws(() => f.propose('review', {record_id: id, expected_version: 1, set_aside: true, valid_until: LAST_DAY}), refused('INVALID_INPUT'));
  assert.throws(() => f.propose('review', {record_id: id, expected_version: 1, still_valid: true}), refused('INVALID_INPUT'));
});

test('C1: by terminal a date is a proposal too, and the person sees it before saying yes', async t => {
  const f = fixture(t);
  const id = f.seed('own', TEXT);
  const run = (args: string[], input?: Json) => spawnSync(process.execPath, [...NODE_FLAGS, 'src/cli.ts', ...args],
    {cwd: root, encoding: 'utf8', timeout: HANG_MS, ...(input && {input: JSON.stringify(input)})});
  const asked = run(['review', 'propose', f.scopePath, f.database, f.proposals],
    {record_id: id, expected_version: 1, valid_until: '2000-06-30', provenance: origin, idempotency_key: 'c1'});
  assert.equal(asked.status, 0, asked.stderr);
  const {proposal_id, state} = JSON.parse(asked.stdout);
  assert.equal(state, 'PENDING');
  assert.equal((await f.due()).total, 0);
  const shown = f.cli('show', [proposal_id]);
  assert.match(shown.stdout, /vale hasta el 2000-06-30/i);
  assert.match(shown.stdout, /cobra 40 la hora/);
  const wrong = run(['review', 'propose', f.scopePath, f.database, f.proposals],
    {record_id: id, expected_version: 1, valid_until: '2000-06', provenance: origin, idempotency_key: 'c2'});
  assert.equal(wrong.status, 1);
  assert.match(wrong.stderr, /year-month-day/);
  const observed = run(['review', 'propose', f.scopePath, f.database, f.proposals],
    {text: 'otra nota del ejemplo', expected_version: 0, review_on: '2000-01-01', provenance: origin, idempotency_key: 'c3'});
  const other = JSON.parse(observed.stdout);
  assert.match(f.cli('show', [other.proposal_id]).stdout, /repasar el 2000-01-01/i);
  for (const one of [proposal_id, other.proposal_id]) {
    const hash = JSON.parse(f.cli('show', [one, '--json']).stdout).proposal.payload_hash;
    assert.equal(f.cli('accept', [one, '--hash', hash]).status, 0);
  }
  const listed = run(['review', 'list', f.scopePath, f.database]);
  assert.equal(listed.status, 0, listed.stderr);
  assert.equal(JSON.parse(listed.stdout).total, 2);
});

// ── C2 ─────────────────────────────────────────────────────────────────────

test('C2: a note past its date is served as before, in the same order, with a fixed notice', async t => {
  const f = fixture(t);
  const ids = [f.seed('a', `${TEXT} en invierno`), f.seed('b', TEXT), f.seed('c', `${TEXT} en verano`)];
  const reads = () => f.read(store => {
    const batch = store.reader(scope).batch({schema_version: 1, steps: [{op: 'list', limit: 10, text: true},
      {op: 'get', record_ids: ids}, {op: 'search', query: 'cobra 40', limit: 10, text: true},
      {op: 'find', query: 'taller bicicletas cobra', limit: 10, text: true}]}).steps as Json[];
    return {search: (store.execute(scope, 'search', {query: 'cobra 40', limit: 10}) as Json).hits as Json[],
      find: (store.execute(scope, 'find', {query: 'taller bicicletas cobra', limit: 10}) as Json).hits as Json[],
      list: batch[0].records as Json[], get: batch[1].records as Json[], batchSearch: batch[2].hits as Json[], batchFind: batch[3].hits as Json[],
      note: [store.note(scope, ids[1]) as Json],
      context: (store.reader(scope).context({intent: 'taller bicicletas cobra'}) as Json).notes as Json[]};
  });
  const before = await reads();
  f.answer(ids[1], {valid_until: LAST_DAY});
  const marked = await reads();
  const warning = {code: 'VALID_UNTIL_PASSED', date: LAST_DAY, notice: 'La fecha de esta nota ya pasó.'};
  for (const [surface, items] of Object.entries(marked)) {
    const old = before[surface as keyof typeof before];
    assert.deepEqual(items.map(item => item.record_id ?? item.id), old.map(item => item.record_id ?? item.id), surface);
    const found = items.filter(item => item.date_warning !== undefined);
    assert.deepEqual(found.map(item => [item.record_id ?? item.id, item.date_warning]), [[ids[1], warning]], surface);
    assert.ok(!JSON.stringify(found[0].date_warning).includes('taller'), surface);
    assert.deepEqual(items.map(({date_warning: _, ...item}) => item), old, surface);
  }
  // On its last day it has not passed; a date to check again is reached that same day.
  // Noon of that day where the test runs: the day of the product is the local one.
  f.time.now = new Date(`${LAST_DAY}T12:00:00`).getTime();
  assert.equal((await f.get(ids[1])).date_warning, undefined);
  f.answer(ids[2], {review_on: LAST_DAY});
  assert.equal((await f.get(ids[2])).date_warning.code, 'REVIEW_DATE_REACHED');
});

// ── C3 ─────────────────────────────────────────────────────────────────────

test('C3: the start and the attention reads say how many notes wait to be checked and which, once, and write nothing', async t => {
  const f = fixture(t);
  const id = f.note(TEXT, {valid_until: LAST_DAY, project: 'taller'});
  const other = f.note('La cuota del ejemplo son 12', {review_on: LAST_DAY, project: 'otro'});
  const before = await f.read(() => new DatabaseSync(f.database, {readOnly: true}).prepare('PRAGMA data_version').get());
  const item = {record_id: id, version: 1, reason: 'valid_until_passed', date: LAST_DAY};
  const {readRequest} = await import('../src/start.ts');
  const steps = (request: Json[]) => f.read(store => (readRequest(store, scope, {schema_version: 1, steps: request}) as Json).steps as Json[]);
  const start = {op: 'start', project: 'taller', kinds: ['rule'], max_bytes: 4096};
  for (const request of [start, {...start, attention: {max_bytes: 4096}}]) {
    const [step] = await steps([request]);
    assert.deepEqual(step.review, {total: 1, items: [item], omitted: 0});
    assert.equal(JSON.stringify(step).split('"valid_until_passed"').length - 1, 1);
    assert.equal(step.notes[0].date_warning.date, LAST_DAY);
  }
  const [waiting] = await steps([{op: 'due', project: 'taller'}]);
  assert.deepEqual(waiting.review, {total: 1, items: [item], omitted: 0});
  const {runAgenda} = await import('../src/agenda.ts');
  const all = await f.read(store => runAgenda(store, scope, 'due', {}) as Json);
  assert.deepEqual(all.review.items.map((one: Json) => one.record_id), [id, other]);
  // Before the date nothing is said, not even an empty list.
  f.time.now = Date.parse('2041-06-01T12:00:00.000Z');
  assert.equal((await steps([start]))[0].review, undefined);
  assert.deepEqual(await f.read(() => new DatabaseSync(f.database, {readOnly: true}).prepare('PRAGMA data_version').get()), before);
});

// ── C4 ─────────────────────────────────────────────────────────────────────

test('C4: still valid, corrected or set aside, each one a proposal that leaves its history', async t => {
  const f = fixture(t);
  const [still, corrected, aside] = [f.note(`${TEXT} a`, {valid_until: LAST_DAY}), f.note(`${TEXT} b`, {valid_until: LAST_DAY}),
    f.note(`${TEXT} c`, {valid_until: LAST_DAY})];
  f.answer(still, {still_valid: true, valid_until: '2041-12-31'});
  assert.equal((await f.get(still)).date_warning, undefined);
  const all = (await f.due({all: true})).items.find((item: Json) => item.record_id === still);
  assert.equal(all.date, '2041-12-31');
  assert.match(all.checked_at, /^\d{4}-\d\d-\d\dT/);
  const now = f.yes('correct', {record_id: corrected, expected_version: 1, text: 'cobra 45', reason: 'subió', valid_until: '2041-12-31'});
  f.answer(aside, {set_aside: true});
  assert.equal((await f.get(aside)).status, 'set_aside');
  assert.deepEqual((await f.due()).items, []);
  assert.equal((await f.get(now)).date_warning, undefined);
  const db = new DatabaseSync(f.database, {readOnly: true});
  t.after(() => db.close());
  assert.deepEqual(db.prepare('SELECT answer, date FROM note_reviews WHERE record_id=? ORDER BY position').all(still).map(row => ({...row})),
    [{answer: 'dated', date: LAST_DAY}, {answer: 'still_valid', date: '2041-12-31'}]);
  assert.equal(db.prepare("SELECT count(*) AS n FROM note_reviews WHERE record_id=? AND answer='set_aside'").get(aside)!.n, 1);
});

test('C4: a no changes nothing', async t => {
  const f = fixture(t);
  const id = f.note(TEXT, {valid_until: LAST_DAY});
  const proposal = f.propose('review', {record_id: id, expected_version: 1, set_aside: true});
  f.main(main => f.queue(queue => queue.reject(proposal.proposal_id, scope, main)));
  assert.equal((await f.due()).total, 1);
  assert.equal((await f.get(id)).status, 'current');
});

// ── C5 ─────────────────────────────────────────────────────────────────────

test('C5: a note withdrawn or set aside is never in the review, and a correction asks for the date again', async t => {
  const f = fixture(t);
  const [gone, aside, corrected] = [f.note(`${TEXT} a`, {valid_until: LAST_DAY}), f.note(`${TEXT} b`, {valid_until: LAST_DAY}),
    f.note(`${TEXT} c`, {valid_until: LAST_DAY})];
  f.yes('revoke', {record_id: gone, expected_version: 1, reason: 'sintética'});
  f.main(main => main.setAside(scope, 'set_aside', {record_id: aside, expected_version: 1}, true));
  const now = f.yes('correct', {record_id: corrected, expected_version: 1, text: 'cobra 45', reason: 'subió'});
  assert.deepEqual((await f.due()).items, [{record_id: now, version: 1, reason: 'corrected_ask_date', date: LAST_DAY}]);
  assert.equal((await f.get(now)).date_warning, undefined);
  // A yes to a date of a note that is set aside does not bring it into the review.
  assert.equal(f.accept(f.propose('review', {record_id: aside, expected_version: 1, review_on: LAST_DAY})).state, 'FAILED');
  f.answer(now, {no_date: true});
  assert.deepEqual((await f.due({all: true})).items, []);
});

test('C5: a date accepted after its note was withdrawn is not applied, and a withdrawn older version asks nothing', async t => {
  const f = fixture(t);
  const id = f.note();
  const late = f.propose('review', {record_id: id, expected_version: 1, valid_until: LAST_DAY});
  f.yes('revoke', {record_id: id, expected_version: 1, reason: 'sintética'});
  assert.equal(f.accept(late).state, 'FAILED');
  assert.equal((await f.due({all: true})).total, 0);
  const old = f.note(`${TEXT} b`, {valid_until: LAST_DAY});
  f.yes('correct', {record_id: old, expected_version: 1, text: 'cobra 45', reason: 'subió'});
  f.yes('revoke', {record_id: old, expected_version: 2, reason: 'sintética'});
  assert.equal((await f.due({all: true})).total, 0);
});

test('C5: after several corrections the date asked is that of the last answer, and a no_date ends the question', async t => {
  const f = fixture(t);
  const correct = (record_id: string, text: string, extra: Json = {}) =>
    f.yes('correct', {record_id, expected_version: 1, text, reason: 'subió', ...extra});
  // Several chains, so that no order of identifiers gives the right date by chance.
  const last: string[] = [];
  for (let i = 0; i < 12; i++) {
    const first = f.note(`${TEXT} ${i}`, {valid_until: '2030-01-01'});
    last.push(correct(correct(first, `cobra 45 ${i}`, {valid_until: '2040-01-01'}), `cobra 50 ${i}`));
  }
  assert.deepEqual((await f.due()).items.map((item: Json) => [item.record_id, item.date]), last.map(id => [id, '2040-01-01']));
  const g = fixture(t);
  const again = (record_id: string, text: string) => g.yes('correct', {record_id, expected_version: 1, text, reason: 'subió'});
  const second = again(g.note(TEXT, {valid_until: '2030-01-01'}), 'cobra 45');
  g.answer(second, {no_date: true});
  again(second, 'cobra 50');
  assert.deepEqual((await g.due({all: true})).items, []);
});

test('C5: a version that was only set aside and recovered still asks for the date it did not get', async t => {
  const f = fixture(t);
  const first = f.note(TEXT, {valid_until: LAST_DAY});
  const now = f.yes('correct', {record_id: first, expected_version: 1, text: 'cobra 45', reason: 'subió'});
  f.answer(now, {set_aside: true});
  f.main(main => main.setAside(scope, 'recover', {record_id: now, expected_version: 1}, true));
  assert.deepEqual((await f.due()).items, [{record_id: now, version: 1, reason: 'corrected_ask_date', date: LAST_DAY}]);
});

test('C5: a note that joins two asks for the earliest of their dates', async t => {
  const f = fixture(t);
  const expected: string[][] = [];
  // Several unions, so that no order of identifiers gives the right date by chance.
  for (let i = 0; i < 12; i++) {
    const ids = [f.note(`${TEXT} a${i}`, {valid_until: LAST_DAY}), f.note(`${TEXT} b${i}`, {valid_until: '2040-01-01'})];
    expected.push([f.yes('correct', {replaces: ids.map(record_id => ({record_id, expected_version: 1})), text: `cobra 45 ${i}`, reason: 'una sola'}),
      '2040-01-01']);
  }
  assert.deepEqual((await f.due()).items.map((item: Json) => [item.record_id, item.date]), expected);
});

test('C4: a date that nobody checked has no day of checking', async t => {
  const f = fixture(t);
  f.note(TEXT, {valid_until: LAST_DAY});
  assert.equal((await f.due({all: true})).items[0].checked_at, null);
});

test('C5: before the yes to a correction the person is told that the date does not pass on, also of one that still waits', async t => {
  const f = fixture(t);
  const id = f.note(TEXT, {valid_until: LAST_DAY});
  const warned = (record_id: string, text: string) => {
    const proposal = f.propose('correct', {record_id, expected_version: 1, text, reason: 'subió'});
    assert.match(f.cli('show', [proposal.proposal_id]).stdout, /la nota nueva no la hereda/);
    return f.accept(proposal).applied!.record_id;
  };
  warned(warned(id, 'cobra 45'), 'cobra 50');
});

// ── C6 ─────────────────────────────────────────────────────────────────────

test('C6: a date written in a note is proposed as valid until, once, and never applied by itself', async t => {
  const f = fixture(t);
  const dated = f.seed('a', 'La oferta del ejemplo es válida hasta el 30 de junio de 2041');
  f.seed('b', 'El local abre hasta el 30 de junio, sin año');
  f.seed('c', 'No vale hasta el 30/06/2041');
  f.seed('d', 'Plazos: vence el 01/06/2041 y caduca el 2041-06-30');
  const run = (args: string[]) => spawnSync(process.execPath, [...NODE_FLAGS, 'src/cli.ts', ...args], {cwd: root, encoding: 'utf8', timeout: HANG_MS});
  const suggest = () => run(['review', 'suggest', f.scopePath, f.database, f.proposals]);
  const first = suggest();
  assert.equal(first.status, 0, first.stderr);
  assert.equal(JSON.parse(first.stdout).proposed, 1);
  assert.equal(JSON.parse(suggest().stdout).proposed, 0);
  const pending = f.queue(queue => queue.list({state: 'PENDING'}, scope));
  assert.equal(pending.length, 1);
  assert.deepEqual([f.shown(pending[0].proposal_id).payload!.record_id, f.shown(pending[0].proposal_id).payload!.valid_until], [dated, LAST_DAY]);
  assert.equal((await f.due({all: true})).total, 0);
  // The rules of the tray propose it as well.
  const g = fixture(t);
  g.seed('a', 'La oferta del ejemplo es válida hasta el 30 de junio de 2001');
  const searched = run(['ordenar', 'buscar', g.scopePath, g.database, g.proposals]);
  assert.equal(searched.status, 0, searched.stderr);
  assert.deepEqual(g.queue(queue => queue.list({state: 'PENDING'}, scope)).map(one => one.operation), ['review']);
});

const cortex = (args: string[], input?: string) => spawnSync(process.execPath, [...NODE_FLAGS, 'src/cli.ts', ...args],
  {cwd: root, encoding: 'utf8', timeout: HANG_MS, ...(input !== undefined && {input})});
const OFFER = 'La oferta del ejemplo es válida hasta el 30 de junio de 2041';

test('C6: no date is proposed for a note that was answered no_date', async t => {
  const f = fixture(t);
  f.answer(f.note(OFFER), {no_date: true});
  const run = cortex(['review', 'suggest', f.scopePath, f.database, f.proposals]);
  assert.equal(run.status, 0, run.stderr);
  assert.equal(JSON.parse(run.stdout).proposed, 0);
});

test('C6: no date is proposed for a note that holds a withdrawn text', t => {
  const f = fixture(t);
  const gone = f.note('el código de la puerta es 4321');
  f.seed('a', `${OFFER}, y el código de la puerta es 4321`);
  f.yes('revoke', {record_id: gone, expected_version: 1, reason: 'sintética'});
  const run = cortex(['review', 'suggest', f.scopePath, f.database, f.proposals]);
  assert.equal(run.status, 0, run.stderr);
  assert.equal(JSON.parse(run.stdout).proposed, 0);
});

test('C6: the search of the tray says how many dates it proposed, on the screen, in its data and in the conversation', async t => {
  const fresh = () => { const f = fixture(t); f.seed('a', OFFER); return f; };
  const search = (f: ReturnType<typeof fixture>, ...more: string[]) => {
    const run = cortex(['ordenar', 'buscar', f.scopePath, f.database, f.proposals, ...more]);
    assert.equal(run.status, 0, run.stderr);
    return run.stdout;
  };
  assert.equal(JSON.parse(search(fresh(), '--json')).dates_proposed, 1);
  assert.match(search(fresh()), /1 fecha/);
  const s = await conversation(t, fresh());
  const {message} = await s.call('cortex_tidy_search', {});
  assert.match(message, /1 fecha/);
  // One date is said as one.
  assert.match(message, /1 fecha escrita en una nota: se decide en/);
});

test('the commands of the guide work as they are written', t => {
  const guide = readFileSync(join(root, 'docs/guides/review-dates.md'), 'utf8');
  const f = fixture(t);
  const propose = (input: Json) => {
    const run = cortex(['review', 'propose', f.scopePath, f.database, f.proposals], JSON.stringify(input));
    assert.equal(run.status, 0, `${JSON.stringify(input)} ${run.stderr}`);
    const {proposal_id, payload_hash} = JSON.parse(run.stdout);
    assert.equal(f.accept({proposal_id, payload_hash}).state, 'ACCEPTED', JSON.stringify(input));
  };
  const given = [...guide.matchAll(/^echo '(\{.*\})' \| cortex review propose --default$/gm)].map(found => found[1]);
  assert.equal(given.length, 2);
  for (const written of given) propose(JSON.parse(written.replace('<id>', f.note(`una nota ${written.length}`))));
  const answers = [...guide.split('## When the day comes')[1].matchAll(/`(\{[^`]*\})`/g)].map(found => JSON.parse(found[1]));
  assert.equal(answers.length, 3);
  for (const [index, answer] of answers.entries()) propose({record_id: f.note(`otra nota ${index}`), expected_version: 1, ...answer});
  // A correction, with what the guide says to add.
  const added = /propose the correction \(add `(\w+)` and `(\w+)`\)/.exec(guide);
  assert.ok(added);
  propose({record_id: f.note(TEXT, {valid_until: LAST_DAY}), expected_version: 1, [added[1]]: 'cobra 45', [added[2]]: 'subió'});
});

// ── C7 ─────────────────────────────────────────────────────────────────────

test('C7: over MCP the fields are optional and documented, and a client that does not know them goes on', async t => {
  const f = fixture(t);
  const s = await conversation(t, f, {flags: []});
  const schema = (name: string) => s.tools.find(tool => tool.name === name)!.inputSchema as Json;
  for (const name of ['cortex_propose_observe', 'cortex_propose_correct', 'cortex_propose_review']) {
    for (const field of ['valid_until', 'review_on']) {
      assert.match(schema(name).properties[field].description, /YYYY-MM-DD/, `${name} ${field}`);
      assert.ok(!schema(name).required.includes(field), `${name} ${field}`);
    }
  }
  const plain = await s.call('cortex_propose_observe', {text: 'una nota sin fecha'});
  assert.equal(plain.state, 'PENDING');
  const dated = await s.call('cortex_propose_observe', {text: TEXT, valid_until: '2000-06-30'});
  const accepted = f.accept(dated);
  const id = accepted.applied!.record_id;
  const got = await s.call('cortex_get', {record_id: id});
  assert.deepEqual(got.date_warning, {code: 'VALID_UNTIL_PASSED', date: '2000-06-30', notice: 'La fecha de esta nota ya pasó.'});
  for (const name of ['cortex_find', 'cortex_search']) {
    const {hits} = await s.call(name, {query: name === 'cortex_search' ? 'taller de bicicletas' : 'taller bicicletas'});
    assert.equal(hits[0].date_warning.date, '2000-06-30', name);
  }
  const {notes} = await s.call('cortex_context', {intent: 'taller bicicletas'});
  assert.equal(notes[0].date_warning.date, '2000-06-30');
  const asked = await s.call('cortex_propose_review', {record_id: id, expected_version: 1, still_valid: true, valid_until: '2999-12-31'});
  assert.equal(asked.state, 'PENDING');
  assert.equal((await s.call('cortex_get', {record_id: id})).date_warning.date, '2000-06-30');
  const wrong = await s.raw('cortex_propose_review', {record_id: id, expected_version: 1, valid_until: '2999-02'}).catch(error => ({message: String(error)}));
  assert.match(JSON.stringify(wrong), /year-month-day/);
});

// ── COND FINAL ─────────────────────────────────────────────────────────────

test('join stops, the health check looks at it and the copy by parts carries it', async t => {
  const f = fixture(t);
  f.note(TEXT, {valid_until: LAST_DAY});
  const g = fixture(t);
  const {Store} = await import('../src/store.ts');
  const source = new Store(f.database);
  const into = new Store(g.database);
  t.after(() => { source.close(); into.close(); });
  const plan = source.joining(scope, side => into.joinPlan(scope, side, {}));
  assert.equal((plan.summary as Json).cannot_join_yet.source.reviews, 1);
  const {uncovered} = await import('../src/bundle_set.ts');
  const db = new DatabaseSync(f.database);
  t.after(() => db.close());
  assert.deepEqual(uncovered(db), []);
  const directory = join(f.database, '..', 'copy');
  const {watermark} = source.execute(scope, 'export-set', {directory}) as {watermark: string};
  process.env.CORTEX_WITHDRAWAL_WATERMARK = watermark;
  t.after(() => { delete process.env.CORTEX_WITHDRAWAL_WATERMARK; });
  const h = fixture(t);
  const restored = new Store(h.database, false, undefined, undefined, {exclusive: true});
  restored.execute(scope, 'restore-set', {directory});
  restored.close();
  assert.equal((await h.due()).total, 1);
  const {checkDatabase} = await import('../src/check.ts');
  assert.equal(checkDatabase(h.database, scope.namespace, false).healthy, true);
  db.prepare("INSERT INTO note_reviews VALUES('alpha','nobody',1,'dated','valid_until','2041-13-45','terminal','2041-01-01T00:00:00.000Z')").run();
  assert.deepEqual(checkDatabase(f.database, scope.namespace, false).problems.map(problem => problem.code).sort(),
    ['LINK_MISSING', 'REVIEW_DATE_INVALID']);
});

test('C9: a date that is not a day is reported with what to do, and the copy in parts stops at it', t => {
  const f = fixture(t);
  const id = f.note();
  const db = new DatabaseSync(f.database);
  db.prepare("INSERT INTO note_reviews VALUES('alpha',?,1,'dated','valid_until','2041-13-45','terminal','2041-01-01T00:00:00.000Z')").run(id);
  db.close();
  const run = cortex(['check', f.scopePath, f.database]);
  assert.equal(run.status, 1, run.stderr);
  const [found] = JSON.parse(run.stdout).problems;
  assert.deepEqual([found.code, found.record_id], ['REVIEW_DATE_INVALID', id]);
  assert.match(found.action ?? '', /export-set/);
  const directory = join(f.database, '..', 'copy');
  const copy = cortex(['export-set', f.scopePath, f.database], JSON.stringify({directory}));
  assert.equal(copy.status, 1, copy.stdout);
});
