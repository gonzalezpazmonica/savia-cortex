# G2 plan — MCP stdio, by slice

**Status:** S1 to S4 and S8 (read side) are granted under [EC-04](../contracts/cycles.md#ec-04--g2-mcp-stdio) ([grant receipt](../contracts/receipts/EC-04-grant.md), 2026-12-08); S5 to S7 are not granted. G2 is IN PROGRESS in the [roadmap](../../ROADMAP.md). The plan claims no acceptance scenario as met: the evidence of each slice is in its pull request and, at the end, in the S8 receipt.

Contract and spec: [SC-003](../specs/SC-003-mcp-stdio.md) (approved 2026-12-02), [MCP contract v0](../contracts/mcp-v0.md) (names and schemas not frozen) and, for proposals, [SC-008](../specs/SC-008-mcp-proposals.md) (PROPOSED).

Items of SC-003 "Acceptance scenarios" are cited by their order in that section: **A1** conforming client; **A2** invalid and oversized payloads; **A3** forged namespace/principal, expired identity, replayed write; **A4** unauthorized id looks like an absent id; **A5** stdout holds only protocol frames; **A6** disconnect within the deadline. Requirements are cited as **Req** with the bullet's first words.

## Starting point

`src/mcp.ts` is a read-only preview. It publishes `cortex_status` and `cortex_search`, opens the store read-only, takes identity from the scope file, checks `expires_at` on every call, and answers with typed `INVALID_INPUT`, `UNKNOWN_TOOL`, `IDENTITY_EXPIRED` and `UNAVAILABLE`. It answers resources, prompts, completion and logging with MethodNotFound. It has no write tool, no `cortex_get`, no cancellation handling, no schema version field and no proposal store. The `Store` has no read-by-id operation.

Existing evidence the slices build on: `tests/mcp.test.ts` (SDK client), `tests/mcp_independent_client.test.ts` (hand-written client, same repository), `tests/mcp_limits.test.ts`, `tests/mcp_stdout_hygiene.test.ts`, `tests/mcp_disconnect.test.ts`, `tests/identity_expiry.test.ts`, `tests/mcp_capability_surface.test.ts`, `tests/mcp_live_visibility.test.ts`.

Each estimate below is a planning guess against the four-hour cycle, not a measurement. A slice that overruns stops under EC-04 and is split. It is not extended.

## Slices

| Slice | Needs | Builds on `src/mcp.ts` as is? |
|---|---|---|
| S1 Real-client conformance | grant for the client choice | **Yes.** Test code and docs only. No change in `src/`. |
| S2 Cancellation and call deadline | S1 | **Partly.** New code in `src/mcp.ts` (small). |
| S3 Versioned envelope and error set | S1 | **No.** Changes tool output shapes. |
| S4 `cortex_get` and equal denial | S3 | **No.** New tool and a new store read. |
| S5 Proposal store | SC-008 approved | **No.** New storage code. No MCP change. |
| S6 Proposal tools over MCP | S3, S5 | **No.** New tools, and the server gains a write handle (decision 1 of SC-008). |
| S7 Operator acceptance channel and status | S5, S6 | **No.** CLI code, and the status tool if SC-008 decision 4 keeps it. |
| S8 Acceptance run and receipt | all granted slices | **Yes**, runs the server as it stands then. Scripts and docs. |

S1 to S4 need no SC-008 decision and cover the read side. S5 to S7 are blocked until the owner approves SC-008 and answers its four decisions.

### S1 — Real-client conformance on the preview

- **Covers:** A1 (initialize, discovery, scoped read through a third-party client; that client, the inspector 1.0.8, runs on the same SDK as the server, so protocol independence for A1 still rests on the hand-written client in `tests/mcp_independent_client.test.ts`); A5 (stdout purity observed through that client and, byte by byte, on the server's own stdout); Req "Stdio is the only initial transport"; Req "No tool exposes arbitrary filesystem, shell, SQL or URL access" (tool list is checked against an allow-list). Resources stay unsupported: Req "Resource URIs obey the same authorization policy" holds because there are none, and a test pins MethodNotFound.
- **Tests:** `tests/mcp_real_client.test.ts` (new): client launches the server by command line, initializes, lists tools, calls `cortex_status` and `cortex_search`, then exits. It also checks the tool list against the allow-list and a resource list call. Existing `mcp_independent_client.test.ts` and `mcp_capability_surface.test.ts` stay green. Compatibility table in SC-003 gets one row with exact client version, protocol, operations and limits.
- **Dependencies:** a third-party client, only if the owner accepts one (see [Proposed dependencies](#proposed-dependencies)). Without one, the row is written for the hand-written client and says it is not a third-party client.
- **Out:** new tools; cancellation; any host client that needs a model or a network; Savia, Codex, Claude Code and OpenCode stay NOT_TESTED.

### S2 — Cancellation and call deadline

- **Covers:** A6 (disconnect within the declared deadline, already shown for idle and in-flight searches in `tests/mcp_disconnect.test.ts`); the cancellation evidence EC-04 asks for (`notifications/cancelled` for an in-flight request); Req "explicit limits" (a per-call deadline).
- **Design point to settle first:** the store uses a synchronous SQLite handle, so a long search blocks the event loop and a cancel notification cannot interrupt it. The slice therefore bounds the work instead: a documented per-call deadline and a work cap, with a typed result when it is hit. It also handles a cancel that arrives for a queued or already finished request without a second response. The slice states what cancellation can and cannot do in the contract. It does not claim to interrupt a running scan.
- **Tests:** `tests/mcp_cancellation.test.ts` (new): cancel before the call is served, cancel after the response, cancel with an unknown request id, deadline hit on a deliberately large synthetic namespace, server still serves afterwards, nothing written to stdout but frames. Extends `mcp_disconnect.test.ts` for disconnect during a deadline-bound call.
- **Dependencies:** S1 harness. No new package.
- **Out:** `cortex_job_status` and `cortex_job_cancel` (no tool in this plan starts background work); progress notifications; interrupting a running SQLite statement.

### S3 — Versioned envelope and typed error set

- **Covers:** Req "versioned schemas, explicit limits and typed errors"; A2 (invalid and oversized payloads rejected before retrieval, re-proved on the new shapes); A5 on the new outputs.
- **Work:** add `schema_version` to every tool output as the [common response](../contracts/mcp-v0.md#common-response) describes, publish one error table (code, JSON-RPC or tool-result form, effect), and keep the closed input schemas. Moving to the new shape is a schema version change for the preview and is recorded as one.
- **Tests:** update `mcp_mutation_survivors.test.ts` (published schemas are closed and match the enforced bounds); new `tests/mcp_error_table.test.ts` reaches every code in the table at least once and checks that no error body carries payload text, paths or other namespaces; a docs test ties the table in the contract to the codes in `src/mcp.ts`.
- **Dependencies:** S1. Schema validation in tests may use a validator (see dependencies).
- **Out:** new tools; renaming existing tools; freezing the contract. The contract stays "proposed" until the owner says otherwise.

### S4 — `cortex_get` and equal denial

- **Covers:** A4 (unauthorized id and absent id give the same visible shape); A3 for read tools (forged namespace or principal argument rejected without disclosure; expired identity refuses `cortex_get`); Req "ACL checks precede lookup, ranking, explanation and pagination".
- **Work:** a read-by-id operation in `Store` that filters by namespace in the query itself, and the `cortex_get` tool with a closed schema (`record_id` only). Withdrawn records come back redacted as in normal reads.
- **Tests:** `tests/mcp_get.test.ts` (new): own record, absent id, id of a record in another namespace and a withdrawn record (byte-identical error for the absent and foreign cases, including timing-independent fields), forged `namespace` and `principal` arguments, expired identity, id length and charset limits. Extends `fts_namespace_isolation.test.ts` style fixtures.
- **Dependencies:** S3 envelope.
- **Out:** `cortex_context` and `cortex_explain` from the MCP contract (see [Not scheduled](#not-scheduled)); listing or pagination of records.

### S5 — Proposal store (blocked on SC-008)

- **Covers:** Req "Mutations are staged proposals requiring provenance, idempotency key and expected version" at the storage layer; the storage half of A3 ("replayed write … without duplicate effects"). Shape follows SC-008 decision 1, as the owner answers it. Under the recommended option the store is a separate file the MCP process can write and the main database stays read-only.
- **Tests:** `tests/proposal_store.test.ts` (new): idempotent replay returns the original receipt, same key with another payload is `CONFLICT`, same key for another principal or namespace is independent, quota and size ceilings from SC-008, immutability of stored proposals, refusal to start when both paths name the same file, file modes.
- **Dependencies:** SC-008 approved with decisions 1 and 3; S3 error table.
- **Out:** MCP tools; acceptance; export and restore of proposals (SC-008 open question).

### S6 — Proposal tools over MCP (blocked on SC-008)

- **Covers:** A3 in full for writes (forged namespace/principal, expired identity including an identical replay after expiry, replayed write); A2 on write payloads; Req "Identity comes from configured process/client context"; the order of checks in SC-008.
- **Tests:** `tests/mcp_propose.test.ts` (new): both tools through the real client, every SC-008 error code, size limits, the database bytes of the main store unchanged after a proposal session (an extension of the existing "MCP-only session leaves the database unchanged" test), no tool or argument can accept or reject.
- **Dependencies:** S3, S5.
- **Out:** accepting or rejecting; promotion; any state change in the canonical records.

### S7 — Acceptance channel and proposal status (blocked on SC-008)

- **Covers:** the part of the SC-003 Requirements and SC-008 user scenario that says only a local channel accepts: Req "Mutations are staged proposals". Also A3 for the apply step (no duplicate effect after a crash and repeat).
- **Tests:** `tests/proposals_cli.test.ts` (new): list, show, accept bound to the payload hash, reject, accept with a stale version → `FAILED` with no change, repeat after a simulated crash applies once, no MCP tool reaches the same function. `cortex_proposal_status` tests only if SC-008 decision 4 keeps it.
- **Dependencies:** S5, S6; the channel chosen in SC-008 decision 2.
- **Out:** a signed approval credential unless the owner picks that option; multi-user approval.

### S8 — Acceptance run and receipt

- **Covers:** the whole of the [EC-04 outputs](../contracts/cycles.md#ec-04--g2-mcp-stdio): runs every granted slice's tests, then the real-client scenario inside a network namespace (`unshare --user --map-current-user --net`, as `scripts/test_offline.sh` does), and writes the execution receipt with commit, OS, architecture, client and protocol versions, commands, results, misses and deviations. Updates the SC-003 compatibility table and the clients that stay NOT_TESTED.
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
