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

## Ordering constraints

- G0 does not require exhaustive review of every ecosystem candidate.
- G1 does not depend on a generative model, vector database, cloud service or Savia installation.
- G2-CIR is optional and cannot block G1/G2 deterministic functionality.
- HTTP exposure, multi-user service, automated schedules and external deployment require separate contracts and approval.
- No stage is complete based on documentation alone; execution evidence is required.
