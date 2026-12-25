// SC-012, demo slices: the phone page with invented proposals, held in memory. It imports no memory
// store, so no memory database is opened or created. Two ways to run it:
//  - plain: HTTP on 127.0.0.1 only, no pairing, for a cable or this computer;
//  - `--dir`: HTTPS on one private address, for phones paired with a one-time code, confirmed and
//    revocable on the computer, each decision signed by the phone's key (src/phone_state.ts).
import { createHash, createPrivateKey, createPublicKey, randomBytes, verify, X509Certificate } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { createServer as createSecureServer } from 'node:https';
import { BlockList, isIP, type Socket } from 'node:net';
import { networkInterfaces } from 'node:os';
import { join, resolve } from 'node:path';
import { CortexError } from './errors.ts';
import { fingerprintOf, normalizeCode, PhoneState, requireOwnerOnly, type Device } from './phone_state.ts';

export const DEFAULT_PHONE_PORT = 8765;
const LOOPBACK = '127.0.0.1';
const MAX_BODY_BYTES = 4096;
const SECOND = 1000, MINUTE = 60_000, DAY_MS = 86_400_000;
const NONCE_LIFE = 5 * MINUTE, SESSION_IDLE = 15 * MINUTE, SESSION_HARD = 8 * 60 * MINUTE;
const MAX_REQUESTS_PER_MINUTE = 120, MAX_FAILED_AUTH = 10, FAILED_WINDOW = 5 * MINUTE;
const MAX_CONNECTIONS = 32, MAX_CONNECTIONS_PER_ADDRESS = 8;
const COOKIE = '__Host-cortex';

const invalid = (detail: string, cause?: unknown) => new CortexError('INVALID_INPUT', detail, cause);
// Every way of writing «all interfaces»: nothing but zeros, and the IPv4-mapped form of it.
const isWildcard = (address: string) => /^[0.:]*$/.test(address.replace(/^\[|\]$/g, '').replace(/^::ffff:(?=\d)/i, ''));
const EVERY_INTERFACE = 'refusing to listen on every interface (0.0.0.0, ::)';

// Without a phone directory there is no TLS and no pairing, so only 127.0.0.1.
export function checkListenAddress(address: string): string {
  if (address === LOOPBACK) return address;
  if (isWildcard(address)) throw invalid(EVERY_INTERFACE);
  throw invalid(`only ${LOOPBACK} is allowed: any other address needs TLS and pairing (phone serve --dir)`);
}

type Settings = {address: string; interface: string; port: number; origin?: string; clients: string[]; cert: string; key: string};
type Interfaces = Record<string, Array<{address: string; internal: boolean}> | undefined>;
export type PairedOptions = {now?: () => number; loopbackForTests?: boolean; interfaces?: () => Interfaces};

type Block = [string, number, 'ipv4' | 'ipv6'];
const PRIVATE: Block[] = [['10.0.0.0', 8, 'ipv4'], ['172.16.0.0', 12, 'ipv4'], ['192.168.0.0', 16, 'ipv4'],
  ['100.64.0.0', 10, 'ipv4'], ['fc00::', 7, 'ipv6']];
const LOOPBACK_BLOCK: Block = ['127.0.0.0', 8, 'ipv4'];

function listOf(blocks: Block[]) {
  const list = new BlockList();
  for (const [address, prefix, family] of blocks) list.addSubnet(address, prefix, family);
  return list;
}
const familyOf = (address: string) => isIP(address) === 6 ? 'ipv6' as const : 'ipv4' as const;
// The block that holds the whole of address/prefix, if any.
const blockFor = (blocks: Block[], address: string, prefix: number) => isIP(address) === 0 || /^::ffff:/i.test(address) ? undefined :
  blocks.find(block => block[2] === familyOf(address) && prefix >= block[1] && listOf([block]).check(address, block[2]));

