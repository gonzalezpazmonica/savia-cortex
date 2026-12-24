# SC-008 — MCP proposals with local acceptance

**Status:** APPROVED (2026-12-09, decision of the owner by interactive question; four decisions taken, see [Decisions](#decisions)) · **Version:** 0.2 · **Amended by:** [annex A1](SC-008-A1-acceptance-gaps.md), approved 2026-12-24 · **Implementation:** store (S5 and S5b), proposal and status tools over MCP (S6 and S7, [contract](../contracts/mcp-v0-proposals.md)) and the local `proposals` commands (S7); no acceptance run or execution receipt yet (S8) · **Gate:** G2 · **Depends on:** SC-003, SC-006, SC-007

[SC-003](SC-003-mcp-stdio.md) requires that "mutations are staged proposals requiring provenance, idempotency key and expected version". It does not say where proposals are stored, who accepts them, or how acceptance works. This spec defines that contract. Four design decisions were open. The owner took them on 2026-12-09, as recorded in [Decisions](#decisions) and [Minor questions](#minor-questions-decided). The options not chosen stay in the text with their reasons. This approval does not mark any acceptance criterion as met.

## Current state

- The MCP server opens the database read-only ([`src/mcp.ts`](../../src/mcp.ts)) and publishes `cortex_status`, `cortex_search` and `cortex_get`. No MCP tool writes it. Launched with a proposal store, it also publishes the two proposal tools and `cortex_proposal_status`, which write only that store ([contract](../contracts/mcp-v0-proposals.md)).
- Writes go through the local CLI and [`Store.execute`](../../src/store.ts). Idempotency there is keyed by principal, namespace, operation and request key. A replay returns the original receipt, and a different payload under the same key returns `CONFLICT`. A stale revoke returns `STALE_VERSION`.
- Two open pull requests change the MCP boundary. One adds typed `INVALID_INPUT` and `UNKNOWN_TOOL` errors that are raised before storage is read. The other adds the disconnect deadline in the [MCP contract](../contracts/mcp-v0.md). This spec assumes both behaviors and does not repeat them.
- A separate proposed change adds an optional `expires_at` field to the scope file. This spec relies on that field only as described in [Identity expiry](#identity-expiry).

## User scenario

1. A local operator starts the MCP server with a scope file that names one principal and one namespace.
2. An MCP client, which may be driven by a model, proposes one of two changes in that namespace. It can propose recording a new observation, or revoking an existing record at a stated version.
3. The server validates the proposal and stores it as `PENDING`. It returns a receipt. The canonical records do not change.
4. Using a local channel outside MCP, the operator lists pending proposals and inspects one. The operator sees the exact payload, its hash, the claimed provenance and the proposing principal.
5. The operator accepts or rejects the proposal through that channel. Acceptance is bound to the proposal's payload hash. It rechecks version, expiry and namespace inside the transaction that applies the change.
6. Neither the model nor the MCP client can accept, reject or edit a proposal. No MCP tool, argument, resource or prompt can do it.

Out of scope: candidate evaluation and promotion of claims or procedures ([SC-007](SC-007-revisable-decisions.md) steps 4–5), multi-user approval, remote transports and proposals that span namespaces.

## Tool contract

Tool names are provisional, as in the [MCP contract](../contracts/mcp-v0.md). They are written here as `cortex_propose_observe` and `cortex_propose_revoke`. A mapping onto `cortex_observe` / `cortex_propose` in that contract is left to the change that updates it. Every input schema sets `additionalProperties: false`. The input never contains a namespace, principal, state, approver or acceptance field. Identity and namespace come only from the scope file read at launch.

### `cortex_propose_observe`

| Field | Type and limit |
|---|---|
| `text` | string, nonblank, well-formed UTF-8, no NUL, ≤ 64 KiB UTF-8 |
| `provenance.source_ref` | string, nonblank, ≤ 1024 bytes UTF-8 |
| `provenance.observed_at` | RFC 3339 UTC timestamp, same grammar as SC-006 |
| `idempotency_key` | string, nonblank, ≤ 256 bytes UTF-8 |
| `expected_version` | integer, must be `0` (the record must not exist yet; its id is assigned on acceptance) |

### `cortex_propose_revoke`

| Field | Type and limit |
|---|---|
| `record_id` | string, nonblank, ≤ 128 bytes UTF-8 |
| `expected_version` | integer, 1 to 2^53−1 |
| `reason` | string, nonblank, ≤ 1024 bytes UTF-8 |
| `provenance.source_ref` | string, nonblank, ≤ 1024 bytes UTF-8 |
| `provenance.observed_at` | RFC 3339 UTC timestamp |
| `idempotency_key` | string, nonblank, ≤ 256 bytes UTF-8 |

`provenance` is an object with exactly the listed keys. Its content is a claim by the client. It is stored and shown to the operator as *claimed*. The server attaches its own provenance separately: the principal from the scope file, the receive time, and the client name and version declared at MCP initialization. The client name and version are marked untrusted.

### Output (proposal receipt)

```json
{
  "schema_version": 1,
  "proposal_id": "<opaque id>",
  "operation": "observe | revoke",
  "state": "PENDING",
  "payload_hash": "<sha256 hex of the canonical payload>",
  "proposed_at": "<RFC 3339 UTC>",
  "expires_at": "<RFC 3339 UTC or null, depending on decision 3>",
  "receipt": "<opaque id>"
}
```

The receipt describes creation of the proposal only. It never reports a later acceptance or rejection. [Decision 4](#decision-4--what-the-proposer-sees-afterwards) covers how, or whether, the proposer learns the outcome.

### Idempotency

- Bind the key to principal, namespace, tool and `idempotency_key`. Store it with the hash of the canonical payload, meaning every input field except `idempotency_key`.
- An identical replay returns the original receipt byte for byte, in any later proposal state. It creates no new proposal and does not reset expiry.
- A different payload under the same key returns `CONFLICT` and changes nothing.
- The same key used by another principal or namespace is independent.
- Acceptance applies the change to the canonical store with an idempotency key derived from `proposal_id`. Repeating an acceptance after a crash returns the original apply receipt and does not apply the change twice.

### Order of checks

1. Validate the MCP envelope and argument shape, then size limits → `INVALID_INPUT` / `UNKNOWN_TOOL` as JSON-RPC InvalidParams, before any storage access.
2. Check identity validity, including expiry → identity-expiry error before any read or write.
3. Look up idempotency → original receipt or `CONFLICT`.
4. Check the pending quota → `LIMIT_EXCEEDED`.
5. For revoke only: run an advisory read-only check of `record_id` and `expected_version` in the caller's namespace → `NOT_FOUND` or `STALE_VERSION`. An absent record and a record in another namespace give the same response. The binding check repeats at acceptance.
6. Insert the proposal and its idempotency row in one transaction.

### Typed errors

Input errors keep the JSON-RPC InvalidParams shape with `data.code` (`INVALID_INPUT`, `UNKNOWN_TOOL`). Domain outcomes are tool results with `isError: true` and `structuredContent: {"error": "<CODE>"}`:

| Code | When | Effect |
|---|---|---|
| `CONFLICT` | same key, different payload | none |
| `NOT_FOUND` | revoke target absent or outside the namespace | none |
| `STALE_VERSION` | advisory version check fails | none |
| `LIMIT_EXCEEDED` | pending quota or proposal store size reached | none |
| identity-expiry code | scope `expires_at` is in the past | none |
| `UNAVAILABLE` | storage error; detail only as a code on stderr | none, or the whole transaction rolled back |

The error responses never contain payload text, other principals' proposals, or the existence of records outside the namespace.

### Limits

Fixed values are set at implementation. They must be explicit, tested and below these ceilings: 256 pending proposals per principal and namespace, and 64 MiB for the whole proposal store. Proposals are immutable once stored. The proposal store is never exported in a record bundle unless a later spec says so.

### Identity expiry

If the scope file carries `expires_at` and that time has passed, every proposal tool fails at step 2, as does an identical replay. Fail closed: a replay after expiry does not return the original receipt. If the field is absent, there is no expiry. Whether acceptance also requires that the proposer's identity is still valid is decided in [Minor questions decided](#minor-questions-decided): it does.

### Proposal states

`PENDING` → `ACCEPTED` | `REJECTED` | `EXPIRED` | `FAILED`. All four end states are terminal. `FAILED` records an acceptance attempt that the in-transaction recheck refused, for example with `STALE_VERSION`. It stores the code and applies no change. Only the local channel moves a proposal out of `PENDING`. Expiry, if adopted, can do so too.

## Decisions

Each option is described the same way: what it gives, what it costs, and what reverting costs. Each decision records the option the owner chose on 2026-12-09 (interactive question, no grant link recorded). The other options are kept, with their reasons, so a later change can see what was weighed.

### Decision 1 — Where proposals are stored

**Option A: a separate proposal database that the MCP process can write.** The MCP process keeps the main database read-only and opens a second SQLite file for writing.
- For: the MCP process never holds a write handle on records, which keeps today's read-only invariant. The separation can be checked from outside the process (open flags, file modes) and supports the OS probe that [SC-007](SC-007-revisable-decisions.md) requires.
- Against: there are two files to back up and to account for in restore. Acceptance spans two databases. SQLite does not guarantee that a commit across attached databases is atomic in WAL mode, so acceptance must rely on the proposal-derived idempotency key to recover. The server must refuse to start if both paths point to the same file.
- Cost to revert: low. Proposals are short-lived, and moving them into a table in the main database is a one-time copy.

**Option B: a table in the main database, with the MCP process opened for writing.**
- For: there is a single file and a single transaction for state, idempotency and quota. Backup is simpler.
- Against: the MCP process can write `records` and `receipts`. Only code review keeps it out, not the OS or SQLite open flags. This removes the read-only property that current tests and documents rely on and widens the blast radius of any MCP bug.
- Cost to revert: medium. Narrowing back to read-only means splitting the schema and rewriting tests that assume one writable handle.

**Option C: a spool directory with one immutable file per proposal.**
- For: the MCP process needs no database writer at all. The files are easy to inspect.
- Against: quotas, idempotency lookups and races need a custom implementation. It adds path, symlink and partial-write threats from the [threat model](../contracts/threat-model-v0.md#threats-to-test). Restore and listing get slower as the spool grows.
- Cost to revert: low for the data, medium for the code written around the filesystem.

**Decided (2026-12-09): option A.** A separate proposal database that the MCP process can write. The main database stays read-only for the MCP process. The server rejects a proposal-store path that resolves to the main database file (the same path, or a link that resolves to it), and the proposal file is created with a mode only the owner can use.

Recommendation before the decision, kept: Option A, with the server refusing paths that resolve to the main database file, and file modes limited to the owner.

### Decision 2 — Acceptance channel

**Option A: new CLI subcommands in the existing local CLI** (for example `proposals list`, `proposals show`, `proposals accept <id> --hash <payload_hash>`, `proposals reject <id>`).
- For: reuses the existing local write path and scope file. No new dependency. Tests can run fully offline. Binding acceptance to the hash prevents accepting content that differs from what was shown.
- Against: any agent with shell access as the operator's OS user can run the same command. The separation holds only if the model's host has no shell as that user. This must be stated, not assumed.
- Cost to revert: low. The commands are thin wrappers over a store function that other channels can call.

**Option B: a separate administrative command that requires a local approval credential.** The credential is readable only by the operator's OS user or key, and the approval is signed over hash, namespace, expected version and a single-use nonce, as in SC-007 step 5.
- For: real key separation, so an agent sharing the session cannot approve without the credential. It matches the SC-007 promotion design.
- Against: it depends on key management, which the threat model leaves open. Operating it is harder, and the credential can be lost.
- Cost to revert: medium. Approval records and the credential lifecycle would remain to migrate.

**Option C: CLI acceptance that requires an interactive terminal and a typed confirmation of a hash prefix.**
- For: it stops non-interactive automation by accident and adds a deliberate human step.
- Against: a pseudo-terminal defeats it, so it is not a security boundary. It is hard to test without new dependencies.
- Cost to revert: low.

**Decided (2026-12-09): option A.** Commands of the local CLI: `proposals list`, `proposals show`, `proposals accept <id> --hash <payload_hash>` and `proposals reject <id>`. This does not resist an agent that runs with the operator's shell, and the documentation must say so. Option B stays the target for the promotion of [SC-007](SC-007-revisable-decisions.md).

Recommendation before the decision, kept: Option A for G2, documented as not resisting an agent that runs with the operator's shell. Option B stays the target for SC-007 promotion.

### Decision 3 — Expiry of pending proposals

**Option A: no expiry.** Proposals stay `PENDING` until the operator decides.
- For: simplest. No clock dependency and no lost proposals.
- Against: the queue only shrinks when the operator acts, so the quota fills up. An observation can be accepted long after its context changed, and observe has no version to catch that.
- Cost to revert: low. A later TTL can apply to existing rows from their `proposed_at`.

**Option B: fixed TTL set by operator configuration, applied lazily.** For example 7 days. The client cannot set it. When a proposal is listed, shown or accepted after `expires_at`, it moves to `EXPIRED`.
- For: bounded queue and bounded staleness. No background job. Tests can inject the clock.
- Against: the operator can lose proposals they meant to review. The result depends on a correct local clock.
- Cost to revert: low. Removing the TTL leaves terminal `EXPIRED` rows, which can be kept as history.

**Option C: TTL capped by the proposer's identity expiry.** `expires_at = min(proposed_at + TTL, scope expires_at)`.
- For: no proposal outlives the authority of the identity that made it.
- Against: short-lived identities produce proposals that expire almost at once. It couples the meaning of expiry to configuration that may change between launches.
- Cost to revert: low.

**Decided (2026-12-09): option B.** A TTL set by operator configuration (default 7 days), applied lazily. The client cannot set it. The cap of option C is not adopted.

Recommendation before the decision, kept: Option B with a configurable TTL. Whether to add the cap from Option C depends on the open question about the proposer's identity at acceptance.

### Decision 4 — What the proposer sees afterwards

**Option A: nothing beyond the creation receipt.** There is no status tool.
- For: minimal disclosure. The MCP process never reads operator decisions.
- Against: the client cannot learn the outcome and may resubmit with a new key, creating duplicates the operator has to reject.
- Cost to revert: low. Adding a status tool later is additive.

**Option B: a status tool scoped to the same principal and namespace** (provisionally `cortex_proposal_status`). Given `proposal_id`, it returns `state`. After acceptance it also returns the resulting `record_id` and `version`. After failure it returns the error code. It never includes operator notes. An unknown id and another principal's id give the same response.
- For: the client can follow up deterministically, and it removes the reason to resubmit.
- Against: it shows the model when the operator decided and what. Clients will depend on its shape.
- Cost to revert: medium. Removing a published tool breaks those clients.

**Option C: Option B plus an optional rejection note that the operator writes.**
- For: the model gets feedback it can act on.
- Against: text written by the operator flows into model context. That creates a channel for private details and for unintended instructions, and it needs its own bounds and redaction.
- Cost to revert: medium.

**Decided (2026-12-09): option B.** `cortex_proposal_status`, limited to the same principal and namespace, with no operator notes. An unknown id and another principal's id give the same response.

Recommendation before the decision, kept: Option B.

## Minor questions decided

Decided on 2026-12-09, each with the strictest option:

- Acceptance requires that the proposer's identity is still valid when the operator accepts. The accept command checks the scope `expires_at` of the proposing principal and namespace; an expired identity ends the proposal as `FAILED` with the identity-expiry code and changes no record.
- After a rejection or an expiry, the proposal store keeps only the payload hash and the metadata. The payload text is erased in the same transaction that sets the end state.
- A restore or an import of a namespace invalidates the pending proposals of that namespace: they end as `FAILED` with `NAMESPACE_RESTORED`. The proposal store is still not exported.
- An observe proposal carries no reference to a "related record". Such a reference would need its own scope checks and is not part of this contract.

Original questions, kept:

- Does acceptance require that the proposer's identity is still valid when the operator accepts?
- After rejection or expiry, does the proposal store keep the payload text, or only its hash and metadata?
- How do restore and export treat the proposal store? A pending proposal against a restored namespace may target versions that no longer exist.
- Is an observe proposal allowed to carry an operator-visible "related record" reference? That would need its own scope checks.

## Acceptance criteria

All criteria run offline, on synthetic data, with no model and no network. They use the official SDK client from the existing MCP suite, plus the local channel chosen in decision 2. Criteria marked *(D1-A)*, *(D3)* or *(D4-B)* apply because those options were chosen.

1. Tool discovery lists the proposal tools with input and output schemas and `additionalProperties: false`. No MCP tool, resource or prompt accepts, rejects, edits or lists other principals' proposals. Calling an unpublished name such as `cortex_accept_proposal` returns `UNKNOWN_TOOL`.
2. **A proposal never changes records without local acceptance.** Take the namespace export `sha256` and the row counts of `records` and `receipts`. Then submit valid, replayed, conflicting and invalid proposals of both kinds. Afterwards all three values are unchanged and `cortex_search` returns the same hits.
3. Accepting a `PENDING` observe proposal through the local channel, with the matching hash, creates exactly one record. Accepting it a second time, or repeating the acceptance after a simulated crash between apply and state update, creates no second record and returns the original apply receipt.
4. Accepting with a hash that differs from the stored `payload_hash` changes nothing, and the proposal stays `PENDING`.
5. An identical replay returns a byte-identical receipt. The same key with any changed field returns `CONFLICT`. Neither creates a proposal. The same key from a second principal or namespace creates an independent proposal.
6. A revoke proposal whose record moves to another version before acceptance ends `FAILED` with `STALE_VERSION`, and the records are unchanged. Two competing revoke proposals for one version produce exactly one new version.
7. A revoke proposal for a record in another namespace returns the same response shape and code as one for an absent id.
8. **Expired identity blocks proposing.** With `expires_at` in the past in the scope file, both proposal tools fail with the identity-expiry error. An identical replay of a key accepted before expiry also fails. The proposal store and the records are unchanged. An injected clock moves the boundary without sleeping.
9. Arguments with `namespace`, `principal`, `state`, `approved` or any unknown key, oversized fields, and non-object arguments are rejected with `INVALID_INPUT` before any storage access. The test shows this by using a store that fails on open.
10. With the pending quota reached, the next proposal returns `LIMIT_EXCEEDED` and changes nothing. An identical replay of an earlier key still returns its receipt.
11. A rejected, failed or expired proposal cannot be accepted, and the records are unchanged.
12. *(D1-A)* Writing to `records` with the MCP process's database handle fails. The server refuses to start when the proposal store path resolves to the main database file.
13. *(D3)* With an injected clock past `expires_at`, list and accept report `EXPIRED`, and acceptance changes nothing.
14. *(D4-B)* The status tool returns the terminal state to the proposing principal. It returns the same response for an unknown id as for another principal's id.
15. Disconnecting during a proposal call leaves the proposal either committed, so a replay returns its receipt, or absent. Nothing is half-written, and shutdown stays within the deadline in the MCP contract.
16. Stdout carries only protocol frames. Stderr carries only codes, never payload text, provenance values or keys.

## Threats and mitigations

These threats add to the [threat model](../contracts/threat-model-v0.md#threats-to-test) and use its [baseline controls](../contracts/threat-model-v0.md#baseline-controls-to-specify-and-verify).

| New threat | Mitigation | Related threat model entry |
|---|---|---|
| The model or client approves its own proposal through a tool, a forged field or a resource | No acceptance surface in MCP. Unknown keys rejected. Criteria 1 and 9 | Forged identity or approval |
| An agent with the operator's shell runs the acceptance command | Documented limit of decision 2 option A. Option B adds key separation | Forged approval |
| The payload changes between review and acceptance | Proposals are immutable. Acceptance is bound to `payload_hash`. Criterion 4 | Human authorization bound to an exact hash |
| Proposal text targets the human reviewer with persuasion or injection | The local channel shows raw text, hash and claimed provenance, and renders no links or markup. Acceptance is explicit per proposal | Prompt injection or poisoned memory |
| Stale or competing revocations | Advisory check at proposal time. Binding recheck in the apply transaction. Criterion 6 | Version checks |
| Replay duplicates an effect, or a key is reused with new content | Idempotency per identity and tool, plus a proposal-derived apply key. Criteria 3 and 5 | Retried requests duplicate a write |
| The queue floods and exhausts storage | Pending quota and store size cap. Criterion 10 | Resource exhaustion |
| Revoke proposals probe other namespaces | Same denial for absent and foreign ids. Criterion 7 | Cross-namespace disclosure |
| A writable MCP handle widens the blast radius | Decision 1 option A keeps records read-only for MCP. Criterion 12 | Least privilege |
| Forged provenance | The client's provenance is stored as claimed. Server-attached principal and receive time are kept separately | Forged provenance |
| An expired identity keeps proposing | Expiry check before any read or write, including replays. Criterion 8 | Forged or expired identity |
| Unaccepted payloads leak through logs, backups or the status tool | Stderr carries codes only. The proposal store is excluded from record bundles. The status tool returns no payload text. Retention is an open question | Logs or receipts expose source text |
