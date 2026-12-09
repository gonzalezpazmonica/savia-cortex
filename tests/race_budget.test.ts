import assert from 'node:assert/strict';
import { test } from 'node:test';
import { RESTORE_WAIT_MS } from '../src/restore_lock.ts';
import { BUSY_TIMEOUT_MS } from '../src/store.ts';
import {
  CHILD_TIMEOUT_MS, EXPORT_RACE_TIMEOUT_MS, EXPORT_ROUNDS, RACE_ROUNDS, RACE_TIMEOUT_MS, STARTUP_MS,
} from './race_budget.ts';

// A child can wait for a restore lock at open (RESTORE_WAIT_MS), again before BEGIN IMMEDIATE
// (RESTORE_WAIT_MS), and then for busy_timeout in the window the second wait cannot close.
// Written from the store's constants, not from the budget's own formula.
const worstChild = STARTUP_MS + 2 * RESTORE_WAIT_MS + BUSY_TIMEOUT_MS;

test('the per-child timeout covers boot, both restore-lock waits and the busy wait', () => {
  assert.ok(CHILD_TIMEOUT_MS >= worstChild, `child timeout ${CHILD_TIMEOUT_MS} < worst case ${worstChild}`);
});

test('the race tests outlast their rounds in the worst case', () => {
  assert.ok(RACE_TIMEOUT_MS >= RACE_ROUNDS * worstChild, `race timeout ${RACE_TIMEOUT_MS} < ${RACE_ROUNDS} x ${worstChild}`);
  assert.ok(EXPORT_RACE_TIMEOUT_MS >= EXPORT_ROUNDS * worstChild,
    `export race timeout ${EXPORT_RACE_TIMEOUT_MS} < ${EXPORT_ROUNDS} x ${worstChild}`);
});