function readSettings(dir: string): Settings {
  requireOwnerOnly(dir, 'the phone directory');
  let data: any;
  try { data = JSON.parse(readFileSync(join(dir, 'phone.json'), 'utf8')); } catch (error) {
    throw invalid('cannot read the settings file phone.json', error);
  }
  const known = ['address', 'interface', 'port', 'origin', 'clients', 'cert', 'key'];
  if (!data || typeof data !== 'object' || Object.keys(data).some(name => !known.includes(name)) ||
      ['address', 'interface', 'cert', 'key'].some(name => typeof data[name] !== 'string') ||
      !Number.isInteger(data.port) || data.port < 0 || data.port > 65535 ||
      (data.origin !== undefined && typeof data.origin !== 'string')) {
    throw invalid(`settings in phone.json must be: ${known.join(', ')} (origin is optional)`);
  }
  return data;
}

function checkAddress(settings: Settings, options: PairedOptions) {
  const {address} = settings;
  if (isWildcard(address)) throw invalid(EVERY_INTERFACE);
  if (isIP(address) === 0) throw invalid('address must be one address, written in full');
  const loopback = !!blockFor([LOOPBACK_BLOCK], address, 32);
  if (loopback && !options.loopbackForTests) throw invalid('a loopback address is accepted by the tests only');
  if (!loopback && !blockFor(PRIVATE, address, isIP(address) === 4 ? 32 : 128)) {
    throw invalid('address must be a private address, such as the one the VPN gives this computer');
  }
  const entries = (options.interfaces ?? (networkInterfaces as () => Interfaces))()[settings.interface] ?? [];
  const same = listOf([]);
  same.addAddress(address, familyOf(address));
  // A loopback interface lists 127.0.0.1 but answers for all of 127.0.0.0/8.
  if (!entries.some(entry => (loopback && entry.internal) ||
      (isIP(entry.address) === isIP(address) && same.check(entry.address, familyOf(entry.address))))) {
    throw invalid('the named interface does not have that address');
  }
}

function checkClients(settings: Settings, options: PairedOptions): BlockList {
  const allowed = options.loopbackForTests ? [...PRIVATE, LOOPBACK_BLOCK] : PRIVATE;
  const list = new BlockList();
  const ranges: unknown = settings.clients;
  const good = Array.isArray(ranges) && ranges.length > 0 && ranges.every(range => {
    const match = typeof range === 'string' ? /^([0-9a-fA-F.:]+)\/(\d{1,3})$/.exec(range) : null;
    if (!match || Number(match[2]) > (isIP(match[1]) === 4 ? 32 : 128) || !blockFor(allowed, match[1], Number(match[2]))) return false;
    list.addSubnet(match[1], Number(match[2]), familyOf(match[1]));
    return true;
  });
  if (!good) throw invalid('client range missing or not allowed: list private ranges like 10.8.0.0/24, never everything');
  return list;
}

function checkTls(dir: string, settings: Settings, now: number) {
  let cert: Buffer, x509: X509Certificate;
  try {
    cert = readFileSync(resolve(dir, settings.cert));
    x509 = new X509Certificate(cert);
  } catch (error) { throw invalid('cannot read the certificate', error); }
  if (now < Date.parse(x509.validFrom)) throw invalid('the certificate is not yet valid');
  if (now > Date.parse(x509.validTo)) throw invalid('the certificate has expired');
  if (x509.ca) throw invalid('that certificate is an authority: give a server certificate (CA:FALSE)');
  const keyPath = resolve(dir, settings.key);
  requireOwnerOnly(keyPath, 'the key file');
  let key: Buffer, matches: boolean;
  try {
    key = readFileSync(keyPath);
    matches = x509.checkPrivateKey(createPrivateKey(key));
  } catch (error) { throw invalid('cannot read the key', error); }
  if (!matches) throw invalid('the key does not match the certificate');
  return {cert, key, x509};
}

// The origin the phone will open. Without one in the settings it is the address itself.
function originFor(settings: Settings, port: number) {
  const host = isIP(settings.address) === 6 ? `[${settings.address}]` : settings.address;
  const text = settings.origin ?? new URL(`https://${host}:${port}`).origin;
  let url: URL;
  try { url = new URL(text); } catch { throw invalid('origin is not a valid https origin'); }
  if (url.protocol !== 'https:' || url.origin !== text || (settings.origin !== undefined && Number(url.port || 443) !== port)) {
    throw invalid('origin must be exactly https://<name or address>:<port>, with the configured port');
  }
  return url;
}

