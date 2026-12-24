# G2 plan — MCP stdio, by slice

**Status:** S1 to S4 and S8 (read side) are granted under [EC-04](../contracts/cycles.md#ec-04--g2-mcp-stdio) ([grant receipt](../contracts/receipts/EC-04-grant.md), 2026-12-08); S5 is proposed in the [S5 grant receipt](../contracts/receipts/EC-04-S5-grant.md) (pending the operator's review and merge of PR #77); S6 is recorded in the [S6 grant receipt](../contracts/receipts/EC-04-S6-grant.md) (2026-12-23); S5b and S7 are recorded in the [S5b and S7 grant receipt](../contracts/receipts/EC-04-S5b-S7-grant.md) (2026-12-24). G2 is IN PROGRESS in the [roadmap](../../ROADMAP.md). The plan claims no acceptance scenario as met: the evidence of each slice is in its pull request and, at the end, in the S8 receipt.

Contract and spec: [SC-003](../specs/SC-003-mcp-stdio.md) (approved 2026-12-02), [MCP contract v0](../contracts/mcp-v0.md) (names and schemas not frozen) and, for proposals, [SC-008](../specs/SC-008-mcp-proposals.md) (APPROVED 2026-12-09).

Items of SC-003 "Acceptance scenarios" are cited by their order in that section: **A1** conforming client; **A2** invalid and oversized payloads; **A3** forged namespace/principal, expired identity, replayed write; **A4** unauthorized id looks like an absent id; **A5** stdout holds only protocol frames; **A6** disconnect within the deadline. Requirements are cited as **Req** with the bullet's first words.

## Starting point

`src/mcp.ts` is a read-only preview. It publishes `cortex_status` and `cortex_search` (S4 adds `cortex_get`), opens the store read-only, takes identity from the scope file, checks `expires_at` on every call, and answers with typed `INVALID_INPUT`, `UNKNOWN_TOOL`, `IDENTITY_EXPIRED` and `UNAVAILABLE`. It answers resources, prompts, completion and logging with MethodNotFound. It has no write tool, no `cortex_get`, no cancellation handling, no schema version field and no proposal store. The `Store` has no read-by-id operation.

Existing evidence the slices build on: `tests/mcp.test.ts` (SDK client), `tests/mcp_independent_client.test.ts` (hand-written client, same repository), `tests/mcp_limits.test.ts`, `tests/mcp_stdout_hygiene.test.ts`, `tests/mcp_disconnect.test.ts`, `tests/identity_expiry.test.ts`, `tests/mcp_capability_surface.test.ts`, `tests/mcp_live_visibility.test.ts`.

Each estimate below is a planning guess against the four-hour cycle, not a measurement. A slice that overruns stops under EC-04 and is split. It is not extended.

## Slices

| Slice | Needs | Builds on `src/mcp.ts` as is? |
|---|---|---|
| S1 Real-client conformance | grant for the client choice | **Yes.** Test code and docs only. No change in `src/`. |
| S2 Cancellation and call deadline | S1 | **Partly.** New code in `src/mcp.ts` (small). |
| S3 Versioned envelope and error set | S1 | **No.** Changes tool output shapes. |
| S4 `cortex_get` and equal denial | S3 | **No.** New tool and a new store read. |
| S5 Proposal store | SC-008 approved (2026-12-09) | **No.** New storage code. No MCP change. |
| S6 Proposal tools over MCP | S3, S5 | **No.** New tools, and the server gains a write handle (decision 1 of SC-008). |
| S7 Operator acceptance channel and status | S5, S6 | **No.** CLI code, and the status tool if SC-008 decision 4 keeps it. Granted on 2026-12-24 with S5b ([receipt](../contracts/receipts/EC-04-S5b-S7-grant.md)). |
| S8 Acceptance run and receipt | all granted slices | **Yes**, runs the server as it stands then. Scripts and docs. |

S1 to S4 need no SC-008 decision and cover the read side. SC-008 was approved on 2026-12-09 with its four decisions, so S5 to S7 are no longer blocked by it. The EC-04 grant receipt of 2026-12-08 covers the read side; S5 to S7 have receipts of their own (see the status line).

### S1 — Real-client conformance on the preview

- **Covers:** A1 (initialize, discovery, scoped read through a third-party client; that client, the inspector 1.0.8, runs on the same SDK as the server, so protocol independence for A1 still rests on the hand-written client in `tests/mcp_independent_client.test.ts`); A5 (stdout purity observed through that client and, byte by byte, on the server's own stdout); Req "Stdio is the only initial transport"; Req "No tool exposes arbitrary filesystem, shell, SQL or URL access" (tool list is checked against an allow-list). Resources stay unsupported: Req "Resource URIs obey the same authorization policy" holds because there are none, and a test pins MethodNotFound.
- **Tests:** `tests/mcp_real_client.test.ts` (new): client launches the server by command line, initializes, lists tools, calls `cortex_status` and `cortex_search`, then exits. It also checks the tool list against the allow-list and a resource list call. Existing `mcp_independent_client.test.ts` and `mcp_capability_surface.test.ts` stay green. Compatibility table in SC-003 gets one row with exact client version, protocol, operations and limits.
- **Dependencies:** a third-party client, only if the owner accepts one (see [Proposed dependencies](#proposed-dependencies)). Without one, the row is written for the hand-written client and says it is not a third-party client.
- **Out:** new tools; cancellation; any host client that needs a model or a network; Savia, Codex, Claude Code and OpenCode stay NOT_TESTED.

### S2 — Cancellation and call deadline

- **Status:** built in its own pull request under the [EC-04 grant](../contracts/receipts/EC-04-grant.md) (decision 3). Evidence is in that pull request, not claimed here as an acceptance result.
- **Scenarios of SC-003 it covers:** **A6** (a disconnect while deadline-bound scans are queued still exits within 2000 ms; idle and in-flight searches were already covered by `tests/mcp_disconnect.test.ts`); **A5** (stdout still holds only frames when a limit is hit or a request is cancelled); Req "explicit limits" (per-call deadline and work cap); the cancellation evidence EC-04 asks for. It does not claim A1 to A4.
- **What it does:** a per-call deadline (`CORTEX_MCP_DEADLINE_MS`, default 5000 ms) and a work cap (`CORTEX_MCP_WORK_CAP`, default 100000 rows examined), both read at startup and validated. Hitting either gives a typed tool error (`DEADLINE_EXCEEDED`, `WORK_CAP_EXCEEDED`) with no data. `notifications/cancelled` is honored between requests. Contract text: [Call limits and cancellation](../contracts/mcp-v0.md#call-limits-and-cancellation).
- **What it cannot do (stated, not hidden):** the store uses a synchronous SQLite handle, so a running scan is never interrupted and the deadline is checked when the statement returns. The work cap is what bounds the scan itself: it is counted before the scan, up to cap+1 rows. A cancel can skip a request that has not started (same input chunk); it cannot stop one that is running, and a late cancel is ignored. The deadline starts when the handler reaches the store, so time a request waited in the input is not counted.
- **Tests:** `tests/mcp_cancellation.test.ts` (new, hand-written client): defaults and bounds, invalid setting stops startup, normal call unchanged, deadline hit on a 60000-row namespace, work cap hit and exact-boundary, identity expiry still first, cancel of a pending request and of a pending large scan, late, unknown, string-id and repeated cancels ignored, id reuse, disconnect during deadline-bound calls. `tests/mcp_real_client.test.ts` gains two cases: the third-party client sees both typed errors and an unchanged normal answer. That client cannot send a cancellation (one method per process), so cancellation evidence comes from the hand-written client only.
- **Dependencies:** S1 harness. No new package.
- **Out:** `cortex_job_status` and `cortex_job_cancel` (no tool in this plan starts background work); progress notifications; interrupting a running SQLite statement; limits on tools other than `cortex_search` (`cortex_status` does no store work).

### S3 — Versioned envelope and typed error set

- **Status:** built in its own pull request under the [EC-04 grant](../contracts/receipts/EC-04-grant.md), stacked on S2. Evidence is in that pull request, not claimed here as an acceptance result.
- **Covers:** Req "versioned schemas, explicit limits and typed errors"; A2 (invalid and oversized payloads rejected before retrieval, re-proved on the new shapes); A5 on the new outputs. It does not claim A1, A3, A4 or A6.
- **What it does:** every tool output is an envelope `{schema_version: "1", status: "ok", data, warnings: []}`; each `outputSchema` pins the version and is closed, and each tool declares `_meta.schema_version`. The shared definitions live in `src/mcp_schema.ts`. One closed error table (six codes: `INVALID_INPUT`, `UNKNOWN_TOOL`, `IDENTITY_EXPIRED`, `UNAVAILABLE`, `DEADLINE_EXCEEDED`, `WORK_CAP_EXCEEDED`, each with its form and effect) is published in the [contract](../contracts/mcp-v0.md#error-table). Moving the preview to the envelope is recorded as a schema version change. Contract text: [Schema version](../contracts/mcp-v0.md#schema-version).
- **Deliberate limits (stated, not hidden):**
  - `request_id`, `provenance` and `receipt_ref` of the common response are not shipped: a read has no receipt or provenance, and the JSON-RPC id correlates the call. They come with the write tools.
  - Error answers keep the forms they had (JSON-RPC -32602 with `data.code`, or a tool result with the code as text). They are not wrapped, so a refusal carries no `structuredContent`. The third-party client prints the JSON-RPC code and message but not `data`, so the typed `data.code` is observed with the hand-written client only.
  - `NOT_FOUND` (A4) was listed as reserved for S4 and not emitted in S3 (S4 now emits it). Replayed writes (A3) need a write tool and are outside the read-side grant. Both stay open.
- **Tests:** `tests/mcp_envelope.test.ts` (new): the envelope on both tools, text mirrors structure, published schemas are closed and versioned, the SDK client validates both outputs. `tests/mcp_error_table.test.ts` (new): every code reached through the wire in its declared form, no error body carries payload text, a path, another namespace or storage detail, a server that keeps serving after each error, A2 payloads, and the contract table tied to `src/mcp_schema.ts`. `tests/mcp_real_client.test.ts` gains three cases (envelope and schemas, typed denials, expired identity) with the third-party client, no network. Existing tests moved from the bare shape to `data`. The tests were committed failing before the change.
- **Dependencies:** none. The validator the plan floated (`ajv`) was not declared: the SDK client validates `structuredContent` against the published `outputSchema` and the tests assert the schemas' keys by hand.
- **Out:** new tools; renaming existing tools; freezing the contract. The contract stays "proposed" until the owner says otherwise.

### S4 — `cortex_get` and equal denial

- **Status:** built in its own pull request under the [EC-04 grant](../contracts/receipts/EC-04-grant.md), stacked on S3. Evidence is in that pull request, not claimed here as an acceptance result. A1, A2 (beyond the new tool's own bounds), A5 and A6 are not claimed by this slice.
- **Covers:** A4 (unauthorized id and absent id give the same visible shape); A3 for read tools (forged namespace or principal argument rejected without disclosure; expired identity refuses `cortex_get`); Req "ACL checks precede lookup, ranking, explanation and pagination".
- **Work:** a read-by-id operation in `Store` that filters by namespace in the query itself, and the `cortex_get` tool with a closed schema (`record_id` only). Withdrawn records come back redacted as in normal reads.
- **Tests:** `tests/mcp_get.test.ts` (new): own record, absent id, id of a record in another namespace and a withdrawn record (byte-identical error for the absent and foreign cases, including timing-independent fields), forged `namespace` and `principal` arguments, expired identity, id length and charset limits. Extends `fts_namespace_isolation.test.ts` style fixtures.
- **What it does:** `Store.execute(scope, 'get', {record_id})` selects by `namespace=? AND id=?`, so a foreign row is never read, and throws `NOT_FOUND` for an absent and a foreign id alike. `cortex_get` takes `record_id` only (1 to 128 characters of `A-Z a-z 0-9 . _ : -`, enforced by the server and published as `pattern`) and answers in the S3 envelope with the seven fields of a record; a withdrawn record has `text: null`. `NOT_FOUND` moves from reserved to the emitted set (seven codes, tool-result form, no stderr diagnostic). Contract text: [cortex_get](../contracts/mcp-v0.md#cortex_get).
- **Deliberate limits (stated, not hidden):** equal denial is about the visible bytes; response time is not measured. The id charset is narrower than what the store accepts, so a restored record with another character in its id cannot be fetched (search still lists it). `NOT_FOUND` has no `structuredContent`, like the other refusals. Replayed writes (A3) stay open: they need a write tool.
- **Tests:** also `tests/mcp_real_client.test.ts` gains three cases with the third-party client (own record, byte-identical `NOT_FOUND` for absent and foreign ids, forged arguments and expired identity); `tests/mcp_error_table.test.ts` reaches `NOT_FOUND` through the wire; tool-list assertions in existing tests now expect three tools; `tests/mcp_limits.test.ts` no longer uses `cortex_get` as an example of an unknown tool. The tests were committed failing before the change.
- **Dependencies:** S3 envelope.
- **Out:** `cortex_context` and `cortex_explain` from the MCP contract (see [Not scheduled](#not-scheduled)); listing or pagination of records.

### S5 — Proposal store (SC-008 approved)

- **Covers:** Req "Mutations are staged proposals requiring provenance, idempotency key and expected version" at the storage layer; the storage half of A3 ("replayed write … without duplicate effects"). Shape follows SC-008 decision 1 (option A, decided 2026-12-09): the store is a separate file the MCP process can write and the main database stays read-only.
- **Tests:** `tests/proposal_store.test.ts` (new): idempotent replay returns the original receipt, same key with another payload is `CONFLICT`, same key for another principal or namespace is independent, quota and size ceilings from SC-008, immutability of stored proposals, refusal to start when both paths name the same file, file modes.
- **Dependencies:** SC-008 approved with decisions 1 and 3; S3 error table.
- **Out:** MCP tools; acceptance; export and restore of proposals (SC-008 open question).

### S6 — Proposal tools over MCP (SC-008 approved)

- **Status:** built on its own branch under the [S6 grant receipt](../contracts/receipts/EC-04-S6-grant.md). Contract: [MCP proposal tools](../contracts/mcp-v0-proposals.md), which also lists what this slice leaves open. No acceptance criterion is claimed as met here.
- **Covers:** A3 in full for writes (forged namespace/principal, expired identity including an identical replay after expiry, replayed write); A2 on write payloads; Req "Identity comes from configured process/client context"; the order of checks in SC-008.
- **Tests:** `tests/mcp_propose.test.ts` (new): both tools through the real client, every SC-008 error code, size limits, the database bytes of the main store unchanged after a proposal session (an extension of the existing "MCP-only session leaves the database unchanged" test), no tool or argument can accept or reject.
- **Dependencies:** S3, S5.
- **Out:** accepting or rejecting; promotion; any state change in the canonical records.

### S7 — Acceptance channel and proposal status (SC-008 approved)

- **Covers:** the part of the SC-003 Requirements and SC-008 user scenario that says only a local channel accepts: Req "Mutations are staged proposals". Also A3 for the apply step (no duplicate effect after a crash and repeat).
- **Tests:** `tests/sc008_s7_cli.test.ts`, `tests/sc008_s7_mcp.test.ts` and `tests/sc008_s7_crash.test.ts` (new): list, show, accept bound to the payload hash, reject, accept with a stale version → `FAILED` with no change, repeat after a simulated crash applies once, no MCP tool reaches the same function. `cortex_proposal_status` tests only if SC-008 decision 4 keeps it.
- **Dependencies:** S5, S6; the channel chosen in SC-008 decision 2.
- **Out:** a signed approval credential unless the owner picks that option; multi-user approval.

### S8 — Acceptance run and receipt

- **Covers:** the whole of the [EC-04 outputs](../contracts/cycles.md#ec-04--g2-mcp-stdio): runs every granted slice's tests, then the real-client scenario inside a network namespace (`unshare --user --map-current-user --net`, as `scripts/test_offline.sh` does), and writes the execution receipt with commit, OS, architecture, client and protocol versions, commands, results, misses and deviations. Updates the SC-003 compatibility table and the clients that stay NOT_TESTED.
- **Status:** run side built in its own pull request: `scripts/test_g2_acceptance.sh`, `tests/g2_acceptance_script.test.ts`, `tests/g2_acceptance_receipt.test.ts` and the example receipt in `tests/fixtures/`. The execution receipt itself is not written: it needs S2 to S4 merged and runs on `main`.
- **Tests:** a script under `scripts/` that fails if the namespace has an interface besides loopback, plus a test that the receipt names every EC-04 evidence category (as `sc006_acceptance.test.ts` does for G1).
- **Dependencies:** all granted slices merged. G1 met (owner decision, 2026-12-08).
- **Out:** changing the ROADMAP status of G2. The receipt may propose it; the owner decides. A release, HTTP, remote identity and the G2-CIR profiles.

## Not scheduled

The MCP contract also lists `cortex_context`, `cortex_explain`, `cortex_job_status` and `cortex_job_cancel`. No SC-003 acceptance scenario needs them. This plan leaves them out and asks the owner to confirm in the decision packet. If they are wanted, each is a new slice with its own spec section, because their schemas are not defined.

## Proposed dependencies

Proposals only. None is added by this plan. Each needs the owner's review before a slice uses it. Licenses are marked as checked against `package-lock.json` or as **not verified in this cycle**: the check needs the package's own license file at the pinned version.

| Candidate | Use | License | Alternative with no new dependency |
|---|---|---|---|
| `@modelcontextprotocol/inspector` command-line client, as a dev dependency | S1 and S8: a third-party client. It uses the same SDK as the server (1.32.2, deduplicated), so it is not an independent protocol implementation | Read at 1.0.8 in S1: Apache-2.0 plus MIT, and CC-BY-4.0 for documentation (see SC-003) | The hand-written client in `tests/mcp_independent_client.test.ts` carries the protocol independence of A1. It is independent of the SDK but is written in this repository, so the record must call it that and never "third-party". For S8 the option of a client with its own implementation (for example the Python `mcp` package) stays open: EC-04 asks for conformance "against a real client, not only the SDK that the server uses". |
| The `mcp` Python package, in a throwaway virtual environment | S1 and S8: a second implementation of the protocol | Not verified in this cycle | Same as above. It adds Python tooling to the test path, which is a cost. |
| `ajv` 8.20.0, declared as a dev dependency | S3: check tool outputs against the published `outputSchema` | MIT (`package-lock.json`). Already installed as a dependency of the SDK, so a declared pin changes no installed bytes | Check key sets and types by hand against the closed schemas. More code and a weaker guarantee. |

The server itself keeps `@modelcontextprotocol/sdk` 1.32.2 (MIT, in the lockfile) and Node built-ins. No slice needs a new runtime dependency.
