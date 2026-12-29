# SC-025 annex A1 — Incremental import

**Status:** PROPOSED · **Changes:** [SC-025](SC-025-source-registry.md), [SC-010 annex A1](SC-010-A1-folder-import.md) · **Implementation:** `src/import.ts`, `src/sources.ts` · **Contract:** [sources-v0](../contracts/sources-v0.md)

## What changes

- `cortex import` keeps each file as a source (domain `import:<name>`), written in the same transaction as its notes. A file whose hash is the one in force, with every note it gave still in force, is not cut again. One that was not taken whole is recognised by a keyed hash (`import.key`, outside the database), and what the summary said of it is said again.
- Which files hold a note is what the registry says; `source_ref` only for a note the registry does not know. A file that is gone gets a revision with reason `gone` and no notes. A file that is there and cannot be read protects every note it holds.
- Where a note is cut depends on its spacing; what is compared does not. The note in the folder is taken from its headings and words before it is cut. A stored note is only its header and its words: its markup is not read again. Chunks that say the same as some notes, in the same order and under the same headings, are those notes, however each side was cut: in the same file, in a renamed one, in a copy, or in two new files, which are stored once. Another order of the sections, headings or blocks that a note holds, or of the parts of a long section, is a change, and so is text under another of two headings of the same name. A section that did not change keeps its note when another one is edited.
- A section is its file and its place in it, under its headings, with its text. A new chunk is already stored when a note, stored or entering, has the same header and words. Words that notes of another cut say count for another file, not for another section of the same one: editing one of two equal sections, with other spacing, gives that section notes of its own. When stored notes say a section in more than one way, all of them stay.
- The line that repeats the title may or may not be among the words of a note: it is read both ways.
- A heading that repeats the title of the note, whatever its spaces and capitals, is told by the header of each chunk; with nothing under it, it is no chunk of its own.
- ", parte N de M" at the end of a title is part of the title when the person wrote it. A stored note does not say who wrote it. When what it says is compared, it is taken as a part of a split only together with all the others, and when no two in a row would have fitted in one chunk. To decide which note replaces which, the number is left out of a new chunk only if the import put it there; a stored note keeps its number when something that enters from its file is headed the same, number included.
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
- A chunk that replaces another is also asked for the withdrawn texts inside it, as [any correction](SC-008-A6-undoing-unions.md). What the person withdrew holds the file until they name it; what an import retired is in the file again, so the yes to the summary, which says it, is enough.
- In a new note a withdrawn chunk is still recognised only whole, because its text is erased: if other spacing moved the cut, its file is held, and under a new name the summary only warns.
- The memory keeps no order between notes. Sections of a long file that are separate notes can change places and nothing is stored: each note says what it said.
- Notes that the person numbered ", parte 1 de M" to "M de M", with the size an import would have cut, are read as parts of one section.
- A stored note does not say who numbered it: deleting "Obra, parte 1 de 3" and adding "Obra", with other text, keeps the old one as history of the new one.
- Spaces are ignored everywhere, also the indentation that nests one item of a list under another. One exception counts as a change: a tab inside a heading of a note saved in parts, whose header holds "?" for it.
- A section can end up stored in pieces of different cuts, which a later change of spacing does not put together: a note stored before says nothing of how long its part was with the new spacing, and notes numbered by the person look the same. The import that brings it about says so ("AVISO: … un apartado que queda guardado en partes de cortes distintos"). Which file is in that case is found by comparing it with the notes it will hold as the next import would: each of its chunks has to be said, with no note left over. It can warn where nothing moves later. Three ways there, each with a test that fixes what happens today:
  - A part is kept, or shared with an equal section, with the size it had, beside one that would now fit with it. Then one change of spacing back can store the whole section again: in the test, 1 note to save and 2 to retire, once: what is saved then stays.
  - A file repeats another for a while and then differs, and the other one is cut otherwise: the common part counts for both. At the next change of spacing of the second file, in the test, 1 note to save, which replaces its own one, and none to retire.
  - Two files are equal and short enough to be one note; then one gets a line as the spacing of both changes, and is cut in two: its first section counts as said by the note of the other one, which says both sections. At the next change back, in the test, 1 note to save and 1 to retire, without history.
  - What such a change of spacing retires does not come back, as anything an import retired. A later edit of another section that cuts the note as before can leave out of the memory a section that nobody touched: it is told under "No vuelven", not as a matter of spacing.
- A block of text moved between two sections with the same title and the same headings above, when the two are kept as separate notes, is not seen: every note still says what it said.
- A note that holds several sections, one of them edited in an import that also cuts it in another way, is retired and its sections are stored again, without history.
