# SC-008 annex A2 — Correcting a note, and not keeping it twice

**Status:** PROPOSED. It would amend [SC-008](SC-008-mcp-proposals.md) as written below. The code is on the same branch; merging it is the decision. It marks no acceptance criterion as met.

## Why

Correcting a note took two proposals, a withdrawal and a new observation, decided one by one: after the first, the old note or the new one is missing. Accepting the same text twice created two notes.

## What changes

**A third kind of proposal, `correct`:** `record_id`, `expected_version`, `text`, `reason`, `provenance` and `idempotency_key`, with the limits SC-008 already gives these fields. In the canonical payload `reason` is kept as `change_reason`.

- Accepting it retires the old note and saves the new one in one transaction of the main database, with one apply receipt. The retirement is the one `revoke` makes: erased text, ledger line, watermark, derived records.
- A note that moved to another version ends the proposal as `FAILED`, as for a withdrawal. A new text equal to the current one ends it as `FAILED` with `SAME_TEXT`.
- When the old and new texts differ only in capitals or spaces, the ledger line carries no mark: that mark would be the mark of the new note too.
- The view shows the current text, the new one, the words that change and the reason.

**The replacement is recorded** in a new table of the main database, `supersessions` (namespace, old id, new id, reason, date), and read with `cortex proposals history`. A reason that contains a withdrawn text is erased.

**A text that is already kept is not stored again.** This applies to accepting `observe` and `correct` proposals.

- The same text (compared after Unicode NFC): no note is created. The proposal ends `ACCEPTED` and its receipt names the note that holds the text.
- A text that differs only in spaces, capitals or accents (`ñ` is a letter): acceptance stops with `SIMILAR_EXISTS`, the proposal stays `PENDING`, and the person keeps both with `--keep-both` or rejects.

## Schema

The proposal store moves to `user_version` 2: its table is rebuilt so that the `operation` check admits `correct`. Rows, order, receipts and the queue are kept. The main database only gains a table, created by the first open for writing.

## What is lost, and limits

- An `observe` proposal no longer always creates one record: SC-008 criterion 3 holds for a text that is not kept yet.
- `supersessions` is not in the export bundle, so a restored database does not know what replaced what. The old text still does not come back.
- The reason is new text kept in the database. A reason that quotes only part of the old text is kept; the person sees it before saying yes.
- A process cut between the ledger line and the commit leaves the database unchanged while readers already hide the old note, as for a withdrawal ([SC-014](SC-014-withdrawn-content-seen-again.md) rule 8). Repeating the acceptance finishes it.
- A correction of capitals or spaces does not stop the old spelling from being saved again.
- A version of Cortex older than this annex opens both files. It shows a pending correction as a new note and refuses to accept it.
- `cortex observe` and `cortex batch`, the operator's direct writes, still store a repeated text.

## Not done here

No MCP tool creates a correction yet, and `cortex_propose_observe` does not yet answer that a text is already kept. Both are changes of the [MCP contract](../contracts/mcp-v0-proposals.md).
