# Threat-model coverage matrix v0

**Status:** audit snapshot, 2026-11-29. Not a security assessment. It records which threats and baseline controls of [threat-model-v0](../contracts/threat-model-v0.md) the merged code implements and which tests pin them. It does not change the threat model or the specs, which remain PROPOSED.

## Baseline and evidence

- Base: `main` at `cd3cfbadf7138dc7ef723f52cba351ebc4ed1620`. Line numbers below refer to this commit.
- Open draft PRs read, each at the head shown:

| PR | Branch | Head SHA | Test file read |
|---|---|---|---|
| #8 | `agent/overnight-20261129-cortex-continuacion` | `bb5ce5b55899f7b4c3ac1d09240b2aaa387da22c` | `tests/mcp.test.ts`, `tests/sqlite_fts5_probe.test.ts` |
| #9 | `agent/cortex-fts5-transactions` | `4cb24b6ad5e3e94e4741e85bcb52b504ebec3974` | `tests/sqlite_fts5_transactions_probe.test.ts` |
| #10 | `agent/cortex-g0-ledger-capabilities` | `da9f703aaa1691da0a5bd04151551174ed107bdf` | `tests/reuse_ledger.test.ts` |
| #11 | `agent/cortex-mcp-disconnect` | `092d19783f76197f6f5f88f2c485580b5a7eadff` | `tests/mcp_disconnect.test.ts` |
| #12 | `agent/cortex-mcp-input-limits` | `1eca3de563c8d3b22958681e7539dbfb3b940973` | `tests/mcp_limits.test.ts` |
| #13 | `agent/cortex-node-runtime-floor` | `e75d2d650253d0d8d220718f38d2caed63c5c03e` | `tests/runtime.test.ts` |
| #14 | `agent/verification-20261129-cortex-cli-surface-tests` | `d18933097778329617b93117788258a0506e6c74` | `tests/cli_surface.test.ts` |
| #15 | `agent/verification-20261129-cortex-concurrent-writes-tests` | `cb344f40f2a62e778ea0880f3d0c3f6b12d55462` | `tests/concurrent_writes.test.ts` |
| #16 | `agent/verification-20261129-cortex-idempotency-receipts-tests` | `5e12df749d22567e02bfa3de9d67d2e8f0c0e77d` | `tests/idempotency_receipts.test.ts` |
| #17 | `agent/verification-20261129-cortex-pr-plan-tests` | `480aa69f796554fda614249fcea86039b49a3d91` | `tests/pr_plan.test.ts` |
| #18 | `agent/verification-20261129-cortex-restore-bundle-tests` | `b2e70caf22d852d6ef6a8c9c5eedc59089c5318a` | `tests/restore_bundle.test.ts` |
| #19 | `agent/verification-20261129-cortex-search-export-tests` | `4f63819b5a3bac4e54b6e9f1f1f049471ed75864` | `tests/search_export.test.ts` |
| #20 | `agent/verification-20261129-cortex-store-input-bounds-tests` | `79afbf6dac5cf48651984b0bfc0cf7aa4985c007` | `tests/store_input_bounds.test.ts` |
| #21 | `agent/verification-20261129-cortex-validate-repo-tests` | `86b46c03df6fff1e34c73573cd03ae6b1f8c2aa2` | `tests/validate_repo.test.ts` |

- New tests in this branch: [`tests/threat_coverage.test.ts`](../../tests/threat_coverage.test.ts), referred to as **TC-1** to **TC-4** in test order.
- Status values: **implemented** (code and test exist), **implemented, untested → TC-n** (code in main, pinned only by this branch), **partial** (some of the scope is in code), **pending #N** (exists only in an open PR), **no implementation**, **out of v0.1** (providers, evaluators, approvals, models).
- Rows cite only behavior that exists in code. A control named in the model but missing from the code stays as no implementation, even where a spec promises it.

## Threats to test

