# SC-007 annex A7 — «This holds only while that holds»

**Status:** PROPOSED. It would add to [annex A1](SC-007-A1-source-withdrawal-slice.md) and [annex A6](SC-007-A6-claim-reading.md). The code is on the same branch; merging it is the decision. It marks no criterion as met.

## Why

`derived_from` and `statement_from` say that a text **comes from** another: when the origin is withdrawn, what came from it goes too. Nothing said that a note **only holds while** another one does. Invented example: «on Fridays form R-7 is filled in» holds while shipments go by channel Tilo. When the channel is withdrawn, the form was still given as current.

## What changes

- **A link of its own**, `rests_on`, from a note or a claim to a note or a claim of the same namespace. Table `dependencies`: identifiers, version of the condition, group and date. A group is a name of at most 64 letters, digits and `. _ : -`, so no sentence fits.
- **`cortex depends add|remove|list <scope.json> <database> <id> [<condition_id>]`**, `--group` for `add`, `--json` for all. A person declares and removes links; no MCP tool does. Refused: itself, a circle (also through the sources of a claim), what left, and what does not exist, which answers as what is of another namespace. At most 32 links per note.
- **A condition that falls erases and withdraws nothing.** The note keeps its text and leaves `search`, `find` and `list`; `cortex read` gives it by identifier as `condition_not_met` ([`read-v1`](../contracts/read-v1.md)). A claim gives no conclusion ([`claims-v0`](../contracts/claims-v0.md)). It is worked out at each read and never stored, so the note comes back unchanged.
- **A condition falls** when it is withdrawn, corrected, or its own condition is not met; a claim, also when it is not a conclusion. A corrected one has to be linked again: `add` with the new version takes the place of the old link and keeps its group. Chains are followed for 16 links; past that, and in a circle written from outside, nothing is accredited.
- **Alternatives.** A link without a group is needed. Links with groups are alternatives: one whole group is enough. Two links of one group are one origin, and so are two groups that meet in an origin the database holds, whatever `--group` said: a `derived_from`, a group of origin given in any claim, the note that a correction replaced or, of a claim, a source that supports it or its sentence. If independence was not stated, what is left does not suffice (rule 2 of A1).
- **A corrected note keeps its links.** If several notes become one, all their links are needed. A condition merged into the same note is dropped.
- **Withdrawing says what is no longer current**: `rested_on_it` in `revoke`, `withdraw` and a yes in the terminal, with `declared` links, also those to a version before a correction, the count and identifiers, no text and no suggestion. A correction says it too. Without links it says that nobody declared one. `depends list` gives in `waiting` what was linked with an earlier version.
- **When both relations meet, the content one wins**: the copy is withdrawn with its origin.
- **The sentence of a claim taken from a withdrawn source is erased** in the same transaction, and its receipt keeps only a keyed hash (SC-014 rule 7). Sentences withheld before are erased when the database is brought up to date, and their receipts keyed at that open, or at the first one that has the key: until then the old hash, with which a sentence can be tried, is still there. `claims add` refuses in `statement_from` a note that was withdrawn, because nothing would erase that sentence later.
- **`get` of the store gives no text** while a condition is not met (`version` 1, `text` and `withdrawn_at` null): its closed reply, which `cortex_get` publishes, has no way to say the state.
- **The database number is 4**: an older program would give those notes as current.

## What it replaces of SC-017

SC-017 («what rested on a withdrawn record», not merged) is a proposal that only warned. Replaced: its fixed rule and «what is not proposed» where they keep the dependent note in search; criterion 2; decision 3 (a) and decision 4 (a, direct links only). Kept: nothing is withdrawn or suggested, the wording for no links, criteria 3 to 5, 7, 8, 10 and 12, and decision 6. Not built: `rests_on` in `observe` and in proposals, and any MCP reading.

## What is lost

- Links are not in `export`. After a `restore` a note whose condition had fallen is given as current again, and nothing says so except `cortex depends list`, which warns that links do not travel.
- Only declared links count. A copy of a note, saved as another note, does not inherit its conditions.
- Saving again a text that is kept without its condition met points to that note and creates no other one.
- `batch` does not say what is no longer current; `cortex depends list` does.
- A program of another line of work that also wrote number 4 can open this database and does not know the links. Joining both needs a new number.
- Every read of a namespace with links works out all of them; without links it costs one query.
