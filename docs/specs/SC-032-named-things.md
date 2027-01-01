# SC-032 — Things with a name

**Status:** PROPOSED. The code is on the same branch; merging it is the decision. It marks no criterion as met. How to use it: [the guide](../guides/named-things.md).

## Why

Notes call one person or place by several names, and Cortex did not know that they are one. A question by one name missed the notes that use another.

## What changes

- **A thing** has an identifier without meaning, a class (short and free) and its names; the first is the preferred one. Creating one, adding a name and joining two are proposals of operation `entity` in the tray of [SC-008](SC-008-mcp-proposals.md). Nothing that waits is used to answer.
- **«What do I know of X»** gives the notes in use that hold one of its names as whole words, without capitals or accents. Where two things have the name asked, both are shown and no note is. A note that names one only by a name that another also has is given apart. A longer registered name takes the words of a shorter one inside it.
- **Candidates**, only when asked: names in capitals in two or more notes in use. A waiting one is dropped, with its name and count, once fewer notes hold it. To know it was proposed already, the tray keeps a mark of the name made with `suggestions.key` in the state directory, never the name; without that file a refused name may be proposed again.
- `search`, `find` and their order do not change.
- **The database gets number 11** (an earlier Cortex does not open it: it would copy it without the things), and the proposal store number 4; both numbers are shared with SC-034 and SC-035. A copy in parts has three more sections, only when there is something in them; an earlier Cortex refuses such a copy whole. A join stops if the source has things. MCP tools only with `--names`.

## What is lost, and limits

- `export` (a single bundle) does not carry the things, as it does not carry links between notes; `export-set` does.
- Matching is by words: a nickname nobody added, a plural or a typo is not found. `ñ` matches `n`, as in `find`.
- Every question reads all the notes in use; no index.
- Joining two things has no undo.
- As in SC-008, an assistant with a shell as the same user can say the yes itself.
