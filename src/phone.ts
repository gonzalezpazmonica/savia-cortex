// SC-012, first demo slice: the phone page with invented proposals, held in memory. It imports no
// store, so no database is opened or created. There is no TLS and no pairing yet, so it listens on
// 127.0.0.1 only and refuses any other address.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { CortexError } from './errors.ts';

export const DEFAULT_PHONE_PORT = 8765;
const LOOPBACK = '127.0.0.1';
const MAX_BODY_BYTES = 4096;
const DAY_MS = 86_400_000;

export function checkListenAddress(address: string): string {
  if (address === LOOPBACK) return address;
  // Every way of writing «all interfaces»: nothing but zeros, and the IPv4-mapped form of it.
  const bare = address.replace(/^\[|\]$/g, '').replace(/^::ffff:(?=\d)/i, '');
  if (/^[0.:]*$/.test(bare)) {
    throw new CortexError('INVALID_INPUT', 'refusing to listen on every interface (0.0.0.0, ::)');
  }
  throw new CortexError('INVALID_INPUT',
    `only ${LOOPBACK} is allowed: any other address needs TLS and pairing, which this version does not have`);
}

type Example = {text: string; source: string};
const EXAMPLES: Example[] = [
  {text: 'La reunión del huerto pasa a los jueves a las 18:00', source: 'Mensaje del grupo del huerto'},
  {text: 'Ana es alérgica a las nueces', source: 'Conversación sobre la cena'},
];

type Action = 'approve' | 'reject';
type Proposal = {id: string; payload: string | null; hash: string; proposed_at: string; expires_at: string; decided?: Action};

// The payload is the string SC-008 hashes for an observation, so what the page draws and hashes is
// what a later slice will sign.
function propose(number: number): Proposal {
  const example = EXAMPLES[number % EXAMPLES.length];
  const now = Date.now();
  const payload = JSON.stringify({operation: 'observe', text: example.text,
    provenance: {source_ref: example.source, observed_at: new Date(now - DAY_MS).toISOString()}, expected_version: 0});
  return {id: `demo-${number + 1}`, payload, hash: createHash('sha256').update(payload).digest('hex'),
    proposed_at: new Date(now - 3_600_000).toISOString(), expires_at: new Date(now + 7 * DAY_MS).toISOString()};
}

const PAGE: Record<string, [string, string]> = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
  '/style.css': ['style.css', 'text/css; charset=utf-8'],
  '/manifest.webmanifest': ['manifest.webmanifest', 'application/manifest+json'],
  '/icon.svg': ['icon.svg', 'image/svg+xml'],
};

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

export type PhoneServer = {origin: string; port: number; close: () => Promise<void>};

