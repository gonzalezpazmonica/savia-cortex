# SC-010 annex A1 — Folder import

**Status:** PROPOSED · **Changes:** [SC-010](SC-010-batch-load.md), "Out of scope" · **Implementation:** `src/import.ts` · **Guide:** [import-notes](../guides/import-notes.md)

## What changes

SC-010 leaves out "declarative synchronisation of a document or folder" and "parsing documents into sections". This annex adds both as `cortex import <folder> <scope.json> <database>`, a local operator command built on `runBatch`. The batch contract, the commands of the store and MCP do not change; `Store.reader` gains one read, `retired`, that gives no text and no command exposes.

- It writes only after `sí` at a terminal, or `--confirm` with a hash of the additions and the retirements that were shown and of how many records the memory holds and how many are no longer current. So any record saved or retired in between, of any origin, voids the yes.
- Memories it created are found again by `source_ref` (`md:<folder name>/<file>`) and compared by text. It keeps no state file, and lists them with the reads of the store: the pages of `list` for the current ones and `retired` for the rest.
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
- A withdrawn text can come back inside a new chunk (renamed and retitled at once, moved and changed, another note under the old name). When the withdrawn chunk is found nowhere as it was and something new enters, the summary warns before the yes; it does not stop it.
- No warning at all: (a) the same note in `a.md` and `b.md`, "Riego" withdrawn and `b.md` retitled; (b) the withdrawn section stays and its text is also copied into another section; (c) the folder is renamed or `--name` changes, and the note is retitled or re-cut; (d) a withdrawn memory that was not imported, whose sentence is in a note under a title; (e) a section the import itself replaced, whose old wording returns under a new title.
- A section moved into a held file leaves the memory until that file is named; it stays in the note.
- A section moved out of a held file into one that is saved stays twice until that file is named: the old record is kept and the new one stored. Withdrawing only one leaves the other visible.
- A retirement with a key of exactly the command's shape and that record's identifier counts as the import's, whoever typed it.
- Every replaced section stays as a withdrawn record and counts against the backup limit.
- Secret detection is a line-by-line heuristic. It can miss one and can flag ordinary text.
- Past 500 changes the load is not atomic.
- A memory with the earlier header whose copy under another file is still visible is stored again even if the person withdrew it under this file: the text was visible already.
- After a rename, `source_ref` names the old file until that chunk changes. With `--keep-missing`, editing it then leaves both versions.
- A file name no longer matches a literal search of the text, and a note with no title has no title line.
- A withdrawn chunk deleted from the notes keeps the warning at every later import with something new.
- Recognising the earlier header asks the store once per new chunk and withdrawn file name: 262 s for 300 new notes over 300 withdrawn ones on a loaded machine.
- Two folder names in one memory can still hold the same text; retiring one marks the text of the other.
