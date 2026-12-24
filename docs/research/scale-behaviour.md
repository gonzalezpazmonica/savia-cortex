# Behaviour with 1,000, 10,000 and 100,000 notes

Measured on 2026-12-24 with invented notes. Research record: it changes no contract and claims no gate.

## Where it stops being usable

| Point | What happens | Cause |
|---|---|---|
| About 3,600 notes of 2 KB, and never above 4,096 records of any size | `export` fails with `LIMIT_EXCEEDED`: **no bundle, so no backup or restore through Cortex** | `MAX_BUNDLE_BYTES` (8 MiB) and `MAX_BUNDLE_RECORDS` (4,096) in `src/store.ts`. A bundle is one JSON document built in memory. Withdrawn records count too, so retiring notes never brings a namespace back under 4,096 records. It does remove their text from the bundle, so retiring long notes can bring it back under 8 MiB |
| 100,001 notes | The MCP search refuses common and two-letter queries with `WORK_CAP_EXCEEDED` | The work cap (100,000 candidate rows, `CORTEX_MCP_WORK_CAP`, at most 1,000,000) |
| Near 100,000 notes | A common or two-letter query costs 1.4 to 2 s of CPU. On the loaded machine one run passed the 5 s MCP deadline (`DEADLINE_EXCEEDED`) | Every matching text is read and checked, then sorted, to return 10 |
| Any size | Each CLI command costs about 0.4 s of CPU: saving 100,000 notes one by one would take about 11 hours of CPU | Process start, see below. `cortex batch` costs about 2 ms per note |

Peak memory is not a limit at these sizes: it stays between 85 and 115 MiB per process (140 MiB when exporting the largest bundle).

## Machine and method

Intel Core i7-9750H (12 threads), 30 GiB of memory. Node 22.23.2. **The machine was busy with other work (load average 50 to 100), so wall clock times are inflated and noisy.** Where possible the tables give CPU time of the whole process, which is steadier but not immune. File cache warm; cold disk was not measured.

```sh
node --disable-warning=ExperimentalWarning --experimental-strip-types \
  scripts/measure_scale.ts <workdir> --repeat 3 --boundary
```

One namespace, notes of 2,048 bytes, loaded with `cortex batch` in batches of 500. Each note mixes ten common words with tokens of its own, which probably makes the index larger than prose would. "Common" is a word in every note, "rare" a token of one note. Values are medians of 3. `--src <dir>` runs the same notes against another copy of `src/`; "before" below is the tree before the fix of this change. Not measured: claims, the proposal store, several namespaces, concurrent readers and writers.

## Fixed: three walks over every record

- Every writable open scanned the whole table for withdrawn rows and walked the whole primary key to list namespaces.
- An indexed search walked the whole namespace through the primary key and tested each row against the index candidates.
- A revoke scanned the namespace again to compute its watermark.

A partial index over the withdrawn rows, one index seek per namespace, and rowid lookups from the candidates remove them. `tests/scale_work.test.ts` checks the query plans, not times. An existing base builds the index on its first writable open. Open and revoke still grow with the number of **withdrawn** records (see proposal 4).

| At 100,000 notes | Before | After |
|---|---|---|
| Writable open, in process (wall) | 373 ms | 3 ms |
| `search`, rare word, CLI (CPU) | 711 ms | 355 ms |
| `search`, no match, CLI (CPU) | 704 ms | 364 ms |
| `search`, common word, CLI (CPU) | 2,070 ms | 1,439 ms |
| `observe`, CLI (CPU) | 621 ms | 398 ms |
| `revoke`, CLI (CPU) | 1,184 ms | 379 ms |
| Batch of 500 retirements (CPU) | 1,778 ms | 847 ms |
| MCP search, rare word (wall) | 114 ms | 5 ms |

## Results after the fix

| | 1,000 | 10,000 | 100,000 |
|---|---|---|---|
| Batch load, total (wall) | 6 s | 55 s | 685 s |
| Batch load, notes per second | 172 | 183 | 146 |
| Batch of 500, last one (CPU) | 0.9 s | 0.9 s | 1.2 s |
| Database size (note text) | 10 MiB (2) | 93 MiB (20) | 905 MiB (195) |
| `search` CLI, rare / common (CPU ms) | 381 / 400 | 379 / 499 | 355 / 1,439 |
| `search` CLI, no match / two letters (CPU ms) | 392 / 406 | 382 / 535 | 364 / 1,973 |
| `search` MCP, rare / common (wall ms) | 3 / 17 | 3 / 395 | 5 / 1,986 |
| `search` MCP, no match / two letters (wall ms) | 3 / 17 | 7 / 671 | 3 / 2,207 |
| `get` MCP (wall ms) | 2 | 3 | 2 |
| `observe` / `revoke` CLI (CPU ms) | 385 / 390 | 372 / 371 | 398 / 379 |
| Batch of 500 retirements (CPU ms) | 788 | 579 | 847 |
| `export` | 2.2 MiB, 570 ms CPU | `LIMIT_EXCEEDED` | `LIMIT_EXCEEDED` |
| `restore` into an empty base | 993 ms CPU | not possible | not possible |

MCP server start took 1 to 3 s of wall clock and did not depend on the size. Retiring does not shrink the file (905 to 912 MiB after about 500 retirements). At 100,000 notes the file is the trigram index (477 MiB), the records (392 MiB) and the receipts (22 MiB).

Largest bundle that exports: 3,600 notes of 2 KB (8.0 MiB; export 1.0 s and restore 2.8 s of CPU), refused at 3,700. With notes of 256 bytes: 4,000, refused at 4,100.

## Proposals, not built

Each needs a decision: they change a contract, the file format or how Cortex is shipped.

1. **Export without a ceiling of 4,096 records.** Most urgent: past it there is no supported backup. Either a paged or streamed bundle with its own hashes and watermark (a new bundle version, SC-006 and SC-007 A5), or higher limits, which only moves the wall: at 2.3 KB per record, 100,000 notes make a bundle of about 220 MiB held in memory. A set of parts is drafted in [SC-013](../specs/SC-013-backup-sets.md) (PROPOSED, nothing built).
2. **Common words.** At 100,000 matches: index candidates 350 ms of CPU, reading their texts about 700 ms more, whole query 1,150 ms. Trial on a copy: with an index on `(namespace, recorded_at DESC, id)`, walking newest first and stopping at 11 hits took under 1 ms (index built in 0.5 s of CPU). That walk is bad for rare words, so the search would have to choose by candidate count, and the work cap would need a new definition.
3. **Start of each command.** Importing `store.ts` costs about 325 ms of CPU, against 85 ms for the same code with types already stripped (`node -e 0`: 58 ms). Node's compile cache did not change it. Option: ship built JavaScript, which adds a build step.
4. **Many withdrawals.** Ledger and withdrawn rows are read whole. With 1,000, 10,000 and 30,000 withdrawn records, open costs 16, 134 and 439 ms of CPU and one revoke 11, 80 and 272 ms. Keeping the ledger's watermark incrementally would touch the guarantees of SC-007 A5.
5. **Index size.** For 10,000 notes (20 MiB of text) the trigram index takes 47 MiB with `detail=full` and 7.6 MiB with `detail=none`. The latter has no phrase queries: the search would have to ask for the trigrams joined by AND and rely on the check it already does against the text. Not tried end to end; it needs a rebuild of existing indexes.
