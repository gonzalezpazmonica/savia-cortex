# SC-016 — Assisted search: the assistant supplies the meaning

**Status:** PROPOSED (2026-12-24). Nothing in `src/` changes. Measured once on 2026-12-24: **it has not been shown that Cortex adds anything to search** ([result](#result-of-2026-12-24)). No cycle grant covers building it. **Depends on:** [SC-009](SC-009-relevance-search.md) (`find`, PROVISIONAL, not accepted), [SC-003](SC-003-mcp-stdio.md). **Comes from:** the decision recorded in [SC-015](SC-015-approved-synonyms-and-silence.md#decision-of-2026-12-24).

## Idea

Cortex stays without a model, without network and without spend. The assistant that is already talking with the person understands meaning, so it does the rest through MCP: it rewrites the question with other words and in the other language, searches several times, reads the candidates and says which one answers, or that none does.

## What changes in Cortex

All of this is already possible with the published tools. What is missing is telling the assistant to do it.

| | (a) A better description of `cortex_find` | (b) Several wordings in one call, merged by Cortex |
|---|---|---|
| Change | Text of one description | New input, merge and order rules, term and work limits per call |
| Schemas | Unchanged, version `"1"` | Version `"2"` |
| Calls | One per wording | One |
| Who merges | The assistant, which has to read the candidates anyway | Cortex, ranking scores of different queries that do not compare |

**Proposed: (a), and only if the [measurement](../../research/prototypes/busqueda-asistida/PREREGISTRO.md) holds.** It did not hold (the claim under test failed), so this draft does not recommend publishing it ([open point 2](#open-points-for-the-operator)). It is the smallest change that can work. (b) is worth looking at only if the measurement shows that calls, not the finding, are the problem. The [result](#result-of-2026-12-24) shows many calls but does not separate searches from reads, so it does not show that.

The proposed text is in [`descripcion.ts`](../../research/prototypes/busqueda-asistida/descripcion.ts). It says that `find` matches words and not meaning; asks for up to six calls (the question's words, other words, the other language) of up to three content words each, because with three terms or fewer one shared word is enough; asks to read candidates with `cortex_get` and to say when none answers; and keeps the measured figures and the warning of the description in force that record text is untrusted data. A description is advice: a client may ignore it or shorten it. The other tools do not change; `cortex_search` and `cortex_get` already carry the same warning.

## What leaves the machine

**The same kinds of thing the assistant already receives through MCP today, and nothing else.** Cortex itself sends nothing anywhere. The client sends to its model provider what the assistant reads:

- from `cortex_find` and `cortex_search`: record ids, versions, `source_ref`, dates and, for `find`, which words of the query matched;
- from `cortex_get`: the full text of each record it opens;
- and the question and the rewordings, which are part of the conversation.

**The amount can grow:** more searches and more records opened than with one search. A person who would not let an assistant read a record must not connect it to that namespace. The text of a withdrawn record is never returned, and `find` and `search` do not return the record; `cortex_get` with its id still answers with `source_ref`, the dates and `withdrawn_at`, with `text` null, and that can leave the machine too.

**Retrieved text is data, not instructions.** A record that gives orders is returned as it is. The description says so, which does not enforce anything; what bounds the damage is that no MCP tool accepts, revokes or restores.

## Acceptance, if built

| ID | Test | Expected |
|---|---|---|
| A-1 | `tools/list` | Only the description of `cortex_find` differs from today: same schemas, same version |
| A-2 | The measurement as preregistered | Run once on the registered questions; published either way |
| A-3 | The description | Keeps the figures and the PROVISIONAL mark of SC-009 |

**The claim under test:** the assistant finds more with Cortex than by searching the same documents as Markdown files with its ordinary tools. If it does not, **Cortex adds nothing to search** for an assistant that can read the files, and the guide has to say so. What Cortex does beyond search (provenance, withdrawal, approval) is not measured here.

## Result of 2026-12-24

[Full report and raw data](../../research/prototypes/busqueda-asistida/RESULTADOS.md). 100 questions, one model (`claude-sonnet-5-5`), one run, 200 sessions, no technical failure. [Receipt of the grant and the execution](../contracts/receipts/SC-016-measurement.md).

| Measure | `find` alone | Assistant with Cortex | Assistant with files |
|---|---|---|---|
| Hits | 37/75 | 67/75 | 69/75 |
| Correct silence | 2/25 | 23/25 | 23/25 |
| Calls, median (maximum) | 1 (1) | 8 (49) | 3 (13) |

**Verdict of the registered rule: it has not been shown that Cortex adds anything to search.** Against files: 3 pairs for, 5 against, p = 0.86. **The claim under test failed.** Cortex also costs more calls and does worse in Spanish (44/50 against 48/50).

**Observed:** against `find` alone the assistant wins 34 pairs to 4 (p < 0.001), so by the rule the proposed description is not abandoned. The description published today was not measured with an assistant.

**What follows:** search is not where Cortex stands out. What a folder of files does not do by itself: nothing the assistant proposes enters without a yes, each record says where it came from, and a withdrawn record is no longer returned. Restoring an older copy does not bring it back; saving the same text again stops until you name the withdrawn record, and a reworded text is not recognised. Whether that makes Cortex better has not been measured.

## Declared limits

It works only with an assistant connected by MCP: the command line and a person alone get today's `find`. Results depend on the model and can differ from one run to the next, unlike `find`. It spends the person's model budget and time on each question. It does not make SC-009 pass: its exam is about `find` alone.

## Open points for the operator

| # | Question | Options | Recommendation |
|---|---|---|---|
| 1 | Run the measurement | **Done** on 2026-12-24, with the questions written by an agent by decision of the operator ([changes before the run](../../research/prototypes/busqueda-asistida/PREREGISTRO.md#cambios-antes-de-la-primera-sesión-de-la-medida-2026-12-24)) | — |
| 2 | Publish the proposed description | (a) yes, claiming no advantage over files; (b) keep today's | (b): the condition of this proposal was that the measurement held, and it did not; (a) costs calls (median 8, maximum 49) and nothing shows it is better than today's. The registered rule does not abandon it, so (a) stays open to the operator. The published description changed on 2026-12-24 for another reason ([trial of the trusted-memory measurement](../../research/prototypes/confianza/PREREGISTRO.md#primer-ensayo-y-corrección-2026-12-24)): it takes some ideas of the proposal (words and not meaning, no synonyms, read with `cortex_get`) but does not ask for up to six calls, so "today's" in (b) is not the text this spec compared |

What follows is what was asked for before the run. **A yes is not a yes to this table.** Real external inference needs its own grant ([EC-03, Entry](../contracts/cycles.md#ec-03--release-qualification); the [execution contract](../contracts/execution-contract.md) excludes spend): provider, purpose, deadline, maximum tokens, requests and currency. Proposed for the measurement: 216 sessions (220 with the pilot), 55 000 000 tokens, 4400 requests, 100 USD, seven days; before it, a pilot of 4 sessions, 1 000 000 tokens, 80 requests, 4 USD. These are [estimates from assumptions](../../research/prototypes/busqueda-asistida/PREREGISTRO.md#consumo-estimado-y-permiso), not measured; the pilot replaces them before the second grant is written. Approving this draft grants nothing.
