# SC-025 annex A1 — Incremental import

**Status:** PROPOSED · **Changes:** [SC-025](SC-025-source-registry.md), [SC-010 annex A1](SC-010-A1-folder-import.md) · **Implementation:** `src/import.ts`, `src/sources.ts` · **Contract:** [sources-v0](../contracts/sources-v0.md)

## What changes

- `cortex import` keeps each file as a source (domain `import:<name>`), written in the same transaction as its notes. A file whose hash is the one in force, with every note it gave still in force, is not cut again. One that was not taken whole is recognised by a keyed hash (`import.key`, outside the database), and what the summary said of it is said again.
- Which files hold a note is what the registry says; `source_ref` only for a note the registry does not know. A file that is gone gets a revision with reason `gone` and no notes. A file that is there and cannot be read protects every note it holds.
- Chunks that say the same under the same headings, cut in another way because of spacing, are the same notes.
- A changed chunk **replaces** the old one, which stays as its history (SC-008 annex A5, `outdated`), instead of retiring it. They correspond when, in one file, one chunk leaves and one enters under the same headings, or with the same text under them. Otherwise, and for a chunk that only leaves, it is retired as before; the summary names those files.
- Going back to a replaced text replaces again. A replaced text was not withdrawn, so it is no longer refused. A retired one still is.
- Support does not move to the new note. The summary says before the yes how many claims lose one and how many stop being given; both numbers are part of what the yes confirms.
- A file left partly or wholly out is kept with a closed reason and without plain hash. The table `source_reasons` holds the reason, `source_seals` the keyed hash and what to say of the file.
- A change of the registry alone (a renamed file, other spacing) also waits for a yes.

The three assertions of `tests/import.test.ts` that fixed that a changed chunk retires the old note are changed: `2 retirados` is now `1 retirados`; an undone edit "se sustituyen" instead of "se retiran 1 trozos sin nada en su lugar"; and `Trozos a retirar: 1` is `0` for a changed note.

## Why

Correcting keeps the history and only retiring erases. Importing again did the opposite, and compared every file each time.

## What is lost

- A replaced text stays in the database until its note is withdrawn. What must not be kept has to be withdrawn, not edited out.
- Retiring a note (the file is gone) erases its history too.
- A note rewritten from top to bottom under the same headings counts as a correction of the old one.
- A memory imported before this has no sources: every file is cut until the first yes that follows.
- An import writes to the registry, which is not in `export`: after a restore every file is cut once more.
- Without `import.key`, files with something left out are cut again, once.
- A file renamed and given other spacing in the same import, with a chunk near the size limit, is not recognised: its notes are retired and stored again.
