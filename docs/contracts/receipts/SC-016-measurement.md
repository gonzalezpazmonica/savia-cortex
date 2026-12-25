# Receipt — SC-016 measurement (external inference)

The grant and the execution of the [SC-016](../../specs/SC-016-assisted-search.md) measurement. It was written after the run, from the permit files, the harness reports and the decision log kept outside the repository, by an agent; the operator can correct it when reviewing the branch. Values that were not recorded are marked "not recorded". They are not estimated.

## Grant

| Field | Value |
|---|---|
| Decision | Run the measurement |
| Date | 2026-12-24, about 17:55 (CET) |
| Mode | Interactive question to the operator |
| Grant reference | not recorded, interactive answer |
| Contract | [EC-03, Entry](../cycles.md#ec-03--release-qualification) |
| Granted by | The repository operator |

The question, in part, quoted literally, and the answer chosen:

> «Cuesta hasta 220 sesiones cortas de Claude. […] Las preguntas las escribiría Codex, que no ha construido el buscador.» … «¿Lo medimos?»

> «Sí, antes de las 22:30» — described to the operator as: «Tope de 220 sesiones, y se corta a las 22:15 aunque no haya acabado. Solo documentos públicos.»

So the operator approved, before the run: at most 220 sessions, a cut at 22:15, public documents only, and questions written by another provider's agent. Tokens, requests and money were not asked: whoever launched the measurement set those caps in the two permit files, taking the figures [proposed in SC-016](../../specs/SC-016-assisted-search.md#open-points-for-the-operator).

### Ratification, after the run

**The consumption was ratified afterwards, not authorised before.**

| Field | Value |
|---|---|
| Date | 2026-12-24, time not recorded |
| Mode | Interactive question to the operator |
| Shown | 204 sessions with the pilot; about 6.1 million tokens; the equivalent of about 8.6 USD as estimated by `claude`, borne by a subscription |
| Also told | The consumption of writing the questions was not measured |
| Answer | The figures were accepted |
| Quoted text | not recorded |

This does not turn the token, request or money caps into an earlier grant, and it gives no figure for writing the questions. Requests (914) are not among the figures listed as shown.

**From now on, the question that asks for a grant states the consumption cap.**

### Permit files

Both: provider Anthropic, model `claude-sonnet-5-5`, purpose «medida de SC-016 sobre el corpus público», expiry `2026-12-24T22:15:00+01:00`, currency USD, at most 1 USD per session, corpus `8538419c619947798e235ac90d9343aa93c9749e`.

| Cap | Pilot | Measurement |
|---|---|---|
| Sessions | 4 | 216 |
| Tokens | 1 000 000 | 55 000 000 |
| Requests | 80 | 4400 |
| Money | 4 USD | 100 USD |

## Execution

| Field | Value |
|---|---|
| Cycle ID | not recorded |
| Spec revision, branch and commit | `5295d8f` on `agent/spec-20261224-relevancia-v2` |
| Client | `claude` 2.1.354 (Claude Code) |
| Start and end, pilot (CET, file times) | Start 18:00. End 18:01 |
| Start and end, measurement (CET, file times) | Start 18:14. End 18:50 |

### Budget consumed

| | Pilot | Measurement | Both |
|---|---|---|---|
| Sessions | 4 | 200 | 204 |
| Tokens | 104 333 | 6 015 532 | 6 119 865 |
| Requests | 18 | 896 | 914 |
| Money, as estimated by `claude` (not an invoice) | 0.14 USD | 8.41 USD | 8.56 USD |

All within the caps and the deadline.

- **Effects observed:** the system prompt, the questions and what the assistant read of the public corpus went to the provider. Nothing changed in `src/`; nothing was deployed.
- **Acceptance checks:** none is claimed. The preregistered decision rule was applied: [it has not been shown that Cortex adds anything to search](../../../research/prototypes/busqueda-asistida/RESULTADOS.md).
- **Artifacts:** [preregistration](../../../research/prototypes/busqueda-asistida/PREREGISTRO.md), [questions](../../../research/prototypes/busqueda-asistida/preguntas-20261224.jsonl), [report](../../../research/prototypes/busqueda-asistida/resultados-20261224.report.json) and [sessions](../../../research/prototypes/busqueda-asistida/resultados-20261224.sessions.jsonl) of the measurement. The pilot's report is not published.
- **Rollback:** not needed.

## Deviations

- EC-03 asks the grant to record tokens, requests and currency. The grant answer does not; before the run they were in the permit files only. The operator accepted the consumption afterwards (above), which does not cure this.
- SC-016 said the pilot's figures would replace the estimated caps before the second permit was written. They did not: the measurement kept the estimates, far above what it used.
- The questions were written by another provider's agent (Codex, OpenAI) from the public documents, also external inference. The grant question named it, but no cap on tokens, requests or money was set for it, and its consumption is not recorded. It is not in the figures above.

## Open decisions

Whether to publish the proposed description: [SC-016, open point 2](../../specs/SC-016-assisted-search.md#open-points-for-the-operator).
