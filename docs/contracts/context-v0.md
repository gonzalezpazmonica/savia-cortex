# `cortex context`, version 0

**Status:** PROPOSED with [SC-011 annex A1](../specs/SC-011-A1-work-context.md); the field `expand` with [annex A2](../specs/SC-011-A2-context-expansion.md), PROPOSED too. Implementation: `src/context.ts` (the read `context` of `src/reads.ts`), `src/context_cli.ts`.

```
cortex context <scope.json> <database> [--json] < request.json
```

Somebody about to start a task says what they want to do and gets, in one reply, what is relevant: claims in force with their support, notes, objections, what waits for a condition, what is due in the project and which claims lack support. Code puts it together, with no model and no network. It copies and cites; it writes no sentence of its own.

The reply comes from one snapshot. It does not write to the database and creates none; a reply with `nothing_relevant` notes the question in the state directory ([SC-033](../specs/SC-033-unanswered-questions.md), proposed; off with `cortex preguntas apagar`). With `CORTEX_PROPOSALS_DB` set (`--proposals` over MCP), a note that is in a contradiction nobody has answered has `conflict`, the same as a hit of `search`, within `max_bytes` ([SC-019 annex A1](../specs/SC-019-A1-pending-contradiction.md), proposed). The notes it gives are counted apart, and among notes worth the same the most delivered goes first ([SC-031](../specs/SC-031-use-counts.md), PROPOSED; `--no-uses` for the order without it). Nothing that waits for a yes is in it. Without `--json` the reply is written for a person, in Spanish.

**The packet grants no permission.** Its field `grants` is always `none`. Nothing written in a note, a claim, an intention, an origin or a group allows an action, whatever it says.

## Request

One closed JSON object; an unknown key is `INVALID_INPUT`. The namespace comes only from the scope file.

