# SC-008 annex A3 — Correcting a note, keeping what it said, and not keeping it twice

**Status:** PROPOSED. It would amend [SC-008](SC-008-mcp-proposals.md) as written below. The code is on the same branch; merging it is the decision. It marks no acceptance criterion as met.

## Why

Correcting a note took two proposals, a withdrawal and a new observation, decided one by one: after the first, the old note or the new one is missing. Accepting the same text twice created two notes. A first version of this annex made the correction a withdrawal, listed in the ledger before the commit: a process that died in between left a reader without either note.

**Rule:** on a correction the old text is kept as history. It does not come out when searching or when starting, it can be consulted, and only a withdrawal erases it.

**The rule that changes:** a correction is no longer a withdrawal. The old text is not erased, gets no mark ([SC-014](SC-014-withdrawn-content-seen-again.md)) and can be saved again.

## What changes

**A third kind of proposal, `correct`:** `record_id`, `expected_version`, `text`, `reason`, `provenance` and `idempotency_key`, with the limits SC-008 already gives these fields. In the canonical payload `reason` is kept as `change_reason`.

- Accepting it saves the new note and moves the old text to the history in one transaction of the main database, with one apply receipt. Source and dates stay in the record; `supersessions` says which note replaced it, when and why. Notes derived from the old one are withdrawn, as before.
- Every read of today shows the corrected note as before: version 2, no text.
- A note at another version ends the proposal as `FAILED`; so does a new text equal to the current one, with `SAME_TEXT`.
- The view shows both texts, the words that change and the reason, and says that the old text is kept as history.

**The history is read only on request:** `cortex proposals history … <record_id> --with-text` gives the chain, oldest first, with dates and hidden characters escaped. Without the option no old text appears. A reason that repeats an old text is not kept.

**A withdrawal erases the chain.** Withdrawing a note erases its text and that of every note it replaced; withdrawing an old version (`expected_version` 2) erases it and those before it, and leaves the one in force. Each one gets its ledger line and mark. The view says how many earlier versions go.

**A text that is already kept is not stored again,** when accepting `observe` and `correct`. The same text (after Unicode NFC) creates no note, and the receipt names the one that holds it. A text that differs only in spaces, capitals or accents (`ñ` is a letter) stops with `SIMILAR_EXISTS` until the person adds `--keep-both` or rejects.

## Designs compared

**A. History in the transaction, ledger line after the commit (chosen).**
1. The old text moves to `superseded_texts` in the transaction that saves the new one.
2. After the commit, the ledger gets `superseded_by`: not a withdrawal, only a way to recognise an old database.
3. A cut leaves the old note or the new one, never neither. The next command that opens the database to write adds a missing line.
4. New states: none for a reader; one optional field on a ledger line.
5. Cost: between the commit and that line, an old database put back would show the old text.

**B. Ledger line before the commit, confirmed after it.**
1. The line says "being replaced"; a second one confirms it.
2. A reader that finds the first without the second must decide whether the write died or the database is old.
3. Both look the same from the files: showing risks serving an old text, hiding leaves the person without either note.
4. New states: two on the ledger, and a repair step for lines never confirmed.
5. Cost: it does not close the case it is for.

**C. The old text stays in `records` with a third version value.**
1. No new table: the row keeps its text and a new version says "replaced".
2. Every read, index, export and restore check has to learn to leave it out.
3. One read that forgets shows the old text as current, and older versions of Cortex would all do so.
4. New states: one for every reader, and a new bundle format.
5. Cost: the widest change, failing towards showing too much.

## After a cut

- **Correction:** exactly one of the two notes is in force. A no, or expiry, leaves the old one.
- **Correction, after the commit:** a yes killed before the withdrawal ledger got its line leaves the new note in force. Until the line is written, an older database put back would show the old text: it was replaced, not withdrawn, so nothing withdrawn is served. Running the same `proposals accept` command again finishes it, and so does any command that opens the database to write. Withdrawing the note afterwards, or an old version of it, adds the line first and then the withdrawals: no older database beside that ledger shows what was withdrawn. The proposal file may keep the new text until its next `proposals` command, which records the yes and erases it; no command shows it meanwhile.
- **Withdrawal, single or batch:** the ledger is still written before the commit (SC-014 rule 8), so that what was withdrawn does not come back with an old database. Cut before the ledger, the note is whole. Cut after it, note and history read as withdrawn although the text is still in the file; repeating the withdrawal erases it.
- **Not possible:** giving that note back after a no. A database whose withdrawal was cut and an old copy put back look the same, and the rule is to hide. `reject` then names what is hidden, old versions included, instead of saying that no note changed. The same holds for the notes derived from a corrected one.

## Schema

The proposal store moves to `user_version` 2: its table is rebuilt so that the `operation` check admits `correct`. Rows, order, receipts and the queue are kept. The main database gains two tables and an index, created by the first open for writing.

## What is lost, and limits

- An `observe` proposal no longer always creates one record: SC-008 criterion 3 holds for a text that is not kept yet.
- A mistaken text stays in the database until it is withdrawn. Whoever wants it gone has to withdraw, not correct.
- History and `supersessions` are not in the export bundle: a restored database has neither, and the old text does not come back. Copying the database file keeps them.
- A ledger that cannot be written stops the correction before it changes anything. If it fails just after the commit, the correction stands and the command warns `CORRECTION_NOT_IN_LEDGER`. If that write left its line cut short, reads may stop with `WITHDRAWAL_LEDGER_UNREADABLE` until the next command that opens the database to write completes it. Until the cut line is deleted nothing can be withdrawn or restored, as with any damaged line.
- The watermark counts corrected notes too, by identifier. Withdrawing only an old version does not change it.
- A withdrawn old text that equals one still in force is marked like any other: restoring a bundle with that note asks for `--keep`.
- A reason that quotes only part of the old text is kept; the person sees it before saying yes.
- An older version of Cortex hides corrected notes but does not know the history: withdrawing with it leaves the old texts in the file. It shows a pending correction as a new note and refuses to accept it.
- `cortex observe` and `cortex batch`, the operator's direct writes, still store a repeated text.

## Not done here

No MCP tool creates a correction or reads the history yet, and `cortex_propose_observe` does not yet answer that a text is already kept. They are changes of the [MCP contract](../contracts/mcp-v0-proposals.md).
