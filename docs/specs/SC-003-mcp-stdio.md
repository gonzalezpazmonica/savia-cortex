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

Savia, Codex, Claude Code and OpenCode remain NOT_TESTED.
