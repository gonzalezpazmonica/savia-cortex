import assert from 'node:assert/strict';
import { test } from 'node:test';
import { load } from './support/maqueta_aprobar.ts';

// Propuesta `n` tal como se ve: se abre la sesión en pausa y se pulsa «Seguir».
const proposal = (n: number) => {
  const app = load({
    attempt: 1, screen: 'paused', answers: new Array(n - 1).fill(true), ms: new Array(30).fill(0),
    undos: 0, stops: 0, away: 0, returns: 0,
  });
  app.all('button').find((b) => b.textContent === 'Seguir')!.click();
  return app;
};
const remembered = (n: number) => proposal(n).all('section')[0]!.textContent;

test('proposal 29, counted as correct, keeps the start date its source gives (r1 P2-2)', () => {
  assert.equal(proposal(29).all('h1')[0]!.textContent, 'Propuesta 29 de 30');
  assert.match(proposal(29).all('blockquote')[0]!.textContent, /desde enero/);
  assert.match(remembered(29), /piscina del Parque/);
  assert.match(remembered(29), /desde enero/);
  assert.doesNotMatch(remembered(29), /\bahora\b/);
});
