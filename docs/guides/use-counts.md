# What is used comes out first

Cortex counts how many times it has given each note, and uses it only to order: of two notes that fit a question equally well, the one you have been given more often comes first.

**It never deletes or hides anything.** A note that has never been used is searched, found and listed like any other.

## What counts

Counts: a note given by `search`, `find`, any step of `cortex read` (`get`, `list`, `search`, `find`, the start of a session, `history` and `due`) or the work context (`cortex context`), and by the MCP tools that give the same: `cortex_search`, `cortex_find`, `cortex_get`, `cortex_history` and `cortex_context`. Once per reply.

Does not count: what the tidy tray shows you, what a tidy with a model reads, `status`, copies, restores, imports.

Kept per note: its identifier and version, the number of times and the day of the last one, which is the day in UTC: just after midnight where you are, it may still be the day before. Not what was asked, who asked, the text or the time. The counts stay on this machine, in the state directory (`uses/`); no backup or export carries them, so a restore somewhere else starts at zero. A join of databases does not bring the counts of the source either.

## See and set to zero

```sh
npm run cortex -- uses scope.json cortex.db --project workshop
npm run cortex -- uses forget scope.json cortex.db --project workshop
```

The first one shows, by source and identifier, the notes given most and those never given. The second asks you to type `borrar` in the terminal and then sets the counts of that project to zero. Without `--project`, both cover the whole space. The notes themselves do not change.

To get the order without counts for one command, add `--no-uses` to `search`, `find`, `read` or `context`.

Withdrawing a note also deletes its count. If the counts cannot be written (a full disk, a file that is read-only), reading works the same and nothing is counted. Nothing that happens to the counts stops a withdrawal; if their file is damaged, delete it from `uses/` and counting starts again from zero.
