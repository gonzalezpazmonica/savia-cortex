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

### G6 Main database

The proposal store records the main database it serves. A command that names a different one changes nothing and fails with a typed error. A copy of a database, restored or moved, is not the same database until the operator binds a new proposal store to it.

### G15 Crash between apply and state update

`accept` claims the proposal in the proposal store, and commits that claim, before it writes to the main database. The claim is not a new state: the proposal reads as `PENDING`. Lazy expiry and restore invalidation skip a claimed proposal. `accept` and `reject` look up the apply receipt before they end a claimed proposal, and each does the lookup, the recheck of the row and the final state inside one write transaction of the proposal store. With a receipt, the proposal ends as `ACCEPTED`, whatever its expiry. Without one, `reject` ends it as `REJECTED`, and `accept` runs the usual rechecks and applies it or ends it. When the main database of the claim no longer exists, `reject` ends it as `FAILED` with `OUTCOME_UNKNOWN`: nobody can say whether it was applied.

Test: interrupt between apply and state update, then pass the expiry, reject and restore; the proposal never ends as expired, rejected or failed, and there is one record.

## What it does not change

The four decisions of 2026-12-09 and the sixteen acceptance criteria stay. This annex adds no MCP tool and no acceptance channel.
