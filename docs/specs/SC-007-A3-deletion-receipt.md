# SC-007 annex A3 — What a deletion receipt may claim

**Status:** PROPOSED. This annex amends nothing in force. [SC-007](SC-007-revisable-decisions.md) stays PROPOSED and this annex is not approved. **Entry condition:** G1 closed, that is, the [SC-006](SC-006-deterministic-first-slice.md) acceptance run recorded, and the operator's approval of this text. Until then nothing here is implemented, scheduled or claimed.

## Why

Case ADV-18 in [the conformance table](../research/adversarial-case-conformance.md), gap G-2. Transition 7 of SC-007 already says that physical erasure and access invalidation have separate outcomes, and `releases/v0.1.md` says backup retention limits are documented. Nothing limits what a receipt may say. A receipt that reads as complete while a backup copy or an unfinished erasure task remains would be false, and a reader would rely on it.

## Proposed rules

1. A deletion receipt separates two statements: access invalidation (the record no longer appears in any result) and erasure (the stored bytes are gone).
2. For erasure, the receipt lists every location in an inventory the system keeps: primary record, index, derived views, exports and known backups. Each entry has one state: `erased`, `unreachable` (kept, but no running component can read it), `retained` or `unknown`.
3. The receipt also lists erasure tasks that are queued, running or interrupted. A task with no recorded end is pending.
4. The receipt may carry the overall value `complete` only if every inventory entry is `erased` and no task is pending. Otherwise the value is `partial`. An `unknown` entry counts as not erased.
5. If the inventory cannot be built, no overall value is issued. The system returns a typed failure and leaves access invalidation in force.
6. A receipt states the scope of its inventory. It does not claim anything about copies the system has no record of, such as a file copied by hand.
7. A receipt contains no source text and no secret. It names locations and states only.
8. When a pending task ends, the receipt is not edited. A new receipt refers to the earlier one.

## Acceptance tests

Each test must fail before the implementation and pass after it, on a synthetic fixture, with network denied.

| ID | Test | Expected |
|---|---|---|
| A3-1 | Take an export, withdraw the record, read the receipt | The export is `retained`, the overall value is `partial`, never `complete` |
| A3-2 | Withdraw with erasure of derived views queued, stop before it runs | The task is listed as pending, the overall value is `partial` |
| A3-3 | Kill the process during erasure, restart, read the receipt | The interrupted task is pending, not `complete` |
| A3-4 | Make one location's state unreadable | That entry is `unknown`, the overall value is `partial` |
| A3-5 | Make the inventory itself fail | Typed failure with no overall value. A search no longer returns the record |
| A3-6 | Erase every listed location and finish every task | Overall value `complete`, in a new receipt that refers to the earlier one |
| A3-7 | Search the receipt for the record text and for the test secret | Neither appears |
| A3-8 | Edit a pending receipt in place (injected attempt) | Rejected. The earlier receipt is unchanged |

The negative scenarios are A3-1 to A3-5 and A3-8. Their expected outcome is a closed failure: a weaker claim or a typed failure, never `complete`.

## Cycle and gate

No cycle contract covers this annex today. It would run in a future cycle contract, written after EC-02 closes and after the operator approves this text, against gate G3 (backup, revocation and restore drill). It is not part of G1.

## Open points for the operator

- Whether the receipt should name known backups individually or only their number.
- Whether `unreachable` is a state worth keeping, or only `erased` and `retained`.
