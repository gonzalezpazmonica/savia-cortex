// The grant EC-03 asks for before any real external inference (docs/contracts/cycles.md). The harness
// reads it, never writes or signs it, and fails closed. Consumption is kept beside the grant, in
// `<grant>.usage.jsonl`, so that another output directory does not start from zero. It is a local file
// of the operator: it is not proof against editing it, deleting it or copying the grant elsewhere.

import { randomUUID } from 'node:crypto';
import { appendFileSync, closeSync, existsSync, openSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { sep } from 'node:path';

// Set aside before each call, and charged whole when the call does not say what it used. The client
// has no cap on tokens or turns: one call can go over what was set aside, and the next does not start.
export const CALL_TOKENS = 200_000;
export const CALL_REQUESTS = 20;
export const CALL_TIMEOUT_MS = 180_000;

// Settings of the client that would send the notes to a provider other than the granted one.
const OTHER_PROVIDERS = ['CLAUDE_CODE_USE_BEDROCK', 'CLAUDE_CODE_USE_VERTEX', 'CLAUDE_CODE_USE_FOUNDRY', 'ANTHROPIC_BASE_URL'];

export type Used = {tokens?: number; turns: number};
export type Permit = {
  // Why no further call may start, or null.
  blocked(): string | null;
  // Charges a call before it starts; the returned function replaces the charge with what it used.
  reserve(): (used: Used) => void;
  // One run at a time per grant; returns the release.
  lock(): () => void;
};

const refuse = (why: string): never => { throw new Error(`EC-03 grant: ${why}; nothing was launched`); };
const count = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) > 0;

function deadlineMs(value: unknown): number {
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/.test(value)) return NaN;
  const ms = Date.parse(value);
  // A day that does not exist would otherwise roll over into a later one.
  return Number.isNaN(ms) || new Date(ms).toISOString().slice(0, 19) !== value.slice(0, 19) ? NaN : ms;
}

export function openGrant(path: string | undefined, repo: string): Permit {
  if (!path) refuse('a real run needs --grant <file> with the written EC-03 grant');
  let file = '';
  let grant: any;
  try {
    file = realpathSync(path!);
    grant = JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    refuse(`cannot read ${path} as JSON`);
  }
  const root = realpathSync(repo);
  if (file.startsWith(root.endsWith(sep) ? root : root + sep)) refuse('the file must be outside the repository');
  if (typeof grant !== 'object' || grant === null || Array.isArray(grant)) refuse('the file is not a JSON object');
  if (grant.provider !== 'anthropic') refuse('`provider` must be "anthropic", the only one this runner calls');
  const deadline = deadlineMs(grant.deadline);
  if (Number.isNaN(deadline)) refuse('`deadline` must be a UTC time as 2027-01-31T18:00:00Z');
  if (!count(grant.maxTokens)) refuse('`maxTokens` must be a positive integer');
  if (!count(grant.requests)) refuse('`requests` must be a positive integer');
  if (grant.currency !== 'USD') refuse('`currency` must be "USD", the currency of --max-usd');
  for (const name of OTHER_PROVIDERS) if (process.env[name]) refuse(`${name} points the client at another provider`);
  if (Date.now() >= deadline) refuse(`expired on ${grant.deadline}`);

  const ledger = `${file}.usage.jsonl`;
  // The last line of a call wins: what it used replaces what was set aside for it.
  const used = () => {
    const calls = new Map<string, {tokens: number; requests: number}>();
    try {
      for (const line of existsSync(ledger) ? readFileSync(ledger, 'utf8').split('\n').filter(Boolean) : []) {
        const entry = JSON.parse(line);
        if (typeof entry.id !== 'string' || !count(entry.tokens) || !count(entry.requests)) throw new Error('bad entry');
        calls.set(entry.id, entry);
      }
    } catch {
      refuse(`the usage record ${ledger} is unreadable`);
    }
    return [...calls.values()].reduce((sum, c) => ({tokens: sum.tokens + c.tokens, requests: sum.requests + c.requests}),
      {tokens: 0, requests: 0});
  };
  const spent = () => {
    const total = used();
    if (total.tokens + CALL_TOKENS > grant.maxTokens) return `tokens (${total.tokens} of ${grant.maxTokens} used)`;
    if (total.requests + CALL_REQUESTS > grant.requests) return `requests (${total.requests} of ${grant.requests} used)`;
    return null;
  };
  const left = spent();
  if (left) refuse(`exhausted: no room for one more call in ${left}`);

  return {
    blocked() {
      // A call is not started if it could still be running at the deadline.
      if (Date.now() + CALL_TIMEOUT_MS > deadline) return `grant deadline ${grant.deadline}`;
      const what = spent();
      return what && `grant ${what}`;
    },
    reserve() {
      const id = randomUUID();
      const charge = (tokens: number, requests: number) =>
        appendFileSync(ledger, JSON.stringify({id, tokens, requests}) + '\n', {mode: 0o600});
      charge(CALL_TOKENS, CALL_REQUESTS);
      return ({tokens, turns}) => charge(count(tokens) ? tokens : CALL_TOKENS, count(turns) && count(tokens) ? turns : CALL_REQUESTS);
    },
    lock() {
      const path = `${ledger}.lock`;
      try {
        closeSync(openSync(path, 'wx', 0o600));
      } catch {
        refuse(`another run holds the lock ${path}; delete it only if none is running`);
      }
      return () => rmSync(path, {force: true});
    },
  };
}
