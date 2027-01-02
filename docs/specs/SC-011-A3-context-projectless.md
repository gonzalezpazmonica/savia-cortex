# SC-011 annex A3 — What has no project, in the context of a project

**Status:** PROPOSED. It would amend [annex A1](SC-011-A1-work-context.md). The code is on the same branch; merging it is the decision. It marks no criterion as met. The contract is [`context-v0`](../contracts/context-v0.md#what-has-no-project).

## Why

With `project`, `cortex context` gives only what is of that very project. The notes without a project, which are those shared by all the projects of a person, do not arrive. Who works on a project and also wants them has to make a second read with `search` and join the results by hand, outside the snapshot and without claims, support and objections.

## What it changes

An optional field `include_projectless` of `card` and `summary`, only with `project` and off by default. What is of the project and what has none come through the same sight and in the same snapshot, marked with `from` and counted apart, the project first. `cortex_context` takes the field and moves to schema version `"4"`.

## Choices to confirm

- Due intentions without a project are given with the field, as `cortex agenda due --project` gives them. The other reading is that the agenda of the packet stays that of the project only.
- All of the project goes before anything shared, so a shared note that matches better may be left out while a weaker one of the project is in.
- A claim is of the project when a note that it stands on is, although others of its sources may have none.
- Every element of the project is tried before anything shared, without the cut of 32 that do not fit, and the references and passages of the project are given before those without a project. It costs more time when the project has many relevant notes.
- The shared sources of a claim of the project are still cited in its `support`, although that leaves less room for the rest of the project: the contract says so under "What it may still change for the project".
- A note without a project can make two of the project count as one origin, as the rule of origins always did.
- With the field, a source that waits for a condition or is set aside counts to say whose a claim is. Without the field it does not, so a claim with such a source of another project is still shown there, or named in `rests_on`. That was so before this annex and is not changed by it, to keep the bytes; whether to change it is to be decided.

- With `expand` ([annex A2](SC-011-A2-context-expansion.md)) the expansion is done in each of the two turns, so that what the project rests on goes before anything shared. The other reading is one expansion after both turns, which leaves a condition of the project out for a shared note.
- A note of the project that with the field only arrives by expansion is not followed, by the one round of annex A2.

## Acceptance cases

In `tests/context_projectless.test.ts`: the bytes without the field, one test for each filter, the counts of both origins, the order when not all fits, the intentions and the cross with `expand`. The sweep over withdrawn content of `tests/brain_full_cycle.test.ts` includes the request with the field, alone and with `expand`.
