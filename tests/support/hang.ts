// The one deadline of the suite (docs/specs/test-deadlines.md). It only turns a hang into a failure:
// a slow machine makes a test slower, not red. CORTEX_TEST_HANG_MS shortens it for local work.
import assert from 'node:assert/strict';

const DEFAULT_HANG_MS = 15 * 60_000;

function fromEnv(raw: string | undefined): number {
  if (raw === undefined || raw === '') return DEFAULT_HANG_MS;
  // setTimeout takes at most 2^31 - 1 ms; the outer guards multiply this by a few dozen.
  if (!/^[1-9]\d{0,6}$/.test(raw)) throw new Error('CORTEX_TEST_HANG_MS must be 1 to 9999999 milliseconds');
  return Number(raw);
}

export const HANG_MS = fromEnv(process.env.CORTEX_TEST_HANG_MS);

// Waits for a fact; the clock only ends a wait for something that is never going to happen.
export async function until(fact: () => boolean, what: string): Promise<void> {
  const end = Date.now() + HANG_MS;
  while (!fact()) {
    if (Date.now() > end) throw new Error(`hang: still waiting for ${what}`);
    await new Promise(resolve => setTimeout(resolve, 5));
  }
}

// A bound on how long something takes. The battery only reports it; scripts/measure_timings.sh,
// run on an idle machine, asserts it.
export function measured(t: {diagnostic(message: string): void}, took: number, boundMs: number, label: string): void {
  t.diagnostic(`${label}: ${Math.round(took)} ms (bound ${boundMs} ms)`);
  if (process.env.CORTEX_TEST_MEASURE === '1') assert.ok(took <= boundMs, `${label} took ${Math.round(took)} ms`);
}
