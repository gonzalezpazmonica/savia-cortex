# `cortex read`, version 1

**Status:** PROPOSED with [SC-010 annex A2](../specs/SC-010-A2-batch-read.md); `kind`, `project`, `entered_via` and `principal` with [SC-006 annex A4](../specs/SC-006-A4-record-fields.md); why a note left and what replaced it with [SC-008 annex A5](../specs/SC-008-A5-replacement-history.md); `condition_not_met` with [SC-007 annex A7](../specs/SC-007-A7-logical-dependencies.md). Implementation: `src/read_batch.ts`, `src/reads.ts`.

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
  {"op": "list", "limit": 100, "text": true, "source_ref": "…", "kind": "…", "project": "…", "cursor": "…"}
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
- the same fields with `"status": "condition_not_met"` and `"conditions_not_met"`: the note is kept as it was, with its text, and is not in force, because something it was declared to rest on is not met
- `{"record_id", "status": "replaced", "reason_code", "via", "at", "replaced_by", "current"}`: another note took its place, and its text is kept as history
- `{"record_id", "status": "withdrawn", …}`, with the same fields: its text is gone. `replaced_by` is not `null` if it had been replaced before
- `{"record_id", "status": "not_found"}`: no such note here. A note of another namespace and one that does not exist are answered alike.

A record of `list` has the fields of a current one without `status`, and `text` only when asked. `source_ref` matches exactly.

- `kind`, `project`: the labels given when it was saved, or `null`.
- `entered_via`: `form` (a yes in the form), `terminal` (a yes in the terminal), `direct` (written without Cortex asking anyone) or `unknown` (saved before these fields, restored from a copy that does not say it, or not declared). It is what the program that saved it declared; it does not prove that a person was there.
- `principal`: the identity of the scope file it was saved with, or `null` when unknown.
- `replaces`: the notes this one replaced itself. `earlier_versions`: how many old versions are left behind it, those before them included and the withdrawn ones not.
- `conditions_not_met`: one `{"condition_id", "group", "reason"}` for each condition that fails. `reason` is `withdrawn`, `replaced` (it was corrected: the note has to be linked with the new version), `condition_not_met` (a note that is not in force for the same cause, or a claim that is not a conclusion now) or `not_accredited` (the chain is longer than 16 links). It never carries a text.
- `reason_code`: `wrong`, `outdated`, `duplicate`, `private` or `other`; `null` when it is not stated. `via`: the door, with the values of `entered_via`. `at`: when it left, or `null`.
- `replaced_by`: the next note. `current`: the one in force at the end of the replacements, or `null` when there is none.

## Current notes and history

`search`, `find` and `list` give current notes only, and `total` counts only those. A note that was retired, replaced by a correction, derived from a retired one or named by a ledger newer than the database is not current: no step gives its text. Nor is a note current while a condition it rests on is not met: `search`, `find` and `list` leave it out before ordering and cutting, and only `get`, asked by its identifier, gives its text, under its own status. It is current again, unchanged, once the condition is met. An old text is given only by the `history` read of `src/reads.ts`, 20 versions a page; from the command line, by `cortex proposals history … <record_id> --with-text`. Version 1 has no step for it.

With a database older than its ledger the reply leaves those notes out and the warning `WITHDRAWN_BY_LEDGER` goes to stderr, as with the other commands.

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
| `output_bytes` | 8388608 | the reply, newline included |

The request itself is at most 8 MiB, as for every command. Past a limit the whole request is refused and nothing is written to stdout: no list is ever cut and given as complete. stderr names the step (from 0) and the limit:

```json
{"error": "LIMIT_EXCEEDED", "step": 1, "limit": "output_bytes", "max": 8388608}
```

The reply is counted with a small margin, so one within a few hundred bytes of the limit may be refused. Ask for fewer rows, or without text. One note always fits.

There is no limit on the number of records of a namespace: pages of `list` read all of them, also past the 4096 that `export` takes.

## Errors

Other errors are those of the single commands, with `step` when one step caused them. None repeats a query or a text. `read` changes nothing, so a `find` step answers `UNAVAILABLE` if the relevance index is missing or out of step; running `cortex find` once builds it.
