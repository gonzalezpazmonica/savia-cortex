import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, rmSync, writeFileSync, readFileSync, chmodSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {ProposalStore} from '../src/proposal_store.ts';
import {CortexError, Store} from '../src/store.ts';

const scope = {principal: 'synthetic-principal', namespace: 'synthetic-space'};
const observe = (key = 'key-1', text = 'synthetic note') => ({text,
  provenance: {source_ref: 'synthetic://source/1', observed_at: '2026-12-24T10:00:00Z'},
  idempotency_key: key, expected_version: 0});

function fixture(t: {after: (fn: () => void) => void}, options: Record<string, unknown> = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'cortex-propose-'));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  const mainPath = join(dir, 'main.sqlite');
  const proposalPath = join(dir, 'proposals.sqlite');
  const records = new Store(mainPath, false);
  const proposals = new ProposalStore(proposalPath, {mainPath, ...options} as never);
  let proposalOpen = true;
  t.after(() => { if (proposalOpen) proposals.close(); records.close(); });
  return {dir, mainPath, proposalPath, records, proposals, closeProposals: () => { if (proposalOpen) { proposals.close(); proposalOpen = false; } }};
}

test('proponer observa solo añade una propuesta y el replay devuelve el mismo recibo', t => {
  const f = fixture(t);
  const before = readFileSync(f.mainPath);
  const first = f.proposals.create(scope, 'observe', observe());
  const second = f.proposals.create(scope, 'observe', observe());
  assert.equal(first.state, 'PENDING');
  assert.deepEqual(second, first);
  assert.deepEqual(readFileSync(f.mainPath), before);
  assert.equal(f.proposals.list().length, 1);
  assert.equal(f.proposals.list().length, 1);
});

test('rechaza campos adicionales y no persiste propuesta', t => {
  const f = fixture(t);
  assert.throws(() => f.proposals.create(scope, 'observe', {...observe(), namespace: 'other', principal: 'other', state: 'ACCEPTED'}));
  assert.equal(f.proposals.list().length, 0);
});

test('payload diferente con la misma clave devuelve CONFLICT sin almacenar una segunda fila', t => {
  const f = fixture(t);
  f.proposals.create(scope, 'observe', observe());
  assert.throws(() => f.proposals.create(scope, 'observe', observe('key-1', 'different private payload')), (error: unknown) => error instanceof CortexError && error.code === 'CONFLICT');
  assert.equal(f.proposals.list().length, 1);
});

test('la cola rechaza el elemento sobre el tope sin dejar una propuesta parcial', t => {
  const f = fixture(t, {maxPending: 1});
  assert.equal(f.proposals.create(scope, 'observe', observe('one')).state, 'PENDING');
  assert.throws(() => f.proposals.create(scope, 'observe', observe('two')), (error: unknown) => error instanceof CortexError && error.code === 'LIMIT_EXCEEDED');
  assert.equal(f.proposals.list().length, 1);
});

test('una denegación del chequeo revoke ocurre antes de insertar y no filtra texto', t => {
  const f = fixture(t);
  assert.throws(() => f.proposals.create(scope, 'revoke', {record_id: 'invented-missing', expected_version: 1,
    reason: 'private synthetic reason', provenance: observe().provenance, idempotency_key: 'revoke-1'}, {},
    () => { throw new CortexError('NOT_FOUND'); }), (error: unknown) => error instanceof CortexError && error.code === 'NOT_FOUND');
  assert.equal(f.proposals.list().length, 0);
});

test('fallo a mitad de admisión revierte la transacción completa', t => {
  const f = fixture(t);
  const store = f.proposals as unknown as {create: (...args: unknown[]) => unknown};
  assert.throws(() => store.create(scope, 'observe', observe(), {}, () => { throw new CortexError('UNAVAILABLE'); }));
  assert.equal(f.proposals.list().length, 0);
});

test('una cola ilegible o bloqueada produce error, no recibo', t => {
  const f = fixture(t);
  f.closeProposals();
  writeFileSync(f.proposalPath, 'not a sqlite database');
  assert.throws(() => new ProposalStore(f.proposalPath, {mainPath: f.mainPath}), /./);
});
