# SC-019 — The tidy tray

**Status:** PROPOSED. The code is on the same branch; merging it is the decision. It marks no criterion as met.

## Why

Cortex keeps notes and does not look after them: two that repeat or contradict each other stay as they are. Fixing one mistake took a correction written by hand, and that could not be undone. Now something can propose what to do about notes that already exist, and a person answers in batches. This piece is the inside: it detects nothing and has no screen in a conversation. How to use it from code or from the terminal: [the contract](../contracts/tidy-v0.md).

## What changes

- **A tray in the proposal store**, in two tables of its own. It keeps references and a reason of a closed list, never a text nor a hash of one. No read of Cortex looks at it: with the tray full or empty they answer the same ([annex A1](SC-019-A1-pending-contradiction.md), proposed, changes this for `search` and `find`).
- **Four actions**: keep one of two (the other goes to its history, and no text is written), set aside ([SC-017](SC-017-set-aside.md)), both hold, and join, which is declared and refused until joining with copied sentences exists. In a contradiction, "neither" sets both aside. A tidy never proposes to withdraw.
- **What is approved is what was seen.** The notes are read whole when they are shown. Each card has a hash of all of it and the batch one of its cards in order; both are needed to apply. A batch has one kind and ten cards at most, except the exact repeats, which take one yes for all and which Cortex compares itself.
- **Each card is whole or nothing**, on its own. All of its notes are checked in the transaction that applies it, also the one that stays. If one changed, was set aside or was withdrawn, that card is not applied and it is said; the others are.
- **Undoing** a card or a batch gives back each note with its identifier, text, source, dates, door and history, and leaves nothing in the history of the other. It brings back nothing that was withdrawn since, and if the note that stayed changed, it shows both things and does nothing.
- **Answers are remembered**: "both hold", a no and an undo keep the same notes from being proposed again as the same kind, by a rule or a model and in any order, while none of them changes. [Annex A1](SC-019-A1-pending-contradiction.md), proposed, makes an undone contradiction wait again.
- **No expiry.** A proposal goes when a note of it changes ([annex A1](SC-019-A1-pending-contradiction.md), proposed, keeps a contradiction while the note may come back). At most 50 wait, and it is said how many were left out. A tidy runs when the person asks for it.
- **The database gets number 6**, and no table. Its guard let a replaced note come back only once what replaced it was withdrawn; now also if a tidy put it there, which its receipt says, and only with its own text. An earlier Cortex does not open the database.
- **The receipt** of a card applied or undone is written in `receipts` in the same transaction as the change, without the text or its hash.

## After a cut

The main database is written first and the tray after. Cut in between, the next command reads the receipt and puts the tray right; the same order sent again goes on with the cards that were left. Undoing writes its line of the ledger (`reinstated_from`) before the commit: cut there, nothing has changed for a reader, and undoing again ends it. If a note that was given back is put away again under the same one, its line goes before the commit too. Cut there, that note is not shown until the order is sent again. The one that stays is always served.

## What is lost, and limits

- Keeping one is refused when another note derives from the one that would leave (`HAS_DEPENDENTS`): replacing it would erase the other for good. Setting it aside is offered.
- After restoring a copy, what was tidied before can no longer be undone: a copy has no receipts. The history, if the copy has it, is still there.
- A note does not come back if its text was withdrawn in another note, also when that was before the tidy. One that was set aside can be recovered with `cortex recover`, which asks for that yes.
- A note that takes in two or more is a union ([annex A6](SC-008-A6-undoing-unions.md)): withdrawing one of them withdraws the note that stayed too. Undo the card first to avoid it.
- Withdrawing one of two repeated notes after keeping the other leaves the text in the one that stayed, as with any correction.
- `reinstated_from` in the ledger no longer means that the other note was withdrawn.
- If `cortex ordenar` cannot use a file halfway through a batch, it stops with that error and does not list the cards already applied; sending the order again does.
- The answers are lost with the proposal store. What was applied is not: it is in the database.
- Whoever can run commands as the person can answer for them, as with `cortex proposals`.

Tests: `tests/tidy_tray.test.ts` and `tests/tidy_undo.test.ts`.
