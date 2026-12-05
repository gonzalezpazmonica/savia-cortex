import { readFileSync } from 'node:fs';
import { CortexError, object, scopeFrom, timestamp } from './store.ts';

const KEYS = ['principal', 'namespace', 'expires_at'];

export type Identity = {
  scope: ReturnType<typeof scopeFrom>;
  // Milliseconds since the epoch, or null when the scope has no expires_at (preview scopes).
  expiresAt: number | null;
};

export type Clock = () => number;

// Accepts exactly what the store accepts as a timestamp (one shared validator).
function utcInstant(value: unknown): number {
  return Date.parse(timestamp(value));
}

export function identityFrom(value: unknown): Identity {
  const config = object(value);
  // An unknown key (for example a misspelled expires_at) must not leave the identity unexpiring.
  for (const key of Object.keys(config)) {
    if (!KEYS.includes(key)) throw new CortexError('INVALID_INPUT');
  }
  const scope = scopeFrom(config);
  return {scope, expiresAt: Object.hasOwn(config, 'expires_at') ? utcInstant(config.expires_at) : null};
}

export function loadIdentity(path: string): Identity {
  return identityFrom(JSON.parse(readFileSync(path, 'utf8')));
}

// Valid strictly before expires_at; expired from that instant on.
export function isExpired(identity: Identity, now: Clock = Date.now): boolean {
  return identity.expiresAt !== null && now() >= identity.expiresAt;
}
