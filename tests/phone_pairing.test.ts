// SC-012: pairing with a one-time code, confirmation and revocation on the computer, and what an
// unpaired device, a used or expired code, a revoked phone and a foreign page cannot do.
import { setClock } from './support/clock.ts';
import { HANG_MS } from './support/hang.ts';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import { startPairedPhone } from '../src/phone.ts';
import { PhoneState } from '../src/phone_state.ts';
import { newPhone, send, sha } from './support/phone_client.ts';
import { phoneDir } from './support/phone_tls.ts';
import { loopbackAsPrivate } from './support/loopback.ts';

// The pages of these tests listen on this computer only.
loopbackAsPrivate();
const root = fileURLToPath(new URL('..', import.meta.url));
const MINUTE = 60_000, HOUR = 60 * MINUTE, DAY = 24 * HOUR;

async function setup(t: TestContext) {
  const made = phoneDir(t);
  const clock = {offset: 0};
  setClock(t, () => Date.now() + clock.offset);
  const state = new PhoneState(made.dir);
  t.after(() => state.close());
  const code = state.createCode();
  const server = await startPairedPhone(made.dir);
  t.after(() => server.close());
  const phone = () => newPhone(server.origin, made.pem);
  return {...made, state, code, server, clock, phone};
}

// Paired, confirmed on the computer and with a session.
async function authorized(t: TestContext) {
  const made = await setup(t);
  const phone = await made.phone();
  assert.equal((await phone.pair(made.code)).status, 200);
  made.state.confirm(await phone.fingerprint());
  assert.equal((await phone.session()).status, 200);
  return {...made, phone, another: made.phone};
}

test('a code has 8 unambiguous characters, is stored only as a hash and works once', async t => {
  const {dir, state, code, phone} = await setup(t);
  assert.match(code, /^[A-HJ-KM-NP-TV-Z2-9]{8}$/);
  for (const file of readdirSync(dir).filter(name => name.startsWith('phone.sqlite'))) {
    assert.ok(!readFileSync(join(dir, file)).includes(code), file);
    assert.equal(statSync(join(dir, file)).mode & 0o077, 0, file);
  }
  assert.equal((await (await phone()).pair(code)).status, 200);
  const second = await (await phone()).pair(code);
  assert.deepEqual([second.status, second.json.error], [403, 'BAD_CODE']);
  assert.equal(state.devices().length, 1);
});

test('a new code replaces the old one, and a code is dead after 5 minutes', async t => {
  const {state, code, clock, phone} = await setup(t);
  const next = state.createCode();
  assert.equal((await (await phone()).pair(code)).json.error, 'BAD_CODE');
  clock.offset = 5 * MINUTE + 1000;
  assert.equal((await (await phone()).pair(next)).json.error, 'BAD_CODE');
  assert.equal(state.devices().length, 0);
});

test('five wrong codes burn the live code and block pairing for a minute', async t => {
  const {state, code, clock, phone} = await setup(t);
  const wrong = code.startsWith('A') ? 'BBBBBBBB' : 'AAAAAAAA';
  for (let i = 0; i < 5; i++) assert.equal((await (await phone()).pair(wrong)).json.error, 'BAD_CODE', String(i));
  assert.equal((await (await phone()).pair(code)).status, 429);
  const fresh = state.createCode();
  assert.equal((await (await phone()).pair(fresh)).status, 429, 'blocked whatever the code');
  clock.offset = MINUTE + 1000;
  assert.equal((await (await phone()).pair(code)).json.error, 'BAD_CODE', 'the burned code stays dead');
  assert.equal((await (await phone()).pair(fresh)).status, 200);
});

test('two phones racing one code enrol at most one', async t => {
  const {state, code, phone} = await setup(t);
  const phones = await Promise.all([phone(), phone()]);
  const replies = await Promise.all(phones.map(candidate => candidate.pair(code)));
  assert.deepEqual(replies.map(reply => reply.status).sort(), [200, 403]);
  assert.equal(state.devices().length, 1);
});

test('pairing needs proof of the key, an elliptic key of the expected kind and a clean name', async t => {
  const {state, code, phone} = await setup(t);
  const one = await phone(), two = await phone();
  const body = {code, name: 'Móvil', public_key: one.publicKey, signature: await two.sign('pair', code, one.publicKey)};
  assert.equal((await one.send('/api/pair', {body})).status, 400);
  for (const bad of [{...body, public_key: 'AAAA'}, {...body, name: ''}, {...body, name: 'x'.repeat(41)},
    {...body, name: 'a\u202eb', signature: await one.sign('pair', code, one.publicKey)}, {...body, extra: 'x'}]) {
    assert.equal((await one.send('/api/pair', {body: bad})).status, 400, JSON.stringify(bad));
  }
  assert.equal(state.devices().length, 0);
});

