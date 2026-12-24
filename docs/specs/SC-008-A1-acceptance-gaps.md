# SC-008 annex A1 — What acceptance needs before it is built

**Status:** PROPOSED. DRAFT, not approved by anyone. This annex amends nothing in force: [SC-008](SC-008-mcp-proposals.md) stays APPROVED as written until the operator approves this text. **Entry condition:** the operator grants the slices of the [EC-04 draft](../contracts/drafts/EC-04-S5-S7-draft.md), and asks for this amendment in the [decision page](../contracts/drafts/operadora-propuestas.md). Without it that grant cannot be given: it is an entry condition of the draft.

## Why

The code of S5 and the text of SC-008 leave [gaps](../contracts/drafts/G2-proposal-gaps.md) that acceptance would inherit. Nothing below is implemented.

## Proposed additional text

### G1 Text of an accepted proposal

The transaction that sets `ACCEPTED` erases the payload text in the proposal store. The hash and the metadata stay. This follows from the operator's decision 2 of the decision page (option A); with option B or C this section has to be rewritten.

### G2 Text of a failed proposal

The transaction that sets `FAILED`, for any code, erases the payload text in the same way. After any of the four final states no payload text remains in the proposal store.

### G4 Scope file at acceptance

`proposals accept` takes the scope file the server was launched with. It refuses when the principal or the namespace of that file differ from those of the proposal. When that identity has expired, the proposal ends as `FAILED` with the identity-expiry code.

### G5 Principal that applies the change

The change is always applied with the principal and namespace of the proposal, never with another identity of the operator, so that a repeated acceptance finds the same apply receipt.

### G6 and G7 Main database

The proposal store serves one main database, recognised by two things: the real path of the file, and a restore mark, a random value kept inside the main database. Cortex creates the mark when it opens for writing a database that has none, and every restore replaces it, in the same transaction that writes the records. The mark is not exported. The proposal store records the path and the mark when it is created.

- The proposal store is only created for a database that already has a mark, so the first mark a store sees is never read as a restore. The MCP server opens the database read-only and cannot create one: on a database without a mark it lists no proposal tool and creates no store, and says why with a code on stderr. Any local CLI command on the database creates the mark; the server has to be launched again after it.
- A command or server that names a different path changes nothing and fails with a typed error. A copy moved to another path needs a new proposal store.
- At the same path, a different or missing mark means that the database was restored or replaced. The next operation on the store ends every `PENDING` proposal of every namespace in the store as `FAILED` with `NAMESPACE_RESTORED`, erases the text and records the new mark. This needs no environment variable. It is wider than SC-008, which invalidates the pending proposals of the restored namespace: the mark says that the database was restored, not which namespace.
- `restore` is never refused because of this binding. With `CORTEX_PROPOSALS_DB` set it ends the pending proposals of the namespace, as SC-008 already says, also when its target is another database.
- When the main database of the store cannot be read, an operation on the store changes nothing and fails. If it is lost for good, the operator discards the store.

Limit: a file copy put back by hand over the same path carries its old mark and is not detected. It is not a Cortex restore.

### G15 Crash between apply and state update

The record and its apply receipt are written together in the main database, so the receipt is the fact that the proposal was accepted. The state in the proposal store only copies it.

- The apply key is derived from `proposal_id`, under the principal and namespace of the proposal.
- Every operation on the proposal store looks up the apply receipt of every `PENDING` proposal, before expiry, rejection or restore invalidation. With a receipt, the proposal becomes `ACCEPTED` and its text is erased. Without one, it is an ordinary `PENDING` proposal and SC-008 applies as written.
- `accept` holds the write transaction of the proposal store from that lookup until the final state, including the write to the main database, so no other command can end the proposal in between.
- Repeating `accept` on an `ACCEPTED` proposal returns the apply receipt and writes nothing.

This needs no new state, column or claim. After a crash, the next operation of any kind settles the proposal, as lazy expiry does today.

One approved sentence changes. "Proposal states" of SC-008 says: "Only the local channel moves a proposal out of `PENDING`." and adds that expiry can do so too. With this annex, only the local channel accepts or rejects, and any operation on the proposal store, including those of the MCP server (creating a proposal, asking its status), can record an outcome that is already fixed: `ACCEPTED` when the apply receipt exists, `FAILED` with `NAMESPACE_RESTORED` when the mark changed (G6), and expiry as before. The server accepts nothing by this.

No acceptance criterion changes. Criterion 13 and the erasure and restore decisions of SC-008 apply to every proposal that was not applied. One that was applied had been accepted in time, so it reads as `ACCEPTED`, as criterion 3 expects.

Test: interrupt between apply and state update, then pass the expiry, reject and restore elsewhere; the proposal reads as `ACCEPTED` and there is one record.

Limit: if the main database is lost after the crash and before any other operation on the store, the receipt is lost with it. A restore at that path ends the proposal as `FAILED` with `NAMESPACE_RESTORED`, although an export made after the apply can bring the record back.

## What it does not change

The four decisions of 2026-12-09, the minor questions decided that day and the sixteen acceptance criteria stay. This annex adds no MCP tool and no acceptance channel.