function checkCovered(x509: X509Certificate, url: URL, address: string) {
  const host = url.hostname.replace(/^\[|\]$/g, '');
  const covered = isIP(host) ? x509.checkIP(host) : x509.checkHost(host, {subject: 'never'});
  if (!covered) throw invalid('the certificate does not cover the host of the origin');
  if (isIP(host) && host !== address) throw invalid('the origin names another address');
}

type Example = {text: string; source: string};
const EXAMPLES: Example[] = [
  {text: 'La reunión del huerto pasa a los jueves a las 18:00', source: 'Mensaje del grupo del huerto'},
  {text: 'Ana es alérgica a las nueces', source: 'Conversación sobre la cena'},
];

type Action = 'approve' | 'reject';
type Proposal = {id: string; payload: string | null; hash: string; proposed_at: string; expires_at: string; decided?: Action};

// The payload is the string SC-008 hashes for an observation, so what the page draws and hashes is
// what the phone signs.
function propose(number: number): Proposal {
  const example = EXAMPLES[number % EXAMPLES.length];
  const now = Date.now();
  const payload = JSON.stringify({operation: 'observe', text: example.text,
    provenance: {source_ref: example.source, observed_at: new Date(now - DAY_MS).toISOString()}, expected_version: 0});
  return {id: `demo-${number + 1}`, payload, hash: createHash('sha256').update(payload).digest('hex'),
    proposed_at: new Date(now - 3_600_000).toISOString(), expires_at: new Date(now + 7 * DAY_MS).toISOString()};
}

// The invented proposals of one run. `judge` says what a decision would do; `apply` does it.
function inventedProposals() {
  let number = 0;
  let current = propose(number);
  return {
    pending() {
      const {id, payload, proposed_at, expires_at} = current;
      // Pending is what still has its text: a decision that did not erase it would show here.
      return payload === null ? [] : [{id, payload, proposed_at, expires_at}];
    },
    judge(id: string, action: Action, hash: string) {
      const done = action === 'approve' ? 'saved' : 'discarded';
      const answer = (status: number, body: object, outcome: string, apply = () => {}) => ({status, body, outcome, apply});
      if (id !== current.id) return answer(404, {error: 'NOT_FOUND'}, 'not_found');
      // The same decision again is a retry after a lost answer; the opposite one is refused.
      if (current.decided) {
        return current.decided === action ? answer(200, {outcome: done}, 'repeat') : answer(409, {error: 'NOT_PENDING'}, 'not_pending');
      }
      if (hash !== current.hash) return answer(409, {error: 'CHANGED'}, 'changed');
      return answer(200, {outcome: done}, done, () => {
        current.decided = action;
        current.payload = null;
      });
    },
    next() {
      if (!current.decided) return false;
      current = propose(++number);
      return true;
    },
  };
}

const PAGE: Record<string, [string, string]> = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
  '/style.css': ['style.css', 'text/css; charset=utf-8'],
  '/manifest.webmanifest': ['manifest.webmanifest', 'application/manifest+json'],
  '/icon.svg': ['icon.svg', 'image/svg+xml'],
};

function pageFiles(paired: boolean) {
  return new Map(Object.entries(PAGE).map(([path, [name, type]]) => {
    let body = readFileSync(new URL(`./phone_page/${name}`, import.meta.url));
    // The warning about the version without TLS is not true of the paired one.
    if (paired && path === '/') body = Buffer.from(body.toString('utf8').replace(/<span id="plain">[^<]*<\/span>/, ''));
    return [path, {type, body}];
  }));
}

const HEADERS = {
  'content-security-policy': "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
  'cache-control': 'no-store',
  'referrer-policy': 'no-referrer',
  'x-content-type-options': 'nosniff',
  'cross-origin-resource-policy': 'same-origin',
};

