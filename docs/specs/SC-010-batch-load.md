# SC-010 — Batch load

**Status:** PROPOSED · **Version:** 0.1 · **Implementation:** none · **Depends on:** SC-006, [SC-007 annex A5](SC-007-A5-withdrawal-manifest-restore.md); relates to [SC-007 annex A1](SC-007-A1-source-withdrawal-slice.md) and [SC-008](SC-008-mcp-proposals.md)

This spec is not approved. Nothing here is implemented, scheduled or claimed.

## Problem

Loading 2503 public sections took more than 15 minutes, because each `cortex observe` starts a process. There is also no way to replace a changed document in one step: between `observe` and `revoke` a reader sees both versions, or neither.

A local probe on synthetic sections of about 2 KB, meant for sizing only:

| Path | Time |
|---|---|
| One CLI `observe`, empty database | about 0.45 s |
| One CLI `observe`, 2503 records already stored | about 0.71 s |
| 2503 observations in one process, one commit each | 38.7 s |
| 2503 observations in one process, one transaction | 2.9 s |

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

All shapes and limits are validated before the database is opened. Inside the transaction, the first failing item rolls everything back. The error keeps today's code and adds the position, never text or keys: `{"error":"CONFLICT","item":{"list":"observe","index":12}}`.

Within one batch, a repeated `idempotency_key` in the same list, or a `record_id` retired twice, is `INVALID_INPUT`. Records that derive from retired ones are withdrawn once, after all items, in the same transaction.

The withdrawal ledger rules of annex A5 apply unchanged. The ledger is appended once, before `COMMIT`, and if it cannot be read or written the whole batch fails with the same code and `detail` as `revoke`. A batch with only observations adds nothing to it.

One existing residue remains, as with `revoke` today: a crash between that append and `COMMIT` leaves the old record active and listed in the ledger. Resubmitting the batch retires it.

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

At the measured rate, 500 items hold the write lock for under a second, inside the 3 s that the read-only MCP server waits. A client splits a larger load into several batches. Only each batch is atomic.

### Resuming after a crash

A killed batch leaves either all of it or none. The client resubmits its batches from the first one, byte for byte: committed batches replay their receipts, and the rest apply. Cortex keeps no cursor and no job state. A client that lost the response gets the same receipts again.

This does not survive `restore`: bundles carry no receipts. Resubmitting onto a restored database duplicates the observations, or fails as a whole if the batch retires a record that is already retired.

### A document that changes

The client sends one batch with the new or changed sections in `observe` and the replaced or removed ones in `retire`, using the `record_id` values from earlier receipts. Unchanged sections are not sent. The new version enters and the old one leaves in the same commit.

- Retirement has the effects of `revoke`: the text is erased and unindexed, derived records go with it, and the withdrawal ledger records it.
- A claim that cites a retired record stops counting it. Support does not move to the new record: the operator states it again.
- Cortex does not infer which records belong to a document. Matching on `source_ref` could retire records the client did not mean to.
- The replacement of one document must fit in one batch.

## Relation with SC-008

`batch` is an operator command of the local CLI, like `observe` and `revoke`. It adds no MCP tool, creates no proposal, and accepts none. The SC-008 quota of pending proposals does not apply to it. MCP clients still propose one change at a time. SC-008 is unchanged.

## Out of scope

Declarative synchronisation of a document or folder, parsing documents into sections, batches over MCP, batch claims or source withdrawals, streaming input, and any change to export or restore.

## Acceptance criteria

Each is a test that fails before the implementation and passes after it, offline, on synthetic data, except B1, a recorded run.

| ID | Check | Expected |
|---|---|---|
| B1 | Load 2503 sections of about 2 KB with `cortex batch`, on the machine that runs the G1 acceptance | 6 processes, 6 commits, 2503 records, total wall time ≤ 60 s. Time recorded next to the single-`observe` baseline |
| B2 | Batch of 500 whose last item conflicts, is stale or is missing | Error names list and index. Records, receipts, ledger and search hits are unchanged |
| B3 | 501 items, stdin over 8 MiB, unknown key, repeated key, `record_id` twice, expired identity | The typed error. The database file is not created |
| B4 | Kill the process before `COMMIT`, then after `COMMIT` and before the response. Resubmit | Before: nothing applied, then applied once. After: same receipts, `replayed: true`, no new record |
| B5 | Run a 6-batch load, kill it in the fourth, resubmit all six | Exactly one record per item |
| B6 | Replace 3 sections of a 10-section document | 3 new records searchable, the 3 old ones without text, 7 untouched |
| B7 | Search from another process while B6 is paused before `COMMIT`, and again after | Only the old set, then only the new set |
| B8 | A record observed by `cortex observe`, then the same key and payload in a batch, and the reverse | One record, the same receipt |
| B9 | Text A, then B, then A again, with keys built as the client rules say | Three records, only the last one active. A repeated first key answers `state: "withdrawn"` |
| B10 | Retire a record that is the only support of a claim and the origin of a derived record | The claim is not served as `current`. The derived text is gone |
| B11 | Export, retire in a batch, then restore that bundle with the current ledger and the `watermark` of the batch response | The retired text does not come back |
| B12 | MCP searches in a loop during a load of 6 full batches | No `UNAVAILABLE` |
| B13 | Batch with retirements over a ledger with a malformed line | `WITHDRAWAL_LEDGER_UNREADABLE`, nothing applied |
| B14 | stderr of every failure above | Codes and positions only |

## Open decisions for the owner

| # | Question | Recommendation |
|---|---|---|
| D1 | All-or-nothing batch, or apply the good items and report the bad ones? | All-or-nothing, as written. Partial success would need the client to reconcile, and breaks the document replacement |
| D2 | `export` stops at 4096 records or 8 MiB per namespace, and retired records count. With 2503 sections, 1594 replacements make the namespace impossible to export | Write a separate spec for larger or paged export before using replacement on a live corpus. This spec changes no export limit and does not refuse such a load |
| D3 | 500 items per batch, or more? A document with more changes cannot be replaced in one step | Keep 500. Raise it only with a measured lock time under the reader's 3 s |
| D4 | Should receipts survive `restore`, so that a load can be resumed on a restored database? | No, not here. Document that a restored database is not a target for resubmission |
| D5 | Should Cortex learn which records form a document and retire the missing ones itself? | No. It needs a new record field and migration. Keep the client explicit |
| D6 | Should a batch item and a single command share receipts? | Yes, as written |
