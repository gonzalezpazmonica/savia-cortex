# SC-006 annex A5 — A command that says whether the memory is sound

**Status:** PROPOSED. It would add to [SC-006](SC-006-deterministic-first-slice.md) the command `cortex check`. The code is on the same branch; merging it is the decision. It marks no acceptance criterion as met.

## What changes

`cortex check <scope.json> <database>` reads one snapshot: the quick check of SQLite, every note of the namespace against the rules of the copy, and both search indexes against the notes. It answers codes, identifiers and what to do. With `--repair-index` it builds those two indexes again in one transaction, kept only if every other table and the withdrawal ledger are unchanged. Use is described in [the guide](../guides/check-memory.md).

## Why

One invalid row leaves the whole namespace without a copy and the error does not name it. `search` can leave a note out when its index is incomplete, and no command repaired that.

## What is lost, and limits

- A new public surface and new codes to keep compatible.
- A repair writes: it holds the write lock for seconds on a few thousand notes (over a minute with 4000 on a heavily loaded machine, see the guide), and opening the database to write undoes an interrupted write.
- A long check holds back the commit of a writer, which waits up to 10 s.
- A text changed by other means and still valid is not seen. The literal index is compared by the notes it lists, not by their words.
- It repairs no note. A retired note that kept its text, a broken version or date can only be left behind by restoring an earlier export.
- The general usage line of `cortex` does not name `check`: two existing tests pin that line. Wrong arguments show its own.
