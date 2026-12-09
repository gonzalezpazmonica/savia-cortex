# ADR-003 — Cortex-owned SQLite/FTS5 store for v0.1

**Status:** accepted by the owner on 2026-11-30 (interactive decision D1) · **Date:** 2026-11-30 · **Supersedes for v0.1:** [ADR-002](ADR-002-vaults-reuse.md)

This ADR records decision D1 of the [delivery plan](../plans/delivery.md). It does not close G0, approve SC-005 or SC-006, or authorize EC-02. See [What remains open](#what-remains-open).

## Context

G0 must choose how Cortex stores records and runs lexical retrieval before G1 starts. EC-02 lists D1 as an entry condition. [ADR-001](ADR-001-modular-core.md) keeps storage and retrieval behind ports. [ADR-002](ADR-002-vaults-reuse.md) proposed Vaults as a standalone subprocess, compared against the simplest SQLite/FTS5 path. The executable preview on main already uses SQLite through `node:sqlite`.

The evidence comes from three draft PRs that are **not merged**. Their branches can still change, so this ADR links each one by the exact commit that was reviewed:

| Evidence | Draft PR | Commit reviewed |
|---|---|---|
| FTS5 availability, namespace filter and shared-table bm25 score drift | #8 | [`bb5ce5b`](https://github.com/gonzalezpazmonica/savia-cortex/blob/bb5ce5b55899f7b4c3ac1d09240b2aaa387da22c/docs/plans/reuse-ledger.md) ([probe](https://github.com/gonzalezpazmonica/savia-cortex/blob/bb5ce5b55899f7b4c3ac1d09240b2aaa387da22c/scripts/probe_sqlite_fts5.ts)) |
| FTS5 inside store transactions, and bm25 order leak across namespaces | #9 | [`4cb24b6`](https://github.com/gonzalezpazmonica/savia-cortex/blob/4cb24b6ad5e3e94e4741e85bcb52b504ebec3974/docs/plans/reuse-ledger.md) ([probe](https://github.com/gonzalezpazmonica/savia-cortex/blob/4cb24b6ad5e3e94e4741e85bcb52b504ebec3974/scripts/probe_fts5_transactions.ts)) |
| SC-005 ledger by capability for SQLite/FTS5 and Vaults | #10 | [`da9f703`](https://github.com/gonzalezpazmonica/savia-cortex/blob/da9f703aaa1691da0a5bd04151551174ed107bdf/docs/plans/reuse-ledger.md) |

Observed facts, on synthetic data and without network:

- Node.js 22.23.3 bundles SQLite 3.51.3 with FTS5. Node.js 22.14.0 bundles SQLite 3.47.2 without FTS5 (#8).
- One FTS5 table with a namespace column, filtered inside the `MATCH` query, returned only the caller's records (#8).
- Rollback leaves no trace in an FTS5 index maintained by triggers in the store transaction. The index survives reopen and can be rebuilt from canonical records (#9).
- In a shared table, the bm25 score of an unchanged record changed when another namespace grew (−9.24e-7 to −5.71e-7, #8). The order inside a namespace also changed. A per-namespace table kept the isolated order (#9).
- Vaults: the pinned package declares a license file that is absent at the pinned commit. Its document policy allows an absent principal. The CLI build that was probed was local and prebuilt, without provenance. A clean install with network denied has not been shown (#10, ADR-002).

## Options considered

Each option lists its arguments for and against and the signal that would reverse it.

**A — Cortex-owned SQLite/FTS5 store.**
For: the preview and its offline tests pass on main. FTS5 is present on the CI runtime. The namespace filter is correct. Transactions, reopen and rebuild behave as required. No new dependency.
Against: a shared FTS5 table leaks bm25 statistics between namespaces. Cortex must use per-namespace tables, or never order or expose results by score. FTS5 raises the minimum runtime. Cortex maintains its own search.
Reverses if: namespace isolation cannot be held with separate tables, or maintaining the store costs more than a Vaults adapter.

**B — Vaults as a standalone subprocess (ADR-002).**
For: search, CLI and MCP already exist in the same TypeScript toolchain. The Vaults probe isolated the two synthetic paths and refreshed its cache.
Against: the probed build is local and prebuilt, without provenance. A clean offline install is missing. The policy admits an absent principal. A projection is not an authorization boundary, so Cortex still needs an outbox, a visibility watermark and a fallback. The license file is missing at the pinned commit.
Reverses if: scope isolation or the offline install fails.

**C — Defer.**
For: keep the SQLite preview only as a reference and complete the ledger first. Decide with the full comparison in hand.
Against: G1 stays blocked, because EC-02 requires D1.
Reverses if: the completed ledger shows one option as clearly dominant.

## Decision

**Option A.** Cortex owns a SQLite/FTS5 store for v0.1. Vaults is not a v0.1 dependency. Records, policy, history and indexes stay in one transactional Cortex store, behind the storage and retrieval ports of ADR-001.

## Consequences

- **Cortex maintains search.** Tokenizer choice, index maintenance, rebuild and tests for matching are Cortex code and Cortex cost.
- **One FTS5 table per namespace.** The table name derives from an integer id in a mapping table (`namespaces(id INTEGER PRIMARY KEY, name TEXT UNIQUE)`). It never derives from namespace text. This removes cross-namespace corpus statistics and keeps namespace text out of SQL identifiers.
- **`search` output and order do not change in v0.1.** Same fields, ordered by `recorded_at DESC, id ASC`. FTS5 decides what matches, not the order. Ordering by relevance is a separate, pending decision for the owner. Any remaining difference from the current substring, ASCII case-insensitive matching (for example queries shorter than three bytes with a trigram tokenizer, or non-ASCII folding) is documented and brought back as a decision.
- **FTS5 sets a runtime floor.** Node.js 22.14.0 lacks FTS5. The declared `engines` minimum must name a runtime where FTS5 is verified. Install documentation and CI must check for it.
- The canonical records stay separate from the rebuildable FTS5 indexes, as ADR-001 requires.

## Reversal conditions

Reopen D1 if either condition holds. Each has an observable signal.

1. **"Namespace isolation does not hold with separate FTS5 tables."**
   Signal: a reproducible synthetic test in which a query in one namespace returns, counts, orders or explains records of another namespace, or changes its output when another namespace changes, with per-namespace tables in place. That includes failures through rebuild, restore, revocation or table-name mapping.
2. **"Maintaining the store costs more than a Vaults adapter."**
   Signal: the recorded maintenance cost for search in Cortex (cycles and lines changed for tokenizer, index, rebuild and matching fixes, per release) exceeds the cost estimate below for a Vaults adapter, measured over the same period. The comparison is written down in an execution receipt and brought to the owner.

## Cost of reopening Vaults as an adapter

Reopening B would need, before any adoption:

- A pinned Vaults package with a confirmed license file and provenance for the build.
- A clean install with the network denied after provisioning, under its own execution grant.
- Explicit identity on every call. The absent-principal policy must be closed or isolated.
- The ADR-002 integration design: one write path, an idempotent outbox, policy and visibility watermarks, lag alerting, rebuild from canonical records and a fallback that returns UNAVAILABLE.
- The same differential fixtures with and without Vaults, covering isolation, revocation, export and restore.

The storage and retrieval ports of ADR-001 limit this cost to the adapter. The canonical Cortex store would stay.

## What remains open

- G0 stays IN PROGRESS. The SC-005 capability ledger (#10) is merged. See [ROADMAP](../../ROADMAP.md).
- SC-005 stays PROPOSED. SC-006 was approved by the owner on 2026-12-01. On 2026-12-02 the owner recorded the dependency review and the implementation scope, so the EC-02 entry conditions are met (see the SC-006 receipt). G1 was decided as met by the owner on 2026-12-08, on the EC-02 acceptance receipt.
- Ordering by relevance and any matching differences are separate owner decisions. The runtime floor is recorded in the amendment below; the owner has not been asked to change it.

## Amendment 2026-12-08 — runtime floor verified for FTS5

This amendment closes the gap left by the consequence "FTS5 sets a runtime floor": `engines` named `>=22.16.0`, but FTS5 had only been checked on 22.23.3 and (as absent) on 22.14.0. It changes no decision. Option A stands.

**What was verified.** Whether the `node:sqlite` of an official Node.js build can create and query the FTS5 table with the trigram tokenizer that the store uses (`tokenize='trigram case_sensitive 0'`).

**How.** Two sources, checked against each other:

1. Primary source, the Node.js 22 changelog ([CHANGELOG_V22.md](https://github.com/nodejs/node/blob/main/doc/changelogs/CHANGELOG_V22.md)). The 22.16.0 section lists `sqlite: enable common flags` ([nodejs/node#57621](https://github.com/nodejs/node/pull/57621), merged 2025-04-04). The diff of that pull request adds `SQLITE_ENABLE_FTS5` (with FTS3, RTREE and others) to `deps/sqlite/sqlite.gyp`. No earlier 22.x section lists it. The changelog line does not say "FTS5", so it is evidence of the cause, not a check of the result.
2. Direct observation on 2026-12-08, Linux x86-64, official binaries from `nodejs.org/dist` downloaded to a temporary directory and checked against the published `SHASUMS256.txt` (nothing was installed). Each ran `CREATE VIRTUAL TABLE … USING fts5(body, tokenize='trigram case_sensitive 0')` on an in-memory database:

| Node.js | SQLite | FTS5 table with trigram tokenizer |
|---|---|---|
| 22.15.1 | 3.49.1 | `no such module: fts5` |
| 22.16.0 | 3.49.1 | created and queried |

   On 22.16.0 the full suite also passed: `npm ci --ignore-scripts && npm test`, 318 of 318 tests.

**Result.** The lowest verified release is 22.16.0. `engines.node` stays `>=22.16.0`, now with FTS5 verified, not only the garbage-collection fix. The CI job `cortex-tests (node floor)` installs the version read from `engines.node`, so it tests that same release.

**Limits.**
- 22.14.0 is taken from #8 (SQLite 3.47.2, no FTS5) and was not re-run. 22.15.0 was not run; the changelog places the FTS5 flag only in 22.16.0.
- Releases between 22.16.0 and 22.23.3 were not each run. 22.23.2 and 22.23.3 were observed on 2026-11-29 or 2026-11-30 (see the local reference preview) and the reference runtime is 22.23.3. A Node.js 22.x release above the floor that was built without FTS5 is covered by the startup check below, not by `engines`.
- One platform: Linux x86-64, official builds. Distribution packages and other platforms are not verified. Not verified: ARM64, macOS, Windows.

**Startup check.** `src/runtime.ts` creates and queries an FTS5 trigram table in a throwaway in-memory database before the store opens the caller's file. If that fails, the CLI and the MCP server exit with the existing `UNAVAILABLE` code plus a `detail` line that names the Node.js version, the cause and the required floor. No database file is created. `tests/runtime_startup.test.ts` covers the check directly and through the CLI and MCP processes with a `node:sqlite` that lacks FTS5. `scripts/install_local.sh` keeps its own earlier check.
