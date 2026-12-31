# SC-025 — Registry of sources

**Status:** PROPOSED (2026-12-28). Code with its tests, not reviewed; no acceptance is claimed and no cycle grant covers it. **Depends on:** SC-006, [SC-014](SC-014-withdrawn-content-seen-again.md). Contract: [sources-v0](../contracts/sources-v0.md).

## What changes

- `source_ref` of a note is free text: Cortex cannot tell that two notes come from one document, which version of it was
  read or whether it changed. Three new tables hold sources, their revisions (hash of the content, date, allowed scope,
  state) and the notes linked to each. New commands: `cortex sources register|link|list|show`.
- A withdrawal also acts on the registry, in its own transaction: the hash of the content a withdrawn note came from
  takes the keyed form of SC-014, or is erased when there is no key.
- The database number goes from 3 to 4.

## Why

Reading again only what changed needs a stable identity and a hash per version. A plain hash of a document from which
something was withdrawn lets anyone with the file check a candidate document against it, which SC-014 closes for note
texts and receipts. An older program does not know the registry and would leave that hash in plain, so it must not open
the database: hence the new number. The tables are created at every open for writing, whatever the number says, so a
database given the same number by another change gets them too.

## What is lost

- A database opened once by this version no longer opens with an earlier one.
- After a withdrawal the hash cannot be read back, and without the key it is gone for good.
- With keyed hashes and no key, content cannot be registered in that space.
- The registry is not in `export`: after a restore it starts empty.
