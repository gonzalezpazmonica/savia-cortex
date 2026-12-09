# MCP server contract v0

**Status:** proposed; names and schemas are not frozen.

## Transport and boundary

The first transport is stdio, launched explicitly by the local owner. Standard output is reserved for protocol messages. Remote HTTP, multi-user identity and public exposure are out of scope until a separate authentication, TLS, authorization and threat contract is approved.

## Disconnect

A disconnect is end of input on stdin or a failed write to stdout, for example when the client exits. The server then stops accepting requests, drops responses still in flight, closes the store and exits with status 0 within **2000 ms**. It records `{"event":"SHUTDOWN","store":"closed"}` on stderr. If shutdown stalls, the server forces exit with status 1 and `SHUTDOWN_DEADLINE` at 1500 ms. The read-only preview has no work to checkpoint. Future write tools must checkpoint or roll back within the same deadline.

## Call limits and cancellation

Two per-call limits bound `cortex_search`. Both are read once at startup from the environment, and a malformed or out-of-range value makes the server exit with `INVALID_INPUT` (no silent default).

| Variable | Default | Range | Meaning |
|---|---|---|---|
| `CORTEX_MCP_DEADLINE_MS` | 5000 | 1 to 60000 | Longest time the store may spend on one call |
| `CORTEX_MCP_WORK_CAP` | 100000 | 1 to 1000000 | Most rows one search may examine (index candidates, or the namespace rows when it is scanned) |

When a limit is hit the answer is a tool result `{"isError": true, "content": [{"type": "text", "text": "WORK_CAP_EXCEEDED"}]}` or `... "DEADLINE_EXCEEDED"`, with no `structuredContent`, so a refused search cannot be mistaken for a complete or partial one. The work cap is checked before the scan. The deadline is checked after the statement returns: the store handle is synchronous, so a running SQLite statement is **not** interrupted, and a result that arrives late is dropped whole. Diagnostics on stderr carry the code only.

`notifications/cancelled` is honored between requests. A request cancelled before the server starts it (its notification arrives in the same input chunk, or before the handler runs) gets no response and no store read; stderr records `{"event":"CANCELLED_BEFORE_SERVE"}`. A cancel for a running, finished, unknown or already cancelled request is ignored and never produces a second response or an error frame. Nothing else is cancellable: `cortex_job_status` and `cortex_job_cancel` are not built.

## Initial operations

- `cortex_status`: version and redacted health.
- `cortex_search`: scoped search with bounded query, time and result limit.
- `cortex_get`: read authorized objects by stable identifier.
- `cortex_context`: build a bounded, versioned view; no implicit write.
- `cortex_explain`: show evidence, dependencies, conflicts and uncertainty.
- `cortex_observe`: stage an observation with provenance.
- `cortex_propose`: create a candidate diff with `expected_version`.
- `cortex_job_status` / `cortex_job_cancel`: requester-scoped job lifecycle.

Promotion, policy mutation, shell, arbitrary SQL, arbitrary file access and arbitrary URL fetch are excluded.

## Common response

`{schema_version, request_id, status, data, provenance, warnings, receipt_ref}`. Errors are typed and do not reveal the existence of unauthorized objects. Inputs and outputs are bounded and schema validated.

## Identity expiry

The scope file may carry an optional `expires_at` (RFC 3339 UTC with a literal `Z`). Without it the identity does not expire. A malformed value makes the server exit at startup with `INVALID_INPUT`. Any other key in the scope file (anything besides `principal`, `namespace` and `expires_at`, for example a misspelled `expiresAt`) also makes the server exit at startup with `INVALID_INPUT`, so a typo can never leave the identity without expiry. The server checks the clock on every `tools/call`, including unknown tool names. From `expires_at` on, it answers `{"isError": true, "content": [{"type": "text", "text": "IDENTITY_EXPIRED"}]}` and returns no data and does not read the store. Discovery (`tools/list`) keeps answering. The command-line tool refuses the same identity with `{"error":"IDENTITY_EXPIRED"}` before it opens the database.

## Authorization and integrity

Identity derives from the configured process/client boundary, not a model-supplied principal field. Apply ACL before search and ranking. Writes require an explicit scope, idempotency key and expected version. Tool annotations and prompt text are not enforcement. Client interoperability is `SUPPORTED`, `LIMITED`, `NOT_TESTED` or `BLOCKED` per client/version and is never inferred from protocol compatibility alone.
