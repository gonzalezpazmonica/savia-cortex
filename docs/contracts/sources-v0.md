# Source registry, version 0

**Status:** PROPOSED with [SC-025](../specs/SC-025-source-registry.md). Code with tests, not reviewed.

A source is a document that notes come from. The registry says which one, which version of it was read and which notes
came out of it. The document stays where it is: Cortex keeps data about it, never its content.

## Commands

`cortex sources <register|link|list|show> <scope.json> <database>`, with one JSON object on standard input and one on
standard output. `register` and `link` write and take an `idempotency_key`. `list` and `show` only read, and do not
create a database. There is no MCP tool for any of them.

A source is its **space** (the namespace of the scope), its **domain** (up to 128 bytes) and its **resource** (up to
2048 bytes). Domain and resource are compared byte for byte. The resource is opaque: a web address, a path or `..` is
kept as written, and nothing opens, follows or resolves it. No error repeats it.

### register

| Field | | |
|---|---|---|
| `domain`, `resource` | required | |
| `state` | required | `received`, `partial`, `rejected` or `no_access` |
| `content_sha256` | required with `received`, not allowed with `no_access` | 64 lowercase hex digits, computed by the caller |
| `content_date` | optional | the date of the content, `YYYY-MM-DDTHH:MM:SSZ` |
| `allowed_scope` | optional | an opaque label, up to 128 bytes, of what the source may be used for |
| `idempotency_key` | required | do not derive it from the content: it is stored as given |

Reply: `{source_id, revision, new_revision, updated}`. The same source always has the same `source_id`.

- A revision is a content. Another hash, by a single byte of the document, is a new revision. Going back to an earlier
  content is a new revision too.
- The same hash as the revision in force makes no revision. A `state`, `content_date` or `allowed_scope` that differs is
  written on that revision and named in `updated`. A field that is not given stays as it was.
- Without a hash, a revision is the same only as one that never had a hash and has the same state.
- What is not known is `null`.

A repeated command with its key answers what it answered and writes nothing. The same key with other data, another hash
included, is `CONFLICT`. So is a command whose hash was erased since (see [Withdrawals](#withdrawals)): it can no
longer be compared.

### link

`{source_id, revision, notes: [{record_id, expected_version}], idempotency_key}`, up to 20 notes of the same space. All
are linked or none. Reply: `{source_id, revision, linked}`, the number of links that were not there. Errors:
`NOT_FOUND` (source, revision or note), `STALE_VERSION`, `ALREADY_REVOKED` (the note is not in force).

### show

`{source_id}` or `{domain, resource}`. Reply:

```json
{"source_id": "…", "domain": "actas", "resource": "acta-1",
 "current_revision": {"revision": 2, "content_sha256": "…", "content_date": null, "allowed_scope": null,
                      "state": "received", "recorded_at": "2026-12-28T09:00:00.000Z"},
 "notes": [{"record_id": "…", "version": 1}],
 "earlier_notes": [{"record_id": "…", "version": 1, "revision": 1}]}
```

`notes` came from the revision in force; `earlier_notes` only from a revision before it. Only notes in force are there.

### list

`{limit?, after?}`, at most 100 a page, in the order in which sources were registered. Reply:
`{sources: [{source_id, domain, resource, revision, state, notes, earlier_notes}], next}`, where `notes` and
`earlier_notes` are counts of notes in force and `next` is the `after` of the next page, or `null`.

## What `cortex import` writes

[SC-025 annex A1](../specs/SC-025-A1-incremental-ingestion.md), PROPOSED. After its yes, `cortex import` registers each
file of the folder, in the transaction of its notes: domain `import:<name of the folder>`, resource the path inside it.
The revision holds the notes the file has now. `show` and `list` add `reason` to a revision that is not whole:

| `state` | `reason` | |
|---|---|---|
| `received` | none, or `repeated` | read and held whole; `repeated`: a section is the same as another one and is kept once |
| `partial` | `secret`, `withdrawn`, `held`, `interrupted` | something of the file is not in the memory, or the load stopped half way |
| `rejected` | `secret`, `withdrawn`, `empty`, `hidden`, `link`, `not_markdown`, `too_large`, `binary`, `path_too_long` | nothing of it was taken |
| `rejected` | `gone` | the file is no longer in the folder: it holds no note from then on. Earlier revisions keep their links |
| `no_access` | `unreadable` | it could not be read; what came from it before stays |

A file that is there and cannot be taken (`unreadable`, `too_large`, `binary` and the like) makes and takes no link:
what it gave before is in `earlier_notes`, and the next import still counts it as that file's.

Only a `received` revision keeps the hash. A `partial` or `rejected` file that was read is recognised by a seal, the hash
keyed with `import.key` of the state directory, kept with what the summary says of it (line and kind of what looked like
a secret, and which withdrawn notes were found). No text. Without that key the file is read again.

## Withdrawals

- A withdrawn note is not named and not counted. Nor is one replaced by a correction: the link stays with the old note,
  and the note that replaced it is linked only if `link` says so.
- When a note of a source is withdrawn, by any command, the hash of its revision takes the keyed form of
  [SC-014](../specs/SC-014-withdrawn-content-seen-again.md) in the same transaction, and so does every revision of the
  space with that content. From then on the database alone does not say whether a given document was that one, and
  `content_sha256` is `null`. With the key, `register` still recognises the content, and keeps it keyed wherever it
  appears again in that space.
- Without the withdrawal key at that moment, the withdrawal applies (`WITHDRAWAL_NOT_MARKED`) and the hash is erased.
  It cannot be recognised later: registering that content makes a new revision, kept in plain.
- While a space has keyed or erased hashes and the key is missing, unreadable or another one, `register` with a hash
  fails with `WITHDRAWAL_KEY_MISSING`, `WITHDRAWAL_KEY_UNREADABLE` or `WITHDRAWAL_KEY_CHANGED`. `list`, `show`, `link`
  and `register` without a hash go on.

## Limits

- `export` and `restore` do not carry the registry.
- The resource, the domain and the links of a withdrawn note stay in the database: they say that a note came from that
  source, not what it said.
- The other space keeps its own hashes: a withdrawal in one does not key those of another.
- Cortex cannot tell whether the hash a caller gives is that of the document.
