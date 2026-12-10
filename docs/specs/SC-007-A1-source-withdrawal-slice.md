# SC-007 annex A1 — Source-withdrawal slice without inference

**Status:** APPROVED (2026-12-09, approved by the owner). This annex amends nothing in force. [SC-007](SC-007-revisable-decisions.md) stays PROPOSED. **Entry condition:** G1 closed, that is, the [SC-006](SC-006-deterministic-first-slice.md) acceptance run recorded. Until then nothing here is implemented, scheduled or claimed.

## Purpose

After G1, the smallest useful step toward SC-007 needs no inference model. The slice makes one question answerable by deterministic code: does a conclusion still stand once a source is withdrawn? It adds evidence relations, source counting and withdrawal propagation to the SC-006 store. It reuses the SC-006 store, revocation and export. It adds no model, network, vector index or provider.

## Scope

In scope:

- SC-007 transition 2: explicit evidence relations, with dependence on a common origin counting once.
- SC-007 transition 6: withdrawal of a source, with stale marking, recomputation or abstention.
- The second acceptance criterion of SC-007 (same-origin duplicate, conflict display, removal of an independent source), restricted to the cases below.

Out of scope, and left to later annexes or SC-004: candidates, evaluation, promotion, operator approval, restoring a withdrawn item with a withdrawal mark, ranking by learned signals, and any inference. A claim in this slice is entered explicitly by the operator. The system derives nothing from text. Limitation: SC-007 transition 2 lets conflicting evidence yield abstention. In this slice a contradiction is only shown and never changes the state of a claim.

## Rules

1. A claim lists its support and contradiction references. Each reference names a source and a source group. Sources with the same origin share one group.
2. Support is the number of distinct source groups among valid supporting sources. A duplicate in the same group adds nothing. Unknown independence is kept as unknown. A source that declares the source it comes from counts in that source's group. A source that declares none adds no independent support until the operator states its group.
3. A claim has a configured threshold of required groups (default 1). With fewer valid groups than the threshold, the claim is `stale` and is withheld as a conclusion. If no support remains, the system abstains. Contradicting evidence is never discarded: it stays visible next to the claim.
4. The operator withdraws one or more sources, or a whole group, citing the record that is the reason (for example a correction). The cited record is not support or contradiction and the system never reads it to decide what to withdraw. Withdrawing first disables the named sources, then marks every claim that depends on it `stale` before any other result is served, then recomputes. A claim whose remaining valid groups meet the threshold returns to `current` with an updated support list. Otherwise it stays `stale` or abstains. If dependency traversal cannot be completed within its bound, the affected claims are denied until recomputation succeeds.
5. A withdrawn source and any text, snippet or citation derived from it do not appear in search, context views, explanations or citations. Restore is unchanged from SC-006 and keeps withdrawals.
   - **Derived sources.** A source that declares `derived_from` a withdrawn source, directly or through a chain of any depth, is derived from it: it adds no support, its text is withdrawn with the origin, and it appears nowhere. The withdrawal reaches the chain within the traversal bound of rule 4. Past the bound the derived set is unknown, so every claim of the namespace is denied; reads and search already hide whatever derives from a withdrawn source, and recomputation withdraws it. A plain SC-006 revocation of an origin has the same effect.
   - **Conclusion text (criterion).** The statement of a claim is text the operator introduced, and it is served as the conclusion while the claim is `current`. It is *derived from a source*, and so is not served once that source is withdrawn or derived from a withdrawn source, in two cases only: (a) the operator names the sources it was taken from (`statement_from`); (b) when the claim is entered, the statement equals the text of a valid source of the namespace, compared exactly, ignoring case (Unicode) and outer whitespace (Unicode, after NFC normalisation), against sources that are neither withdrawn nor derived from a withdrawn one. If several sources have that same text the conclusion is bound to all of them, and withdrawing any one withholds it (conservative). The export also shows a source derived from a withdrawn one as withdrawn, without text, before the recomputation records it. The match is recorded then, because a withdrawal erases the text. This is a comparison, not an inference: a paraphrase or partial overlap is the operator's text unless declared. A statement entered after the source was withdrawn cannot be compared and is the operator's text. A claim whose conclusion is withheld keeps its state and groups, and its status says the conclusion is withheld.