test('a paired phone does nothing until the computer confirms its fingerprint', async t => {
  const {state, code, clock, phone} = await setup(t);
  const one = await phone();
  await one.pair(code);
  const [device] = state.devices();
  assert.deepEqual([device.state, device.fingerprint], ['pending', await one.fingerprint()]);
  const early = await one.session();
  assert.deepEqual([early.status, early.json.error], [403, 'PENDING']);
  assert.throws(() => state.confirm('0000 0000 0000'), {code: 'NOT_FOUND'});
  clock.offset = 11 * MINUTE;
  assert.throws(() => state.confirm(device.fingerprint), {code: 'NOT_FOUND'}, 'an unconfirmed phone lapses');
  clock.offset = 0;
  state.confirm(device.fingerprint.toLowerCase().replaceAll(' ', ''));
  assert.equal((await one.session()).status, 200);
});

test('at most five phones', async t => {
  const {state, code, phone} = await setup(t);
  await (await phone()).pair(code);
  for (let i = 1; i < 5; i++) assert.equal((await (await phone()).pair(state.createCode())).status, 200);
  const sixth = await (await phone()).pair(state.createCode());
  assert.deepEqual([sixth.status, sixth.json.error], [409, 'TOO_MANY_DEVICES']);
});

test('the session cookie is __Host-, Secure, HttpOnly and SameSite=Strict', async t => {
  const {phone} = await authorized(t);
  const reply = await phone.session();
  const cookie = String(reply.headers['set-cookie'][0]);
  assert.match(cookie, /^__Host-cortex=[A-Za-z0-9_-]{40,}; /);
  for (const flag of ['Secure', 'HttpOnly', 'SameSite=Strict', 'Path=/']) assert.ok(cookie.includes(flag), flag);
  assert.doesNotMatch(cookie, /Domain=/);
});

test('an unpaired device reads and decides nothing', async t => {
  const {phone, another} = await authorized(t);
  const stranger = await another();
  const forged = {cookie: `__Host-cortex=${'a'.repeat(43)}`};
  const good = await phone.decision('approve');
  for (const headers of [{}, forged] as Record<string, string>[]) {
    for (const [path, body] of [['/api/pending', undefined], ['/api/decide', good], ['/api/demo/next', {}]] as const) {
      const reply = await stranger.send(path, {body, headers});
      assert.deepEqual([reply.status, reply.json.error], [401, 'NO_SESSION'], path);
      assert.doesNotMatch(reply.body, /huerto/);
    }
  }
  assert.equal((await stranger.send('/api/nonce', {body: {device_id: 'unknown'}})).status, 403);
  stranger.id = phone.id;
  const reply = await stranger.session();
  assert.deepEqual([reply.status, reply.json.error], [403, 'BAD_SIGNATURE'], 'another key cannot pass for the phone');
  assert.equal((await phone.pending()).length, 1);
});

test('a decision needs this phone’s signature over this proposal, this text, this action and a fresh nonce', async t => {
  const {phone, another, state, clock} = await authorized(t);
  const good = await phone.decision('approve');
  const other = await another();
  const attempts: Array<[string, () => Promise<object>]> = [
    ['no signature', async () => ({id: good.id, action: good.action, payload_hash: good.payload_hash})],
    ['another key', async () => ({...good, signature: await other.sign('approve', good.id, good.payload_hash, phone.id, good.nonce)})],
    ['signed to discard', async () => {
      const body = await phone.decision('reject');
      return {...body, action: 'approve'};
    }],
    ['other text', async () => ({...(await phone.decision('approve')), payload_hash: await sha('other')})],
    ['other proposal', async () => ({...(await phone.decision('approve')), id: 'demo-9'})],
    ['made-up nonce', async () => ({...good, nonce: 'n', signature: await phone.sign('approve', good.id, good.payload_hash, phone.id, 'n')})],
  ];
  for (const [name, body] of attempts) {
    const reply = await phone.send('/api/decide', {body: await body()});
    assert.ok([400, 403].includes(reply.status), `${name}: ${reply.status} ${reply.body}`);
    assert.equal((await phone.pending()).length, 1, name);
  }
  const stale = await phone.decision('approve');
  clock.offset = 5 * MINUTE + 1000;
  assert.equal((await phone.send('/api/decide', {body: stale})).status, 403);
  assert.equal((await phone.pending()).length, 1);
  assert.deepEqual(state.history(), []);
  clock.offset = 0;
  const once = await phone.decision('approve');
  assert.equal((await phone.send('/api/decide', {body: once})).json.outcome, 'saved');
  const replay = await phone.send('/api/decide', {body: once});
  assert.deepEqual([replay.status, replay.json.error], [403, 'BAD_NONCE']);
});

