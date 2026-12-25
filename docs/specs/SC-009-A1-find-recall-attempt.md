# SC-009 annex A1 — trying to make `find` find more, without a model

**Status:** NOT ADOPTED (2026-12-25). Records a measurement; it proposes no change and there is nothing to approve. `src/` is unchanged. It accepts nothing and does not use the retained exam of [SC-009](SC-009-relevance-search.md).

## Bank

Invented Spanish notes and questions: [235 notes](../../tests/fixtures/findbank-notes.json), [80 development questions](../../tests/fixtures/findbank-dev.json) and [80 reserved ones](../../tests/fixtures/findbank-reserve.json), each half with 60 answerable and 20 unanswerable. A separate agent wrote them without reading the code, with one reformulation per question; they were committed before any change. Whoever tried the changes did not read the reserved questions, and ran that half once, for the code of today and for the candidate. Run it with `node --experimental-strip-types scripts/findbank.ts dev|reserve`.

## Rule set before trying

On the reserved half the first five had to gain at least 10 points and false answers (an unanswerable question that gets hits) at most 5. Otherwise no code changes.

## Development half, one change at a time

| Change | First five (of 60) | Note |
|---|---|---|
| None | 50 | |
| One term always enough | 54 | On the [earlier development questions](../research/sc009-development.md), unanswerable ones silenced fall from 8 to 2 of 12 |
| **One term enough when 2 records or fewer hold it** | **54** | The same figure falls to 5 of 12. Chosen |
| One term enough up to 4 / 6 terms | 53 / 54 | Same gain as above at most |
| Floor `n/4`; one own term per section | 50 | No gain |
| Plural forms; light Spanish stems | 50 | No gain in the first five |
| Shorter or longer word prefixes (4 variants) | 49 to 50 | No gain or a loss |
| One-letter typos (2 variants) | 50 | No gain: no development miss was caused by a typo |
| Title weight 1 / 8 | 50 | No gain; 1 loses on the earlier questions |

## Result

| Reserved half | Today | Candidate |
|---|---|---|
| First position | 41/60 (68.3 %) | 42/60 (70.0 %) |
| First five | 53/60 (88.3 %) | 55/60 (91.7 %), **+3.4** of 10 asked |
| False answers | 17/20 (85 %) | 20/20 (100 %), **+15** of 5 allowed |

The candidate fails both conditions and is not in the code.

## Second try with the reformulation

First five, code of today. It needs no change in Cortex: the assistant does it.

| Half | One try | Second try after every miss (ceiling: needs to know the miss) | Second try only when nothing came back |
|---|---|---|---|
| Development | 83.3 % | 95.0 % | 91.7 % |
| Reserved | 88.3 % | 95.0 % | not measured |

False answers after the second try: 100 % and 90 %.

## Time

`find`, 10 000 notes of 2 KB, in process, three alternated runs on a machine with load average 50 to 60: medians for a word in every note from 1.0 to 2.1 s, today and candidate overlapping. The differences between runs hide any between versions.

## Limits

The writer of the bank alone judged which questions have no answer. The notes are short, one record each; nothing here speaks of long documents. The reserved half has been run once: its totals are known, its questions were not read by whoever tried the changes.

## What it suggests

The misses left are mostly other words for the same thing, which these rules do not reach. `find` almost always offers something, also when no note answers (17 of 20 today), so an assistant has to read the hits and not take `matches` as an answer, and "ask again only if nothing comes back" rarely starts.
