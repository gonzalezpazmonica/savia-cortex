# Start with your notes: `cortex import`

A new memory is empty. `cortex import` brings in a folder of Markdown notes, with or without front matter. It uses the scope file and database of [the local guide](local-claude-code.md). It runs on your machine, with no model and no network.

## 1. Look first

```sh
npm run cortex -- import ~/notes ~/cortex-home/scope.json ~/cortex-home/cortex.sqlite
```

This saves nothing. It prints, in Spanish:

- how many notes enter, and which are split and into how many chunks;
- which files are skipped, and why;
- which lines look like a password or a key, by file and line number (never the text);
- how full the backup will be.

Long lists stop at 30 lines and say how many are missing; `--all` shows them.

## 2. Say yes

At a terminal the command asks, and only `sí` saves; if a note or the memory changed while it was waiting, nothing is saved and you run it again. Without a terminal (an assistant running it, a script) it prints a value to repeat:

```sh
npm run cortex -- import ~/notes ~/cortex-home/scope.json ~/cortex-home/cortex.sqlite --confirm 0123456789abcdef
```

The value stands for exactly what was shown. If a note or the memory changed in between, nothing is saved and the new summary is printed.

If your assistant runs the command, the `--confirm` run is your yes: read the summary before you allow it, and do not allow this command in advance. Cortex cannot tell who typed it.

## How notes become memories

- A note of up to about 4,000 bytes is one memory. A longer one is split at its headings, then at paragraphs. Each chunk starts with the title and the headings above it, for example `# Huerto › Riego`. The file is not part of the text: it is the origin of the memory (`source_ref`, for example `md:notas/casa/huerto.md`).
- The title is the `title` of the front matter, else the first `#` heading. A note with neither has no title line: give it one if the file name says something the text does not. The other front matter lines are kept as text.
- Two sections with the same text are stored once, also across files. They are listed under "Repetidos".
- Files up to 1 MiB. Only `.md` and `.markdown`. Hidden files and folders, links and files that are not UTF-8 text stay out.

## Passwords and keys

A section with a line that looks like a password or a key is left out whole; the rest of the note enters. The check reads one line at a time and knows common shapes and Spanish and English wording. **It can miss one**, for example a password on the line after its label, so do not point it at a folder that holds secrets on purpose. To let a wrongly flagged section in, reword the line.

## Importing again

Run the same two steps whenever the notes change.

| In the folder | What is proposed |
|---|---|
| Nothing changed | Nothing |
| A new file or section | It is added |
| A changed section | The new chunk replaces the old one, which stays as its history. If it is not clear which replaces which, the old one is retired, the new one added, and the summary lists the file under "Sin correspondencia clara". If the new text had been withdrawn, the old one is retired with nothing in its place |
| A deleted file | Its chunks are retired |
| A renamed or moved file | No note changes: it is listed under "Cambian de sitio", and its memories keep the old file name as origin |
| Only spaces, line breaks or capitals changed | No note changes, also when a long note would now be cut elsewhere or the file was renamed too: the memory keeps the earlier writing, and the file is listed under "Solo cambian espacios o mayúsculas". Indentation counts as spaces. It is a change when a tab goes into or out of a heading of a note saved in parts |
| You edit one of two sections that say the same | Both keep being there: the edited one gets notes of its own, which can be one more than what you changed |
| Sections, list items or paragraphs in another order | It is a change and the new order is stored. The exception: whole sections of a long file that are kept as separate memories, between which no order is kept |
| A part number in a title that you wrote, such as "Novela, parte 1 de 3" | It is part of the title: changing it is a change. A section you delete is not taken as the earlier text of one you add with another number. It is when the one you add has the same title and no number: the memory cannot tell your number from the one an import puts on the parts of a long section |
| A file that can no longer be read | Its chunks stay, also after a rename, a move or with a copy of it elsewhere |

A long section can end up stored in pieces cut at different times or from different files. The summary then says "AVISO: … un apartado que queda guardado en partes de cortes distintos": the next change of spacing in that file can propose to save the section again and to replace or retire what it saved now. Nothing happens without your yes, and your file is never touched, but **saying yes can have a later cost**: what is retired does not come back (see Limits). If a later edit of another section cuts the note as it was before, that edit can leave out of the memory a section that nobody touched. It is listed under "No vuelven"; change its wording to save it.

