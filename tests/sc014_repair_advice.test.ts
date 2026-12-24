import assert from 'node:assert/strict';
import { copyFileSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { cli, observation, revocation, saved, withdrawn, workspace, type Workspace } from './support/sc014.ts';

// What a damaged ledger is told to do. Deleting the line is only safe on a database that is current: an
// old copy does not know what was withdrawn later, so the text would be served again.

const TEXT = 'synthetic-marker';

// An old database next to a ledger whose line was cut inside the mark, with no mirror: the id is whole.
function oldAndDamaged(t: TestContext, chars = 10) {
  const w = workspace(t);
  const store = w.open();
  const id = saved(store, 'a', TEXT);
  store.close();
  copyFileSync(w.db, join(w.dir, 'old'));
  const second = w.open();
  withdrawn(second, 'r', id);
  second.close();
  copyFileSync(join(w.dir, 'old'), w.db);
  writeFileSync(w.db + '.withdrawn', readFileSync(w.db + '.withdrawn', 'utf8').slice(0, -chars));
  rmSync(join(w.state, 'withdrawn'), {recursive: true, force: true});
  return {w, id};
}

const search = (w: Workspace) => cli(w, ['search', w.scope, w.db], {query: TEXT, limit: 5});
const deleteLine = (w: Workspace) => writeFileSync(w.db + '.withdrawn', '');

function advises(detail: string) {
  assert.match(detail, /do not delete the malformed line if the database may be an older copy/i);
  assert.match(detail, /run revoke on that id before any other command/);
  assert.match(detail, /keep the line and do not use that database/);
}

test('the refusal of a damaged ledger says not to delete the line of an older database', t => {
  const {w} = oldAndDamaged(t);
  for (const run of [search(w), cli(w, ['observe', w.scope, w.db], observation('again', TEXT))]) {
    assert.equal(run.status, 1, run.stdout);
    advises(JSON.parse(run.stderr.trim().split('\n').at(-1)!).detail);
  }
});

test('the warning of a damaged ledger that still reads says the same', t => {
  const {w} = oldAndDamaged(t, 150);
  const run = search(w);
  assert.equal(run.status, 0, run.stderr);
  const warning = JSON.parse(run.stderr.trim().split('\n')[0]);
  assert.equal(warning.warning, 'WITHDRAWAL_LEDGER_DAMAGED');
  advises(warning.detail);
});

test('why: deleting the line of an older database serves the withdrawn text again', t => {
  const {w} = oldAndDamaged(t);
  deleteLine(w);
  assert.equal(JSON.parse(search(w).stdout).hits.length, 1);
});

test('the advised way, revoke right after deleting the line, keeps the text withdrawn', t => {
  const {w, id} = oldAndDamaged(t);
  deleteLine(w);
  const revoke = cli(w, ['revoke', w.scope, w.db], revocation('again', id));
  assert.equal(revoke.status, 0, revoke.stderr);
  const run = search(w);
  assert.equal(run.status, 0, run.stderr);
  assert.deepEqual(JSON.parse(run.stdout).hits, []);
  const observe = cli(w, ['observe', w.scope, w.db], observation('once-more', TEXT));
  assert.equal(observe.status, 1);
  assert.match(observe.stderr, /WITHDRAWN_BEFORE/);
});

test('the local guide says the same, for the refusal and for the warning', () => {
  const guide = readFileSync(new URL('../docs/guides/local-claude-code.md', import.meta.url), 'utf8');
  assert.match(guide, /Do not delete the damaged line if the database may be an older copy/);
  assert.match(guide, /run `revoke` on that id before any other command/);
  assert.match(guide, /keep the line and do not use that database/);
  for (const code of ['WITHDRAWAL_LEDGER_UNREADABLE', 'WITHDRAWAL_LEDGER_DAMAGED']) {
    assert.match(guide, new RegExp(`\\| \`\\{[^\\n]*${code}[^\\n]*#a-damaged-withdrawal-ledger`));
  }
});
