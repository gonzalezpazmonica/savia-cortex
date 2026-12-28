# SC-011 annex A1 — Work context in one call

**Status:** PROPOSED. It would amend [SC-011](SC-011-cited-context.md). The code is on the same branch; merging it is the decision. It marks no criterion as met. The contract is [`context-v0`](../contracts/context-v0.md).

## Why

SC-011 gives passages for a question. Whoever starts a task also needs what those passages amount to: which claims stand and on what, what speaks against them, what is only waiting for a condition and what lacks support. Today that takes a search, one read for each note and one for each claim.

## What it takes from SC-011

Verbatim passages with their position and their splitting, two at most for each note; a cap on the bytes of the whole reply; a dispute whole or not at all; the marks of untrusted data; one snapshot, no write, no model.

## What it changes

| SC-011 | Here | Why |
|---|---|---|
| Only fragments | Claims, notes, objections, pending and gaps, with a `state` worked out from a table | It is what a task needs |
| One size of answer | Three layers: card, summary and source | A first look, the normal use and the exact text |
| Candidates in the order of `find`, 20 at most | Everything that passes the floor of `find`, in an order of its own | The order of `find` counts notes that a newer ledger hides, so a withdrawal would be noticed. What does not fit has to be counted |
| `omitted.pending` counts what a claim not recomputed holds back; its notes are held back too | Such a claim is not there and nothing says so; its notes are | A withdrawn note must not be missed |
| One note for the other side | One for each origin that objects | Two sources of one origin count once |
| Cap of 4096 to 16384, 6144 by default | 4096 to 32768, 8192 by default | Claims with their support take more than passages |
| More than 16 terms is an error | The first 16 are searched, and it says how many were not | A task is described at more length than a question |

## What it leaves out

The MCP tool, which is a piece of its own; `heading`, `cut_before`, `cut_after` (`text_bytes` says it) and `newer_same_source`; the savings and coverage measures M-1 to M-3, which stay as SC-011 states them; any objection that nobody declared.

## What is lost

- The order is simpler than the one of `find`: it does not look at how often a word is repeated or how long the note is.
- In a large namespace a common word makes many notes relevant, and the state is then `insufficient` because not all of them fit. A narrower intent, `project` or `kinds` solves it.
- With `project`, an objection that lives in another project is not told, because nothing may say that it exists.
- While a withdrawal is not recomputed, an objection that only a waiting claim declares is not told either.
- A claim shows the origin and dates of its latest support, because the database keeps none for the claim.
- It works out the claims of the relevant notes at each call; nothing is stored.
