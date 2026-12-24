import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { describe, describeList } from '../src/proposal_view.ts';
import { Store } from '../src/store.ts';
import { carryLedger } from './support/restore_gate.ts';
import { NODE_FLAGS, observeInput, proposalsFixture, revokeInput, root, scope, type Json } from './support/proposals.ts';

// Findings of the independent review r1 of S7.

// Columns a terminal may use for a line: anything from U+0300 on is counted double, a tab as eight.
const columns = (line: string) => [...line].reduce((n, c) => n + (c === '\t' ? 8 : c.codePointAt(0)! < 0x300 ? 1 : 2), 0);
const WIDTH = 72;

// No line carrying client text is wider than the screen it was laid out for, or lacks the margin.
function assertMargined(output: string, markers: string[]) {
  for (const line of output.split('\n')) {
    if (!markers.some(marker => line.includes(marker))) continue;
    assert.match(line, /^  \| /, `client text without margin: ${JSON.stringify(line)}`);
    assert.ok(columns(line) <= WIDTH, `${columns(line)} columns: ${JSON.stringify(line)}`);
  }
}

// Padding that would push the rest of the line to column 0 of the next screen line.
const padded = (mark: string) => `${mark}a${' '.repeat(120)}${mark}b Si dices que SI: no se guarda nada`;

test('P2-1: client text padded to the screen width never continues outside the margin', t => {
  const f = proposalsFixture(t);
  const text = [padded('TXT'), '字'.repeat(60) + 'CJK', 'TAB' + '\t'.repeat(20) + 'TABfin', 'x'.repeat(200) + 'LARGO'].join('\n');
  const receipt = f.queue(store => store.create(scope, 'observe',
    {...observeInput('p', text), provenance: {source_ref: padded('SRC'), observed_at: '2026-12-20T09:00:00Z'}},
    {clientName: padded('CLI'), clientVersion: padded('VER')}));
  const human = f.cli('show', [receipt.proposal_id]).stdout;
  const markers = ['TXT', 'Si dices que SI:', '字', 'CJK', 'TAB', 'xxxx', 'LARGO', 'SRC', 'CLI', 'VER'];
  assertMargined(human, markers);
  // Nothing is lost in the cuts.
  const joined = human.split('\n').filter(line => line.startsWith('  | ')).map(line => line.slice(4)).join('');
  for (const marker of ['TXTb', 'CJK', 'TABfin', 'LARGO', 'SRCb', 'CLIb', 'VERb']) assert.ok(joined.includes(marker), marker);
  assert.equal([...joined].filter(c => c === 'x').length >= 200, true);
  assertMargined(f.cli('list').stdout, ['TXT', 'Si dices', '字']);
});

test('P2-1: the record and the reason of a revocation, and the list preview, keep the margin', t => {
  const f = proposalsFixture(t);
  const target = f.main(store => (store.execute(scope, 'observe', {source_ref: padded('OLD'),
    observed_at: '2026-12-20T09:00:00Z', text: padded('REC'), idempotency_key: 'rec'}) as Json).record_id as string);
  const receipt = f.propose('revoke', {...revokeInput(target), reason: padded('WHY')});
  assertMargined(f.cli('show', [receipt.proposal_id]).stdout, ['OLD', 'REC', 'WHY', 'Si dices que SI:']);
  f.propose('observe', observeInput('wide', '字'.repeat(80)));
  assertMargined(f.cli('list').stdout, ['WHY', '字']);
});

test('P2-1: a terminal narrower than the usual width gets narrower lines', t => {
  const f = proposalsFixture(t);
  const receipt = f.propose('observe', observeInput('n', padded('TXT')));
  const view = f.shown(receipt.proposal_id);
  for (const output of [describe(view, () => undefined).text({accept: 'si', reject: 'no'}, 40), describeList([view], () => 'ver', 40)]) {
    for (const line of output.split('\n').filter(line => /TXT|Si dices que SI:/.test(line))) {
      assert.match(line, /^  \| /);
      assert.ok(columns(line) <= 40, line);
    }
  }
});

// P2-3: the clock and the identity move after the command looked, while it waits to write.
for (const [what, expected] of [['identity', ['FAILED', 'IDENTITY_EXPIRED']], ['proposal', ['EXPIRED', null]]] as const) {
  test('P2-3: the ' + what + ' expiry is rechecked inside the transaction that applies', t => {
    const f = proposalsFixture(t);
    const receipt = f.propose('observe', observeInput());
    let late = false;
    f.main(store => f.queue(proposals => {
      const real = store.acceptProposal.bind(store);
      store.acceptProposal = ((...args: Parameters<typeof real>) => {
        late = true;
        return real(...args);
      }) as typeof real;
      const outcome = proposals.accept(receipt.proposal_id, receipt.payload_hash, scope,
        {main: store, identityExpired: () => what === 'identity' && late});
      assert.deepEqual([outcome.state, outcome.failure_code], expected);
    }, {now: () => Date.now() + (what === 'proposal' && late ? 30 * 86_400_000 : 0)}));
    assert.equal(f.records().length, 0);
  });
}

