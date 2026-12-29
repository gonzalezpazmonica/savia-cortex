import { CortexError } from './errors.ts';

// Per-call limits of the MCP server (G2 slice S2, docs/contracts/mcp-v0.md "Call limits").
// The store handle is synchronous, so neither limit interrupts a running SQLite statement:
// the work cap refuses a search before it scans, and the deadline refuses a result that took too long.
// `find` also looks at the clock between its statements and at every row it walks.
export const DEFAULT_DEADLINE_MS = 5000;
export const MAX_DEADLINE_MS = 60_000;
export const DEFAULT_WORK_CAP = 100_000;
export const MAX_WORK_CAP = 1_000_000;

export type Budget = {deadlineMs: number, workCap: number};

// What one call may still examine, for a read that does more than one search.
export type Tally = {left: number};

export function spend(tally: Tally | undefined, rows: number) {
  if (tally && (tally.left -= rows) < 0) throw new CortexError('WORK_CAP_EXCEEDED');
}

function setting(raw: string | undefined, fallback: number, max: number): number {
  if (raw === undefined) return fallback;
  if (!/^[1-9]\d{0,9}$/.test(raw)) throw new CortexError('INVALID_INPUT');
  const value = Number(raw);
  if (value > max) throw new CortexError('INVALID_INPUT');
  return value;
}

/** Reads CORTEX_MCP_DEADLINE_MS and CORTEX_MCP_WORK_CAP. A bad value is a startup error, never a silent default. */
export function readBudget(env: Record<string, string | undefined>): Budget {
  return {
    deadlineMs: setting(env.CORTEX_MCP_DEADLINE_MS, DEFAULT_DEADLINE_MS, MAX_DEADLINE_MS),
    workCap: setting(env.CORTEX_MCP_WORK_CAP, DEFAULT_WORK_CAP, MAX_WORK_CAP),
  };
}
