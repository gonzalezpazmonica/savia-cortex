// Runs `meanwhile` once, in the first open that `run` makes, between its wait for a restore and its look at the
// database file.
import { BEFORE_OPEN } from '../../src/open.ts';

export function beforeFileCheck<T>(meanwhile: () => void, run: () => T): T {
  let done = false;
  BEFORE_OPEN.unshift(() => {
    if (done) return;
    done = true;
    meanwhile();
  });
  try { return run(); } finally { BEFORE_OPEN.shift(); }
}
