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

## What was tried

Each change alone against the implementation of the exam. A figure is answerable questions with an accepted document in the first five plus unanswerable questions silenced: 28 questions in **tune**, 29 in **check**, 43 in **development**. These are measured on a replica of `find` that reproduces the exam figures; `node --experimental-strip-types scripts/sc009_variants.ts --corpus-repo <savia checkout>` repeats the table and the Spanish ceiling below (Node.js 22.23.2).

| Change | tune | check | development | Kept |
|---|---|---|---|---|
| None (the exam) | 12 | 17 | 36 | |
| **Floor counted by document, two terms of its own** | **14** | **18** | **36** | **yes** |
| The same, one term of its own / three | 11 / 12 | 16 / 16 | 34 / 36 | no |
| Light Spanish and English stems, on the query / on the index | 11 / 11 | 16 / 15 | 36 / 35 | no |
| Plurals and final vowel removed on both sides | 13 | 15 | 35 | no: loses on development |
| Current prefix or light stem | 11 | 16 | 36 | no |
| 40 more stopwords (question verbs) | 13 | 17 | 36 | no: adds nothing on top of the kept change |
| Floor also weighted by rarity, share 0.25 / 0.3 / 0.4 | 12 / 12 / 11 | 17 / 16 / 14 | 36 / 33 / 29 | no |
| Must match one of the 1 / 2 / 3 rarest terms | 11 / 11 / 11 | 9 / 15 / 16 | 26 / 35 / 36 | no |
| Proximity bonus, weight 0.5 / 1 / 2 | 12 / 12 / 11 | 17 / 18 / 18 | 36 / 36 / 36 | no: nothing on tune |
| Title weight 1 / 8 | 11 / 12 | 19 / 16 | 35 / 36 | no |
| One hit per document first | 12 | 17 | 36 | no |
| Order adds a score of the whole document, weight 0.5 / 1 (0.1 and 0.25 change nothing) | 13 | 15 | 34 | no: loses on development |
| Floor `n/4` / `n/2`; one match enough up to four terms | 12 / 10 / 12 | 18 / 13 / 17 | 36 / 35 / 33 | no |

Option (b) of open point 2, the floor weighted by rarity, does not work on this material: up to a share of 0.25 it changes nothing, and above it loses more answers than it silences.

## The kept change, on the implementation

`node --experimental-strip-types scripts/sc009_after.ts --corpus-repo <savia checkout>` (Node.js 22.23.2).

| Half | Floor | E-1 | E-3 | E-4 | E-5 Spanish | E-5 English |
|---|---|---|---|---|---|---|
| tune | of the exam | 9/22 | 3/6 | 0/22 | 5/16 | 4/6 |
| tune | by document | 11/22 | 3/6 | 0/22 | 7/16 | 4/6 |
| check | of the exam | 16/23 | 1/6 | 1/23 | 10/16 | 6/7 |
| check | by document | 17/23 | 1/6 | 0/23 | 10/16 | 7/7 |
| all | of the exam | 25/45 | 4/12 | 1/45 | 15/32 | 10/13 |
| all | by document | **28/45 (62 %)** | 4/12 (33 %) | 0/45 | **17/32 (53 %)** | 11/13 (85 %) |

It gains q27, q29, q32 and x02 and loses q28. It silences no further unanswerable question: **E-3 is as it was**. The development questions stay at 28/31 and 8/12.

## Spanish: what is out of reach without a model

With the thresholds of the spec, this revision would still fail E-1 (62 % of 70 %), E-3 (33 % of 60 %) and E-5 Spanish (53 % of 60 %), on questions it has been worked against. A new set should be expected to score lower.

Taking, for each Spanish question, the best of 19 variants of the ones above (which no single implementation can do), 22 of 32 are answered: **69 %, under 70 %**. The other ten (q01, q02, q03, q04, q12, q14, q15, q19, q26, q30) are answered by none; they are the ones whose accepted document uses other words. The best single variant reached 19 of 32 (59 %), and it was one that the tune half does not support. Reaching 70 % in Spanish with this kind of question asks for something that relates words (synonyms, translation or a model), which SC-009 leaves out. That is a claim about this corpus, these questions and the variants tried, not a proof about every method without a model.

## Deadline and tampered index

- The review found the deadline checked only after all the per-term queries. It is now checked between statements and at every row compared or walked. A single statement still cannot be interrupted: with 100 000 records on a loaded machine, calls with the 5 s deadline ended at 5.0 and 5.2 s, with `DEADLINE_EXCEEDED`.
- Cost of the first call after a write, which compares the index with the records, over several passes on one machine shared with other work (load from 10 to 35), with a query of ten terms:

  | Records | First call | Later calls |
  |---|---|---|
  | 4 002 | 0.13 to 0.6 s | 13 to 150 ms |
  | 20 010 | 0.8 to 3.4 s | 67 to 330 ms |
  | 100 000 | 3.4 to 23 s | 0.3 to 1.4 s |

  With 100 000 records and the default deadline, two calls ended in `DEADLINE_EXCEEDED` and the third answered. These times are rough: the passes differ by several times with the load.
- The command line opens one process per `find`, so it pays the comparison every time.
- Triggers on the FTS5 tables would notice edits at no cost and were rejected: with a trigger on `_content`, a SQLite connection in defensive mode refuses every query on the database (`malformed database schema`), and on Node.js 22.23.2 triggers on all five tables crashed the process.
- Comparing the token tables too would take about 0.45 s more with 4 000 records (213 000 tokens), so it is proposed as a limit and not done.
