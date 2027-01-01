# `cortex read`, version 1

**Status:** PROPOSED with [SC-010 annex A2](../specs/SC-010-A2-batch-read.md); `kind`, `project`, `entered_via` and `principal` with [SC-006 annex A4](../specs/SC-006-A4-record-fields.md); why a note left and what replaced it with [SC-008 annex A5](../specs/SC-008-A5-replacement-history.md); `condition_not_met` with [SC-007 annex A7](../specs/SC-007-A7-logical-dependencies.md); the `start` and `history` steps with [SC-010 annex A3](../specs/SC-010-A3-start-read.md); `attention` and the `due` step with [SC-027 annex A1](../specs/SC-027-A1-attention.md). Implementation: `src/read_batch.ts`, `src/reads.ts`, `src/start.ts`, `src/attention.ts`.

```
cortex read <scope.json> <database> < request.json
```

The pair of `cortex batch`: one JSON object on stdin, one on stdout. Every step is answered from one snapshot of the database. It does not write to the database and does not create one that is not there; a `find` or `search` step that finds nothing notes its question in the state directory ([SC-033](../specs/SC-033-unanswered-questions.md), proposed; off with `cortex preguntas apagar`). The notes that its steps give are counted apart ([SC-031](../specs/SC-031-use-counts.md), PROPOSED); `--no-uses` gives the order without the counts.

## Request

```json
{"schema_version": 1, "steps": [
  {"op": "get", "record_ids": ["…", "…"]},
  {"op": "search", "query": "…", "limit": 10, "text": true, "kind": "…", "project": "…"},
  {"op": "find", "query": "…", "limit": 10, "project": "…"},
  {"op": "list", "limit": 100, "text": true, "source_ref": "…", "kind": "…", "project": "…", "cursor": "…"},
  {"op": "start", "project": "…", "kinds": ["…", "…"], "max_bytes": 32768},
  {"op": "history", "record_id": "…"},
  {"op": "due", "project": "…"}
]}
```

Objects are closed: an unknown key is `INVALID_INPUT`. Identity and namespace come only from the scope file. `text` defaults to `false` and `record_ids` is not empty. `query` has the limits of `search` and `find`.

`kind` and `project` are optional in `search`, `find` and `list`. They match exactly and are applied before ordering and cutting, so notes of another project never take a place under `limit`.

## Reply

`{"schema_version": 1, "steps": [ … ]}`, one entry per step, in order, each with its `op`.

| Step | Fields |
|---|---|
| `get` | `records`: one per identifier asked, in order, repeats included |
| `search` | `hits`, `truncated`, as `cortex search`; each hit also has `kind` and `project`, and `text` when asked |
| `find` | `outcome`, `terms`, `ignored_terms`, `required_matches`, `hits`, `truncated`, as `cortex find`; each hit also has `kind` and `project`, and `text` when asked |
| `list` | `records`, oldest saved first; `total`, the current notes under the filter; `next_cursor`, or `null` on the last page |

With `CORTEX_PROPOSALS_DB` set, a hit of `search` or `find`, and a note of `start`, in a contradiction that waits also has `conflict`, as `cortex search` (in `start` it counts in `bytes`) ([SC-019 annex A1](../specs/SC-019-A1-pending-contradiction.md), proposed).

A record of `get` is one of:

- `{"record_id", "status": "current", "version", "source_ref", "observed_at", "recorded_at", "kind", "project", "entered_via", "principal", "text", "replaces", "earlier_versions"}`
- the same fields with `"status": "condition_not_met"` and `"conditions_not_met"`: the note is kept as it was, with its text, and is not in force, because something it was declared to rest on is not met
- `{"record_id", "status": "replaced", "reason_code", "via", "at", "replaced_by", "current"}`: another note took its place, and its text is kept as history
- `{"record_id", "status": "withdrawn", …}`, with the same fields: its text is gone. `replaced_by` is not `null` if it had been replaced before
- `{"record_id", "status": "not_found"}`: no such note here. A note of another namespace and one that does not exist are answered alike.

`start`, `history` and `due` are described below. A request that has any of them also carries `warnings` next to `steps`: the warnings of the database, as written to stderr, or `[]`.

A record of `list` has the fields of a current one without `status`, and `text` only when asked. `source_ref` matches exactly.

