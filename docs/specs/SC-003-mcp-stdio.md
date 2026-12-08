# SC-003 — MCP stdio interface

**Status:** APPROVED by the owner on 2026-12-02 (interactive question) · [Approval receipt](../contracts/receipts/SC-003-approval.md) · **Version:** 0.1 · **Implementation:** read-only reference preview

## Goal

Expose bounded read and proposal operations through an MCP stdio server without granting the model implicit authority or shell-like capabilities.

## Requirements

- Stdio is the only initial transport; protocol output uses stdout exclusively.
- Tool inputs and outputs have versioned schemas, explicit limits and typed errors.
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
| `@modelcontextprotocol/inspector` 1.0.8, command-line mode (`--cli`), announces itself as `inspector 1.0.8` | 2025-11-25 (client request and server reply observed on the wire) | stdio, one server process per request | initialize, `notifications/initialized`, `tools/list` (exactly `cortex_search` and `cortex_status`, closed read-only schemas), `cortex_status`, scoped `cortex_search` (own record found, other namespace absent), typed InvalidParams (-32602) for a forged `namespace`, a forged `principal`, a missing argument and an unknown tool, MethodNotFound (-32601) for `resources/list` and `prompts/list`, store bytes unchanged | Read-only preview only (G2 slice S1, [EC-04](../contracts/cycles.md#ec-04--g2-mcp-stdio) read side). **Third-party program, but not an independent protocol implementation:** its client is built on the same TypeScript SDK (1.32.2, deduplicated) as the server; `tests/mcp_independent_client.test.ts` is the SDK-free client, written in this repository. The client ignores stray stdout lines, so A5 is checked on the server's own stdout bytes copied by a tee helper. It prints a deprecation banner on stderr (v1 is in security-fix-only mode). One method per process: no cancellation, no concurrent calls, no limit probes (slices S2 and S3). License: `LICENSE` of the 1.0.8 tarball is Apache-2.0 plus MIT (see below) | `tests/mcp_real_client.test.ts`; offline run `scripts/test_mcp_real_client_offline.sh` in `unshare --user --net` on Linux x86-64 with Node.js 22.23.2 |

**Client license (read 2026-12-08 for the G2 S1 slice).** `@modelcontextprotocol/inspector` 1.0.8 declares `SEE LICENSE IN LICENSE`. The `LICENSE` file in the 1.0.8 package ([npm tarball](https://registry.npmjs.org/@modelcontextprotocol/inspector/-/inspector-1.0.8.tgz)) states a transition from MIT to Apache-2.0: new contributions are Apache-2.0, contributions whose authors have not agreed to relicense stay MIT, and the file carries the full Apache License 2.0 text and the MIT License text. Both are permissive and compatible with this MIT repository. The package is a development dependency: it is not shipped or linked into `src/`. The installed tree (about 280 packages) is MIT, ISC, Apache-2.0, BSD or 0BSD, plus `path-is-inside` (WTFPL OR MIT) and `rechoir` 0.6.2, whose `package.json` has no license field but whose `LICENSE` file is MIT. Version 2.18.0 (`latest`) has the same license text but requires Node `^22.23.4`, above the CI runtime, so 1.0.8 (`v1-latest`) is pinned.

Savia, Codex, Claude Code and OpenCode remain NOT_TESTED.
