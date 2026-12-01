# MCP server contract v0

**Status:** proposed; names and schemas are not frozen.

## Transport and boundary

The first transport is stdio, launched explicitly by the local owner. Standard output is reserved for protocol messages. Remote HTTP, multi-user identity and public exposure are out of scope until a separate authentication, TLS, authorization and threat contract is approved.

## Disconnect

A disconnect is end of input on stdin or a failed write to stdout, for example when the client exits. The server then stops accepting requests, drops responses still in flight, closes the store and exits with status 0 within **2000 ms**. It records `{"event":"SHUTDOWN","store":"closed"}` on stderr. If shutdown stalls, the server forces exit with status 1 and `SHUTDOWN_DEADLINE` at 1500 ms. The read-only preview has no work to checkpoint. Future write tools must checkpoint or roll back within the same deadline.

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

## Expired identity

When the scope file carries `expires_at` and it has passed, a tool call returns the error `IDENTITY_EXPIRED` and reads no data. The input checks run first: a call that carries a `task` field is refused with `INVALID_INPUT` before the identity is looked at, so it never reports `IDENTITY_EXPIRED`. No data is read either way.

## Common response

`{schema_version, request_id, status, data, provenance, warnings, receipt_ref}`. Errors are typed and do not reveal the existence of unauthorized objects. Inputs and outputs are bounded and schema validated.

## Authorization and integrity

Identity derives from the configured process/client boundary, not a model-supplied principal field. Apply ACL before search and ranking. Writes require an explicit scope, idempotency key and expected version. Tool annotations and prompt text are not enforcement. Client interoperability is `SUPPORTED`, `LIMITED`, `NOT_TESTED` or `BLOCKED` per client/version and is never inferred from protocol compatibility alone.