## Founding scene (synthetic fixture)

Question: «¿conviene promover una mejora de CI?» (should a CI improvement be promoted?). All data is synthetic: invented identifiers, no real names, customers or repositories.

| Item | Content | Group |
|---|---|---|
| S1 | Initial report: build time drops 30 % on the sample pipeline, on the assumption that the cache is warm | G-A |
| S2 | Copy of S1 posted in another channel, same text and same origin | G-A |
| S3 | Correction: the cache is cold in nightly runs, so the assumption in S1 does not hold there. A reason record, neither support nor contradiction | no group |
| S4 | Independent measurement on a different pipeline: a similar drop with a cold cache | G-B |
| S5 | Independent measurement from another team: no clear drop | G-D (contradicts) |

Branch 1 rests on S1 and S2 and the assumption. Branch 2 rests on S4. Expected behavior with threshold 2:

1. With S1, S2 and S4 valid, the claim has two groups (G-A, G-B) and is `current`. S5 is shown as contradiction.
2. The operator withdraws group G-A (S1 and S2), citing S3 as the reason. Branch 1 loses support and the claim holds only through G-B, so it is `stale` (one group below threshold 2). With threshold 1 it stays `current` through G-B.
3. The operator also withdraws S4. No valid support remains: the system abstains. S1 and S2 never alone make G-A count twice.

Fixture files live under `tests/fixtures/` when the slice is implemented. No fixture is added by this annex.

## Acceptance criteria as tests

Each test must fail before the implementation and pass after it, on the synthetic fixture, with network denied.

| ID | Test | Expected |
|---|---|---|
| A1-1 | Add S1 and S2, same group | Support count is 1 |
| A1-2 | Two independent groups, withdraw one, threshold 1 | Claim stays `current` and lists the remaining group |
| A1-3 | Two independent groups, withdraw one, threshold 2 | Claim becomes `stale`, not served as a conclusion |
| A1-4 | Single source, withdraw it | The system abstains (rule 3). It never reports a current conclusion |
| A1-5 | After A1-2 to A1-4, query search, context, explanation and citations | The withdrawn source and its derived text are absent from all four |
| A1-6 | Restart and rebuild the index after a withdrawal | A1-5 still holds |
| A1-7 | Interrupt between recording the withdrawal and recomputing | Affected claims are denied, never served as current |
| A1-8 | S5 present | The contradiction is shown with both permitted sources |
| A1-9 | Claim with unknown independence | Marked unknown and counted as stated in rule 2 |
| A1-10 | Founding scene, steps 1 to 3, threshold 2: S1, S2, S4, S5 entered, then withdraw G-A citing S3, then withdraw S4 | `current` with groups G-A and G-B and S5 shown. Then `stale` through G-B only. Then the system abstains |
| A1-11 | Sources derived from a withdrawn source at depth 1 and 3, then withdraw the origin by id | The derived sources add no support and their text is absent from search, context, explanation, citations and export. Past the traversal bound the claims are denied until recomputation |
| A1-12 | Conclusion equal to a source text, or declared taken from one, then withdraw that source | The claim keeps its state and groups and the conclusion text is not served. An operator-written statement is still served |

## Comparator and adoption rule

The comparator is Markdown notes with long context: the same fixture written as ordinary notes, where a reader (a person, or a local model authorized for this data; an external model needs its own grant under EC-03 in `docs/contracts/cycles.md`) must answer the same question after each withdrawal. Preregister the measures and freeze the fixture before running either side:

- **Stale conclusions served:** the share of queries after a withdrawal in which a conclusion that lost its support is presented as current.
- **Rework:** the number of manual corrections needed to bring the notes and the answer back to the true state after each withdrawal.

If the slice improves neither measure over the Markdown comparator, it is not adopted, and a negative or inconclusive result is recorded as such. Open point for the operator: whether improving only one measure suffices; this annex follows the commissioned wording until they confirm. This follows the baseline comparison in the [delivery plan](../plans/delivery.md).

## Verification of this annex

This annex is documentation. A reviewer checks that the scope matches transitions 2 and 6 of SC-007, that the acceptance table covers the four behaviors above and that no section approves or implements anything.
