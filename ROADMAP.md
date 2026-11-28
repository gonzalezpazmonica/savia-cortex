# Roadmap

Sequence is controlled by evidence and gates, not calendar dates. Statuses describe this repository only.

| Stage | Outcome | Exit evidence | Status |
|---|---|---|---|
| G0 — Mandate and AS-IS | Freeze scope, inventory reusable components, verify licenses and references | Public/private boundary, authority matrix, candidate ledger with pinned revisions, open decisions | IN PROGRESS |
| G1 — Deterministic core | Installable local service; namespaces, provenance, temporal claims, access checks, lexical retrieval, export/restore | Clean install; reproducible tests; ACL-before-retrieval; revocation and restore evidence; no model or network required | NOT STARTED |
| G2 — MCP stdio | Read and proposal tools with versioned schemas and scoped identity | Protocol conformance against a real client; denial, cancellation, limits and error-path evidence | NOT STARTED |
| G2-CIR — Inference profiles | Optional adapters for eligible subscription or API use, plus offline-degraded behavior | Provider/plan/purpose eligibility evidence; budget, cancellation, quota, swap, no-recursion and no-local-model gates | NOT STARTED |
| G3 — Integrity and security | Concurrency, migrations, isolation, revocation, backup and threat probes | Adversarial results, restore drill, unresolved risks and explicit limitations | NOT STARTED |
| G4 — Governed learning | Candidate changes, holdout evaluation and external approval | Independent evaluation, rollback and proof that model output cannot authorize promotion | NOT STARTED |
| G5 — Comparative evidence | Compare against a simple baseline and reusable systems | Preregistered protocol, fixed corpus/splits, costs and negative results | NOT STARTED |

## Next reviewable deliveries

1. **G0:** Build the reuse ledger and bring the storage choice to interactive review. [SC-005](docs/specs/SC-005-reuse-audit.md)
2. **G1:** Deliver a local ingest → search → revoke → restore flow on synthetic data. [SC-006](docs/specs/SC-006-deterministic-first-slice.md)
3. **G2:** Expose the approved core through MCP stdio and record client compatibility. [SC-003](docs/specs/SC-003-mcp-stdio.md)

See the [delivery plan](docs/plans/delivery.md) and [cycle contracts](docs/contracts/cycles.md) for dependencies, limits and review points.

## Ordering constraints

- G0 does not require exhaustive review of every ecosystem candidate.
- G1 does not depend on a generative model, vector database, cloud service or Savia installation.
- G2-CIR is required evidence for the external inference profile. G1 and deterministic G2 can proceed independently.
- HTTP exposure, multi-user service, automated schedules and external deployment require separate contracts and approval.
- No stage is complete based on documentation alone; execution evidence is required.
