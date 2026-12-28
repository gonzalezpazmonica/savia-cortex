# Test deadlines: wait for facts, one cap against hangs

Status: PROPOSED

**Rule for tests.**
- Wait for the fact (the reply, the file, the line a process writes when ready), never for an amount of time.
- The only deadline that ends a hang is `HANG_MS` in `tests/support/hang.ts` (15 minutes; `CORTEX_TEST_HANG_MS` shortens it). No `timeout:` literal elsewhere in `tests/`; `tests/hang_cap.test.ts` watches this.
- A bound on how long something takes goes through `measured()`: the battery reports it, `scripts/measure_timings.sh` asserts it on an idle machine.
- A product deadline that a test does not check is given room (the MCP call deadline, a restore wait).

**Why.** A fixed deadline fails on a busy machine without any defect in the product, so a red run stops meaning something.

**What is lost.** A real hang is reported after minutes instead of seconds. `npm test` no longer fails when the server takes longer than its declared 2 s to exit after a disconnect, or a bounded wait runs long: only the measurement run does. A pause kept to observe that something does *not* happen can, on a slow machine, miss it; it never fails a correct build.

**Not covered.** The product's own fixed waits (busy timeouts of 10 s and 5 s, the 2 s exit) still apply inside tests, and so does the 60 s request timeout of the third-party inspector client.
