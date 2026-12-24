# Approval receipt — SC-009 (relevance search without a model)

This receipt records an approval, not an execution. It was written by an agent from the operator's written answer. No agent signs or approves: the operator validates the record by reviewing it before it is merged.

| Field | Value |
|---|---|
| Decision | SC-009 approved, with the recommendation of each of its five open points |
| Date | 2026-12-23 |
| Mode | Written answer in chat by the operator |
| Operator's answer, verbatim | «Apruebo SC-009 y los que sean necesarios para seguir avanzando. Necesitamos agilizar el desarrollo de Cortex» |
| Approved revision | [SC-009](../../specs/SC-009-relevance-search.md) as at commit `764d3ed`, file blob `85f089ea72fa5edb70412996150ccfb3d3f4368a`. The commit that records the approval changes only the status line. |
| Approved by | The repository operator |

## Open points

| # | Question | Applied |
|---|---|---|
| 1 | Surface | (a) new `find` and `cortex_find` |
| 2 | Relevance floor | (a) the term-count floor of rule 4 |
| 3 | Exam thresholds | (a) as written |
| 4 | `source_ref` in the title field | (a) indexed |
| 5 | Batch loading | (a) separate spec |

The quoted answer does not name the points one by one. That the recommendations apply comes from the instruction that opened the implementation cycle.

## What this approval does not do

- It does not mark any acceptance test or exam measure as met.
- This receipt covers SC-009 only. The wider phrase in the answer is not used here to record the approval of any other spec.
- It does not change the roadmap, authorize a merge, non-public data, network access, a model or spending.
