// SC-012 first demo slice: what `cortex phone serve` refuses and what it serves. Invented data,
// loopback only.
import { HANG_MS } from './support/hang.ts';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { request } from 'node:http';
import { connect } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import { checkListenAddress, startPhone } from '../src/phone.ts';
import { checkProposal } from '../src/proposal_store.ts';

const root = fileURLToPath(new URL('..', import.meta.url));
const cliPath = join(root, 'src/cli.ts');
const NODE_FLAGS = ['--disable-warning=ExperimentalWarning', '--experimental-strip-types'];

type Reply = {status: number; headers: Record<string, unknown>; body: string};

function send(port: number, path: string, options: {method?: string; headers?: Record<string, string>; body?: string} = {}) {
  return new Promise<Reply>((resolve, reject) => {
    const req = request({host: '127.0.0.1', port, path, method: options.method ?? 'GET',
      headers: {host: `127.0.0.1:${port}`, ...options.headers}, agent: false}, res => {
      const chunks: Buffer[] = [];
      res.on('data', chunk => chunks.push(chunk));
      res.on('end', () => resolve({status: res.statusCode!, headers: res.headers, body: Buffer.concat(chunks).toString('utf8')}));
    });
    req.on('error', reject);
    req.end(options.body);
  });
}

function raw(port: number, text: string) {
  return new Promise<string>((resolve, reject) => {
    const socket = connect(port, '127.0.0.1', () => socket.write(text));
    let got = '';
    socket.on('data', chunk => { got += chunk; });
    socket.on('close', () => resolve(got));
    socket.on('error', reject);
    socket.setTimeout(HANG_MS, () => socket.destroy());
  });
}

async function start(t: TestContext) {
  const server = await startPhone({port: 0});
  t.after(() => server.close());
  return server;
}

const post = (port: number, path: string, body: unknown, headers: Record<string, string> = {}) =>
  send(port, path, {method: 'POST', body: typeof body === 'string' ? body : JSON.stringify(body),
    headers: {origin: `http://127.0.0.1:${port}`, 'content-type': 'application/json', ...headers}});

const pending = async (port: number) => JSON.parse((await send(port, '/api/pending')).body).pending;
const sha = async (text: string) => Buffer.from(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))).toString('hex');
const decision = async (port: number, action: 'approve' | 'reject') => {
  const [item] = await pending(port);
  return {id: item.id as string, action, payload_hash: await sha(item.payload)};
};

test('only 127.0.0.1 is accepted: every wildcard is refused, any other address needs TLS and pairing', () => {
  assert.equal(checkListenAddress('127.0.0.1'), '127.0.0.1');
  for (const address of ['0.0.0.0', '::', '[::]', '0', '::0', '0:0:0:0:0:0:0:0', '::ffff:0.0.0.0', '0.0.0.00', '']) {
    assert.throws(() => checkListenAddress(address), {code: 'INVALID_INPUT', detail: /every interface/}, address);
  }
  for (const address of ['192.0.2.10', '198.51.100.7', '2001:db8::1', '::1', '127.0.0.2', 'localhost', '127.1', ' 127.0.0.1']) {
    assert.throws(() => checkListenAddress(address), {code: 'INVALID_INPUT', detail: /TLS and pairing/}, address);
  }
});

test('a refused address opens no port and creates no file', t => {
  const dir = mkdtempSync(join(tmpdir(), 'cortex-phone-refuse-'));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  for (const address of ['0.0.0.0', '::', '192.0.2.10']) {
    const run = spawnSync(process.execPath, [...NODE_FLAGS, cliPath, 'phone', 'serve', '--address', address, '--port', '0'],
      {cwd: dir, env: {...process.env, HOME: dir}, encoding: 'utf8', timeout: HANG_MS});
    assert.equal(run.status, 1, `${address}: ${run.stderr}`);
    assert.equal(run.stdout, '');
    assert.equal(JSON.parse(run.stderr).error, 'INVALID_INPUT');
    assert.deepEqual(readdirSync(dir), []);
  }
});

test('phone serve takes no scope file or database, and other shapes print usage', () => {
  for (const args of [['phone'], ['phone', 'pair'], ['phone', 'serve', 'scope.json', 'memory.sqlite'],
    ['phone', 'serve', '--port'], ['phone', 'serve', '--port', '70000'], ['phone', 'serve', '--port', '1', '--port', '2'],
    ['phone', 'serve', '--host', '127.0.0.1']]) {
    const run = spawnSync(process.execPath, [...NODE_FLAGS, cliPath, ...args], {encoding: 'utf8', timeout: HANG_MS});
    assert.equal(run.status, 2, JSON.stringify(args));
    assert.match(run.stderr, /^Usage: cortex phone serve /);
  }
});

