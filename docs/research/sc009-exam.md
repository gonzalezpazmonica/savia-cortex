# SC-009 — acceptance exam, run of 2026-12-24: **failed**

E-1, E-3 and E-5 for Spanish miss their thresholds. Under [SC-009](../specs/SC-009-relevance-search.md) all must hold in one run, so this run does not accept the implementation. **This question set is now development data: acceptance needs a new one, prepared without sight of the implementation or of this report.** Nothing in `src/`, the stopword lists, the matching numbers or the spec was changed before or after the run.

## Thresholds

| ID | Measure | Threshold | Result | Verdict |
|---|---|---|---|---|
| E-1 | Answerable questions with an accepted document in the first 5 | at least 70 % | 25 of 45 (55.6 %) | **fail**: 7 questions short (32 needed) |
| E-2 | The same, `find` minus `search` | at least 40 points | 55.6 points (25 against 0 of 45) | pass |
| E-3 | Unanswerable questions answered `nothing_relevant` or `no_searchable_terms` | at least 60 % | 4 of 12 (33.3 %) | **fail**: 4 questions short (8 needed) |
| E-4 | Answerable questions with an outcome other than `matches` | at most 10 % | 1 of 45 (2.2 %) | pass |
| E-5 es | E-1 in Spanish | at least 60 % | 15 of 32 (46.9 %) | **fail**: 5 questions short (20 needed) |
| E-5 en | E-1 in English | at least 60 % | 10 of 13 (76.9 %) | pass |

The same figures come out of a second path, [`scripts/sc009_exam_check.py`](../../scripts/sc009_exam_check.py), which takes accepted documents and languages from the question file and outcomes and hits from the raw results.

## What was registered before the run

[Preregistration](sc009-exam-preregistration.md), committed before the first query:

- Frozen implementation: `555f19ab2a4f849643863f15eeb4bd23b7527711`.
- Corpus: Savia at `8538419c619947798e235ac90d9343aa93c9749e`, 338 documents, 4002 records.
- Questions: [`sc009-exam-questions.jsonl`](../../tests/fixtures/sc009-exam-questions.jsonl), SHA-256 `cb22c840ce500c08a7d30b3c6b03bee29637190d306b3452704f7a0240c4e133`; 45 with an accepted document (32 Spanish, 13 English) and 12 without.

Discarded before the run: x13 (its own author reports it as poorly supported), x19 and x20 (absence of an answer not confirmed).

One pass, no technical failure, no repetition. Each question was sent verbatim with `limit` 5 to `find` and then to `search`.

What attests that the registration came before the run is the local commit dates only: the preregistration, script and results commits were pushed together. A next exam should push the registration before running.

`scripts/sc009_exam.ts` checks that `src/` has the content of the frozen implementation (git tree `f541ec1f9c45db6b3e1360f5ff4efc27fccff2b1`), so it can be repeated from a clone that lacks that commit, as long as `src/` is unchanged.

## What the results show

- `search` returned nothing for any of the 57 questions, so E-2 equals E-1 and passes while E-1 fails.
- 19 of the 20 missed answerable questions got `matches`: `find` offered candidates, but no accepted document among the five. Only x02 was silenced. Of those 19, 6 got five records with some file repeated among them (several of its sections), and 4 got fewer than five records.
- 8 of the 12 unanswerable questions got `matches`: common words are enough to pass the floor in a corpus of 4002 sections.
- Spanish did much worse than English. All 12 unanswerable questions are Spanish, so E-3 has no English measure.
- The development measurement (28 of 31) did not predict this: it used 375 records and questions written by the implementer.

These are observations on the recorded answers; no cause has been tested. A floor weighted by term rarity (option (b) of open point 2 of the spec) is a candidate and needs the operator's decision.

## Per question

"Rank" is the position, among the five records returned, of the first one from an accepted document; — means none. "Terms / required" is the number of searched terms and the floor. Times are single calls in milliseconds. Every answerable and unanswerable question is listed.

### With an answer (45)

