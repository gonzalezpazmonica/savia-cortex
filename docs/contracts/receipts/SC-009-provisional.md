# Decision receipt — SC-009 amendments, and `find` as provisional

This receipt records a decision. It is **not a signed acceptance**. It was written by an agent from the operator's answer as relayed in the agent's instructions; no verbatim text of the answer is recorded here. No agent signs or approves: the operator validates the record by reviewing it before it is merged.

| Field | Value |
|---|---|
| Decision | The four proposed amendments of SC-009 are approved; `find` and `cortex_find` are incorporated as PROVISIONAL, not accepted |
| Date | 2026-12-24 |
| Mode | Answer of the operator to an interactive question |
| Specification | [SC-009](../../specs/SC-009-relevance-search.md) |
| Decided by | The repository operator |

## Approved

- The four amendments, now under [Amendments approved on 2026-12-24](../../specs/SC-009-relevance-search.md#amendments-approved-on-2026-12-24): the relevance floor counted by document, when a divergent index is noticed, which tables of the index are compared, and when the deadline is checked.
- Incorporating `find` and `cortex_find` as provisional, with the measured figures and the thresholds in sight in the local guide, the MCP contract and the tool description. The literal `search` and `cortex_search` remain the default.
- In a second answer to an interactive question, the same day: the wait of a reader for a lock, raised from 3 s to 5 s so that B12 passes, although it departs from D3 of [SC-010](../../specs/SC-010-batch-load.md).
- In that answer too: a close after a disconnect can take that long, so the 2000 ms of the [MCP contract](../mcp-v0.md#disconnect) are not met while the database is locked.

## Not approved

- **SC-009 is still not accepted.** `find` [failed its acceptance exam](../../research/sc009-exam.md) on 2026-12-24.
- Thresholds do not change.
- No new exam set is used now: it is reserved for the next version of `find`. Acceptance still needs it.
- No roadmap or compatibility status changes, and this receipt merges nothing.

## Figures at the time of the decision

From the [measurements after the exam](../../research/sc009-after-exam.md), on questions already used to work on the implementation. They are not acceptance evidence, and they were taken before the merge that added `batch`.

| Measure | Result |
|---|---|
| E-1, an accepted document in the first five | 28 of 45 (62 %, threshold 70 %) |
| E-3, no hits for a question with no answer | 4 of 12 (33 %, threshold 60 %) |
| E-5, E-1 in Spanish alone | 17 of 32 (53 %, threshold 60 %) |
