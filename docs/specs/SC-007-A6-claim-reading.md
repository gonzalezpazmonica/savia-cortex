# SC-007 annex A6 — Claims that a person can enter and read

**Status:** PROPOSED. It would add to [annex A1](SC-007-A1-source-withdrawal-slice.md), whose rules stay. The code is on the same branch; merging it is the decision. It marks no criterion as met.

## Why

Annex A1 keeps claims, their sources and what a withdrawal does to them, but no command offered them and none listed them: a person could neither enter one nor ask why it stands.

## What changes

- `cortex claims add|group|list|explain`, with the contract [`claims-v0`](../contracts/claims-v0.md). Entering is a terminal command; no MCP tool is added here.
- Two reads, `claims` and `explain`, with closed replies, for any caller of the store. Both replies give the sentence, sources and reasons without any note text.
- The sentence is shown with its state in every state, so that a new claim below its threshold can be told apart from others. It is withheld when it was taken from a source that left (rule 5) and, in addition, when the claim lost a source and is no longer `current`.
- A withdrawal reason that a reader is not served (derived from a withdrawn source, or named by a newer ledger) is left out.
- `add` refuses a sentence that is, as a whole, a withdrawn text, and one that contains the text of a source not declared in `statement_from`.
- The query of derived sources visits each hidden note by index; before, its time grew with hidden notes times references. Its result is the same.

## What is lost

- A claim that no longer stands after a withdrawal is listed without its sentence, also when the sentence never depended on what left.
- A sentence that repeats part of a note, or paraphrases it, is still the person's text and is served after that note is withdrawn (rule 5, criterion, unchanged).
- A person who quotes a source has to name it in `statement_from`.
- Claims are not part of a backup.