| # | Threat | Status | Code in main | Tests |
|---|---|---|---|---|
| T1 | Prompt injection or poisoned memory changes a claim, procedure or proposed action | **partial**; claims, procedures and proposals **out of v0.1** | No model, claim or proposal code. Stored text is data only: search binds the query as a parameter (`src/store.ts:176-180`). The MCP surface has no write tool (`src/mcp.ts:19-69`). | `tests/mcp.test.ts:54` (main: exactly `cortex_search`, `cortex_status`); SQL metacharacters treated literally: #19 `search_export.test.ts:95-108` |
| T2 | Search, reranking, summaries, caches or exports disclose cross-namespace data | **implemented** for search, export and restore. Reranking, summaries and caches: **no implementation** (none exist) | Namespace taken from configured scope, a caller-supplied namespace is `UNAUTHORIZED` (`src/store.ts:154-157`); search and export filter `namespace=?` (`src/store.ts:178`, `:203`); restore requires `data.namespace === namespace` (`:221`) and inserts under the scope namespace (`:245`) | `tests/reference.test.ts:40-45` (main, includes truncation counts at limit 1); `tests/mcp.test.ts:63-82` (main); #19 `search_export.test.ts:140-158`, `:189-192`; #18 `restore_bundle.test.ts:142-152`, `:175-182`; #20 `store_input_bounds.test.ts:206-230`; #12 `mcp_limits.test.ts:169-211` |
| T3 | Revoked content reappears through derived artifacts or stale indexes | **implemented** | Revoke clears `text` and sets `withdrawn_at` (`src/store.ts:192-194`); search filters `withdrawn_at IS NULL` (`:178`); export and restore re-validate the version/text/withdrawn coherence (`:63-79`, `:206`, `:227`) | `tests/reference.test.ts:53-68` (main, across restart and restore); #19 `search_export.test.ts:121-138`, `:160-187`; #18 `restore_bundle.test.ts:112`; #8 `mcp.test.ts:21-122`; export fail-closed on a stale withdrawn row: **TC-2** |
| T4 | Model or client forges identity, approval, provenance or expected version | identity, provenance metadata, expected version: **implemented**; approval: **out of v0.1** | Identity is the scope file (`src/cli.ts:28`, `src/mcp.ts:92`); input `principal`, `id`, `version`, `recorded_at`, `withdrawn_at` are not read by observe, which assigns them (`src/store.ts:159-171`); expected version checked (`:185-191`) | Version: `tests/reference.test.ts:52` (main), #15, #16 `idempotency_receipts.test.ts:133-147`, #20 `store_input_bounds.test.ts:184-204`. Forged namespace: see T2. Forged principal/metadata in input: **TC-3**. See DECISION D2, D3 |
| T5 | Retried requests duplicate a write or spend | write: **implemented**; spend: **out of v0.1** | Receipt keyed by principal, namespace, operation and key with payload hash, inside `BEGIN IMMEDIATE` (`src/store.ts:113-142`) | `tests/reference.test.ts:34-35`, `:51` (main); #16 (whole file); #15 `concurrent_writes.test.ts:75-108` |
| T6 | Provider fallback leaks data or incurs cost without authorization | **out of v0.1** | No provider, model or network client in `src/` | — |
| T7 | Path traversal, symlinks, SSRF, unsafe deserialization or malicious archive content crosses a boundary | malicious archive (restore bundle): **implemented**; deserialization: JSON only; path traversal, symlinks: **no implementation**; SSRF: no URL-fetch surface | Bundle bounded and verified before any write (`src/store.ts:220-239`); target must be empty (`:241-244`); inputs parsed only with `JSON.parse` (`src/cli.ts:15`, `:28`); database and scope paths are trusted operator arguments (`src/cli.ts:21-28`) | #18 (whole file); `tests/reference.test.ts:59-65` (main); #14 `cli_surface.test.ts:51-62`. Paths and symlinks: no test, see DECISION D5 |
| T8 | Logs or receipts expose credentials or source text | **implemented** | CLI errors print only `{error: code}` (`src/cli.ts:38-43`); MCP diagnostics print only a code (`src/mcp.ts:79-81`); write receipts are `{record_id, version, receipt}` (`src/store.ts:170`, `:195`); hits omit text (`:177`) | CLI errors: `tests/reference.test.ts:21-25` (main), #14 `cli_surface.test.ts:28-33`, `:51-87`; hits: #19 `search_export.test.ts:140-158`; receipts on stdout and in `receipts`: **TC-1**; redacted error for a blocked write: **TC-4**. See DECISION D4 |
| T9 | Evaluator manipulation promotes an unsafe candidate | **out of v0.1** | No evaluator or promotion code | — |
| T10 | Resource exhaustion causes unbounded retries, queue growth or storage corruption | **partial** | Input bounds (`src/store.ts:30-40`), stdin cap 8 MiB (`src/cli.ts:12`), export/restore caps (`src/store.ts:12-13`, `:200-218`, `:222`), search `limit` 1–50 (`:175`), lock wait bounded by `busy_timeout` (`:86`), rollback on failure (`:113-123`); MCP frame cap (`src/mcp.ts:96`). No retry loop or queue exists | #20 (whole file); #14 `cli_surface.test.ts:64-69`; `tests/reference.test.ts:72-88` (main); #19 `search_export.test.ts:194-207`; #18 `restore_bundle.test.ts:134-140`; #15; #16 `:149-177`; bounded lock wait: **TC-4**; MCP limits: **pending #12** |

