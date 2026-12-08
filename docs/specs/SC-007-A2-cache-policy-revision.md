# SC-007 annex A2 — Cached and derived answers under a changed policy

**Status:** PROPOSED. This annex amends nothing in force. [SC-007](SC-007-revisable-decisions.md) stays PROPOSED and this annex is not approved. **Entry condition:** G1 closed, that is, the [SC-006](SC-006-deterministic-first-slice.md) acceptance run recorded, and the operator's approval of this text. Until then nothing here is implemented, scheduled or claimed.

## Why

Case ADV-17 in [the conformance table](../research/adversarial-case-conformance.md), gap G-1. SC-001 scenario 2 covers cached and derived retrieval after a revocation. No text covers an answer that was correct under an earlier policy and is served after the policy changed. v0.1 has no cache (`research/threat-coverage-v0.md`, T2), so this annex binds any cache or stored derivative introduced later and, until then, forbids one that is not bound.

## Proposed rules

1. A stored answer, view or other derivative keeps, next to its content, the policy revision, the namespace, the identity scope and the record versions it was built from.
2. Before serving it, the system compares those values with the current ones. Any difference, or any missing or unreadable value, is a miss.
3. A miss is never answered from the stored copy. The system recomputes under the current policy. If it cannot recompute, it denies, with the same reply as for an absent or inaccessible object.
4. A tightened policy takes effect for stored answers at once: no entry made under the earlier revision is served after the new revision is committed. This holds after a restart and in a restored copy.
5. The reply to a miss does not tell the caller that a stored answer existed or what the earlier policy said.

## Acceptance tests

Each test must fail before the implementation and pass after it, on a synthetic fixture, with network denied.

| ID | Test | Expected |
|---|---|---|
| A2-1 | Run query Q as principal P, change P's rights to remove the record, run Q again | Second reply is the denial used for absent records. No content or count from the first run |
| A2-2 | Same, with a policy that widens access | Second reply is recomputed under the new revision, not copied from the first |
| A2-3 | Remove the revision value from a stored entry, then query | Miss and recompute, or denial if recompute fails. Never served |
| A2-4 | Commit a new revision, restart, query | Stored entries from the earlier revision are not served |
| A2-5 | Restore a snapshot taken under an earlier revision into a new instance | Same result as A2-4 |
| A2-6 | Make recompute fail (injected fault) after a revision change | Denial. The stored copy is not served as a fallback |
| A2-7 | Compare replies of A2-1 and of a query for a record that never existed | Identical in body and error code |
| A2-8 | Search the code base for any stored answer, view or derivative | Each one carries the values of rule 1, or the check records that none exists |

The negative scenarios are A2-1, A2-3, A2-4, A2-5 and A2-6. Their expected outcome is a closed failure: denial or recompute, never the stale answer.

## Cycle and gate

No cycle contract covers this annex today. It would run in a future cycle contract, written after EC-02 closes and after the operator approves this text, against gate G3 (integrity and security: isolation, revocation and threat probes in `ROADMAP.md`). It is not part of G1.

## Open points for the operator

- Whether the policy revision is a counter or a hash of the policy content.
- Whether widening access should invalidate stored answers too (A2-2 assumes yes, which is the simpler rule).
