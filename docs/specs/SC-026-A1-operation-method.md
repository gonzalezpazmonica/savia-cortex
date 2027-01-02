# SC-026 annex A1 — Operation, method and class of result in an episode

**Status:** PROPOSED (2027-01-02). The code is on the same branch; merging it is the decision. It marks no criterion as met. **Contracts:** [episodes-v0](../contracts/episodes-v0.md#operation-method-and-class-of-result), [tidy-v0](../contracts/tidy-v0.md#candidate-lessons), [mcp-v0](../contracts/mcp-v0.md). **Depends on:** [SC-026](SC-026-outcome-episodes.md), [SC-004 annex A1](SC-004-A1-lesson-candidates.md).

## What changes

- Five optional fields of an episode: `operation_id`, `step_id`, `method_id`, `method_edition` and `result_class`. Opaque identifiers and a closed list.
- `cortex lessons look` also groups by operation and class of result, so that the same failure told in other words is seen.
- A blocked environment is no failure of the method: it is no case in any count.

## Why

Cortex recognised «the same thing went wrong three times» only if the intent was written with the same words, and did not know in which step, by which method, nor whether the method or the environment failed. Who runs something knows it and had nowhere to say it.

## What it does not do

No other store, graph or table of repairs. An episode is still not a note: what supports a lesson as knowledge ([SC-004 A1](SC-004-A1-lesson-candidates.md), [SC-007 A7](SC-007-A7-logical-dependencies.md)) does not change. Nothing decides which method is used and nothing gives a permission. No command or MCP tool records an episode other than `cortex episodes record`.

## What is lost or not covered

- The class is what who records says; Cortex does not check it.
- The identifiers are compared exactly: `Op-1` and `op-1` are two operations, and two catalogues that use the same identifier are one.
- The operations are not across projects, nor split by method or by step.
- What an intent group has counted is not counted again by its operation, so an operation may have more failures than a group shows.
- An answer is about one group. A card that cites one episode, or several of one intent, answers for the intent: to answer for the operation, cite it told in different words.
- The tray does not keep which group a card was about: it is told from the lesson and the episodes there are. Once cited ones are forgotten, or the lesson is gone (a withdrawn note), a repetition of episodes with an operation may be listed again, even one that shared the intent.
- The episode file is still outside `export`, `restore` and the copies: the fields travel only with the file.
- A Cortex from before opens the file and ignores the fields ([version of the file](../contracts/episodes-v0.md#version-of-the-file)).

## Acceptance

| ID | Expected | Test in `tests/episode_operation.test.ts` |
|---|---|---|
| A1-1 | Closed optional fields; without them, the same bytes as before | `C1:`, `C1 C4:` |
| A1-2 | Class only if not good; step needs operation; edition needs method; a blocked environment in no count | `C2:` |
| A1-3 | Groups by operation and class; nothing counted twice | `C3:` |
| A1-4 | A file written before is read and added to; a later one is refused untouched | `C4:` |
| A1-5 | Withdrawn or forgotten, no way gives it back | `C5:` |
| A1-6 | The same fields by the terminal and over MCP | `C6:` |
| A1-7 | An answer is about one group, known by its whole key | `R2:` |
