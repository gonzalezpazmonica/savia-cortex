# Changelog

## Unreleased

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
- Add an FTS5 index per namespace to the store. A read-only server over a preview database that has no index now answers `UNAVAILABLE`.
- Add an optional `expires_at` to the scope file. An expired identity gets `IDENTITY_EXPIRED` from the CLI and from the MCP server. Its spec is still not approved: the change is held for the owner's decision.
- Add the local installer `scripts/install_local.sh` and the offline guard `scripts/offline_check.sh`.
- Docs: ADR-003 (SQLite/FTS5 store), the SC-006 approval receipt and the proposed SC-008 spec for MCP proposals.
