# Approval receipt — SC-006 (entry to EC-02)

This receipt records an approval, not an execution. The EC-02 execution receipt, with the fields of "Execution receipt" in the [cycle contracts](../cycles.md), is written when a G1 cycle runs. Values that were not recorded are marked "not recorded". They are not estimated.

| Field | Value |
|---|---|
| Decision | SC-006 approved as written. No amendment. |
| Date | 2026-12-01 |
| Mode | Interactive question answered by the owner, as EC-02 requires |
| Approved revision | [SC-006](../../specs/SC-006-deterministic-first-slice.md) as on main at `cd3cfba`, file blob `ca23aac1e572b5921c02c3eba682643d19c1086f`. The commit that records the approval changes only the status line. |
| Contract | EC-02 in [cycles.md](../cycles.md): "SC-006 approved interactively" |
| Approved by | The repository owner |

## EC-02 entry conditions

| Condition | Status |
|---|---|
| SC-006 approved interactively | Met by this receipt |
| D1 resolved | Decided by the owner on 2026-11-30 (option A, SQLite/FTS5). The record is ADR-003, merged in `docs/adr/ADR-003-sqlite-fts5-store.md` |
| Selected dependency reviewed | Met. On 2026-12-02 the owner accepted SQLite with FTS5, the store fixed by ADR-003, as the G1 dependency (interactive question). What the review covered: the store uses `node:sqlite`, built into Node (no new package). Licenses: Node is MIT; the SQLite it bundles is in the public domain. Both are compatible with the repository. `package.json` requires Node >=22.16.0. `node:sqlite` is still experimental: Node prints an ExperimentalWarning when it loads, and the `cortex` script hides it with `--disable-warning=ExperimentalWarning`. FTS5 must be compiled into Node's bundled SQLite, which holds on 22.23.3 and not on 22.14.0 (ADR-003). The 22.16.0 floor is not verified for FTS5: ADR-003 requires `engines` to name a verified runtime and leaves that open. This was the state on 2026-12-02; the gap was closed on 2026-12-08 (ADR-003, amendment) |
| Implementation scope authorized | Met. On 2026-12-02 the owner authorized G1 for two pieces: the per-namespace FTS5 index (PR #47) and the local installer with its offline check (PR #60, which replaces the closed PR #49 on the same branch). These are two successive EC-02 cycles, one per PR, each within the EC-02 limits (one Cortex branch and one active task per cycle). Both cycles are merged: PR #47 on 2026-12-04 (squash commit `32364d5`), after an independent review that approved it, and PR #60 on 2026-12-05 (squash commit `552aef6`). For the 2026-12-02 owner decisions, grant reference: not recorded (they were interactive answers with no immutable link). Their G1 acceptance evidence is the [EC-02 acceptance receipt](EC-02-G1-acceptance.md) (see below) |

## What this approval does not do

- **G1 decision (2026-12-08): G1 is met.** The owner decided this by interactive question ("G1 cumplido") on the evidence of the [EC-02 acceptance receipt](EC-02-G1-acceptance.md) (merged in PR #64). Grant reference: not recorded (interactive answer), as for the other decisions. Caveat in follow-up: an intermittent race test (restore versus observe) on Node 22.16, under investigation on the PR #66 branch. It does not reopen G1.
- It does not approve other specs. SC-003, SC-005 and SC-007 keep their status.
- It does not change the EC-02 limits, data classes or external effects.

## Open decisions

- Ordering of `search` by relevance or by date (v0.1 keeps `recorded_at DESC, id ASC`).
- Case folding for non-ASCII text in `search`.
