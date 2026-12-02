# Delivery plan

Each row ends in a reviewable artifact. Run one implementation cycle at a time. Publish a draft PR with evidence and ask for design decisions and human review through interactive questions.

| Order | Work | Exit and handoff |
|---|---|---|
| 1 | Execute SC-005 under EC-01 | Reuse ledger, proposed ADR and interactive storage decision |
| 2 | Implement SC-006 under EC-02 | Offline evidence for ingest, search, revoke and restore. Draft PR and human review |
| 3 | Implement SC-003 MCP stdio under a new contract | Real client handshake, scoped read, typed failures and compatibility matrix |
| 4 | Harden storage and authorization | Concurrency, restart recovery, version migration and restore drill on synthetic data |
| 5 | Run SC-002 CIR proofs | Start with deterministic and mock mechanics. Seek separate grants for real providers. Measure each authorized profile |
| 6 | Evaluate SC-004 candidate learning | Fixed holdout, independent evaluation, approval bound to candidate hash and tested rollback |
| 7 | Compare with the baseline | Preregister quality and cost metrics, freeze the corpus and report negative and inconclusive results |

## Decision packets

- **D1 storage and reuse.** Options are the smallest baseline, an existing Vaults interface, or deferral if evidence is missing. Include maintainability, portability, isolation, license and reversal costs. Resolved on 2026-11-30: the owner chose the Cortex-owned SQLite/FTS5 store, see [ADR-003](../adr/ADR-003-sqlite-fts5-store.md).
- **D2 first runtime review.** Show the local operator scenario plus evidence of denied reads, restart and restore before asking for acceptance.
- **D3 provider activation.** Ask only after current official terms are checked for the exact plan, purpose and operating mode. Present expected cost, allowed data, cancellation and fallback. A blocked profile stays disabled.

Use the project roadmap for gate status and Savia Labs for private research context. Link evidence by immutable commit. Update status only after the relevant acceptance has been verified.

The [initial reuse ledger](reuse-ledger.md) records the source pins and remaining checks for G0.
