# SC-031: counts of use that only order

**Status:** PROPOSED. [Guide](../guides/use-counts.md).

## What changes

Cortex counts, per note (identifier and version), how many times it gave it to who asked and the day of the last time. Every read that gives a note counts it, once per reply and note, at the command line and over MCP: `search`, `find`, the `get`, `list`, `search`, `find`, `start`, `history` and `due` steps of `cortex read` (of what asks for attention, the notes whose text is given), the work context, `cortex_get` and `cortex_history`. Of a history, only the note in force. The tidy tray, a tidy with a model, `status`, copies, restores, imports and the reads another command makes for itself do not.

The count only breaks ties: among hits ranked the same (for literal `search`, all of them) the most delivered goes first, and with the same count the order is the one of before. Which notes are given is settled first. In the work context only notes worth the same change places, and `snapshot` does not move with a count. `--no-uses` gives the order without counts.

The table `note_uses` (space, identifier, version, times, last day) is a file per database in the state directory. No query, identity, text or time of day is kept. A withdrawal deletes the row just before it commits, on a connection of its own: nothing that happens to this file stops or delays the withdrawal, and what could not be deleted goes at the next open for writing that can write it. The day is that of UTC. The database number goes to 10 so that a Cortex that would leave counts behind no longer opens it.

## Why

A note asked for every day and one nobody has looked at in a year weighed the same.

A file apart, and not a table of the database: the MCP server, the door an assistant uses, does not open the database to write, and this way it does not have to. Copies and exports cannot carry the counts.

## What is lost

- A read now writes a file, so "a read writes nothing" holds for the database and no longer for the machine. The counts say which notes are being used to whoever can read the state directory.
- The order of equally ranked hits is no longer the same on two machines, nor always newest first. The work context is no longer the same bytes every time: deliveries in between can change the order of notes worth the same (SC-011).
- Counts stay behind when the database is moved or restored elsewhere. A corrected note starts again at zero.
- A Cortex of before cannot open the database.
