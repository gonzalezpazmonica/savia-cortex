// Throwaway certificates for the tests, made with the `openssl` program the installer also uses.
// Nothing here is kept in the repository: a private key is written to a temporary directory only.
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TestContext } from 'node:test';

export function makeCert(dir: string, options: {san?: string; name?: string; ca?: boolean} = {}) {
  const name = options.name ?? 'server';
  const cert = join(dir, `${name}.crt`), key = join(dir, `${name}.key`);
  const run = spawnSync('openssl', ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1',
    '-nodes', '-days', '30', '-subj', '/CN=cortex-phone-test', '-keyout', key, '-out', cert,
    '-addext', `subjectAltName=${options.san ?? 'IP:127.0.0.2'}`,
    '-addext', `basicConstraints=critical,CA:${options.ca ? 'TRUE' : 'FALSE'}`], {encoding: 'utf8'});
  if (run.status !== 0) throw new Error(`openssl failed: ${run.stderr}`);
  chmodSync(key, 0o600);
  return {cert, key, pem: readFileSync(cert, 'utf8')};
}

// A directory set up as the guide says: certificate, key and phone.json, readable by the owner only.
export function phoneDir(t: TestContext, config: Record<string, unknown> = {}) {
  const root = mkdtempSync(join(tmpdir(), 'cortex-phone-'));
  t.after(() => rmSync(root, {recursive: true, force: true}));
  const dir = join(root, 'phone');
  mkdirSync(dir, {mode: 0o700});
  const tls = makeCert(dir);
  const full = {address: '127.0.0.2', interface: 'lo', port: 0, clients: ['127.0.0.2/32', '127.0.0.3/32'],
    cert: 'server.crt', key: 'server.key', ...config};
  writeFileSync(join(dir, 'phone.json'), JSON.stringify(full), {mode: 0o600});
  return {dir, root, pem: tls.pem, config: full};
}