> Update 2026-12-08: the CLI `busy_timeout` is now `BUSY_TIMEOUT_MS` = 10 000 ms (`src/store.ts:22`); the read-only MCP server kept `READ_BUSY_TIMEOUT_MS` = 3 000 ms; since 2026-12-24 (SC-009) it is now 5 000 ms. The `src/store.ts:86` and `busy_timeout 3000` references in T10 and in the TC-4 mutation M6 below describe the report as dated, not the current code.

> Update 2026-12-24: since SC-012, `src/phone.ts` imports `node:http`, `node:https` and `node:net` to listen (off unless started), and `src/phone_page/app.js` asks that same server. The T6, C8 and C9 rows describe the tree as dated.

## Baseline controls to specify and verify

| # | Control | Status | Code in main | Tests |
|---|---|---|---|---|
| C1 | Deny by default | **partial** | CLI allowlist of five operations, usage and exit 2 otherwise (`src/cli.ts:4`, `:22-27`); MCP unknown tool rejected (`src/mcp.ts:118-119`) and unknown argument keys rejected (`:110`). `Store.execute` has no `default` branch (`src/store.ts:158-249`), and extra input fields are ignored rather than denied | #14 `cli_surface.test.ts:35-49`; `tests/mcp.test.ts:72-82` (main, extra `namespace` key); unknown tool and keys: **pending #12**. See HALLAZGO H1, DECISION D2 |
| C2 | ACL before retrieval | **implemented** | Namespace check precedes every operation (`src/store.ts:154-157`); SQL filters by namespace (`:178`, `:188`, `:203`) | #20 `store_input_bounds.test.ts:206-230` (namespace check wins over other invalid fields); see T2. Foreign id indistinguishable from absent: `tests/reference.test.ts:48` (main), #12 `mcp_limits.test.ts:169-211` |
| C3 | Untrusted model output | **partial**; no model in v0.1 | MCP exposes only read tools and opens the store read-only (`src/mcp.ts:19-69`, `:98`). `readOnlyHint` annotations are not enforcement (`docs/contracts/mcp-v0.md`) | `tests/mcp.test.ts:54` (main) |
| C4 | Least privilege | **implemented** | `umask(0o077)` in CLI and MCP (`src/cli.ts:19`, `src/mcp.ts:84`); MCP read-only database (`src/store.ts:84-95` via `src/mcp.ts:98`) | #14 `cli_surface.test.ts:89-101` (mode 0600); #8 `mcp.test.ts:124-147` (missing database not created) |
| C5 | Bounded inputs, outputs, time and retries | inputs, outputs: **implemented**; time: lock wait **implemented**, MCP deadline **pending #11**; retries: **no implementation** (no retry code exists) | see T10 | see T10; lock-wait bound: **TC-4**; disconnect deadline: #11 `mcp_disconnect.test.ts:89` |
| C6 | Idempotent writes | **implemented** | `src/store.ts:125-142` | see T5 |
| C7 | Version checks | **implemented** | `src/store.ts:185-191`; restore accepts only versions 1–2 (`:67`) | see T4; #18 `restore_bundle.test.ts:112-120` |
| C8 | Local-only default | **implemented** | Only `node:sqlite`, `node:fs`, `node:crypto` and the MCP stdio transport are imported in `src/` | `scripts/test_offline.sh` + `tests/offline_smoke.ts` (main, network namespace; manual, not part of `npm test` or CI) |
| C9 | No implicit egress | **implemented** (no egress code exists) | as C8 | as C8 |
| C10 | Secret references | **no implementation** | No credentials are handled in v0.1 | — |
| C11 | Minimized logs | **implemented** | see T8 | see T8 |
| C12 | Backup integrity and restore | **implemented** for accidental damage | Per-record hashes and manifest digest checked before any write; empty target required (`src/store.ts:220-247`) | `tests/reference.test.ts:55-69` (main); #18 (whole file); #19 `search_export.test.ts:160-187`. See DECISION D3 |
| C13 | Independent evaluation | **out of v0.1** | — | — |
| C14 | Human authorization bound to an exact candidate hash | **out of v0.1** | No approval or candidate code | — |

