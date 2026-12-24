// SC-012 scenes 1 and 2, run with the script the server sends against the real server.
import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { startPhone } from '../src/phone.ts';
import { openScreen } from './support/phone_screen.ts';

const HUERTO = 'La reunión del huerto pasa a los jueves a las 18:00';
const ANA = 'Ana es alérgica a las nueces';

async function open(t: TestContext, wrap?: (fetch: any) => any) {
  const server = await startPhone({port: 0});
  t.after(() => server.close());
  return openScreen(server.origin, wrap);
}

test('scene 1: one to review, read it whole, save it with a confirmation', async t => {
  const screen = await open(t);
  await screen.shows('1 por revisar');
  screen.tap(HUERTO);
  await screen.shows('Lo propone');
  for (const text of [HUERTO, 'Tu asistente', 'Mensaje del grupo del huerto', 'Cuándo', 'Caduca']) {
    assert.ok(screen.app.textContent.includes(text), text);
  }
  assert.deepEqual(screen.labels(), ['Descartar', 'Guardar', 'Volver']);
  screen.tap('Guardar');
  await screen.shows('¿Guardar esto en tu memoria?');
  assert.ok(screen.app.textContent.includes(HUERTO), 'the text stays on screen with the question');
  assert.deepEqual(screen.labels(), ['Sí, guardar', 'No, volver']);
  screen.tap('Sí, guardar');
  await screen.shows('Guardado');
  await screen.shows('No queda nada por revisar');
  assert.equal(screen.status.textContent, 'Guardado. No queda nada por revisar.');
});

test('scene 2: a wrong one has no edit button and is discarded with a warning', async t => {
  const screen = await open(t);
  await screen.shows('1 por revisar');
  screen.tap(HUERTO);
  screen.tap('Guardar');
  screen.tap('Sí, guardar');
  await screen.shows('No queda nada por revisar');
  screen.tap('Poner otra propuesta inventada');
  await screen.shows(ANA);
  screen.tap(ANA);
  await screen.shows('Lo propone');
  assert.ok(!screen.labels().some(label => /editar|corregir/i.test(label)));
  screen.tap('Descartar');
  await screen.shows('¿Descartar? El texto se borra y no se puede recuperar');
  screen.tap('Sí, descartar');
  await screen.shows('Descartado');
  await screen.shows('No queda nada por revisar');
  assert.ok(!screen.app.textContent.includes(ANA), 'the discarded text leaves the screen');
});

test('nothing announces or labels more than the screen in front: no «will be saved» while discarding', async t => {
  const screen = await open(t);
  await screen.shows('1 por revisar');
  screen.tap(HUERTO);
  screen.tap('Guardar');
  screen.tap('Sí, guardar');
  await screen.shows('No queda nada por revisar');
  screen.tap('Poner otra propuesta inventada');
  await screen.shows(ANA);
  screen.tap(ANA);
  assert.equal(screen.status.textContent, '', 'an earlier announcement is left in the status region');
  screen.tap('Descartar');
  assert.ok(screen.app.textContent.includes('Texto propuesto'));
  assert.doesNotMatch(screen.app.textContent, /Se va a guardar/);
});

test('nothing is decided without the second tap, and a double tap is not two taps', async t => {
  let writes = 0;
  const screen = await open(t, fetch => (path: string, options?: {method?: string}) => {
    if (options?.method === 'POST') writes++;
    return fetch(path, options);
  });
  await screen.shows('1 por revisar');
  screen.tap(HUERTO);
  screen.tap('Guardar');
  screen.tap('Sí, guardar', 100);
  assert.ok(screen.app.textContent.includes('¿Guardar esto en tu memoria?'));
  screen.tap('No, volver');
  assert.ok(screen.labels().includes('Guardar'));
  assert.equal(writes, 0);
});

test('if the answer does not arrive the screen claims nothing and the tap can be repeated', async t => {
  let fail = true;
  const screen = await open(t, fetch => (path: string, options?: {method?: string}) => {
    if (options?.method === 'POST' && fail) return Promise.reject(new TypeError('offline'));
    return fetch(path, options);
  });
  await screen.shows('1 por revisar');
  screen.tap(HUERTO);
  screen.tap('Guardar');
  screen.tap('Sí, guardar');
  await screen.shows('No se sabe si se ha guardado');
  assert.ok(!screen.app.textContent.includes('Guardado'));
  fail = false;
  screen.tap('Sí, guardar');
  await screen.shows('Guardado');
});

test('invisible and direction characters are drawn as visible marks, markup stays text', async t => {
  const hostile = 'uno\u202Edos\u200B <b>tres</b>\nhttp://example.invalid';
  const payload = JSON.stringify({operation: 'observe', text: hostile,
    provenance: {source_ref: 'a\u2066b', observed_at: '2026-12-01T00:00:00Z'}, expected_version: 0});
  const screen = await open(t, fetch => async (path: string, options?: object) => path === '/api/pending' ?
    {ok: true, status: 200, json: async () => ({pending: [{id: 'x', payload,
      proposed_at: '2026-12-01T00:00:00Z', expires_at: '2026-12-08T00:00:00Z'}]})} : fetch(path, options));
  await screen.shows('1 por revisar');
  screen.tap('uno');
  await screen.shows('Lo propone');
  assert.ok(screen.app.textContent.includes('uno[U+202E]dos[U+200B] <b>tres</b>\nhttp://example.invalid'));
  assert.ok(screen.app.textContent.includes('a[U+2066]b'));
  assert.equal(screen.app.all('b').length, 0);
  assert.equal(screen.app.all('a').length, 0);
});