test('the phone module can reach no database', () => {
  const importsOf = (file: string) => [...readFileSync(join(root, 'src', file), 'utf8')
    .matchAll(/(?:from\s+|import\s*\(\s*)'([^']+)'/g)].map(m => m[1]).sort();
  // The only database of the page is the one of paired phones, in phone_state.ts: no memory store.
  assert.deepEqual(importsOf('phone.ts'), ['./errors.ts', './phone_state.ts', 'node:crypto', 'node:fs', 'node:http',
    'node:https', 'node:net', 'node:os', 'node:path']);
  assert.deepEqual(importsOf('phone_state.ts'), ['./errors.ts', 'node:crypto', 'node:fs', 'node:path', 'node:sqlite']);
});

test('off by default: nothing else in src opens a socket, and the CLI loads the server only for phone serve', () => {
  for (const file of readdirSync(join(root, 'src')).filter(name => name.endsWith('.ts') && name !== 'phone.ts')) {
    let source = readFileSync(join(root, 'src', file), 'utf8');
    // SC-022: it asks the model of the person and listens to nothing. Only these two lines are let through.
    if (file === 'model_client.ts') source = source.replace(/^import \{ Agent as Https?Agent, request as https?Request \} from 'node:https?';$/gm, '');
    assert.doesNotMatch(source, /node:(http|https|net|dgram|tls|http2)\b|\.listen\(/, file);
    assert.doesNotMatch(source, /^import[^\n]*'\.\/phone\.ts'/m, file);
  }
});

test('cortex phone serve listens on loopback, says it is a demo, and closes on SIGINT', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'cortex-phone-serve-'));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  const child = spawn(process.execPath, [...NODE_FLAGS, cliPath, 'phone', 'serve', '--port', '0'],
    {cwd: dir, env: {...process.env, HOME: dir}, stdio: ['ignore', 'pipe', 'pipe']});
  t.after(() => child.kill('SIGKILL'));
  let out = '';
  child.stdout.setEncoding('utf8');
  while (!/Ctrl\+C/.test(out)) out += (await once(child.stdout, 'data'))[0];
  assert.match(out, /invented data/i);
  assert.match(out, /no TLS and no pairing/i);
  const port = Number(/http:\/\/127\.0\.0\.1:(\d+)/.exec(out)![1]);
  assert.equal((await send(port, '/')).status, 200);
  child.kill('SIGINT');
  const [code] = await once(child, 'exit');
  assert.equal(code, 0);
  assert.deepEqual(readdirSync(dir), []);
  await assert.rejects(send(port, '/'), {code: 'ECONNREFUSED'});
});

test('a port already in use is a typed error', async t => {
  const server = await start(t);
  await assert.rejects(startPhone({port: server.port}), {code: 'UNAVAILABLE', detail: /port/});
});