> Update 2026-12-24: C1 counts the CLI of the base commit. The CLI now has seven operations (`observe`, `search`, `revoke`, `export`, `restore`, `batch`, `status`; `src/cli.ts`) and the `proposals` commands `list`, `show`, `accept` and `reject` (`src/proposals_cli.ts`), with usage and exit 2 for anything else. Statuses and line numbers in the matrix still describe the report as dated, not the current code.

## New tests and the mutations they kill

Each mutation was applied temporarily to the merged code and reverted; `git diff origin/main -- src scripts` is empty. "Existing" means `tests/reference.test.ts`, `tests/mcp.test.ts` and the store and CLI test files of #14, #15, #16, #18, #19 and #20 run together (49 tests).

| Test | Threat / control | Mutation | Existing | New |
|---|---|---|---|---|
| TC-1 receipts carry no source text or reason | T8, C11 | M1 `src/store.ts:170` observe receipt also returns `text` | 49 pass | TC-1 fails |
| TC-1 | T8, C11 | M2 `src/store.ts:195` revoke `receipt: reason` | 49 pass | TC-1 fails |
| TC-2 export fails closed on a stale withdrawn row | T3 | M3b `src/store.ts:206` `{...row}` instead of `validateRecord(row)` | 49 pass | TC-2 fails |
| TC-3 input principal and metadata are not identity or provenance | T4, C2 | M4 `src/store.ts:163` receipt identity takes `data.principal` | 49 pass | TC-3 fails |
| TC-3 | T4 | M5 `src/store.ts:168` `recorded_at` taken from input | 49 pass | TC-3 fails |
| TC-4 blocked write fails in bounded time, redacted | T10, C5 | M6 `src/store.ts:86` `busy_timeout` 3000 → 60000 | 49 pass | TC-4 fails (child killed at 15 s) |
| TC-4 | T8, C11 | M7 `src/cli.ts:40` error message printed instead of `UNAVAILABLE` | #14 fails too | TC-4 fails |

M3 (`row` without copy) is also killed by #18 `restore_bundle.test.ts:61` through the null-prototype row, not through the threat; M3b isolates the threat.

## Findings

- **H1 (HALLAZGO).** `Store.execute` has no `default` branch (`src/store.ts:158-249`): an operation outside the five returns `undefined` instead of a typed error. Unreachable through the CLI (allowlist at `src/cli.ts:22`) and MCP (only `search`), so the impact is limited to library callers. Reproduction: `new Store(':memory:').execute({principal:'p',namespace:'one'}, 'delete' as never, {})` returns `undefined`. Proposed fix: `default: throw new CortexError('INVALID_INPUT')`, with a test.

## Decisions no spec fixes

- **D1.** Restore rejects a target holding data of any namespace with `TARGET_NOT_EMPTY` (`src/store.ts:241-244`), which reveals that another namespace has data. SC-006 says "empty target" without saying whether target means instance or namespace.
- **D2.** The CLI and the store ignore input fields they do not read (`principal`, `id`, `recorded_at`, `withdrawn_at`, …) instead of rejecting them, while MCP rejects unknown keys. SC-003 requires a forged principal to be "rejected" for MCP only. TC-3 accepts either outcome and only pins that the forged value never takes effect.
- **D3.** Bundle hashes are unkeyed SHA-256 (`src/store.ts:54-56`), so they detect damage but not forgery: whoever can call restore can seal any `source_ref`, `recorded_at` or withdrawal state into an empty target. Authenticity depends on key management, an open question in the threat model.
- **D4.** After revocation, `receipts.payload_hash` keeps the SHA-256 of `[source_ref, observed_at, text]` (`src/store.ts:128`, `:137-139`), so a guessable withdrawn text can still be confirmed offline. Deletion propagation is an open question in the threat model.
- **D5.** Database and scope paths, symlinks included, are trusted operator input; there is no path or symlink policy to test.
- **D6.** TC-2 pins that export fails with a `CortexError` on an incoherent stored row, not which code it uses (today `INVALID_BUNDLE`, from `validateRecord`).
