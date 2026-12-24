# SC-009 — after the failed exam

Work on the [exam of 2026-12-24](sc009-exam.md), which is now development data. **Nothing here is acceptance evidence**: acceptance needs a new question set, prepared without sight of the implementation, of the report or of this document.

## Diagnosis of the 28 failures

The 20 answerable questions without an accepted document in the first five, and the 8 unanswerable questions that got `matches`. A replica of `find` over the registered corpus gave the exam figures exactly (25 of 45, 4 of 12) and was then used to ask, for each failure, what single change would have fixed it: dropping the floor, adding the other written form of a word, removing generic words. Each failure has one primary cause, the first that applies. "Tune" and "check" are the [two halves](../../tests/fixtures/sc009-exam-halves.json), fixed by [rule](../../scripts/sc009_halves.ts) and committed before the diagnosis.

| Primary cause | Failures | Tune | Check | Questions |
|---|---|---|---|---|
| Vocabulary: the accepted document does not use the words asked (synonym, paraphrase, the other language) | 11 | 7 | 4 | q01 q02 q03 q04 q12 q14 q15 q19 q26 q30 x02 |
| Common words are enough to pass the floor (unanswerable) | 8 | 3 | 5 | q34 q37 q38 q40 x15 x16 x17 x18 |
| Floor: without it the accepted document would be in the first five | 3 | 2 | 1 | q29 q32 x07 |
| Rank: an accepted section passes the floor and others are ranked ahead | 3 | 1 | 2 | q08 q13 q21 |
| Missing stopword: generic words of the question raise the floor | 1 | 1 | 0 | q27 |
| Stem cut wrong | 1 | 1 | 0 | x06 (`expanding`, `expansion`) |
| Returned document is right but was not accepted (judgement) | 1 | 1 | 0 | q24 (`gate-result-contract.md` says what an unevaluated gate reports) |
| A stopword that should not be one | 0 | | | |
| A long section beating the right one | 0 | | | |

- **Vocabulary** is the largest group of the answerable failures. Examples: the question says *cartera*, *procedencia*, *decisión*; the document says *portfolio*, *origin*, *decide*. Without a floor, the accepted document is still not in the first five.
- **Stems** are wrong in more places (`decision`/`decide`, `duplique`/`duplica`, `comprobacion`/`comprueba`, `confiable`/`confiar`, `permisos`/`permitir`), but correcting them alone only fixes x06.
- **Long sections** are not the problem. In q13 and q24 it is the accepted section that is long (249 and 190 words, median 34) and ranks below shorter ones.
- **Unanswerable questions** fail because two or three ordinary words (`equipo`, `empresa`, `politica`) reach the floor among 4002 sections. The words that carry the question (`festivos`, `catering`, `valencia`) are in no record or in few, and the count floor gives them no more weight than the others. Removing generic words leaves all 8 with `matches`.

## Selection rule, fixed before trying changes

- Each change is measured alone against the implementation of the exam, then combined with those kept.
- A change is kept if, on the **tune** half, answerable questions with an accepted document plus unanswerable questions silenced go up, with at most 10 % of answerable questions silenced, and the same sum does not drop on the implementer's earlier [development questions](sc009-development.md).
- The **check** half is reported and takes no part in the choice.

The check half is not blind: its failures were read to make the table above, and the exam report had published every question. It guards against tuning a number to particular questions, not against the author knowing them.