function reply(res: ServerResponse, status: number, body: string | Buffer = '', type = 'application/json') {
  res.writeHead(status, {...HEADERS, 'content-type': type, 'content-length': Buffer.byteLength(body)});
  res.end(body);
}

const json = (res: ServerResponse, status: number, value: unknown) => reply(res, status, JSON.stringify(value));
const fail = (res: ServerResponse, status: number, error: string) => json(res, status, {error});

async function readBody(req: IncomingMessage): Promise<Buffer | undefined> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size <= MAX_BODY_BYTES) chunks.push(chunk);
  }
  return size > MAX_BODY_BYTES ? undefined : Buffer.concat(chunks);
}

function fields(body: Buffer, names: string[]): Record<string, string> | undefined {
  let data: unknown;
  try { data = JSON.parse(body.toString('utf8')); } catch { return undefined; }
  if (!data || typeof data !== 'object' || Array.isArray(data)) return undefined;
  const entries = Object.entries(data);
  if (entries.length !== names.length || !entries.every(([k, v]) => names.includes(k) && typeof v === 'string')) return undefined;
  return data as Record<string, string>;
}

type Route = {method: 'GET' | 'POST'; run: (req: IncomingMessage, res: ServerResponse, body: Buffer) => void};

// The checks every request passes, whichever way the page is run.
function handler(files: Map<string, {type: string; body: Buffer}>, routes: Record<string, Route>,
  expected: () => {host: string; origin: string}, allow: (req: IncomingMessage) => boolean = () => true) {
  async function handle(req: IncomingMessage, res: ServerResponse) {
    const {host, origin} = expected();
    const hosts = req.rawHeaders.filter((name, i) => i % 2 === 0 && name.toLowerCase() === 'host').length;
    // Counted before anything is looked at, so no kind of request is free.
    if (!allow(req)) return fail(res, 429, 'TOO_MANY');
    if (hosts !== 1 || req.headers.host !== host) return reply(res, 421);
    // A browser says where a request comes from; only our own page, or a person typing the address.
    const site = req.headers['sec-fetch-site'];
    if (site !== undefined && site !== 'same-origin' && site !== 'none') return fail(res, 403, 'FORBIDDEN');
    if (req.headers.origin !== undefined && req.headers.origin !== origin) return fail(res, 403, 'FORBIDDEN');
    const path = req.url ?? '';
    const route = Object.hasOwn(routes, path) ? routes[path] : undefined;
    const file = files.get(path);
    if (!route && !file) return fail(res, 404, 'NOT_FOUND');
    if (req.method !== (route?.method ?? 'GET')) return fail(res, 405, 'METHOD_NOT_ALLOWED');
    if (file) return reply(res, 200, file.body, file.type);
    if (route!.method === 'GET') return route!.run(req, res, Buffer.alloc(0));
    if (req.headers.origin !== origin) return fail(res, 403, 'FORBIDDEN');
    if (req.headers['content-type'] !== 'application/json') return fail(res, 415, 'INVALID_INPUT');
    const body = await readBody(req);
    if (!body) return fail(res, 413, 'LIMIT_EXCEEDED');
    route!.run(req, res, body);
  }
  return (req: IncomingMessage, res: ServerResponse) => { handle(req, res).catch(() => res.destroy()); };
}

const SERVER_LIMITS = {maxHeaderSize: 16_384, requestTimeout: 10 * SECOND, headersTimeout: 10 * SECOND, requireHostHeader: false};

export type PhoneServer = {origin: string; port: number; close: () => Promise<void>};

async function listen(server: Server, address: string, port: number) {
  server.maxConnections = MAX_CONNECTIONS;
  await new Promise<void>((done, reject) => {
    server.once('error', error => reject(new CortexError('UNAVAILABLE', 'the port is not available', error)));
    server.listen(port, address, done);
  });
  return (server.address() as {port: number}).port;
}

