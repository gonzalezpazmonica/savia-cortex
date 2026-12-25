# Local reference preview

This synthetic-data preview implements the first local CLI slice. It gives the Vaults comparison a runnable SQLite reference. The backend decision and release gates are open.

Use Node.js 22.23.3 for the CI-tested environment. Node's bundled SQLite and TypeScript loader run the project directly. Run `npm test` from the repository root. The CLI integration test launches a fresh CLI process for each operation.

### Runtime floor

The supported floor is Node.js 22.16.0, declared in `package.json` `engines`. In Node.js 22.14.0 and 22.15.1, an iterator from `StatementSync.prototype.iterate()` does not keep its prepared statement alive. Garbage collection during iteration finalizes the statement, and the next step throws `ERR_INVALID_STATE: statement has been finalized`. Snapshot export iterates over large rows, so the size-limit test fails there. Node.js 22.16.0 includes the upstream fix ([nodejs/node#56840](https://github.com/nodejs/node/pull/56840)). `tests/runtime.test.ts` reproduces the defect with an explicit collection. It also checks that the declared floor matches the verified floor and that the running Node.js meets it.

The same floor is the first release whose `node:sqlite` includes FTS5. The SQLite store depends on FTS5. In Node.js 22.14.0 and 22.15.1, creating an FTS5 table fails with `no such module: fts5`. The floor is verified for FTS5 on official Linux x86-64 builds (ADR-003, amendment of 2026-12-08). At startup the CLI and the MCP server check that FTS5 works and exit with `UNAVAILABLE` and a `detail` message if it does not (`src/runtime.ts`, `tests/runtime_startup.test.ts`). `tests/runtime_fts5.test.ts` creates in-memory FTS5 tables with the `unicode61` tokenizer and with the `trigram case_sensitive 0` tokenizer, then checks that `MATCH` returns the expected synthetic row.

Observed on Linux x86-64 on 2026-11-29 and 2026-11-30 with official Node.js binaries, after checking them against the published SHA-256 sums:

| Node.js | `npm test` | `tests/runtime_fts5.test.ts` | Result |
|---|---|---|---|
| 22.14.0 | Fails | Fails | Size-limit export, floor check and GC check fail with `statement has been finalized` or the floor message. Both FTS5 checks fail with `no such module: fts5`. |
| 22.15.1, the last 22.15 release | Fails | Fails | Same failures as 22.14.0. |
| 22.16.0 | Passes | Passes | All tests pass. |
| 22.23.2 | Passes | Passes | All tests pass. |
| 22.23.3 | Passes | Passes | All tests pass. This version runs in CI. |

The floor applies to official builds. A Debian 22.22.1 package passed the direct GC check, but it fails every test file with `ERR_NO_TYPESCRIPT` because it is built without type stripping.

`npm` reports `EBADENGINE` as a warning below the floor. It does not block installation unless `engine-strict` is enabled.

On Linux, run `bash scripts/test_offline.sh` from the repository root. The script verifies that the network namespace differs from the host and has only loopback. It exercises the SQLite store through ingestion, search, withdrawal, reopen and restore with synthetic data. It uses Node.js built-ins and needs no package installation. The host must allow unprivileged user and network namespaces. The standard suite separately checks the CLI processes and MCP stdio. Clean installation and full offline MCP interoperability remain release checks.

Observed locally on Linux x86-64 with Node.js 22.23.3. The isolated store scenario passed, including exclusion of the withdrawn observation after reopening and restoring. This observation covers the storage core in the tested environment.

## Run the CLI

Use a private temporary directory. The operator provides a trusted scope file and database path. Process-level filesystem access remains the authority boundary for this preview.

```sh
scratch=$(mktemp -d)
printf '%s\n' '{"principal":"demo-operator","namespace":"demo"}' > "$scratch/scope.json"
printf '%s\n' '{"source_ref":"fixture:report","observed_at":"2026-11-28T12:00:00Z","text":"release readiness","idempotency_key":"demo-observe"}' |
  npm run --silent cortex -- observe "$scratch/scope.json" "$scratch/cortex.sqlite"
printf '%s\n' '{"query":"readiness","limit":10}' |
  npm run --silent cortex -- search "$scratch/scope.json" "$scratch/cortex.sqlite"
```

To withdraw the observation, send `record_id` from the first response, `expected_version: 1`, a `reason` and a new `idempotency_key` to `revoke`. To export, send `{}` to `export` and capture stdout to a file. Pass that file on stdin to `restore` with a new database and the same namespace. Exports include per-record and bundle hashes for integrity. The CLI reports typed errors on stderr.

## Scope of the evidence

- Search filters by scope before sorting and returns at most 50 results. SQLite may scan the whole scope. Its built-in case folding is ASCII. The preview has no separate index to rebuild.
- The database stores the current observation version and withdrawal. It redacts withdrawn text from normal reads and new exports. History, downstream dependency tracking and secure physical deletion remain release work.
- Export and restore cap snapshots at 4,096 records and 8 MiB of JSON. Ingestion can exceed that export capacity in this preview. Restore checks hashes and scope and requires an empty target. An unkeyed hash checks integrity. Source authenticity, replay history portability and rollback prevention against older snapshots require additional authority and an external withdrawal watermark.
- The CLI integration scenario covers process restart, conflicting and identical retries, denied cross-scope access, stale versions, corrupt snapshot rejection and restoration of a withdrawal. The CLI itself uses Node.js built-ins. The MCP adapter uses the SDK fixed in the lockfile. A clean install in a network-denied environment remains a release check.

See [SC-006](../specs/SC-006-deterministic-first-slice.md) and the [release gates](../releases/v0.1.md).

## Connect an MCP client

Provision the pinned SDK with `npm ci --ignore-scripts`. Initialize a synthetic database with the CLI before starting MCP. Configure a local client with the following command and absolute paths:

```text
node --experimental-strip-types /absolute/path/to/src/mcp.ts /absolute/path/to/scope.json /absolute/path/to/cortex.sqlite
```

The process opens the existing database read-only. It publishes `cortex_status`, `cortex_search`, `cortex_find` (provisional, [not accepted](../specs/SC-009-relevance-search.md)) and `cortex_get`. The operator's scope file determines visibility. Search accepts only `query` and `limit` and returns structured hits, source references and a truncation flag. Model input cannot select a namespace. Extra keys, non-object arguments, queries over 1024 UTF-8 bytes and task-augmented calls get JSON-RPC InvalidParams with `data.code` `INVALID_INPUT`; unknown tools get `UNKNOWN_TOOL`. These checks run before storage is read. A record in another namespace is denied exactly like an absent one. Stdout carries only MCP, with diagnostic codes on stderr. Writes continue through the local CLI.

### Reproduce the MCP checks

With dependencies already provisioned, run these commands from the repository root. `npm test` includes `tests/mcp.test.ts`, which uses local synthetic fixtures without network or model calls.

```sh
npm test
git diff --check
```

- The official TypeScript MCP SDK client (1.32.2) negotiates protocol `2025-11-25` over stdio, sees server `savia-cortex` `0.1.0-preview` with only the tools capability, discovers the two read-only tools, receives `ready` from `cortex_status` and finds a matching observation in the configured namespace. The test also checks that a caller-supplied namespace is rejected.
- After the test closes the server and withdraws the observation through the local store, a fresh MCP process opens the same database. The original query succeeds with zero hits, and another query still finds an active observation in the same namespace.
- With a valid synthetic scope and an absent database path, the connection closes during initialization, stderr reports `UNAVAILABLE`, and the fixture directory still contains only its scope file.
- A separate test disconnects during queued calls by stdin EOF, client crash or closed stdout. It checks that the store closes and the process exits within the declared deadline.

The MCP evidence covers this SDK client, stdio and reopening the same SQLite file. Compatibility with other clients, recovery from older snapshots, and continuity of derived views remain unverified by these MCP checks. G1 and G2 remain open. See the [MCP specification](../specs/SC-003-mcp-stdio.md) for remaining release work and the [release gates](../releases/v0.1.md).
