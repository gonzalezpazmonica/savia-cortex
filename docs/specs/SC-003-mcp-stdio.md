# SC-003 — MCP stdio interface

**Status:** APPROVED by the owner on 2026-12-02 (interactive question) · [Approval receipt](../contracts/receipts/SC-003-approval.md) · **Version:** 0.1 · **Implementation:** read-only reference preview

## Goal

Expose bounded read and proposal operations through an MCP stdio server without granting the model implicit authority or shell-like capabilities.

## Requirements

- Stdio is the only initial transport; protocol output uses stdout exclusively.
- Tool inputs and outputs have versioned schemas, explicit limits and typed errors ([schema version](../contracts/mcp-v0.md#schema-version), [error table](../contracts/mcp-v0.md#error-table)).
- Identity comes from configured process/client context, never a caller-controlled model field.
- ACL checks precede lookup, ranking, explanation and pagination.
- Mutations are staged proposals requiring provenance, idempotency key and expected version.
- No tool exposes arbitrary filesystem, shell, SQL or URL access.
- Resource URIs obey the same authorization policy as tools.

## Acceptance scenarios

- A conforming test client completes initialize, tool discovery and a scoped read/call exchange.
- Invalid and oversized payloads are rejected before retrieval or mutation.
- A forged namespace/principal, expired identity and replayed write are rejected without data disclosure or duplicate effects.
- Unauthorized object identifiers produce the same externally visible denial shape as absent objects.
- Stdout contains only protocol frames; diagnostics go to stderr and redact content/secrets.
- Protocol disconnect cancels or safely checkpoints active work within the declared deadline ([MCP contract](../contracts/mcp-v0.md#disconnect)).

## Compatibility record

For every tested client, record exact client version, protocol version, transport, supported operations, limitations and test evidence. Compatibility is not inferred from MCP support claims.

| Client | Protocol | Transport | Operations observed | Limitations | Evidence |
|---|---|---|---|---|---|
| Official TypeScript MCP SDK client 1.32.2 | 2025-11-25 | stdio | initialize, tool discovery, `cortex_status`, scoped `cortex_search`, rejection of a caller-supplied namespace, withdrawal visible after restart, typed startup failure with an absent database | Read-only tools only. No proposals, resources, cancellation or limit probes. Same SDK as the server, so it is not an independent client for R2. | `tests/mcp.test.ts` on Linux x86-64 with Node.js 22.23.3 |
| `@modelcontextprotocol/inspector` 1.0.8, command-line mode (`--cli`), announces itself as `inspector 1.0.8` | 2025-11-25 (client request and server reply observed on the wire) | stdio, one server process per request | initialize, `notifications/initialized`, `tools/list` (exactly `cortex_get`, `cortex_search` and `cortex_status`, closed read-only schemas), `cortex_status`, scoped `cortex_search` (own record found, other namespace absent), typed InvalidParams (-32602) for a forged `namespace`, a forged `principal`, a missing argument and an unknown tool, MethodNotFound (-32601) for `resources/list` and `prompts/list`, store bytes unchanged | Read-only preview only (G2 slice S1, [EC-04](../contracts/cycles.md#ec-04--g2-mcp-stdio) read side). **Third-party program, but not an independent protocol implementation:** its client is built on the same TypeScript SDK (1.32.2, deduplicated) as the server; `tests/mcp_independent_client.test.ts` is the SDK-free client, written in this repository. The client ignores stray stdout lines, so A5 is checked on the server's own stdout bytes copied by a tee helper. It prints a deprecation banner on stderr (v1 is in security-fix-only mode). One method per process: no cancellation and no concurrent calls. Slice S2 adds a limit probe: `DEADLINE_EXCEEDED` and `WORK_CAP_EXCEEDED` as typed tool errors and an unchanged normal answer, with cancellation covered by the hand-written client only (`tests/mcp_cancellation.test.ts`). Slice S4 adds three probes of `cortex_get` (own record in the envelope, byte-identical `NOT_FOUND` for an absent id and an id of another namespace, forged arguments and expired identity). Slice S3 adds three probes: the versioned envelope with the published output schemas, `INVALID_INPUT` and `UNKNOWN_TOOL` as distinct -32602 denials (the client prints the code and message, not the error `data`, so the typed `data.code` is observed only with the hand-written client in `tests/mcp_error_table.test.ts`), and `IDENTITY_EXPIRED`. License: `LICENSE` of the 1.0.8 tarball is Apache-2.0 plus MIT, and CC-BY-4.0 for documentation (see below). Node.js 22.16 (the `engines` floor) has not been run with this client: pending | `tests/mcp_real_client.test.ts`; offline run `scripts/test_mcp_real_client_offline.sh` in `unshare --user --net` on Linux x86-64 with Node.js 22.23.2; S8 run `scripts/test_g2_acceptance.sh` (S1 to S4 test files, then this client's file) on the same host and Node.js, in `unshare --user --net` because the host denied `--map-current-user`, interfaces `lo` only, all passing. That run is a script check on a development branch, not the EC-04 execution receipt, which is written on `main` |

**Client license (read 2026-12-08 for the G2 S1 slice).** `@modelcontextprotocol/inspector` 1.0.8 declares `SEE LICENSE IN LICENSE`. The `LICENSE` file in the 1.0.8 package ([npm tarball](https://registry.npmjs.org/@modelcontextprotocol/inspector/-/inspector-1.0.8.tgz)) states a transition from MIT to Apache-2.0: new contributions are Apache-2.0, contributions whose authors have not agreed to relicense stay MIT, and documentation contributions (excluding specifications) are CC-BY-4.0, and the file carries the full Apache License 2.0 text, the MIT License text and the CC-BY-4.0 notice. All three are permissive or attribution-only and compatible with this MIT repository. The package is a development dependency: it is not shipped or linked into `src/`. The installed tree (about 280 packages) is MIT, ISC, Apache-2.0, BSD or 0BSD, plus `path-is-inside` (WTFPL OR MIT) and `rechoir` 0.6.2, whose `package.json` has no license field but whose `LICENSE` file is MIT. Version 2.18.0 (`latest`) has the same license text but requires Node `^22.23.4`, above the CI runtime, so 1.0.8 (`v1-latest`) is pinned.

**Advisories the dependency adds (`npm audit` on the S1 branch, 2026-12-08).** The tree has 9 advisories: 6 high and 3 moderate, against 1 high on main (`cross-spawn`, which was already there). The 8 new ones are development only: `zod` below 4.6.6 (memory exhaustion, in four nested copies under the inspector packages), `@mcp-ui/client`, the three inspector packages and the `shx`, `shelljs` and `glob` chain. npm proposes inspector 2.13.0 as the fix, a major version that needs a newer Node. The accepted risk is that the client only runs in tests, against synthetic fixtures and without network. To keep it out of user installs, `scripts/install_local.sh` runs `npm ci --omit=dev`, and `tests/install_local.test.ts` pins that flag.

**Node floor.** The client was run on Node.js 22.23.2 only. The `engines` floor, 22.16.0, and the CI runs have not been executed with it: pending, not claimed. The inspector declares Node `>=22.7.5`, so no conflict is declared.

**SC-009 (2026-12-23): `cortex_find` added.** The tool list is now `cortex_find`, `cortex_get`, `cortex_search` and `cortex_status`; the other three tools and their schema version are unchanged. Observed with `cortex_find`: the official TypeScript SDK client 1.32.2 (closed schemas, envelope validated against the published output schema, `INVALID_INPUT`, `WORK_CAP_EXCEEDED`, `DEADLINE_EXCEEDED`; `tests/sc009_mcp.test.ts`) and `@modelcontextprotocol/inspector` 1.0.8 (one in-scope call; `tests/mcp_real_client.test.ts`). Linux x86-64, Node.js 22.23.2, not on the 22.16.0 floor. The hand-written client has not called it.

Savia, Codex, Claude Code and OpenCode remain NOT_TESTED.
