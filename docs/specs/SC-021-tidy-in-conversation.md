# SC-021 — The tidy tray in the conversation

**Status:** PROPOSED. It builds on the [tidy tray](SC-019-tidy-tray.md) and the [form](SC-008-A2-form-approval.md). The code is on the same branch; merging it is the decision. It marks no criterion as met.

## Why

The tray could only be answered in the terminal. A form shows four lines and a summary by the assistant is not the text, so a yes given there could be to something nobody had read. How to use it: [the guide](../guides/tidy-in-conversation.md).

## What changes

- **Off unless the launch says `--tidy`**, last, after `--proposals <store>` and `--form`. Without it no tool, schema, instruction or answer changes. The tray lives in the proposal store: where that cannot be used, neither can the tray.
- **`cortex_tidy_batch` reads.** It gives the next batch with its notes whole, why, who says it, what each answer would leave and what only one of the notes says, with the hash of each card and of the batch. Hidden characters are escaped, and what comes from a note is in fields named `untrusted_…`. A batch with long notes has fewer cards, never a cut note.
- **`cortex_tidy_ask` asks the person.** It takes the batch and its hash, and nothing for an answer: any other argument is refused. Cortex writes all of the form from the database. Each card has its own field with the options of its kind and nothing marked; one sending applies the batch. Exact repeats take one yes for all, or can be answered one by one.
- **The yes is for the exact text.** The hashes sent to be applied are those of the cards shown, whole texts included. `cortex ordenar aplicar` computes them again in the transaction that applies each card. If a letter, the project or a note changed meanwhile, that card is not applied and it is said; the others are.
- **What does not fit is read by pages.** The form says how many lines are missing. The person asks to read a card, Cortex shows each note in pages that fit, and goes back to the batch with the answers given still marked. The last page can take the answer. **A card with a cut text that was not read to the end is not applied**: it goes on waiting, and it is said. The exact repeats are the exception, because no text is lost.
- **Nothing else changes anything**: closing, cancelling, a timeout, an error, a strange answer or a client without a form leave everything as it was and give the terminal command.
- **`cortex_tidy_undo` asks to undo** a card or a batch, also through the form. What was withdrawn is not offered back. That a text was withdrawn in another note is said as any withdrawal ([SC-014](SC-014-withdrawn-content-seen-again.md) rule 5).
- **Unions and lessons are cards too.** Of a [union](SC-024-verbatim-union.md) the form shows what the note would say (`Queda`) and the sentences that would stay out (`Fuera`); its two notes can be opened. Of a [lesson](SC-004-A1-lesson-candidates.md), the text that would be saved and its cases, with those that ended otherwise. The cases never fit in a row, so a lesson is always read before a yes. Undoing a lesson sets its note aside, and the form says what stops being used with it.
- **What a [criterion](SC-029-criteria.md) resolved** is undone with `cortex_tidy_undo` and its `criterion_id`, which `cortex_criteria` gives.
- **`cortex_tidy_search` looks for what to tidy.** By itself it runs the rules, asks nobody and sends nothing. With `with_model` it first runs `cortex ordenar buscar --con-modelo`, which only gives [its notice](SC-023-tidy-with-model.md). The form shows how many notes and calls, the destination, the model and the projects, and offers to read the whole notice and every note. Only a yes there runs the command again, with the fingerprint of that notice: what the [permission to send](SC-018-egress-permit.md) checks is checked then too. If a line of the notice does not fit, there is no yes to choose until it has been read. Without a form nothing is sent. The reply has counts and no text. `join` asks how to join the pairs that already wait.
- **The server only reads the main database.** `cortex ordenar` searches, applies and undoes, in a process of its own. The history says that the yes was given in the `form`.
- **The state says a count.** With `--tidy`, `cortex_status` goes to version `"3"` and adds `tidy: {waiting, message}`, never a text. `cortex_get` goes to `"4"` and adds `status`: `current`, `replaced`, `set_aside` or `withdrawn`. A tidy replaces and sets aside, and until now a note without text was described as withdrawn.

## What the form shows

Measured on Claude Code 2.1.358, in a screen of 80 columns, with a scripted local model and no real one:

| | |
|---|---|
| Message | Whole up to four rows; from the fifth it keeps three. One line is wrapped. **Of several lines, each is cut to its row** |
| Description of a field | One row, narrower the longer the widest title is; the rest is cut with `…` and no count |
| Option | One row, cut the same way |
| Several fields | Shown; on a short screen they scroll |
| Required field | `Accept` is refused while it is empty |
| Marked answer | Shown, kept and sent; the person can take it away |

So Cortex cuts the text itself and says how much is missing, and sends a message of several lines already in rows. That second part also corrects the form of a [correction](SC-008-A4-correct-over-mcp.md), which could show two long texts cut. A page may therefore break a long line where the note does not.

Assumed, not measured: other clients, other versions and narrower screens. No client says how many fields it takes: if one refuses a form of several with an error, Cortex asks card by card. There, nothing is applied until the last card is answered.

## What is lost, and limits

- Reading a long note takes many pages: one of 60 lines takes 15.
- Notes are taken out of a search one by one only in the terminal (`--without`).
- A search with a model asks about one pair after another and the conversation waits for it. If the client gives up or cancels, the search stops; what it found stays and the next one goes on from there.
- The kind of a note is given to the assistant and is not in the form. Its date, project and source are under the text, on the pages, cut if they do not fit.
- To undo, the form says how many lines are missing and offers to read them, and does not require it: undoing brings back what the person already had.
- `cortex_tidy_batch` takes off the tray a proposal whose notes changed. It is published as read-only because it changes no note and no answer.
- A client, or something that answers for it, can answer for the person, as with [any form](SC-008-A2-form-approval.md#what-this-does-not-protect). That the assistant shows the texts as they come is asked for in the description and cannot be enforced; what the form says does not depend on it.
- If the command that applies ends halfway, it is said, and asking again goes on without applying a card twice.

Tests: `tests/mcp_tidy.test.ts`, `tests/mcp_tidy_everything.test.ts`.
