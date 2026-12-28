import { HANG_MS } from './support/hang.ts';
import { RESTORE_WAIT_MS } from '../src/restore_lock.ts';
import { BUSY_TIMEOUT_MS } from '../src/store.ts';

// Time budget of the CLI race tests. Kept in one module so a test can check that it covers
// the worst case of the store (review r1 P2-4).
// Node needs a moment to boot and block on stdin in src/cli.ts.
export const STARTUP_MS = 1200;
export const SLACK_MS = 2000;
// Worst case of one round: boot, a wait for the restore lock when the store opens and again
// before BEGIN IMMEDIATE, then the whole busy_timeout in the window those waits cannot close,
// plus slack for the commits themselves.
export const roundBudget = STARTUP_MS + 2 * RESTORE_WAIT_MS + BUSY_TIMEOUT_MS + SLACK_MS;
// The races take the cap against hangs like any other test; race_budget.test.ts checks that it still
// covers the worst wait of the store.
export const CHILD_TIMEOUT_MS = HANG_MS;
export const RACE_ROUNDS = 3;
export const RACE_TIMEOUT_MS = HANG_MS;
export const EXPORT_ROUNDS = 2;
export const EXPORT_RACE_TIMEOUT_MS = HANG_MS;
