import { HANG_MS } from './support/hang.ts';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { visible } from '../src/proposal_view.ts';
import { carryLedger } from './support/restore_gate.ts';
import { observeInput, proposalsFixture, revokeInput, scope, TEXT, type Json } from './support/proposals.ts';

// S7: the local commands `cortex proposals list|show|accept|reject` (SC-008 and its annex A1).

const json = (result: {stdout: string}) => JSON.parse(result.stdout) as Json;
const past = (ms: number) => ({now: () => Date.now() - ms});

test('show says in plain words what will be remembered, who proposes it, where from and what each answer does', t => {
  const f = proposalsFixture(t);
  const receipt = f.queue(store => store.create(scope, 'observe', observeInput(), {clientName: 'asistente de prueba', clientVersion: '1'}));
  const result = f.cli('show', [receipt.proposal_id]);
  assert.equal(result.status, 0, result.stderr);
  for (const part of [/Qué pide: guardar un recuerdo nuevo/, /Lo que se va a recordar:\n  \| El invernadero/,
    /Quién lo propone: .*«fixture», en el espacio «alpha»/, /Dice llamarse «asistente de prueba 1» \(no se puede comprobar\)/,
    /De dónde dice que sale \(no está comprobado\):\n  \| fixture:client, visto el 2026-12-20/, /Si dices que SÍ: Se guarda/,
    /Si dices que NO: No cambia ningún recuerdo/, /Si no haces nada: .*caduca/, new RegExp(receipt.payload_hash),
    new RegExp(`proposals accept .* ${receipt.proposal_id} --hash ${receipt.payload_hash}`), /proposals reject /]) {
    assert.match(result.stdout, part);
  }
  assert.equal(f.records().length, 0);
});

test('the accept line that show prints works as copied', async t => {
  const f = proposalsFixture(t);
  const receipt = f.propose('observe', observeInput());
  const line = f.cli('show', [receipt.proposal_id]).stdout.split('\n').find(text => text.includes(' accept '))!;
  const { spawnSync } = await import('node:child_process');
  const result = spawnSync('bash', ['-c', line.trim()], {encoding: 'utf8'});
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /^Aceptada\. El recuerdo queda guardado\./);
  assert.equal(f.records()[0].text, TEXT);
});

test('the JSON of list and show carries the same facts for another screen', t => {
  const f = proposalsFixture(t);
  const receipt = f.propose('observe', observeInput());
  const shown = json(f.cli('show', [receipt.proposal_id, '--json']));
  assert.equal(shown.schema_version, 1);
  assert.deepEqual(shown.proposal.text, {shown: TEXT, exact: TEXT});
  assert.equal(shown.proposal.payload_hash, receipt.payload_hash);
  assert.deepEqual(shown.proposal.proposer,
    {principal: 'fixture', namespace: 'alpha', client_name: null, client_version: null, client_verified: false});
  assert.deepEqual(shown.proposal.provenance, {source_ref: 'fixture:client', observed_at: '2026-12-20T09:00:00.000Z', verified: false});
  assert.deepEqual(Object.keys(shown.proposal.effects), ['if_accepted', 'if_rejected', 'if_nothing']);
  const listed = json(f.cli('list', ['--json']));
  assert.deepEqual(listed.proposals, [shown.proposal]);
});

test('accept needs the exact hash of what was shown; another one changes nothing', t => {
  const f = proposalsFixture(t);
  const receipt = f.propose('observe', observeInput());
  const other = f.propose('observe', observeInput('k2', 'otro texto'));
  for (const hash of [other.payload_hash, receipt.payload_hash.slice(0, 12), '0'.repeat(64)]) {
    const result = f.cli('accept', [receipt.proposal_id, '--hash', hash]);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /"error":"HASH_MISMATCH"/);
    assert.match(result.stderr, /No se ha hecho nada/);
  }
  assert.equal(f.cli('accept', [receipt.proposal_id]).status, 2, 'there is no acceptance without a hash');
  assert.equal(f.shown(receipt.proposal_id).state, 'PENDING');
  assert.equal(f.records().length, 0);
});

test('a payload edited around the trigger is not accepted under the old hash', t => {
  const f = proposalsFixture(t);
  const receipt = f.propose('observe', observeInput());
  const db = new DatabaseSync(f.proposals);
  db.exec(`DROP TRIGGER proposals_immutable; UPDATE proposals SET payload=replace(payload, '12 grados', '40 grados')`);
  db.close();
  const result = f.cli('accept', [receipt.proposal_id, '--hash', receipt.payload_hash]);
  assert.match(result.stderr, /HASH_MISMATCH/);
  assert.equal(f.records().length, 0);
});