// Closing twice is harmless: the second caller waits for the same end.
function closer(server: Server, after = () => {}) {
  let closing: Promise<void> | undefined;
  return () => closing ??= new Promise<void>(done => {
    server.close(() => { after(); done(); });
    server.closeAllConnections();
  });
}

export async function startPhone(options: {address?: string; port?: number} = {}): Promise<PhoneServer> {
  const address = checkListenAddress(options.address ?? LOOPBACK);
  const proposals = inventedProposals();
  const routes: Record<string, Route> = {
    '/api/pending': {method: 'GET', run: (_req, res) => json(res, 200, {pending: proposals.pending()})},
    '/api/decide': {method: 'POST', run: (_req, res, body) => {
      const data = fields(body, ['id', 'action', 'payload_hash']);
      if (!data || (data.action !== 'approve' && data.action !== 'reject')) return fail(res, 400, 'INVALID_INPUT');
      const verdict = proposals.judge(data.id, data.action, data.payload_hash);
      verdict.apply();
      return json(res, verdict.status, verdict.body);
    }},
    '/api/demo/next': {method: 'POST', run: (_req, res, body) => {
      if (!fields(body, [])) return fail(res, 400, 'INVALID_INPUT');
      return proposals.next() ? json(res, 200, {}) : fail(res, 409, 'STILL_PENDING');
    }},
  };
  let host = '';
  const server = createServer(SERVER_LIMITS, handler(pageFiles(false), routes, () => ({host, origin: `http://${host}`})));
  const port = await listen(server, address, options.port ?? DEFAULT_PHONE_PORT);
  host = `${address}:${port}`;
  return {origin: `http://${host}`, port, close: closer(server)};
}

// How often each address has done something within a sliding window.
function counter(now: () => number, window: number) {
  const seen = new Map<string, number[]>();
  const recent = (key: string) => {
    const times = (seen.get(key) ?? []).filter(at => at > now() - window);
    seen.set(key, times);
    return times;
  };
  return {count: (key: string) => recent(key).length, add: (key: string) => { recent(key).push(now()); }};
}

// The bytes a phone signs. Kept in step with `signed` in phone_page/app.js.
const message = (parts: string[]) => Buffer.from(['cortex-phone-v1', ...parts].join('\n'));

function publicKeyOf(text: string) {
  try {
    const key = createPublicKey({key: Buffer.from(text, 'base64'), format: 'der', type: 'spki'});
    const canonical = key.export({format: 'der', type: 'spki'}).toString('base64') === text;
    return canonical && key.asymmetricKeyDetails?.namedCurve === 'prime256v1' ? key : undefined;
  } catch { return undefined; }
}

function signedBy(publicKey: string, parts: string[], signature: string) {
  const key = publicKeyOf(publicKey);
  return !!key && verify('sha256', message(parts), {key, dsaEncoding: 'ieee-p1363'}, Buffer.from(signature, 'base64'));
}

