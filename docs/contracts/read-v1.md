# `cortex read`, version 1

**Status:** PROPOSED with [SC-010 annex A2](../specs/SC-010-A2-batch-read.md); `kind`, `project`, `entered_via` and `principal` with [SC-006 annex A4](../specs/SC-006-A4-record-fields.md); why a note left and what replaced it with [SC-008 annex A5](../specs/SC-008-A5-replacement-history.md); the `start` and `history` steps with [SC-010 annex A3](../specs/SC-010-A3-start-read.md). Implementation: `src/read_batch.ts`, `src/reads.ts`, `src/start.ts`.

```
cortex read <scope.json> <database> < request.json
```

The pair of `cortex batch`: one JSON object on stdin, one on stdout. Every step is answered from one snapshot of the database. It writes nothing and does not create a database that is not there.

## Request

```json
{"schema_version": 1, "steps": [
  {"op": "get", "record_ids": ["…", "…"]},
  {"op": "search", "query": "…", "limit": 10, "text": true, "kind": "…", "project": "…"},
  {"op": "find", "query": "…", "limit": 10, "project": "…"},
  {"op": "list", "limit": 100, "text": true, "source_ref": "…", "kind": "…", "project": "…", "cursor": "…"},
  {"op": "start", "project": "…", "kinds": ["…", "…"], "max_bytes": 32768},
  {"op": "history", "record_id": "…"}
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

A record of `get` is one of:

- `{"record_id", "status": "current", "version", "source_ref", "observed_at", "recorded_at", "kind", "project", "entered_via", "principal", "text", "replaces", "earlier_versions"}`
- `{"record_id", "status": "replaced", "reason_code", "via", "at", "replaced_by", "current"}`: another note took its place, and its text is kept as history
- `{"record_id", "status": "withdrawn", …}`, with the same fields: its text is gone. `replaced_by` is not `null` if it had been replaced before
- `{"record_id", "status": "not_found"}`: no such note here. A note of another namespace and one that does not exist are answered alike.

`start` and `history` are described below. A request that has either of them also carries `warnings` next to `steps`: the warnings of the database, as written to stderr, or `[]`.

A record of `list` has the fields of a current one without `status`, and `text` only when asked. `source_ref` matches exactly.

- `kind`, `project`: the labels given when it was saved, or `null`.
- `entered_via`: `form` (a yes in the form), `terminal` (a yes in the terminal), `direct` (written without Cortex asking anyone) or `unknown` (saved before these fields, restored from a copy that does not say it, or not declared). It is what the program that saved it declared; it does not prove that a person was there.
- `principal`: the identity of the scope file it was saved with, or `null` when unknown.
- `replaces`: the notes this one replaced itself. `earlier_versions`: how many old versions are left behind it, those before them included and the withdrawn ones not.
- `reason_code`: `wrong`, `outdated`, `duplicate`, `private` or `other`; `null` when it is not stated. `via`: the door, with the values of `entered_via`. `at`: when it left, or `null`.
- `replaced_by`: the next note. `current`: the one in force at the end of the replacements, or `null` when there is none.

## Current notes and history

Every step but `history` gives current notes only. A note that was retired, replaced by a correction, derived from a retired one or named by a ledger newer than the database is not current: no other step gives its text. History is given only when it is asked for by name: by the `history` step, by the `history` read of `src/reads.ts`, 20 versions a page, or from the command line by `cortex proposals history … <record_id> --with-text`.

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

## `history`: the earlier versions of one note

```json
{"op": "history", "record_id": "…"}
```

`status` is `found`, `withdrawn` or `not_found`, and `versions` goes from the oldest to the one in force; it is empty unless `found`. Each version has `record_id`, `state` (`replaced`, `current` or `withdrawn`), `text` (`null` if withdrawn), `observed_at`, `recorded_at`, `kind`, `project`, `replaced_by` and `replaced_at`. Any version of the note may be asked for. Of a retired note no text is given. A version is never cut: a history that does not fit the reply is refused, as any step.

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

`start` and `history` do not count as `rows`: their bytes bound them.

The request itself is at most 8 MiB, as for every command. Past a limit the whole request is refused and nothing is written to stdout: no list is ever cut and given as complete. stderr names the step (from 0) and the limit:

```json
{"error": "LIMIT_EXCEEDED", "step": 1, "limit": "output_bytes", "max": 8388608}
```

Past `output_bytes` because of the warnings, the step named is the last one. The reply is counted with a small margin, so one within a few hundred bytes of the limit may be refused. Ask for fewer rows, or without text. One note always fits.

There is no limit on the number of records of a namespace: pages of `list` read all of them, also past the 4096 that `export` takes.

## Errors

Other errors are those of the single commands, with `step` when one step caused them. None repeats a query or a text. `read` changes nothing, so a `find` step answers `UNAVAILABLE` if the relevance index is missing or out of step; running `cortex find` once builds it.
