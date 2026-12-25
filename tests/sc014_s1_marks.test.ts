import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { cli, hmac, keys, lines, observation, revocation, saved, scope, withdrawn, workspace, type Workspace }
  from './support/sc014.ts';

// SC-014 S1: the key file, the mark every withdrawal writes and ledger completion that keeps it.

const mirror = (w: Workspace) => join(w.state, 'withdrawn', readdirSync(join(w.state, 'withdrawn'))[0]);
const sha = (value: string) => createHash('sha256').update(value).digest('hex');

test('a withdrawal marks the erased record in both ledgers with a key kept only in the state directory', t => {
  const w = workspace(t);
  const store = w.open();
  const id = saved(store, 'a', 'SYNTHETIC secret note');
  assert.equal(existsSync(w.key), false, 'no key before the first withdrawal');
  withdrawn(store, 'r', id);
  assert.equal(statSync(w.key).mode & 0o077, 0);
  const [key] = keys(w);
  assert.match(key, /^[0-9a-f]{64}$/);
  const keyId = hmac(key, 'cortex withdrawal key id').slice(0, 16);
  const expected = `${keyId}:${hmac(key, JSON.stringify(['ns', 'synthetic secret note']))}`;
  for (const file of [w.db + '.withdrawn', mirror(w)]) {
    assert.deepEqual(lines(file), [{namespace: 'ns', id, mark: expected}], file);
  }
  const bundle = JSON.stringify(store.execute(scope, 'export', {}));
  for (const [what, content] of [['database', readFileSync(w.db, 'latin1')], ['bundle', bundle],
    ['ledger', readFileSync(w.db + '.withdrawn', 'utf8')]]) assert.ok(!content.includes(key), what);
  assert.ok(!bundle.includes(expected), 'a bundle carries no mark');
});

test('the same text gives the same mark across white space, case and composition, and another per namespace', t => {
  const w = workspace(t);
  const store = w.open();
  const ids = [saved(store, 'a', 'Caf\u00e9  del\n\tPuerto '), saved(store, 'b', 'cafe\u0301 DEL puerto')];
  ids.forEach((id, i) => withdrawn(store, 'r' + i, id));
  const other = {principal: 'p', namespace: 'other'};
  const id = (store.execute(other, 'observe', observation('c', 'café del puerto')) as {record_id: string}).record_id;
  store.execute(other, 'revoke', revocation('r2', id));
  const marks = lines(w.db + '.withdrawn').map(line => line.mark);
  assert.equal(marks[0], marks[1]);
  assert.notEqual(marks[2], marks[0]);
});

test('criterion 4: without the key no candidate text matches a mark with the other files', t => {
  const w = workspace(t);
  const store = w.open();
  withdrawn(store, 'r', saved(store, 'a', 'yes'));
  const [{mark}] = lines(w.db + '.withdrawn');
  const digest = mark!.split(':')[1];
  for (const guess of ['yes', JSON.stringify('yes'), JSON.stringify(['ns', 'yes']), 'ns\nyes']) {
    assert.notEqual(sha(guess), digest);
    assert.notEqual(hmac('00'.repeat(32), guess), digest);
  }
});

test('every record a withdrawal erases is marked, the derived ones included', t => {
  const w = workspace(t);
  const store = w.open();
  const source = saved(store, 'a', 'origin note');
  const copy = saved(store, 'b', 'copy of the origin');
  const reason = saved(store, 'c', 'why it goes');
  store.execute(scope, 'claim_add', {statement: 'invented conclusion', idempotency_key: 'claim',
    support: [{record_id: source, group: 'g'}, {record_id: copy, derived_from: source}]});
  store.execute(scope, 'withdraw', {record_ids: [source], reason_record_id: reason, idempotency_key: 'w'});
  const marked = new Set(lines(w.db + '.withdrawn').filter(line => line.mark).map(line => line.id));
  assert.deepEqual([...marked].sort(), [source, copy].sort());
});

for (const lost of ['sibling', 'mirror'] as const) {
  test(`completing the ${lost} ledger from the other one keeps the marks`, t => {
    const w = workspace(t);
    const store = w.open();
    withdrawn(store, 'r', saved(store, 'a', 'kept mark'));
    store.close();
    const file = lost === 'sibling' ? w.db + '.withdrawn' : mirror(w);
    const before = lines(file);
    rmSync(file);
    w.open().close();
    assert.deepEqual(lines(file), before);
  });
}

test('a ledger line that lost its mark gets it back from the other ledger', t => {
  const w = workspace(t);
  const store = w.open();
  withdrawn(store, 'r', saved(store, 'a', 'kept mark'));
  store.close();
  const [{namespace, id, mark}] = lines(w.db + '.withdrawn');
  writeFileSync(w.db + '.withdrawn', JSON.stringify({namespace, id}) + '\n');
  w.open().close();
  assert.equal(lines(w.db + '.withdrawn').at(-1)!.mark, mark);
});

test('the watermark does not change with marks: it covers identifiers', t => {
  const w = workspace(t);
  const store = w.open();
  const id = saved(store, 'a', 'text');
  assert.equal(withdrawn(store, 'r', id).watermark, `1:${sha(id + '\n')}`);
});

test('a key that cannot be created does not stop the withdrawal, and the command says it left no mark', t => {
  const w = workspace(t);
  // A directory where the key file goes: nothing can be read or created there, also as root.
  mkdirSync(w.key, {recursive: true});
  const store = w.open();
  const id = saved(store, 'a', 'text');
  store.close();
  const run = cli(w, ['revoke', w.scope, w.db], revocation('r', id));
  assert.equal(run.status, 0, run.stderr);
  const warning = JSON.parse(run.stderr);
  assert.equal(warning.warning, 'WITHDRAWAL_NOT_MARKED');
  assert.match(warning.detail, /withdrawn/);
  assert.deepEqual(lines(w.db + '.withdrawn'), [{namespace: 'ns', id}]);
});
