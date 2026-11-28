# SC-005 — G0 reuse audit

**Status:** PROPOSED · **Gate:** G0

## Deliverable

Create a versioned evidence ledger covering Vaults, a SQLite/FTS5 baseline and at most two external candidates. Inventory storage, ACL, history, revocation, retrieval, backup and restore, export, MCP and offline operation. Inspect public code or explicitly authorized source. Use synthetic fixtures for any execution. Capture precise source locations and distinguish source inspection from runtime evidence.

For each capability and candidate record repository URL, commit SHA, license location and scope, symbol or interface, consumer, observed dependencies, verification command and result, and one disposition: DIRECT, ADAPT, EXTRACT, GAP, UNKNOWN or REJECT. GAP requires evidence of absence within a stated inspection boundary. UNKNOWN has an owner and a next verification step.

## Acceptance

- Every proposed reuse has a pinned source, license record and an identified consumer.
- Each candidate is assessed against the same offline operation, isolation, export and restore requirements.
- Each adoption recommendation has one reproducible compatibility check or is explicitly blocked. Candidate binaries and integrations require their own execution grant.
- The recommendation records the cost of writing a small baseline, the cost of maintaining an adapter, and the failure case that would reverse the recommendation.
- The owner reviews the resulting ADR through an interactive decision before adoption. Missing access or licensing evidence leaves the relevant candidate UNKNOWN or BLOCKED.