export async function startPhone(options: {address?: string; port?: number} = {}): Promise<PhoneServer> {
  const address = checkListenAddress(options.address ?? LOOPBACK);
  const files = new Map(Object.entries(PAGE).map(([path, [name, type]]) =>
    [path, {type, body: readFileSync(new URL(`./phone_page/${name}`, import.meta.url))}]));
  let number = 0;
  let current = propose(number);
  let host = '';
  let origin = '';

  function decide(res: ServerResponse, body: Buffer) {
    const data = fields(body, ['id', 'action', 'payload_hash']);
    if (!data || (data.action !== 'approve' && data.action !== 'reject')) return fail(res, 400, 'INVALID_INPUT');
    if (data.id !== current.id) return fail(res, 404, 'NOT_FOUND');
    const outcome = data.action === 'approve' ? 'saved' : 'discarded';
    // The same decision again is a retry after a lost answer; the opposite one is refused.
    if (current.decided) return current.decided === data.action ? json(res, 200, {outcome}) : fail(res, 409, 'NOT_PENDING');
    if (data.payload_hash !== current.hash) return fail(res, 409, 'CHANGED');
    current.decided = data.action;
    current.payload = null;
    return json(res, 200, {outcome});
  }

  function next(res: ServerResponse, body: Buffer) {
    if (!fields(body, [])) return fail(res, 400, 'INVALID_INPUT');
    if (!current.decided) return fail(res, 409, 'STILL_PENDING');
    current = propose(++number);
    return json(res, 200, {});
  }

  const writes: Record<string, (res: ServerResponse, body: Buffer) => void> = {'/api/decide': decide, '/api/demo/next': next};

  async function handle(req: IncomingMessage, res: ServerResponse) {
    const hosts = req.rawHeaders.filter((name, i) => i % 2 === 0 && name.toLowerCase() === 'host').length;
    if (hosts !== 1 || req.headers.host !== host) return reply(res, 421);
    // A browser says where a request comes from; only our own page, or a person typing the address.
    const site = req.headers['sec-fetch-site'];
    if (site !== undefined && site !== 'same-origin' && site !== 'none') return fail(res, 403, 'FORBIDDEN');
    if (req.headers.origin !== undefined && req.headers.origin !== origin) return fail(res, 403, 'FORBIDDEN');
    const path = req.url ?? '';
    const write = Object.hasOwn(writes, path) ? writes[path] : undefined;
    const file = files.get(path);
    if (!write && !file && path !== '/api/pending') return fail(res, 404, 'NOT_FOUND');
    if (req.method !== (write ? 'POST' : 'GET')) return fail(res, 405, 'METHOD_NOT_ALLOWED');
    if (file) return reply(res, 200, file.body, file.type);
    if (!write) {
      const {id, payload, proposed_at, expires_at} = current;
      // Pending is what still has its text: a decision that did not erase it would show here.
      return json(res, 200, {pending: payload === null ? [] : [{id, payload, proposed_at, expires_at}]});
    }
    if (req.headers.origin !== origin) return fail(res, 403, 'FORBIDDEN');
    if (req.headers['content-type'] !== 'application/json') return fail(res, 415, 'INVALID_INPUT');
    const body = await readBody(req);
    if (!body) return fail(res, 413, 'LIMIT_EXCEEDED');
    write(res, body);
  }

  const server = createServer({maxHeaderSize: 16_384, requestTimeout: 10_000, headersTimeout: 10_000,
    requireHostHeader: false}, (req, res) => {
    handle(req, res).catch(() => res.destroy());
  });
  server.maxConnections = 32;
  await new Promise<void>((resolve, reject) => {
    server.once('error', error => reject(new CortexError('UNAVAILABLE', 'the port is not available', error)));
    server.listen(options.port ?? DEFAULT_PHONE_PORT, address, resolve);
  });
  const {port} = server.address() as {port: number};
  host = `${address}:${port}`;
  origin = `http://${host}`;
  return {origin, port, close: () => new Promise<void>(resolve => {
    server.close(() => resolve());
    server.closeAllConnections();
  })};
}

const USAGE = 'Usage: cortex phone serve [--address 127.0.0.1] [--port <0-65535>]\n';

// `cortex phone …`. It takes no scope file and no database.
export async function phoneCommand(args: string[]): Promise<void> {
  const [verb, ...rest] = args;
  const options = new Map<string, string>();
  for (let i = 0; i < rest.length; i += 2) {
    const [flag, value] = [rest[i], rest[i + 1]];
    if ((flag !== '--address' && flag !== '--port') || value === undefined || options.has(flag)) break;
    options.set(flag, value);
  }
  const port = options.get('--port') ?? String(DEFAULT_PHONE_PORT);
  if (verb !== 'serve' || options.size * 2 !== rest.length || !/^\d{1,5}$/.test(port) || Number(port) > 65535) {
    process.stderr.write(USAGE);
    process.exitCode = 2;
    return;
  }
  const server = await startPhone({address: options.get('--address'), port: Number(port)});
  process.stdout.write(`DEMO with invented data: nothing is saved to any memory and no database is opened.\n` +
    `There is no TLS and no pairing yet, so it listens on ${LOOPBACK} only. Do not use it with real data.\n` +
    `Anything on this computer, or forwarded to this port, can use it while it runs.\n` +
    `Open ${server.origin}\nStop with Ctrl+C.\n`);
  const stop = () => { void server.close(); };
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
}
