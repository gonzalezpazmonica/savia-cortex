import assert from 'node:assert/strict';
import { test } from 'node:test';
import { type Dict, world } from './fixtures/aud3_world.ts';

// External audit of 2026-12-14, P1-3 (SC-007 A1 rule 5): the statement comparison must use full
// Unicode case folding, NFC and Unicode whitespace, so a conclusion that IS a withdrawn source's
// text (up to those differences) is withheld with it.

function scene(t: any, source: string, statement: string) {
  const w = world(t);
  w.observe('S3', 'S4');
  const id = w.text(source);
  const claim = w.run('claim_add', {
    idempotency_key: 'k-' + Math.random(), statement, support: [{record_id: id, group: 'G-X'}, w.ref('S4')],
  }).claim_id;
  return {w, id, claim};
}

function withheldAfterWithdrawal(t: any, source: string, statement: string): Dict {
  const {w, id, claim} = scene(t, source, statement);
  // Positive control: before the withdrawal the conclusion is served.
  assert.equal(w.view(claim).conclusion, statement);
  w.withdraw(w.ids.S3, {record_ids: [id]});
  return w.view(claim);
}

for (const [name, source, statement] of [
  ['control: á and Á', 'árbol de decisión', 'ÁRBOL DE DECISIÓN'],
  ['sharp s against SS', 'Straße der Beobachtung', 'STRASSE DER BEOBACHTUNG'],
  ['U+0085 around the statement', 'copia', '\u0085copia\u0085'],
  ['decomposed accent (NFD) against NFC', 'café fría', 'café fría'],
  ['final sigma', 'ΟΔΟΣ', 'οδοσ'],
] as const) {
  test(`P1-3: ${name}: the conclusion is withheld with its withdrawn source`, t => {
    const served = withheldAfterWithdrawal(t, source, statement);
    assert.equal(served.conclusion, undefined);
    assert.equal(served.conclusion_withheld, 'derived from a withdrawn source');
  });
}

test('P1-3: an unrelated statement stays served after the same withdrawal (no over-matching)', t => {
  const {w, id, claim} = scene(t, 'Straße der Beobachtung', 'a statement the operator wrote');
  w.withdraw(w.ids.S3, {record_ids: [id]});
  assert.equal(w.view(claim).conclusion, 'a statement the operator wrote');
});
