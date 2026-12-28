# SC-010 annex A1 — Folder import

**Status:** PROPOSED · **Changes:** [SC-010](SC-010-batch-load.md), "Out of scope" · **Implementation:** `src/import.ts` · **Guide:** [import-notes](../guides/import-notes.md)

## What changes

SC-010 leaves out "declarative synchronisation of a document or folder" and "parsing documents into sections". This annex adds both as `cortex import <folder> <scope.json> <database>`, a local operator command built on `runBatch`. The batch contract, the store and MCP do not change.

- It writes only after `sí` at a terminal, or `--confirm` with a hash of the additions, the retirements and the record count that were shown.
- Memories it created are found again by `source_ref` (`md:<folder name>/<file>`) and compared by text. It keeps no state file, and reads the `records` table to list them.
- The file name is only in `source_ref`, never in the stored text, so a withdrawn chunk is recognised after its file is renamed or moved. Text is compared as withdrawals compare it (spaces and capitals aside), and one text is stored once under a folder name.
- A renamed or moved file writes nothing. Retiring the record and storing the same text again would mark as withdrawn a text that is still visible.
- Chunks stored with the earlier header (`# Title (file)`) are proposed for replacement. Those withdrawn with it are still recognised, under their file or a new one, unless a record of the same chunk is still visible: that record is replaced. A visible record with the earlier header is never retired when its replacement is not stored.
- A withdrawn chunk is recognised only whole, header included. When one the person withdrew is not found as it was in its file, and the file has new chunks, nothing of that file is written or retired unless the yes names it with `--despite-withdrawal <file>`. A retirement is the import's only when the key of its receipt is exactly what the command writes (`import:` or `import-header:`, 16 hex digits, the identifier of that record); any other key, however it starts, is the person's. After a restore without receipts every one counts as the person's.
- Retirements that only take the earlier header out are keyed apart, and their text is not treated as withdrawn under any folder name.
- SC-010 says Cortex does not infer which records belong to a document. The command does, only for its own `source_ref` prefix, and lists every retirement before the yes.

## Why

An empty memory is of no use, and writing the batch JSON by hand is not something a person does.

## What is lost

- A shell-capable assistant can pass `--confirm` itself, as with `proposals accept` today. The yes rests on the client asking before it runs the command.
- Undoing an edit does not bring the old section back: the replacement withdrew it, and SC-014 keeps withdrawn text out. The newer version is retired too, with nothing in its place; the summary says so before the yes.
- Retitling, re-cutting or rewording a note with a withdrawn chunk holds the whole file until the person names it, also when the change has nothing to do with that chunk.
- A file renamed or moved and also retitled or re-cut can bring a withdrawn text back inside a new chunk; so can withdrawn text moved to another file and changed. The first is warned about, the second is not.
- Every replaced section stays as a withdrawn record and counts against the backup limit.
- Secret detection is a line-by-line heuristic. It can miss one and can flag ordinary text.
- Past 500 changes the load is not atomic.
- A memory with the earlier header whose copy under another file is still visible is stored again even if the person withdrew it under this file: the text was visible already.
- After a rename, `source_ref` names the old file until that chunk changes. With `--keep-missing`, editing it then leaves both versions.
- A file name no longer matches a literal search of the text, and a note with no title has no title line.
- Recognising the earlier header asks the store once per new chunk and withdrawn file name: 262 s for 300 new notes over 300 withdrawn ones on a loaded machine.
- Two folder names in one memory can still hold the same text; retiring one marks the text of the other.
