# SC-014 — Withdrawn content that comes back

**Status:** APPROVED (2026-12-24, interactive question; [receipt](../contracts/receipts/SC-014-approval.md)), with the recommended option of each of the five decisions. The approval is not evidence that any criterion is met; what is built is under [Implementation](#implementation). · **Depends on:** SC-006, [SC-007 A5](SC-007-A5-withdrawal-manifest-restore.md), [SC-008](SC-008-mcp-proposals.md), [SC-010](SC-010-batch-load.md)

## Problem

A withdrawal names a record identifier, not what the record said. Five cases follow from that or from an old copy put back. Each has a test in [`tests/threat_inventory.test.ts`](../../tests/threat_inventory.test.ts) that asserts what happens today, with a name that starts with `OPEN`.

| Case | Today |
|---|---|
| The same text is observed again with a new idempotency key | A new record, returned by search, with nothing said about the withdrawal |
| The same text arrives in a proposal and is accepted | The same |
| An older copy of the database file is put back beside its ledger | The withdrawn text is searchable again |
| An older copy of the proposal store is put back | A rejected proposal is pending again, with its text |
| An older bundle is restored with a ledger and watermark from before the withdrawal, away from the mirror | The gate passes and the withdrawn text is searchable. Not solved: see [below](#old-ledger-and-watermark-that-agree) |

## What the database already keeps of a withdrawn text

A withdrawal erases `text`. It does not erase the idempotency receipt of the `observe`, whose `payload_hash` is SHA-256 without a key over source reference, observation time and text; the first two stay readable on the withdrawn record. Whoever reads the database file can confirm a guess of the text today (tested). The proposal store likewise keeps an unkeyed `payload_hash` of a rejected or expired proposal, as SC-008 asks. This spec does not add the first such trace; rule 7 closes the one in the receipts.

## What a fingerprint reveals

A fingerprint is a value computed from a text that lets the store recognise it later without holding it.

- **Without a key** (SHA-256 of the text): anyone who has the file can try texts until one matches. For a short or predictable text — a yes or no, a PIN, a phone number, a name from a known list — that is the same as keeping the text. Equal texts give equal values in every instance, so two files can be compared.
- **With a secret key** (HMAC-SHA-256 over namespace and normalised text): without the key the value says only that two marks in the same namespace are for the same text. With the key it is as open to guessing as the unkeyed one. The protection is the separation of the key from the file, nothing more.
- A slower derivation does not change this for short texts: a four-digit space falls in any case, and every write would pay the cost.

## Proposed rules

1. **Mark.** A withdrawal records, for every record it erases (derived ones included), `HMAC-SHA-256(key, namespace, normalised text)`, computed before the text is erased. Normalisation: Unicode NFC, each run of white space turned into one space, ends trimmed, lower case independent of locale.
2. **Key.** A random 32-byte key per instance, in a file for its owner only under the state directory, never inside the database, the ledger or a bundle. The operator carries it with the ledger.
3. **Where marks live.** An optional `mark` field on the line of the withdrawal ledger. The watermark stays over identifiers only. Completing one ledger from another keeps the field.
4. **Meeting it again.** `observe` of a text whose mark is known fails with `WITHDRAWN_BEFORE`, naming the withdrawn record identifiers, and writes nothing. It applies when the input names those identifiers in a new field, `despite_withdrawal`. `batch` fails as a whole and names the items. Nothing is deleted, and nothing is refused without that answer.
5. **Proposals.** `proposals show` says that the text was withdrawn, when and in which record. `proposals accept` needs `--despite-withdrawal <record_id>`; without it the proposal stays `PENDING`. The MCP proposal tools answer exactly as for any other text, so that they cannot be used to test guesses.
6. **A missing key is said.** With marks in the ledger and no key, or a key that did not make them, writes of text and `restore` fail with `WITHDRAWAL_KEY_MISSING`. The operator recovers the key, or states by a named option that the check is to be skipped for that command.
7. **Receipts.** On withdrawal, the `payload_hash` of the record's `observe` receipt is replaced by its keyed form. A replay under the same key still answers the original receipt.

## Old copies

8. **Old database, newer ledger.** A read hides every record that the ledger names, without erasing it, and a command says `WITHDRAWN_BY_LEDGER` with the identifiers. Erasing stays an express `revoke`. A ledger line left by a withdrawal that failed to commit hides a record its operator had asked to withdraw.
9. **Old proposal store.** `accept` and `reject` also record proposal identifier and outcome in the main database. A pending proposal with a recorded outcome takes it and loses its text.
10. **A pending proposal whose text was withdrawn after it was made** is covered by rule 5.

Not covered: database and ledger put back together with no mirror outside the copy; database and proposal store put back together.

## Old ledger and watermark that agree

A backup that holds bundle, ledger and watermark of the same moment passes the gate of SC-007 A5 whatever was withdrawn later. A5 states this under its limit that remains: the watermark proves that the ledger reaches it, not that either is current. The mirror under the state directory still covers a restore at the path that withdrew, if it did not go back with the copy. It covers no other path and no other machine. Rules 1 to 10 do not close this case: a mark carried by the old ledger is as old as the ledger.

**Witness that would detect it:** a log of watermarks kept apart from everything a copy can roll back, on another machine, a removable medium or paper, and given the new value after every withdrawal. At `restore` the operator takes the required watermark from it. An old ledger does not reach that value, so the gate fails with `WITHDRAWAL_LEDGER_STALE` and the target stays empty (tested by passing the current watermark).

**Cost:** one more step for the operator after every withdrawal and one more thing to keep. A log that Cortex wrote itself would need a second configured location and one more write per withdrawal, an amendment of A5, and an answer for a medium that is absent: hold the withdrawal or leave a gap. No network and no dependency. The log holds counts and hashes, no text.

**Not solved.** Nothing in Cortex writes, keeps or checks such a log, and no rule or slice here proposes it. It misses a withdrawal made after its last entry, and it detects nothing if it is restored from the same backup. A watermark inside the bundle or a signature does not replace it: both show where a value comes from, not that it is the latest.

## Fit with SC-007 A5

- Bundle schema, manifest, watermark and gate do not change. A bundle carries no mark.
- `restore` computes the mark of every record it would restore with text. A match under an identifier that neither ledger nor manifest names fails the restore with `WITHDRAWN_BEFORE`; the operator names the identifiers to keep.
- Rule 3 adds a field to the ledger line, and rule 8 makes the ledger act outside `restore`. Both need an amendment of A5.
- The watermark does not cover marks: a ledger with its marks removed still passes the gate.
- Older versions of Cortex read the ids of a marked ledger and drop `mark` when they rewrite lines into another file.

## What escapes

The mark recognises the same text after normalisation and nothing else. A **paraphrase** escapes, and so does a translation, a corrected typo, an added or removed word, a change of punctuation, a look-alike character, the text split over two records or quoted inside a longer one. Recognising those is out of scope: it needs a model or keeps much more of the text. A withdrawal made before this spec has no mark and is not recognised. Claim statements are not checked. `WITHDRAWN_BEFORE` tells whoever can run `observe` that a guessed text was withdrawn.

## Alternatives not chosen

| Alternative | Why not |
|---|---|
| Keep the withdrawn text to compare | Undoes the withdrawal |
| Unkeyed hash | Readable by guessing from the file alone |
| Slow key derivation instead of a key | Does not protect short texts; costs on every write |
| Bloom filter | False matches, and still testable by guessing |
| Match on `source_ref` | A source legitimately gives new text, and the same text under another source escapes |
| Similarity or embeddings | Needs a model and keeps more about the text |
| Refuse or drop the write in silence | The operator cannot tell a protection from a fault |
| A second file only for marks | A5 reuses one ledger; a second file is one more thing to carry and lose |
| Marks inside the bundle | The ledger already travels; a bundle leaves the machine more often |

## Acceptance criteria

All offline, on synthetic data.

1. Observe, withdraw, observe again with a new key, also with other white space and capitals: `WITHDRAWN_BEFORE`, zero new records and receipts. With `despite_withdrawal`: one record.
2. A paraphrase of the same text is stored without a warning.
3. After a withdrawal, no byte of the database, ledger, mirror or bundle holds the unkeyed SHA-256 of the text, nor the former receipt hash.
4. Without the key file, no candidate text can be matched to a mark with the other files.
5. A `batch` with one matching item among 100 writes nothing and names that item.
6. `proposals accept` without the option leaves the export hash unchanged and the proposal `PENDING`. The answer of both MCP proposal tools is the same in shape and code for a withdrawn and a new text.
7. Marks present and key absent: `observe` and `restore` fail with `WITHDRAWAL_KEY_MISSING`.
8. An older database beside a newer ledger returns zero hits for the withdrawn text, warns once per command, and erases nothing.
9. An older proposal store does not offer a rejected or accepted proposal as pending.
10. A command reads the ledger once, whatever the number of items.
11. The four `OPEN` tests of the first four cases are turned into their protected form, one with the slice that closes it. The test of the fifth stays `OPEN`: no slice closes it.

## Slices

Each is one day with tests and review.

| Slice | Content | Criteria |
|---|---|---|
| S1 | Key file, mark written by every withdrawal, kept by ledger completion | 3 (ledger), 4 |
| S2 | `observe` and `batch` check, `despite_withdrawal` | 1, 2, 5, 10 |
| S3 | Keyed receipt hash on withdrawal | 3 |
| S4 | `restore` check and missing key | 7 |
| S5 | Ledger hides at read time (rule 8) | 8 |
| S6 | `proposals show` and `accept`; needs the acceptance command on the main branch | 6 |
| S7 | Outcomes recorded in the main database (rule 9) | 9 |

## Decisions for the operator

1. **Recognise withdrawn text?** (a) Keyed mark, as above — recommended. (b) No marks: only warn when a source has withdrawn records; no format change, misses the same text under another source and warns on legitimate updates. (c) Leave as is and document it.
2. **What happens on a match?** (a) Stop and ask for an express answer — recommended. (b) Store and warn.
3. **Old database.** (a) The ledger hides at read time — recommended. (b) Keep it as a documented limit: use `export` and `restore`.
4. **Old proposal store.** (a) Record outcomes in the main database, with the acceptance work — recommended. (b) Documented limit.
5. **Old ledger and watermark.** (a) Keep it as a documented limit and tell operators to keep the latest watermark apart from their backups — recommended. (b) Specify a watermark log that Cortex writes.

## Implementation

Nothing yet.
