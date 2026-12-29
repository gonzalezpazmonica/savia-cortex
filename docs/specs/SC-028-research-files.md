# SC-028 — The file of an inquiry

**Status:** PROPOSED (2026-12-28). Code with its tests, not reviewed; no acceptance is claimed and no cycle grant covers it. **Depends on:** [SC-007 annex A1](SC-007-A1-source-withdrawal-slice.md), [SC-008 annex A5](SC-008-A5-replacement-history.md), [SC-014](SC-014-withdrawn-content-seen-again.md), [SC-027](SC-027-prospective-memory.md). Contract: [research-files-v0](../contracts/research-files-v0.md).

## What changes

- `cortex research open|link|reopen|list|show`. A file has a question, which is a note, and links with a role of a closed list: hypothesis, conclusion, test, result, refutation and pending.
- Three new tables hold references with their version, role and date, and no text. Links are never rewritten.
- Status, support and counts are worked out on every read from what is served then.
- One rule for reopening: only with a proof that had not been weighed before, in whatever order things are written. It is decided in one place, asked by `reopen` and by every `link` (contract, "Reopening"). A test generated from the commands of a file walks their orders against a model of that rule.
- A claim can now be added from the terminal, through `link` with a `statement`. That statement is refused if it was withdrawn before.
- A hypothesis shows the statement of its claim whatever its support, labelled as a hypothesis with its status. The claim's own views give the statement only as a conclusion with enough support, and `conclusions` keeps that rule. A statement taken from a withdrawn note is not given in either.
- What counts as the same is decided in one place, by what is asked (contract, "What is the same"): a note saved again and two tests are known by their words; origins by words, source or claim group.
- The database number goes from 4 to 5.

## Why

- What an inquiry found is spread over notes and claims, and none says which role each has. A new session would have to read the earlier conversation, or try again what was already ruled out.
- A refutation that can be quietly forgotten is tried again. So it is not rewritten, reopening needs a later note from another origin, and withdrawing the refuting note leaves the hypothesis to be reviewed rather than open.

## What is lost

- After a reopening, some notes can no longer be linked about that hypothesis: one from before the refutation with the origin of the proof, and an earlier run of the same test. Recording them would leave the reopening resting on what had been weighed. A result without `test`, saved after the refutation, is still taken.
- A database opened once by this version no longer opens with an earlier one, although an earlier one could have ignored these tables.
- The files are not in `export`.
- The check of origins is by source, words and claim group. It refuses a new note saved under the source of an earlier one, and lets through a copy rewritten under another name.
- A test is recognised only where a result names it. A result linked without `test`, or a test written in other words, passes for a new one.
- A new test or note with the very words of an earlier one is taken for it, even if the person meant another.
- A hypothesis without support has its statement shown, which the claim views do not do.
