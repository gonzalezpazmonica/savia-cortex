# SC-003-A4: cortex_context, cortex_explain and the state of a note

**Status:** PROPOSED

## What changes

- Two read-only tools, both at schema version `"2"`. `cortex_context` publishes the read of [`cortex context`](../contracts/context-v0.md) and `cortex_explain` that of [`cortex claims explain`](../contracts/claims-v0.md), with closed input and output ([contract](../contracts/mcp-v0.md#cortex_context)).
- `cortex_get` moves to `"4"` and says `status`: `current`, `condition_not_met`, `replaced` or `withdrawn`. A note that waits for a condition has its text.
- `records` of `cortex_status` counts the notes in force by the rule of every read, so a note that waits for a condition is no longer counted.
- The instructions of the server add: when you start a task, call `cortex_context`.
- `cortex_explain` leaves out `withdrawal_reasons` and `conditions_not_met`, whatever their cause: a list that was empty only after a withdrawal would tell of it.
- `cortex_explain` answers `NOT_FOUND`, as for an absent id, for a claim whose withdrawal has not been recomputed. The terminal says `denied`, a state that would name a claim that cannot be served. `cortex_context` already leaves such a claim out.
- The work cap of `cortex_context` counts the whole call, not each search.

## Why

The assistant could not ask for the context of a task or for what a claim rests on, though both reads existed. `cortex_get` gave a note whose condition had fallen as `text: null`, which its own description reads as withdrawn: the assistant could tell the person that something was withdrawn when it was only waiting.

## What is lost

- The terminal and MCP no longer say the same of a claim: the reasons of withdrawals are only in the terminal.
- Until a claim is recomputed, the assistant cannot tell it from one that does not exist, and may say that there is none. The terminal says `denied`.
- A client that only accepts version `"3"` of `cortex_get` has to be updated.
- Over MCP a claim that waits does not say what it waits for. The person reads it with `cortex depends`.
- A call of `cortex_context` with several `kinds` counts a note once for each, so it reaches the work cap sooner.
- The description of `cortex_get` no longer tells the assistant to say so when a note was withdrawn or replaced, nor that the id can be that of a cortex_find hit: both went so that it fits its length bound.
- The descriptions published in `tools/list` grow, which every session pays in context.
- A waiting note has its text over `cortex_get`. An assistant that ignores `status` may give it as current.
- Whether an assistant calls these tools when their descriptions say has not been measured.
