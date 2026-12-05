# SC-007 — Revisable decisions and governed learning

**Status:** PROPOSED · **Dependencies:** SC-005, SC-006, SC-003

A proposed first slice, not approved and gated on G1, is in [annex A1](SC-007-A1-source-withdrawal-slice.md).

## Records

An episode carries namespace, stable ID, content hash, source reference, source group, classification, purpose and recorded time. A claim version carries its valid interval, recorded time, support and contradiction references, state and predecessor. A candidate stores the exact proposed patch, target base version, evidence refs with versions, policy revision, frozen evaluation ID and expiry. A decision receipt records the selected version, sources, alternatives, unresolved conflict and omissions within the budget. Derived records retain dependency IDs and versions. An unknown date or unknown source independence remains explicit.

## Transitions

1. Capture only explicit observations. An observation may contain an unsupported assertion. Search and context expose its epistemic state.
2. Represent evidence relations explicitly. Dependence on a common origin counts once. A required support threshold or conflicting evidence can yield abstention. Preserve disconfirming evidence.
3. The deterministic core constructs a bounded context view for a purpose. Perform authorization before candidate selection, ranking and counting. Exclude or redact each denied source and derivative without revealing its existence.
4. A candidate can propose a correction, hypothesis or procedure revision. Freeze its hash, exact target and dependency snapshot. Evaluate it against a held-out suite. An evaluator distinct from the proposing principal signs an outcome that cannot grant promotion.
5. Operator approval comes through a separate local administrative channel, bound to candidate hash, namespace, expected version, policy revision, expiry and an unused nonce. The model and MCP worker cannot access that credential or command channel. Recheck authority, evaluation, dependency validity and comparator version inside the apply transaction. Return the original receipt for an identical replay and reject a different payload bound to its key.
6. On withdrawal, disable the source before exposing another result. Mark transitively affected views stale under the same visibility barrier, then recompute asynchronously within budget. If traversal is incomplete, deny affected views until recomputation succeeds. Recompute a conclusion with independent valid support or abstain. Supersession remains visible in authorized historical queries. Revocation blocks content from current and historical output.
7. Export snapshots with manifest, policy and withdrawal watermark. Restore only if the snapshot can be reconciled against an independently retained current withdrawal watermark and log before serving. Unknown watermark or a missing log segment leaves the restore unavailable. The release fixture includes an old backup replayed after a withdrawal. Physical erasure and access invalidation have separate outcomes.

## Acceptance

- At two valid-time and two recorded-time cutoffs, the system can explain both what applied then and what it knew then. Unauthorized refs never appear in citations, counts or omission reasons.
- A same-origin duplicate leaves one source group. A conflict is shown with both permitted sources. Removing one independent source either preserves support or deterministically yields an abstention.
- A forged approval, stale version, edited candidate, expired grant and evaluator failure yield zero canonical effects. A real OS or key separation probe verifies the worker cannot promote directly.
- After revocation, MCP search, context, explanation and restored copies exclude the withdrawn content and unsupported derivatives. A crash between recording the withdrawal and rebuilding the index does not reopen visibility.
- A failed evaluation leaves the live procedure unchanged. A passing independent evaluation and valid grant produce a traceable version. Rollback restores an eligible predecessor and respects all later revocations.

Store outputs as structured diffs and bounded explanations. Record and cap the work queue, input/output, traversal, retries and time. Expose unresolved work and missing coverage through status responses.
