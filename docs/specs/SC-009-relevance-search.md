# SC-009 — Relevance search without a model

**Status:** APPROVED by the operator on 2026-12-23 (written answer) · [Approval receipt](../contracts/receipts/SC-009-approval.md) · [Cycle grant](../contracts/receipts/SC-009-grant.md) · **Implemented, not accepted:** [exam of 2026-12-24 failed](../research/sc009-exam.md) · **`find` is PROVISIONAL** ([decision of 2026-12-24](../contracts/receipts/SC-009-provisional.md)) · **Depends on:** [SC-006](SC-006-deterministic-first-slice.md), [SC-003](SC-003-mcp-stdio.md).

## Why

`search` returns only records that contain the whole query as one literal phrase. Measured on 2026-12-23 over 2143 public sections of Savia's documentation: ten natural questions in Spanish scored 0 hits, queries of two or three keywords scored 7. A disposable prototype with no model (word index without accents, terms joined by OR, stopwords removed, prefixes as approximate stems, bm25 with a heavier title) placed the right document in the first five for 7 of the 10. That is a reason to try, not acceptance evidence.

[ADR-003](../adr/ADR-003-sqlite-fts5-store.md) left ordering by relevance to the owner. This spec is that decision.

## Surface and compatibility

Relevance search is **a new operation beside the literal one**: CLI `find`, MCP tool `cortex_find`. `search` and `cortex_search` keep their matching, order, schemas and errors, and stay the way to look up an exact string (an identifier, a path, a quote).

