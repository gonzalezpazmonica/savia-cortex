// The permit of EC-03 and what it caps, shared by the measurement harnesses of research/prototypes.
// Taken from the harness of SC-016. Not product code.
import { appendFileSync, existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export type Consumption = {tokens: number; requests: number; cost: number};
export type Grant = {max_sessions: number; model: string; pilot?: boolean; provider: string; purpose: string;
  expires: string; max_requests: number; max_tokens: number; currency: string; max_cost: number;
  max_session_cost: number;
  /** The most one session may take, when the harness holds it to that: then it is what an unreported one costs. */
  max_session_tokens?: number};

/** Reads a permit and refuses it unless it grants everything EC-03 asks. `bound` checks what it is tied to. */
export function readGrant<T extends Grant>(path: string, caps: {full: number; pilot: number},
  bound: (permit: T) => void): T {
  const permit = JSON.parse(readFileSync(path, 'utf8')) as T;
  const cap = permit.pilot === true ? caps.pilot : caps.full;
  if (!Number.isInteger(permit.max_sessions) || permit.max_sessions < 1 || permit.max_sessions > cap) {
    throw new Error(`BLOCKED: permit needs max_sessions from 1 to ${cap}`);
  }
  if (typeof permit.model !== 'string' || !permit.model) throw new Error('BLOCKED: permit names no model');
  bound(permit);
  for (const name of ['provider', 'purpose'] as const) {
    if (typeof permit[name] !== 'string' || !permit[name]) throw new Error(`BLOCKED: permit names no ${name}`);
  }
  if (!(Date.parse(permit.expires) > Date.now())) throw new Error('BLOCKED: permit expired, or with no date in expires');
  for (const name of ['max_tokens', 'max_requests'] as const) {
    if (!Number.isInteger(permit[name]) || permit[name] < 1) throw new Error(`BLOCKED: permit needs ${name}`);
  }
  // `claude` reports money in USD, so no other currency can be counted.
  if (permit.currency !== 'USD') throw new Error('BLOCKED: permit needs currency "USD"');
  if (!(permit.max_session_cost > 0 && permit.max_cost >= permit.max_session_cost)) {
    throw new Error('BLOCKED: permit needs max_cost, and max_session_cost no greater than it');
  }
  return permit;
}

/** Tokens and money as the result reports them; a request is one assistant message id. Undefined if unreported. */
export function consumed(events: any[], result: any): Consumption | undefined {
  const count = (usage: any, names: string[]) => names.reduce((sum, name) => sum + (Number(usage?.[name]) || 0), 0);
  const models = Object.values(result?.modelUsage ?? {});
  const tokens = models.length ?
    models.reduce<number>((sum, usage) => sum + count(usage,
      ['inputTokens', 'outputTokens', 'cacheReadInputTokens', 'cacheCreationInputTokens']), 0) :
    count(result?.usage, ['input_tokens', 'output_tokens', 'cache_read_input_tokens', 'cache_creation_input_tokens']);
  if (!tokens) return undefined;
  const requests = new Set(events.filter(event => event.type === 'assistant')
    .map((event, i) => event.message?.id ?? i)).size;
  return {tokens, requests, cost: Number(result.total_cost_usd) || 0};
}

export class SessionFailed extends Error {
  consumption?: Consumption;
  constructor(consumption?: Consumption) {
    super('session failed');
    this.consumption = consumption;
  }
}

// The only lines a ledger may hold. A number is finite and not negative, as `charge` prints it; tokens and
// requests are whole.
const WHOLE = String.raw`\d+(?:e\+\d+)?`;
const NUMBER = String.raw`\d+(?:\.\d+)?(?:e[+-]?\d+)?`;
const ENTRY = new RegExp(`^(?:S \\S.*|C ${WHOLE} ${WHOLE} ${NUMBER})$`);
const readable = (line: string) =>
  ENTRY.test(line) && (line.startsWith('S ') || line.split(' ').slice(1).map(Number).every(Number.isFinite));

/**
 * The lines of a ledger; none if there is no file. A damaged one blocks: what it spent is not known. A file
 * is born with its first `S` line, so one with no bytes was cut to nothing.
 *
 * The limit of this control: it detects accidental damage that shows in the file. It does not detect that
 * both ledgers were deleted, or that both lost whole lines at their end.
 */
function entries(file: string): string[] {
  if (!existsSync(file)) return [];
  const text = readFileSync(file, 'utf8');
  if (!text) throw new Error(`BLOCKED: damaged ledger ${file}, empty`);
  const all = text.split('\n');
  // Every write ends its line, so anything after the last newline was cut short.
  const cut = all.pop() !== '';
  let open = 0; // sessions started and not yet charged
  all.forEach((line, i) => {
    open += line.startsWith('S ') ? 1 : -1;
    if (!readable(line) || open < 0) throw new Error(`BLOCKED: damaged ledger ${file}, line ${i + 1}`);
  });
  if (cut) throw new Error(`BLOCKED: damaged ledger ${file}, line ${all.length + 1}`);
  return all;
}

/**
 * The count of what a permit has spent, kept beside the permit and in `out`: a copy of the permit under
 * another name shares the second. A line `S <label>` before each session and `C <tokens> <requests> <cost>`
 * after it. Without a permit (a simulated run) it counts and caps nothing.
 *
 * Another limit: the two ledgers are tied to the permit's path and to `out`. So
 * a copy of the permit run with another `out` counts apart and may spend up to the caps again.
 * One permit, one path, one folder.
 */
export function ledger(permitPath: string | undefined, out: string, permit: Grant | undefined) {
  const ledgers = permitPath ? [`${permitPath}.used`, join(out, 'sessions.used')] : [];
  const locks: string[] = [];
  const unlock = () => locks.forEach(path => rmSync(path, {force: true}));
  try {
    for (const path of permitPath ? [`${permitPath}.lock`, join(out, 'run.lock')] : []) {
      writeFileSync(path, '', {flag: 'wx'}); // one run per permit, and per --out, at a time
      locks.push(path);
    }
  } catch (error) {
    unlock();
    throw error;
  }
  const lines = (file: string, tag: string) => entries(file).filter(line => line.startsWith(`${tag} `));
  const used = () => Math.max(0, ...ledgers.map(file => lines(file, 'S').length));
  const append = (line: string) => ledgers.forEach(file => appendFileSync(file, line));
  // A session that reported nothing (it died, or the run was killed) is charged its whole share of the caps.
  const share = (): Consumption => ({
    tokens: permit!.max_session_tokens ?? Math.ceil(permit!.max_tokens / permit!.max_sessions),
    requests: Math.ceil(permit!.max_requests / permit!.max_sessions), cost: permit!.max_session_cost});
  const add = (all: Consumption[]) => all.reduce((sum, one) => ({tokens: sum.tokens + one.tokens,
    requests: sum.requests + one.requests, cost: sum.cost + one.cost}), {tokens: 0, requests: 0, cost: 0});
  const spentIn = (file: string) => {
    const known = lines(file, 'C').map(line => line.split(' ').slice(1).map(Number))
      .map(([tokens, requests, cost]) => ({tokens, requests, cost}));
    return add([...known, ...Array.from({length: Math.max(0, lines(file, 'S').length - known.length)}, share)]);
  };
  try {
    ledgers.forEach(entries); // before any session
  } catch (error) {
    unlock();
    throw error;
  }
  // The larger of the two ledgers, measure by measure.
  const spent = (): Consumption => {
    const all = ledgers.map(spentIn);
    const most = (name: keyof Consumption) => Math.max(0, ...all.map(one => one[name]));
    return {tokens: most('tokens'), requests: most('requests'), cost: most('cost')};
  };
  return {
    used, spent, unlock,
    /** True once nothing else may start. Without a permit, never. */
    exhausted: () => {
      if (!permit) return false;
      // Tokens and requests are only known afterwards: the last session may pass them. Money is never
      // started without room for a whole session.
      const total = spent();
      return used() >= permit.max_sessions || Date.now() >= Date.parse(permit.expires) ||
        total.tokens >= permit.max_tokens || total.requests >= permit.max_requests ||
        total.cost + permit.max_session_cost > permit.max_cost;
    },
    start: (label: string) => { if (permit) append(`S ${label}\n`); },
    charge: (consumption?: Consumption) => {
      if (!permit) return;
      const line = (value: Consumption) => `C ${value.tokens} ${value.requests} ${value.cost}`;
      // Money not reported arrives as 0, which tokens cannot cost: charged as the most a session may cost.
      // A report the ledger could not read back counts as no report.
      const reported = consumption &&
        line(consumption.cost === 0 ? {...consumption, cost: permit.max_session_cost} : consumption);
      append(`${reported && readable(reported) ? reported : line(share())}\n`);
    },
  };
}
