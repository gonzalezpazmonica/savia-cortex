import assert from 'node:assert/strict';
import { test } from 'node:test';
import { WRONG, finished, result } from './support/maqueta_aprobar.ts';

const perfect = (n: number) => !WRONG.includes(n);
const views = (saved: object) => Object.entries(result(saved));

test('a passing run is reported as not refuted, never as supporting the idea (r1 P2-1)', () => {
  for (const [where, text] of views(finished(perfect))) {
    assert.match(text, /No se refuta con estos umbrales/, where);
    assert.doesNotMatch(text, /La idea supera/, where);
    assert.doesNotMatch(text, /no debe presentarse como apoyo|no válido/, where);
  }
});

test('rejected correct proposals put a warning next to the verdict (r1 P2-1)', () => {
  for (const [where, text] of views(finished(() => false))) {
    assert.match(text, /24 cosas correctas rechazadas/i, where);
    assert.match(text, /no debe presentarse como apoyo/, where);
  }
});

test('a second attempt is marked as not valid, refuted or not (r1 P2-1)', () => {
  for (const [where, text] of views(finished(perfect, 2))) {
    assert.match(text, /Intento no válido/, where);
    assert.doesNotMatch(text, /La idea supera/, where);
  }
  for (const [where, text] of views(finished(() => true, 3))) {
    assert.match(text, /Intento no válido/, where);
    assert.match(text, /La idea NO supera la prueba: se aprobaron 6 cosas erróneas/, where);
  }
});
