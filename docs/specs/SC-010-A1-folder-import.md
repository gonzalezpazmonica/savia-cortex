# SC-010 annex A1 — Folder import

**Status:** PROPOSED · **Changes:** [SC-010](SC-010-batch-load.md), "Out of scope" · **Implementation:** `src/import.ts` · **Guide:** [import-notes](../guides/import-notes.md)

## What changes

SC-010 leaves out "declarative synchronisation of a document or folder" and "parsing documents into sections". This annex adds both as `cortex import <folder> <scope.json> <database>`, a local operator command built on `runBatch`. The batch contract, the store and MCP do not change.

- It writes only after `sí` at a terminal, or `--confirm` with a hash of the additions, the retirements and the record count that were shown.
- Memories it created are found again by `source_ref` (`md:<folder name>/<file>`) and compared by text. It keeps no state file, and reads the `records` table to list them.
- SC-010 says Cortex does not infer which records belong to a document. The command does, only for its own `source_ref` prefix, and lists every retirement before the yes.

## Why

An empty memory is of no use, and writing the batch JSON by hand is not something a person does.

## What is lost

- A shell-capable assistant can pass `--confirm` itself, as with `proposals accept` today. The yes rests on the client asking before it runs the command.
- Undoing an edit does not bring the old section back: the replacement withdrew it, and SC-014 keeps withdrawn text out.
- Every replaced section stays as a withdrawn record and counts against the backup limit.
- Secret detection is a line-by-line heuristic. It can miss one and can flag ordinary text.
- Past 500 changes the load is not atomic.
