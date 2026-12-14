import assert from 'node:assert/strict';
import { test } from 'node:test';
import { foldStatement } from '../src/store.ts';

// Unit tests of the statement comparison key (audit 2026-12-14, P1-3).
test('foldStatement: full case folding, NFC and Unicode outer whitespace', () => {
  assert.equal(foldStatement('Straße'), foldStatement('STRASSE'));
  assert.equal(foldStatement('\u0085copia\u0085'), foldStatement('copia'));
  assert.equal(foldStatement('   copia  '), foldStatement('copia'));
  assert.equal(foldStatement('café'), foldStatement('CAFÉ'));
  assert.equal(foldStatement('ΟΔΟΣ'), foldStatement('οδοσ'));
});

test('foldStatement: inner whitespace and different words stay different', () => {
  assert.notEqual(foldStatement('a b'), foldStatement('ab'));
  assert.notEqual(foldStatement('copia'), foldStatement('copias'));
});
