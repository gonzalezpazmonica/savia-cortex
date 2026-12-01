import { readFileSync } from 'node:fs';
import { CortexError, object, scopeFrom } from './store.ts';

export type Identity = {
  scope: ReturnType<typeof scopeFrom>;
  // Milliseconds since the epoch, or null when the scope has no expires_at (preview scopes).
  expiresAt: number | null;
};

export type Clock = () => number;

// Same accepted forms as the store timestamps: RFC 3339 UTC with a literal Z and up to
// three fractional digits; the calendar date and time must exist.
function utcInstant(value: unknown): number {
  if (typeof value !== 'string' || value.length > 32) throw new CortexError('INVALID_INPUT');
  const m = /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)(?:\.(\d{1,3}))?Z$/.exec(value);
  if (!m) throw new CortexError('INVALID_INPUT');
  const canonical = m[1] + '.' + (m[2] ?? '').padEnd(3, '0') + 'Z';
  const time = new Date(canonical);
  if (!Number.isFinite(time.getTime()) || time.toISOString() !== canonical) {
    throw new CortexError('INVALID_INPUT');
  }
  return time.getTime();
}

export function identityFrom(value: unknown): Identity {
  const config = object(value);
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
