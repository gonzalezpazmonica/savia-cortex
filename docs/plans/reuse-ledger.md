# G0 reuse ledger

Initial source inventory, 2026-11-28. GitHub returned the commit IDs and license metadata below. The pinned trees contain the linked files. License scope, compatibility and runtime behavior still need review.

| Candidate | Pinned evidence | Disposition and next check |
|---|---|---|
| Savia Vaults | [Package in Savia](https://github.com/gonzalezpazmonica/savia/blob/16575017e5099e7b47d7a31ebfb6b00591ae6d1b/projects/savia-vaults/package.json) and [root license](https://github.com/gonzalezpazmonica/savia/blob/16575017e5099e7b47d7a31ebfb6b00591ae6d1b/LICENSE). GitHub reports MIT for Savia. | UNKNOWN. Inspect package boundaries, licensing exceptions, supported APIs and consumers for search, export and restore. |
| Graphiti | [Root license](https://github.com/getzep/graphiti/blob/343a7bb1fa950946a3c43ebbdf5bffeb00ff843e/LICENSE). GitHub reports Apache-2.0. | UNKNOWN. Inspect temporal invalidation, supported storage and any required external services. |
| Letta Code | [Root license](https://github.com/letta-ai/letta-code/blob/120685984d8f132acc1fd93656a6b715a9e44a85/LICENSE). GitHub reports Apache-2.0. | UNKNOWN. Inspect history, export and the separation between review and automatic changes. |
| SQLite/FTS5 | Baseline candidate. Bundled with Node.js 22.23.3 as SQLite 3.51.3 with `ENABLE_FTS5`. Node.js 22.14.0 bundles SQLite 3.47.2 without FTS5. See the [baseline probe](#sqlitefts5-baseline-probe). | UNKNOWN. FTS5 availability and scoped matching were observed on the CI runtime. The [transaction probe](#sqlitefts5-transaction-and-ranking-probe) verified transaction behavior and namespace filters, and found that bm25 order leaks across namespaces in a shared table. Pending: runtime floor, portable restore on the proposed target and ARM64. |

Next cycle owner is the Cortex implementer. The output is an evidence ledger per capability and an ADR for the owner's interactive decision. No component has been selected.

See [ADR-002](../adr/ADR-002-vaults-reuse.md) for the code evidence and isolation and compatibility checks needed before adopting Vaults.

## Vaults CLI projection probe

Run `python3 scripts/probe_vaults.py savia-vaults` with an approved Vaults installation, or pass `node /absolute/path/to/dist/cli/search.js` for an existing build. The probe supplies two temporary synthetic projections and an isolated cache. It runs a fresh CLI process per query and prints the observed hit paths.

A local prebuilt Vaults CLI on Node.js 22.23.3 returned `[["first.md"],["second.md"]]`. After removing the first projection file, it returned `[[],["second.md"]]`. This demonstrates the two synthetic paths and cache refresh for that installed build. Build provenance, clean installation, network-denied execution, policy enforcement inside a projection and differential performance against SQLite remain open. Projection directories model separate scopes for the probe. They do not establish an authorization boundary for arbitrary Vaults callers.

## SQLite/FTS5 baseline probe

Run `node --experimental-strip-types scripts/probe_sqlite_fts5.ts`. The probe uses in-memory databases and synthetic text, with no files, network or packages. `tests/sqlite_fts5_probe.test.ts` repeats it in `npm test`. If the runtime lacks FTS5, it prints only the runtime record and exits 1.

Observed on Linux x86-64 with Node.js 22.23.3 and SQLite 3.51.3:

- One FTS5 table with an unindexed namespace column, filtered by `ns = ?` inside the `MATCH` query, returned only the caller's record. A removed row stopped matching, and `integrity-check` passed.
- The default `unicode61` tokenizer matched `éxito` with `Éxito`. The current reference store uses ASCII-only case folding.
- In a shared table, the bm25 score of an unchanged namespace record changed when another namespace gained 50 matching records (-9.24e-7 to -5.71e-7). A table holding only that namespace reproduced the isolated score. Shared-table scores and score-based ordering therefore carry statistics from other namespaces. This probe does not establish whether ordering within a namespace changes observably.

Node.js 22.14.0 with SQLite 3.47.2 reports no FTS5 support. `package.json` currently declares `node >=22.13.0`. The minimum runtime for an FTS5 baseline is still unpinned.
## SQLite/FTS5 transaction and ranking probe

Run `node --experimental-strip-types scripts/probe_fts5_transactions.ts`. `tests/sqlite_fts5_transactions_probe.test.ts` runs it in `npm test`. The probe makes the store schema with the reference `Store`, then adds an external-content FTS5 table over `records`. Triggers keep that table up to date, so index writes happen inside the store's own `BEGIN IMMEDIATE` transaction. The probe uses temporary files and synthetic text only, needs no network and does not change `src/`.

Observed on 2026-11-29 with Node.js 22.23.3 (SQLite 3.51.3, x64), at commit `cd3cfba` plus the probe:

| Check | Command step | Result |
|---|---|---|
| Rollback | A trigger aborts the receipt insert, which runs after the record and its index row are written. | `observe` throws `probe-abort`. The store holds 0 records, `canary` matches nothing and `integrity-check` passes. If `ROLLBACK` in `src/store.ts` is temporarily changed to `COMMIT`, the test fails (`records` 1, expected 0). |
| Reopen | Commit two records and withdraw one, then open a new `Store` and a new connection. | `readiness` returns only `fixture:a:kept`. The withdrawn term `draft` matches nothing. Integrity passes. |
| Rebuild from canonical | Run `delete-all`, then `rebuild` from `records`. | After `delete-all` there are no hits. After `rebuild` the results match the reopen results, the withdrawn record stays absent and integrity passes. |
| Multi-term across namespaces | Run `alpha beta` and `alpha OR beta` with `namespace = 'a'` in one shared table. | No hits come from namespace `b` (0 foreign hits). `alpha beta` returns `[both-alpha, both-beta]`. |
| bm25 order | Run `alpha OR beta` before and after namespace `b` gains 50 records that contain only `alpha`. | The order in shared table `a` changes from `[both-alpha, both-beta, beta-only]` to `[both-beta, beta-only, both-alpha]`. A per-namespace table rebuilt from `records` keeps the first order. |

The transactional checks have no gaps for this use: rollback, reopen and rebuild from canonical behave as required. A shared table filters the result set correctly, but the corpus statistics of other namespaces change the order inside a namespace, not just the scores. Any bm25 ordering would therefore need one index per namespace, or results that are not ordered by score. D1 makes that choice. This probe does not.
