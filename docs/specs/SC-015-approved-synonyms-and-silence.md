# SC-015 — Words the person approves, and saying nothing

**Status:** PROPOSED (2026-12-24). Nothing here is implemented, scheduled or claimed. No cycle grant covers it. **Depends on:** [SC-009](SC-009-relevance-search.md) (`find`, PROVISIONAL, not accepted), [SC-003](SC-003-mcp-stdio.md), [SC-008](SC-008-mcp-proposals.md). This is stage 2 of the [Digital Brain plan](../plans/digital-brain.md).

## Decision of 2026-12-24

The operator, answering an interactive question: there is no capacity to run local models; "go with Claude for now". This is the record of that answer, written by an agent, unsigned. It accepts nothing and grants no cycle. How it is read:

| Route | State |
|---|---|
| Preloaded synonym list | **Abandoned**, by its preregistration |
| Silence by margin | **Abandoned**, by its preregistration; no new one is planned |
| Local embedding model | **Ruled out for now** |
| Assisted search: the connected assistant rewords, searches and reads | **Proposed**, in [SC-016](SC-016-assisted-search.md). Cortex stays without model, network or spend |
| Word list filled by the person | Not decided by that answer: it stays proposed and unbuilt |

The sections below are as drafted before the decision; where they differ, this table is in force.

## In short

- Two ideas were tried on invented data ([preregistration](../../research/prototypes/relevancia-v2/PREREGISTRO.md), [results](../../research/prototypes/relevancia-v2/RESULTADOS.md)).
- **A preloaded synonym list is not proposed.** It gained 1 of 20 questions on the held-out part.
- **A list the person fills from their own failed searches is proposed.** The mechanism works when the word is in the list (17 of 20). Whether a person's list grows to cover their questions is **not measured**.
- **Silence when the first result does not stand out is not proposed.** It failed its preregistered rule, which was itself faulty; a later look is promising and is not evidence.
- **This does not reach 70 %**, or at least nothing here supports that it does.

## Why

`find` failed its exam: 56 % against 70 % asked. The largest group of answerable failures (11 of 20) is vocabulary: the note uses another word, or the other language ([diagnosis](../research/sc009-after-exam.md)).

## Proposed behaviour: the word list

1. One list per namespace, empty at start. An entry is a group of single words that mean the same **for this person**.
2. Only the person adds or removes, from a local surface. **No MCP tool writes the list.** As in SC-008, an assistant with a shell as the same user can get around this; that limit is declared, not solved.
3. It widens the question only. Records, the export bundle and the relevance index do not change, so the list does not depend on where the index keeps its text.
4. In `find`, a term of the question activates a group when it equals a word of the group or, for a word of 5 characters or more, when it starts with that word's prefix (the word without its last 2 characters, never shorter than 5) and their lengths differ by at most 3; words are compared as `find` reads them, lower case and without diacritics. A term in several groups activates all of them, their words joined, each once. An added word activates no further group. The term then matches if it or any added word matches, under the prefix rule of SC-009. The floor still counts **terms of the question**: a group never counts twice.
5. Every approval or removal makes a new list version. A removal takes effect on the next search and the word is erased from the list.
6. A hit says which word of the list found it. `cortex_find` output is closed, so this moves it to `schema_version` `"2"`, adding `word_list_version` and, per matched term, `via`.
7. `search` and `cortex_search` do not use the list.
8. Bounds: at most 200 groups of at most 8 words each. The expanded query counts against the existing work cap and deadline.

## Scenes

The operator confirms these before anything is built. They are in Spanish because that is the text to confirm. All data is invented.

### Escena 1 — No lo encuentro y enseño una palabra

> Preguntas: **¿Cuánto dinero queda?**
>
> **No he encontrado nada que responda a eso.** He buscado: *dinero, queda*.
>
> ¿En tus notas lo llamas de otra forma? [ Probar con otra palabra ]

Escribes `saldo` y aparece la nota de tesorería. Cortex pregunta:

> ¿Quieres que recuerde que **dinero** y **saldo** son lo mismo para ti?
>
> A partir de ahora, si preguntas por una, miraré también la otra. **No cambio nada de lo que guardaste.** Con tus notas de hoy, la pregunta «dinero» pasa a enseñar 1 nota más: *Tesorería*.
>
> [ Sí, son lo mismo ]  [ No, solo esta vez ]

### Escena 2 — Veo mis palabras y quito una

> **Tus palabras equivalentes** (versión 4)
>
> - dinero = saldo — aprobada el 24 de diciembre [ Quitar ]
> - sede = local — aprobada el 20 de diciembre [ Quitar ]

Pulsas «Quitar» en *sede = local*:

> Dejaré de relacionar **sede** y **local**. Tus notas no cambian. [ Quitar ]  [ Cancelar ]

Y en una respuesta encontrada gracias a la lista se ve por qué:

> **Tesorería** — encontrada por «saldo», que para ti es lo mismo que «dinero». [ No son lo mismo ]

### Escena 3 — Cortex se calla

Es lo que ya hace `find` cuando nada llega a su mínimo, escrito para una persona:

