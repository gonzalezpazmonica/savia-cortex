# SC-004 annex A1 — Candidate lessons from episodes

**Status:** PROPOSED (2026-12-29). The code is on the same branch; merging it is the decision. It marks no criterion as met. **Contracts:** [episodes-v0](../contracts/episodes-v0.md#candidate-lessons), [tidy-v0](../contracts/tidy-v0.md#candidate-lessons). **Depends on:** [SC-026](SC-026-outcome-episodes.md), [SC-019](SC-019-tidy-tray.md), [SC-014](SC-014-withdrawn-content-seen-again.md).

## What changes

- `cortex lessons look` says by rules what has ended badly again and again, with the cases in front. `cortex lessons propose` takes to the tidy tray lessons written by the person or their assistant: one statement, when it applies, when it does not, and the episodes that hold it.
- The tray has one more kind, `lesson`. Its card shows the exact text that would be saved, its episodes, and those of the same intent that ended the other way or decide nothing. Approved, it is an ordinary note whose source names the episodes; undone, that note is set aside.
- The text of a candidate is kept in the episode file and the tray holds a reference. The main database gets no table.
- An answer is remembered until a new case is cited: an episode of the same intent recorded after it. Another one, older or of something else, does not reopen it.

## Why

Episodes are not knowledge and nothing answers with them. What they teach needs a person between what happened and what is believed, and the tray already shows, ties the yes to what was seen, applies, undoes and remembers.

## Against the requirements of SC-004

- *Isolated until approval; approval bound to the hash; edits invalidate it; atomic, idempotent, reversible*: covered, by the tray.
- *Evaluation on a held-out set, by somebody other than who proposes*: **not covered**. No lesson is evaluated; a person reads the cases. The card says that it is a proposal and not that it has been shown to hold.
- *Expiry of the approval*: not covered. A proposal waits until something of it changes, as in SC-019.
- *Refuted and inconclusive results*: shown on the card.

## What is lost, and limits

- Rules compare the intent as it was written: the same thing told with other words does not group.
- A proof is named, never opened. Whoever records episodes can invent them, and whoever can run commands as the person can answer for them.
- A lesson that is reworded is not recognised as answered or withdrawn, as with any note. This includes changing only one of its whens.
- A lesson answered with episodes that had no intent stays answered: nothing tells whether another one is a new case of it.
- That a statement says one thing is a rule of punctuation. It does not see two ideas joined by a comma or by «and», nor a sentence that ends in a word of one or two letters, taken as an abbreviation.
- The text of a rejected lesson stays in the episode file until its episodes are forgotten.
- Without the episode file the lessons that wait cannot be shown. Those approved are notes and stay.
- Forgetting an episode, or withdrawing a note that one of them names, does not touch a lesson already approved: it is a note, its source goes on naming the episodes, and it is withdrawn or set aside as any other.
- An earlier Cortex does not know the kind `lesson` in a tray that has any.
- No tool of the MCP server proposes lessons or records episodes. Those that wait are seen, answered and undone there with the [tidy tray](SC-021-tidy-in-conversation.md).

Tests: `tests/lessons.test.ts`; `tests/module_boundaries.test.ts` for who may reach the episodes.
