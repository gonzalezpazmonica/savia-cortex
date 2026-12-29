# SC-013 annex A2 — The set carries the links, the sources, the agenda and the inquiries

**Status:** PROPOSED. Code with its tests, not reviewed; it marks no criterion as met. It adds to [annex A1](SC-013-A1-sections-and-claims.md) and touches [SC-007 annex A7](SC-007-A7-logical-dependencies.md), [SC-011 annex A1](SC-011-A1-work-context.md) and [SC-027 annex A1](SC-027-A1-attention.md). Contracts: [backup-set-v5](../contracts/backup-set-v5.md), [context-v0](../contracts/context-v0.md), [agenda-v0](../contracts/agenda-v0.md).

## Why

Conditions, sources, the agenda and inquiries were made at the same time, each apart. No copy carried them, so losing the computer was losing them, and a note whose condition had fallen came back as current.

## What changes

- **Thirteen sections more** in `export-set`: the order of saving, conditions, the registry of sources with what an import said, the agenda with its closings and deferrals, and inquiries. The order matters: an inquiry and a `note_added` condition ask what was saved after what.
- **Links are not made up.** If a section names something that the set does not have, `restore-set` says which with `SET_LINKS_MISSING` and restores nothing.
- **What was withdrawn after the copy** does not come back through them: the hash of a content that a withdrawn note came from takes its keyed form, and a withdrawn text that names a source or that an intention waits for stops the restore as in a note.
- **One rule of what is in force.** A note whose condition is not met and the note of an intention are left out of every read alike. Only a read by its identifier gives them.
- **`cortex context` with a project** gives its intentions that are due among what is pending. They grant nothing.
- **What waits for attention** includes the claims, notes and intentions whose condition is not met, as kind `condition`, without naming it.
- **One number, 6.** The lines of work had given 4 and 5 to different tables. A database with any of them, or with that of before, gets the tables it lacks and keeps every row.

## What is lost, and limits

- A set made before this annex, though of version 5, has not these sections and is refused. Make a new one. An earlier Cortex refuses the new ones.
- `export` and `restore` still carry notes only.
- The plain hash of a content that no note is linked with stays after a withdrawal, also if a withdrawn note had that very text, as in [sources-v0](../contracts/sources-v0.md).
- The answers of repeated commands (`receipts`) are not copied, as before: after a restore, repeating a command with its key may write again.
- If the key by which an import knows a file again is lost, every file is cut once more; nothing is saved twice.
- An intention corrected after the copy is not given after restoring it: the ledger names its old text and the set has not the new one.
- A context asked with a project may change with the clock alone.

Tests: `tests/brain_full_cycle.test.ts`, `tests/backup_set_export.test.ts` and `tests/backup_set_restore.test.ts`.
