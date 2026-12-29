# SC-010 annex A2 — Reading and listing notes in one start

**Status:** PROPOSED. It would add to [SC-010](SC-010-batch-load.md) the command of [`read-v1`](../contracts/read-v1.md). The code is on the same branch; merging it is the decision. It marks no acceptance criterion as met.

## What changes

`cortex read <scope.json> <database>` answers several steps (`get`, `search`, `find`, `list`) from one snapshot, the pair of `cortex batch`. Which note is current is decided by one function of `src/reads.ts`, used by every step and by `search` and `find`.

## Why

The command line could not read a note or show what is kept. Each consumer worked around it: importing internal modules, exporting the whole database (which stops working past 4096 records) or opening the SQLite file, where retired and replaced notes are not filtered by these rules.

## What is lost, and limits

- A new public surface to keep compatible.
- A long read holds back the commit of a writer, which waits up to 10 s. The limits of the contract bound it.
- `read` never writes, so it does not repair a relevance index as `cortex find` does.
- `total` and a filter by `source_ref` walk the whole namespace on each page. It has not been measured on a large database.
- A request past a limit is refused whole; the caller splits it.
- The general usage line of `cortex` does not name `read` yet: two existing tests pin that line. `cortex read` with wrong arguments shows its own.
- The steps of this annex give no history. What a correction replaced is read with the step `history` of [annex A3](SC-010-A3-start-read.md).
