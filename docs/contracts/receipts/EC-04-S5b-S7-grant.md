# Grant receipt — EC-04 (G2 MCP stdio), slices S5b and S7 (corrections and local acceptance)

This receipt records a grant, not an execution. It is drafted by the agent that received the assignment; the operator can correct it when reviewing the branch. Values that were not recorded are marked "not recorded". They are not estimated.

| Field | Value |
|---|---|
| Decision | Approve the SC-008 amendment A1 and the rules of PR #87; build S5b and S7 |
| Date | 2026-12-24 |
| Mode | Interactive question to the operator, relayed in the assignment of the slice |
| Grant reference | not recorded |
| Contract | [EC-04](../cycles.md#ec-04--g2-mcp-stdio) |
| Spec | [SC-008](../../specs/SC-008-mcp-proposals.md) with [annex A1](../../specs/SC-008-A1-acceptance-gaps.md) |
| Granted by | The repository operator |

## What the operator said

As reported in the assignment: on 2026-12-24 the operator approved, by interactive question, the SC-008 amendment A1 and the rules of PR #87, answering:

> «Sí, aprobarlas»

Nothing else is attributed to that answer. In particular this receipt records no separate answer to each decision of the [decision page](../drafts/operadora-propuestas.md).

## Scope, as assigned

| Item | Scope |
|---|---|
| S5b | The store corrections S7 needs, as annex A1 and the [EC-04 draft](../drafts/EC-04-S5-S7-draft.md) describe them |
| S7 | A local command to list, show, accept and reject proposals, and the status tool |
| Conditions | Acceptance only from the local command, never over MCP; bound to the hash of what the person saw; version, identity, expiry and restore rechecked; an interruption never applies twice and never reports as applied what is not recorded |
| Evidence asked | Real process kills at each step; a view a non-technical person understands, also as JSON |
| Limits | Synthetic data only; no new dependency; a pushed branch, without a pull request |

## Not granted

- No merge, release, HTTP or remote transport, real inference, host client, or G2 marked as met.
- Nothing about SC-006 annex A2 or the cycle coverage of PR #84 is recorded here.