test('each decision records which device made it, and no text', async t => {
  const {dir, phone, state} = await authorized(t);
  const first = await phone.decision('approve');
  await phone.send('/api/decide', {body: first});
  await phone.send('/api/demo/next', {body: {}});
  await phone.decide('reject');
  const rows = state.history();
  assert.deepEqual(rows.map(row => [row.proposal_id, row.action, row.outcome, row.channel]),
    [['demo-1', 'approve', 'saved', 'phone'], ['demo-2', 'reject', 'discarded', 'phone']]);
  assert.deepEqual([rows[0].device_id, rows[0].device_name, rows[0].payload_hash, rows[0].signature],
    [phone.id, 'Móvil de prueba', first.payload_hash, first.signature]);
  for (const file of readdirSync(dir).filter(name => name.startsWith('phone.sqlite'))) {
    assert.doesNotMatch(readFileSync(join(dir, file), 'utf8'), /huerto|nueces/, file);
  }
});

test('a phone revoked on the computer is refused at its next request, open session and nonce included', async t => {
  const {phone, state, another} = await authorized(t);
  const ready = await phone.decision('approve');
  state.revoke(phone.id);
  const decide = await phone.send('/api/decide', {body: ready});
  assert.deepEqual([decide.status, decide.json.error], [401, 'NO_SESSION']);
  assert.equal((await phone.send('/api/pending')).status, 401);
  assert.equal((await phone.send('/api/demo/next', {body: {}})).status, 401);
  const again = await phone.session();
  assert.deepEqual([again.status, again.json.error], [403, 'REVOKED']);
  assert.throws(() => state.confirm(state.devices()[0].fingerprint), {code: 'NOT_FOUND'}, 'it cannot come back');
  assert.deepEqual(state.history(), []);
  // Pairing again is a new device; the old one stays revoked.
  const next = await another();
  assert.equal((await next.pair(state.createCode())).status, 200);
  assert.deepEqual(state.devices().map(device => device.state), ['revoked', 'pending']);
  assert.throws(() => state.revoke('no-such'), {code: 'NOT_FOUND'});
});

test('sessions end after 15 idle minutes and after 8 hours, and a phone lasts 90 days', async t => {
  const {phone, clock} = await authorized(t);
  clock.offset = 14 * MINUTE;
  assert.equal((await phone.send('/api/pending')).status, 200);
  clock.offset = 30 * MINUTE;
  assert.equal((await phone.send('/api/pending')).status, 401);
  assert.equal((await phone.session()).status, 200);
  for (let at = 40 * MINUTE; at < 8 * HOUR + 30 * MINUTE; at += 10 * MINUTE) {
    clock.offset = at;
    assert.equal((await phone.send('/api/pending')).status, 200, String(at / MINUTE));
  }
  clock.offset = 8 * HOUR + 31 * MINUTE;
  assert.equal((await phone.send('/api/pending')).status, 401);
  clock.offset = 90 * DAY + HOUR;
  const late = await phone.session();
  assert.deepEqual([late.status, late.json.error], [403, 'EXPIRED']);
});

test('a page on another origin, with the victim’s cookie, changes nothing', async t => {
  const {phone, state} = await authorized(t);
  const body = await phone.decision('approve');
  const foreign: Record<string, string>[] = [{origin: 'https://evil.example'}, {origin: 'null'},
    {origin: phone.origin.replace('https', 'http')}, {'sec-fetch-site': 'cross-site'}, {'sec-fetch-site': 'same-site'},
    {'content-type': 'text/plain'}];
  for (const headers of foreign) {
    for (const path of ['/api/decide', '/api/nonce', '/api/session', '/api/pair', '/api/demo/next']) {
      const reply = await phone.send(path, {body, headers});
      assert.ok([403, 415].includes(reply.status), `${path} ${JSON.stringify(headers)}: ${reply.status}`);
      assert.equal(reply.headers['access-control-allow-origin'], undefined);
    }
  }
  assert.equal((await phone.pending()).length, 1);
  assert.deepEqual(state.history(), []);
  // And a copied cookie alone reads, but decides nothing: the declared limit.
  assert.equal((await send(phone.origin, phone.ca, '/api/pending', {headers: {cookie: phone.cookie}})).status, 200);
});