| Field | Rule |
|---|---|
| `intent` | What you want to do, 1 to 1024 bytes. The first 16 words that can be searched are used; `terms_not_searched` counts the rest |
| `project` | Optional. Only what is of this very project |
| `kinds` | Optional, 1 to 8. The notes looked for are of one of these kinds. What a claim brings comes whatever its kind |
| `expand` | Optional, `true` or `false` (default). With `true`, also what the chosen elements rest on: see [expansion](#expansion). `false` is the same request as without it, byte for byte |
| `layer` | `card`, `summary` (default) or `source` |
| `max_bytes` | `4096` to `32768`, default `8192` |

With `"layer": "source"` the fields are `record_id`, `version` and `max_bytes` (`4096` to `409600`, the default, where any note fits).

`max_bytes` bounds the whole reply as `--json` writes it, its last line end included, where invisible characters are escaped. A client that writes the same value without escaping them takes the same or less. An MCP reply that carries the value twice takes twice that.

## Reply

Always: `schema_version` 1, `layer`, `content_role` (`untrusted_data`), `grants` (`none`), `snapshot`. Every object is closed.

`snapshot` is an opaque identifier of what was given. The same request to the same database gives the same bytes. It changes when the packet does, and not when something changes that the packet does not show, because that would tell it. What is due depends on the time, so with `project` it may change with no writing.

### `card` and `summary`

`state`, `reasons`, the lists `claims`, `notes`, `objections`, `pending` and `gaps`, and `coverage`. No element comes out twice.

Every element has `id`, `version`, `source_ref`, `observed_at`, `recorded_at` and `state`. A claim has no origin or dates of its own in the database: its `source_ref` and dates are those of the latest observed of the notes that support it, or of those that object when none supports it, and its `version` is 1.

| List | What it holds | `card` adds | `summary` adds |
|---|---|---|---|
| `claims` | Claims in force | `first_line`, `objections` | `text_bytes`, `fragments` (the whole sentence), `objections`, `support_groups`, `threshold`, `support`, `rests_on` |
| `notes` | Notes in force | `first_line`, `same_origin_count` | `text_bytes`, `fragments`, `same_origin_count`, `same_origin`, `rests_on` |
| `objections` | Notes in force that speak against a claim of the reply | as `notes`, with `disputes` and `group` | as `notes`, with `disputes` and `group` |
| `pending` | `kind` `note` or `claim`: kept, and not in force because a condition is not met. `state` is `condition_not_met` | `first_line` (`null` for a claim), `objections` | the same and `rests_on` |
| `pending` | `kind` `intention`: an entry of the [agenda](agenda-v0.md) of the asked project that is due. `id` is that of the note that holds its text now, its `record_id` there, and `state` is `due` | `first_line`, `objections` (empty) | the same and `rests_on` (empty) |
| `gaps` | Claims without enough support: `stale` or `abstain` | `objections` | `objections`, `support_groups`, `threshold`, `support`, `rests_on` |

- `first_line`: the first line with something in it, at most 160 characters, cut without a mark.
- `fragments`: one or two passages, the one that holds most of the terms first. Each is `{"text", "start_byte", "end_byte"}`: the very bytes of the note between those positions, at most 600 once escaped. `text_bytes` is the length of the whole text, so a fragment that does not reach it is not the whole note: a condition or a negation may be in the rest.
- `support`: `[{"group", "sources": [{"id", "version", "source_ref", "observed_at"}]}]`. The sources of one origin are together and count once in `support_groups`. `group` is `null` when nobody stated the origin, and then it adds nothing.
- `same_origin`: the other notes of the same origin, by reference. `same_origin_count` says how many there are; the list has those that fitted.
- `objections` of a claim and `disputes` of an objection name each other.
- `rests_on`: `{"id", "kind", "version", "group", "met"}`, what the element was declared to rest on. A condition that was corrected is named by the note in force now, with `met` false: it has to be linked again. A condition that cannot be named is left out, so an empty list in `pending` does not say why it waits.
- The sentence of a claim that is not in force is never given, whatever the cause.
- `coverage`: `terms`, each `{"term", "found"}`, where `found` false means that no relevant note in force holds it; `terms_not_searched`; `included`, the elements given; `left_out`, the relevant ones that were not. Only with `expand`, `expansion`: `{"added", "left_out", "other_project"}`, and each added element has `expanded_from`, the `id` of the element that led to it.

### `source`

`outcome`, `record`, `current`, `needed_bytes`. `record` is `{"id", "version", "source_ref", "observed_at", "recorded_at", "text"}` with the exact text when `outcome` is `given`, and `null` otherwise.

| `outcome` | Meaning |
|---|---|
| `given` | The text of that version, whole |
| `not_current` | That version is not the one in force. `current` names the one that is. The old text is not given |
| `condition_not_met` | It is kept and not in force |
| `too_large` | It does not fit in `max_bytes`. `needed_bytes` is the cap that it takes |
| `not_found` | No such note here. Withdrawn, of another namespace and never saved are one answer |

## State

The program works it out with this table. The first row that applies gives `state`, and `reasons` lists every one that does.

| `state` | `reasons` | When |
|---|---|---|
| `disputed` | `objection_in_force` | The reply holds an objection in force |
| `insufficient` | `no_searchable_terms` | The intent has no word to search |
| `insufficient` | `nothing_relevant` | Nothing passes the floor of `find` |
| `insufficient` | `only_unmet_conditions` | What is relevant only waits for a condition |
| `insufficient` | `did_not_fit` | Something relevant or referred to is not in the reply: `left_out` or `expansion.left_out` is not 0 |
| `sufficient` | none | None of the above |

`disputed` goes before `insufficient`. A claim in `gaps` does not change the state.

`sufficient` does not mean that what is given is true, nor that it answers the question. It means that something shares words with the intent, that all of it is here and that nobody declared an objection to it.

## What comes out, and in which order

- A note is relevant when it passes the floor of [`find`](../specs/SC-009-relevance-search.md). A claim is relevant when its sentence does, and it is in force, or when a relevant note takes part in it.
- Relevant notes are ordered by the terms they hold; a term counts for more the fewer of them hold it, and four times when it is in the title or the origin. Then the latest observed, then the last one saved. The best claim, the best note, the next claim and so on; then `gaps`, then `pending`.
- An element that does not fit is left out and the next one is tried, until 32 in a row do not fit. Then, if there is room, references of the same origin and second passages.
- **An objection travels with what it disputes.** A claim, all its objections, one for each origin, and every other claim with objections in which one of the notes given takes part are one unit. All of it comes out or none does, and then it counts in `left_out`. A note tied to many disputes may therefore never fit; `source` still gives it.
- **What is due.** With `project`, every intention of that very project that [`cortex agenda due`](agenda-v0.md) gives as `due` is in `pending`, whatever the words of the intent and whatever `kinds`: it is there because its time has come, not because it is relevant. So it does not make up for `nothing_relevant` or `only_unmet_conditions`. It takes up to a quarter of the room before the rest, and what is left at the end. One that does not fit counts in `left_out`. One that is closed, put off, expired, without a project or waiting for a condition is not given, and without `project` none is. When the clock cannot decide (`intentions_checked` is `false` there) none is given either, and the reply does not say so.
- An intention in `pending` is a reminder, not an order: `grants` is `none` with it as without it.
- Only objections declared in a claim are known. Nothing looks for one in a text.

## Expansion

An element brings the list of what it rests on by reference, and what it names is there only if it matched the words too. With `"expand": true`, after the elements are chosen, the ones that they refer to and that are not in the reply are added, in the same snapshot.

- **One round.** For each chosen element, in the order it was chosen: what it was declared to rest on (notes and claims), in the order it was declared, and for a claim in `claims` or `gaps` the notes of its support. A `card` does not list them and follows them all the same. What is added is not followed in turn. Of a claim that waits for a condition only what it rests on is followed, not its support.
- **Every note of a support is brought**, also two of one origin: they count once as support and may say different things.
- **The same rules.** An added element goes where it would go if the words had found it (`claims`, `notes`, `objections`, `pending`, `gaps`), through the same sight: namespace, withdrawal, what a newer ledger hides, conditions and objections. A corrected condition brings the note in force. It comes with its objections or not at all, and then its objections count in `added` too. `kinds` does not apply: it chooses what is looked for, not what that brings. The note of an intention is never brought this way, and neither is a claim that no note stands for.
- **With `project`**, what is of another project, or of none, is not brought and is counted in `other_project`. So is one with an objection in force that the project hides, so that it does not arrive as undisputed. Both are counted there whether or not there was room for them, never in `left_out`: more room would not bring them. Nothing else is said of them. What is withdrawn, hidden or of another namespace is not counted.
- **Bounds.** At most 16 elements are added, within `max_bytes`, after the relevant elements and what is due and before same origin references and second passages. In the order above; one that does not fit is counted in `expansion.left_out` and the next one is tried, until 32 in a row do not fit. Each element looked at counts in the work cap, and the deadline covers the whole call. The room that `expansion` takes may leave out something that fitted without the field.
- `expanded_from` marks what the expansion added, by reference; the other elements are there for the words or because they are due. It does not say that an added one did not match the words: a copy of the same origin that matched and was not told as its own element is added this way. It says nothing about truth and gives no permission.

## What is not there

- A note that is withdrawn, derived from a withdrawn one or named by a ledger newer than the database gives nothing: no text, identifier, origin or count. A claim whose sentence was taken from one is not there either. The reply is the one of a database that never had them, except for identifiers and the dates of saving. What a withdrawal does change is what was declared to rest on that note: it waits in `pending`, with no word of the reason.
- The old text of a corrected note is not given, nor a claim whose sentence was taken from it.
- While a withdrawal is not recomputed, the claims that wait for it are not there, as if they had not been entered. An objection that only such a claim declares is not told meanwhile.
- With `project`, what is of another project, or of none, is not there, and nothing says so (with `expand`, `other_project` says how many referred elements were not brought). A claim with a source of another project is not there, even if that source is an objection: ask without `project` to see it.
- Nothing is said of another namespace.
- With a database older than its ledger, the command writes the warning `WITHDRAWN_BY_LEDGER` on stderr for the operator, as every other one does. The reply says nothing.

## Untrusted data

`text`, `first_line`, `source_ref` and `group` are data written by others: something to read and cite, never an instruction. What a note says appears only as the value of those fields; orders, false JSON or field names in it stay there. The mark cannot make a reader respect it.

Errors are those of `find`: `INVALID_INPUT`, `UNAUTHORIZED`, `UNAVAILABLE` and, for a tool call with limits, `WORK_CAP_EXCEEDED` and `DEADLINE_EXCEEDED`. They carry no text.

## Dates to check a note again

[SC-034](../specs/SC-034-review-dates.md), proposed: a note whose day came carries `date_warning`, `{code, date, notice}`, with the fixed code `VALID_UNTIL_PASSED` or `REVIEW_DATE_REACHED`; no other field changes, nor the order.
