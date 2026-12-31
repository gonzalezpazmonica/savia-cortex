# Test deadlines: wait for facts, one cap against hangs

Status: PROPOSED

**Rule for tests.**
- Wait for the fact (the reply, the file, the line a process writes when ready), never for an amount of time.
- The only deadline that ends a hang is `HANG_MS` in `tests/support/hang.ts` (15 minutes; `CORTEX_TEST_HANG_MS` shortens it). No deadline of its own elsewhere in `tests/`: `tests/hang_cap.test.ts` accepts a `timeout` or a timer that fails only when its delay reads as `HANG_MS` or a whole multiple of it. It reads text, so a timer renamed on import or a key built at run time escapes it.
- A test whose length is the amount of work it does (B12: 1500 records and six batches) takes no cap on the whole: each wait it makes is capped, the total is not.
- A bound on how long something takes goes through `measured()`: the battery reports it, `scripts/measure_timings.sh` asserts it on an idle machine. `tests/hang_cap.test.ts` watches for a bound asserted directly and for a file with `measured()` that the script does not run. It reads text, knowing a measured time by its name or its clock; its one exception tells an injected delay of 8 s apart.
- A product deadline that a test does not check is given room (the MCP call deadline, a restore wait). The preload raises the call deadline of the servers from 5 s to 60 s, the most the product accepts (`CORTEX_MCP_DEADLINE_MS`); it cannot be turned off without changing the product. The tests of `DEADLINE_EXCEEDED` set their own.

**The 2 s to exit after a disconnect** (`docs/contracts/mcp-v0.md`) is a bound on a duration, so it is out of the battery like the others: the battery checks that the server exits, with which code and without writing; `scripts/measure_timings.sh` asserts the 2 s. Test titles that name the deadline name the contract, not what `npm test` asserts. No workflow runs the measurement yet.

**The home of the caller.** `npm test`, the acceptance scripts and `scripts/measure_timings.sh` run every test process with a temporary `HOME` and `XDG_STATE_HOME` that hold its state, so a server started with little more than `HOME` finds the state of the test and never `~/.local/state/savia-cortex` of whoever runs them. `tests/home_isolation.test.ts` watches it (with `strace` where it can trace).

**What each process costs.** `tests/support/state_dir.ts` makes every process of the suite load `tests/support/cheap_start.mjs` first, through `NODE_OPTIONS`: V8 no longer optimizes the WebAssembly module with which Node removes the types. What the module answers is the same. A test that gives a child its own `NODE_OPTIONS`, or an environment without it, only loses the saving.

**Why.** A fixed deadline fails on a busy machine without any defect in the product, so a red run stops meaning something.

**What is lost.** A real hang is reported after minutes instead of seconds. `npm test` no longer fails when the server takes longer than its declared 2 s to exit after a disconnect, or a bounded wait runs long: only the measurement run does. A pause kept to observe that something does *not* happen can, on a slow machine, miss it; it never fails a correct build.

**Not covered.** The product's own fixed waits (busy timeouts of 10 s and 5 s, the 2 s exit) still apply inside tests, and so does the 60 s request timeout of the third-party inspector client.
