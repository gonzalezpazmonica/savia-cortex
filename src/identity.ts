import { readFileSync } from 'node:fs';
import { CortexError, object, scopeFrom, timestamp } from './store.ts';

const KEYS = ['principal', 'namespace', 'expires_at'];

export type Identity = {
  scope: ReturnType<typeof scopeFrom>;
  // Milliseconds since the epoch, or null when the scope has no expires_at (preview scopes).
  expiresAt: number | null;
};

export type Clock = () => number;

// Identities read from a scope, and those of them this process has already seen expired.
const loaded = new WeakSet<Identity>();
const seenExpired = new WeakSet<Identity>();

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
  const identity = {scope, expiresAt: Object.hasOwn(config, 'expires_at') ? utcInstant(config.expires_at) : null};
  loaded.add(identity);
  return identity;
}

export function loadIdentity(path: string): Identity {
  return identityFrom(JSON.parse(readFileSync(path, 'utf8')));
}

// Valid strictly before expires_at; expired from that instant on. For an identity read from a scope,
// a clock set back afterwards does not revive it in the same process; nothing is kept across processes.
export function isExpired(identity: Identity, now: Clock = Date.now): boolean {
  if (seenExpired.has(identity)) return true;
  const expired = identity.expiresAt !== null && now() >= identity.expiresAt;
  if (expired && loaded.has(identity)) seenExpired.add(identity);
  return expired;
}
