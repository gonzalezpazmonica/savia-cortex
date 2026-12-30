# ADR-002 — Reuse Vaults through its standalone interfaces

**Status:** superseded for v0.1 by [ADR-003](ADR-003-sqlite-fts5-store.md).

## Proposed split

Use a pinned standalone Vaults subprocess for lexical retrieval over an authorized namespace projection. Try the packaged CLI and MCP interfaces before importing internals. Its sidecar receives only the minimum indexed fields in the admitted scope. Keep policy, temporal event history, evidence dependencies, candidate promotion, withdrawal state and job receipts in a small transactional Cortex store. Use one write path. Project committed state to Vaults through an idempotent outbox. Never expose an out-of-date projection after withdrawal or ACL change. Bind reads to policy and visibility watermarks, fall back to a bounded query over authorized canonical data or return UNAVAILABLE. Alert on lag and rebuild from canonical records. Never take an approval decision from an index.

Prefer TypeScript if the Vaults package and MCP toolchain pass the clean offline install spike. Compare against the simplest SQLite/FTS5 reference path on the same fixture. Decide on a runtime with a written comparison covering packaging, operator key isolation, maintenance and measured footprint. Keep the Vaults implementation out of the Cortex core. The fallback is a small reference retrieval adapter, with a recorded reason and retry condition for Vaults.

## Static evidence and limits

Savia Vaults is read at Savia commit `16575017e5099e7b47d7a31ebfb6b00591ae6d1b`. Savia stopped being public on 29 December 2026, so its files are cited by path, without a link.

| Capability | Observed at pinned revision | Proposed use |
|---|---|---|
| Packaging and MCP | Vaults package (`projects/savia-vaults/package.json`) declares v0.2.0, MIT and a CLI. MCP server (`projects/savia-vaults/src/server/mcp.ts`) exposes read, write, search and graph and checks dome authorization in those cases. | DIRECT candidate for subprocess protocol. Prove dependency resolution, framing, restrictive configuration and install with network denied after provisioning. |
| Indexing and ACL | Search engine (`projects/savia-vaults/src/search/index.ts`) and document policy (`projects/savia-vaults/src/files/policy.ts`) expose search and role checks. The document policy allows an absent principal. | ADAPT under explicit identity and per-scope indexing. Verify scope before scoring and verify denied and revoked results do not leak via counts, pagination, caches or explanations. |
| Portability | OKF export (`projects/savia-vaults/src/knowledge/okf-export.ts`) exists. The backup manager (`projects/savia-vaults/src/backup/index.ts`) creates tar archives and can sync to Nextcloud when configured. | ADAPT the portable document mapping after a round-trip probe. Cortex owns its manifest and withdrawal watermark. Do not invoke the backup manager for v0.1. |
| Temporal graph | [Graphiti MCP](https://github.com/getzep/graphiti/blob/343a7bb1fa950946a3c43ebbdf5bffeb00ff843e/mcp_server/README.md) documents episode handling, graph backends and its authorization limits. | STUDY temporal models and invalidation. Compare with bounded traversal over the Cortex ledger. No Graphiti runtime dependency in v0.1 proposal. |
| Context history | [Letta Code](https://github.com/letta-ai/letta-code/blob/120685984d8f132acc1fd93656a6b715a9e44a85/README.md) documents Git-backed context, programmatic memory revision and cloud-backed operation. | STUDY diffs and context review. Prefer Cortex's independent promotion boundary and sovereign store. |
| CIR and receipts | Savia, Yema and other work of the same author are candidates from the technical radar. | UNKNOWN. Pin versions, check license and inspect launch, cancellation, budgets and receipts before choosing the smallest reusable interface. No existing entitlement inferred. |

For each adopted bit record the pinned package, precise license scope, provenance, consumer and recovery cost in the component ledger. Run a differential fixture with and without Vaults. Any failure of scope isolation becomes an adapter rejection until fixed or isolated.

## Runtime trade-off: TypeScript and Rust

Recommendation for v0.1: keep TypeScript on Node.js as the preferred candidate for the core, MCP service and adapter orchestration. Vaults already uses Node.js and TypeScript. A shared toolchain reduces the work to package, debug and distribute the first slice. When Vaults runs as a subprocess, a Rust host would still need to ship the Vaults runtime. Both languages have official MCP SDKs with stdio support. Neither SDK establishes Cortex performance. [TypeScript SDK](https://github.com/modelcontextprotocol/typescript-sdk) · [Rust SDK](https://github.com/modelcontextprotocol/rust-sdk)

Profile the runnable slice offline on the same capped Linux host, with fixed seed, corpus, concurrency and dependency versions. Include both steady reads and a burst of source withdrawals followed by index rebuild and restore. Measure cold start, total process-tree RSS, throughput, p50/p95, restore time and event-loop delay. Break out Cortex CPU work, Vaults calls and serialization, and durable storage time. For the external profile, record provider latency separately. [Node.js performance APIs](https://nodejs.org/api/perf_hooks.html)

Agree on resource and latency budgets before profiling. If the slice misses an agreed budget after straightforward changes and measurements place the bottleneck in Cortex, benchmark a Rust implementation of that operation against the same fixtures. Start with the measured hot path, such as dependency traversal or snapshot verification. Compare end-to-end improvement, packaging cost and exact equivalence on authority, temporal history, restore and revocation. Consider a Rust core if the bottleneck spans the core or if concrete deployment constraints require a standalone binary without Node.js for the selected backend. Keep the documents, wire schemas and behavioral fixtures independent of the language.
