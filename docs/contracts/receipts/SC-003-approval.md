# Approval receipt — SC-003 (MCP stdio interface)

This receipt records an approval, not an execution. Values that were not recorded are marked "not recorded". They are not estimated.

| Field | Value |
|---|---|
| Decision | SC-003 approved as written. No amendment. |
| Date | 2026-12-02 |
| Mode | Interactive question answered by the owner |
| Approved revision | [SC-003](../../specs/SC-003-mcp-stdio.md) as on main at `9acf92b`, file blob `4b6ee1081f167e48be7487e3a6608ab6f8c9fbe0`. The commit that records the approval changes only the status line. |
| Approved by | The repository owner |
| Prompted by | PR #50 (identity expiry), which implements the acceptance scenario "an expired identity is rejected without data disclosure" |

## What this approval does

- Makes SC-003 the binding contract for the MCP stdio interface. Every requirement and acceptance scenario in it applies to future MCP changes.
- Allows PR #50 to be reviewed against an approved spec.

## What this approval does not do

- It does not mark any acceptance scenario as met. Each needs its own test evidence.
- It does not approve proposals or mutations through MCP (SC-008), or any other spec.
- It does not change the compatibility record: clients other than the official TypeScript SDK remain NOT_TESTED.