| ID | Lang | Outcome | Terms / required | Rank in `find` | Rank in `search` | Accepted | Documents returned by `find` | ms `find` / `search` |
|---|---|---|---|---|---|---|---|---|
| q01 | es | matches | 10 / 4 | — | — | autonomous-safety.md | savia-ethical-principles.md, context-aging.md, savia-foundational-principles.md | 26.336 / 11.129 |
| q02 | es | matches | 7 / 3 | — | — | savia-foundational-principles.md | document-cycle-stop.md, mind-virus-defense.md, knowledge-graph.md, tribunal-calibration.md | 10.132 / 1.417 |
| q03 | es | matches | 6 / 2 | — | — | query-library-protocol.md | template-separation.md, voice-console-protocol.md, source-tracking.md, command-ux-feedback.md | 5.862 / 4.804 |
| q04 | es | matches | 7 / 3 | — | — | mcp-catalog-policy.md | mcp-tool-design.md, sandbox-os-policy.md | 8.257 / 5.788 |
| q05 | es | matches | 6 / 2 | 5 | — | opencode-savia-bridge.md | mcp-catalog-policy.md, savia-shield-opencode.md, cross-frontend-coverage.md, opencode-savia-bridge.md | 11.609 / 3.939 |
| q06 | es | matches | 7 / 3 | 1 | — | skill-catalog-discipline.md | skill-catalog-discipline.md | 8.877 / 4.813 |
| q07 | es | matches | 4 / 2 | 1 | — | context-budget.md | context-budget.md, semantic-hub-index.md, agent-context-budget.md | 7.804 / 5.349 |
| q08 | es | matches | 6 / 2 | — | — | skill-template-protocol.md | savia-enterprise/agent-jwt-mint.md, pm-config.md, agent-plugins-compliance.md, skill-antipatterns.md, skill-maturity-kanban.md | 5.838 / 4.162 |
| q09 | es | matches | 5 / 2 | 4 | — | portfolio-as-graph.md | knowledge-graph.md, org-intelligence-protocol.md, ubiquitous-language.md, portfolio-as-graph.md, project-twin-as-code.md | 6.308 / 6.144 |
| q10 | es | matches | 8 / 3 | 1 | — | pm-config.md | pm-config.md, changed-line-coverage.md, coverage-scripts.md, procedencia-entornos-profesionales.md | 7.166 / 7.307 |
| q11 | es | matches | 5 / 2 | 4 | — | test-evidence-criteria.md | hecho-verificado.md, ai-competency-framework.md, skill-auto-activation.md, test-evidence-criteria.md | 3.916 / 4.795 |
| q12 | es | matches | 6 / 2 | — | — | data-sovereignty.md | savia-ethical-principles.md, procedencia-entornos-profesionales.md, org-intelligence-protocol.md, savia-enterprise/audit-trigger-primitive.md, radical-honesty.md | 5.022 / 7.565 |
| q13 | es | matches | 6 / 2 | — | — | checker-fail-closed.md | comprehension-gate.md, robotics-safety.md, fronesis-destilacion.md, inclusive-review.md, hook-profiles.md | 8.897 / 4.482 |
| q14 | es | matches | 5 / 2 | — | — | audit-non-claims.md | context-placement-confirmation.md, ai-governance.md, codegraph-confidentiality.md, digest-traceability.md, sdlc-gates.md | 5.708 / 5.899 |
| q15 | es | matches | 9 / 3 | — | — | verified-memory-axiom.md | adversarial-security.md, maker-checker-protocol.md, emotional-regulation.md, infrastructure-as-code.md, engineering-principles-from-kernel.md | 13.065 / 7.432 |
| q16 | es | matches | 4 / 2 | 1 | — | mcp-tool-design.md | mcp-tool-design.md, mcp-security.md, enterprise-mcp-protocol.md | 4.152 / 5.63 |
| q17 | es | matches | 5 / 2 | 1 | — | web-research-config.md | web-research-config.md, voice-console-protocol.md | 5.695 / 5.529 |
| q18 | es | matches | 9 / 3 | 1 | — | data-sovereignty.md | data-sovereignty.md, procedencia-entornos-profesionales.md, savia-ethical-principles.md, remedy-ladder.md, decisions/adr-002-ruta-evolutiva-harness-conformance-lab.md | 15.816 / 8.438 |
| q19 | es | matches | 7 / 3 | — | — | context-origin-tagging.md | mcp-tool-design.md, savia-ethical-principles.md, INDEX.md | 13.468 / 10.133 |
| q20 | es | matches | 6 / 2 | 1 | — | recursion-guard-protocol.md | recursion-guard-protocol.md, remedy-ladder.md, opencode-savia-bridge.md | 5.374 / 6.709 |
| q21 | es | matches | 6 / 2 | — | — | portfolio-as-graph.md | knowledge-graph.md, org-intelligence-protocol.md, recursion-guard-protocol.md, fronesis-destilacion.md, output-taxonomy.md | 8.682 / 8.586 |
| q22 | es | matches | 9 / 3 | 2 | — | slm-training-pipeline.md | ai-governance.md, slm-training-pipeline.md, savia-ethical-principles.md | 9.695 / 5.918 |
| q23 | es | matches | 6 / 2 | 1 | — | pm-config.md | pm-config.md, coverage-scripts.md, skill-catalog-discipline.md, bus-factor-protocol.md, changed-line-coverage.md | 4.948 / 7.548 |
| q24 | es | matches | 7 / 3 | — | — | test-evidence-criteria.md | sdlc-gates.md, slm-training-pipeline.md, gate-result-contract.md, loop-run-log-schema.md, rag-embedding-policy.md | 12.094 / 4.87 |
| q25 | es | matches | 6 / 2 | 4 | — | autonomous-safety.md, savia-ethical-principles.md | savia-foundational-principles.md, knowledge-graph.md, document-cycle-stop.md, savia-ethical-principles.md, loop-phasing.md | 13.586 / 6.071 |
| q26 | es | matches | 8 / 3 | — | — | mcp-catalog-policy.md, mcp-security.md | agent-catalog-schema.md, decisions/adr-002-ruta-evolutiva-harness-conformance-lab.md, se-253-dispatcher-design.md, opencode-savia-bridge.md, INDEX.md | 7.935 / 7.618 |
| q27 | es | matches | 8 / 3 | — | — | test-evidence-criteria.md, checker-fail-closed.md | radical-honesty-enforcement.md, INDEX.md | 7.653 / 8.79 |
| q28 | es | matches | 10 / 4 | 4 | — | skill-template-protocol.md, skill-catalog-discipline.md | tool-discovery.md, savia-dual.md, loop-phasing.md, skill-template-protocol.md, savia-ethical-principles.md | 27.081 / 18.829 |
| q29 | es | matches | 9 / 3 | — | — | savia-foundational-principles.md, query-library-protocol.md | skill-families-registry.md, digest-traceability.md, professional-domain-disclaimer.md | 15.423 / 2.968 |
| q30 | es | matches | 8 / 3 | — | — | data-sovereignty.md, pii-sanitization.md | org-intelligence-protocol.md, context-health.md, savia-ethical-principles.md | 20.923 / 19.66 |
| q31 | es | matches | 9 / 3 | 2 | — | opencode-savia-bridge.md, hook-event-equivalence.md | savia-shield-opencode.md, opencode-savia-bridge.md, cross-frontend-coverage.md, skill-antipatterns.md, hook-multihandler-migration.md | 19.46 / 12.577 |
| q32 | es | matches | 8 / 3 | — | — | portfolio-as-graph.md, team-structure.md | skill-trigger-map.md, INDEX.md | 23.216 / 15.123 |
| x01 | en | matches | 7 / 3 | 1 | — | enterprise-licensing-policy.md | enterprise-licensing-policy.md | 9.73 / 4.745 |
| x02 | en | nothing_relevant | 7 / 3 | — | — | enterprise-licensing-policy.md | none | 2.429 / 5.096 |
| x03 | en | matches | 4 / 2 | 1 | — | enterprise-licensing-policy.md | enterprise-licensing-policy.md | 3.628 / 4.374 |
| x04 | en | matches | 7 / 3 | 1 | — | enterprise-licensing-policy.md | enterprise-licensing-policy.md, skill-catalog-discipline.md, agent-memory-protocol.md, provider-agnostic-env.md | 11.508 / 3.68 |
| x05 | en | matches | 5 / 2 | 1 | — | enterprise-licensing-policy.md | enterprise-licensing-policy.md, reconciliation-decision-tree.md, enterprise-compliance-evidence.md, critical-rules-extended.md, INDEX.md | 5.864 / 4.96 |
| x06 | en | matches | 4 / 2 | — | — | execution-containment.md | agent-memory-isolation.md, autonomous-safety-reference.md, savia-enterprise/agent-jwt-mint.md, agent-handoff-protocol.md, output-taxonomy.md | 9.044 / 3.374 |
| x07 | en | matches | 7 / 3 | — | — | execution-containment.md | loop-phasing.md, gate-result-contract.md, INDEX.md | 9.998 / 5.389 |
| x08 | en | matches | 8 / 3 | 1 | — | execution-containment.md | execution-containment.md, loop-budget-schema.md, opencode-savia-bridge.md, agent-handoff-protocol.md | 10.59 / 5.573 |
| x09 | en | matches | 6 / 2 | 1 | — | execution-containment.md | execution-containment.md, court-turn-routing.md, code-review-court.md, savia-memory-architecture.md, project-twin-as-code.md | 7.982 / 5.099 |
| x10 | en | matches | 5 / 2 | 1 | — | execution-containment.md | execution-containment.md, loop-phasing.md, parallel-spec-execution.md | 8.464 / 5.212 |
| x11 | en | matches | 8 / 3 | 1 | — | hook-event-equivalence.md | hook-event-equivalence.md, cross-frontend-coverage.md, opencode-savia-bridge.md | 12.232 / 4.551 |
| x12 | en | matches | 5 / 2 | 2 | — | hook-event-equivalence.md | cross-frontend-coverage.md, hook-event-equivalence.md, managed-agents-patterns.md, self-improvement.md, emotional-regulation-extended.md | 6.321 / 4.451 |
| x14 | en | matches | 6 / 2 | 1 | — | execution-containment.md | execution-containment.md, tribunal-execution.md, pipeline-as-code.md, code-review-rules.md, infrastructure-as-code.md | 9.574 / 4.145 |

