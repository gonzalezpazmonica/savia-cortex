# SC-009 — development measurement and frozen matching numbers

**This is not acceptance evidence and not the exam.** The implementer wrote both the questions and the Spanish half of the corpus, then tuned the numbers on them. The exam of [SC-009](../specs/SC-009-relevance-search.md) is prepared independently and had not been seen.

## What was measured

[`tests/fixtures/sc009-development.json`](../../tests/fixtures/sc009-development.json): 43 questions (31 with an accepted document, 12 without), 21 in Spanish over a synthetic manual of 20 notes and 22 in English over the sections of `docs/` at commit `7e6a247` (on `main`; the measurement was first run at `764d3ed`, whose `docs/` differ only in SC-009, and gives the same table), without SC-009; 375 records together. Each question is sent verbatim with `limit` 5. Reproduce with `node --experimental-strip-types scripts/sc009_dev.ts --detail` (Node.js 22.23.2 here).

E1, E3 and E4 are computed as the exam measures of the same name; `search` is the literal operation on the same questions.

## Frozen numbers

| Rule | Spec text | Frozen |
|---|---|---|
| 2, prefix of a long term (5 or more characters) | first `max(4, length - 2)` | first `max(5, length - 2)` |
| 4, one match is enough | 1 or 2 terms | up to 3 terms |
| 4, otherwise | `max(2, ceil(n / 3))` | unchanged |
| 5, bm25 weights title and body | 4 and 1 | unchanged |

With the spec text, Spanish questions of three terms were silenced although one content word named the note: E1 for Spanish was 8 of 15 and E4 6 of 31. Lowering only the floor let unanswerable questions through (E3 6 of 12); a longer minimum prefix compensated, and keeps Spanish plurals in `-es` matching their singular, which shortening the drop to one character would not.

## Results

```text
corpus: 375 records; questions: 43
current rules       E1 28/31 (es 13/15, en 15/16)  search 0/31  E3 8/12  E4 2/31
spec text           E1 23/31 (es 8/15, en 15/16)  search 0/31  E3 8/12  E4 6/31
one up to 2         E1 22/31 (es 7/15, en 15/16)  search 0/31  E3 10/12  E4 8/31
one up to 4         E1 29/31 (es 14/15, en 15/16)  search 0/31  E3 4/12  E4 1/31
keeps 4             E1 28/31 (es 13/15, en 15/16)  search 0/31  E3 6/12  E4 1/31
keeps 6             E1 27/31 (es 12/15, en 15/16)  search 0/31  E3 9/12  E4 3/31
stem from 6         E1 24/31 (es 9/15, en 15/16)  search 0/31  E3 9/12  E4 5/31
stem drops 1        E1 27/31 (es 12/15, en 15/16)  search 0/31  E3 9/12  E4 3/31
stem drops 3        E1 28/31 (es 13/15, en 15/16)  search 0/31  E3 8/12  E4 2/31
floor min 3         E1 22/31 (es 8/15, en 14/16)  search 0/31  E3 10/12  E4 7/31
floor n/2           E1 27/31 (es 12/15, en 15/16)  search 0/31  E3 8/12  E4 3/31
floor n/4           E1 28/31 (es 13/15, en 15/16)  search 0/31  E3 8/12  E4 2/31
title 1             E1 27/31 (es 13/15, en 14/16)  search 0/31  E3 8/12  E4 2/31
title 8             E1 28/31 (es 13/15, en 15/16)  search 0/31  E3 8/12  E4 2/31
```

Misses of the frozen rules:

```text
miss [es] ¿Qué días se riegan las plantas en verano? -> nothing_relevant:
miss [es] ¿Hay que pagar multa si devuelvo un libro tarde? -> nothing_relevant:
miss [es] ¿Cómo se solicita una subvención al ayuntamiento? -> matches: docs/research/h1-preregistration.md
miss [es] ¿Se permite entrar con perros en la biblioteca? -> matches: docs/research/cognitive-process-simulation.md
miss [en] What is preregistered about withdrawing a source? -> matches: docs/specs/SC-007-A4-source-validity.md, docs/specs/SC-007-A1-source-withdrawal-slice.md, docs/research/v0.1-power-analysis.md, docs/research/v0.1-evaluation.md
miss [en] Where is the office and what are the opening hours? -> matches: docs/plans/g2-decision-packet.md, docs/contracts/cir-v0.md, docs/contracts/receipts/SC-003-approval.md, docs/contracts/cycles.md, docs/contracts/receipts/EC-04-S5-grant.md
miss [en] How can I train the embedding model on my photographs? -> matches: docs/releases/v0.1.md
```

## How much this says

Little. The samples are small (one question moves E3 by 8 points), the frozen choice was picked on the same questions it is reported on, and `search` scoring 0 follows from the questions being whole sentences. E3 at 8 of 12 is close to the exam threshold of 60 %: a few common words in a long document are enough to pass the floor. If the exam fails on that, option (b) of open point 2 (a floor weighted by term rarity) is the next thing to try, and it needs the operator's decision.
