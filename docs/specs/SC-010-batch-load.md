# SC-010 — Batch load

**Status:** APPROVED on 2026-12-23 ([receipt](../contracts/receipts/SC-010-approval.md)) · **Version:** 0.1 · **Implementation:** `src/batch.ts` · **Depends on:** SC-006, [SC-007 annex A5](SC-007-A5-withdrawal-manifest-restore.md); relates to [SC-007 annex A1](SC-007-A1-source-withdrawal-slice.md) and [SC-008](SC-008-mcp-proposals.md)

Approved with the recommendations of [Decisions](#decisions), and built. Acceptance is recorded in [Recorded runs](#recorded-runs). No gate is claimed as met.

## Problem

Loading 2503 public sections took more than 15 minutes, because each `cortex observe` starts a process. There is also no way to replace a changed document in one step: between `observe` and `revoke` a reader sees both versions, or neither.

Sizing measures on synthetic sections, taken with [`scripts/probe_batch_load.ts`](../../scripts/probe_batch_load.ts) (`scripts/probe_batch_load.ts [workdir]`), before there was a batch command, on `src/` of commit `d862ddc`, Node v22.23.2, Linux x64, 12 logical CPUs (Intel i7-9750H), 2026-12-24. The machine was heavily loaded (1-minute load 43 to 81 in the full run), so wall times are pessimistic and vary between runs:

| Path | Time |
|---|---|
| One CLI `observe`, empty database, 2 KB | 0.9 s |
| One CLI `observe`, 2503 records already stored | 1.4 s |
| 2503 observations of 2 KB in one process, one commit each | 46.6 s |
| 2503 observations of 2 KB in one process, one transaction | 4.3 s |

## Contract

A new local CLI command, `cortex batch <scope.json> <database>`, reads one JSON object from stdin:

```json
{
  "schema_version": 1,
  "observe": [{"source_ref": "…", "observed_at": "…", "text": "…", "idempotency_key": "…"}],
  "retire": [{"record_id": "…", "expected_version": 1, "reason": "…", "idempotency_key": "…"}]
}
```

Both lists are optional, with at least one item between them. Objects are closed: an unknown key is `INVALID_INPUT`. Identity and namespace come only from the scope file, and its expiry is checked once, at start. Fields, types and size limits of each item are those of `observe` and `revoke` today.

### Atomicity

One batch is one process, one store open and one `BEGIN IMMEDIATE` transaction. Every item applies or none does: records, index, receipts and withdrawals. Readers see the state before the batch or after it.

To keep them answering, the batch connection sets `PRAGMA cache_spill=OFF` (since [SC-009](SC-009-relevance-search.md), every connection that writes does, because other writes can also build an index again). The database uses the rollback journal (`delete`): once a transaction outgrows the page cache, SQLite spills pages to the file and takes the exclusive lock long before `COMMIT`. In the probe, a batch of 500 texts of 2 KB or 16,000 bytes made a reader in another process fail with `UNAVAILABLE` after 3 s with the default, and answer in under 0.1 s before `COMMIT` with `cache_spill=OFF`. The cost is memory, since every changed page stays in the process until `COMMIT`: peak resident memory of the probe was 168 MiB for a batch near 8 MiB and 229 MiB for 500 retirements of 64 KiB records. Readers still wait while `COMMIT` writes, and that wait must stay under their 3 s ([now 5 s](#times-with-the-relevance-index-of-find)). It depends on the disk, so it is an acceptance check (B12), not a promise of this text. WAL is not proposed here: it would be a change of journal mode with its own decision.

A `COMMIT` that fails without a crash rolls back too: a reader that holds the database longer than the writer's 10 s, a full disk or an I/O error. Nothing is applied, but the ledger was already appended (see [Resuming after a crash](#resuming-after-a-crash)).

There are two phases. First, all shapes and the limits of the input are validated before the database is opened. Then, inside the transaction, the first failing item rolls everything back. A shape error anywhere in the batch is therefore reported before any state error, whatever their positions. Items are applied, and shapes are checked, in one order within each phase: `observe` items in input order, then `retire` items in input order. The first failing item is the first one in that order. For a repeated key or `record_id`, it is the second occurrence. The error keeps today's code and adds the position, never text or keys: `{"error":"CONFLICT","item":{"list":"observe","index":12}}`.

A batch whose retirements are all replays erases nothing: derived records are settled only when the batch retires something.

Within one batch, a repeated `idempotency_key` in the same list, or a `record_id` retired twice, is `INVALID_INPUT`. Records that derive from retired ones are withdrawn once, after all items, in the same transaction.

The withdrawal ledger rules of annex A5 apply unchanged. The ledger is appended once, before `COMMIT`, and if it cannot be read or written the whole batch fails with the same code and `detail` as `revoke`. A batch with only observations adds nothing to it.

One existing residue remains, as with `revoke` today: a crash or a failed `COMMIT` after that append leaves the old record active and listed in the ledger. Resubmitting the batch retires it.

### Keys and receipts

Each item has its own key and receipt, stored in the existing receipts table under operation `observe` or `revoke`, with the same payload hash. So a key used by the single command and by a batch names the same effect. No batch-level key and no new table.

The response lists one entry per item, in input order:

```json
{"observe": [{"record_id": "…", "version": 1, "receipt": "…", "replayed": false, "state": "active"}], "retire": []}
```

A batch with `retire` items also answers one top-level `watermark`, as `revoke` does: the one in force, also on a replay, and not part of any stored receipt. The operator retains the latest one for `restore`.

`record_id`, `version` and `receipt` are the original ones on a replay. `replayed` and `state` (`active` or `withdrawn`) describe this call, so a client can tell that a key points to a record retired since. The idempotency lookup comes before the version check, so replaying a retirement does not return `STALE_VERSION`.

Client rules, to be written in the guide:

- `observed_at` is part of the payload hash. Use the document's revision time, not the time of the run, or a rerun returns `CONFLICT`.
- Build each key from document id, section id and the revision where this text entered. A key built from content alone breaks when a text goes back to an earlier value: it replays the retired record and adds nothing.

### Limits

| Limit | Value | Over it |
|---|---|---|
| Items per batch, both lists together | 500 | `LIMIT_EXCEEDED` |
| stdin | 8 MiB, as today | `LIMIT_EXCEEDED` |
| `text` per item | 64 KiB, as today | `INVALID_INPUT` |
| Records withdrawn by one batch, named and derived | 1000 | `LIMIT_EXCEEDED` |

The last limit counts named and derived records: every record whose text the transaction would erase, including derived records that an earlier command left unsettled. It is checked inside the transaction, after all items (so an item error is reported first), before any derived record is erased and before the ledger append. Over it the command answers `{"error":"LIMIT_EXCEEDED","limit":"withdrawn_records"}` and rolls back: nothing is applied, and neither the ledger nor its mirror gets a line. A batch without `retire` items withdraws nothing. Each text is at most 64 KiB, so the count also bounds the bytes erased.

The limit of items does not bound the time or the memory of a batch: retirements carry no text in stdin, so the 8 MiB limit does not bound what they erase. Measured by the same probe, with `cache_spill=OFF`, under the load stated above:

| Batch | Transaction, apply and `COMMIT` | CPU |
|---|---|---|
| 500 observations of 2 KB | 0.8 s | 0.2 s |
| 500 observations of 16,000 bytes, near 8 MiB | 6.6 s | 1.2 s |
| 127 observations of 64 KiB, near 8 MiB | 7.3 s | 1.1 s |
| 500 retirements of 2 KB records | 0.7 s | 0.2 s |
| 500 retirements of 64 KiB records | 2.0 s | 0.3 s |

The review of this spec measured 5.4 s of CPU for 500 texts of 16 KiB with the default cache.

The value of the last limit comes from cascades: one named record and the rest derived from it, in one level, with `cache_spill=OFF`. Times are the worst of five runs for 500 to 2000 records, of two for 4000, and one run for 8000, at 1-minute loads from 11 to 81. `COMMIT` includes the ledger append. The last column is the slowest search of a reader in a loop.

| Cascade | Apply and `COMMIT` | `COMMIT` | Reader, worst |
|---|---|---|---|
| Cascade: 500 records of 64 KiB | 2.2 s | 1.2 s | 0.2 s |
| Cascade: 1000 records of 64 KiB | 4.5 s | 2.3 s | 1.4 s |
| Cascade: 2000 records of 64 KiB | 7.7 s | 3.2 s | 1.0 s |
| Cascade: 4000 records of 64 KiB | 5.2 s | 1.5 s | 1.9 s |
| Cascade: 8000 records of 64 KiB | 31.1 s | 3.5 s | 20.3 s |

The times vary with the disk and the load more than with the size. 1000 is the largest size measured whose `COMMIT` stayed under the 3 s a reader then waited ([now 5 s](#times-with-the-relevance-index-of-find)) in every run, with 0.7 s to spare in the worst one; at 2000 one run passed 3 s. It leaves room for 500 derived records in a batch of 500 retirements. The memory of a cascade stayed near 90 MiB (its records are written by another process). This is a measure on one machine, so B12 checks it again.

So the write lock can be held for several seconds. Readers go on answering while the batch is applied and wait only for `COMMIT`. Other writers wait 10 s: during a batch near 8 MiB on a loaded or slow machine, a concurrent `observe` or `revoke` can fail with `UNAVAILABLE` and has to be sent again with the same key. A client splits a larger load into several batches. Only each batch is atomic.

### Times with the relevance index of `find`

The times of this section were measured without the relevance index of [SC-009](SC-009-relevance-search.md), which every batch now keeps in step. With it a batch writes more, and a retirement of many records builds the index again, so the writes of `COMMIT` and the time of the write lock grow. B12 failed with the index while readers waited 3 s: in three runs one search answered `UNAVAILABLE`. On the same days `main`, without the index, did not fail in the four runs of its review.

**What was changed.** A reader now waits 5 s for a lock (`READ_BUSY_TIMEOUT_MS`), the time a tool call may take by default: a later answer would be refused as `DEADLINE_EXCEEDED`. The MCP server is single-threaded, so it can now be unresponsive for up to 5 s during a large `COMMIT`. B12 asks for more than it did: every search of the loop must answer, so one held almost to the deadline fails it too.

Waiting longer departs from D3, which says to lower the value or to add a limit on total bytes if B12 fails; the operator accepted the departure on 2026-12-24, and also that a close after a disconnect can take that long ([receipt](../contracts/receipts/SC-009-provisional.md), [MCP contract](../contracts/mcp-v0.md#disconnect)). The limits of D3 on items and on records withdrawn do not change.

**Repeated runs.** With the wait at 5 s, 20 consecutive runs of B12 passed with no `UNAVAILABLE` (485 to 1713 reads each). They say less than their number: 15 were at a 1-minute load of 3.5 to 12 and 5 at 12 to 72, while the failures before the change were seen at 58 to 88. Those runs did not yet require every read to answer.

**Writes outside a batch.** A `revoke`, `withdraw`, `recompute`, `restore`, a `find` that rebuilds and the first open of an existing base can build the index again too. With the default cache the writer took the exclusive lock long before `COMMIT`, so every writing connection now sets `cache_spill=OFF`. One run of each on synthetic notes, with a second process trying to read every 5 ms, at 1-minute loads from 31 to 46:

| Write | Reader blocked, default cache and `cache_spill=OFF` | Peak memory of the writer |
|---|---|---|
| First open, 2000 notes of 2 KB | 4.4 s and 0.1 s | 104 and 117 MiB |
| `revoke` with 130 derived, same base | 2.2 s and 0.3 s | 108 and 118 MiB |
| First open, 340 notes of 64 KiB | 8.1 s and 0.2 s | 143 and 184 MiB |
| `revoke` with 62 derived, same base | 6.6 s and 0.2 s | 139 and 187 MiB |

The memory grows with what a write changes; the first open of a very large base was not measured.

**What writes the extra bytes.** Mostly not the layout of the index. The same change sets `PRAGMA secure_delete = ON`, so that freed pages are zeroed and retired words do not stay in the file: everything a retirement frees (record texts, the literal index and the relevance index) is now written and journaled. A prototype measured the cascade of 1000 (retired here as 1000 named records) on a copy of the B12 base, with a second process trying to read every 5 ms. Five runs of each, at 1-minute loads from 15 to 36:

| Variant | Journal at `COMMIT` | Reader blocked, range of the five runs |
|---|---|---|
| `main`: no relevance index, no `secure_delete` | 23 MiB | 0.05 to 0.24 s |
| `secure_delete`, no relevance index at all | 190 MiB | 0.55 to 2.9 s |
| `find` as it is | 292 MiB | 0.44 to 2.0 s |
| Text of the index in a separate table (FTS5 external content) | 282 MiB | 0.52 to 2.2 s |

In five earlier runs of the last two variants and of an index with no copy of the text (219 MiB), at loads from 15 to 31, the worst waits were 2.7 s, 3.9 s and 2.4 s. The waits follow the disk and the load more than the variant. No layout of the index stays clearly under 3 s, since the floor without any index reaches 2.9 s, so the separate table was not built.

With the data of B12, at 1-minute loads from 65 to 100, one run without the index and one or two with it, before the change of the wait:

| Batch of B12 | Journal at `COMMIT`, without and with | `COMMIT`, without and with | Whole command, without and with |
|---|---|---|---|
| 500 retirements of 64 KiB records | 2 MiB and 219 MiB | 0.4 s and 1.6 to 2.1 s | 1.4 s and 28 to 31 s |
| Cascade of 1000 records of 64 KiB | 56 MiB and 301 MiB | 0.3 s and 1.1 to 2.8 s | 4.4 s and 10 to 12 s |

Deleting from the index row by row instead did not finish the 500 retirements in 9 minutes. The review of the change also measured small retirements, which delete row by row: 11 s for 20 of 340 records of 64 KiB, and 24 s for 200 of 3300 records of 4 KiB, more than the 10 s another writer waits. This is not changed.

### A record with more derived records than the limit

One `retire` item and what derives from it cannot be split: a batch with a record that has 1000 or more derived records fails whole, however few items it has. The operator has two ways out.

- Retire derived records first, the deepest ones first, in earlier batches, until what remains fits. This needs their `record_id` values: no command lists what derives from a record. Today derived records are only declared through `claim_add` of the store, which the CLI and MCP do not expose, so whoever declared them has the ids.
- Retire it with `cortex revoke`. `revoke` has no such limit today: it erases the whole cascade in one transaction, with no bound on ledger entries or lock time. `revoke` now runs with `cache_spill=OFF` too, so a reader waits for its `COMMIT` and not for the whole write; the large cascades were not measured again. Before, with the default cache, the probe's cascade of 500 left the reader answering, and those of 4000 (11.9 s) and 8000 (26.8 s) made it fail with `UNAVAILABLE`. Run it when readers can fail. Then send the batch without that item. The replacement is no longer atomic: between the two commands readers see both versions, or neither.

Either way, search stays slower after a large cascade, because every search walks the derived set. One search with nothing else running took under 0.1 s after 500, about 0.1 s after 1000, 0.4 s after 2000 and 1.9 s after 4000, and the reader in the loop of the 8000 run saw 20 s. The MCP server drops a search after 5 s by default. This happens with `revoke` today and adds up over batches: the limit bounds one batch, not the sum. This spec changes neither `revoke` nor search.

### Resuming after a crash

A killed batch leaves all of its records, index entries and receipts, or none of them. The ledger is a separate file, so there are two crash points before `COMMIT`:

- Before the ledger append: nothing is applied and nothing is listed.
- After the ledger append and before `COMMIT`: nothing is applied, and the ledger lists the retirements of the batch, up to 500 named ids and, with their derived records, up to 1000 in all, while those records stay active.

A `COMMIT` that fails without a crash leaves what the second case leaves, and the client gets `UNAVAILABLE`: an error does not mean that the ledger is unchanged. Resubmitting closes it in the same way. `revoke` behaves like this today.

In the second case, a client that does not resubmit keeps reading the records, but a later `restore` with that ledger would withdraw them. Resubmitting the same batch retires them for real and closes the difference. Ledger entries are not removed.

The client resubmits its batches from the first one, byte for byte: committed batches replay their receipts, and the rest apply. Cortex keeps no cursor and no job state. A client that lost the response gets the same receipts again.

This does not survive `restore`: bundles carry no receipts. Resubmitting onto a restored database duplicates the observations, or fails as a whole if the batch retires a record that is already retired.

### A document that changes

The client sends one batch with the new or changed sections in `observe` and the replaced or removed ones in `retire`, using the `record_id` values from earlier receipts. Unchanged sections are not sent. The new version enters and the old one leaves in the same commit.

- Retirement has the effects of `revoke`: the text is erased and unindexed, derived records go with it, and the withdrawal ledger records it.
- A claim that cites a retired record stops counting it. Support does not move to the new record: the operator states it again.
- Cortex does not infer which records belong to a document. Matching on `source_ref` could retire records the client did not mean to.
- The replacement of one document must fit in one batch, within the limits of items and of records withdrawn.
- A retirement can withdraw records that the batch does not name: those that derive from the retired one. The response does not list them. A later batch that retires one of them with a new key and `expected_version: 1` gets `STALE_VERSION` and fails whole, as `revoke` does today. A record only goes from version 1 to 2, so the error at that position means it is already withdrawn: the client drops that item and resubmits, since nothing was applied. Inside one batch this cannot happen, because derived records are withdrawn after all items.

## Relation with SC-008

`batch` is an operator command of the local CLI, like `observe` and `revoke`. It adds no MCP tool, creates no proposal, and accepts none. The SC-008 quota of pending proposals does not apply to it. MCP clients still propose one change at a time. SC-008 is unchanged.

## Cycle and gate

No cycle contract in [cycles.md](../contracts/cycles.md) covers this spec: it widens the write surface of SC-006 with a new command. It would run in a future cycle contract, written after the owner approves this text, against gate G3 (concurrency, revocation and restore). It is not part of G1 and not part of the G2 grant of EC-04. It was built under the [approval receipt](../contracts/receipts/SC-010-approval.md) without one, and G3 is not evaluated.

## Out of scope

Declarative synchronisation of a document or folder, parsing documents into sections, batches over MCP, batch claims or source withdrawals, streaming input, and any change to export or restore.

## Acceptance criteria

Each is a test that fails before the implementation and passes after it, offline, on synthetic data, except B1, a recorded run.

| ID | Check | Expected |
|---|---|---|
| B1 | Load 2503 sections of about 2 KB with `cortex batch`, on the machine that runs the G1 acceptance | 6 processes, 6 commits, 2503 records, total wall time ≤ 60 s. Time recorded next to the single-`observe` baseline |
| B2 | Batch of 500 whose last item conflicts, is stale or is missing | Error names list and index. With state failures in both lists, it names the `observe` one. With an invalid shape in `retire` and a conflict in `observe`, it names the `retire` one, and the database is not opened. Records, receipts, ledger and search hits are unchanged |
| B3 | 501 items, stdin over 8 MiB, unknown key, repeated key, `record_id` twice, expired identity | The typed error. The database file is not created |
| B4 | Kill the process before the ledger append, after the ledger append and before `COMMIT`, then after `COMMIT` and before the response. Resubmit | First: nothing applied, nothing listed, then applied once. Second: nothing applied, the retirements listed, then applied once. Third: same receipts, `replayed: true`, no new record |
| B5 | Run a 6-batch load, kill it in the fourth, resubmit all six | Exactly one record per item |
| B6 | Replace 3 sections of a 10-section document | 3 new records searchable, the 3 old ones without text, 7 untouched |
| B7 | Search from another process while B6, and then a batch of 500 items, is paused before `COMMIT`, and again after | The search answers both times: only the old set, then only the new set |
| B8 | A record observed by `cortex observe`, then the same key and payload in a batch, and the reverse | One record, the same receipt |
| B9 | Text A, then B, then A again, with keys built as the client rules say | Three records, only the last one active. A repeated first key answers `state: "withdrawn"` |
| B10 | Retire a record that is the only support of a claim and the origin of a derived record | The claim is not served as `current`. The derived text is gone |
| B11 | Export, retire in a batch, then restore that bundle with the current ledger and the `watermark` of the batch response | The retired text does not come back |
| B12 | MCP searches in a loop during a load of 6 batches: full ones, at least one near 8 MiB of stdin, one that retires 500 records of 64 KiB and one that withdraws exactly 1000 records of 64 KiB, some named and most derived. On the machine that runs the G1 acceptance | No `UNAVAILABLE`; the batch at the limit is applied |
| B13 | Batch with retirements over a ledger with a malformed line | `WITHDRAWAL_LEDGER_UNREADABLE`, nothing applied |
| B14 | stderr of every failure above | Codes, positions and the fixed limit name only, except the fixed ledger `detail` of B13, the same text as `revoke`, which carries no user data |
| B15 | A batch retires A, which B derives from. A later batch retires B with a new key and `expected_version: 1` | `STALE_VERSION` at the position of B, nothing applied. B reads as `version` 2 |
| B16 | A batch with one observation whose retirements and derived records come to 1001 records | `LIMIT_EXCEEDED` with `limit: withdrawn_records`. No record, receipt or search hit changes, and the ledger and its mirror are unchanged |
| B17 | `COMMIT` fails without a crash (a reader holds its transaction past the writer's wait). Then resubmit | `UNAVAILABLE`, nothing applied, the retirements listed in the ledger. The resubmission applies them once |

## Recorded runs

B1, 2026-12-24, [`scripts/measure_batch_load.ts`](../../scripts/measure_batch_load.ts) (`<single|batch> <sections> <workdir>`), invented sections of 2 KB, Node v22.23.2, Linux x64, 12 logical CPUs. "Before" is one `cortex observe` per section, run with `src/` of commit `4f9e74e`. "After" is `cortex batch` in batches of 500. Commits are read from the database change counter.

| Run | Sections | Processes | Commits | Total | 1-minute load at the end |
|---|---|---|---|---|---|
| Before | 2500 | 2500 | 2500 | 417.7 s | 4 |
| After | 2500 | 5 | 5 | 2.5 s and 1.4 s | 13 and 3 |
| After (B1) | 2503 | 6 | 6 | 2.6 s and 1.5 s | 12 and 3 |

The load changed while these ran, so the two sides were not measured under the same load. B1 asks for the machine that runs the G1 acceptance: its receipt does not identify a machine, so that this is the same one is not verified. B12 is a test (`tests/sc010_batch_readers.test.ts`) and runs wherever the suite runs, with the same reservation.

## Decisions

All seven were adopted as recommended, by the task order recorded in the [approval receipt](../contracts/receipts/SC-010-approval.md). The two follow-up specs of D2 and D7 are not written.

| # | Question | Recommendation |
|---|---|---|
| D1 | All-or-nothing batch, or apply the good items and report the bad ones? | All-or-nothing, as written. Partial success would need the client to reconcile, and breaks the document replacement |
| D2 | `export` stops at 4096 records or 8 MiB per namespace, and retired records count. With 2503 sections, 1594 replacements make the namespace impossible to export | Write a separate spec for larger or paged export before using replacement on a live corpus. This spec changes no export limit and does not refuse such a load |
| D3 | 500 items per batch, or more? A document with more changes cannot be replaced in one step | Keep 500, with `cache_spill=OFF`, and at most 1000 records withdrawn by one batch, derived ones included. 500 withdrawn would give more margin under the reader's 3 s, but a full batch of retirements could then carry no derived record. If B12 fails, lower the value or add a limit on total bytes. Raise either only with a measured `COMMIT` under 3 s. On 2026-12-24 the operator accepted a longer wait instead, [5 s](#times-with-the-relevance-index-of-find) |
| D4 | Should receipts survive `restore`, so that a load can be resumed on a restored database? | No, not here. Document that a restored database is not a target for resubmission |
| D5 | Should Cortex learn which records form a document and retire the missing ones itself? | No. It needs a new record field and migration. Keep the client explicit |
| D6 | Should a batch item and a single command share receipts? | Yes, as written |
| D7 | `revoke`, `withdraw` and `recompute` erase a cascade without a limit, and search slows down with the derived set. Fix them? | Write a separate spec. Decide it before derived records are used in bulk |