test('failed authentications and floods are limited per address', async t => {
  const {phone, another, clock} = await authorized(t);
  const stranger = await another();
  stranger.id = 'unknown';
  for (let i = 0; i < 10; i++) assert.equal((await stranger.nonce()).status, 403, String(i));
  assert.equal((await stranger.nonce()).status, 429);
  assert.equal((await phone.nonce()).status, 429, 'the same address is held back');
  clock.offset = 5 * MINUTE + 1000;
  assert.equal((await phone.nonce()).status, 200);
  clock.offset = 10 * MINUTE;
  let limited = 0;
  for (let i = 0; i < 125; i++) if ((await phone.send('/')).status === 429) limited++;
  assert.equal(limited, 5);
  assert.equal((await phone.send('/', {from: '127.0.0.3'})).status, 200);
});

test('a session cookie this computer never issued counts as a failed authentication', async t => {
  const {phone, another, clock} = await authorized(t);
  const stranger = await another();
  const forged = {cookie: `__Host-cortex=${'a'.repeat(43)}`};
  // No cookie is no attempt: a page asks before it has a session.
  for (let i = 0; i < 12; i++) assert.equal((await stranger.send('/api/pending', {headers: {}})).status, 401, String(i));
  for (let i = 0; i < 9; i++) assert.equal((await stranger.send('/api/pending', {headers: forged})).status, 401, String(i));
  // A real session that ended is not forged: with nine failures counted, it does not make the tenth.
  clock.offset = 16 * MINUTE;
  assert.equal((await phone.session()).status, 200);
  clock.offset = 32 * MINUTE;
  for (let i = 0; i < 9; i++) assert.equal((await stranger.send('/api/pending', {headers: forged})).status, 401, String(i));
  assert.equal((await phone.send('/api/pending')).status, 401, 'idle session');
  assert.equal((await phone.session()).status, 200);
  assert.equal((await stranger.send('/api/demo/next', {body: {}, headers: forged})).status, 401, 'the tenth');
  for (const [path, body] of [['/api/pending', undefined], ['/api/demo/next', {}]] as const) {
    const reply = await stranger.send(path, {body, headers: forged});
    assert.deepEqual([reply.status, reply.json.error], [429, 'TOO_MANY'], path);
  }
  assert.equal((await phone.nonce()).status, 429, 'the same address is held back');
});

test('the computer side from the command line: pair, devices, confirm, history, revoke', async t => {
  const {dir, root: tmp, pem} = phoneDir(t);
  const cli = (...args: string[]) => spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning',
    '--experimental-strip-types', join(root, 'src/cli.ts'), 'phone', ...args],
  {cwd: tmp, env: {...process.env, HOME: tmp}, encoding: 'utf8', timeout: HANG_MS});
  const paired = cli('pair', '--dir', dir);
  assert.equal(paired.status, 0, paired.stderr);
  const [code] = /\b[A-Z2-9]{8}\b/.exec(paired.stdout)!;
  const server = await startPairedPhone(dir);
  t.after(() => server.close());
  const phone = await newPhone(server.origin, pem);
  assert.equal((await phone.pair(code, 'Móvil azul')).status, 200);
  const print = await phone.fingerprint();
  assert.match(cli('devices', '--dir', dir).stdout, new RegExp(`pending.*${print}.*Móvil azul`));
  const confirmed = cli('confirm', '--dir', dir, ...print.split(' '));
  assert.equal(confirmed.status, 0, confirmed.stderr);
  assert.equal((await phone.session()).status, 200);
  await phone.decide('approve');
  assert.match(cli('history', '--dir', dir).stdout, /approve.*saved.*Móvil azul/);
  assert.equal(cli('revoke', '--dir', dir, phone.id).status, 0);
  assert.equal((await phone.send('/api/pending')).status, 401);
  assert.match(cli('devices', '--dir', dir).stdout, /revoked/);
  for (const args of [['confirm', '--dir', dir], ['revoke', '--dir', dir], ['pair'], ['devices', '--dir', dir, 'x']]) {
    assert.equal(cli(...args).status, 2, args.join(' '));
  }
  const unknown = cli('revoke', '--dir', dir, 'no-such');
  assert.deepEqual([unknown.status, JSON.parse(unknown.stderr).error], [1, 'NOT_FOUND']);
  const refused = cli('serve', '--dir', dir);
  assert.deepEqual([refused.status, JSON.parse(refused.stderr).error], [1, 'INVALID_INPUT'], 'the CLI refuses loopback');
});

test('nothing outside the phone directory is written, and the phone code opens no memory', async t => {
  const {root: tmp} = await authorized(t);
  assert.deepEqual(readdirSync(tmp), ['phone']);
  for (const file of ['phone.ts', 'phone_state.ts']) {
    const source = readFileSync(join(root, 'src', file), 'utf8');
    assert.doesNotMatch(source, /(store|proposal_store|identity|mcp\w*|batch|restore_lock)\.ts/, file);
  }
});
