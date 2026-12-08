# Changelog

## Unreleased

- Fix the intermittent `UNAVAILABLE` of a `restore racing observe` run (CI run 48041144262). Most likely cause, reproduced but not observed in that run (it ran without `CORTEX_DIAGNOSE`, so its errcode was never seen; the next CI failure will print it): SQLITE_BUSY (errcode 5, "database is locked"). A restore holds the write lock through several back-to-back commits and each commit is bound by fsync, so on a slow disk a waiting observe outlasted the 3 s `busy_timeout`. The CLI wait is now `BUSY_TIMEOUT_MS` = 10 s (the read-only MCP server keeps 3 s), still bounded, and a longer hold still fails with `UNAVAILABLE`. The first read of the database no longer drops its cause, and a lock failure there is no longer reported like a missing FTS5 module. `CORTEX_DIAGNOSE=1` (optional, off by default) adds a second stderr line `{"cause":{name,message,errcode,errstr}}` with the original error; it is documented in the README.
- Verify the Node.js floor for FTS5 (ADR-003 amendment, 2026-12-08): 22.15.1 has no FTS5 and 22.16.0 does, checked with official binaries and the Node.js 22 changelog (nodejs/node#57621). `engines.node` stays `>=22.16.0` and the CI floor job tests that release. Add a fail-closed startup check (`src/runtime.ts`): the CLI and the MCP server exit with `UNAVAILABLE` and a `detail` message, and create no database, when the SQLite in Node.js cannot run FTS5.
- Record the owner's 2026-12-02 decision in the SC-006 receipt: SQLite with FTS5 accepted as the G1 dependency, and the implementation scope (PR #47 and PR #60, which replaces the closed PR #49) authorized; both EC-02 cycles (#47 on 2026-12-04, #60 on 2026-12-05) are merged. EC-02 entry conditions are met; G1 is not.
- SC-003 (MCP stdio interface) approved by the owner on 2026-12-02, with its approval receipt. No acceptance scenario is claimed as met.
- Initial design baseline: execution boundaries, proposed specifications, contracts, roadmap and pull-request workflow.
- No runtime implementation or gate completion is claimed.
- Define the v0.1 gates, governed decision revision, reuse strategy and comparative evaluation.
- Add Cortex PR preflight and default branch smoke checks.
- Add a TypeScript and SQLite reference CLI for synthetic observations, scoped search, withdrawal and snapshot restore.
- Expose scoped status and search through a local, read-only MCP stdio server.
- CI: run `npm ci` and `npm test` in a separate `cortex-tests` job, so a failing PR preflight no longer skips the suite. The job tests the minimum Node.js version read from `engines.node` in `package.json` and the pinned 22.23.3.
- Fix `export` failing with `statement has been finalized`: the store keeps the export statement alive while its rows are iterated. The Node.js floor is 22.16.0, the first release with the upstream fix (see the floor entry below).
- Verify MCP withdrawal visibility after restart, typed startup failure without a database, and record the negotiated protocol for the SDK client.
- Add an offline SQLite/FTS5 baseline probe for the G0 reuse ledger.
- Add a synthetic FTS5 probe that covers store transactions (rollback, reopen, rebuild from canonical) and cross-namespace bm25 ordering.
- Record the SC-005 reuse ledger per capability for SQLite/FTS5 and Vaults, with a test that keeps every row complete.
- Raise the Node.js floor to 22.16.0. Earlier 22.x releases can finalize an iterated SQLite statement during garbage collection.
- Reject an unknown store operation with `INVALID_INPUT` instead of returning nothing.
- PR preflight rejects event files without a pull request carrying base/head SHAs with a controlled error instead of a Python traceback.
- Close the MCP store and exit within 2000 ms when the client disconnects, instead of crashing on EPIPE.
- Return typed InvalidParams for malformed, oversized, unknown and task-augmented MCP calls before any storage read.
- Docs: ADR-003 (SQLite/FTS5 store), the SC-006 approval receipt and the proposed SC-008 spec for MCP proposals.
- Reject scope identities past their optional `expires_at` in the CLI (`IDENTITY_EXPIRED`) and in MCP tool calls. Document `IDENTITY_EXPIRED` and `expires_at` in the MCP contract and the local guide; pin `expires_at` parsing to the store timestamp rules with a parity test. `expires_at` now reuses the exported store `timestamp` validator instead of a copy, and the guide says expiry refuses every tool call and command while tool discovery keeps answering. An expired identity now answers a task-augmented `tools/call` with `IDENTITY_EXPIRED` instead of `INVALID_INPUT`, as the contract states; the expiry test covers it, uses a fresh MCP client per retry, and a guard checks that `identity.ts` imports the store validator. The MCP server now takes its expiry check through the `CortexServer` constructor, so it has no fail-open default. A scope file with a key other than `principal`, `namespace` and `expires_at` (for example a misspelled `expiresAt`) is now `INVALID_INPUT` instead of silently never expiring, and the expiry wiring guard resolves the check name once and rejects decoy or reassigned definitions. The MCP contract now states the unknown-key rejection and a test covers the MCP server exit.
- Add an idempotent `scripts/install_local.sh` and an offline check (`scripts/offline_check.sh`, with strace fallback) for a local Cortex install.
- `scripts/install_local.sh` now refuses a foreign `mcp.json` and forces mode 0600 on files that already existed; the docs-status guard checks that named scripts exist instead of banning their names.
- Keep one FTS5 index per namespace, rebuilt from the canonical records table, with isolation and rebuild tests.
- Answer a read-only search on a base without an index by scanning the namespace with the canonical rule, instead of UNAVAILABLE; close the database and raise a typed `UNAVAILABLE` when the rebuild on open fails.
- Add a deterministic power analysis for the v0.1 comparative evaluation (`scripts/power_v01.ts`, `docs/research/v0.1-power-analysis.md`), checked byte for byte by a test.
- Docs: propose SC-007 annex A1, a source-withdrawal slice without inference. It stays PROPOSED and starts only after G1 closes.