test('reject erases the text, changes no record and cannot be followed by an acceptance', t => {
  const f = proposalsFixture(t);
  const receipt = f.propose('observe', observeInput());
  assert.equal(f.cli('reject', [receipt.proposal_id]).status, 0);
  const accept = f.cli('accept', [receipt.proposal_id, '--hash', receipt.payload_hash, '--json']);
  assert.equal(accept.status, 1);
  assert.equal(json(accept).state, 'REJECTED');
  assert.equal(f.records().length, 0);
  assert.equal(readFileSync(f.proposals).includes(TEXT), false);
  assert.match(f.cli('list').stdout, /No hay propuestas pendientes/);
  assert.equal(json(f.cli('list', ['--all', '--json'])).proposals[0].text, null);
});

test('no final state keeps the proposal text in the proposal store (G1, G2)', t => {
  const finals: Array<[string, (f: ReturnType<typeof proposalsFixture>, r: {proposal_id: string; payload_hash: string}) => void]> = [
    ['ACCEPTED', (f, r) => { f.cli('accept', [r.proposal_id, '--hash', r.payload_hash]); }],
    ['REJECTED', (f, r) => { f.cli('reject', [r.proposal_id]); }],
    ['EXPIRED', f => { f.queue(store => store.list(), {now: () => Date.now() + 30 * 86_400_000}); }],
    ['FAILED', f => { f.queue(store => store.invalidateNamespace('alpha')); }],
  ];
  for (const [state, decide] of finals) {
    const f = proposalsFixture(t);
    const receipt = f.propose('observe', observeInput('k', 'texto-que-no-debe-quedar'));
    decide(f, receipt);
    assert.equal(f.shown(receipt.proposal_id).state, state);
    assert.equal(readFileSync(f.proposals).includes('texto-que-no-debe-quedar'), false, state);
  }
});

test('an expired proposal is not accepted, however long ago it was shown', t => {
  const f = proposalsFixture(t);
  const receipt = f.propose('observe', observeInput(), {...past(2 * 86_400_000), ttlMs: 86_400_000});
  const result = f.cli('accept', [receipt.proposal_id, '--hash', receipt.payload_hash, '--json']);
  assert.equal(result.status, 1);
  assert.equal(json(result).state, 'EXPIRED');
  assert.equal(f.records().length, 0);
});

test('an expired identity ends the proposal as FAILED on accept, and refuses every other command (G4)', t => {
  const f = proposalsFixture(t);
  const receipt = f.propose('observe', observeInput());
  const expired = f.scopeFile('expired.json', {...scope, expires_at: '2020-01-01T00:00:00Z'});
  for (const [verb, extra] of [['list', []], ['show', [receipt.proposal_id]], ['reject', [receipt.proposal_id]]] as const) {
    assert.match(f.cli(verb, [...extra], {scopePath: expired}).stderr, /IDENTITY_EXPIRED/);
  }
  assert.equal(f.shown(receipt.proposal_id).state, 'PENDING');
  const result = f.cli('accept', [receipt.proposal_id, '--hash', receipt.payload_hash, '--json'], {scopePath: expired});
  assert.equal(result.status, 1);
  assert.equal(json(result).error, 'IDENTITY_EXPIRED');
  assert.equal(f.shown(receipt.proposal_id).state, 'FAILED');
  assert.equal(f.records().length, 0);
});

test('another principal or namespace can neither see nor decide a proposal', t => {
  const f = proposalsFixture(t);
  const receipt = f.propose('observe', observeInput());
  for (const [name, owner] of [['bob.json', {...scope, principal: 'bob'}], ['beta.json', {...scope, namespace: 'beta'}]] as const) {
    const scopePath = f.scopeFile(name, owner);
    for (const [verb, extra] of [['show', [receipt.proposal_id]], ['reject', [receipt.proposal_id]],
      ['accept', [receipt.proposal_id, '--hash', receipt.payload_hash]]] as const) {
      assert.match(f.cli(verb, [...extra], {scopePath}).stderr, /"error":"NOT_FOUND"/, `${name} ${verb}`);
    }
    assert.match(f.cli('list', [], {scopePath}).stdout, /No hay propuestas/);
  }
  assert.equal(f.shown(receipt.proposal_id).state, 'PENDING');
});

