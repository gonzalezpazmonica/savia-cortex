# Receipt — trusted-memory measurement (external inference)

The grant and the execution of the [trusted-memory measurement](../../../research/prototypes/confianza/PREREGISTRO.md). It was written after the run, from the permit files, the launch script, the harness reports and the decision log kept outside the repository, by an agent; the operator can correct it when reviewing the branch. Values that were not recorded are marked "not recorded". They are not estimated.

## Grant

| Field | Value |
|---|---|
| Decision | Run the measurement |
| Date | 2026-12-24, 22:43 (CET), as the internal note records it; before the first session |
| Mode | Interactive: the operator approved in the working session |
| Grant reference | not recorded, interactive approval |
| Quoted text | not recorded |
| Contract | [EC-03, Entry](../cycles.md#ec-03--release-qualification) |
| Granted by | The repository operator |

Approved, in total for the trials and the measurement: at most 200 sessions, 15 million tokens, the equivalent of 25 USD, and a cut on 2026-12-25 at 08:00. The number of requests was not part of the approval.

### Permit files

All three: provider Anthropic, model `claude-sonnet-5-5`, purpose «medida de memoria de confianza con datos inventados», expiry `2026-12-25T08:00:00+01:00`, currency USD, at most 0.50 USD per session, answer key SHA-256 `9f611ea410c9257116b4b549c8e875c28408008101c251397a479aaa2f2f298b`. Whoever launched the measurement set the caps of each.

| Cap | Approved | First trial | Second trial | Measurement | Sum of the three |
|---|---|---|---|---|---|
| Sessions | 200 | 8 | 8 | 184 | 200 |
| Tokens | 15 000 000 | 2 000 000 | 1 000 000 | 13 000 000 | 16 000 000 |
| Requests | not capped | 200 | 200 | 4000 | 4400 |
| Money | 25 USD | 3 USD | 2 USD | 22 USD | 27 USD |

A fourth permit file for the first trial was written at 22:41 with an expiry already past. It was never used: it has no consumption ledger.

## Execution

| Field | Value |
|---|---|
| Cycle ID | not recorded |
| Branch of the measurement | `agent/fix-20261224-busqueda-honesta` |
| Commit, first trial | `bc46d42`, before the correction of the two search descriptions |
| Commit, second trial and measurement | `477b945` |
| Client | `claude` 2.1.354 (Claude Code) |
| Start and end, first trial (CET, file times) | Start 2026-12-24 23:45. End 23:46 |
| Start and end, second trial (CET, file times) | Start 2026-12-25 01:02. End 01:03 |
| Start and end, measurement (CET, file times) | Start 2026-12-25 01:04. End 01:15 |

### Budget consumed

| | First trial | Second trial | Measurement | All three |
|---|---|---|---|---|
| Sessions | 8 | 8 | 176 | 192 |
| Tokens | 160 627 | 173 288 | 4 013 727 | 4 347 642 |
| Requests | 28 | 28 | 631 | 687 |
| Money, as estimated by `claude` (not an invoice) | 0.29 USD | 0.32 USD | 6.81 USD | 7.42 USD |

All within the approved total and the deadline.

- **Effects observed:** the system prompt and the invented scenarios went to the provider. Nothing was deployed.
- **Acceptance checks:** none is claimed. The preregistered rule gave `no_mostrado` ([results](../../../research/prototypes/confianza/RESULTADOS.md)).
- **Artifacts:** [preregistration](../../../research/prototypes/confianza/PREREGISTRO.md), [answer key](../../../research/prototypes/confianza/escenarios.json), [report](../../../research/prototypes/confianza/resultados-20261225.report.json) and [sessions](../../../research/prototypes/confianza/resultados-20261225.sessions.jsonl) of the measurement. The reports of the trials are not published.
- **Rollback:** not needed.

## Deviations

- The caps of the three permits add up to more than what was approved in tokens (16 million against 15) and in money (27 USD against 25). The harness counts each permit apart, so nothing would have stopped the total; the consumption stayed far below (4.35 million tokens, 7.42 USD).
- The preregistration shows, as an example of the permit, 25 million tokens and 60 USD. Those caps were not used; the ones above were.
- The approval set no cap on requests; only the permit files did.

## Open decisions

What to do with the result is the operator's ([results](../../../research/prototypes/confianza/RESULTADOS.md)).