test('the page and its resources are served with a strict policy and nothing from outside', async t => {
  const {port} = await start(t);
  const types: Record<string, RegExp> = {'/': /text\/html/, '/app.js': /javascript/, '/style.css': /text\/css/,
    '/manifest.webmanifest': /manifest\+json/, '/icon.svg': /image\/svg/, '/api/pending': /application\/json/};
  for (const [path, type] of Object.entries(types)) {
    const reply = await send(port, path);
    assert.equal(reply.status, 200, path);
    assert.match(String(reply.headers['content-type']), type, path);
    assert.match(String(reply.headers['content-security-policy']), /default-src 'self'; frame-ancestors 'none'/);
    assert.doesNotMatch(String(reply.headers['content-security-policy']), /unsafe/);
    assert.equal(reply.headers['cache-control'], 'no-store');
    assert.equal(reply.headers['referrer-policy'], 'no-referrer');
    assert.equal(reply.headers['x-content-type-options'], 'nosniff');
    assert.equal(reply.headers['access-control-allow-origin'], undefined);
    assert.equal(reply.headers['set-cookie'], undefined);
    if (path !== '/icon.svg') assert.doesNotMatch(reply.body, /https?:\/\//, path);
  }
  const html = (await send(port, '/')).body;
  assert.doesNotMatch(html, /<script(?![^>]*\bsrc=)/);
  assert.doesNotMatch(html, /\sstyle=|<style/);
  assert.match(html, /datos inventados/);
  assert.match(html, /sin cifrado ni emparejamiento/);
  assert.match(html, /<html lang="es">/);
  assert.equal(JSON.parse((await send(port, '/manifest.webmanifest')).body).name, 'Memoria');
});

test('only listed paths and methods exist', async t => {
  const {port} = await start(t);
  for (const path of ['/index.html', '/../phone.ts', '/%2e%2e/cli.ts', '/api', '/api/pending/', '/?x=1', '/constructor', '/__proto__']) {
    assert.equal((await send(port, path)).status, 404, path);
  }
  for (const method of ['PUT', 'DELETE', 'OPTIONS', 'PATCH']) {
    assert.equal((await send(port, '/api/pending', {method, headers: {origin: `http://127.0.0.1:${port}`}})).status, 405, method);
  }
  assert.equal((await send(port, '/api/decide')).status, 405);
});

test('a wrong, missing or repeated Host gets nothing', async t => {
  const {port} = await start(t);
  for (const host of [`localhost:${port}`, `evil.example:${port}`, '127.0.0.1', `127.0.0.1:${port + 1}`, `127.0.0.1.:${port}`]) {
    for (const path of ['/', '/api/pending']) {
      const reply = await send(port, path, {headers: {host}});
      assert.equal(reply.status, 421, `${host} ${path}`);
      assert.equal(reply.body, '');
    }
  }
  const bare = await raw(port, 'GET /api/pending HTTP/1.0\r\n\r\n');
  assert.match(bare, /^HTTP\/1\.1 421 /);
  const twice = await raw(port, `GET /api/pending HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nHost: evil.example\r\nConnection: close\r\n\r\n`);
  assert.doesNotMatch(twice, /pending|huerto/);
});

test('a foreign origin neither reads nor writes', async t => {
  const {port} = await start(t);
  const body = await decision(port, 'approve');
  for (const origin of ['http://evil.example', 'null', `http://localhost:${port}`, `https://127.0.0.1:${port}`]) {
    assert.equal((await post(port, '/api/decide', body, {origin})).status, 403, origin);
    assert.equal((await send(port, '/api/pending', {headers: {origin}})).status, 403, origin);
  }
  const noOrigin = await send(port, '/api/decide', {method: 'POST', body: JSON.stringify(body),
    headers: {'content-type': 'application/json'}});
  assert.equal(noOrigin.status, 403);
  for (const site of ['cross-site', 'same-site']) {
    assert.equal((await send(port, '/api/pending', {headers: {'sec-fetch-site': site}})).status, 403, site);
    assert.equal((await post(port, '/api/decide', body, {'sec-fetch-site': site})).status, 403, site);
  }
  assert.equal((await pending(port)).length, 1);
});

test('writes need JSON of the exact shape and a small body', async t => {
  const {port} = await start(t);
  const body = await decision(port, 'approve');
  assert.equal((await post(port, '/api/decide', body, {'content-type': 'text/plain'})).status, 415);
  for (const bad of ['{', '[]', 'null', JSON.stringify({...body, extra: 1}), JSON.stringify({id: body.id, action: 'approve'}),
    JSON.stringify({...body, action: 'edit'})]) {
    assert.equal((await post(port, '/api/decide', bad)).status, 400, bad);
  }
  assert.equal((await post(port, '/api/decide', 'x'.repeat(5000))).status, 413);
  assert.equal((await pending(port)).length, 1);
});

test('the payload sent is the string SC-008 hashes, with a claimed source and an expiry', async t => {
  const {port} = await start(t);
  const [item] = await pending(port);
  const data = JSON.parse(item.payload);
  const canonical = checkProposal('observe', {text: data.text, provenance: data.provenance,
    expected_version: 0, idempotency_key: 'k'}).payload;
  assert.equal(item.payload, JSON.stringify(canonical));
  assert.equal(data.text, 'La reunión del huerto pasa a los jueves a las 18:00');
  assert.ok(Date.parse(item.expires_at) > Date.now());
});

test('a decision applies once, only to what was shown, and never turns into the opposite one', async t => {
  const {port} = await start(t);
  const body = await decision(port, 'approve');
  const changed = await post(port, '/api/decide', {...body, payload_hash: await sha('other')});
  assert.equal(changed.status, 409);
  assert.equal(JSON.parse(changed.body).error, 'CHANGED');
  assert.equal((await post(port, '/api/decide', {...body, id: 'nope'})).status, 404);
  assert.equal((await pending(port)).length, 1);
  for (let i = 0; i < 2; i++) {
    const saved = await post(port, '/api/decide', body);
    assert.deepEqual([saved.status, JSON.parse(saved.body).outcome], [200, 'saved']);
  }
  const reversed = await post(port, '/api/decide', {...body, action: 'reject'});
  assert.equal(reversed.status, 409);
  assert.equal(JSON.parse(reversed.body).error, 'NOT_PENDING');
  assert.deepEqual(await pending(port), []);
});

test('another invented proposal is offered only when nothing is pending', async t => {
  const {port} = await start(t);
  assert.equal((await post(port, '/api/demo/next', {})).status, 409);
  await post(port, '/api/decide', await decision(port, 'approve'));
  assert.equal((await post(port, '/api/demo/next', {}, {origin: 'http://evil.example'})).status, 403);
  assert.equal((await post(port, '/api/demo/next', {})).status, 200);
  const [second] = await pending(port);
  assert.equal(JSON.parse(second.payload).text, 'Ana es alérgica a las nueces');
  await post(port, '/api/decide', await decision(port, 'reject'));
  await post(port, '/api/demo/next', {});
  assert.match((await pending(port))[0].payload, /huerto/);
});

test('every start begins again: nothing is kept between runs', async t => {
  const first = await start(t);
  await post(first.port, '/api/decide', await decision(first.port, 'approve'));
  const second = await start(t);
  assert.equal((await pending(second.port)).length, 1);
});
