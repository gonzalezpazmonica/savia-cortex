# SC-013 — Backups without the record limit: export in parts

**Status:** PROPOSED. Nothing here is implemented, scheduled or claimed. It amends nothing in force: [SC-006](SC-006-deterministic-first-slice.md) and [annex A5 of SC-007](SC-007-A5-withdrawal-manifest-restore.md) stay as written, and adopting this spec needs the owner to approve the amendments listed [below](#amendments-it-needs).

## Problem

An export is one JSON document of at most 4,096 records and 8 MiB. Saving has no such limit, so a namespace can outgrow its backup. `observe`, `batch` and `proposals accept` now warn before that, and `status` reports it, but there is still no checked way to back up a namespace over the limit.

## Decision: a set of parts

A backup becomes a directory: a manifest plus numbered part files. Each part is what an export is today (records, hashes, withdrawal manifest), within today's two limits. The manifest names every part by hash, and restore takes all of them in one transaction or none. No database schema change.

### Why not an incremental backup

- It is a chain: a base and every delta after it. One lost or damaged link spoils all later ones, so "a missing piece is rejected" turns into keeping the whole history.
- The base keeps the text of notes withdrawn after it was taken. Restore would have to apply later deltas and the ledger in the right order, and there would be two sources of truth for a withdrawal.
- It needs a change log or a cursor in the database: a schema migration and new state that can drift.
- What it saves is export time. Reading, serialising and hashing 100,000 notes took under 5 s in the measurement below. It can be added later on top of sets if that changes.

### Why not a consistent copy of the database file

- **Withdrawn text comes along.** Measured: after `revoke`, a copy made with the SQLite backup API still contained the text of the withdrawn note in its bytes. `VACUUM INTO` was not measured.
- The file holds every namespace, plus receipts and claims. An export is scoped to one namespace (SC-006).
- Restore would have to open a SQLite file it did not write, or trust its triggers and views.
- It ties the backup to the storage schema, and a truncated or swapped file still needs a manifest to be detected.
- It is larger: 550 MiB of database against 114 MiB of record JSON.

It remains the emergency measure the `export` refusal describes, with its caveat: an old file copy brings back notes withdrawn after it was made.

### Measurement behind these numbers

One run on 2026-12-24, 100,000 synthetic notes of 1 KiB, Node 22.23.2, 12 cores, load average between 30 and 60, so times are pessimistic and not a benchmark. Read, serialise and hash: 4.9 s. File copy with the backup API: 2.6 s. FTS5 index rebuild, the main cost of a restore: 277 s. One `revoke`: 0.7 s. Peak resident memory: about 105 MiB. Nothing of this spec was run; it does not exist.

## Operations

| Operation | Input | Output |
|---|---|---|
| `export-set` | `{"directory": <path that does not exist>}` | `{parts, records, watermark}` |
| `restore-set` | `{"directory": <path of a set>}`, empty target | `{restored}` |

`export` and `restore` stay as they are, limits included. MCP tools and schemas do not change.

## Format (schema version 3)

```text
<directory>/            0700
  manifest.json         0600
  part-00001.json       0600
  part-00002.json
```

- Part: `{schema_version: 3, kind: "part", set_id, index, namespace, records, record_hashes, withdrawals, withdrawal_hashes, sha256}`.
- Manifest: `{schema_version: 3, kind: "set", set_id, namespace, parts: [{index, records, bytes, sha256}], records, watermark, sha256}`.

## Rules

1. **One snapshot.** All parts and the watermark describe the database at one instant. Export takes a private snapshot (mode 0600) and cuts the parts from it, so writers wait only while the snapshot is taken. The snapshot holds the whole database, is deleted on success and on failure, and needs free space of about the size of the database. **The snapshot can contain withdrawn text:** like any copy of the database file, it can still hold the bytes of notes withdrawn before it was taken, and it keeps the text of notes withdrawn after. A snapshot left by a killed export keeps that text until it is removed.
2. **Parts.** Records are in strictly increasing id order (UTF-8 bytes) across the whole set. Each part holds 1 to 4,096 records and under 8 MiB. A namespace with no records gives a manifest with no parts. `withdrawals` of a part names exactly the withdrawn records of that part.
3. **Set identity.** `set_id` is new on every export. A part hash covers it and the manifest lists the part hashes, so parts of two exports cannot be mixed.
4. **Publish last.** Export writes into a temporary sibling directory, flushes files and directory, writes the manifest last and renames. It refuses an existing destination. An interrupted export leaves nothing at the destination.
5. **Complete or rejected.** Restore fails with `INVALID_BUNDLE` when the manifest is missing or altered; when a listed part is missing, altered, truncated, duplicated or from another set; when a `part-*.json` exists that the manifest does not list; or when counts or id order do not hold. `detail` names the part index, never content.
6. **One transaction.** Restore validates and inserts each part from the same bytes, inside one transaction over an empty target. Any failure, including a crash, leaves no record and no receipt.
7. **Withdrawn stays withdrawn.** A5 rules 4 to 12 apply to the set as to a bundle: the ledger and `CORTEX_WITHDRAWAL_WATERMARK` are required, the gate runs before the first insert, the manifest watermark is the carried one, and every record named by a part or by the ledger is restored without text. There is no flag to skip it.
8. **Bounded input.** At most 32,768 parts. File names are built from the index, never read from the manifest. Parts and manifest must be regular files, not links. Memory does not grow with the number of parts.
9. **Scope.** As SC-006: a set holds one namespace; a set of another namespace is refused.
10. **Existing backups.** v1 and v2 files restore with `restore`, unchanged, with no conversion. An older build rejects a part or a manifest (version 3), so it cannot restore a piece of a set by mistake.
11. **Warnings.** Once `export-set` exists, the refusal of `export` and the capacity warnings point to it.

Like today's bundle, the hashes are unkeyed: they detect damage and mistakes, not forgery.

## Acceptance criteria

Dataset D: 100,000 synthetic notes of 1 KiB of random text in one namespace, 1,000 of them withdrawn before the export, plus 1,000 notes in a second namespace. The receipt records machine, Node version and load. Network denied. Each test fails before the implementation.

| ID | Test on D | Expected |
|---|---|---|
| S13-1 | `export-set` | Succeeds within 60 s. At least 25 parts, each at most 4,096 records and under 8 MiB. Set at most 200 MiB |
| S13-2 | Peak resident memory of `export-set` and of `restore-set` | At most 512 MiB each |
| S13-3 | `observe` in a loop from another process during `export-set` | No failure; no call waits more than 5 s |
| S13-4 | `restore-set` into a new instance with ledger and watermark | Within 10 min. 100,000 records; a digest over `(id, version, source_ref, observed_at, recorded_at, text)` in id order equals the source's; the 1,000 withdrawn have no text and no search hit |
| S13-5 | Withdraw 1,000 more after the export, carry the ledger, restore the earlier set | All 2,000 have no text and no search hit |
| S13-6 | Remove each part in turn; remove the manifest | Every case `INVALID_BUNDLE`; target with 0 records and 0 receipts; no ledger file created |
| S13-7 | Truncate a part; flip one byte; swap in the same part of a second export; duplicate a part; add an unlisted one; replace one with a link | Same outcome as S13-6 |
| S13-8 | Damage only the last part | Same outcome: everything inserted before it is rolled back |
| S13-9 | Kill `restore-set` at 20 random moments | The target is empty or complete, never partial |
| S13-10 | Kill `export-set` at 20 random moments | No destination directory, or a complete one; no snapshot file left after the next run |
| S13-11 | No ledger; ledger older than the watermark; no watermark | `UNAVAILABLE` with the A5 codes; target empty |
| S13-12 | Restore with the scope of the second namespace; inspect the set | Refused; no record of the second namespace in any file |
| S13-13 | Committed v1 and v2 fixtures through `restore` | Same results as before the change |
| S13-14 | A part of a set given to `restore` | `INVALID_BUNDLE` |

## Amendments it needs

- SC-006 operation contract: the two operations, and version 3 as a supported version for `restore-set` only.
- SC-007 annex A5: rule 3 admits version 3; rules 1 and 2 apply per part.

## Open points for the operator

- The time limits (60 s export, 10 min restore) come from one run on a loaded machine. Confirm or tighten them with the first receipt.
- Whether sets should also cover claims and receipts. Today's export does not, and this spec does not add them.
- Encrypting the set at rest is out of scope; file modes are the only protection, as today.

## Estimate

For planning only, tests and review included: format and `export-set` 1.5 days; `restore-set` and gate 2 days; 100,000-note acceptance run and receipt 1 day.
