# SC-007 annex A4 — A source past its validity but not withdrawn

**Status:** PROPOSED. This annex amends nothing in force. [SC-007](SC-007-revisable-decisions.md) and [annex A1](SC-007-A1-source-withdrawal-slice.md) stay PROPOSED and this annex is not approved. **Entry condition:** G1 closed, that is, the [SC-006](SC-006-deterministic-first-slice.md) acceptance run recorded, A1 approved, and the operator's approval of this text. Until then nothing here is implemented, scheduled or claimed.

## Why

Case ADV-20 in [the conformance table](../research/adversarial-case-conformance.md), gap G-4. A claim has a valid interval (SC-007, Records). A source has none, and A1 rules 2 and 3 count a source as valid until someone withdraws it. A source whose useful life ended, with no one withdrawing it, would support a conclusion for ever.

## Proposed rules

1. A source may carry a `valid_until` instant in RFC 3339 UTC. A source with no value never expires. A malformed value is rejected at ingestion.
2. At the evaluation instant, a source with `valid_until` at or before that instant is expired. The bound is exclusive.
3. An expired source stops counting as valid support in A1 rules 2 and 3. It is not withdrawn: it remains in history, marked expired, and it is not erased.
4. Expiry has the effect on dependent claims that A1 rule 4 gives to withdrawal. A claim with fewer valid groups than its threshold is `stale` and withheld, and with none the system abstains. The marking happens before any result is served.
5. One evaluation instant is fixed per request. A request that starts before an expiry and ends after it is evaluated as a whole at its start instant, and the next request sees the expiry.
6. If the clock is unavailable, or earlier than the latest instant already recorded, the claims that depend on a source with `valid_until` are denied until the clock is sound.
7. The operator may renew a source by recording a new `valid_until` and citing the reason. Renewal is an explicit record and never happens by itself.
8. Contradicting evidence follows the same rule and is shown as expired in place of being dropped.

## Acceptance tests

Each test must fail before the implementation and pass after it, using the A1 founding fixture, with network denied and a controlled clock.

| ID | Test | Expected |
|---|---|---|
| A4-1 | Threshold 2, S4 with `valid_until` in the past, S1 and S2 valid | Claim is `stale`, not served as a conclusion. S4 shows as expired, not withdrawn |
| A4-2 | Evaluate at exactly `valid_until` | The source is expired |
| A4-3 | Source with no `valid_until`, any later instant | The source still counts |
| A4-4 | All support expired | The system abstains |
| A4-5 | Ingest a malformed `valid_until` | Rejected with a typed input failure. Nothing stored |
| A4-6 | Set the clock earlier than the latest recorded instant | Claims that depend on an expiring source are denied |
| A4-7 | Expire a source and search, read context, explain and cite | The claim is marked stale in all four. No result shows it as current |
| A4-8 | Restart after expiry | A4-7 still holds |
| A4-9 | Renew S4 citing a reason | With threshold 2, claim returns to `current` through groups G-A (S1, S2) and G-B (S4), with the renewal recorded |
| A4-10 | Request that spans the expiry instant | The reply is consistent with the start instant. The next request shows the expiry |

The negative scenarios are A4-1, A4-4 to A4-7 and A4-10. Their expected outcome is a closed failure: stale, abstention, denial or rejection, never a current conclusion resting on an expired source.

## Cycle and gate

No cycle contract covers this annex today. It would run in a future cycle contract, written after EC-02 closes, after A1 is approved and after the operator approves this text, against gates G3 and G4 together with the A1 slice (the decision and learning loop in `ROADMAP.md`). It is not part of G1.

## Open points for the operator

- Whether an expired source should suspend support, as proposed here, or only warn. The proposal takes the safer reading.
- Whether renewal of a source needs a second approver.
