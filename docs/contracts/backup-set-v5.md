# Backup set, format version 5

**Status:** PROPOSED with [SC-013 annex A1](../specs/SC-013-A1-sections-and-claims.md). Implementation: `src/bundle_set.ts`. Written by `export-set` and checked by `check-set`. **There is no command that restores a set yet**; [what it will have to do](#for-whoever-restores-a-set) is below.

```
echo '{"directory": "/backups/cortex-2027-01-01"}' | cortex export-set <scope.json> <database>
echo '{"directory": "/backups/cortex-2027-01-01"}' | cortex check-set <scope.json>
```

`export` and `restore` are as they were: one bundle of at most 4,096 records and under 8 MiB, versions 1 to 4. A part or a manifest given to `restore`, of this Cortex or of an earlier one, is `INVALID_BUNDLE`.

## Commands

**`export-set`** takes `directory`, a path where there is nothing, in a folder that exists, and optionally `history: true` to include the replaced texts. It answers `{"set_id", "parts", "records", "history_left_out", "watermark"}`. Retain the watermark and the ledger as with `export`.

- What it copies is one namespace at one instant. Other processes go on saving; they wait only while a private snapshot is taken, and 5 seconds at most: a snapshot that takes longer is left and tried again, three times in all, and then it is `SET_TOO_SLOW`. The copy itself waits up to a minute for its turn, and past that it is `DATABASE_BUSY`.
- The snapshot is `<database>.snapshot-<uuid>`, mode 0600, and holds only what the copy will carry, so nothing withdrawn before it. Parts are written into `.cortex-<uuid>.partial` beside the destination and take its name when the manifest is written. Both are removed at the end and on failure; if the process is killed, by the next `export-set` of the same database.
- `INVALID_INPUT` with `DESTINATION_EXISTS` or `DESTINATION_FOLDER_MISSING`; `UNAVAILABLE` with `DATABASE_MISSING`, `SET_NOT_WRITTEN` or `SET_TOO_SLOW`. In every case nothing is left at the destination.

**`check-set`** opens no database, writes nothing and answers `{"complete": true, "set_id", "exported_at", "parts", "records", "sections", "history_left_out", "watermark"}`. A set that is not whole is `INVALID_BUNDLE`, and `detail` starts with a code and names the number of the part, never what it holds:

| Code | What is wrong |
|---|---|
| `SET_MISSING` | There is no folder at that path |
| `SET_MANIFEST_MISSING`, `SET_MANIFEST_NOT_A_FILE`, `SET_MANIFEST_ALTERED` | No manifest; a link or a folder; cut, changed, of an unknown version, or its counts do not add up |
| `SET_PART_MISSING`, `SET_PART_NOT_A_FILE`, `SET_PART_ALTERED` | A part is not there; is a link or a folder; was cut or changed |
| `SET_PART_OF_ANOTHER_SET`, `SET_PART_REPEATED` | In its place there is a part of another copy, or another part of this one |
| `SET_PART_NOT_LISTED` | A file whose name starts with `part` that the manifest does not name |
| `SET_PART_INVALID` | The bytes are those of the manifest, but not what a copy can hold |

`SET_UNREADABLE` (`UNAVAILABLE`) is a file that the system does not let read. `SET_OF_ANOTHER_NAMESPACE` (`UNAUTHORIZED`) is a set of a namespace that is not that of the scope file. Files with any other name are ignored.

Whole means that every byte is the one that was written. The hashes have no key: they detect damage and mistakes, not a forgery. It does not mean that the copy is recent, nor does it look at whether the sections agree with each other.

## Files

```text
<directory>/            0700
  manifest.json         0600   written last
  part-00001.json       0600
  part-00002.json
```

Each file is one JSON object in UTF-8, with its fields in the order given here and no spaces, as `JSON.stringify` writes it, and a line feed. A reader writes again what it understood and compares: an extra field or another order is a changed file.

**Manifest:** `{schema_version: 5, kind: "set", set_id, namespace, exported_at, sections, history_left_out, parts: [{index, section, items, bytes, sha256}], watermark, sha256}`.

- `set_id`: a UUID, new in each export. `sections`: how many items of each section, all of them named, in the order below.
- `parts`: `index` goes from 1 without gaps, up to 32,768. `bytes` and `sha256` are the size and SHA-256 of the whole file. No file name is read from the manifest: it is `part-` and the index in five digits.
- `history_left_out`: replaced notes whose old text is not in the copy. `watermark`: that of the ledger at that instant (SC-007 annex A5, rule 9).
- `sha256`: over the JSON of every field before it.

**Part:** `{schema_version: 5, kind: "part", set_id, index, section, namespace, items}`. It holds 1 to 4,096 items of one section and is under 8 MiB. A section takes the parts it needs, one after another, and none if it is empty.

## Sections

`SECTIONS` in `src/bundle_set.ts` is the one list. In this order:

| Section | Item | Ordered by |
|---|---|---|
| `notes` | A record of bundle version 4: `{id, version, source_ref, observed_at, recorded_at, text, withdrawn_at, kind, project, entered_via, principal}`. One not in force has `version` 2 and `text` `null` | `id` |
| `replacements` | `{record_id, replaced_by, at}` | When it was written: the order of the versions |
| `departures` | `{record_id, how, reason_code, via, at}`: one or two for each note not in force | `record_id`, `how` |
| `history` | `{record_id, text}`, only with `history: true` | `record_id` |
| `claims` | `{claim_id, statement, threshold}`. `statement` is `null` when it came out of a note no longer in force | `claim_id` |
| `claim_refs` | `{claim_id, record_id, kind, group_id, derived_from}` | When it was written |
| `statement_sources` | `{claim_id, record_id}`: the notes a statement came out of | `claim_id`, `record_id` |
| `withdrawals` | `{withdrawal_id, reason_record_id, recorded_at}` | `withdrawal_id` |
| `withdrawal_sources` | `{withdrawal_id, record_id}` | `withdrawal_id`, `record_id` |

Order is that of the UTF-8 bytes, strictly increasing across the parts of a section. Not carried: the free reason of old corrections, and the `state` and `pending` of a claim, which are worked out from the rest.

Tables left out: `receipts` (answers and hashes of the requests of one instance), `proposal_outcomes` (a restore ends every pending proposal), `withdrawal_overrides` (a copy must not carry its own permission to bring back a withdrawn text), `cortex_meta` (new in each restore), and `namespaces`, `relevance_synced`, `fts_ns_*` and `rel_ns_*` (search indexes, made again). A table or column that is in neither list fails `tests/backup_set_export.test.ts`.

## What was withdrawn

A withdrawn note, what derives from it at any depth, the old versions of both and the statements that came out of any of them go without text. It is the same when the withdrawal was cut before it was recomputed, and when the database is older than its ledger. A stored text of a withdrawn note stops the export.

- A set does not know of a withdrawal made after it. The ledger and the watermark do, at restore.
- Text a person wrote again elsewhere is not recognised: in another note, in a `source_ref`, or in a statement that neither equals a note nor names it in `statement_from`.

## For whoever restores a set

`readManifest` and `readPart` of `src/bundle_set.ts` give the checked manifest and the items of each part, from the same bytes that were checked.

1. All or nothing: one transaction, over an empty target, with every part checked. The A5 gate goes before the first insert, with the manifest `watermark` as the carried one.
2. Notes named by the ledger, those they replaced and those derived from them come back withdrawn, whatever the set says, and so do the statements that came out of them. The texts that come back are compared with the marks of the ledger, `history` included.
3. The guards of the database fix the order of a replaced note: the note, what replaced it, its link, its old text, and then its departure.
4. A `null` statement stays withheld. Its sources are in `statement_sources`, and none is in force.
5. The state of every claim is worked out again, once the notes are as they are going to stay.
6. The references between sections are for the restore to check: a note, a claim or a withdrawal that is not in the set makes it invalid.