### Without an answer (12)

| ID | Outcome | Terms / required | E-3 | `search` hits | Documents returned by `find` | ms `find` / `search` |
|---|---|---|---|---|---|---|
| q33 | nothing_relevant | 8 / 3 | pass | 0 | none | 3.642 / 13.724 |
| q34 | matches | 8 / 3 | fail | 0 | context-placement-confirmation.md, pii-sanitization.md, INDEX.md | 15.294 / 14.193 |
| q35 | nothing_relevant | 7 / 3 | pass | 0 | none | 2.081 / 3.192 |
| q36 | nothing_relevant | 5 / 2 | pass | 0 | none | 1.347 / 3.273 |
| q37 | matches | 6 / 2 | fail | 0 | zeroclaw-sensory-protocol.md, context-placement-confirmation.md | 5.191 / 6.082 |
| q38 | matches | 7 / 3 | fail | 0 | messaging-subject-safety.md, context-interview-config.md, security-scanners.md, research-stack.md, savia-ethical-principles.md | 10.914 / 6.532 |
| q39 | nothing_relevant | 5 / 2 | pass | 0 | none | 0.892 / 3.108 |
| q40 | matches | 5 / 2 | fail | 0 | data-sovereignty.md, provider-agnostic-tech-debt.md, decisions/adr-003-installer-ui-technology.md, readme-update.md, cross-frontend-coverage.md | 4.65 / 5.037 |
| x15 | matches | 9 / 3 | fail | 0 | community-protocol.md, context-placement-confirmation.md, savia-ethical-principles.md, savia-enterprise/agent-jwt-mint.md, decisions/adr-002-ruta-evolutiva-harness-conformance-lab.md | 13.213 / 9.673 |
| x16 | matches | 6 / 2 | fail | 0 | context-interview-config.md, zeroclaw-meeting-protocol.md, client-profile-config.md, digest-traceability.md, codegraph-confidentiality.md | 5.4 / 8.637 |
| x17 | matches | 6 / 2 | fail | 0 | agent-policies.md, prompt-caching.md, eval-policy.md, file-output-summary.md, rbac-model.md | 5.908 / 6.042 |
| x18 | matches | 7 / 3 | fail | 0 | external-contract-testing.md, rag-embedding-policy.md, bounded-concurrency.md, diagram-config.md, opencode-savia-bridge.md | 8.682 / 6.889 |

