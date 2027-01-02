# SC-026 — Outcome episodes

**Status:** PROPOSED (2026-12-28). Not accepted. **Contract:** [episodes-v0](../contracts/episodes-v0.md). **Guide:** [episodes](../guides/episodes.md). **Depends on:** [SC-014](SC-014-withdrawn-content-seen-again.md).

[Annex A1](SC-026-A1-operation-method.md) (PROPOSED) adds the operation, the method and the class of the result.

## What changes

A new local command, `cortex episodes` (record, list, show, forget), keeps short accounts of what happened when something was done, in a file the person names. One new read of the store, `withdrawnAmong`, says which notes and which texts that file may no longer show.

## Why

A memory of facts does not say what worked. Before lessons can be proposed for a person to approve, what happened has to be kept somewhere that cannot be mistaken for knowledge: apart from the database, unused by every answer, and unable to claim it was observed without naming a proof.

## What is lost or not covered

- A second file to look after, outside `export` and `restore`.
- A proof is named, never verified.
- A withdrawn text that was reworded, cut, repunctuated or joined to other letters is not recognised.
- Deletion after a withdrawal waits for the next write to the episode file.
- The ceilings (280 bytes per long field, 100 episodes) bound that check (seconds for prose, minutes at worst for fields that are mostly punctuation); they are not configurable upwards.

## Acceptance

| ID | Expected | Test in `tests/episodes.test.ts` |
|---|---|---|
| E-1 | Own file only; main database and proposal store refused untouched; closed fields, unknown kept as unknown | `C1:` |
| E-2 | Every public read gives the same bytes with the file full as without it; only the command imports the store | `C2:` and `tests/module_boundaries.test.ts` |
| E-3 | `observed` only with a named proof | `C3:` |
| E-4 | One episode per key, also concurrently; conflict on other data; whole or nothing | `C4:` |
| E-5 | Nothing captured on its own; ceilings; a full file refuses and deletes nothing | `C5:` |
| E-6 | Withdrawn text and notes refused, hidden and then removed from the bytes | `C6:` |
| E-7 | `forget` removes from the file; deleting the file changes no answer | `C7:` |
