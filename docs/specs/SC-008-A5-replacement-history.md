# SC-008 annex A5 — Why a note left, what replaced it, and one note for several

**Status:** PROPOSED, with the withdrawal of a joined note changed by [annex A6](SC-008-A6-undoing-unions.md). It would amend [annex A3](SC-008-A3-correction-and-duplicates.md), the inputs of [SC-008](SC-008-mcp-proposals.md) and [SC-010](SC-010-batch-load.md), [`read-v1`](../contracts/read-v1.md) and the bundle of [SC-006 annex A4](SC-006-A4-record-fields.md). The code is on the same branch; merging it is the decision. It marks no criterion as met.

## Why

"Why is it gone?", "what replaced it?" and "what did we decide before?" had no answer after a restore, and a note could replace only one. The rule: correcting keeps the old text as history, because what was thought before helps to decide now; withdrawing erases it, from the history too, because that is what it is for.

## What changes

- Each note that leaves keeps when, by which door and `reason_code`: `wrong`, `outdated`, `duplicate`, `private` or `other` (the default). The free reason is shown before the yes and no longer kept.
- `get` of `cortex read` says `replaced` or `withdrawn`, why, by what, and the note now in force or `null`; a current note says what it replaces and how many old versions there are. Old texts come out only through `history`, 20 a page.
- A correction, or a note of a batch, replaces 1 to 20 notes with one yes: all or none. The view shows every text whole.
- The bundle is `schema_version` 4. `export` leaves old texts out and says how many; `{"history": true}` includes them, and `restore` returns them only as history. The database gets number 3 and one table.
- On restore, a withdrawn note takes with it everything it replaced. An old text equal to a withdrawn one stops the restore.

## Reasons written before this

One that repeats a withdrawn text is erased, on withdrawing and once when the database is first opened for writing. With many long reasons that first open is slow; other commands can write meanwhile. A long reason that is mostly punctuation, code or single letters has too many places to cut (more than 100 000 pairs): if anything was withdrawn with a mark in its namespace, it is erased without comparing, even when it repeats nothing. The others stay in that database, shown by `proposals history`, and no copy or `get` carries them. A reason that quotes only part of a text, or a text withdrawn without a mark, is not recognised.

## What is lost, and limits

- An older Cortex cannot restore version 4 or open the database. Versions 1 to 3 are still restored, with reason `null` and door `unknown`: not stated.
- A withdrawal does not reach copies already exported with history.
- A copy from before a correction leaves that note `replaced` with no replacement.
- A listed note that derives from another of the list is withdrawn, not kept as history; the view says so before the yes. A batch has no view and its reply does not say it; `get` does.
- Withdrawing an old version whose text is not here leaves no mark, so the same text saved again is not recognised.
- A history too large for 8 MiB is refused; the plain export may still fit.
- The door is what the writing program declared, not proof of a person.
- Over MCP, `cortex_history` gives the earlier versions ([SC-003 annex A3](SC-003-A3-record-fields.md)). No MCP tool takes a `reason_code` or replaces several notes.

Tests: `tests/replacement_history.test.ts`, and P02, P07, P09, P32 and P33 of `tests/consumer_contract.test.ts`.