test('a text that no longer matches what was shown is not saved, and the screen says so plainly', async t => {
  const screen = await open(t, fetch => async (path: string, options?: object) => {
    const reply = await fetch(path, options);
    if (path !== '/api/pending') return reply;
    const data = await reply.json();
    for (const item of data.pending) item.payload = item.payload.replace('18:00', '19:00');
    return {ok: true, status: 200, json: async () => data};
  });
  await screen.shows('1 por revisar');
  screen.tap('La reunión');
  screen.tap('Guardar');
  screen.tap('Sí, guardar');
  await screen.shows('ha cambiado');
  assert.ok(!screen.app.textContent.includes('Guardado'));
  assert.doesNotMatch(screen.app.textContent, /hash|token|namespace|[A-Z]{3,}_[A-Z]+/);
});

test('if the page is opened when the computer is off it says so and offers to retry', async t => {
  let fail = true;
  const screen = await open(t, fetch => (path: string, options?: object) =>
    fail ? Promise.reject(new TypeError('offline')) : fetch(path, options));
  await screen.shows('No se puede abrir tu memoria');
  fail = false;
  screen.tap('Volver a probar');
  await screen.shows('1 por revisar');
});

test('coming back to an empty list shows what is pending now; an open proposal is left as it was', async t => {
  const server = await startPhone({port: 0});
  t.after(() => server.close());
  const screen = await openScreen(server.origin);
  await screen.shows('1 por revisar');
  screen.tap('huerto');
  screen.tap('Guardar');
  screen.tap('Sí, guardar');
  await screen.shows('Guardado');
  // The next proposal arrives while the page is in the background.
  const next = await openScreen(server.origin);
  await next.shows('No queda nada por revisar');
  screen.comeBack();
  await screen.shows('No queda nada por revisar');
  next.tap('Poner otra propuesta');
  await next.shows('1 por revisar');
  screen.comeBack();
  await screen.shows('1 por revisar');
  screen.tap('nueces');
  await screen.shows('Lo propone');
  screen.comeBack();
  await new Promise(resolve => setTimeout(resolve, 200));
  assert.match(screen.app.textContent, /Lo propone/);
});

test('after a decision the server holds no text to serve: what is pending is what still has its text', async t => {
  const server = await startPhone({port: 0});
  t.after(() => server.close());
  const screen = await openScreen(server.origin);
  await screen.shows('1 por revisar');
  screen.tap(HUERTO);
  screen.tap('Guardar');
  screen.tap('Sí, guardar');
  await screen.shows('Guardado');
  const other = await openScreen(server.origin);
  await other.shows('No queda nada por revisar');
  assert.ok(!other.app.textContent.includes(HUERTO));
});

test('coming back with nothing left to review loads what is pending now', async t => {
  const server = await startPhone({port: 0});
  t.after(() => server.close());
  const away = await openScreen(server.origin);
  await away.shows('1 por revisar');
  const other = await openScreen(server.origin);
  await other.shows('1 por revisar');
  other.tap(HUERTO);
  other.tap('Guardar');
  other.tap('Sí, guardar');
  await other.shows('Guardado');
  away.comeBack();
  // It had a proposal in the list, not the empty screen: it is left as it was.
  assert.ok(away.app.textContent.includes(HUERTO));
  other.tap('Poner otra propuesta inventada');
  await other.shows(ANA);
  other.comeBack();
  assert.ok(other.app.textContent.includes(ANA));
  const empty = await openScreen(server.origin);
  await empty.shows(ANA);
  empty.tap(ANA);
  empty.tap('Descartar');
  empty.tap('Sí, descartar');
  await empty.shows('Descartado');
  other.tap(ANA);
  await other.shows('Lo propone');
  other.comeBack();
  assert.ok(other.app.textContent.includes('Lo propone'), 'an open proposal is not taken from the screen');
  empty.tap('Poner otra propuesta inventada');
  await empty.shows('1 por revisar');
  empty.tap(HUERTO);
  empty.tap('Guardar');
  empty.tap('Sí, guardar');
  await empty.shows('Guardado');
  await empty.shows('No queda nada por revisar');
  const third = await openScreen(server.origin);
  await third.shows('No queda nada por revisar');
  third.tap('Poner otra propuesta inventada');
  await third.shows(ANA);
  empty.comeBack();
  await empty.shows('1 por revisar');
});

for (const code of ['TOO_MANY', 'BAD_NONCE']) {
  test(`a refusal ${code} asks to press again and the proposal can still be saved`, async t => {
    let refuse = true;
    const screen = await open(t, fetch => async (path: string, options?: {method?: string}) => path === '/api/decide' && refuse ?
      {ok: false, status: 429, json: async () => ({error: code})} : fetch(path, options));
    await screen.shows('1 por revisar');
    screen.tap(HUERTO);
    screen.tap('Guardar');
    screen.tap('Sí, guardar');
    await screen.shows('Ahora no se ha podido');
    refuse = false;
    screen.tap('Sí, guardar');
    await screen.shows('Guardado');
  });
}

for (const [code, said] of [['NOT_PENDING', 'ya no está por revisar'], ['NOT_FOUND', 'ya no está por revisar'],
  ['FORBIDDEN', 'El ordenador no ha aceptado la petición'], ['INVALID_INPUT', 'El ordenador no ha aceptado la petición']]) {
  test(`a refusal ${code} says its own cause`, async t => {
    const screen = await open(t, fetch => async (path: string, options?: {method?: string}) => path === '/api/decide' ?
      {ok: false, status: 409, json: async () => ({error: code})} : fetch(path, options));
    await screen.shows('1 por revisar');
    screen.tap(HUERTO);
    screen.tap('Guardar');
    screen.tap('Sí, guardar');
    await screen.shows('No se ha hecho nada');
    assert.ok(screen.app.textContent.includes(said), screen.app.textContent);
  });
}