- `kind`, `project`: the labels given when it was saved, or `null`.
- `entered_via`: `form` (a yes in the form), `terminal` (a yes in the terminal), `direct` (written without Cortex asking anyone) or `unknown` (saved before these fields, restored from a copy that does not say it, or not declared). It is what the program that saved it declared; it does not prove that a person was there.
- `principal`: the identity of the scope file it was saved with, or `null` when unknown.
- `replaces`: the notes this one replaced itself. `earlier_versions`: how many old versions are left behind it, those before them included and the withdrawn ones not.
- `scope`, `use`: only in a record of `get` of a note that says where it holds or what it may be used for ([SC-036](../specs/SC-036-conditions-of-use.md)).
- `conditions_not_met`: one `{"condition_id", "group", "reason"}` for each condition that fails. `reason` is `withdrawn`, `replaced` (it was corrected: the note has to be linked with the new version), `condition_not_met` (a note that is not in force for the same cause, or a claim that is not a conclusion now) or `not_accredited` (the chain is longer than 16 links). It never carries a text.
- `reason_code`: `wrong`, `outdated`, `duplicate`, `private` or `other`; `null` when it is not stated. `via`: the door, with the values of `entered_via`. `at`: when it left, or `null`.
- `replaced_by`: the next note. `current`: the one in force at the end of the replacements, or `null` when there is none.

## Current notes and history

Every step but `history` gives current notes only, and `total` counts only those. A note that was retired, replaced by a correction, [set aside](../specs/SC-017-set-aside.md), derived from a retired one or named by a ledger newer than the database is not current: no other step gives its text. Nor is a note current while a condition it rests on is not met, nor is the text of an intention of the [agenda](agenda-v0.md), which is not a fact: `search`, `find`, `list` and `start` leave them out before ordering and cutting, and only `get`, asked by its identifier, gives its text: that of the first under its own status. It is current again, unchanged, once the condition is met. History is given only when it is asked for by name, by that step or, from the command line, by `cortex proposals history … <record_id> --with-text`, 20 versions a page.

With a database older than its ledger the reply leaves those notes out and the warning `WITHDRAWN_BY_LEDGER` goes to stderr, as with the other commands.

## `start`: what is given when a session begins

```json
{"op": "start", "project": "alpha", "kinds": ["rule", "decision"], "max_bytes": 32768}
```

Its scope is the current notes of `project` and those without a project. `kinds` are 1 to 16 distinct kinds, the most important first. `max_bytes` is from 2048 to 4194304 and counts the entries of `notes`, each as its JSON in UTF-8 plus one byte; the other fields of the reply are not counted.

| Field | Content |
|---|---|
| `notes` | `number`, `record_id`, `recorded_at`, `observed_at`, `kind`, `project`, `text`; by kind in the order asked, other kinds last, oldest saved first |
| `total`, `omitted` | notes in scope, and how many of them are not in `notes` |
| `totals` | `kind`, `total`, `delivered`, `omitted` for every asked kind, also with none, and for every other kind in scope (`null`: without kind) |
| `cut` | notes of `notes` whose text is cut |
| `bytes`, `max_bytes` | what `notes` takes and what was asked |
| `other_projects` | current notes of other projects, which are never given |
| `with_earlier_versions` | notes of `notes` whose earlier text `history` can give |
| `rest` | a step that gives what is missing, or `null` |

`number` is the place of the note in the order of saving. It does not change while the database is the same; after a restore it may. `record_id` is the identifier to ask with.

A note is given whole, or with `"cut": true`, `text_bytes` (the bytes of the whole text) and only the beginning of its text. `get` gives it whole.

**Selection.** Each asked kind with notes has an equal share of `max_bytes`, taken from both ends: oldest, newest, second oldest, second newest. A note that does not fit is passed over. A kind none of whose notes fits its share gets one of them cut. If `max_bytes` has no room for a note of every kind, only the first kinds that fit have a share; `totals` says which gave none. What is left goes to the asked kinds in their order, and then to the other notes.

**The rest.** `rest` is the same step with `"all": true`. It gives every note in scope in the order of saving, also those already given, as many whole ones as fit in `max_bytes`; one larger than that comes cut. Its own `rest` carries a `cursor` and is `null` at the end. There `omitted` counts the notes of the scope that are not in that reply. A note that stays current is given once; notes saved meanwhile are added at the end. The cursor fails as that of `list` does.

## What waits for attention

```json
{"op": "start", "project": "alpha", "kinds": ["rule"], "max_bytes": 32768, "attention": {"max_bytes": 4096, "proposals": "…"}}
```

