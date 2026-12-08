# Changelog

## Unreleased

- Record the owner's G1 decision of 2026-12-08: G1 is met, on the evidence of the EC-02 acceptance receipt (interactive answer, no immutable grant link). ROADMAP, the SC-006 receipt, EC-04 and the G2 decision packet are updated. An intermittent restore-versus-observe race test on Node 22.16 stays in follow-up (investigation on the PR #66 branch) and does not reopen G1.
- Close the G1 acceptance deviations 3 and 4: the SC-006 scenario's `index_rebuild` step now runs (delete the indexes, rebuild from the store, same results, namespaces still filtered), and `scripts/offline_check.sh` fails closed when the `--map-current-user` namespace probe is denied, naming the weaker strace path as an explicit opt-in that says it is weaker. The receipt gains a "Re-run" section with the full scenario inside `unshare --user --net` (12 steps PASS).
- Record the EC-02 G1 acceptance run in `docs/contracts/receipts/EC-02-G1-acceptance.md`: install, offline run in a real network namespace (`unshare --user --net`) and under strace, 318 passing tests, namespace filtering, revocation and restore (first run on `879a6fd`, final run on one commit, x86_64). It proposes G1 as met: criterion 4 rests on the `index_rebuild` step passing plus the reproducible tests; the owner decides, and no status changes. `tests/g1_acceptance_receipt.test.ts` keeps the receipt from claiming what was not observed.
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
- Docs: propose EC-04 (G2 MCP stdio) as a candidate contract, with a slice plan and a decision packet for the owner. It is not granted and G2 stays NOT STARTED.
- Add `docs/research/adversarial-case-conformance.md`, a documentation-only table that crosses 20 adversarial cases from an external proposal of the operator (2026-12-07) with the SC-006, SC-007, annex A1, SC-004, SC-002 and v0.1 criteria. It records 7 covered, 9 partial and 4 gaps, and lists proposals for after G1. No spec or criterion changes.
- Docs: propose four PROPOSED annexes for the gaps of the adversarial conformance table: SC-007 A2 (cached answers under a changed policy), A3 (what a deletion receipt may claim), A4 (source past its validity) and SC-006 annex A1 (restore with an unknown schema version). Each amends nothing in force and starts only after G1 closes.
