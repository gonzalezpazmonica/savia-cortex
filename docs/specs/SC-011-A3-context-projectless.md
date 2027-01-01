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

## Acceptance cases

In `tests/context_projectless.test.ts`: the bytes without the field, one test for each filter, the counts of both origins, the order when not all fits and the intentions. The sweep over withdrawn content of `tests/brain_full_cycle.test.ts` includes the request with the field.
