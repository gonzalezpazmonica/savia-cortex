# Grant receipt — EC-04 (G2 MCP stdio), read side only

This receipt records a grant, not an execution. The EC-04 execution receipt, with the fields of "Execution receipt" in the [cycle contracts](../cycles.md), is written when the G2 acceptance run (slice S8) happens. Values that were not recorded are marked "not recorded". They are not estimated.

| Field | Value |
|---|---|
| Decision | EC-04 granted for the read side only, with the four decisions below |
| Date | 2026-12-08 |
| Mode | Interactive question answered by the operator, on the [G2 decision packet](../../plans/g2-decision-packet.md) |
| Grant reference | not recorded (interactive answer) |
| Contract | [EC-04](../cycles.md#ec-04--g2-mcp-stdio) as on main at `3d3cf43` (PR #67) |
| Granted by | The repository operator |

## Decisions

| # | Decision | Option | What it authorizes |
|---|---|---|---|
| 1 | Scope of the grant | A, read side only | Slices S1 to S4, one slice per four-hour cycle, then S8 for the read side. S5, S6 and S7 (proposal store, proposal tools, acceptance channel) are **not** granted. SC-008 was approved on 2026-12-09; S5 is proposed in the [S5 grant receipt](EC-04-S5-grant.md), pending the operator's review. S6 and S7 wait for a revised EC-04 |
| 2 | Which client counts as "real" | B, a third-party command-line MCP client as a development dependency | Only after its license is read at the pinned version. If the license is not compatible, option A applies (the hand-written client in the repository plus the SDK client) and every other client stays `NOT_TESTED` |
| 3 | Cancellation and extra tools | The packet's recommendation | A per-call deadline and a work cap, plus handling of `notifications/cancelled` between requests. A running SQLite scan is not interrupted. `cortex_job_status`, `cortex_job_cancel`, `cortex_context` and `cortex_explain` are not built in G2 |
| 4 | Grant mechanics | The EC-04 defaults | One slice per cycle, up to four working hours, zero paid calls, no outbound network in the acceptance run. The only new dependency is the client of decision 2 |

## EC-04 entry conditions

| Condition | Status |
|---|---|
| G1 is met | Met on 2026-12-08 ([EC-02 acceptance receipt](EC-02-G1-acceptance.md)) |
| SC-003 approved | Met on 2026-12-02 ([receipt](SC-003-approval.md)) |
| The grant names its slices | Met by this receipt: S1 to S4 and S8, read side |
| Proposal tools need SC-008 approved with its decisions answered | Not met on 2026-12-08 and not needed: this grant covers read tools only. Met on 2026-12-09; see the [S5 grant receipt](EC-04-S5-grant.md) |
| New dependency reviewed and accepted | Met for one candidate, the third-party client of decision 2, subject to the license reading recorded in the S1 slice (see the [SC-003 compatibility record](../../specs/SC-003-mcp-stdio.md) and the S1 pull request) |

## What this grant does not do

- It does not grant S5 (proposed separately in the [S5 grant receipt](EC-04-S5-grant.md)), S6, S7, HTTP or remote transport, resources, prompts, promotion or policy changes, a release, real inference or any paid call, or a host client (Savia, Codex, Claude Code, OpenCode), which stay `NOT_TESTED`.
- It does not mark G2 as met. G2 is IN PROGRESS in the roadmap. The roadmap exit asks for read **and** proposal tools, so G2 cannot close under this grant.
- It does not freeze the MCP contract. Changing the approved scope, budget, data classes, provider or external effects needs a revised contract and an interactive decision.
