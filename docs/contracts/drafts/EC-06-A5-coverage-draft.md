# DRAFT, UNSIGNED — cycle coverage for PR #84 (SC-007 annex A5)

> **This is a draft. It grants nothing** and it is not registered in [cycles.md](../cycles.md). Only the operator can adopt it, by interactive decision recorded in a receipt.

**Why a new number:** no contract in `cycles.md` covers annex A5, and the [H1 preregistration](../../research/h1-preregistration.md) already uses "EC-05" for another candidate.

**This would be a regularisation, not a prior grant.** The work of PR #84 was done before any cycle covered it, and it was merged into `main` on 2026-12-23 (`d862ddc`) with no cycle registered. A receipt must say so and must not date the grant before its decision.

## EC-06 — Restore gate against reappearing withdrawn text (proposed)

- **Entry:** [annex A5](../../specs/SC-007-A5-withdrawal-manifest-restore.md) approved and amended (2026-12-11 and 2026-12-22); G1 met; A1 merged. The drafting points that annex leaves open for the operator are confirmed: whether the manifest lists the reason record identifier (the annex omits it), watermark format, environment variable, failure codes, rule 12, empty ledger, order dependence, v2 field layout.
- **Scope:** PR #84 at its head `bf5c60b`, merged as `d862ddc`: `src/store.ts`, `scripts/sc006_scenario.ts`, their tests and documents. Rules 1 to 12 of A5. Nothing else. A later change to them is outside this entry.
- **Limits:** zero paid calls, synthetic data, no new dependency. Time consumed: not recorded; it is not to be estimated after the fact.
- **Evidence held** (CI as GitHub shows it, the rest as reported in PR #84): the pull request checks of `bf5c60b` pass in CI. As reported in the PR body for the earlier head `4575d08`: an independent review round approves it with three non-blocking P2; the SC-006 scenario passes; no single local run of the whole suite passed. The PR records no independent review of the two later commits (`051907b`, `bf5c60b`).
- **Evidence missing before adoption:** the SC-006 scenario with network denied on the merged code (it could not run on `4575d08`; the PR records that a trace shows no network calls, which is not the same check).
- **Declared limits that stay:** a ledger and a watermark both older than a withdrawal cannot be detected. The two other cases the PR body lists as open (a ledger with no final newline; an empty namespace with a damaged ledger) are closed by `bf5c60b`, with tests in `tests/sc007_a5_manifest.test.ts`.
- **Breaking effect to accept:** bundle version 2; `restore` of any bundle needs the ledger and the watermark; no switch turns this off; an in-memory database cannot be a restore target.
- **Outputs:** the receipt, the [SC-006 amendment](../../specs/SC-006-A2-withdrawal-gate-restore.md) decided. The merge is already done.
- **Stop:** withdrawn text reachable after a restore that passed the gate; a restore that writes anything and then fails.
- **Rollback:** revert the merge `d862ddc`. Bundles of version 2 written meanwhile cannot be restored by the reverted code; export again with it before discarding the source.

It claims neither G3 nor G2.