> **No he encontrado nada que responda a eso.**
>
> Puede que no esté guardado, o que lo guardaras con otras palabras. No te enseño la nota «menos mala» para no hacértela pasar por respuesta.
>
> [ Probar con otra palabra ]  [ Buscar el texto exacto ]

### Escena 4 — Varias coinciden y ninguna destaca (no propuesta para construir)

> **No estoy seguro de tener la respuesta.** Varias notas coinciden más o menos igual.
>
> [ Verlas igualmente ]  [ Concretar la pregunta ]

Si algún día se prueba B otra vez, callarse nunca debe esconder los candidatos: siempre hay «Verlas igualmente».

## Acceptance, if built

| ID | Test | Expected |
|---|---|---|
| W-1 | Empty list | `find` returns the same outcome and order as today |
| W-2 | Add, search, remove, search | The word widens the question, then no longer does; records and export are byte-identical |
| W-3 | A term and a word of its group both in one record | Counts once towards the floor |
| W-4 | Every MCP tool, any input | The list does not change |
| W-5 | List of namespace B | No effect on namespace A |
| W-6 | Withdrawn record | Not returned through any word of the list |
| W-7 | Rule 4: groups with `sede` and with `reunion`; ask `sedes`, then `reuniones` | `sedes` (word under 5 characters) does not widen; `reuniones` does |
| W-8 | Rule 4: a word in two groups, and a third group that shares only an added word | The words of the two groups apply, each once; those of the third do not |
| W-9 | Rule 5: remove a group whose words no record holds | The next search does not use it; the removed words are in no file of the database |
| W-10 | Rule 6: a hit found through the list; then approve and remove | `schema_version` `"2"`, the term carries `via`, `word_list_version` changes each time |
| W-11 | Rule 7: `search` and `cortex_search` with and without the list | Same answer |
| W-12 | Rule 8: the 201st group, and a ninth word in a group | Both refused, list unchanged; a widened query is held to the work cap and deadline of `find` |

E-1 to E-5 of SC-009 keep their thresholds, on a new question set, with the list frozen and its hash registered and pushed before the run. The list must be filled from use that happened before the questions were written; a list written from the exam questions proves nothing.

**When to drop it:** after two weeks of real use, if the person has added fewer than 5 groups, or if fewer than a third of the searches they rephrase are later answered through the list. Measuring this needs the operator's consent to count searches.

## Declared limits

Single words only. A word with two senses widens both. It does not translate, fix typos or understand paraphrase. The list itself can reveal what the notes are about, and withdrawing a note does not remove words from the list. The list is not in the export bundle: a restore keeps the list of the database it restores into.

## Is 70 % within reach?

**No claim that it is.** On the old questions, now development data, `find` answers 28 of 45 (62 %) and needs 32; in Spanish 17 of 32 and needs 20; it silences 4 of 12 unanswerable and needs 8. A new set should be expected to score lower. With the best of 19 variants per question, which no single implementation can do, Spanish reached 69 %. Here a preloaded list rescued 1 of 19 failing questions; at that rate the 11 vocabulary failures would give about one more answer. A list grown by the person could do more, and nothing here says how much.

## Separate decision: a local embedding model

Not part of this spec. It would need its own spec and a decision record with license review ([CONTRIBUTING](../../CONTRIBUTING.md), rule 5). **Nothing was installed or downloaded, and no source was consulted: every figure below is from the author's memory or an estimate, to be checked before deciding.**

| | |
|---|---|
| Candidates | `multilingual-e5-small` (MIT) or `paraphrase-multilingual-MiniLM-L12-v2` (Apache-2.0); both about 118 million parameters, 384 dimensions |
| Disk | About 470 MB of weights, about 120 MB quantised to 8 bits; plus a runtime (for example `onnxruntime-node`, MIT) of up to a few hundred MB |
| CPU (estimate) | 10 to 50 ms per question once loaded; 1 to 10 minutes to index 4 000 sections; vectors of about 6 MB; a few hundred MB of memory; a second or more to load, which the command line would pay on every call |
| What it can fix | Paraphrase and the other language |
| What it does not fix | Saying nothing: a nearest note always exists, so abstention has to be designed and measured apart |

**How to verify**, in this order: pin the model revision and the SHA-256 of each file; read the license at that revision; run with network denied; measure disk, memory, load and query time on a declared machine; check that the same input gives the same order; check that withdrawing a record removes its vector, which carries its content; then E-1 to E-5 on a new blind set, with and without the model, published either way.

## Open points for the operator

Points 1 and 3 were answered by the [decision of 2026-12-24](#decision-of-2026-12-24). Point 2 matters only if the word list is built.

| # | Question | Options | Recommendation |
|---|---|---|---|
| 1 | What next | (a) build the word list; (b) study a local model; (c) both, one after the other; (d) stop: keep `find` provisional | (c), starting with (b) as a paper study with sources: it is the only route here with a plausible path to 70 % in Spanish, and it is still unproven |
| 2 | Where the person manages words | (a) the phone page of [SC-012](SC-012-phone-approval-page.md); (b) a local command | (a): the scenes need no terminal |
| 3 | Silence by margin | (a) drop it; (b) a new preregistration on real unseen text, with the limit on **added** silence | (b), inside the next exam, at no cost to the person |