export async function startPairedPhone(dir: string, options: PairedOptions = {}): Promise<PhoneServer & {interface: string}> {
  const now = options.now ?? Date.now;
  // Everything is checked before a socket is opened or a file is written.
  const settings = readSettings(dir);
  checkAddress(settings, options);
  const clients = checkClients(settings, options);
  const {cert, key, x509} = checkTls(dir, settings, now());
  checkCovered(x509, originFor(settings, settings.port || 1), settings.address);
  const nobody = 'nobody can use it yet: run `cortex phone pair` first to pair a phone';
  if (!PhoneState.exists(dir)) throw invalid(nobody);
  const state = new PhoneState(dir, {now});
  try {
    if (!state.usable()) throw invalid(nobody);
    const proposals = inventedProposals();
    const nonces = new Map<string, {device: string; expires: number}>();
    const sessions = new Map<string, {device: string; started: number; seen: number}>();
    const requests = counter(now, MINUTE), failures = counter(now, FAILED_WINDOW);
    const from = (req: IncomingMessage) => req.socket.remoteAddress ?? '';

    const refuse = (req: IncomingMessage, res: ServerResponse, status: number, error: string) => {
      failures.add(from(req));
      return fail(res, status, error);
    };
    const limited = (run: Route['run']): Route['run'] => (req, res, body) =>
      failures.count(from(req)) >= MAX_FAILED_AUTH ? fail(res, 429, 'TOO_MANY') : run(req, res, body);

    // The phone of the session, only while it is still authorized.
    function session(req: IncomingMessage): Device | undefined {
      const token = new RegExp(`(?:^|; )${COOKIE}=([A-Za-z0-9_-]+)`).exec(req.headers.cookie ?? '')?.[1];
      const found = token ? sessions.get(token) : undefined;
      if (!found) {
        // A cookie never issued here, or already dropped, is a failed authentication; none is no attempt.
        if (token) failures.add(from(req));
        return undefined;
      }
      const device = state.device(found.device);
      if (device?.state !== 'active' || now() - found.seen > SESSION_IDLE || now() - found.started > SESSION_HARD) {
        sessions.delete(token!);
        return undefined;
      }
      found.seen = now();
      return device;
    }
    const withSession = (run: (device: Device, res: ServerResponse, body: Buffer) => void): Route['run'] => (req, res, body) => {
      const device = session(req);
      return device ? run(device, res, body) : fail(res, 401, 'NO_SESSION');
    };

    // An authorized phone, or the answer that says why not.
    function authorized(req: IncomingMessage, res: ServerResponse, id: string): Device | undefined {
      const device = state.device(id);
      if (device?.state === 'active') return device;
      if (!device) refuse(req, res, 403, 'UNKNOWN_DEVICE');
      else fail(res, 403, device.state.toUpperCase());
    }

    function useNonce(nonce: string, device: string) {
      const found = nonces.get(nonce);
      if (found?.device !== device) return false;
      nonces.delete(nonce);
      return now() < found.expires;
    }

    const routes: Record<string, Route> = {
      '/api/pair': {method: 'POST', run: limited((req, res, body) => {
        const data = fields(body, ['code', 'name', 'public_key', 'signature']);
        const name = data?.name.trim() ?? '';
        const code = normalizeCode(data?.code ?? '');
        if (!data || name.length < 1 || name.length > 40 || /[\p{Cc}\p{Cf}\u2028\u2029]/u.test(name) ||
            !signedBy(data.public_key, ['pair', code, data.public_key], data.signature)) {
          return refuse(req, res, 400, 'INVALID_INPUT');
        }
        const paired = state.pair({code, name, publicKey: data.public_key});
        if ('id' in paired) return json(res, 200, {device_id: paired.id, fingerprint: fingerprintOf(data.public_key)});
        const status = {BAD_CODE: 403, TOO_MANY: 429, TOO_MANY_DEVICES: 409, INVALID_INPUT: 400}[paired.error];
        return paired.error === 'BAD_CODE' ? refuse(req, res, status, paired.error) : fail(res, status, paired.error);
      })},
      '/api/nonce': {method: 'POST', run: limited((req, res, body) => {
        const data = fields(body, ['device_id']);
        if (!data) return refuse(req, res, 400, 'INVALID_INPUT');
        const device = authorized(req, res, data.device_id);
        if (!device) return;
        const mine = [...nonces].filter(([, value]) => value.device === device.id);
        for (const [nonce] of mine.slice(0, Math.max(0, mine.length - 7))) nonces.delete(nonce);
        const nonce = randomBytes(24).toString('base64url');
        nonces.set(nonce, {device: device.id, expires: now() + NONCE_LIFE});
        return json(res, 200, {nonce});
      })},
      '/api/session': {method: 'POST', run: limited((req, res, body) => {
        const data = fields(body, ['device_id', 'nonce', 'signature']);
        if (!data) return refuse(req, res, 400, 'INVALID_INPUT');
        const device = authorized(req, res, data.device_id);
        if (!device) return;
        if (!useNonce(data.nonce, device.id)) return refuse(req, res, 403, 'BAD_NONCE');
        if (!signedBy(device.public_key, ['session', device.id, data.nonce], data.signature)) {
          return refuse(req, res, 403, 'BAD_SIGNATURE');
        }
        for (const [token, value] of sessions) if (value.device === device.id) sessions.delete(token);
        const token = randomBytes(32).toString('base64url');
        sessions.set(token, {device: device.id, started: now(), seen: now()});
        res.setHeader('set-cookie', `${COOKIE}=${token}; Path=/; Secure; HttpOnly; SameSite=Strict`);
        return json(res, 200, {});
      })},
      '/api/pending': {method: 'GET', run: limited(withSession((_device, res) => json(res, 200, {pending: proposals.pending()})))},
      '/api/decide': {method: 'POST', run: limited((req, res, body) => withSession((device) => {
        const data = fields(body, ['id', 'action', 'payload_hash', 'nonce', 'signature']);
        if (!data || (data.action !== 'approve' && data.action !== 'reject') || !/^[0-9a-f]{64}$/.test(data.payload_hash) ||
            !/^[\w-]{1,64}$/.test(data.id)) return refuse(req, res, 400, 'INVALID_INPUT');
        if (!useNonce(data.nonce, device.id)) return refuse(req, res, 403, 'BAD_NONCE');
        if (!signedBy(device.public_key, [data.action, data.id, data.payload_hash, device.id, data.nonce], data.signature)) {
          return refuse(req, res, 403, 'BAD_SIGNATURE');
        }
        const verdict = proposals.judge(data.id, data.action, data.payload_hash);
        // Written before it is applied: nothing is decided without saying which phone did it.
        state.record({proposal_id: data.id, payload_hash: data.payload_hash, action: data.action, channel: 'phone',
          device_id: device.id, device_name: device.name, at: now(), signature: data.signature, outcome: verdict.outcome});
        verdict.apply();
        return json(res, verdict.status, verdict.body);
      })(req, res, body))},
      '/api/demo/next': {method: 'POST', run: limited(withSession((_device, res, body) => {
        if (!fields(body, [])) return fail(res, 400, 'INVALID_INPUT');
        return proposals.next() ? json(res, 200, {}) : fail(res, 409, 'STILL_PENDING');
      }))},
    };

    let expected = {host: '', origin: ''};
    const server = createSecureServer({...SERVER_LIMITS, cert, key, minVersion: 'TLSv1.3', handshakeTimeout: 10 * SECOND},
      handler(pageFiles(true), routes, () => expected, req => {
        if (requests.count(from(req)) >= MAX_REQUESTS_PER_MINUTE) return false;
        requests.add(from(req));
        return true;
      }));
    const open = new Map<string, number>();
    // Before TLS: an address outside the client ranges gets nothing at all.
    server.prependListener('connection', (socket: Socket) => {
      const address = socket.remoteAddress ?? '';
      const count = (open.get(address) ?? 0) + 1;
      if (!isIP(address) || !clients.check(address, familyOf(address)) || count > MAX_CONNECTIONS_PER_ADDRESS) {
        return void socket.destroy();
      }
      open.set(address, count);
      socket.once('close', () => open.set(address, open.get(address)! - 1));
    });
    const port = await listen(server, settings.address, settings.port);
    const url = originFor(settings, port);
    expected = {host: url.host, origin: url.origin};
    return {origin: url.origin, port, interface: settings.interface, close: closer(server, () => state.close())};
  } catch (error) {
    state.close();
    throw error;
  }
}