`attention` is optional; without it the reply is as before. With it the step has one more field, `attention`, and the rest is unchanged: its `max_bytes`, from 1024 to 65536, is a budget of its own that takes nothing from that of the notes.

It has the fields of [`cortex agenda due`](agenda-v0.md) for the project of the step: `authorizes_action` (`false`), `notice`, `intentions_checked`, `total`, `counts`, `deferred` and `items`, the first ones that fit, in the same order, each with at most 3 of its `changes` and its `untrusted_text` cut to 200 characters; one with something left out has `"cut": true`. If not even the first one fits, it is cut further, down to one change and no text, so that the section is not empty while something waits. Besides:

| Field | Content |
|---|---|
| `omitted` | how many of `total` are not in `items` |
| `bytes`, `max_bytes` | what `items` takes, each as its JSON in UTF-8 plus one byte, and what was asked |
| `rest` | `{"op": "due", "project"}` when something was omitted or cut, else `null` |
| `proposals` | `{"counted": true, "waiting"}` or `{"counted": false}` |

`proposals` in the request is the path of the person's proposal store. `waiting` counts the proposals of this principal and namespace that still wait for a yes: a number and nothing else. The file is opened to read and nothing is written. Without a path, or when it cannot be known without writing (no such file, a file open to others, not a proposal store, one of another database or from before the last restore), `counted` is `false`; `waiting: 0` means that it was looked at.

The `due` step, `{"op": "due", "project": "…"}`, answers with all of it, texts whole.

## `history`: the earlier versions of one note

```json
{"op": "history", "record_id": "…"}
```

`status` is `found`, `withdrawn` or `not_found`, and `versions` goes from the oldest to the one in force; it is empty unless `found`. Each version has `record_id`, `state` (`replaced`, `current` or `withdrawn`), `text` (`null` if withdrawn, or if the copy it was restored from left it out), `observed_at`, `recorded_at`, `kind`, `project`, `replaced_by`, `replaced_at`, `reason_code` and `via`. Any version of the note may be asked for. Of a retired note no text is given. A version is never cut: a history that does not fit the reply is refused, as any step.

## Cursor

`next_cursor` is opaque. Repeat the same `source_ref`, `kind` and `project` with it. Between two pages a note that stays current is listed once: saving adds notes at the end and retiring removes them, without moving the rest. A corrected note is a new note, listed at the end, even if the old one was listed already. `total` is that of the moment of each page.

- `INVALID_INPUT`: not a cursor, or one of another namespace or filter.
- `STALE_CURSOR`: the database was restored or swapped for another copy. List again from the start.

## Limits

| `limit` | Value | Counts |
|---|---|---|
| `steps` | 32 | steps of a request |
| `record_ids` | 500 | identifiers of all `get` steps |
| `rows` | 2000 | identifiers of `get` plus the `limit` of every other step |
| `page_rows` | 500 | `limit` of one `list` |
| `hits` | 50 | `limit` of one `search` or `find` |
| `output_bytes` | 8388608 | the reply, warnings and newline included |
| `start_bytes` | 4194304 | `max_bytes` of one `start` |
| `attention_bytes` | 65536 | `attention.max_bytes` of one `start` |

`start`, `history` and `due` do not count as `rows`: their bytes bound them.

The request itself is at most 8 MiB, as for every command. Past a limit the whole request is refused and nothing is written to stdout: no list is ever cut and given as complete. stderr names the step (from 0) and the limit:

```json
{"error": "LIMIT_EXCEEDED", "step": 1, "limit": "output_bytes", "max": 8388608}
```

Past `output_bytes` because of the warnings, the step named is the last one. The reply is counted with a small margin, so one within a few hundred bytes of the limit may be refused. Ask for fewer rows, or without text. One note always fits.

There is no limit on the number of records of a namespace: pages of `list` read all of them, also past the 4096 that `export` takes.

## Errors

Other errors are those of the single commands, with `step` when one step caused them. None repeats a query or a text. `read` changes nothing, so a `find` step answers `UNAVAILABLE` if the relevance index is missing or out of step; running `cortex find` once builds it.

## Dates to check a note again

[SC-034](../specs/SC-034-review-dates.md), proposed: a note whose day came carries `date_warning`, `{code, date, notice}`, with the fixed code `VALID_UNTIL_PASSED` or `REVIEW_DATE_REACHED`; no other field changes, nor the order. `start` and `due` add `review`, `{total, items, omitted}`, only when some note waits.
