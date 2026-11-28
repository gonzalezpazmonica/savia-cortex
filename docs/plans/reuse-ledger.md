# G0 reuse ledger

Initial source inventory, 2026-11-28. GitHub returned the commit IDs and license metadata below. The pinned trees contain the linked files. License scope, compatibility and runtime behavior still need review.

| Candidate | Pinned evidence | Disposition and next check |
|---|---|---|
| Savia Vaults | [Package in Savia](https://github.com/gonzalezpazmonica/savia/blob/16575017e5099e7b47d7a31ebfb6b00591ae6d1b/projects/savia-vaults/package.json) and [root license](https://github.com/gonzalezpazmonica/savia/blob/16575017e5099e7b47d7a31ebfb6b00591ae6d1b/LICENSE). GitHub reports MIT for Savia. | UNKNOWN. Inspect package boundaries, licensing exceptions, supported APIs and consumers for search, export and restore. |
| Graphiti | [Root license](https://github.com/getzep/graphiti/blob/343a7bb1fa950946a3c43ebbdf5bffeb00ff843e/LICENSE). GitHub reports Apache-2.0. | UNKNOWN. Inspect temporal invalidation, supported storage and any required external services. |
| Letta Code | [Root license](https://github.com/letta-ai/letta-code/blob/120685984d8f132acc1fd93656a6b715a9e44a85/LICENSE). GitHub reports Apache-2.0. | UNKNOWN. Inspect history, export and the separation between review and automatic changes. |
| SQLite/FTS5 | Baseline candidate. Runtime and build options still to be pinned. | UNKNOWN. Verify FTS5 availability, namespace filters before ranking, transaction behavior and portable restore on the proposed target. |

Next cycle owner is the Cortex implementer. The output is an evidence ledger per capability and an ADR for the owner's interactive decision. No component has been selected.

See [ADR-002](../adr/ADR-002-vaults-reuse.md) for the code evidence and isolation and compatibility checks needed before adopting Vaults.

## Vaults CLI projection probe

Run `python3 scripts/probe_vaults.py savia-vaults` with an approved Vaults installation, or pass `node /absolute/path/to/dist/cli/search.js` for an existing build. The probe supplies two temporary synthetic projections and an isolated cache. It runs a fresh CLI process per query and prints the observed hit paths.

A local prebuilt Vaults CLI on Node.js 22.23.3 returned `[["first.md"],["second.md"]]`. After removing the first projection file, it returned `[[],["second.md"]]`. This demonstrates the two synthetic paths and cache refresh for that installed build. Build provenance, clean installation, network-denied execution, policy enforcement inside a projection and differential performance against SQLite remain open. Projection directories model separate scopes for the probe. They do not establish an authorization boundary for arbitrary Vaults callers.
