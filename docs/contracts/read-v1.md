# `cortex read`, version 1

**Status:** PROPOSED with [SC-010 annex A2](../specs/SC-010-A2-batch-read.md); `kind`, `project`, `entered_via` and `principal` with [SC-006 annex A4](../specs/SC-006-A4-record-fields.md). Implementation: `src/read_batch.ts`, `src/reads.ts`.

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

- `{"record_id", "status": "current", "version", "source_ref", "observed_at", "recorded_at", "kind", "project", "entered_via", "principal", "text"}`
- `{"record_id", "status": "withdrawn"}`: a note of this namespace that is no longer current
- `{"record_id", "status": "not_found"}`: no such note here. A note of another namespace and one that does not exist are answered alike.

A record of `list` has the fields of a current one without `status`, and `text` only when asked. `source_ref` matches exactly.

- `kind`, `project`: the labels given when it was saved, or `null`.
- `entered_via`: `form` (a yes in the form), `terminal` (a yes in the terminal), `direct` (written without Cortex asking anyone) or `unknown` (saved before these fields, restored from a copy that does not say it, or not declared). It is what the program that saved it declared; it does not prove that a person was there.
- `principal`: the identity of the scope file it was saved with, or `null` when unknown.

## Current notes and history

Every step gives current notes only. A note that was retired, replaced by a correction, derived from a retired one or named by a ledger newer than the database is not current: no step gives its text. History is given only when it is asked for by name, and version 1 has no way to ask for it.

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
