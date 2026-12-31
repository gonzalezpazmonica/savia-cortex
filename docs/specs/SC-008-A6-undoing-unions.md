# SC-008 annex A6 — Withdrawing a note that was joined with others undoes the union

**Status:** PROPOSED. It would amend [annex A5](SC-008-A5-replacement-history.md), and [annex A3](SC-008-A3-correction-and-duplicates.md) where it says that withdrawing an old version leaves the one in force. The code is on the same branch; merging it is the decision. It marks no criterion as met.

## Why

One note can replace up to 20. Its text may repeat any of them, so withdrawing one left its words in the note that joined them, still served and found. That breaks the rule that a withdrawn text is not served. A new note could also bring a withdrawn text in, because only a text equal as a whole was recognised.

## What changes

- **A union** is a note that replaced two or more, at once or at different times: correcting a note with the text of one already kept adds it to those that one replaced. Withdrawing one of them withdraws the note that joined them and everything that replaced it later, unions included. The other originals are in force again: same identifier, text, source, dates, door and earlier versions. It is one transaction.
- A note corrected before it was joined keeps annex A3: withdrawing its old version undoes the union, and the corrected note comes back. It is the same if one batch joins the notes and withdraws the old version, or what that version derives from: a batch leaves what two would.
- **Withdrawing the union itself** withdraws all that it replaced. Nothing comes back.
- An original does not come back, and is withdrawn too, if it repeats a whole withdrawn text or derives from a withdrawn note. An earlier version of a note that comes back goes too if it repeats that text.
- **Before the yes** the view says that the note is in a union, shows each note that goes or comes back, and warns of one that comes back and shares a sentence with the withdrawn one. `proposals show --json` has it in `union`. Any command that undoes a union warns `UNION_UNDONE`, with identifiers only: `record_ids` came back and `withdrawn_ids` went with the note.
- **A note that replaces others**, by a proposal or in a batch, stops with `WITHDRAWN_BEFORE` if a withdrawn text is inside it, whatever the spaces, capitals and punctuation around it. In a batch that includes every text that the batch itself takes away, the unions it undoes among them, unless that note goes with them. One that goes only because a note was replaced does not stop the note that replaces that one, or what it derives from. Naming the record still lets it in. No MCP tool says so.
- The ledger has one more line, `reinstated_from`: the note came back from that union. The last line about a note counts, and a withdrawal always wins. `restore` and old database files read it: an original comes back wherever its text is.
- The database gets number 4. Its guards let a replaced note come back only with its own text, once what replaced it is withdrawn.

## After a cut

The ledger is written before the commit. Cut before it, nothing has changed. Cut after it, neither the withdrawn text nor the union is served, and the other originals stay hidden until the command is sent again. Withdrawing the hidden union, which is what the warning says, ends it the same way and does not lose them.

## What is lost, and limits

- `cortex revoke` and a batch have no view: they say it afterwards, in that warning. With a short text it matters: withdrawing «Tuesday» takes every other original that has that word. To see it before, propose the withdrawal.
- What was written only in the union, or in a correction of it, goes with it. Undoing cannot be undone.
- What derived from the originals was withdrawn when they were joined, and does not come back. That alone does not undo the new union, not even if an old version of one of its notes is what derived from another: the text of the union has just been said yes to, and it stays although it repeats that old version. A batch that also asks for that old version by name does undo it; asked for later, it is `ALREADY_REVOKED`, and withdrawing the union is what takes its text away. If the note that stays had replaced one of those before, only that one goes: the text that stays has just been said yes to.
- If the note that stays already existed on its own, it is a union like any other: withdrawing one of the notes it replaced withdraws it, even if it says nothing of that one. The view shows it before the yes.
- A database restored without history does not have the old texts: those originals stay `replaced` there. A copy with history gives them back.
- A sentence that another original also says stays in that note. A reworded text is not recognised.
- A new note that replaces none is not compared with what its own batch withdraws.
- Withdrawn texts are recognised whole. After withdrawing a note of two sentences, a new note that says only one of them is saved without a warning.
- Only withdrawn texts are looked for. If the note that was to stay is corrected before the yes, accepting saves a new note with its old text.
- A union whose original was withdrawn before this annex stays as it is until another of its notes, or itself, is withdrawn.
- In a note of more than about 390 words, a long withdrawn text that starts or ends inside a sentence may not be found. Comparing the longest notes takes a second or two, while other writes wait.
- An older Cortex cannot open the database, and takes the new ledger line for a withdrawal, which hides more.

Tests: `tests/union_withdrawal.test.ts`.