## Call time and load

Recorded, with no threshold, on Node.js 22.23.2, in-process calls to the store:

| Operation | Calls | Median | 95th percentile | Maximum |
|---|---|---|---|---|
| `find` | 57 | 8.5 ms | 23.2 ms | 27.1 ms |
| `search` | 57 | 5.6 ms | 15.1 ms | 19.7 ms |

Loading the 4002 records from one process took 36 s.

## Repeat it

With a Savia checkout that holds the corpus commit, on a revision of this repository whose `src/` is the frozen one:

```sh
node --experimental-strip-types scripts/sc009_exam.ts --corpus-repo <savia checkout> --out <new results file>
python3 scripts/sc009_exam_check.py tests/fixtures/sc009-exam-questions.jsonl <new results file>
```

The script refuses to run if `src/` or the question file differ. The raw answers of this run are in [`sc009-exam-results.json`](../../tests/fixtures/sc009-exam-results.json). Repeating it reproduces the measurement; it cannot accept a changed implementation.

## Limits

- The calls go to the store, without the MCP server: no work cap or deadline applied. The default cap (100 000 records) is above this corpus, and the slowest call is far under the default deadline (5 s).
- The corpus includes subfolders of the two directories; the narrower reading (333 documents) was not run.
- The sample is small and has near-duplicate questions (see the preregistration observations): one question moves E-3 by 8 points and E-5 English by 8.
- "Accepted document" is judged by file: a hit from any section of it counts, whether or not that section answers.
- The question sets and the accepted documents were not reviewed again after the run.
- Times come from one machine and one pass.
