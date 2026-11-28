# Candidate execution contracts

These contracts define proposed limits. The bootstrap grant covers publication of design artifacts. Execution needs the grant recorded for the cycle.

## EC-01 — G0 reuse evidence

- **Scope:** Cortex documentation and public source metadata. Read access only for external repositories. Synthetic fixtures only.
- **Limits:** Two working hours, one active task, zero paid calls, zero private data egress. Ends on delivery or at the time limit.
- **Outputs:** SC-005 evidence ledger, candidate ADR, unknowns and decision packet. Draft PR on a project branch.
- **Stop:** unclear source rights, an operation needing credentials or installation, or repeated failure after two retries. Record what remains unknown and hand back.
- **Rollback:** discard unpublished scratch work or close/revert the draft. Record the inspected commit and retrieval date.

## EC-02 — G1 deterministic vertical slice

- **Entry:** SC-006 approved interactively, D1 resolved, any selected dependency reviewed and implementation scope authorized.
- **Scope:** one Cortex branch, storage and local commands for SC-006, synthetic fixtures, evidence and install documentation. No product deployment.
- **Limits:** One active task, up to four working hours per cycle, zero paid calls. After authorized provisioning, run the acceptance scenario without outbound network access.
- **Outputs:** runnable local slice, recorded acceptance evidence and a draft PR for human review. Record misses as well as passes.
- **Stop:** incomplete scope, access leak, failed restore integrity, dependency outside grant, environment without offline verification, or time limit.
- **Rollback:** close/revert the PR and discard its temporary synthetic store. Preserve review evidence.

## Execution receipt

Record cycle ID, spec revision, grant reference, branch and commit, start and end, budget consumed, effects observed, acceptance checks and artifacts, deviations, rollback status, and open decisions. Changes to budget, data classes, provider, external effects or approved scope require a revised contract and an interactive decision.

## EC-03 — Release qualification

- **Entry:** approved release scope and evaluator protocol, G0 decision recorded, fixture revisions frozen, release candidate pinned. Real external inference needs a separate entitlement, purpose, egress and cost grant. The grant records provider, deadline, maximum tokens, requests and currency.
- **Scope:** local synthetic scenario, MCP independent client, package and restore checks, failure recovery, and comparative evaluation. Default external spend and egress are zero. Each adapter runs under least privilege with bounded tools and explicit cancellation.
- **Limits:** one qualification task at a time, four working hours per cycle, one retry for transient infrastructure failures unless the grant is stricter. Stop on ambiguous side effects and reconcile the receipt before retrying.
- **Outputs:** gate evidence, reproducible commands, baseline metrics, failure log, dependency inventory and draft release notes. Show the demonstration and the remaining gaps in an interactive review. Publication of a release is a separate decision.
- **Rollback:** stop jobs, revoke the scoped credential or grant, remove synthetic instances, keep sanitized receipts and never restore an older withdrawal boundary.