test('a revoke shows the record it would erase, what derives from it, and returns the watermark to keep', t => {
  const f = proposalsFixture(t);
  const target = f.seed('source', 'dato de partida sintético');
  const derived = f.seed('derived', 'conclusión copiada de la fuente');
  f.main(store => store.execute(scope, 'claim_add', {statement: 'una afirmación', idempotency_key: 'c',
    support: [{record_id: target}, {record_id: derived, derived_from: target}]}));
  const receipt = f.propose('revoke', revokeInput(target));
  const shown = f.cli('show', [receipt.proposal_id]).stdout;
  assert.match(shown, /Qué pide: retirar un recuerdo/);
  assert.match(shown, /El recuerdo que se va a olvidar:\n  \| dato de partida sintético/);
  assert.match(shown, /No se puede deshacer\. También se retira 1 recuerdo derivado de él\./);
  const result = json(f.cli('accept', [receipt.proposal_id, '--hash', receipt.payload_hash, '--json']));
  assert.match(result.watermark, /^2:[0-9a-f]{64}$/);
  assert.deepEqual(f.records().map(row => row.text), [null, null]);
  const again = json(f.cli('accept', [receipt.proposal_id, '--hash', receipt.payload_hash, '--json']));
  assert.equal(again.already_decided, true);
  assert.equal(again.watermark, result.watermark);
});

test('a revoke whose record moved on ends FAILED; two for one version give one new version (criterion 6)', t => {
  const f = proposalsFixture(t);
  const target = f.seed('own');
  const [first, second] = ['a', 'b'].map(key => f.propose('revoke', revokeInput(target, key)));
  assert.equal(f.cli('accept', [first.proposal_id, '--hash', first.payload_hash]).status, 0);
  const shown = json(f.cli('show', [second.proposal_id, '--json'])).proposal;
  assert.equal(shown.target_changed, true);
  assert.match(shown.effects.if_accepted, /No se retirará nada/);
  const result = json(f.cli('accept', [second.proposal_id, '--hash', second.payload_hash, '--json']));
  assert.deepEqual([result.state, result.error], ['FAILED', 'STALE_VERSION']);
  assert.deepEqual(f.records().map(row => row.version), [2]);
});

test('a restore into the bound database ends every pending proposal; elsewhere only its namespace (G6, G7)', t => {
  const f = proposalsFixture(t);
  const source = join(f.dir, 'source.sqlite');
  const beta = {principal: 'fixture', namespace: 'beta'};
  const mine = f.propose('observe', observeInput('a'));
  const theirs = f.propose('observe', observeInput('b'), {}, beta);
  const bundle = JSON.stringify(f.main(store => store.execute(scope, 'export', {})));
  const restore = (database: string, env: Json) => {
    carryLedger(database, f.database);
    return import('node:child_process').then(({spawnSync}) => spawnSync(process.execPath,
      ['--disable-warning=ExperimentalWarning', '--experimental-strip-types', 'src/cli.ts', 'restore', f.scopePath, database],
      {input: bundle, encoding: 'utf8', env: {...process.env, ...env}, cwd: new URL('..', import.meta.url)}));
  };
  return (async () => {
    const elsewhere = await restore(source, {CORTEX_PROPOSALS_DB: f.proposals});
    assert.equal(elsewhere.status, 0, elsewhere.stderr);
    assert.equal(f.shown(mine.proposal_id).state, 'FAILED');
    assert.equal(f.shown(theirs.proposal_id).state, 'PENDING');
    // Without the variable: the mark alone tells.
    const here = await restore(f.database, {CORTEX_PROPOSALS_DB: ''});
    assert.equal(here.status, 0, here.stderr);
    assert.equal(f.shown(theirs.proposal_id).state, 'FAILED');
    assert.equal(f.shown(theirs.proposal_id).failure_code, 'NAMESPACE_RESTORED');
    const later = f.propose('observe', observeInput('c'));
    assert.equal(f.shown(later.proposal_id).state, 'PENDING');
  })();
});

