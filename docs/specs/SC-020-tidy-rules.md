# SC-020 — Finding with rules what can be tidied

**Status:** PROPOSED. The code is on the same branch; merging it is the decision. It marks no criterion as met.

## Why

The tidy tray ([SC-019](SC-019-tidy-tray.md)) holds proposals and nothing puts any there. Repeated notes and limits whose date has passed can be found without a model or a network.

## What changes

- **`cortex ordenar buscar`**, only when the person asks. It reads the notes in force and leaves proposals in the tray; it changes no note. How: [the contract](../contracts/tidy-v0.md#detecting-with-rules-srctidy_rulests).
- **Very same notes** (text, kind, project and identity) take one yes for all. The one a person approved stays and, among equals, the oldest; the card says which and why.
- **Almost equal notes** go one at a time, with nothing chosen. The card names the words that change and warns when an accent, a negation, a figure or the order of the words does.
- **Passed limits** are offered to be set aside, never withdrawn nor replaced.
- **Keeping one of two asks who and where from.** Different persons or projects, or an unknown one, are not proposed and are counted. Two that name the same source say so; nothing is said to be confirmed because it appears twice.
- **Withdrawn texts stay out**: a note that holds one is in no card.
- The summary says how many notes it read, how many pairs of how many possible, what waits by kind, and that contradictions were not looked for.

## What is lost, and limits

- Contradictions and the same idea in other words are not found: that needs a model.
- Limits said in another way, a date without a year and a past limit beside a yearless or negated one give nothing.
- «Hasta el» is taken as a limit also when it tells a past fact («trabajó allí hasta el 3 de marzo de 2026»). Setting aside asks for a yes and can be undone.
- A change of punctuation alone, other than the final full stop, is not proposed. Neither is a figure written in words, which is shown but not warned of.
- A withdrawn text is recognised whole. A note that repeats one sentence of a withdrawn note of two is not recognised.
- A note is in 5 cards of almost equal ones at most, and an answered one still counts: a sixth is not offered while the notes do not change.
- A card that waits and whose note comes to hold a withdrawn text goes at the next search, not before.
- At most 50 wait. In the figure of those left out there may be some with a withdrawn text inside, which would not have been shown.

Tests: `tests/tidy_rules.test.ts`.
