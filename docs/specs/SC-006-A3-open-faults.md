# SC-006 annex A3 — What an open says when the database is gone, busy, damaged or newer

**Status:** PROPOSED. It would amend [SC-006](SC-006-deterministic-first-slice.md) as written below. The code is on the same branch; merging it is the decision. It marks no acceptance criterion as met.

## Why

When the database file was missing, any command that writes or searches created an empty one and answered "nothing found". A busy database and a broken one gave the same bare `UNAVAILABLE`. A database written by a later version was opened and written.

## What changes

The code is still `UNAVAILABLE`. Its `detail` starts with one of these, and says what to do without naming a path, showing a note or advising to delete anything.

| Detail | When | What to do |
|---|---|---|
| `DATABASE_MISSING` | no file, but its withdrawal ledger or the mirror of it is there; nothing is created | `restore` with the latest export |
| `DATABASE_BUSY` | another process holds the lock longer than the wait | wait and repeat |
| `DATABASE_DAMAGED` | SQLite finds the file cut, malformed or not a database, or gives one of the messages below | do not repeat; keep the file apart and `restore` |
| `DATABASE_NEWER` | the file has a greater number than this program; reading, writing and `restore` refuse it and leave it as it is | update Cortex |

- `DATABASE_BUSY` and `DATABASE_DAMAGED` are also said when a command meets the lock or the damage after the open, in any read or write of the store.
- SQLite reports some damage with the code of any wrong statement. These messages are said as `DATABASE_DAMAGED`, and no other one of that code: a stored receipt that is not JSON (read by `revoke`, `batch`, `accept`, `withdraw` and the index over receipts), an unknown file format in the header, and a text index whose format or stored declaration SQLite cannot read. A wrong statement of the program stays without a detail. The exception: a mistake in one of the two `CREATE VIRTUAL TABLE` statements of the program would be said as damage; every test that saves a note runs both.
- Through a symbolic link, also a chain of them, the ledger and the mirror looked for are those of the file it leads to, besides those of the link. A `..` after a linked folder goes up from the folder the link leads to, as the system does.
- The advice puts `restore` first. A copy of the database file is only for when nothing was saved or withdrawn after it was made: an older one does not know the later withdrawals.
- The details about the key, the ledger and the permissions stay as they were. `DATABASE_EMPTIED` no longer advises to delete the empty file.
- A path without any trace of an earlier database is created as before. `restore` opens a missing target as before, through its own gate ([A2](SC-006-A2-withdrawal-gate-restore.md)).
- The main database carries a number, `user_version` 1. A database without one gets it at the first open for writing, in the transaction that brings its tables up to date. A reader writes nothing, and a file that cannot be written is still read without it.

## The clash with earlier tests

Several tests fixed that a deleted database was started again beside its ledger or its mirror by an ordinary open. One said so by name: "a database deleted on purpose can be started again beside its ledger". That is the behavior this annex ends. That test now expects `DATABASE_MISSING` and then recovers through `restore`; those that rebuilt a lost database from the mirror now open it as `restore` does, and still check that withdrawn text does not come back. Tests about something else now start from an empty database that exists. One that expected a busy database without a detail, and one that expected the same of a file that is not SQLite, now expect the detail. Four met the lock after the open. `tests/busy_contention.test.ts` and `tests/docs_sc010_batch_load.test.ts` received the raw error of SQLite; it is now the cause of an `UNAVAILABLE` with its detail, and they check both. `tests/threat_coverage.test.ts` and `tests/sc010_batch_crash.test.ts` fixed a command reply without a detail; they now fix that code and that detail, and the first still checks that neither the text nor the path is shown.

## What is lost, and limits

- To start an empty database where one was lost, use another path.
- **Copies of Cortex already handed out do not look at the number.** They open and write a newer database as before. The number only protects from this version on.
- The mirror exists only after a first withdrawal. A database lost together with its ledger, and that never withdrew anything, looks like a new one.
- A `restore` that its gate refuses still leaves an empty database at a missing target, and later commands answer from it.
- **The cases without a detail below are the known ones, not a complete list.** Damage that SQLite does not detect can fail in other ways, or not fail.
- Still a bare `UNAVAILABLE`, none of the three cases: a path that is a directory, a file without permission, a write to a file that SQLite can only read (also when a damaged header makes it so), and a reader's database that never existed.
- With loose bytes changed, `find` can answer a bare `UNAVAILABLE` because the text index and the records no longer agree. SQLite reports nothing wrong.
- A stored receipt that is damaged but read back by the program itself (a repeated request) fails with a bare `UNAVAILABLE`, and a damaged record can fail an `export` with `INVALID_INPUT`. SQLite reports nothing wrong.
- A damaged definition of a table, as stored in the file, can give the same message as a wrong statement ("no such column", "no such table", "has no column named", "unknown function", "bad JSON path"). Those stay without a detail.
- A reply of an MCP tool is still the bare code, by its contract. The detail is in the diagnostic of a server that does not start.
- `proposals list`, `show`, `accept` and `reject` on a lost database say "there is no database at that path", without `DATABASE_MISSING` or how to recover it, and create nothing. That check is in `src/proposals_cli.ts`.
- A database made through a link has its ledger beside the link. Opened by its own path after it is lost, only the mirror tells, and there is none before the first withdrawal.
- A database created through a path with `..` after a linked folder names its mirror from the text of that path (`src/ledger.ts`), not from the folder the link leads to. If the database and its ledger are lost and only that mirror remains, opening it by its direct path does not find the mirror and creates an empty database.
- An open does not check the whole file. Damage in a page that it does not read is not seen until that page is read.
- A busy or damaged proposal store gets the same two details, which speak of "the database file". For a damaged one the advice to run `restore` does not apply: `restore` recovers the main database, not the proposal store. A text of its own belongs in `src/proposal_store.ts`.
- The proposal store has a number of its own and does not refuse a greater one: that check belongs in `src/proposal_store.ts`.
- A server that is already running keeps the file it opened, also when it is deleted.

## Acceptance tests

`tests/open_faults.test.ts`.