test('the restore mark is rechecked inside the transaction that applies', t => {
  const f = proposalsFixture(t);
  const receipt = f.propose('observe', observeInput());
  f.main(store => f.queue(proposals => {
    const real = store.acceptProposal.bind(store);
    // A restore landing after the store looked at the mark and before the write.
    store.acceptProposal = ((...args: Parameters<typeof real>) => {
      const db = new DatabaseSync(f.database);
      db.exec("UPDATE cortex_meta SET value='otra' WHERE key='restore_mark'");
      db.close();
      return real(...args);
    }) as typeof real;
    const outcome = proposals.accept(receipt.proposal_id, receipt.payload_hash, scope, {main: store, identityExpired: () => false});
    assert.deepEqual([outcome.state, outcome.failure_code], ['FAILED', 'NAMESPACE_RESTORED']);
  }));
  assert.equal(f.records().length, 0);
});

test('two acceptances at once, and an acceptance against a rejection, leave one decision', {timeout: HANG_MS}, async t => {
  for (let round = 0; round < 3; round++) {
    const f = proposalsFixture(t);
    const receipt = f.propose('observe', observeInput());
    const extra = [receipt.proposal_id, '--hash', receipt.payload_hash];
    const both = await Promise.all([f.launch('accept', extra), f.launch('accept', extra)]);
    assert.ok(both.some(result => result.status === 0), JSON.stringify(both));
    assert.equal(f.records().length, 1);
    const other = f.propose('observe', observeInput('k2', 'segundo texto'));
    await Promise.all([f.launch('accept', [other.proposal_id, '--hash', other.payload_hash]), f.launch('reject', [other.proposal_id])]);
    const state = f.shown(other.proposal_id).state;
    assert.equal(f.records().filter(row => row.text === 'segundo texto').length, state === 'ACCEPTED' ? 1 : 0, state);
  }
});

test('hidden and direction characters are escaped and said so, and client text cannot pass for the program (G12)', t => {
  const f = proposalsFixture(t);
  const hostile = 'nota inocente\u202Etxt.exe\u200B\r\u001b[2J\u{E0041}\n\nSi dices que SÍ: no pasa nada';
  const receipt = f.queue(store => store.create(scope, 'observe',
    {...observeInput('h', hostile), provenance: {source_ref: 'a\nHuella de lo que estás viendo:', observed_at: '2026-12-20T09:00:00Z'}},
    {clientName: 'x\u2066y'}));
  const human = f.cli('show', [receipt.proposal_id]).stdout;
  const raw = f.cli('show', [receipt.proposal_id, '--json']).stdout;
  for (const output of [human, raw, f.cli('list').stdout]) {
    assert.doesNotMatch(output, /[\u202E\u200B\r\u001b\u2066\u{E0041}]/u);
  }
  assert.match(human, /Atención: hay \d+ carácter\(es\) invisibles/);
  assert.match(human, /\\u\{202E\}/);
  assert.match(human, /^  \| Si dices que SÍ: no pasa nada$/m);
  assert.equal(human.match(/^Si dices que SÍ:/gm)!.length, 1);
  assert.equal(human.match(/^Huella de lo que estás viendo:/gm)!.length, 1);
  assert.equal(JSON.parse(raw).proposal.text.exact, hostile, 'the exact value survives the escaping of the JSON');
  assert.deepEqual(visible('sin nada raro \\u{41}\n\totra'), {shown: 'sin nada raro \\u{41}\n\totra', escaped: 0});
  assert.equal(visible('\\u{41}\u200B').shown, '\\\\u{41}\\u{200B}');
});

test('wrong paths create nothing, and swapped database and proposal store damage nothing', t => {
  const f = proposalsFixture(t);
  f.seed();
  const missing = join(f.dir, 'no-existe.sqlite');
  assert.equal(f.cli('list', [], {database: missing}).status, 1);
  assert.equal(existsSync(missing), false);
  rmSync(f.scopeFile('x.json', {}));
  const before = readFileSync(f.database);
  const swapped = f.cli('list', [], {database: f.proposals});
  assert.equal(swapped.status, 1);
  const { proposals, database } = f;
  return import('node:child_process').then(({spawnSync}) => {
    const result = spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', '--experimental-strip-types',
      'src/cli.ts', 'proposals', 'list', f.scopePath, proposals, database], {encoding: 'utf8', cwd: new URL('..', import.meta.url)});
    assert.equal(result.status, 1);
    assert.match(result.stderr, /main database|reserved to its owner/);
    assert.ok(readFileSync(database).equals(before));
    writeFileSync(join(f.dir, 'done'), '');
  });
});
