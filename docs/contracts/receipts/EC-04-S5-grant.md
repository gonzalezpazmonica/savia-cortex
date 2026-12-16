# Grant receipt — EC-04 (G2 MCP stdio), slice S5 (proposal store)

**Status: PROPOSED.** This receipt is drafted by the agent for review. The operator validates it by reviewing and merging PR #77; until then it is a proposal, not a recorded grant. It records a grant, not an execution. The EC-04 execution receipt is written when the G2 acceptance run (slice S8) happens. Values that were not recorded are marked "not recorded". They are not estimated.

| Field | Value |
|---|---|
| Decision | Proposed: EC-04 extended to slice S5 only (proposal store, no MCP tool, no acceptance channel), on the decisions quoted below |
| Date of the operator's answers | 2026-12-09 (SC-008 decisions and launch of S5); 2026-12-10 (authorization to draft this receipt) |
| Mode | Interactive questions answered by the operator in the orchestrator's session |
| Grant reference | not recorded (interactive answers) |
| Contract | [EC-04](../cycles.md#ec-04--g2-mcp-stdio) and the [read-side grant receipt](EC-04-grant.md) of 2026-12-08 |
| Spec | [SC-008](../../specs/SC-008-mcp-proposals.md), APPROVED 2026-12-09 (commit that records the approval: `8bfec98`) |
| Drafted by | The agent, on PR #77 |
| Validated by | Pending: the operator, when reviewing and merging PR #77. Not recorded yet |

## What the operator said

Quoted literally, as relayed from the interactive questions:

| # | Question | Answer |
|---|---|---|
| 1 | SC-008 D1, where proposals are stored (2026-12-09) | «Base de datos aparte» |
| 2 | SC-008 D2, acceptance channel (2026-12-09) | «Órdenes de la CLI local» |
| 3 | SC-008 D3, expiry of pending proposals (2026-12-09) | «Caducan a los N días» (configurable, 7 days by default) |
| 4 | SC-008 D4, what the proposer sees afterwards (2026-12-09) | «Herramienta de estado» (`cortex_proposal_status`) |
| 5 | The four minor questions of SC-008 (2026-12-09) | The strictest option of each |
| 6 | SC-008 and S5 (2026-12-09) | «Aprobar y lanzar S5» |
| 7 | Receipt for S5 (2026-12-10) | «Redacto el recibo». This authorizes drafting this receipt as a proposal |

The answers 1 to 5 are recorded in [SC-008](../../specs/SC-008-mcp-proposals.md#decisions) and its minor questions.

## What this receipt proposes to authorize

| Item | Scope |
|---|---|
| Slice | S5 only: `src/proposal_store.ts`, a SQLite file of its own that never opens the main database, with its tests |
| Mechanics | The EC-04 defaults: one slice per cycle, up to four working hours, zero paid calls, no outbound network, no new dependency |
| Not covered | S6 (proposal tools over MCP, which give the server a write handle), S7 (operator acceptance channel and status tool), and everything in "What this grant does not do" of the [read-side receipt](EC-04-grant.md). Each needs its own slice and review |

## EC-04 entry conditions, for S5

| Condition | Status |
|---|---|
| G1 is met | Met on 2026-12-08 ([EC-02 acceptance receipt](EC-02-G1-acceptance.md)) |
| SC-003 approved | Met on 2026-12-02 ([receipt](SC-003-approval.md)) |
| The grant names its slices | Proposed by this receipt: S5 |
| Proposal work needs SC-008 approved with its decisions answered | Met on 2026-12-09, per the quotes above |
| This receipt reviewed | Not met until the operator reviews and merges PR #77 |
| New dependency | None |

## What this receipt does not do

- It does not grant S6 or S7, HTTP or remote transport, a release, real inference or any paid call, or a host client (Savia, Codex, Claude Code, OpenCode), which stay `NOT_TESTED`.
- It does not mark G2 or any acceptance scenario as met. G2 stays IN PROGRESS.
- It does not state that the operator granted anything beyond what the quotes above say. The operator's validation is the review and merge of PR #77.
