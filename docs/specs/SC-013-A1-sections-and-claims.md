# SC-013 annex A1 — Backup sets by sections, with claims, as version 5

**Status:** PROPOSED. It changes the format and two rules of [SC-013](SC-013-backup-sets.md), also PROPOSED. The code of `export-set` and `check-set` is on the same branch; `restore-set` is not. It marks no criterion as met.

## Why

Past 4,096 notes or 8 MiB a namespace could be saved to but not copied, and no copy carried claims. SC-013 was written before notes had fields, reasons and history, and left claims as an open point.

## What changes

- **Version 5, not 3.** The plain bundle took 3 and 4 since.
- **Sections.** Each part holds one kind of thing: notes, replacements, departures, history if asked for, claims, their references, the sources of their statements, and withdrawals. One list says what is copied, another what is not and why, and a test fails for a table or column in neither.
- **`check-set`**, a new operation: says whether a set is whole without a database.
- **One hash for each part, of the whole file, in the manifest.** The hash of each record, the seal inside the part and the list `withdrawals` of each part are gone: they repeated what that hash, `version` and `departures` already say.
- **The snapshot holds only what will be copied**, not the whole database (rule 1): nothing withdrawn before it is in it. It is taken under the write lock, so that ledger, watermark and notes are of one instant.
- **A statement that came out of a note no longer in force goes as `null`.** `state` and `pending` of a claim are not copied: a restore works them out.
- `export` and its warnings name `export-set`.

The format is in [backup-set-v5](../contracts/backup-set-v5.md).

## What is lost, and limits

- A set cannot be restored until `restore-set` exists. The refusal of `export` says so.
- Other processes wait to save while the snapshot is taken, longer with more notes. The time is measured by `scripts/measure_backup_set.ts`.
- Receipts and the express answers to "this was withdrawn" are not copied, as today.
- If a note is corrected, a statement that came out of the old text is not copied either; no reader was served it any more.
- Files that do not start with `part` are ignored in a set.
- Sets are not encrypted: file modes are the only protection, as today.

Tests: `tests/backup_set_export.test.ts`.
