# SC-006 annex A6 — Joining databases that already exist

**Status:** PROPOSED. It would amend [SC-006](SC-006-deterministic-first-slice.md) and the ledger line of [SC-014](SC-014-withdrawn-content-seen-again.md). The code is on the same branch; merging it is the decision. It marks no criterion as met.

## Why

Every consumer uses one database, so that what is withdrawn once is withdrawn for all. The ones that exist could not be put together: `restore` refuses another namespace and a database with data. Both refusals stay. Joining is another door, with its own checks.

## What changes

- `scripts/join_stores.ts` takes a destination and a source, each with its identity, database and state directory. The source is opened to read only. `summary` writes nothing; `apply` needs the fingerprint of that summary, which covers both databases and the answers, and compares it again under the write lock.
- A current note of the source ends up once in the destination, with its fields, dates, door, identity, identifier and history. Equal texts (NFC) are one note, that of the destination unless the person says otherwise, and the source's history is linked to it. A note of the destination that is going to be replaced, or that leaves with one, does not count as the equal of a current note of the source. One identifier with two texts stops the join until a person answers.
- What either database withdrew stays out, by identifier or by text, current or old, with what it had replaced. That holds also when both withdrew the same note and share its key and identifier: the ledger tells what the destination withdrew itself from what a join told it. A current note of the destination that the source withdrew is named and the person decides.
- The marks of the source go to the destination's ledger with one more field, `mark_namespace`, and the keys that made them are added to its `withdrawal.key`. Each mark is compared with its own key and namespace. If a key is missing, the join stops.
- The mark of a note that the person keeps goes under a name of its own (`joined-…`), because its identifier would hide the note.
- An answer that another answer leaves without its question, or without effect, is accepted and named in the summary. One that nothing ever asked stops the join.
- `apply` copies the destination first and compares the copy with it. All the changes are one transaction. The answers are kept in `cortex_meta`, so a second join of the same source proposes nothing.

## What is lost, and limits

- **Not fixed:** the same sentence with and without a label inside is still two notes. The summary counts them as similar. A withdrawn sentence with another label is another text and enters; the summary says so when the sentence without its labels is the withdrawn one.
- An older Cortex reads the new ledger lines as withdrawals of those identifiers, but does not recognise their texts. Do not use one on a joined database.
- A text that the source withdrew and saved again is asked about, also when the destination knows that withdrawal from an earlier join and not from one of its own. The question says so.
- A withdrawal without a mark is recognised by identifier, and by text only while the other database still holds that text.
- Claims, proposals, receipts, notes of other namespaces and free reasons of old corrections stay in the source. The summary counts the claims and the notes of other namespaces.
- An old version that the destination holds without its text does not get it from the source. The summary counts them.
- After a cut that falls between the ledger and the commit, the added keys and ledger lines stay. They only recognise more withdrawn texts. If the person had chosen to withdraw a note, it and what goes with it are already hidden, while the rest is as before; so are the notes derived from one that the person chose to replace. So this one state is neither "as before" nor "whole": a withdrawal reaches the ledger before the database, and this annex does not change that order. The same command with the same answers finishes, and so does a new summary with them. A summary without them no longer counts those derived notes among what a replacement takes, because they are already withdrawn.
- A note that the person wants replaced by one that derives from it stays: the replacement would leave with it. The summary names it, and it is kept as an answer to keep the note, so a later join does not replace it either.
- A note of the source with a text that the destination has already replaced enters as current. The summary names it.
- The joined database can pass the limits of `export`; the summary warns about the number of notes, not about the 8 MiB.
- The confirmation proves that somebody passed that fingerprint, not that a person read the summary.
- What came after this annex (notes set aside, unions by sentences, criteria, conditions, sources, agenda, inquiries) is not joined yet. A source with any of it is refused with `JOIN_NOT_YET` before the copy and before any write. So is a join that would count a note of the destination as there when it is not in use (set aside, of the agenda, or with a condition that is not met), or would not be after the join. The summary names those notes.

Tests: `tests/join_stores.test.ts`. Guide: [join databases](../guides/join-stores.md).
