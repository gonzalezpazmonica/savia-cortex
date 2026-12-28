# SC-003-A3 — Kind, project, door and history over MCP

**Status:** PROPOSED (2026-12-28). Merging it is the decision. It accepts no criterion of SC-003 or SC-008. It publishes over MCP the fields of [SC-006-A4](SC-006-A4-record-fields.md) and the history of [SC-008-A3](SC-008-A3-correction-and-duplicates.md), and amends the [MCP contract](../contracts/mcp-v0.md) and [its proposal tools](../contracts/mcp-v0-proposals.md).

## What changes

1. **Proposing** a note or a correction takes `kind` and `project`, both optional. The form shows them with the exact text. A correction keeps those of the old note unless told otherwise, and shows them. What does not fit whole waits for the terminal.
2. **`cortex_search` and `cortex_find`** filter by both before ordering and cutting. Each hit carries `kind`, `project` and `untrusted_first_line` (at most 160 characters, hidden ones written out).
3. **`cortex_get`** says by which door the note came in and under which identity. A yes in the form is saved as `form`.
4. **`cortex_history`**, new and read-only, gives the versions of a note, oldest first, each old text marked `ya no vale`: at most 20 versions and 128 KiB of text. A withdrawn note answers as one that does not exist.
5. **Versions.** The two searches, `cortex_get` and the proposals of a note and of a correction move to `"3"`. `cortex_history` starts at `"2"`, because `"1"` has no warnings. The rest stay.

## Why

An assistant could not keep one project from filling the search of another, nor say how a note had come in. A corrected text is kept as history so that "what did we decide before?" has an answer; until now only the terminal gave it. It comes out only when asked for, because an old text read as current is a wrong answer.

## What is lost

- A client written for version `"2"` of those five tools stops parsing `data` until it is updated.
- A search now sends the start of up to 50 notes to the assistant, and so to its model provider, before any of them is read.
- The door does not prove that a person was there: it is what the program that saved the note declared. A client can answer the form by itself, and whoever can run commands can run the one of the form.
- With kind and project, a note reaches the four rows of the form sooner, and more of them go to the terminal. The form of a withdrawal does not show them.
- The same text under another kind or project is proposed, with the other note in `similar`, instead of answering `ALREADY_SAVED`.
- The history does not say that a version was left out because it was withdrawn. The assistant cannot tell that note from one that never had it.
- `NOT_FOUND` from `cortex_history` does not tell a withdrawn note from an absent one; `cortex_get` does.
- Whether an assistant uses the filters, or keeps old texts out of its answers, has not been measured.
