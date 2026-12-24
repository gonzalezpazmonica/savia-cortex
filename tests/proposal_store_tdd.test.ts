import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ProposalStore } from '../src/proposal_store.ts';
import { Store } from '../src/store.ts';

// Independent coverage of the SC-008 proposal store, written by Codex (2026-12-23).

const scope = {principal: 'persona-inventada', namespace: 'espacio-prueba'};
const input = (text = 'nota de prueba', key = 'clave-1') => ({
  text, provenance: {source_ref: 'fuente-ficticia', observed_at: '2026-10-23T12:00:00.000Z'},
  idempotency_key: key, expected_version: 0,
});

function fixture(t: { after: (fn: () => void) => void }) {
  const dir = mkdtempSync(join(tmpdir(), 'cortex-proposals-'));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  const mainPath = join(dir, 'main.sqlite');
  // SC-008 A1 (G6): the store needs a real main database with its restore mark.
  new Store(mainPath).close();
  return {dir, mainPath, proposalPath: join(dir, 'proposals.sqlite')};
}

function codeOf(fn: () => unknown, code: string) {
  assert.throws(fn, (error: unknown) => (error as {code?: string})?.code === code);
}

test('the same key with different text is CONFLICT and the first proposal keeps its text', (t) => {
  const {mainPath, proposalPath} = fixture(t);
  const store = new ProposalStore(proposalPath, {mainPath});
  try {
    const first = store.create(scope, 'observe', input('primera nota'));
    codeOf(() => store.create(scope, 'observe', input('otra nota')), 'CONFLICT');
    assert.equal(store.list().length, 1);
    assert.equal(store.show(first.proposal_id).payload?.text, 'primera nota');
  } finally { store.close(); }
});

test('a configured pending quota refuses the next proposal and stores nothing for it', (t) => {
  const {mainPath, proposalPath} = fixture(t);
  const store = new ProposalStore(proposalPath, {mainPath, maxPending: 1});
  try {
    store.create(scope, 'observe', input('primera', 'cuota-1'));
    codeOf(() => store.create(scope, 'observe', input('segunda', 'cuota-2')), 'LIMIT_EXCEEDED');
    assert.equal(store.list().length, 1);
  } finally { store.close(); }
});

test('proposing and rejecting leave the bytes of the main database unchanged', (t) => {
  const {mainPath, proposalPath} = fixture(t);
  const before = readFileSync(mainPath);
  const store = new ProposalStore(proposalPath, {mainPath});
  try {
    const receipt = store.create(scope, 'observe', input());
    store.reject(receipt.proposal_id);
  } finally { store.close(); }
  assert.deepEqual(readFileSync(mainPath), before);
});

test('a damaged SQLite proposal store is refused', (t) => {
  const {mainPath, proposalPath} = fixture(t);
  // Owner only, so the refusal comes from the content and not from the permissions of the file.
  writeFileSync(proposalPath, 'esto no es una base SQLite', {mode: 0o600});
  codeOf(() => new ProposalStore(proposalPath, {mainPath}), 'UNAVAILABLE');
});

test('a failure between the path check and the open leaves no initialised store', (t) => {
  const {mainPath, proposalPath} = fixture(t);
  assert.throws(() => new ProposalStore(proposalPath, {
    mainPath, beforeOpen: () => { throw new Error('fallo simulado'); },
  }), /fallo simulado/);
  assert.equal(statSync(proposalPath).size, 0);
  const store = new ProposalStore(proposalPath, {mainPath});
  try { assert.deepEqual(store.list(), []); }
  finally { store.close(); }
});

test('a proposal larger than the size budget of the store is LIMIT_EXCEEDED', (t) => {
  const {mainPath, proposalPath} = fixture(t);
  const store = new ProposalStore(proposalPath, {mainPath, maxBytes: 1});
  try { codeOf(() => store.create(scope, 'observe', input()), 'LIMIT_EXCEEDED'); }
  finally { store.close(); }
});
