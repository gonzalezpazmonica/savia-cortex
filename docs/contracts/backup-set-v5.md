# Backup set, format version 5

**Status:** PROPOSED with [SC-013 annex A1](../specs/SC-013-A1-sections-and-claims.md) and [annex A2](../specs/SC-013-A2-new-sections.md). Implementation: `src/bundle_set.ts`. Written by `export-set`, checked by `check-set` and put back by `restore-set`. How to use them, step by step: [the guide](../guides/backup-sets.md).

```
echo '{"directory": "/backups/cortex-2027-01-01"}' | cortex export-set <scope.json> <database>
echo '{"directory": "/backups/cortex-2027-01-01"}' | cortex check-set <scope.json>
echo '{"directory": "/backups/cortex-2027-01-01"}' | CORTEX_WITHDRAWAL_WATERMARK=<latest> cortex restore-set <scope.json> <new database>
```

`export` and `restore` are as they were: one bundle of at most 4,096 records and under 8 MiB, versions 1 to 7. A part or a manifest given to `restore`, of this Cortex or of an earlier one, is `INVALID_BUNDLE`.

## Commands

**`export-set`** takes `directory`, a path where there is nothing, in a folder that exists, and optionally `history: true` to include the replaced texts and `control_questions: false` to leave the control questions out. It answers `{"set_id", "parts", "records", "history_left_out", "watermark"}`, and `"control_questions"`, how many it carries, when it carries any. Retain the watermark and the ledger as with `export`.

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

Whole means that every byte is the one that was written. The hashes have no key: they detect damage and mistakes, not a forgery. It does not mean that the copy is recent, nor does it look at whether the sections agree with each other: `restore-set` does.

**`restore-set`** takes `directory` and answers `{"set_id", "restored", "history", "claims"}`: the notes, the old texts and the claims that came back. All or nothing, in one transaction. A target that holds anything is `TARGET_NOT_EMPTY`.

- It asks for what `restore` asks: the withdrawal ledger beside the target and `CORTEX_WITHDRAWAL_WATERMARK`, with the codes of SC-007 annex A5. The ledger has to reach the watermark of the manifest too. There is no option to skip it.
- A set that is not whole is refused with the codes above. `SET_SECTIONS_DISAGREE` (`INVALID_BUNDLE`) is one whose parts are right, but where one section speaks of a note, a claim or a withdrawal that another does not have, or says otherwise. `SET_LINKS_MISSING` (`INVALID_BUNDLE`) is one whose links speak of something that is not in the copy: `detail` names each missing identifier by its table, up to 20. No link is dropped or made up, and nothing is restored.
- `WITHDRAWN_BEFORE` lists in `record_ids` the notes, old texts, claims, sources and intentions that hold a text withdrawn under another identifier; a source, in its domain, resource or allowed scope, and an intention in the project or the kind that a condition waits for. The answer is that of `restore`: `--keep <id>` for each one, a claim by its `claim_id` and a source by its `source_id`, an intention by its `agenda_id`; or `--skip-withdrawal-check`.
- As with `restore`, every pending proposal of the store in `CORTEX_PROPOSALS_DB` ends.
- While it runs, the other commands on that database wait, and then fail with `RESTORE_IN_PROGRESS` or `DATABASE_BUSY`. If it is killed the target is empty or complete, and the same command does the rest: on a complete one it answers `TARGET_NOT_EMPTY`. After a cut the first command has to be one that can write, `restore-set` itself for example: one that only reads may be refused until then.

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
| `set_aside` | `{record_id, with, via, at}`: a note in force that is set aside (SC-017), `with` being itself, or the note it derives from if it came from a bundle | `record_id`, `with` |
| `unions` | `{record_id, sentences: [{record_id, version, sentence}]}`: every note in force or replaced that took the place of two or more, and which sentence of which note each of its own is (SC-024). `sentences` is `null` for one written by hand, and empty when they should be there and are not | `record_id` |
| `claims` | `{claim_id, statement, threshold}`. `statement` is `null` when it came out of a note no longer in force | `claim_id` |
| `claim_refs` | `{claim_id, record_id, kind, group_id, derived_from}` | When it was written |
| `statement_sources` | `{claim_id, record_id}`: the notes a statement came out of | `claim_id`, `record_id` |
| `withdrawals` | `{withdrawal_id, reason_record_id, recorded_at}` | `withdrawal_id` |
| `withdrawal_sources` | `{withdrawal_id, record_id}` | `withdrawal_id`, `record_id` |
| `saved_order` | `{of, id}`, `of` being `note` or `claim`: every note and then every claim, in the order they were saved. Empty with at most one of each | When it was saved |
| `criteria` | `{criterion_id, principal, text, rule, hash, state, via, approved_at, changed_at}` (SC-029). One that names a text that was withdrawn is not in the copy | When it was approved |
| `dependencies` | `{dependent_id, condition_id, condition_version, group_id, recorded_at}` | When it was written |
| `sources` | `{source_id, domain, resource, recorded_at}` | When it was written |
| `source_notes` | `{source_id, revision, record_id, version}` | When it was written |
| `source_revisions` | `{source_id, revision, content_hash, erased, content_date, allowed_scope, state, recorded_at}`. The hash of a content has the keyed form, or is `null` with `erased` 1, if a note that came from it was withdrawn | When it was written |
| `source_reasons` | `{source_id, revision, reason}`: why `cortex import` did not take a file whole | When it was written |
| `source_seals` | `{source_id, revision, seal, told}`: the keyed hash by which it knows that file again and, in codes and identifiers, what it said of it | When it was written |
| `agenda` | `{agenda_id, record_id, version, type, match_by, conditions, expires_at, recorded_at}`: an intention, whose text is its note. `conditions` is the JSON that the table holds | When it was written |
| `agenda_outcomes` | `{agenda_id, position, how, proof_id, reason_code, recorded_at}`: how it was closed or opened again | When it was written |
| `agenda_deferrals` | `{of, id, position, until, seen, recorded_at}`: what was put off, `seen` being marks of what was asking then | When it was written |
| `reviews` | `{record_id, position, answer, kind, date, via, recorded_at}`: what was answered about the date of a note (SC-034). A copy made before has no such section and is still read | When it was written |
| `validity` | `{record_id, scope, allowed_use}`: where a note holds and what it may be used for ([SC-036](../specs/SC-036-conditions-of-use.md)). `scope` is the text of its JSON pairs; either may be `null`, not both; a key or a value that is a withdrawn text is copied as `(hidden)`. A copy made before has no such section, neither in its manifest nor among its parts, and is whole without it | When it was written |
| `research` | `{research_id, question_id, version, recorded_at}`: the file of an inquiry, whose question is a note | When it was written |
| `research_links` | `{research_id, position, role, ref_id, version, about, says, test_id, after_id, recorded_at}`: what the file points at | When it was written |
| `research_reopenings` | `{research_id, position, claim_id, record_id, version, recorded_at}` | When it was written |
| `entities` | `{entity_id, class, merged_into, recorded_at}`: a thing with a name ([SC-032](../specs/SC-032-named-things.md)). This section and the two below are in the manifest only when they have something. A class that says a withdrawn text goes as `cosa` | When it was written |
| `entity_names` | `{entity_id, name, recorded_at}`. One that holds a withdrawn text is left out | When it was written |
| `entity_exclusions` | `{entity_id, record_id, recorded_at}`: the notes that are not about a thing | When it was written |
| `control_questions` | `{id, question, read, expected, absent, principal, recorded_at}` (SC-035): `expected` and `absent` are JSON lists of identifiers. Optional: it is in the manifest only when it has something. One that says a text that was withdrawn is not in the copy | When it was written |

