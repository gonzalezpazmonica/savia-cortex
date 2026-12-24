# Grant receipt — EC-04 (G2 MCP stdio), slice S6 (proposal tools over MCP)

This receipt records a grant, not an execution. It is drafted by the agent that received the assignment; the operator can correct it when reviewing the branch. Values that were not recorded are marked "not recorded". They are not estimated.

| Field | Value |
|---|---|
| Decision | Work on slice S6, with the scope of the assignment below |
| Date | 2026-12-23 |
| Mode | Written answer of the operator, relayed in the assignment of the slice |
| Grant reference | not recorded |
| Contract | [EC-04](../cycles.md#ec-04--g2-mcp-stdio) |
| Spec | [SC-008](../../specs/SC-008-mcp-proposals.md), APPROVED 2026-12-09, unchanged |
| Granted by | The repository operator |

## What the operator said

Quoted literally:

> «Apruebo SC-009 y los que sean necesarios para seguir avanzando. Necesitamos agilizar el desarrollo de Cortex»

The sentence names SC-009. It does not name EC-04, S6 or any slice. Reading it as covering S6 is what the assignment states, not a separate answer of the operator. This receipt records no other decision.

## Scope, as assigned

| Item | Scope |
|---|---|
| Slice | S6 of the [G2 plan](../../plans/g2-mcp-stdio.md): the MCP tools that propose an observation and a revocation, under SC-008, on the proposal store already on `main` |
| Conditions | The main database stays open read-only and unchanged; no tool or argument accepts, rejects or changes the state of a proposal; identity and namespace come from the launch configuration; without a configured proposal store the tools are not published and the server behaves as before |
| Evidence asked | Every SC-008 error code, sizes, quotas, identical replay and replay after identity expiry; tests failing before and passing after |
| Gaps | Close those of the drafted gap analysis that affect S6 and say which are left for S7 |
| Limits | Synthetic data only, no network, no models, no new dependency; a pushed branch, without a pull request |

## Not granted

- S7 (operator acceptance channel and status tool) is not granted here, and no acceptance is built.
- No amendment of SC-008, including the drafted annex for its acceptance gaps, and no answer to the open questions of the S5 to S7 drafts.
- Nothing about the content of SC-009, which is outside this assignment.
- No merge, release, HTTP or remote transport, real inference, host client, or G2 marked as met.
