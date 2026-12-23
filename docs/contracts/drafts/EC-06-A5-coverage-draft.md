# DRAFT, UNSIGNED — cycle coverage for PR #84 (SC-007 annex A5)

> **This is a draft. It grants nothing** and it is not registered in [cycles.md](../cycles.md). Only the operator can adopt it, by interactive decision recorded in a receipt.

**Why a new number:** no contract in `cycles.md` covers annex A5, and the [H1 preregistration](../../research/h1-preregistration.md) already uses "EC-05" for another candidate.

**This would be a regularisation, not a prior grant.** The work of PR #84 was done before any cycle covered it. A receipt must say so and must not date the grant before its decision.

## EC-06 — Restore gate against reappearing withdrawn text (proposed)

- **Entry:** [annex A5](../../specs/SC-007-A5-withdrawal-manifest-restore.md) approved and amended (2026-12-11 and 2026-12-22); G1 met; A1 merged. The drafting points that annex leaves open for the operator are confirmed: whether the manifest lists the reason record identifier (the annex omits it), watermark format, environment variable, failure codes, rule 12, empty ledger, order dependence, v2 field layout.
- **Scope:** PR #84 at `4575d08`: `src/store.ts`, `scripts/sc006_scenario.ts`, their tests and documents. Rules 1 to 12 of A5. Nothing else. A new commit on that PR needs the receipt updated.
- **Limits:** zero paid calls, synthetic data, no new dependency. Time consumed: not recorded; it is not to be estimated after the fact.
- **Evidence held** (as reported in PR #84): the three pull request checks pass in CI on `4575d08`; an independent review round approves it with three non-blocking P2; the SC-006 scenario passes; no single local run of the whole suite passed.
- **Evidence missing before adoption:** the SC-006 scenario with network denied on `4575d08` (it could not run; the PR records that a trace shows no network calls, which is not the same check).
- **Declared limits that stay:** a ledger and a watermark both older than a withdrawal cannot be detected; two rare cases noted in the PR (a ledger with no final newline; an empty namespace with a damaged ledger).
- **Breaking effect to accept:** bundle version 2; `restore` of any bundle needs the ledger and the watermark; no switch turns this off; an in-memory database cannot be a restore target.
- **Outputs:** the receipt, the [SC-006 amendment](../../specs/SC-006-A2-withdrawal-gate-restore.md) decided, and the PR merged by a human or closed.
- **Stop:** withdrawn text reachable after a restore that passed the gate; a restore that writes anything and then fails.
- **Rollback:** revert the merge. Bundles of version 2 written meanwhile cannot be restored by the reverted code; export again with it before discarding the source.

It claims neither G3 nor G2.
