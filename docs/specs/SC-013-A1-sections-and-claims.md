# SC-013 annex A1 — Backup sets by sections, with claims, as version 5

**Status:** PROPOSED. It changes the format and two rules of [SC-013](SC-013-backup-sets.md), also PROPOSED. `export-set`, `check-set` and `restore-set` are implemented with it. It marks no criterion as met.

## Why

Past 4,096 notes or 8 MiB a namespace could be saved to but not copied, and no copy carried claims. SC-013 was written before notes had fields, reasons and history, and left claims as an open point.

## What changes

- **Version 5, not 3.** The plain bundle took 3 and 4 since.
- **Sections.** Each part holds one kind of thing: notes, replacements, departures, history if asked for, claims, their references, the sources of their statements, and withdrawals. One list says what is copied, another what is not and why, and a test fails for a table or column in neither.
- **`check-set`**, a new operation: says whether a set is whole without a database.
- **`restore-set`** brings back all of it, and what was withdrawn after the copy in no section: not as a note, an old version, a derived note or a statement. A withdrawn text under another identifier stops it as in `restore`, in a statement too, and `--keep` also takes a `claim_id`.
- **One hash for each part, of the whole file, in the manifest.** The hash of each record, the seal inside the part and the list `withdrawals` of each part are gone: they repeated what that hash, `version` and `departures` already say.
- **The snapshot holds only what will be copied**, not the whole database (rule 1): nothing withdrawn before it is in it. It is taken under the write lock, so that ledger, watermark and notes are of one instant. If another process saves without rest, the copy waits up to a minute for its turn.
- **A statement that came out of a note no longer in force goes as `null`.** `state` and `pending` of a claim are not copied: a restore works them out.
- `export` and its warnings name `export-set`.

The format is in [backup-set-v5](../contracts/backup-set-v5.md).

## What is lost, and limits

- While a set is put back the target is closed to everyone, for minutes when there are many notes, and a process that had it open before finds it busy. `restore` keeps readers waiting only at the end, because it holds all of it in memory.
- A set whose sections do not agree is not restored, not even in part. `check-set` does not look at that.
- The identifiers that the ledger names are held in memory, as in every other command.
- What only the ledger knows comes back without its reason, its date or what replaced it.
- Other processes wait to save while the snapshot is taken, longer with more notes and 5 seconds at most. If it needs more, the copy is refused with `SET_TOO_SLOW` and nobody else fails. So there is no limit of notes, but there is one of what a computer can read in that time. `scripts/measure_backup_set.ts` measures it.
- A database in memory cannot be copied this way.
- Receipts and the express answers to "this was withdrawn" are not copied, as today.
- If a note is corrected, a statement that came out of the old text is not copied either; no reader was served it any more.
- Files that do not start with `part` are ignored in a set.
- Sets are not encrypted: file modes are the only protection, as today.

## Measured

One run, 100,000 synthetic notes of 1 KiB with 1,000 withdrawn, Node 22.23.2, 12 cores with a load of 66, so times are pessimistic: 26 parts and 123 MiB from a database of 593 MiB. `export-set` took 32.7 s (8.7 s of CPU) and `check-set` 12.3 s, each with a peak of 290 MiB. Another process saved 405 notes meanwhile without a failure; its longest wait was 2.9 s.

`restore-set` of a set made the same way (26 parts, 100,045 notes, no claims), one run with a load of 116: 587 s, of which 101 s were of CPU and nearly all the rest waiting for a free core. Peak memory 276 MiB, against 260 MiB with a quarter of those notes in 7 parts. The notes that came back have the digest of those of the set. The 10 minutes of SC-013 are met there with no room to spare: a computer slower than that, or with more notes, needs longer.

Tests: `tests/backup_set_export.test.ts` and `tests/backup_set_restore.test.ts`.
