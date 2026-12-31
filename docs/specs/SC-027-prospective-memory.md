# SC-027 — Remembering what is still to be done

**Status:** PROPOSED (2026-12-28). Code with its tests, not reviewed; no acceptance is claimed and no cycle grant covers it. **Depends on:** [SC-006](SC-006-deterministic-first-slice.md) and its annex A4, [SC-007 annex A1](SC-007-A1-source-withdrawal-slice.md), [SC-008 annex A5](SC-008-A5-replacement-history.md), [SC-014](SC-014-withdrawn-content-seen-again.md). Contract: [agenda-v0](../contracts/agenda-v0.md).

## What changes

- `cortex agenda add|list|show|resolve|abandon|reopen`. An intention or a commitment has a purpose, conditions of a closed list, an expiry and, when it is closed, a proof or a closed reason.
- The purpose is an ordinary note. Two new tables hold the rest, without text: `agenda` points at the note, and `agenda_outcomes` keeps every closing, so that a reopening erases none.
- Whether it is due, expired or not known is compared by the program on every read, and never stored.
- The rule of which notes are current leaves the notes of intentions out of every read that looks for notes. `find` takes them out before its relevance floor.
- The database number goes from 3 to 4.

## Why

- A note says what is known, not when something has to be looked at again. Without this, a person has to remember to ask.
- An intention given by a search reads as a fact, and an order written in one could be taken for permission. So it has its own door, and every reply says that it authorises nothing.
- The text stays in a note so that history, withdrawal and the refusal of withdrawn text apply to it unchanged.
- A condition that cannot be checked gives `unknown`: a withdrawal must neither set something off nor be told.
- The clock follows the rules proposed in [SC-007 annex A4](SC-007-A4-source-validity.md): exclusive bound, one instant per reply, and nothing decided by a clock behind what is written.
- An older program would give intentions as facts, hence the new number. The tables are created at every open for writing, whatever the number says, so a database given the same number by another change gets them too.

## What is lost

- A database opened once by this version no longer opens with an earlier one.
- The agenda is not in `export`. After a `restore` the text of an intention is an ordinary note, without its conditions. Until backups carry these tables, this is the main limit.
- With `any`, a condition that cannot be checked hides that another one is met behind `unknown`; the reply still gives each result.
- Nobody is told anything: it has to be asked.
