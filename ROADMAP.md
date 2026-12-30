# Roadmap

Sequence is controlled by evidence and gates, not calendar dates. Statuses describe this repository only.

**Current work: stage 1 of the [Digital Brain plan](docs/plans/digital-brain.md)** (in Spanish): propose, approve and find again in the conversation with the assistant. That plan is PROPOSED except the order of its stages, and changes no gate below.

**G0 is still formally open.** The release scope, execution boundaries and initial source ledger are available for review. D1 is resolved: on 2026-11-30 the owner chose a Cortex-owned SQLite/FTS5 store ([ADR-003](docs/adr/ADR-003-sqlite-fts5-store.md)). To close it:

- The SC-005 capability ledger and the FTS5 probes it relies on are merged.
- Verify the SC-005 acceptance criteria against the merged ledger. SC-005 stays PROPOSED until then.
- Record the G0 closing review. SC-006 is approved ([receipt](docs/contracts/receipts/SC-006-approval.md)); EC-02 entry conditions are met: on 2026-12-02 the owner recorded the dependency review and the implementation scope in the receipt. G1 was decided as met by the owner on 2026-12-08 ([acceptance receipt](docs/contracts/receipts/EC-02-G1-acceptance.md)).

| Stage | Outcome | Exit evidence | Status |
|---|---|---|---|
| G0 — Mandate and AS-IS | Freeze scope, inventory reusable components, verify licenses and references | Public/private boundary, authority matrix, candidate ledger with pinned revisions, open decisions | IN PROGRESS |
| G1 — Deterministic core | Installable local service; namespaces, provenance, temporal claims, access checks, lexical retrieval, export/restore | Clean install; reproducible tests; ACL-before-retrieval; revocation and restore evidence; no model or network required | MET (2026-12-08, [receipt](docs/contracts/receipts/EC-02-G1-acceptance.md)) |
| G2 — MCP stdio | Read and proposal tools with versioned schemas and scoped identity | Protocol conformance against a real client; denial, cancellation, limits and error-path evidence | IN PROGRESS: read and proposal tools built, approval in a local command or, if turned on, a form ([EC-04 grant](docs/contracts/receipts/EC-04-grant.md)); not accepted |
| G2-CIR — Inference profiles | Optional adapters for eligible subscription or API use, plus offline-degraded behavior | Provider/plan/purpose eligibility evidence; budget, cancellation, quota, swap, no-recursion and no-local-model gates | NOT STARTED as a gate. An optional model that only proposes what to tidy, with a permission for each sending, is built as a proposal ([SC-018](docs/specs/SC-018-egress-permit.md), [SC-022](docs/specs/SC-022-model-inside.md), [SC-023](docs/specs/SC-023-tidy-with-model.md)) |
| G3 — Integrity and security | Concurrency, migrations, isolation, revocation, backup and threat probes | Adversarial results, restore drill, unresolved risks and explicit limitations | IN PROGRESS: [threat tests with results](docs/research/threat-results-v0.md), not accepted |
| G4 — Governed learning | Candidate changes, holdout evaluation and external approval | Independent evaluation, rollback and proof that model output cannot authorize promotion | NOT STARTED as a gate. Candidate lessons, approved and undone by a person, are built as a proposal ([SC-004 annex A1](docs/specs/SC-004-A1-lesson-candidates.md)); no evaluation of them exists |
| G5 — Comparative evidence | Compare against a simple baseline and reusable systems | Preregistered protocol, fixed corpus/splits, costs and negative results | IN PROGRESS: two measurements against plain files ([search](research/prototypes/busqueda-asistida/RESULTADOS.md), [retired facts](research/prototypes/confianza/RESULTADOS.md)); neither showed an advantage for Cortex |

## First release

The [v0.1 release contract](docs/releases/v0.1.md) maps the founding requirements to seven qualification gates. SC-006 is an internal storage milestone. The release combines that slice with MCP, governed revision, governed learning and the headless external inference proof.

## Next reviewable deliveries

1. **G0:** Build the reuse ledger and bring the storage choice to interactive review. [SC-005](docs/specs/SC-005-reuse-audit.md)
2. **G1:** Deliver a local ingest → search → revoke → restore flow on synthetic data. [SC-006](docs/specs/SC-006-deterministic-first-slice.md). SC-006 was approved by the owner on 2026-12-01 ([approval receipt](docs/contracts/receipts/SC-006-approval.md)). The acceptance run is recorded ([receipt](docs/contracts/receipts/EC-02-G1-acceptance.md)) and the owner decided G1 is met on 2026-12-08. An intermittent restore-versus-observe race test on Node 22.16 stays in follow-up (PR #66 branch); it does not reopen G1.
3. **G2:** Expose the approved core through MCP stdio and record client compatibility. [SC-003](docs/specs/SC-003-mcp-stdio.md). EC-04 was granted on 2026-12-08 for the read side only (slices S1 to S4 and S8, [grant receipt](docs/contracts/receipts/EC-04-grant.md)); of the proposal slices, S5 has its [receipt](docs/contracts/receipts/EC-04-S5-grant.md), S6 is recorded on 2026-12-23 ([receipt](docs/contracts/receipts/EC-04-S6-grant.md)) and S5b and S7 on 2026-12-24 ([receipt](docs/contracts/receipts/EC-04-S5b-S7-grant.md)).
4. **G3/G4:** Demonstrate the complete decision and learning loop with independently authorized promotion. [SC-007](docs/specs/SC-007-revisable-decisions.md)
5. **G2-CIR/G5:** Qualify external inference and run the frozen comparison. [Evaluation protocol](docs/research/v0.1-evaluation.md)

See the [delivery plan](docs/plans/delivery.md) and [cycle contracts](docs/contracts/cycles.md) for dependencies, limits and review points.

## Ordering constraints

- G0 does not require exhaustive review of every ecosystem candidate.
- G1 does not depend on a generative model, vector database, cloud service or Savia installation.
- G2-CIR is required evidence for the external inference profile. G1 and deterministic G2 can proceed independently.
- HTTP exposure, multi-user service, automated schedules and external deployment require separate contracts and approval. The only HTTP listeners today are the phone page demos, with invented data and started by hand: [plain on loopback](docs/guides/phone-demo.md), and [HTTPS with pairing](docs/guides/phone-vpn.md) on one private address, which has not been run outside loopback.
- No stage is complete based on documentation alone; execution evidence is required.