const USAGE = `Usage: cortex phone serve [--address 127.0.0.1] [--port <0-65535>]
       cortex phone serve --dir <phone directory>
       cortex phone pair|devices|history --dir <phone directory>
       cortex phone confirm --dir <phone directory> <fingerprint shown on the phone>
       cortex phone revoke --dir <phone directory> <phone id>
`;

const LIMITS = `It does not protect against a program or assistant running as the same user on this computer (it can pair
a phone of its own, confirm it, or change this page), against whoever holds the unlocked phone, or against
a computer or browser that has been tampered with. It is not the separate approval credential of SC-008.
`;

function usage() {
  process.stderr.write(USAGE);
  process.exitCode = 2;
}

function stopOnSignal(server: PhoneServer) {
  const stop = () => { void server.close(); };
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
}

// What is typed on the computer about paired phones. None of it needs the page to be running.
function manage(verb: string, dir: string, rest: string[]) {
  const out = (text: string) => process.stdout.write(text + '\n');
  const exists = PhoneState.exists(dir);
  if (!exists && (verb === 'confirm' || verb === 'revoke')) throw new CortexError('NOT_FOUND', 'no phone has been paired here');
  if (!exists && verb !== 'pair') return out(verb === 'devices' ? 'No phones.' : 'No decisions.');
  const state = new PhoneState(dir);
  try {
    if (verb === 'pair') {
      out(`Pairing code: ${state.createCode()}\nType it on the phone. It works once and lasts 5 minutes.`);
    } else if (verb === 'devices') {
      const lines = state.devices().map(d =>
        `${d.id}  ${d.state}  ${d.fingerprint}  ${d.name}  (until ${new Date(d.expires_at).toISOString().slice(0, 10)})`);
      out(lines.join('\n') || 'No phones.');
    } else if (verb === 'confirm') {
      const device = state.confirm(rest.join(''));
      out(`Authorized: ${device.name} (${device.id}) for 90 days. Revoke it with: cortex phone revoke --dir <dir> ${device.id}`);
    } else if (verb === 'revoke') {
      state.revoke(rest[0]);
      out(`Revoked ${rest[0]}. It is refused from its next request.`);
    } else {
      const lines = state.history().map(row => `${new Date(row.at).toISOString()}  ${row.action}  ${row.outcome}  ` +
        `${row.device_name} (${row.device_id})  ${row.proposal_id}`);
      out(lines.join('\n') || 'No decisions.');
    }
  } finally {
    state.close();
  }
}