Nothing is replaced or retired without the same yes. `--keep-missing` keeps the chunks of files that are gone.

Only the files that changed are read again: the summary counts them ("Ficheros troceados") and those left alone because their content is the same ("Sin cambios por su huella"). A file with something left out is recognised too, without keeping its hash in plain: a second key, `import.key`, is kept beside the withdrawal key, and if it is lost those files are just read again. After a rename or a change of spacing there may be no note to save and still a yes to give, which only records where each note comes from now.

A claim that rested on a note that is replaced or retired loses that support, and is no longer given as a conclusion if what is left is not enough. The summary says how many before you say yes. The new note does not inherit the support: declare it if it still holds.

`cortex read` shows the earlier texts of a replaced note with `history`. **Editing a text out of a note does not erase it**: to erase it, withdraw the note, which erases its history too.

Memories imported by the first version of this command have the file name in their first line. The next import lists them and proposes to store them again without it; each one uses one more record. What you had withdrawn of them stays out. A memory you can still see is not dropped because a copy of it under another file name was withdrawn: it is the one stored again. If the text without the file name was itself withdrawn, the old memory stays as it is.

The folder is known by its name. If you move it, it is still the same. Two folders with the same name need `--name`, or the second one proposes to retire the first: `--name work`.

## Limits

- **What was withdrawn does not come back**, also if you rename or move the file. A chunk an import retired counts as withdrawn: if it returns, it is listed under "No vuelven" and stays out. Change its wording to save it. A chunk that was replaced was not withdrawn: undoing an edit replaces it again.
- **A withdrawn text is recognised only as it was stored**: same words, title, headings and cut. If a chunk you withdrew is no longer found like that in its file (the note was retitled, got longer or shorter, or you reworded or deleted that section) and the file has new text, the file is listed under "Sin guardar por un apartado retirado": nothing of it is written or retired. Read the note, and if it holds nothing you want to keep out, repeat the command with `--despite-withdrawal <file>` (once per file; the summary writes the name in quotes, ready to copy), then confirm the value it shows. That flag saves everything new in the file, also a withdrawn text inside another chunk. It is asked again at the next change. The same is asked when a chunk that replaces another one has inside, whole, a text that you withdrew in any note. If it was an import that retired it, it is saved, because it is in the file again, and the summary says so under "Vuelve dentro de otro trozo".
- **A withdrawn chunk that is nowhere in the folder as it was is warned about** whenever something new enters: "AVISO: retiraste apartados de ficheros que ya no están" (the file was renamed or deleted) or "AVISO: retiraste apartados que ya no están como estaban en" (the file is there). Renaming and retitling at once, moving a section or giving the old file name to another note can carry the withdrawn text back in: check what enters before you say yes. The line stays at every later import with something new while the chunk is missing.
- **Some ways back give no warning.** Check what enters in these cases:
  - The same note is in `a.md` and `b.md` (stored once, under `a.md`). You withdraw "Riego" and retitle `b.md`: "Riego" enters again from `b.md`, and `a.md` is only listed under "No vuelven".
  - The withdrawn section is still where it was and you also copy its text into another section: the copy enters.
  - You rename the folder, or use another `--name`, and retitle or re-cut the note: the withdrawals of the old name are only recognised word for word.
  - You had withdrawn a memory that did not come from an import (noted by you or your assistant), and a note holds the same sentence under a title: with the title it is another text.
  - An import retired a section, and later the old wording returns under a new title.
- **A section moved into a file that is held** leaves the memory: it is retired where it was and not stored where it went, until you name the held file. It is still in your note.
- **A section moved out of a held file** into one that is saved stays twice: the old memory is not retired and the new one is stored, with the header of where it went. Until you name the held file, if you withdraw only one of them you still see the other.
- **The summary can take minutes** if the memory holds withdrawn chunks of hundreds of files and hundreds of new chunks arrive at once.
- **Retired and replaced chunks still count in a backup**, which holds 4,096 records or 8 MiB. Each edited section uses one more. The summary says how full it is.
- Up to 500 changes are applied in one step. A larger load goes in several, additions first; if it stops half way, run it again.
