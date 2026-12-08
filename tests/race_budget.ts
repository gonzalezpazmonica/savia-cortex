import { BUSY_TIMEOUT_MS } from '../src/store.ts';

// Time budget of the CLI race tests. Kept in one module so a test can check that it covers
// the worst case of the store (review r1 P2-4).
// Node needs a moment to boot and block on stdin in src/cli.ts.
export const STARTUP_MS = 1200;
export const SLACK_MS = 2000;
// Worst case of one round: boot, then a writer that makes the last process wait the whole
// busy_timeout, plus slack for the commits themselves.
export const roundBudget = STARTUP_MS + BUSY_TIMEOUT_MS + SLACK_MS;
export const CHILD_TIMEOUT_MS = roundBudget + 3000;
export const RACE_ROUNDS = 3;
export const RACE_TIMEOUT_MS = RACE_ROUNDS * roundBudget + 3000;
export const EXPORT_ROUNDS = 2;
export const EXPORT_RACE_TIMEOUT_MS = 20_000;
