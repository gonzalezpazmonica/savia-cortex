import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { copyFileSync, linkSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { ProposalStore } from '../src/proposal_store.ts';
import { cli, observation, proposal, refused, saved, scope, withdrawn, workspace, type Workspace }
  from './support/sc014.ts';

// Findings of review r1 of SC-014: a protection that failed without saying anything.

const TEXT = 'synthetic-marker';

function retired(t: TestContext) {
  const w = workspace(t);
  const store = w.open();
  const id = saved(store, 'a', TEXT);
  store.close();
  copyFileSync(w.db, join(w.dir, 'old'));
  const second = w.open();
  withdrawn(second, 'r', id);
  second.close();
  return {w, id, putBack: () => copyFileSync(join(w.dir, 'old'), w.db)};
}

const sibling = (w: Workspace) => w.db + '.withdrawn';
const noMirror = (w: Workspace) => rmSync(join(w.state, 'withdrawn'), {recursive: true, force: true});
const mirror = (w: Workspace) => join(w.state, 'withdrawn', readdirSync(join(w.state, 'withdrawn'))[0]);
const messages = (stderr: string) => stderr.trim().split('\n').filter(Boolean).map(line => JSON.parse(line));
const search = (w: Workspace) => cli(w, ['search', w.scope, w.db], {query: TEXT, limit: 5});
const observeAgain = (w: Workspace) => cli(w, ['observe', w.scope, w.db], observation('again', TEXT));
const cut = (file: string, chars: number) => writeFileSync(file, readFileSync(file, 'utf8').slice(0, -chars));

function hidden(w: Workspace) {
  const store = w.open();
  const {hits} = store.execute(scope, 'search', {query: TEXT, limit: 5}) as {hits: object[]};
  store.close();
  return hits.length === 0;
}

const note = (w: Workspace, pid: number) => writeFileSync(w.db + '.withdrawing', JSON.stringify({pid, sizes: [0, 0]}));

test('P2-1: a leftover note with the reader\'s own process number does not show withdrawn text', t => {
  const {w, putBack} = retired(t);
  putBack();
  note(w, process.pid);
  assert.equal(hidden(w), true);
});

test('P2-1: a leftover note whose process number belongs to another live process does not show it either', async t => {
  const {w, putBack} = retired(t);
  putBack();
  const other = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {stdio: 'ignore'});
  t.after(() => { other.kill('SIGKILL'); });
  await new Promise(resolve => other.once('spawn', resolve));
  note(w, other.pid!);
  assert.equal(hidden(w), true);
});

for (const [where, chars] of [['inside the mark', 10], ['inside the id', 110]] as const) {
  test(`P2-2: a line cut ${where}, with no mirror, stops the text from being saved again`, t => {
    const {w} = retired(t);
    cut(sibling(w), chars);
    noMirror(w);
    // Twice: the first open completes the files from the database, without the mark.
    for (let i = 0; i < 2; i++) {
      const run = observeAgain(w);
      assert.equal(run.status, 1, run.stdout);
      assert.match(run.stderr, /WITHDRAWAL_LEDGER_UNREADABLE/);
    }
  });

  test(`P2-2: a line cut ${where}, with no mirror, does not let an old database be read`, t => {
    const {w, putBack} = retired(t);
    putBack();
    cut(sibling(w), chars);
    noMirror(w);
    const run = search(w);
    assert.equal(run.status, 1, run.stdout);
    assert.equal(run.stdout, '');
    assert.match(run.stderr, /WITHDRAWAL_LEDGER_UNREADABLE/);
  });
}

test('P2-2: a line cut before it names a record is said on a read and stops saving text', t => {
  const {w} = retired(t);
  cut(sibling(w), 150);
  noMirror(w);
  const run = search(w);
  assert.equal(run.status, 0, run.stderr);
  assert.deepEqual(messages(run.stderr).map(message => message.warning), ['WITHDRAWAL_LEDGER_DAMAGED']);
  assert.match(observeAgain(w).stderr, /WITHDRAWAL_LEDGER_UNREADABLE/);
});

test('P2-2: a line that is not one of the ledger stops reads, mirror or not', t => {
  const {w} = retired(t);
  writeFileSync(sibling(w), readFileSync(sibling(w), 'utf8') + 'not a line\n');
  assert.match(search(w).stderr, /WITHDRAWAL_LEDGER_UNREADABLE/);
});

test('P2-2: a spoilt mark with no other copy of it stops the text from being saved again', t => {
  const {w} = retired(t);
  writeFileSync(sibling(w), readFileSync(sibling(w), 'utf8').replace(/"mark":"[^"]+"/, '"mark":"zz"'));
  noMirror(w);
  assert.match(observeAgain(w).stderr, /WITHDRAWAL_LEDGER_UNREADABLE/);
});

for (const [file, path] of [['ledger', sibling], ['mirror', mirror]] as const) {
  test(`P2-2: a cut line of the ${file} that the other copy holds whole is said and keeps protecting`, t => {
    const {w, id, putBack} = retired(t);
    putBack();
    cut(path(w), 10);
    const run = search(w);
    assert.equal(run.status, 0, run.stderr);
    assert.deepEqual(JSON.parse(run.stdout).hits, []);
    assert.deepEqual(messages(run.stderr).map(message => message.warning).sort(),
      ['WITHDRAWAL_LEDGER_DAMAGED', 'WITHDRAWN_BY_LEDGER']);
    const again = observeAgain(w);
    assert.equal(again.status, 1);
    assert.ok(messages(again.stderr).some(message => message.error === 'WITHDRAWN_BEFORE' &&
      message.record_ids.includes(id)), again.stderr);
  });
}

test('P2-3: the note of a write never goes into a file that was linked in its place', t => {
  const w = workspace(t);
  const store = w.open();
  const id = saved(store, 'a', TEXT);
  const victim = join(w.dir, 'victim');
  writeFileSync(victim, 'someone else\'s content');
  linkSync(victim, w.db + '.withdrawing');
  withdrawn(store, 'r', id);
  assert.equal(readFileSync(victim, 'utf8'), 'someone else\'s content');
});

test('P2-4: proposals list, show and reject say that the database is older than its ledger', t => {
  const {w, putBack} = retired(t);
  const queue = new ProposalStore(w.proposals, {mainPath: w.db});
  const made = queue.create(scope, 'observe', proposal('p', 'another synthetic note'));
  queue.close();
  putBack();
  const id = made.proposal_id;
  for (const [verb, rest] of [['list', []], ['show', [id]], ['reject', [id]]] as const) {
    const run = cli(w, ['proposals', verb, w.scope, w.db, w.proposals, ...rest, '--json'], '');
    assert.equal(run.status, 0, run.stderr);
    assert.deepEqual(messages(run.stderr).map(message => message.warning), ['WITHDRAWN_BY_LEDGER'], verb);
  }
});

test('P2-4: a refused observe on an older database still says so', t => {
  const {w, putBack} = retired(t);
  putBack();
  const run = observeAgain(w);
  assert.equal(run.status, 1);
  const said = messages(run.stderr).map(message => message.warning ?? message.error);
  assert.deepEqual(said, ['WITHDRAWN_BY_LEDGER', 'WITHDRAWN_BEFORE']);
});

test('the fixture of these tests is protected before anything is damaged', t => {
  const {w, putBack} = retired(t);
  putBack();
  assert.equal(hidden(w), true);
  const store = w.open();
  refused(() => saved(store, 'again', TEXT), 'WITHDRAWN_BEFORE');
});
