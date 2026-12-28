# SC-010 annex A3 — What a session starts with, and the history of a note

**Status:** PROPOSED. It would add the steps `start` and `history` to [`read-v1`](../contracts/read-v1.md). The code is on the same branch; merging it is the decision. It marks no acceptance criterion as met.

## What changes

- `start` gives, for one project, the current notes of it and those without a project, within a byte budget, the same way to every consumer. It always says the totals by kind, how many are left out and how to ask for them. Each asked kind has its share, filled with its oldest and newest notes.
- `history` gives the earlier versions of one note. It carries out the decision of 2026-12-27: a corrected text is kept, is not given at the start and can be consulted. It replaces the line of annex A2 that says version 1 cannot ask for history.

## Why

Each consumer chose what to load on its own, and one was seen to give three of six saved decisions without saying that three were missing.

## What is lost, and limits

- The choice is by age only. A middle note may be the important one; it is counted and reachable, not shown.
- Pinning notes by hand is left out: nobody has decided how it would be done.
- A note larger than its share may be left out although smaller, less relevant ones are given.
- `rest` lists the whole scope again, so some notes arrive twice.
- A history larger than 8 MiB cannot be read: it is refused, not paged.
- `start` walks every current note of the namespace on each call.
- `src/start.ts` adds its read to the list of `src/reads.ts` from outside and runs the other steps through `batch`. Both cases belong in the switch of `batch`.
