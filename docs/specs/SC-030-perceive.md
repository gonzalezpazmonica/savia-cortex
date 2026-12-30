# SC-030 — Proposing memories from a text of work

**Status:** PROPOSED. The code is on the same branch; merging it is the decision. It marks no criterion as met. **Depends on:** [SC-008](SC-008-mcp-proposals.md), [SC-018](SC-018-egress-permit.md), [SC-022](SC-022-model-inside.md).

## Why

What is learned in a conversation reaches Cortex only if somebody writes it down as a note.

## What changes

- **`cortex perceive`** reads a text file of at most 65536 bytes, asks the model which sentences are worth remembering and leaves up to five (twenty on request) as `observe` proposals. Nothing else accepts them. Each file has one pass: the proposal store keeps the SHA-256 of what was done, in a table of its own, with the proposals that came of it. [Guide](../guides/perceive.md).
- **A new way out** ([egress contract](../contracts/egress-v0.md)): text that is not yet a note may leave, under the permission of the project the person names, with notice, yes and receipt. Until now only notes and the invented pairs of the exam could.
- **The model only points.** What is not a whole sentence of the file, letter by letter, is dropped.
- **Secrets and withdrawn texts** are taken out of what is sent; the rest of the file goes without them. Sending without them, rather than holding back the whole piece, keeps one line from silencing a file.
- The source of each proposal is the file name, its SHA-256, the line and the position, in `source_ref`.
- **A withdrawal ends what waits.** A proposal that waits and says a sentence of the note being withdrawn (or holds it) ends as `FAILED` (`SOURCE_WITHDRAWN`) without its text. `perceive` writes down, in the state directory, which proposal stores it used for each database; a withdrawal looks there, whatever door it comes by.

## What is lost, and limits

- The text of the file leaves, including what is in no note: the notice shows it, and the filter of secrets knows shapes and labels, not every secret. A value on the line after its label is not recognised.
- There is no exam of its own for this question: passing `same` is required, which does not measure how well a model chooses.
- A doubtful end of sentence keeps the whole line together.
- A refusal is remembered by file name: two files with one name share it, and they share the cap of what waits.
- An unchanged file is not read again, also when the cap left sentences out.
- A withdrawal made with another state directory, or after the proposal store was moved, does not find the proposal. Accepting it still stops if the whole text was withdrawn, and can be forced by naming the withdrawn note.
- A proposal made any other way (over MCP, for instance) still waits with its text after the note that held it is withdrawn, as before.
- The proposal store keeps the SHA-256 of each file read, also after a note taken from it is withdrawn.
