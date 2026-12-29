# SC-024 — Joining two notes with their own sentences

**Status:** PROPOSED. The code is on the same branch; merging it is the decision. It marks no criterion as met. **Depends on:** [SC-019](SC-019-tidy-tray.md), [SC-023](SC-023-tidy-with-model.md), [SC-008 annex A6](SC-008-A6-undoing-unions.md).

## Why

Of two notes that say nearly the same, the tray only let the person keep one, and what the other added went out of use. A text written by a model could join them, but nobody could tell which words came from where, and withdrawing one note would leave its data inside the new one.

## What changes

- **A new kind of card, `union`.** The model points at sentence numbers and the program copies those sentences. No word of the model enters.
- **`cortex ordenar buscar --con-modelo --unir`** asks, once per pair, about those that already wait as the same idea. It has its own notice and yes. How: [the contract](../contracts/tidy-v0.md#joining-two-notes-srctidy_unionts).
- **The person sees all of it**: the whole union, the note of each sentence and, apart, the sentences that would be lost. The yes is good for exactly that.
- **Only notes of one person, project and kind, all known**, on which nothing rests. A union counts as one support.
- **Each sentence remembers its note** in a new table. The database gets number 7 and a copy with unions version 6: an earlier Cortex would copy them without that, so it opens neither. A copy that lacks it brings the union back set aside, and says so; one inside another union, when it comes back.
- **Withdrawing a note undoes the union** and the other one comes back whole. Undoing from the tray gives back both, and that pair is not proposed again while its notes do not change.

## What is lost, and limits

- A note where the end of a sentence is doubtful is not joined. The cut is by rules for Spanish and errs on that side: «La trae Eva. Pesa 20 kilos.» is not joined either, because no rule tells a short name from a shortened word. A full stop is sure only after a word built like a whole Spanish one, and never before a number in the same line, so a foreign word or an odd name also leaves its note out.
- A shortened word that is built like a whole one («albar.») and is not in the list of known ones can still pass for the end of a sentence when no number follows it. The card then shows the cut sentence in the union and the rest of it among those that would be lost: the person has to read both.
- A union reads as a list of sentences, one on each line; nothing is rewritten to link them. A sentence such as «Eso es falso» may lose what it spoke of: the person has to read it.
- If the other note says by itself the very sentence that is withdrawn, it comes back with it, as it would without a union (annex A6). It does not if it holds the whole withdrawn note.
- A withdrawn text is recognised whole, also inside a longer one, but not reworded.
- The question has no exam of its own: a bad choice of numbers can only give a poor card.
- A copy made without the history cannot check the words of a sentence against its note.
- Two notes that the rules find almost equal are not asked about; only those a model found to be the same idea.

Tests: `tests/tidy_union.test.ts`.
