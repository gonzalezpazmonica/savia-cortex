# SC-009 — exam preregistration

Recorded on 2026-12-24, before the first query of the [SC-009](../specs/SC-009-relevance-search.md) exam was sent. Nothing below changes after the run.

| Record | Value |
|---|---|
| Frozen implementation | commit `555f19ab2a4f849643863f15eeb4bd23b7527711` of this repository |
| Corpus | commit `8538419c619947798e235ac90d9343aa93c9749e` of Savia (public), read with `git show` |
| Question file | [`tests/fixtures/sc009-exam-questions.jsonl`](../../tests/fixtures/sc009-exam-questions.jsonl) |
| Question file SHA-256 | `cb22c840ce500c08a7d30b3c6b03bee29637190d306b3452704f7a0240c4e133` |

## Questions

Two question sets, prepared without sight of the implementation: `q01`–`q40` and `x01`–`x20`. The lines are copied verbatim. 57 are used: 45 with accepted documents (32 in Spanish, 13 in English) and 12 with none. Lines without an `idioma` field (the `q` block) are Spanish.

Three were discarded, decided before anything was run:

| ID | Reason |
|---|---|
| x13 | Its own author reports it as poorly supported: the quote does not show that all the mapped events are Tier 1 security hooks |
| x19 | Absence of an answer not confirmed |
| x20 | Absence of an answer not confirmed |

## Corpus definition

Every `.md` file under `docs/rules/domain/` and `docs/decisions/`, subfolders included: the reading of `docs/rules/domain/*.md` and `docs/decisions/*.md` as Git pathspecs, which is what `scripts/sc009_dev.ts` does and what matches the inventory the question authors reported. It gives 338 documents and 4002 sections (one record per section, split as in `scripts/sc009_dev.ts`). The narrower reading (no subfolders: 333 documents) was not run. All 27 accepted documents exist at the corpus commit and are outside the subfolders.

## Observations, without changing the set

Noted on reading the questions, before the run. None is corrected or removed.

- q10 and q23 ask almost the same thing (the global coverage baseline), as do q09 and q21, and q11 and q24. q12 and q18 share document and section. The effective sample is smaller than 45.
- The quotes of q13 and q14 support their question only loosely.
- x14 is marked `varias` and names one document.
- The author of the `x` block did not run the absence searches it proposed for x15–x18; they stay, as decided before the run.
- All 12 unanswerable questions are in Spanish, so E-3 says nothing about English.