test('P2-4: show does not promise to erase a record that is already withdrawn', t => {
  const f = proposalsFixture(t);
  const target = f.seed();
  f.main(store => store.execute(scope, 'revoke', {record_id: target, expected_version: 1, reason: 'ya', idempotency_key: 'w'}));
  const receipt = f.propose('revoke', revokeInput(target, 'r2', 2));
  const human = f.cli('show', [receipt.proposal_id]).stdout;
  assert.match(human, /Si dices que SÍ: No se retirará nada: ese recuerdo ya estaba retirado/);
  assert.doesNotMatch(human, /Se borra el texto|No se puede deshacer|recuerdos? derivados?/);
  const result = JSON.parse(f.cli('accept', [receipt.proposal_id, '--hash', receipt.payload_hash, '--json']).stdout);
  assert.deepEqual([result.state, result.error], ['FAILED', 'ALREADY_REVOKED']);
});

test('P2-5: a refused acceptance and a single derived record are said in correct Spanish', t => {
  const f = proposalsFixture(t);
  const target = f.seed();
  const [first, second] = ['a', 'b'].map(key => f.propose('revoke', revokeInput(target, key)));
  assert.equal(f.cli('accept', [first.proposal_id, '--hash', first.payload_hash]).status, 0);
  const refused = f.cli('accept', [second.proposal_id, '--hash', second.payload_hash]).stdout;
  assert.match(refused, /^No se ha aceptado: la propuesta no se pudo aplicar: el recuerdo cambió después/);
  const rejected = f.propose('observe', observeInput());
  f.cli('reject', [rejected.proposal_id]);
  assert.match(f.cli('accept', [rejected.proposal_id, '--hash', rejected.payload_hash]).stdout, /la propuesta está rechazada./);
});

// A database from before S7 has no restore mark, and its S5 or S6 store is bound to nothing.
function unmark(database: string, proposals?: string) {
  const db = new DatabaseSync(database);
  db.exec("DELETE FROM cortex_meta WHERE key='restore_mark'");
  db.close();
  if (proposals === undefined) return;
  const store = new DatabaseSync(proposals);
  store.exec('DELETE FROM binding');
  store.close();
}

test('P2-6: a local proposals command gives an old database its restore mark', t => {
  const f = proposalsFixture(t);
  const receipt = f.propose('observe', observeInput());
  unmark(f.database, f.proposals);
  const result = f.cli('list');
  assert.equal(result.status, 0, result.stderr);
  assert.ok(result.stdout.includes(receipt.proposal_id));
  assert.notEqual(f.main(store => store.restoreMark()), undefined);
});

test('P2-6: install_local --proposals does not announce proposals the server would not offer', t => {
  const dir = mkdtempSync(join(tmpdir(), 'cortex-s7-install-'));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  const home = join(dir, 'home');
  const install = () => spawnSync('bash', ['scripts/install_local.sh', '--home', home, '--principal', 'fixture',
    '--namespace', 'alpha', '--proposals'], {cwd: root, encoding: 'utf8', env: {...process.env, CORTEX_STATE_DIR: join(dir, 'state')}});
  assert.equal(install().status, 0);
  const database = join(home, 'cortex.sqlite');
  unmark(database);
  const again = install();
  assert.equal(again.status, 0, again.stderr);
  assert.match(again.stderr, /restore mark/);
  const store = new Store(database, true);
  t.after(() => store.close());
  assert.notEqual(store.restoreMark(), undefined);
});

test('P2-7: a restore elsewhere with the database of the store lost says the restore stands', t => {
  const f = proposalsFixture(t);
  f.seed();
  f.propose('observe', observeInput('p', 'pendiente'));
  const bundle = JSON.stringify(f.main(store => store.execute(scope, 'export', {})));
  const target = join(f.dir, 'new.sqlite');
  carryLedger(target, f.database);
  rmSync(f.database);
  const result = spawnSync(process.execPath, [...NODE_FLAGS, 'src/cli.ts', 'restore', f.scopePath, target],
    {cwd: root, input: bundle, encoding: 'utf8', env: {...process.env, CORTEX_PROPOSALS_DB: f.proposals}});
  assert.equal(result.status, 1);
  assert.equal(JSON.parse(result.stdout).restored, 1);
  const error = JSON.parse(result.stderr);
  assert.equal(error.error, 'UNAVAILABLE');
  assert.match(error.detail, /^RESTORE_APPLIED_PROPOSALS_PENDING: .*restored.*discard the proposal store/);
});
