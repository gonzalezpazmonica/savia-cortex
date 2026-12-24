# MCP proposal tools (contract v0 addendum)

**Status:** proposed, as the [MCP contract](mcp-v0.md) is; names and schemas are not frozen. It describes slice S6 of the [G2 plan](../plans/g2-mcp-stdio.md) under [SC-008](../specs/SC-008-mcp-proposals.md) and the [S6 grant receipt](receipts/EC-04-S6-grant.md). Nothing here accepts or rejects a proposal: that channel (slice S7) is not built.

## Launch

```text
node --experimental-strip-types src/mcp.ts <scope.json> <database> [--proposals <proposal-store>]
```

The two tools exist only when the launch names a proposal store with `--proposals`. Without it the server publishes the read tools alone, their names answer `UNKNOWN_TOOL`, and no file is created. No environment variable publishes them: `CORTEX_PROPOSALS_DB` is read by `restore` only.

The proposal store is a SQLite file of its own, created with mode 0600. The server refuses to start (`INVALID_INPUT`) when the path is the main database, a link or hard link to it or one of its side files, and (`UNAVAILABLE`) when the file is open to group or others. The main database is opened first, read-only, so a missing one creates nothing. `CORTEX_PROPOSAL_TTL_MS` sets the lifetime of new proposals (7 days by default). With `--proposals` the largest input frame grows from the read server's limit to 512 KiB, so that a text within bounds is not cut off by its JSON escaping.

## Tools

`cortex_propose_observe` and `cortex_propose_revoke` take the fields and bounds of the [SC-008 tool contract](../specs/SC-008-mcp-proposals.md#tool-contract). Both input schemas are closed, `provenance` included. No argument names a namespace, a principal, a state or a decision: identity and namespace come from the scope file read at launch. The published `maxLength` values count characters; the server enforces UTF-8 bytes.

Each `outputSchema` declares two closed forms, the success envelope and the refusal `{"error": "<CODE>"}`, because the SDK client validates `structuredContent` on refusals too.

A successful output is the envelope of the [schema version](mcp-v0.md#schema-version) `"1"`, with the SC-008 proposal receipt as `data`. `request_id`, `provenance` and `receipt_ref` of the common response are not shipped: `data.receipt` identifies the receipt, and a replay has to answer the same bytes. A receipt reports the creation only; its `state` is always `PENDING`, also in a replay of a proposal that has since ended.

The server stores, apart from the client's claimed `provenance`, the launch principal, the time it received the call and the client name and version declared at initialization, which are untrusted. A name or version the store cannot hold is left out.

## Order of checks and errors

Shape and size, then identity expiry, then the idempotency key, then the limits, then (revoke only) a read-only check of the record, then the insert. The key, the limits, the check and the insert happen in one transaction of the proposal store. For these two tools the shape is judged before the identity, as SC-008 orders; the read tools keep refusing an expired identity first.

The first two codes are JSON-RPC errors (-32602, `error.data` = `{"code": "<CODE>"}`). The others are tool results `{"isError": true, "structuredContent": {"error": "<CODE>"}, "content": [{"type": "text", "text": "<CODE>"}]}`, as SC-008 states; this differs from the read tools, whose refusals carry no `structuredContent`.

| Code | When |
|---|---|
| `INVALID_INPUT` | The arguments broke the closed schema or a bound, or the call asked for a task. Refused before any storage access. |
| `UNKNOWN_TOOL` | The name is not published: without `--proposals` that includes both tools; with it, any name that would accept, reject or list. |
| `IDENTITY_EXPIRED` | The launch identity is past `expires_at`, also for an identical replay. Nothing is read or written. |
| `CONFLICT` | The same key, under the same principal, namespace and tool, with other content. |
| `LIMIT_EXCEEDED` | 256 pending proposals of this principal and namespace, or the 64 MiB ceiling of the store. A replay still answers. |
| `NOT_FOUND` | Revoke only: the record is absent or belongs to another namespace; both answer the same bytes. |
| `STALE_VERSION` | Revoke only: `expected_version` is not the current one. |
| `UNAVAILABLE` | A storage failure, or the proposal store, or the main database during the revoke check, stayed locked for 500 ms. Nothing is stored; stderr gets the code only. |

## Limits of this slice

- No proposal can be accepted or rejected. Pending ones stay until they expire or a `restore` ends them.
- `restore` ends the pending proposals of a namespace only when `CORTEX_PROPOSALS_DB` names the store in that shell. Without it they stay `PENDING`.
- A proposal that a `restore` ends as `FAILED` keeps its text in the proposal store. SC-008 orders erasure after a rejection or an expiry only.
- A proposal is not tied to one main database. A store reused with another database carries its proposals along.
- A revoke proposal for an already withdrawn record at its current version (2) passes the advisory check, which compares the version only.
- `cortex_status` still reports `reference-read-only`: the records are read-only for this process; the proposal store is not.
- A call waiting for a locked proposal store or main database is not interrupted. A proposal call with nothing ahead of it starts at once, so a disconnect that follows it does not drop it; every other call waits its turn. On a disconnect, proposal calls still queued are dropped without a reply and store nothing: send them again with the same idempotency key.
