# SC-006 annex A3 — What an open says when the database is gone, busy, damaged or newer

**Status:** PROPOSED. It would amend [SC-006](SC-006-deterministic-first-slice.md) as written below. The code is on the same branch; merging it is the decision. It marks no acceptance criterion as met.

## Why

When the database file was missing, any command that writes or searches created an empty one and answered "nothing found". A busy database and a broken one gave the same bare `UNAVAILABLE`. A database written by a later version was opened and written.

## What changes

The code is still `UNAVAILABLE`. Its `detail` starts with one of these, and says what to do without naming a path, showing a note or advising to delete anything.

| Detail | When | What to do |
|---|---|---|
| `DATABASE_MISSING` | no file, but its withdrawal ledger or the mirror of it is there; nothing is created | put a copy back, or `restore` |
| `DATABASE_BUSY` | another process holds the lock longer than the wait | wait and repeat |
| `DATABASE_DAMAGED` | SQLite finds the file cut, malformed or not a database | do not repeat; recover from a copy |
| `DATABASE_NEWER` | the file has a greater number than this program; reading, writing and `restore` refuse it and leave it as it is | update Cortex |

- The details about the key, the ledger and the permissions stay as they were. `DATABASE_EMPTIED` no longer advises to delete the empty file.
- A path without any trace of an earlier database is created as before. `restore` opens a missing target as before, through its own gate ([A2](SC-006-A2-withdrawal-gate-restore.md)).
- The main database carries a number, `user_version` 1. A database without one gets it at the first open for writing, in the transaction that brings its tables up to date. A reader writes nothing, and a file that cannot be written is still read without it.

## The clash with earlier tests

Several tests fixed that a deleted database was started again beside its ledger or its mirror by an ordinary open. One said so by name: "a database deleted on purpose can be started again beside its ledger". That is the behavior this annex ends. That test now expects `DATABASE_MISSING` and then recovers through `restore`; those that rebuilt a lost database from the mirror now open it as `restore` does, and still check that withdrawn text does not come back. Tests about something else now start from an empty database that exists. One that expected a busy database without a detail, and one that expected the same of a file that is not SQLite, now expect the detail.

## What is lost, and limits

- To start an empty database where one was lost, use another path.
- **Copies of Cortex already handed out do not look at the number.** They open and write a newer database as before. The number only protects from this version on.
- The mirror exists only after a first withdrawal. A database lost together with its ledger, and that never withdrew anything, looks like a new one.
- A `restore` that its gate refuses still leaves an empty database at a missing target, and later commands answer from it.
- A lock met after the open, when a command starts to write, is still a bare `UNAVAILABLE`: that error is raised in `src/store.ts`. So are a path that is a directory, a file without permission and a reader's database that never existed: they are none of the three cases.
- An open does not check the whole file. Damage in a page that it does not read is not seen until that page is read.
- The proposal store has a number of its own and does not refuse a greater one: that check belongs in `src/proposal_store.ts`.
- A server that is already running keeps the file it opened, also when it is deleted.

## Acceptance tests

`tests/open_faults.test.ts`.
