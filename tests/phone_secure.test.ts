// SC-012: where the page may listen and with which certificate, and what it refuses before opening a
// socket or writing a file. Loopback addresses and throwaway certificates only.
import { under } from './support/clock.ts';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { syncBuiltinESMExports } from 'node:module';
import os, { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { connect } from 'node:tls';
import { fileURLToPath } from 'node:url';
import { phoneCommand, startPairedPhone } from '../src/phone.ts';
import { PhoneState } from '../src/phone_state.ts';
import { send } from './support/phone_client.ts';
import { makeCert, phoneDir } from './support/phone_tls.ts';
import { loopbackAsPrivate } from './support/loopback.ts';

// The pages of these tests listen on this computer only.
const undoLoopback = loopbackAsPrivate();
const root = fileURLToPath(new URL('..', import.meta.url));
const DAY = 86_400_000;

function withCode(dir: string) {
  const state = new PhoneState(dir);
  const code = state.createCode();
  state.close();
  return code;
}

async function start(t: TestContext, dir: string) {
  const server = await startPairedPhone(dir);
  t.after(() => server.close());
  return server;
}

async function refuses(dir: string, detail: RegExp) {
  const before = readdirSync(dir).sort();
  await assert.rejects(startPairedPhone(dir), (error: any) => {
    assert.equal(error.code, 'INVALID_INPUT', String(error.cause ?? error));
    assert.match(error.detail, detail);
    return true;
  });
  assert.deepEqual(readdirSync(dir).sort(), before, 'a refusal created a file');
}

test('every address that is not one private address of the named interface is refused', async t => {
  const cases: Array<[string, RegExp]> = [['0.0.0.0', /every interface/], ['::', /every interface/],
    ['8.8.8.8', /private/], ['192.0.2.10', /private/], ['224.0.0.1', /private/], ['255.255.255.255', /private/],
    ['169.254.1.1', /private/], ['fe80::1', /private/], ['::ffff:10.0.0.1', /private/], ['10.0.0.1,10.0.0.2', /one address/],
    ['computer.example', /one address/], ['10.9.8.7', /does not have/]];
  for (const [address, detail] of cases) {
    const {dir} = phoneDir(t, {address});
    withCode(dir);
    await refuses(dir, detail);
  }
});

test('an address the interface has is required, and loopback is for the tests only', async t => {
  const {dir} = phoneDir(t);
  withCode(dir);
  // As the program is, with nothing of the test.
  undoLoopback();
  await refuses(dir, /loopback/);
  // The tests that follow listen on this computer again.
  loopbackAsPrivate();
  await refuses(phoneDir(t, {interface: 'no-such0'}).dir, /does not have/);
  const vpn = {vpn0: [{address: '10.9.8.7', internal: false}]};
  t.mock.method(os, 'networkInterfaces', () => vpn);
  syncBuiltinESMExports();
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
  await refuses(phoneDir(t, {address: '10.9.8.8', interface: 'vpn0'}).dir, /does not have/);
});

test('client ranges are required, private and never everything', async t => {
  for (const clients of [undefined, [], ['0.0.0.0/0'], ['::/0'], ['0.0.0.0/1'], ['8.8.8.0/24'], ['10.0.0.0/7'],
    ['127.0.0.2'], ['nonsense/8'], '10.0.0.0/8']) {
    const {dir} = phoneDir(t, {clients});
    withCode(dir);
    await refuses(dir, /client range/);
  }
});

test('without a valid certificate and key it does not listen', async t => {
  const fresh = () => {
    const made = phoneDir(t);
    withCode(made.dir);
    return made.dir;
  };
  let dir = fresh();
  await under(() => Date.now() + 31 * DAY, () => refuses(dir, /expired/));
  await under(() => Date.now() - DAY, () => refuses(dir, /not yet valid/));
  chmodSync(join(dir, 'server.key'), 0o640);
  await refuses(dir, /owner only/);
  dir = fresh();
  rmSync(join(dir, 'server.key'));
  await refuses(dir, /key/);
  dir = fresh();
  rmSync(join(dir, 'server.crt'));
  await refuses(dir, /certificate/);
  dir = fresh();
  writeFileSync(join(dir, 'server.crt'), 'not a certificate');
  await refuses(dir, /certificate/);
  dir = fresh();
  makeCert(dir, {san: 'IP:127.0.0.9'});
  await refuses(dir, /does not cover/);
  dir = fresh();
  makeCert(dir, {ca: true});
  await refuses(dir, /authority/);
  dir = fresh();
  makeCert(dir, {name: 'other'});
  writeFileSync(join(dir, 'server.key'), readFileSync(join(dir, 'other.key')), {mode: 0o600});
  await refuses(dir, /does not match/);
});

test('the origin is https, has a host the certificate covers and the configured port', async t => {
  for (const origin of ['http://127.0.0.2:8443', 'https://127.0.0.2:8443/path', 'https://evil.example:8443', 'nonsense',
    'https://127.0.0.2:9000']) {
    const {dir} = phoneDir(t, {port: 8443, origin});
    withCode(dir);
    await refuses(dir, /origin|does not cover/);
  }
});

test('a settings file with unknown entries, or a directory others can read, is refused', async t => {
  await refuses(phoneDir(t, {allow_any: true}).dir, /settings/);
  const {dir} = phoneDir(t);
  withCode(dir);
  chmodSync(dir, 0o750);
  await refuses(dir, /owner only/);
});

test('without a pairing code or an authorized phone it does not listen outside 127.0.0.1', async t => {
  const {dir} = phoneDir(t);
  await refuses(dir, /pair/);
  assert.ok(!existsSync(join(dir, 'phone.sqlite')));
  const state = new PhoneState(dir);
  state.createCode();
  state.close();
  await under(() => Date.now() + 6 * 60_000, () => refuses(dir, /pair/));
  await (await start(t, dir)).close();
});

test('HTTPS with TLS 1.3 only: plain HTTP and TLS 1.2 get nothing', async t => {
  const {dir, pem} = phoneDir(t);
  withCode(dir);
  const server = await start(t, dir);
  assert.equal(server.origin, `https://127.0.0.2:${server.port}`);
  assert.equal((await send(server.origin, pem, '/')).status, 200);
  await assert.rejects(new Promise((resolve, reject) => {
    request({host: '127.0.0.2', port: server.port, path: '/', agent: false}, resolve).on('error', reject).end();
  }));
  await assert.rejects(new Promise((resolve, reject) => {
    const socket = connect({host: '127.0.0.2', port: server.port, ca: pem, maxVersion: 'TLSv1.2'}, () => resolve(socket.end()));
    socket.on('error', reject);
  }));
});

test('it listens on the configured address alone, and only the client ranges reach it', async t => {
  const {dir, pem} = phoneDir(t, {clients: ['127.0.0.3/32']});
  withCode(dir);
  const server = await start(t, dir);
  assert.equal((await send(server.origin, pem, '/', {from: '127.0.0.3'})).status, 200);
  for (const from of ['127.0.0.1', '127.0.0.2', '127.0.0.4']) await assert.rejects(send(server.origin, pem, '/', {from}), from);
  await assert.rejects(send(`https://127.0.0.1:${server.port}`, pem, '/', {from: '127.0.0.3'}), {code: 'ECONNREFUSED'});
});

test('a wrong Host or a foreign origin gets nothing, and the page says it uses invented data', async t => {
  const {dir, pem} = phoneDir(t);
  withCode(dir);
  const {origin} = await start(t, dir);
  assert.equal((await send(origin, pem, '/', {headers: {host: 'evil.example'}})).status, 421);
  assert.equal((await send(origin, pem, '/', {headers: {origin: 'https://evil.example'}})).status, 403);
  const page = (await send(origin, pem, '/')).body;
  assert.match(page, /datos inventados/);
  assert.doesNotMatch(page, /sin cifrado/);
});

test('phone serve --dir says where it listens and what it does not protect', async t => {
  const {dir, pem} = phoneDir(t);
  withCode(dir);
  let out = '';
  const write = process.stdout.write.bind(process.stdout);
  t.mock.method(process.stdout, 'write', (chunk: any, ...rest: any[]) => {
    if (typeof chunk !== 'string') return write(chunk, ...rest);
    out += chunk;
    return true;
  });
  const server = await phoneCommand(['serve', '--dir', dir]);
  t.after(() => server!.close());
  t.mock.restoreAll();
  assert.match(out, /invented data/i);
  assert.match(out, /interface lo/);
  assert.match(out, /does not protect/i);
  assert.match(out, /same user/i);
  assert.ok(out.includes(server!.origin));
  assert.equal((await send(server!.origin, pem, '/')).status, 200);
});

test('the certificate script leaves a server certificate that passes, and destroys the authority key', async t => {
  const tmp = mkdtempSync(join(tmpdir(), 'cortex-phone-cert-'));
  t.after(() => rmSync(tmp, {recursive: true, force: true}));
  const dir = join(tmp, 'phone');
  const script = join(root, 'scripts/phone_certificate.sh');
  const run = spawnSync('sh', [script, dir, '127.0.0.2'], {encoding: 'utf8'});
  assert.equal(run.status, 0, run.stderr);
  assert.deepEqual(readdirSync(dir).sort(), ['authority.crt', 'server.crt', 'server.key']);
  assert.equal(statSync(dir).mode & 0o077, 0);
  assert.equal(statSync(join(dir, 'server.key')).mode & 0o077, 0);
  const verify = spawnSync('openssl', ['verify', '-x509_strict', '-purpose', 'sslserver', '-CAfile',
    join(dir, 'authority.crt'), join(dir, 'server.crt')], {encoding: 'utf8'});
  assert.equal(verify.status, 0, verify.stderr);
  writeFileSync(join(dir, 'phone.json'), JSON.stringify({address: '127.0.0.2', interface: 'lo', port: 0,
    clients: ['127.0.0.2/32'], cert: 'server.crt', key: 'server.key'}));
  withCode(dir);
  const server = await start(t, dir);
  assert.equal((await send(server.origin, readFileSync(join(dir, 'authority.crt'), 'utf8'), '/')).status, 200);
  // It never writes over what is there, and a name gets a name in the certificate.
  assert.notEqual(spawnSync('sh', [script, dir, '127.0.0.2']).status, 0);
  const named = join(tmp, 'named');
  mkdirSync(named, {mode: 0o700});
  assert.equal(spawnSync('sh', [script, named, 'memoria.example.internal'], {encoding: 'utf8'}).status, 0);
  const text = spawnSync('openssl', ['x509', '-in', join(named, 'server.crt'), '-noout', '-ext', 'subjectAltName'],
    {encoding: 'utf8'}).stdout;
  assert.match(text, /DNS:memoria\.example\.internal/);
});