// `cortex phone …`. It takes no scope file and no memory database. `hooks` is for the tests only:
// the command line cannot set it.
export async function phoneCommand(args: string[], hooks: PairedOptions = {}): Promise<PhoneServer | undefined> {
  const [verb, ...rest] = args;
  if (rest[0] === '--dir') {
    const [, dir, ...extra] = rest;
    const wanted: Record<string, (count: number) => boolean> = {serve: n => n === 0, pair: n => n === 0,
      devices: n => n === 0, history: n => n === 0, confirm: n => n > 0, revoke: n => n === 1};
    if (!dir || !Object.hasOwn(wanted, verb) || !wanted[verb](extra.length)) return void usage();
    if (verb !== 'serve') return void manage(verb, dir, extra);
    const server = await startPairedPhone(dir, hooks);
    process.stdout.write(`DEMO with invented data: nothing is saved to any memory and no memory database is opened.\n` +
      `HTTPS on ${server.origin} (interface ${server.interface}). Only paired phones can read or decide.\n` +
      `Check that this is the VPN interface: the program cannot tell. Also set a firewall rule.\n` +
      LIMITS + `Stop with Ctrl+C.\n`);
    stopOnSignal(server);
    return server;
  }
  const options = new Map<string, string>();
  for (let i = 0; i < rest.length; i += 2) {
    const [flag, value] = [rest[i], rest[i + 1]];
    if ((flag !== '--address' && flag !== '--port') || value === undefined || options.has(flag)) break;
    options.set(flag, value);
  }
  const port = options.get('--port') ?? String(DEFAULT_PHONE_PORT);
  if (verb !== 'serve' || options.size * 2 !== rest.length || !/^\d{1,5}$/.test(port) || Number(port) > 65535) return void usage();
  const server = await startPhone({address: options.get('--address'), port: Number(port)});
  process.stdout.write(`DEMO with invented data: nothing is saved to any memory and no database is opened.\n` +
    `There is no TLS and no pairing yet, so it listens on ${LOOPBACK} only. Do not use it with real data.\n` +
    `Anything on this computer, or forwarded to this port, can use it while it runs.\n` +
    `Open ${server.origin}\nStop with Ctrl+C.\n`);
  stopOnSignal(server);
  return server;
}
