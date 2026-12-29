# SC-019 annex A1 — A hit says that it is disputed

**Status:** PROPOSED. The code is on the same branch; merging it is the decision.

## What changes

- **`search` and `find` look at the tidy tray**, only to mark a hit that is in a contradiction nobody has answered: `conflict: {code, message, proposal_ids}`. SC-019 said that no read looks at the tray. Nothing in it is used to answer: the same notes come, in the same order, and the other note is not added.
- Both notes have to be in force. With one withdrawn, replaced or set aside there is no mark.
- The tray is read once for each reply, read-only. The command line takes it from `CORTEX_PROPOSALS_DB`, which only `restore` read before; the MCP server from `--proposals`.
- **Undoing the answer to a contradiction** leaves it waiting again, as a new card. SC-019 said that an undo keeps the same notes from being proposed again. They are not added a second time, but the person has a card to answer. Other kinds do not change.
- **The MCP schema version stays `1`** with a new optional field on a hit. [The contract](../contracts/mcp-v0.md#schema-version) says that adding a field is a new version; a new one would make every client stop reading `data`.

## Why

A question answered with one of two notes that disagree read as a firm answer, although Cortex already knew of the other one.

## What is lost

- A client that keeps its own copy of the old closed schema refuses a marked hit. One that takes the schema from `tools/list` does not.
- With no tray named there is no mark. A tray that cannot be read does not stop the answer: it comes without marks and `CONTRADICTIONS_NOT_CHECKED` goes to standard error, which a person using a client may not see.
- A card brought back by an undo counts even when 50 already wait.
- `get` and `list` do not mark.

Tests: `tests/pending_contradiction.test.ts`.
