# Cycle grant — SC-009

This receipt records a grant, not an execution. It was written by an agent. The operator validates it by reviewing it before it is merged.

| Field | Value |
|---|---|
| Decision | A cycle grant limited to SC-009, under the same conditions as [EC-02](../cycles.md#ec-02--g1-deterministic-vertical-slice) |
| Date | 2026-12-23 |
| Basis | The [SC-009 approval](SC-009-approval.md), which asks for a cycle grant before implementation, and the instruction that opened the cycle |
| Grant reference | not recorded (written answer in chat) |

## Conditions

- **Scope:** SC-009 only. One Cortex branch, the relevance index, CLI `find`, MCP `cortex_find` and their contracts, synthetic or public repository data only. No product deployment.
- **Limits:** one active task, up to four working hours per cycle, zero paid calls. Acceptance runs have no outbound network access.
- **Outputs:** tests that fail without the change and pass with it, recorded evidence including misses, and a change for human review.
- **Stop:** incomplete scope, access leak, failed restore integrity, a dependency outside the grant, an environment without offline verification, or the time limit.
- **Rollback:** revert the change and discard its temporary synthetic stores.

## What this grant does not do

It grants no other spec, no merge, no release, no new dependency, no model, no network and no paid call. It does not include running the SC-009 exam, which is prepared and run independently of the implementer.
