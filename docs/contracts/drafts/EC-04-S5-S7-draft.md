# DRAFT, UNSIGNED — EC-04 revision for S5 to S7 (proposals with local acceptance)

> **This is a draft. It grants nothing.** No slice, budget or effect is authorized by this file. It becomes a grant only if the operator decides it by interactive question and the decision is recorded in a receipt under `docs/contracts/receipts/`.

> **Update 2026-12-24.** The operator approved SC-008 annex A1 and the rules of PR #87; what that records is in the [grant receipt](../receipts/EC-04-S5b-S7-grant.md). The text below is the draft as it was asked.

**Decision record:** none. **Signed by:** nobody. **Would revise:** [EC-04](../cycles.md#ec-04--g2-mcp-stdio), granted on 2026-12-08 for the read side only.

## State before this draft

- S5 (proposal store) was merged by PR #77 on 2026-12-10. Its [receipt](../receipts/EC-04-S5-grant.md) says that the operator validates it by merging, yet the receipt and `cycles.md` still read "proposed". This revision would record that S5 is granted and merged.
- The store has [gaps](G2-proposal-gaps.md) that S6 and S7 would inherit.

## Entry conditions

1. G1 met and SC-003 approved (both met).
2. SC-008 approved, and **amended** for gaps G1, G2, G4, G5, G6, G7 and G15: erasure on `ACCEPTED` and `FAILED`, the scope file and principal used at acceptance, the binding to one main database and what a restore does to it, and recovery after a crash during acceptance. The text is drafted in [SC-008 annex A1](../../specs/SC-008-A1-acceptance-gaps.md), decision 7 of the operator. Not met.
3. The operator's answers to the [open decisions](operadora-propuestas.md). Not met.
4. No new dependency.
5. PR #84 is merged (`d862ddc`, head `bf5c60b`): `revoke` replies with the withdrawal watermark and `restore` needs the ledger and the watermark. S7 builds on that. Met.

## Scope, one slice per cycle, in this order

| Slice | Content | Closes |
|---|---|---|
| S5 (ratify) | Proposal store as merged | — |
| S5b | Store corrections: erasure, `accept` and `fail` transitions, result columns, receipt check before a proposal ends, database binding and restore mark (also written by `restore` in the main database), migration, size accounting | G1, G2, G3, G6, G7, G9, G15 |
| S6 | `cortex_propose_observe` and `cortex_propose_revoke` over MCP. Listed only when the server is launched with a proposal store and the database has a restore mark | G8, G11 (server) |
| S7 | `proposals list`, `show`, `accept <id> --hash <payload_hash>`, `reject <id>`, and the `cortex_proposal_status` tool | G4, G5, G10, G11 (CLI, installer), G12 |
| S8 (write side) | Acceptance run and execution receipt for S5 to S7 | — |

`accept` of a revoke shows the operator whatever `revoke` itself reports (with PR #84, the withdrawal watermark they must keep).

## Limits

- One active task, up to four working hours per cycle. A slice that does not fit stops and is split, not extended. Ceiling: one cycle each for S5b, S6, S7 and S8.
- Zero paid calls. No outbound network in the acceptance run, proved in a network namespace.
- Synthetic fixtures only. Stdio only. No new runtime or development dependency.
- SC-008 ceilings: 256 pending proposals per principal and namespace, 64 MiB for the store, lifetime 7 days unless the operator configures it.

## Allowed effects

- The MCP process writes **only** the proposal store. The main database stays open read-only.
- The main database changes only through the local CLI, one proposal per command, bound to the payload hash.

## Prohibited

- Any MCP tool, argument, resource or prompt that accepts, rejects, edits or lists proposals.
- Batch acceptance, automatic acceptance, or acceptance by rule, timer or model.
- A model-supplied field that changes identity, namespace, state or expiry.
- HTTP or remote transport, shell, SQL, file or URL access, promotion, policy changes, a release, real inference, private or production data.
- Exporting the proposal store.
- Marking G2 as met, or a host client as `SUPPORTED`, without the evidence for it.

## Stop

The stop conditions of EC-04, plus: any path by which the MCP process can write the main database; proposal text that survives acceptance, rejection, expiry or failure; an acceptance that can be applied twice; a change to the approved SC-008 found necessary during a slice.

## Exit evidence

Per slice: tests that fail without the change and pass with it, and a draft PR for human review. For the whole revision, one execution receipt with the fields of "Execution receipt" and:

- the sixteen acceptance criteria of SC-008, each with its test and result;
- database bytes and export hash of the main database unchanged after a full MCP proposal session;
- proposal text absent from the proposal store file after each of the four final states;
- the same visible answer for an absent id and another principal's id (revoke proposal and status tool);
- crash between apply and state update, then repeat: one record; the same crash followed by expiry, a rejection and a restore before the repeat never leaves the proposal expired, rejected or failed (G15);
- a restore into the same empty database, without `CORTEX_PROPOSALS_DB`, leaves no proposal `PENDING` at the next operation on the store (G7);
- a database without a restore mark: the server lists no proposal tool and creates no proposal store; after one local command and a relaunch it does, and the first acceptance does not end as `NAMESPACE_RESTORED` (G6);
- a third-party MCP client proposing over stdio, and the hand-written client;
- misses and deviations, recorded as such.

## How it is revoked

The operator can revoke at any time by saying so; the decision is recorded as a receipt and no further slice starts.

| Level | Action | Effect |
|---|---|---|
| Stop proposals now | Stop the running server and launch it without the proposal store path | No proposal tools are listed (S6 must provide this). A server that is already running keeps the path it was launched with |
| Stop everything from that identity | Set `expires_at` in the past in the scope file, then stop or restart every running server that uses it | The server reads the scope file only at launch (`src/mcp.ts:83`): until it is restarted, editing the file changes nothing. After the restart every tool call fails. The CLI refuses the same file at once (`src/cli.ts:38`). Pending proposals of that identity end as `FAILED` when acceptance is tried: S7 must record that before the general refusal of the CLI stops the command |
| Discard the queue | With the server stopped and no `proposals` command running, delete the proposal store file and its sidecar files | Pending proposals are gone; records are untouched. A server left running keeps writing to the deleted file, which is no longer visible |
| Undo the code | Revert the slice PRs | The removal of a published tool is recorded as a schema version change. The read tools stay |
| Undo an accepted change | `revoke` an accepted observation | An accepted revoke cannot be undone: the text is gone |
