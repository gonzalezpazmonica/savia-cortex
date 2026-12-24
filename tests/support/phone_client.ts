// A phone made of WebCrypto and node:https, to try what the server accepts and refuses. It can also
// misbehave: send no cookie, another key's signature, an old nonce.
import { request } from 'node:https';

export type Reply = {status: number; headers: Record<string, any>; body: string; json: any};
type Options = {method?: string; headers?: Record<string, string>; body?: unknown; from?: string};

export function send(origin: string, ca: string, path: string, options: Options = {}) {
  const {hostname, port, host} = new URL(origin);
  const method = options.method ?? (options.body === undefined ? 'GET' : 'POST');
  const body = options.body === undefined || typeof options.body === 'string' ? options.body as string | undefined :
    JSON.stringify(options.body);
  return new Promise<Reply>((resolve, reject) => {
    // No SNI: the certificate is checked against the address dialled, whatever Host header is sent.
    const req = request({hostname, port, path, method, ca, agent: false, servername: '', localAddress: options.from ?? '127.0.0.2',
      headers: {host, ...(method === 'GET' ? {} : {origin, 'content-type': 'application/json'}), ...options.headers}},
    res => {
      const chunks: Buffer[] = [];
      res.on('data', chunk => chunks.push(chunk));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json: any;
        try { json = JSON.parse(text); } catch { /* a page or an empty answer */ }
        resolve({status: res.statusCode!, headers: res.headers, body: text, json});
      });
    });
    req.on('error', reject);
    req.end(body);
  });
}

const b64 = (bytes: ArrayBuffer) => Buffer.from(bytes).toString('base64');
export const sha = async (text: string) =>
  Buffer.from(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))).toString('hex');

export async function newPhone(origin: string, ca: string) {
  const keys = await crypto.subtle.generateKey({name: 'ECDSA', namedCurve: 'P-256'}, false, ['sign', 'verify']);
  const publicKey = b64(await crypto.subtle.exportKey('spki', keys.publicKey));
  const phone = {
    origin, ca, publicKey, id: '', cookie: '',
    sign: async (...parts: string[]) => b64(await crypto.subtle.sign({name: 'ECDSA', hash: 'SHA-256'}, keys.privateKey,
      new TextEncoder().encode(['cortex-phone-v1', ...parts].join('\n')))),
    send: (path: string, options: Options = {}) => send(origin, ca, path,
      {...options, headers: {...(phone.cookie ? {cookie: phone.cookie} : {}), ...options.headers}}),
    async fingerprint() {
      const hash = await crypto.subtle.digest('SHA-256', Buffer.from(publicKey, 'base64'));
      return Buffer.from(hash).toString('hex').slice(0, 12).toUpperCase().match(/.{4}/g)!.join(' ');
    },
    async pair(code: string, name = 'Móvil de prueba') {
      const reply = await phone.send('/api/pair',
        {body: {code, name, public_key: publicKey, signature: await phone.sign('pair', code, publicKey)}});
      if (reply.status === 200) phone.id = reply.json.device_id;
      return reply;
    },
    nonce: () => phone.send('/api/nonce', {body: {device_id: phone.id}}),
    async session() {
      const asked = await phone.nonce();
      if (asked.status !== 200) return asked;
      const {nonce} = asked.json;
      const reply = await phone.send('/api/session',
        {body: {device_id: phone.id, nonce, signature: await phone.sign('session', phone.id, nonce)}});
      if (reply.status === 200) phone.cookie = String(reply.headers['set-cookie'][0]).split(';')[0];
      return reply;
    },
    pending: async () => (await phone.send('/api/pending')).json.pending as Array<{id: string; payload: string}>,
    // The body of a decision on the first pending proposal, signed now with a fresh nonce.
    async decision(action: 'approve' | 'reject') {
      const [item] = await phone.pending();
      const payload_hash = await sha(item.payload);
      const {nonce} = (await phone.nonce()).json;
      return {id: item.id, action, payload_hash, nonce,
        signature: await phone.sign(action, item.id, payload_hash, phone.id, nonce)};
    },
    decide: async (action: 'approve' | 'reject') => phone.send('/api/decide', {body: await phone.decision(action)}),
  };
  return phone;
}
