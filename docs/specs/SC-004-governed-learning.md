# SC-004 — Governed candidate learning

**Status:** PROPOSED · **Version:** 0.1 · **Implementation:** none

## Goal

Turn observations and outcomes into reviewable candidate changes while preventing a model, evaluator or runtime from promoting its own output.

## Requirements

- Candidate changes include source references, scope, exact diff, expected version and invalidation dependencies.
- Candidates remain isolated from canonical knowledge until approval.
- Evaluation uses a versioned, held-out fixture set and records evaluator identity/version, metrics and limitations.
- The proposing generator cannot be the sole evaluator for promotion.
- Approval binds to the candidate hash, scope, expiry and approver identity; edits invalidate approval.
- Promotion is atomic, idempotent and auditable; rollback restores the prior canonical version and derived indexes.
- Refuted and inconclusive results remain queryable with their limitations.

## Acceptance scenarios

1. A candidate cannot alter canonical state before explicit approval bound to its hash.
2. Any candidate edit after approval invalidates the approval.
3. A failed or incomplete evaluation blocks promotion with a typed reason.
4. Concurrent promotion with a stale expected version fails without partial writes.
5. Rollback restores the prior canonical state and makes dependent indexes rebuildable.
6. The audit record identifies the evidence, evaluator, approver, version transition and rollback status without storing private chain-of-thought.

## Out of scope

Self-modification of policy, evaluator, permissions or its own approval requirements; online learning directly from unreviewed user content; claims of emergent intelligence.