`cortex_find` is born at `schema_version` `"1"` in the [current envelope](../contracts/mcp-v0.md#schema-version). The three published tools do not change, so no existing schema version moves; a client that lists allowed tools has to add the new one. The MCP contract, the SC-003 compatibility record and the tool-list tests are updated with it.

Input, closed: `query` (same bounds as `search`) and `limit` (1 to 50). Output `data`, closed:

| Field | Content |
|---|---|
| `outcome` | `matches`, `nothing_relevant` or `no_searchable_terms` |
| `terms`, `ignored_terms` | Query terms that were searched, and those dropped as stopwords or too short |
| `required_matches` | How many distinct terms a record had to match |
| `hits` | `record_id`, `version`, `source_ref`, `observed_at`, `matched_terms` (each with `title`, `body` or both) |
| `truncated` | More relevant records than `limit` |

`hits` is empty unless `outcome` is `matches`. No score is exposed. `matched_terms` echoes words of the query only, never words of a record.

## Context: assisted search (2026-12-24)

Another set of questions, over another corpus, measured `find` alone beside an assistant ([SC-016](SC-016-assisted-search.md#result-of-2026-12-24)). It is **not acceptance evidence**, changes no threshold and does not accept SC-009.

`find` alone, the question as asked: 37 of 75 (49 %, threshold 70 %), Spanish 26 of 50 (52 %, 60 %), correct silence 2 of 25 (8 %, 60 %). Its five results are sections and can belong to one document, so these figures are not comparable with those of the exam. An assistant that rewords and reads reached 67 of 75 with Cortex and 69 of 75 over the same documents as files.

## Matching rules

1. **Terms.** Runs of letters and digits, lowercased, diacritics removed, duplicates removed. One-character terms and stopwords are ignored. The Spanish and English stopword lists are fixed files in the repository and hold no project names. More than 16 remaining terms is `INVALID_INPUT`. No query character is read as FTS5 syntax.
2. **Approximate stem.** A term of five or more characters matches words that start with its first `max(4, length − 2)` characters. Shorter terms match the whole word.
3. **Fields.** *Title* is the first non-blank line of the text, without leading `#`, together with `source_ref`. *Body* is the rest of the text.
4. **Relevance floor.** With `n` searched terms, a record must match `required_matches` distinct ones: 1 when `n` is 1 or 2, otherwise `max(2, ceil(n / 3))`. Records below the floor are not returned. If none reaches it, the outcome is `nothing_relevant`: the least bad record is never offered instead.
5. **Order.** bm25 with title weight 4 and body weight 1, then `recorded_at DESC, id ASC`. The floor applies before `limit`.

The numbers in rules 2, 4 and 5 may be tuned on the author's own development questions. They are frozen in a commit before the exam below is read.

**Numbers in force** (rules 2 and 4 above keep the approved text): the prefix is `max(5, length − 2)` characters, and one match is enough up to 3 terms. [Why they changed](../research/sc009-development.md).

## Amendments approved on 2026-12-24

The operator approved these four amendments on 2026-12-24 ([receipt](../contracts/receipts/SC-009-provisional.md)). Where they differ from the text above and below, which stays as first approved, they are in force. [Measurements](../research/sc009-after-exam.md). No threshold changes, and approving them does not accept SC-009.

1. **Rule 4, floor by document.** `required_matches` distinct terms are counted over all the visible records of the namespace with the same `source_ref`, and a record needs two of its own (one when `required_matches` is 1). A hit can then list fewer terms than `required_matches`. A `source_ref` shared by unrelated records (a chat, an inbox) lends them each other's words.
2. **Rebuildable and transactional.** An index whose rows differ from the records is noticed by `find`, not by opening the store: a writable `find` rebuilds it and a read-only one answers `UNAVAILABLE`. Comparing on every writable open would add the cost of the comparison to each write.
3. **Never answers from a divergent index.** Holds for the rows of the index. The internal token tables of FTS5 are left out, for their cost (see [Declared limits](#declared-limits)).
4. **Deadline.** It is checked between statements and at every row compared or walked. A single SQLite statement cannot be interrupted, so a call can end late by the time of its longest statement, always with the error.

## Guarantees

- **Scope first.** One relevance index per namespace, named by the namespace's integer id. The namespace comes from the launch identity. Candidates, counts, statistics and order come from that namespace alone.
- **Nothing hidden.** Every hit is joined to the canonical row and passes the same visibility rule as `search`, `get` and `export` (withdrawn, or derived from a withdrawn source, settled or not).
- **Nothing hidden counts.** After every committed write, the relevance index holds exactly the visible records, and its scores equal those of an index where the others were never inserted. This includes `claim_add` and `claim_group` when they make a record derived from a withdrawn source. The setting the literal index uses, `contentless_delete=1`, **does not satisfy this**: observed on Node.js 22.23.3, deleted rows kept changing bm25 scores, even after `optimize`. An ordinary FTS5 table with `secure-delete` satisfied it in the same probe.
- **Erasure.** After a withdrawal the words of the record are not left in the relevance index.
- **Bounded work.** `CORTEX_MCP_WORK_CAP` counts every record matching any term, before the floor. `CORTEX_MCP_DEADLINE_MS` covers the whole call. The answers are the existing `WORK_CAP_EXCEEDED` and `DEADLINE_EXCEEDED`, never a partial list.
- **Rebuildable and transactional.** The index is derived from `records`, written in the same transaction, and rebuilt by `restore` and by opening a writable store. A missing or divergent index (for example after an older version wrote to the base) is rebuilt on a writable open; a read-only server answers `UNAVAILABLE`. It never answers from a divergent index, and `find` never falls back to literal matching.
- **No new dependency**, model, network or provider. Canonical records and the export bundle do not change.

## Declared limits

Spanish and English only; other languages are accepted without any quality claim, and scripts written without spaces are not supported. No synonyms, translation between languages, typo correction or real stemming: irregular forms do not match, and prefixes can join unrelated words. Removing diacritics also folds `ñ` into `n`. Negation is ignored ("no" is a stopword). Terms are deduplicated as written, so two forms of the same word count as two terms (`limite`, `limitado`): they raise `required_matches`, and one word of a record can satisfy both, also towards the two terms of its own. 1 of the 100 exam and development questions holds such a pair (q28); the effect on the results was not measured. Matching enough terms does not mean a record answers the question: `matches` is a list of candidates to read, not an answer. Embeddings are out of scope and need their own spec and dependency review.

Changes to `records` and `claim_refs` and missing tables or triggers are noticed by marks. Edits of the index table leave no mark, so before answering `find` compares the rows of the index with the records, once per state of the file (amendment 2 above). The FTS5 tables `_data`, `_idx` and `_docsize` are not compared: an edit of them from outside that SQLite does not report as corruption can change what matches or the order. The first `find` after another connection commits pays for the comparison: from 0.1 to 0.6 s with 4 000 records and from 3 to over 20 s with 100 000, as measured on a busy machine. A read-only server answers `DEADLINE_EXCEEDED` until the comparison, which resumes where it stopped, is complete; the command line pays it on every `find`.

«Nothing hidden counts» does not hold on a database older than its withdrawal ledger ([SC-014](SC-014-withdrawn-content-seen-again.md)): the text the ledger hides is not returned and does not count for the floor, but it stays in the index and in the word statistics that order the hits until it is revoked.

## Acceptance

### Deterministic tests

Each fails before the implementation and passes after it, on synthetic data, with network denied.

| ID | Test | Expected |
|---|---|---|
| R-1 | Grow, shrink and delete namespace B | `find` in namespace A returns byte-identical output |
| R-2 | Withdraw records, including derived ones, settled and unsettled | Never returned; order equals that of a base that never held them; also after restart, rebuild and restore |
| R-3 | Force a failure inside a write | Records and index both roll back |
| R-4 | Drop the index, or write without maintaining it | Rebuilt on writable open; `UNAVAILABLE` read-only |
| R-5 | Exceed the work cap and the deadline | Typed error, no hits |
| R-6 | Query of stopwords only; query whose terms match below the floor | `no_searchable_terms`; `nothing_relevant`; empty hits in both |
| R-7 | Every hit of a mixed query | `matched_terms` is exactly the query terms that match that record, with their fields |
| R-8 | FTS5 operators, quotes and NUL in the query | Read as text or `INVALID_INPUT`; never a syntax error |
| R-9 | Existing `search` and MCP tests | Pass unchanged, except the published tool list |

Runs on the `engines` floor and the reference runtime.

### Exam

A question set prepared independently, that the implementer has not seen. It needs at least 30 questions with a known answer in the corpus, of which at least 10 in Spanish and at least 10 in English, and at least 10 with none, written as natural questions, with the accepted documents for each recorded beforehand. The corpus revision, the question file hash and the frozen implementation commit are recorded before the run. Each question is sent verbatim, `limit` 5, to `find` and to `search`.

| ID | Measure | Threshold |
|---|---|---|
| E-1 | Answerable questions with an accepted document in the first 5 | at least 70 % |
| E-2 | The same, `find` minus `search` | at least 40 percentage points |
| E-3 | Unanswerable questions that get `nothing_relevant` or `no_searchable_terms` | at least 60 % |
| E-4 | Answerable questions that get an outcome other than `matches` | at most 10 % |
| E-5 | E-1 for Spanish and for English, each on its own | at least 60 % |

All must hold in one run. Results are reported per question, failures included. After a failed run, changes are allowed, but that set becomes development data and acceptance needs a new one. Call time over the exam corpus is recorded, with no threshold.

Decided on 2026-12-24: the new set is reserved for the next version of `find`. This version stays provisional and is not run against it.

## Out of scope: batch loading

Loading 2143 sections took more than 15 minutes because each `observe` starts a process. That is a write-path problem (atomicity of a batch, idempotency keys and receipts per item, size limits, relation to [SC-008](SC-008-mcp-proposals.md)) and does not change how search ranks. It goes in its own spec. It does not block the exam, whose loader may call the store from one process.

## Open points for the operator

| # | Question | Options | Recommendation |
|---|---|---|---|
| 1 | Surface | (a) new `find` and `cortex_find`; (b) a `mode` input on `cortex_search`, which moves it to version `"2"`; (c) replace literal matching | (a): no published client breaks and exact lookup survives |
| 2 | Relevance floor | (a) the term-count floor of rule 4; (b) a floor weighted by term rarity; (c) no floor, always return the best | (a): explainable and independent of corpus size. (b) if the exam shows common words passing the floor |
| 3 | Exam thresholds | (a) as written; (b) stricter on unanswerable questions (E-3 at 80 %); (c) E-1 only | (a). A term count is a weak sign of "no answer", so 80 % is likely to cost E-4 |
| 4 | `source_ref` in the title field | (a) indexed, as in the prototype; (b) first line only | (a): file and section names carry words people ask with |
| 5 | Batch loading | (a) separate spec; (b) part of this one | (a) |
