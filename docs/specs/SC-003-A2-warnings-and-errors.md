# SC-003-A2 — MCP replies say what Cortex knows and how to get out of an error

**Status:** PROPOSED (2026-12-28). The operator decides by merging or not. It accepts no criterion of SC-003, SC-008 or SC-009. It amends the [MCP contract](../contracts/mcp-v0.md) and [its proposal tools](../contracts/mcp-v0-proposals.md).

## What changes

1. **Warnings.** `warnings` is no longer always empty: a list of `{code, count}`, with no identifier, text or path. `WITHDRAWN_BY_LEDGER` (the database is older than its withdrawal ledger; `count` records are hidden), `WITHDRAWAL_LEDGER_DAMAGED` (`count` 1) and `WARNINGS_UNKNOWN` (they could not be read, `count` 1).
2. **Errors.** Codes and forms stay. A tool result error gains a second text item, `retry: …`, `repair: …` or `change: …`. A JSON-RPC error gains `data.action`; `INVALID_INPUT` also `data.field` and `data.rule`, repeated in `message`. Nothing received is repeated.
3. **State.** `cortex_status` reads the database: `can_propose`, `records` (live notes), `pending` (count and up to 20 proposals of this identity with `proposal_id`, operation and expiry, no text; `null` without proposals) and `version`. A database it cannot read answers `UNAVAILABLE`, not `ready`.
4. **Less to ask for.** `limit` is 10 if missing; `observed_at`, the time of the server; `source_ref`, `not declared`; `expected_version` is not needed to save; without `idempotency_key` it comes from the content, so a repeat does not propose twice. After a proposal ends without leaving the note (rejected, expired, failed, or saved and withdrawn since), the same call proposes again, up to 100 times; past that it answers `LIMIT_EXCEEDED` and asks for a new `idempotency_key`.
5. **Schema versions** are per tool. `cortex_status`, `cortex_search`, `cortex_find`, `cortex_get`, `cortex_propose_observe` and `cortex_propose_revoke` move to `"2"`; `cortex_proposal_status` stays `"1"`.

## What a client has to do

A client that required `"1"` and an empty `warnings` must accept `"2"` for the six tools above, read `warnings` as a list (and tell the person when it is not empty), accept the new fields of `cortex_status`, and compare only the first item of an error result, or the `code` of a JSON-RPC error. A client that checks schemas reads them from `tools/list`.

## What is lost

- A client written for `"1"` stops parsing `data` until it is updated.
- Every successful read opens the database and the ledger a second time, to ask for warnings. Its cost has not been measured.
- Notes with `not declared` share a source, so `cortex_find` counts them together and may return a looser match.
- The assistant can tell a busy database from one that needs repair, and sees how many withdrawn records an old copy holds.
- A repeat of a call that the person rejected asks them again.
- With proposals, `cortex_status` is no longer marked read-only: listing may record an outcome already fixed.
