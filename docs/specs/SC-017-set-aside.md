# SC-017 — Setting a note aside and recovering it

**Status:** PROPOSED. The code is on the same branch; merging it is the decision. It marks no criterion as met.

## Why

A note that no longer holds and has no replacement could only be withdrawn, and a withdrawal erases the text for good. A mistake had no way back. Such a note is now **set aside**: it stops being used, it stays stored and it can be recovered as it was. How to use it: [the guide](../guides/set-aside.md).

## What changes

- **Two commands**, `cortex set-aside` and `cortex recover`, take an identifier and the version the person saw. Without `--yes` they say what they would do and change nothing. Each is one transaction, and repeating it changes nothing. `cortex set-aside … --list` gives the notes set aside, with their text and when.
- **Recovered**, a note has the identifier, text, source, dates, kind, project, door and history it had: the note itself is never rewritten.
- **While set aside** it is in no `search`, `find` or `list`, it gives no text to `get` or `cortex read`, and it does not count as current. It goes through the one rule of what is served, so what derives from it (`claim_add`) is not served either, a claim that rests on it loses that support, and a conclusion taken from it is withheld. The preview names what derives from it (`also_affected`) and the conclusions that rest on any of those notes or are taken from them (`also_claims`).
- **Nothing new rests on it**: a correction or union of it, and a claim or withdrawal that cites it, stop with `SET_ASIDE`.
- **Only what changes is named.** `also_affected` and `also_claims` come from the rule of what is served: a derived note that was withdrawn, replaced, or is set aside by another way is not said to stop or to be served again. If another note set aside keeps this one (`held_by`), setting it aside or recovering it on its own does not change what is served: the reply says so and no withdrawn text is asked for until it does come back. A note that comes back from an undone union while what it derives from is set aside comes back not in use.
- **Three states.** `cortex read` answers `"status": "set_aside"` with `via` and `at`; `replaced` and `withdrawn` are as before. The history of the note says `set_aside`. A note set aside is never said to be withdrawn.
- **Over MCP** the closed reply of `cortex_get` cannot name the state: it answers the note with `version` 1, `text` null and `withdrawn_at` null. A withdrawn or replaced note has `version` 2 and a date.
- **The same text again** (spaces, capitals and accents aside) stops with `SET_ASIDE`, naming the record. To keep both: `despite_set_aside` in the input of `observe` or `batch`, or `--keep-both` when accepting a proposal. A text that says something more is saved and leaves the old one where it is.
- **Recovering asks for what was withdrawn**, as storing does ([SC-014](SC-014-withdrawn-content-seen-again.md) rules 4 and 6): if the text of the note, or of one that comes back with it, was withdrawn in another record, the preview names it (`withdrawn_before`) and `--yes` alone stops with `WITHDRAWN_BEFORE`. `--despite-withdrawal <record_id>` for every record named puts it back in use and is recorded, and it is not asked again. A note that had replaced others is asked for those texts inside it too. `--skip-withdrawal-check` works as in other writes.
- **Withdrawing a note set aside** erases its text and history as with any note; it cannot be recovered. A union set aside keeps its originals as history. If one of them is withdrawn, the union is undone as in [annex A6](SC-008-A6-undoing-unions.md), and the others come back **set aside**, not in use. Only those of that union: a transaction that undoes several keeps each as its own union was. The `UNION_UNDONE` warning, the view of the proposal and the message after the yes say which come back set aside.
- **Copies.** A bundle with notes set aside has version 5 and lists them, with what derives from them (`set_aside`). Restoring it keeps them so. Without any, the bundle is version 4 as before. An earlier Cortex refuses version 5.
- **The database gets number 5**: an earlier Cortex, which would serve the notes set aside, does not open it.
- Setting aside is not a withdrawal: the ledger and its watermark do not change.

## After a cut

Either command cut at any step leaves the note as it was or done, and sending it again ends it.

## What is lost, and limits

- The text stays in the database file and in every copy. To remove it, withdraw the note.
- A copy or a database file from before it was set aside has it in use.
- Its earlier versions are still given to who asks for the history of the note.
- Only the whole text is recognised: a new note that says one sentence of a note set aside is saved without a warning.
- The view of a proposal to withdraw, correct or join a note set aside shows its text and says it is set aside; a correction or union of it has the effect code `target_set_aside`. A proposal whose new text is already set aside does not say so before the yes: accepting it stops with `SET_ASIDE`.
- A note set aside that derives from another is withdrawn when its source is withdrawn or replaced, as any derived note.
- A batch sent again reports a note set aside since as `active`: it was not withdrawn.

Tests: `tests/set_aside.test.ts`.
