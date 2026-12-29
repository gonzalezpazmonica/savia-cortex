# SC-008 annex A4 — Correcting a note inside the conversation

**Status:** PROPOSED (2026-12-28). It amends the [proposal tools](../contracts/mcp-v0-proposals.md), publishes over MCP the correction of [annex A3](SC-008-A3-correction-and-duplicates.md) and extends the form of [annex A2](SC-008-A2-form-approval.md). Merging it is the operator's decision. It marks no acceptance criterion as met.

## What changes

1. **`cortex_propose_correct`** takes the note, its version, the whole new text and the reason, with the checks of a withdrawal. Its description and that of `cortex_propose_revoke` say when to use each: correct if the fact changed (the old text is kept as history); withdraw to leave no trace (its earlier versions are erased too, and it cannot be undone).
2. **The form of a correction** shows the old and the new text as stored, whole, and says that the old one is kept as history. The form of a withdrawal says how many earlier versions go too. If the texts, or what a yes does, do not fit, or one of several texts has a line break, nobody is asked: the proposal waits and the reply gives the terminal command.
3. **`effect.code` decides whether to ask**, not a sentence. A code the form does not know is not asked about. It knows `withdrawn_before`, asked about like any other text as annex A2 says, and the code named `unknown`: that same check when it cannot be made, as annex A2 says too. In both the yes is refused.
4. **A text that is already kept** gets `ALREADY_SAVED` and the note that holds it, and no proposal. An almost equal one (spaces, capitals, accents) is said in `similar`, and the form shows both texts: `guardar las dos` passes `--keep-both`.
5. **Correcting to a text that another note holds** is answered the same way, `ALREADY_SAVED` with that note and no proposal, and the reply says that the note to correct is still in force. A replay with its own key returns its receipt with `already_saved`.
6. **A note with no text in force** (already corrected, withdrawn or derived from one that was) cannot be corrected: `STALE_VERSION` and no proposal, since no yes could apply it, and the reply says to find the one in force. Withdrawing an old version is still proposed: it erases what the history keeps.

Schema versions stay at `"2"`: that version has not been in `main` yet. The new tool starts there because `"1"` has no warnings.

## Why

"It is no longer Tuesday, it is Thursday" took a withdrawal and a new note, with two yeses, and lost what was there before.

## What is lost

- When another note already holds the new text, the old one stays in force: correcting cannot move it to the history, and withdrawing it, which erases, is what takes it out of the search.
- The assistant learns that a text it proposes is kept, and in which note. It could already find it by searching. It is never told that a text was withdrawn (rule 5 of [SC-014](SC-014-withdrawn-content-seen-again.md)).
- Proposing a saved note again without a key no longer returns its first receipt.
- Two texts share the four rows of the form, so a correction goes to the terminal sooner than a note.
- Each proposed text is compared with every note of the namespace. The cost has not been measured.
- The room for the title and description of the form (68 columns) is an estimate, not a new measurement of Claude Code.
- A mistaken text that is corrected stays in the history until the note is withdrawn.
- Whether an assistant picks the right tool has not been measured.