Where it names a field, order is that of the UTF-8 bytes, strictly increasing across the parts of a section. Not carried: the free reason of old corrections, the `state` and `pending` of a claim, which are worked out from the rest, and how many applications of a criterion were undone (`forgiven`), which goes with the receipts.

Tables left out: `receipts` (answers and hashes of the requests of one instance), `proposal_outcomes` (a restore ends every pending proposal), `withdrawal_overrides` (a copy must not carry its own permission to bring back a withdrawn text), `cortex_meta` (new in each restore; the unions nobody has looked at, which it also notes, are those with empty `sentences`), and `namespaces`, `relevance_synced`, `fts_ns_*` and `rel_ns_*` (search indexes, made again). A table or column that is in neither list fails `tests/backup_set_export.test.ts`.

## What was withdrawn

A withdrawn note, what derives from it at any depth, the old versions of both and the statements that came out of any of them go without text. It is the same when the withdrawal was cut before it was recomputed, and when the database is older than its ledger. A stored text of a withdrawn note stops the export.

- A set does not know of a withdrawal made after it, and keeps that text until it is deleted. The ledger and the watermark do, at restore.
- Text a person wrote again elsewhere is not recognised at the export: in another note, in a `source_ref`, or in a statement that neither equals a note nor names it in `statement_from`. The restore recognises a whole text that was withdrawn, by its mark, in notes, history, statements, what names a source and what an intention waits for.

## What a restore does

1. Every part is read once, and what is written comes from the very bytes that were checked. Memory does not grow with the number of parts, except for the claims and the revisions of the sources, which are held until all have been read: changed pages go to the file as they come, and the journal of SQLite takes them back if it fails or is cut.
2. Notes that the ledger names as withdrawn, those they replaced and those that derive from any note no longer in force come back withdrawn, whatever the set says. It is known before the first text is written, so none of theirs reaches the file. A note that the ledger names only as replaced comes back as replaced, without text. What the set does not state of them is `null` or `unknown`.
   A note set aside comes back set aside, and what derives from one withdrawn since comes back withdrawn. The notes of a union that the ledger says was undone come back in force if the copy has their text (`history: true`), set aside if the union was; without it they stay as replaced. A union that does not say, or says wrongly, where its sentences come from comes back set aside, with the warning `UNION_NOT_CHECKED`. A criterion that names a text withdrawn since is left out, as is a name of a thing or a control question that says one; a class that says one is written as `cosa`.
3. A statement that came out of a note no longer in force is not written. A `null` statement stays withheld; if all of its sources are in force the set is not valid.
4. The state of every claim is worked out from its references, once the notes are as they are going to stay.
5. The hash of a content that a withdrawn note came from is not written: it takes the keyed form, in every source that has it, so that the content is still known as withdrawn. Without a key it is left out.
6. Notes and claims take the place they had among each other. The links between them are written after the replacements, because writing one of those moves the conditions of a note.
7. The search indexes, the ledger lines that were missing and the restore mark go in the same transaction. The ledger files are written just before it ends, and only then.
