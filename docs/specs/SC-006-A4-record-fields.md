# SC-006 annex A4 — Kind, project and door as fields of a note

**Status:** PROPOSED. It would amend [SC-006](SC-006-deterministic-first-slice.md), and with it the inputs of [SC-008](SC-008-mcp-proposals.md) and [SC-010](SC-010-batch-load.md) and [its annex A2](SC-010-A2-batch-read.md), and the bundle version of [SC-007 annex A5](SC-007-A5-withdrawal-manifest-restore.md), as written below. The code is on the same branch; merging it is the decision. It marks no acceptance criterion as met.

## Why

Consumers wrote the kind and the project of a note as labels inside its text. The withdrawal mark covers the whole text, so the same phrase with another label was not recognised as withdrawn, and notes of other projects could fill a search. With one database for every program, a note also has to say how it came in.

## What changes

- `kind` and `project` are optional fields of a note, up to 128 bytes each, kept as sent and compared exactly. `observe`, `batch` and proposals take them; `read`, `export`, `list` and the history give them. Cortex gives them no meaning and reads no label from a text.
- The person sees both before the yes, and they are part of the hash of what is approved. A correction keeps those of the old note; a value changes them and `null` takes them away. The old version keeps its own.
- The withdrawal mark still covers only the text. A withdrawn phrase stops under any kind or project.
- `search`, `find` and `list` filter by both before ordering and cutting. The rules and weights of relevance do not change.
- `entered_via` is `form`, `terminal`, `direct` or `unknown`, and `principal` is the identity it was saved with. Whoever accepts passes the door. `observe` and `batch` always save `direct`: a caller cannot name a door there.
- `observe` refuses a field it does not know, as `batch` does. It was left out in silence.
- The database gets number 2: four columns are added in one transaction, without rewriting a row, and triggers refuse impossible states whoever writes.
- `export` writes `schema_version` 3 with the four fields. Versions 1 and 2 are still restored: no labels, door `unknown`, no identity.

## What is lost, and limits

- **Labels already inside a text stay there.** Its mark was made over the whole phrase, label included, and cannot be turned back into the phrase. The same phrase without the label, or with another, is a different text: neither the duplicate check nor the withdrawal check joins them. Only withdrawing or correcting such a note by hand puts it right, and a mark already made stays as it is.
- **The door does not prove that a person was there.** It is what the program that saved the note declared. Whoever can run the terminal command can answer yes.
- Earlier notes say `unknown` and no identity. Nothing guesses them.
- After a withdrawal the kind, the project, the door and the identity stay with the row, as `source_ref` does. Do not put in them what may have to be erased.
- The same text under another kind or project is not a duplicate in silence: accepting it asks for `--keep-both`.
- With both kept, a withdrawal takes one note away: the same phrase in other projects stay in force, and the mark stops only saving it again. To forget a phrase everywhere, withdraw each note that holds it.
- An older Cortex that looks at the number refuses this database (`DATABASE_NEWER`). Copies handed out before [A3](SC-006-A3-open-faults.md) do not look. No older Cortex restores a version 3 bundle.
- A replaced note is in the bundle as a withdrawn one is: a row without text. The bundle still does not carry the history.
- The statistics of `find` and its work limit are still those of the whole namespace, so a filter does not make it cheaper.
- `search` and `find` still ignore an input field they do not know. The replies of `get`, `search` and `find` keep their shape; the new fields are in `cortex read`. The MCP tools do not publish them yet.
- A row that was already in an impossible state is left as it is. The triggers stop new ones; who can edit the file can also drop them.

## Acceptance tests

`tests/record_fields.test.ts`; the promises to consumers, in `tests/consumer_contract.test.ts`.
