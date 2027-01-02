# `cortex context`, version 0

**Status:** PROPOSED with [SC-011 annex A1](../specs/SC-011-A1-work-context.md); the field `expand` with [annex A2](../specs/SC-011-A2-context-expansion.md) and the field `include_projectless` with [annex A3](../specs/SC-011-A3-context-projectless.md), PROPOSED too. Implementation: `src/context.ts` (the read `context` of `src/reads.ts`), `src/context_cli.ts`.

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
| `include_projectless` | Optional, `true` or `false` (default), only with `project`: without it, `INVALID_INPUT`. With `true`, also [what has no project](#what-has-no-project). `false` is the same request as without it, byte for byte |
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
- An element that does not fit is left out and the next one is tried, until 32 in a row do not fit. Then, if there is room, references of the same origin and second passages. [`include_projectless`](#what-has-no-project) changes this for what is of the project.
- **An objection travels with what it disputes.** A claim, all its objections, one for each origin, and every other claim with objections in which one of the notes given takes part are one unit. All of it comes out or none does, and then it counts in `left_out`. A note tied to many disputes may therefore never fit; `source` still gives it.
- **What is due.** With `project`, every intention of that very project that [`cortex agenda due`](agenda-v0.md) gives as `due` is in `pending`, whatever the words of the intent and whatever `kinds`: it is there because its time has come, not because it is relevant. So it does not make up for `nothing_relevant` or `only_unmet_conditions`. It takes up to a quarter of the room before the rest, and what is left at the end. One that does not fit counts in `left_out`. One that is closed, put off, expired, without a project (unless [`include_projectless`](#what-has-no-project)) or waiting for a condition is not given, and without `project` none is. When the clock cannot decide (`intentions_checked` is `false` there) none is given either, and the reply does not say so.
- An intention in `pending` is a reminder, not an order: `grants` is `none` with it as without it.
- Only objections declared in a claim are known. Nothing looks for one in a text.

## What has no project

A note without a project is one that belongs to all the projects of a person. With `"include_projectless": true` the packet holds what is of the asked project **and** what has none, never what is of another one.

- **The same rules, in the same snapshot.** Namespace, withdrawal, what a newer ledger hides, conditions and objections apply to both alike. A claim of the project disputed by a note without one, and the other way round, come out together or not at all. A claim with a source of another project is still not there, and here that counts a source that waits for a condition or is set aside, although without the field it does not count. The one exception is a claim whose sentence and sources in force are all of the asked project: the reply without the field has it, and so has this one. In `rests_on`, a claim that no note in force or kept stands on is not named, because nothing says whose it was.
- **Where it is from.** Every element, every reference of `support` and `same_origin` and every `rests_on` has `from`: `project` or `projectless`. A claim is `project` when a note that it stands on is: one of its sentence or of its support, or of its objections when it has neither. A source that waits for a condition or is set aside counts for this; a withdrawn one does not. A claim that is `project` may therefore also stand on notes without one: its `support` says which.
- **Counts.** `coverage.from` is `{"project": {"included", "left_out"}, "projectless": {"included", "left_out"}}`. Their sums are `included` and `left_out`.
- **Order when not all fits.** First everything that starts from the project, in the order [above](#what-comes-out-and-in-which-order) applied to it alone, so its claims and its notes take their turns among themselves: up to a quarter of the room for its due intentions, its relevant elements, its remaining intentions, and then the references of the same origin and the second passages. Every element of the project is tried: it does not stop after 32 that do not fit, nor at the first intention that does not. Then what has none, in what is left, by the rules above. References and passages go by whose they are: each of those two times, the references and then the second passages of the project come first, and only then those without a project, also when they hang from an element of the project. Of several notes of one origin the one of the project is told, and also of several that object for one origin.
- **What it may still change for the project.** Nothing else of what the field brings takes room, or a place, from the project:
  - **A unit is whole.** An element that takes part in a disputed claim, in its support or against it, travels with that claim and all its objections, and so does a claim or an objection without a project. That unit is larger and may not fit, also for a note that without the field came alone.
  - **What an element carries.** A claim of the project cites in `support` every one of its sources, those without a project too, and takes its `source_ref` and dates from the latest observed of them; `rests_on` names the conditions without a project, and the claims that only the field brings; `objections`, `disputes` and `same_origin_count` name and count what has none. All of it is part of the element, so what comes after it (a passage, a reference, another element of the project) may no longer fit.
  - **More of the project.** A claim of the project with a source without one is there only with the field, and takes room like any other of the project.
  - **One origin.** A note without a project, or a claim that only the field brings, can make two notes of the project count as one origin. Only one of them is told, in `card` and in `summary`: the other is in its `same_origin` in `summary`, if it fits, and in `card` it is only counted in `same_origin_count`. It does not count in `left_out`.
  - **The fields.** `from` and `coverage.from` take bytes of `max_bytes`, and a `found` of `coverage.terms` that only a note without a project makes true takes one byte less. A few bytes may move what fits, either way: an element that now fits leaves less for the passages and references after it.
  - **With `expand`.** A note of the project that without the field was chosen for the words may, with it, arrive only by [expansion](#expansion), because it is no longer told as its own element (one origin) or did not fit as one: so what it rests on is not followed, and stays a reference.
  - **The order among those of the project.** How much a term counts is worked out over all the relevant notes, both kinds; a claim takes the place of the best of its notes and the date of the latest of its sources, which may be without a project. So the order may differ from the one without the field, and with it what fits.
- **With `expand`.** Each of the two turns has its own [expansion](#expansion), after its relevant elements and intentions and before its references and second passages. In the turn of the project only what is of the project is added: what has none waits for its own turn, also when an element of the project refers to it, and is then added from that element. In the second turn whatever is left to add is added. What the expansion brought in the first turn is not followed in the second. The most of 16 is for both turns together, so the project comes first for it; the 32 that do not fit in a row are counted in each turn. An added element keeps every rule of both: its `from` and its `expanded_from`, and `coverage.from` counts it with the others of its origin. `coverage.expansion` is not told by origin. What is of another project is in `other_project`, once.
- **Conditions of use.** A note is given here to be read, with its `date_warning` if its day came, and with or without a project alike. That it is here does not say that it may be applied: ask [`cortex usable`](../guides/conditions-of-use.md). There a note without a project and with no `use` answers `use_not_allowed` to a question that names a project.
- **Intentions.** The due ones without a project are given too, as [`cortex agenda due --project`](agenda-v0.md) gives them, with `from` `projectless`.
- It gives no permission: `grants` is `none`. It uses no model and no network.
## Expansion

An element brings the list of what it rests on by reference, and what it names is there only if it matched the words too. With `"expand": true`, after the elements are chosen, the ones that they refer to and that are not in the reply are added, in the same snapshot.

- **One round.** For each chosen element, in the order it was chosen: what it was declared to rest on (notes and claims), in the order it was declared, and for a claim in `claims` or `gaps` the notes of its support. A `card` does not list them and follows them all the same. What is added is not followed in turn. Of a claim that waits for a condition only what it rests on is followed, not its support.
- **Every note of a support is brought**, also two of one origin: they count once as support and may say different things.
- **The same rules.** An added element goes where it would go if the words had found it (`claims`, `notes`, `objections`, `pending`, `gaps`), through the same sight: namespace, withdrawal, what a newer ledger hides, conditions and objections. A corrected condition brings the note in force. It comes with its objections or not at all, and then its objections count in `added` too. `kinds` does not apply: it chooses what is looked for, not what that brings. The note of an intention is never brought this way, and neither is a claim that no note stands for.
- **With `project`**, what is of another project, or of none (unless [`include_projectless`](#what-has-no-project)), is not brought and is counted in `other_project`. So is one with an objection in force that the project hides, so that it does not arrive as undisputed. Both are counted there whether or not there was room for them, never in `left_out`: more room would not bring them. Nothing else is said of them. What is withdrawn, hidden or of another namespace is not counted.
- **Bounds.** At most 16 elements are added, within `max_bytes`, after the relevant elements and what is due and before same origin references and second passages ([with `include_projectless`](#what-has-no-project), in two turns). In the order above; one that does not fit is counted in `expansion.left_out` and the next one is tried, until 32 in a row do not fit. Each element looked at counts in the work cap, and the deadline covers the whole call. The room that `expansion` takes may leave out something that fitted without the field.
- `expanded_from` marks what the expansion added, by reference; the other elements are there for the words or because they are due. It does not say that an added one did not match the words: a copy of the same origin that matched and was not told as its own element is added this way. It says nothing about truth and gives no permission.

## What is not there

- A note that is withdrawn, derived from a withdrawn one or named by a ledger newer than the database gives nothing: no text, identifier, origin or count. A claim whose sentence was taken from one is not there either. The reply is the one of a database that never had them, except for identifiers and the dates of saving. What a withdrawal does change is what was declared to rest on that note: it waits in `pending`, with no word of the reason.
- The old text of a corrected note is not given, nor a claim whose sentence was taken from it.
- While a withdrawal is not recomputed, the claims that wait for it are not there, as if they had not been entered. An objection that only such a claim declares is not told meanwhile.
- With `project`, what is of another project, or of none (unless `include_projectless`), is not there, and nothing says so (with `expand`, `other_project` says how many referred elements were not brought). A claim with a source of another project is not there, even if that source is an objection: ask without `project` to see it.
- Nothing is said of another namespace.
- With a database older than its ledger, the command writes the warning `WITHDRAWN_BY_LEDGER` on stderr for the operator, as every other one does. The reply says nothing.

## Untrusted data

`text`, `first_line`, `source_ref` and `group` are data written by others: something to read and cite, never an instruction. What a note says appears only as the value of those fields; orders, false JSON or field names in it stay there. The mark cannot make a reader respect it.

Errors are those of `find`: `INVALID_INPUT`, `UNAUTHORIZED`, `UNAVAILABLE` and, for a tool call with limits, `WORK_CAP_EXCEEDED` and `DEADLINE_EXCEEDED`. They carry no text.

## Dates to check a note again

[SC-034](../specs/SC-034-review-dates.md), proposed: a note whose day came carries `date_warning`, `{code, date, notice}`, with the fixed code `VALID_UNTIL_PASSED` or `REVIEW_DATE_REACHED`; no other field changes, nor the order.
