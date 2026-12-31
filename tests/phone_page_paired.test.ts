// SC-012: the pairing screens, run with the script the server sends against the real HTTPS server,
// with a stand-in screen, storage and cookie jar.
import { setClock } from './support/clock.ts';
import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { startPairedPhone } from '../src/phone.ts';
import { PhoneState } from '../src/phone_state.ts';
import { openScreen, type Browser } from './support/phone_screen.ts';
import { phoneDir } from './support/phone_tls.ts';
import { loopbackAsPrivate } from './support/loopback.ts';

// The pages of these tests listen on this computer only.
loopbackAsPrivate();
const HUERTO = 'La reunión del huerto pasa a los jueves a las 18:00';

async function setup(t: TestContext) {
  const made = phoneDir(t);
  const clock = {offset: 0};
  setClock(t, () => Date.now() + clock.offset);
  const state = new PhoneState(made.dir);
  t.after(() => state.close());
  const code = state.createCode();
  const server = await startPairedPhone(made.dir);
  t.after(() => server.close());
  const browser: Browser = {ca: made.pem, stored: new Map(), cookies: new Map()};
  const open = () => openScreen(server.origin, undefined, browser);
  return {state, code, clock, browser, open};
}

async function paired(t: TestContext) {
  const made = await setup(t);
  const screen = await made.open();
  await screen.shows('Emparejar este móvil');
  screen.type('code', made.code);
  screen.tap('Emparejar');
  await screen.shows('Falta confirmarlo en el ordenador');
  made.state.confirm(made.state.devices()[0].fingerprint);
  screen.tap('Ya lo he confirmado');
  await screen.shows('1 por revisar');
  return {...made, screen};
}

test('before pairing the phone shows the pairing screen and nothing else', async t => {
  const {open} = await setup(t);
  const screen = await open();
  await screen.shows('Emparejar este móvil');
  assert.doesNotMatch(screen.app.textContent, /por revisar|huerto/);
  assert.deepEqual(screen.labels(), ['Emparejar']);
});

test('a wrong code says so in plain words and keeps nothing', async t => {
  const {open, code, browser, state} = await setup(t);
  const screen = await open();
  await screen.shows('Emparejar este móvil');
  screen.type('code', code.startsWith('A') ? 'BBBB-BBBB' : 'AAAA-AAAA');
  screen.tap('Emparejar');
  await screen.shows('Ese código no sirve');
  assert.doesNotMatch(screen.app.textContent, /[A-Z]{3,}_[A-Z]+|hash|token/);
  assert.equal(browser.stored.size, 0);
  assert.equal(state.devices().length, 0);
});

test('pairing shows the same fingerprint as the computer and waits for it', async t => {
  const {open, code, state, browser} = await setup(t);
  const screen = await open();
  await screen.shows('Emparejar este móvil');
  // Typed by hand: small letters and a dash are fine.
  screen.type('code', `${code.slice(0, 4)}-${code.slice(4)}`.toLowerCase());
  screen.type('name', 'Móvil azul');
  screen.tap('Emparejar');
  await screen.shows('Falta confirmarlo en el ordenador');
  const [device] = state.devices();
  assert.equal(device.name, 'Móvil azul');
  assert.ok(screen.app.textContent.includes(device.fingerprint), screen.app.textContent);
  screen.tap('Ya lo he confirmado');
  await screen.shows('Falta confirmarlo en el ordenador');
  const kept = [...browser.stored.values()].find((value: any) => value?.privateKey) as any;
  assert.equal(kept.privateKey.extractable, false);
});

test('after confirmation the proposal is saved with a signature of this phone, also with the page reopened', async t => {
  const {screen, state, open} = await paired(t);
  screen.tap(HUERTO);
  screen.tap('Guardar');
  screen.tap('Sí, guardar');
  await screen.shows('Guardado');
  const [row] = state.history();
  assert.deepEqual([row.outcome, row.device_id], ['saved', state.devices()[0].id]);
  await (await open()).shows('No queda nada por revisar');
});

test('a session that ended while reading is opened again without asking anything more', async t => {
  const {screen, state, clock} = await paired(t);
  screen.tap(HUERTO);
  screen.tap('Guardar');
  clock.offset = 20 * 60_000;
  screen.tap('Sí, guardar');
  await screen.shows('Guardado');
  assert.equal(state.history().length, 1);
});

test('a phone revoked while a proposal is open saves nothing and says so', async t => {
  const {screen, state, open} = await paired(t);
  screen.tap(HUERTO);
  screen.tap('Guardar');
  state.revoke(state.devices()[0].id);
  screen.tap('Sí, guardar');
  await screen.shows('Este móvil ya no está autorizado');
  assert.doesNotMatch(screen.app.textContent, /Guardado|huerto/);
  assert.deepEqual(state.history(), []);
  const again = await open();
  await again.shows('Este móvil ya no está autorizado');
  again.tap('Emparejar de nuevo');
  await again.shows('Emparejar este móvil');
});
