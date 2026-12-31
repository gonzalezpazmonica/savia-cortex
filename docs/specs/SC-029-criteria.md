# SC-029 — Criteria: a decision that is not asked again

**Status:** PROPOSED. The code is on the same branch; merging it is the decision. It marks no criterion as met. How to use it: [the guide](../guides/criteria.md).

## Why

Every proposal of [the tidy tray](SC-019-tidy-tray.md) waits for a yes, so the person ends up giving the same answer again and again. Now an answer can be kept as a criterion: a rule in plain words that resolves by itself the proposals of its class. Only what no criterion covers waits for the person.

## What changes

- **It starts from a yes to its exact text.** Cortex writes the text from the rule, so the text and what it does cannot differ, and the yes is bound to the hash of both. A person or an assistant can propose one. Cortex does so after three equal answers in a row of the same class (kind and project), with the cases; it never activates it, and does not repeat one that got a no.
- **The class is closed and checked by a program.** `kind` is `repeated`, `similar` (only spacing, capitals or accents) or `past_date` (only if a rule of Cortex says it), and the conditions are `project`, `source_ref` and `older_than_days`. The texts are compared again each time. It stays in the tray if the two notes were saved at the same time or have another kind or project, if something derives from or rests on the one that would leave, if a text of the card was withdrawn, if the person already answered about the same notes under another kind, or if two criteria give different answers, which is said even if something rests on one of the notes. Without a `project`, it covers notes of any project and notes with none, and the text says both.
- **It can only do what can be undone:** keep the oldest or the newest of a pair, or set one aside. Never delegated, as a closed list (`NEVER`): withdrawing, sending notes out, accepting new notes of a source not seen before, and creating or changing a criterion. The database refuses such a row too. The tray has no action that sorts notes, so there is none here.
- **It is registered.** The receipt of the card in the main database has the criterion, the time and the notes, in the same transaction as the change. `cortex ordenar deshacer` takes a card, or the criterion for all of its cards.
- **Going against it stops it.** After two of its applications are undone it acts no more, and the person is asked whether to keep, change or revoke it. Revoking undoes nothing.
- **Opening the tray says first** what the criteria resolved since the last time.
- **The database gets number 8** and the table `criteria`. An earlier Cortex does not open it: it would make copies without them. A copy with any criterion, or any [union made of sentences](SC-024-verbatim-union.md), has version 7 and always the list `criteria`; without any it is as before.
- **Over MCP**, a server launched with `--proposals <store> [--form] [--tidy] --criteria` publishes `cortex_criteria`, `cortex_criterion_propose` and `cortex_criterion_ask`. The last one opens a form that Cortex writes, and has no argument for the answer. The server still opens the main database only to read.

## What is lost, and limits

- The person no longer sees each of those proposals before it is applied. The summary, the register and undoing are what is left in exchange.
- Restoring a copy keeps the criteria and not what each one did: a copy has no receipts, so its count starts again. A copy made before one was revoked has it in force.
- A criterion that names as project or source a text that was withdrawn does not act, is not shown and is not copied, and neither is shown one that waits for a yes: it can only be refused. In the conversation, a yes that is refused for that reason is not explained: the form and the terminal tell the person why. So that an assistant cannot test guesses ([SC-014](SC-014-withdrawn-content-seen-again.md), rule 5), `cortex_criteria` gives no text of any waiting rule that a person or an assistant wrote with a project or a source, withdrawn or not.
- Something that only reads the database can propose but not apply: what a criterion covers is applied the next time the tray is opened with `cortex ordenar lista` or `ver`.
- Recovering by hand, with `cortex recover`, a note that a criterion set aside does not count as undoing.
- Drafts, the noes and what was last seen are in the proposal store and are lost with it.
- For a habit, Cortex looks at the last 100 answers.
- A form shows four lines. It says that a proposed criterion comes from answers of the person, and the terminal shows the cases. A longer text, or one that replaces another, is approved in the terminal.
- Whoever can run commands as the person can approve for them, as with `cortex proposals`.

Tests: `tests/criteria.test.ts` and `tests/mcp_criteria.test.ts`.
