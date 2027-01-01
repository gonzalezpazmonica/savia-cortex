// SC-012: protections of the paired page that the other files would not miss if they were removed:
// limits on connections and requests, what a nonce and a session are tied to, what is written before
// a decision applies, and what is refused before listening.
import { until } from './support/hang.ts';
import assert from 'node:assert/strict';
import { renameSync, symlinkSync } from 'node:fs';
import { connect, type Socket } from 'node:net';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { startPairedPhone } from '../src/phone.ts';
import { PhoneState } from '../src/phone_state.ts';
import { newPhone, send } from './support/phone_client.ts';
import { makeCert, phoneDir } from './support/phone_tls.ts';
import { loopbackAsPrivate } from './support/loopback.ts';

// The pages of these tests listen on this computer only.
loopbackAsPrivate();
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
// A server that starts when it should not is closed, so the test fails instead of hanging.
const refusal = (dir: string) => startPairedPhone(dir).then(server => server.close());

async function setup(t: TestContext, config: Record<string, unknown> = {}) {
  const made = phoneDir(t, config);
  const state = new PhoneState(made.dir);
  t.after(() => state.close());
  const code = state.createCode();
  const server = await startPairedPhone(made.dir);
  t.after(() => server.close());
  // Paired, confirmed on the computer and with a session.
  const authorized = async (pairingCode = state.createCode()) => {
    const phone = await newPhone(server.origin, made.pem);
    assert.equal((await phone.pair(pairingCode)).status, 200);
    state.confirm(await phone.fingerprint());
    assert.equal((await phone.session()).status, 200);
    return phone;
  };
  return {...made, state, code, server, authorized};
}

// TCP connections that say nothing, from the given addresses, and how many the server dropped.
async function hold(t: TestContext, port: number, from: string[], expected: number) {
  const sockets: Socket[] = [];
  t.after(() => sockets.forEach(socket => socket.destroy()));
  let dropped = 0;
  for (const localAddress of from) {
    const socket = connect({host: '127.0.0.2', port, localAddress});
    sockets.push(socket);
    socket.on('error', () => {});
    socket.once('close', () => { dropped++; });
    await new Promise<void>(resolve => { socket.once('connect', resolve); socket.once('close', () => resolve()); });
  }
  // The handshake limit of the server is 10 s: nothing else closes these before that.
  await until(() => dropped >= expected, `${expected} dropped connections`);
  await sleep(200);
  const seen = dropped;
  // The ones the server kept are let go here: its close, which runs first of the two, waits for them.
  sockets.forEach(socket => socket.destroy());
  return seen;
}

test('one address holds at most 8 connections', async t => {
  const {server} = await setup(t);
  assert.equal(await hold(t, server.port, Array(10).fill('127.0.0.2'), 2), 2);
});

test('all addresses together hold at most 32 connections', async t => {
  const {server} = await setup(t, {clients: ['127.0.0.0/24']});
  const from = [2, 3, 4, 5, 6].flatMap(last => Array<string>(7).fill(`127.0.0.${last}`));
  assert.equal(await hold(t, server.port, from, 3), 3);
});

test('requests with a wrong Host count towards the 120 a minute of their address', async t => {
  const {server, pem} = await setup(t);
  const wrong = {headers: {host: 'evil.example'}};
  for (let i = 0; i < 120; i++) assert.equal((await send(server.origin, pem, '/', wrong)).status, 421, String(i));
  assert.equal((await send(server.origin, pem, '/', wrong)).status, 429);
  assert.equal((await send(server.origin, pem, '/')).status, 429);
});

test('a nonce serves only the phone it was given to', async t => {
  const {code, authorized} = await setup(t);
  const one = await authorized(code), two = await authorized();
  const {nonce} = (await one.nonce()).json;
  const taken = await two.send('/api/session',
    {body: {device_id: two.id, nonce, signature: await two.sign('session', two.id, nonce)}});
  assert.deepEqual([taken.status, taken.json.error], [403, 'BAD_NONCE']);
  const good = await two.decision('approve');
  const borrowed = (await one.nonce()).json.nonce;
  const decided = await two.send('/api/decide', {body: {...good, nonce: borrowed,
    signature: await two.sign('approve', good.id, good.payload_hash, two.id, borrowed)}});
  assert.deepEqual([decided.status, decided.json.error], [403, 'BAD_NONCE']);
});

test('a new session of a phone ends its previous one, and no other phone’s', async t => {
  const {code, authorized} = await setup(t);
  const one = await authorized(code), two = await authorized();
  const old = one.cookie;
  assert.equal((await one.session()).status, 200);
  assert.equal((await one.send('/api/pending', {headers: {cookie: old}})).status, 401);
  assert.equal((await one.send('/api/pending')).status, 200);
  assert.equal((await two.send('/api/pending')).status, 200);
});

test('a decision that cannot be written in the history is not applied', async t => {
  const {dir, code, authorized} = await setup(t);
  const phone = await authorized(code);
  const db = new DatabaseSync(join(dir, 'phone.sqlite'));
  db.exec(`CREATE TRIGGER full BEFORE INSERT ON decisions BEGIN SELECT RAISE(ABORT, 'full'); END`);
  db.close();
  const body = await phone.decision('approve');
  await assert.rejects(phone.send('/api/decide', {body}), {code: 'ECONNRESET'});
  assert.equal((await phone.pending()).length, 1);
});

test('an origin with another address is refused, even if the certificate covers it', async t => {
  const {dir} = phoneDir(t, {port: 8443, origin: 'https://127.0.0.9:8443'});
  makeCert(dir, {san: 'IP:127.0.0.2,IP:127.0.0.9'});
  new PhoneState(dir).close();
  await assert.rejects(refusal(dir), {code: 'INVALID_INPUT', detail: /another address/});
});

test('a phone directory or a key file that is a link is refused', async t => {
  const {dir, root} = phoneDir(t);
  const state = new PhoneState(dir);
  state.createCode();
  state.close();
  const link = join(root, 'link');
  symlinkSync(dir, link);
  await assert.rejects(refusal(link), {code: 'INVALID_INPUT', detail: /owner only/});
  assert.throws(() => new PhoneState(link), {code: 'INVALID_INPUT'});
  renameSync(join(dir, 'server.key'), join(root, 'elsewhere.key'));
  symlinkSync(join(root, 'elsewhere.key'), join(dir, 'server.key'));
  await assert.rejects(refusal(dir), {code: 'INVALID_INPUT', detail: /owner only/});
});

test('the history keeps the last 1,000 decisions', t => {
  const {dir} = phoneDir(t);
  const state = new PhoneState(dir);
  t.after(() => state.close());
  const row = (number: number) => ({proposal_id: `p-${number}`, payload_hash: 'h', action: 'approve', channel: 'phone',
    device_id: 'd', device_name: 'n', at: number, signature: 's', outcome: 'saved'});
  const db = new DatabaseSync(join(dir, 'phone.sqlite'));
  const insert = db.prepare('INSERT INTO decisions VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)');
  db.exec('BEGIN');
  for (let i = 1; i <= 999; i++) insert.run(...Object.values(row(i)));
  db.exec('COMMIT');
  db.close();
  state.record(row(1000));
  assert.equal(state.history().length, 1000);
  state.record(row(1001));
  const kept = state.history().map(found => found.proposal_id);
  assert.deepEqual([kept.length, kept[0], kept.at(-1)], [1000, 'p-2', 'p-1001']);
});
