# SC-007 annex A5 — Withdrawal manifest in the export bundle, applied at restore

**Status:** APPROVED (2026-12-11, approved by the operator by interactive question on 2026-12-11). Amended on 2026-12-22 by operator decision (see [below](#amendment-of-2026-12-22)). Implemented, this annex changes the behaviour of `restore` and the bundle version of [SC-006](SC-006-deterministic-first-slice.md); the amendment SC-006 needs for that is pending. [SC-007](SC-007-revisable-decisions.md) stays PROPOSED and [annex A1](SC-007-A1-source-withdrawal-slice.md) stays as it is. **Entry condition:** G1 closed, that is, the [SC-006](SC-006-deterministic-first-slice.md) acceptance run recorded, A1 approved (it is, since 2026-12-09, and is implemented in #74), and the operator's approval of this text. Until then nothing here is implemented, scheduled or claimed. The operator chose this route on 2026-12-10 ("Anexo con manifiesto") among the options considered after the Codex audit.

## Why

The Codex audit of `main` after #74 (P1) reproduced this: observe a source, export, withdraw the source, restore the earlier bundle into a new store, and `get` returns the original text. A1 rule 5 says "Restore is unchanged from SC-006 and keeps withdrawals", which covers a bundle exported after the withdrawal, and A1 leaves "restoring a withdrawn item with a withdrawal mark" out of scope. The bundle carries `schema_version`, `namespace`, `records`, `record_hashes` and `sha256` and no withdrawals, and restore accepts only an empty target, so a new store has no withdrawal to consult.

## Amendment of 2026-12-22

The operator decided by interactive question on 2026-12-22: «Que no vuelva». What was withdrawn must not reappear when a copy exported before the withdrawal is restored, also on a new instance.

Reason: the text approved on 2026-12-11 excluded that case («Fuera de alcance, declarado») and admitted that `get` and `search` on the new instance could return the withdrawn text. [SC-007](SC-007-revisable-decisions.md) decision 7 asks restore to reconcile the snapshot with an independently retained current withdrawal watermark and log before serving, and makes an old backup replayed after a withdrawal a release fixture. Declaring the case out of scope did not make the annex compatible with that decision.

What changes: the exclusion is removed; rules 9 to 12 add the gate; rules 4 to 7 follow it. The warning of the former rule 5 for a v1 bundle is withdrawn, and with it the choice "restore and warn" (option (a) of the former open point): every bundle exported before this annex is v1, so letting it through with a warning would let the text come back. The gate reuses the withdrawal ledger that restore already reads (#81); it adds no second registry. The decision is the operator's; the watermark format, the environment variable and the failure codes are this annex's drafting of it, open to review. A review of the amendment, the same day, added rule 12, decided the empty ledger (rule 10) and declared the order dependence of the watermark; those are drafting too. Nothing in this amendment was implemented when it was written; see [Implementation](#implementation).

## Amendment of 2026-12-24

[SC-014](SC-014-withdrawn-content-seen-again.md), approved by the operator on 2026-12-24, states that two of its rules need an amendment of this annex. This records them; the rules below are otherwise unchanged.

- A line of the withdrawal ledger may carry a `mark` of the erased text, made with a key that lives outside database, ledger and bundle. The watermark stays over identifiers only, and completing one ledger from another keeps the field.
- The ledger also acts outside `restore`: reads hide what it names, and a ledger that cannot be read makes them fail with `WITHDRAWAL_LEDGER_UNREADABLE`.
- After its gate, `restore` compares what it would bring back with those marks. It needs the key when the ledger holds any, and fails with `WITHDRAWN_BEFORE` on a marked text under another identifier unless it is named with `--keep`.

## Scope

This annex covers restore of every bundle, v1 or v2, into an empty target, including a bundle exported before a withdrawal and restored into a new instance that did not perform it.

The instance that withdrew and still holds its records is not a valid restore target: restore into a non-empty target fails with `TARGET_NOT_EMPTY`. Its withdrawals reach another instance through its ledger, which the operator carries over (rule 10), and through the manifest of a bundle it exports.

The manifest travels inside the bundle and lists the withdrawals in force when the bundle is exported. It cannot know a later withdrawal; the ledger and the watermark, both outside the bundle, are what cover it.

## Proposed rules

1. **Manifest.** An export carries a `withdrawals` manifest: for each withdrawn source in the namespace, its source identifier and the revision (record version) at which it was withdrawn. It carries no text, no snippet, no reason record identifier and no claim content. Sources that A1 rule 5 treats as derived from a withdrawn source appear as withdrawn in the bundle already, and also appear in the manifest. An empty manifest is written as an empty list, never omitted. A v2 bundle also carries the watermark (rule 9) in force at its export. It is a lower bound only and never stands in for the watermark of rule 11.
2. **Integrity.** The manifest is covered by the bundle `sha256` and its entries by their own hashes, like `record_hashes`. Restore verifies them before exposing anything. A manifest entry that names a record absent from the bundle, or a revision higher than the record's, makes the bundle invalid (typed `INVALID_BUNDLE`).
3. **Bundle version.** A bundle with a manifest is a new schema version (v2). A bundle without one is v1. Restore keeps accepting v1, subject to rules 9 to 11. Restore rejects any other version, as SC-006 requires.
4. **Restore applies the manifest and the ledger.** Every record named by the bundle manifest or by the ledger is restored in its withdrawn representation (version 2, or the revision the manifest records; text `null`), so it is absent from `get`, search, claim views and the next export. Claims that depend on it follow A1 rule 4. Restore never discards a withdrawal.
5. **A bundle without manifest is not exempt.** A v1 bundle has no manifest, so its withdrawals come from the ledger alone. It passes the same gate as a v2 bundle.
6. **Empty target stays.** The empty-target check of SC-006 (`TARGET_NOT_EMPTY`, records and receipts) is unchanged. Carrying the ledger of rule 10 to the target is a file copy by the operator, not a command.
7. **Closed failure.** If the manifest, the ledger or the watermark cannot be read, verified or applied completely, restore changes nothing and fails with a typed error. It never restores part of a bundle and never serves a record that a manifest or ledger entry names.
8. **Scope of identifiers.** A manifest names withdrawn identifiers, which reveals that a source existed and was withdrawn. The bundle already carries those identifiers, in the withdrawn representation, after a withdrawal, so the manifest adds no new disclosure. A caller without access to the namespace never sees a manifest (SC-006 scope rules).
9. **Watermark.** The watermark of a namespace is `<n>:<sha256>`: `n` is a number of distinct withdrawn record ids, and the hash covers the first `n` of them in ledger order, each followed by a line feed. It is derived from the ledger, holds no content, and the reply of `revoke`, `withdraw` and `export` reports the current one. The operator retains the latest value apart from the database, the ledger and the bundle. A ledger reaches a watermark when it holds at least `n` distinct ids of the namespace and the first `n` give that hash. No watermark is reported, and no ledger counts as current, unless rule 12 holds.
10. **Ledger.** Restore requires the withdrawal ledger of #81, independent of the bundle: `<database>.withdrawn` next to the target, or its mirror under the state directory. For a new instance the operator copies the current ledger of the source to `<database>.withdrawn` before restoring. Whether the ledger or its mirror exists is judged as it is on disk before restore opens the database, and a refused restore creates neither: a file that the restoring run creates does not count. An empty ledger reaches the zero watermark only (`0:` followed by the SHA-256 of the empty string), whoever created the file: two empty files cannot be told apart, and the operator's watermark is what states that there were no withdrawals. A namespace with no withdrawals is therefore restored into a new instance with the source's ledger and the zero watermark.
11. **Gate.** The operator passes the required watermark in `CORTEX_WITHDRAWAL_WATERMARK`, never inside the bundle. Before writing anything restore fails with `UNAVAILABLE`, leaves the target empty and says in `detail` what is wrong and what to do, starting with one of these codes: `WITHDRAWAL_LEDGER_MISSING` (no ledger), `WITHDRAWAL_LEDGER_UNREADABLE` (the ledger or an existing mirror cannot be read, or has a malformed line), `WITHDRAWAL_WATERMARK_MISSING` (no watermark), `WITHDRAWAL_WATERMARK_INVALID` (not of the form of rule 9), `WITHDRAWAL_LEDGER_STALE` (the ledger does not reach the required watermark, or the one a v2 bundle carries). The last one means only that they do not match: the ledger is older, names other ids, or holds the same ids in another order, and `detail` says so and how to get a new watermark (see [Limit that remains](#limit-that-remains)). There is no flag to skip the gate.
12. **The ledger is never behind what reads hide.** A withdrawal appends to the ledger, before it commits, every record that reads hide from then on: the named sources and everything derived from them, at any depth. The traversal bound of A1 limits claim marking, not what the ledger records. This also holds when the withdrawal is interrupted before recomputation. Opening a database completes its ledger with any such record it lacks. If the ledger cannot be completed, the withdrawal, `export` and any other reply that would report a watermark fail with `UNAVAILABLE`. A ledger with a malformed line counts as one that cannot be completed: a write that would add to it records nothing in any ledger file.

## Acceptance tests

Each test must fail before the implementation and pass after it, on the A1 synthetic fixture, with network denied.

A5-8 and A5-9 are regression guards that cite tests already committed in `tests/sc007_a1_withdrawal.test.ts`, by title. The spec checks of this annex are in `tests/docs_sc007_a5.test.ts`. The contract of rules 9 to 12 is `tests/sc007_a5_restore_gate.test.ts` (A5-10 to A5-17). A5-1 to A5-7, A5-18 and the cases of rules 9, 10 and 12 are in `tests/sc007_a5_manifest.test.ts`. Restore tests of other subjects supply ledger and watermark through `tests/support/restore_gate.ts`.

| ID | Test | Expected |
|---|---|---|
| A5-1 | Export after withdrawal carries a manifest with the source id and the revision, and no text. Inspect the serialised bundle | Manifest present, v2. The secret text appears nowhere in the bundle |
| A5-2 | Tamper with a manifest entry, or drop the manifest from a v2 bundle, then restore | `INVALID_BUNDLE`. Nothing restored |
| A5-3 | Manifest entry for a record the bundle does not contain, or with a revision above the record's | `INVALID_BUNDLE`. Nothing restored |
| A5-4 | Restore a v1 bundle (no manifest) with a current ledger and watermark | Restored, with every record the ledger names withdrawn |
| A5-5 | Restore a v2 bundle whose manifest names a source still carrying its text in the bundle (hand-built) | The source is restored withdrawn: `get` text `null`, absent from search and export |
| A5-6 | Restore a v2 bundle into the instance that exported it after a withdrawal (it holds records) | `TARGET_NOT_EMPTY`. Nothing restored, its withdrawals intact |
| A5-7 | Restart the restored store and rebuild the index | A5-5 still holds |
| A5-8 | `tests/sc007_a1_withdrawal.test.ts`, `rule 5: restore keeps withdrawals; export carries no withdrawn text` | Its assertions hold; the harness supplies ledger and watermark. Regression guard for A1 rule 5 |
| A5-9 | Same file: the `A1-7` interrupted-withdrawal tests, `r6: every text read path hides the derived set in the interrupted window` and `r2 property: after a withdrawal no public operation returns text of a withdrawn or derived source` | Pass, unchanged. Regression guards for A1 rules 4 and 5 |
| A5-10 | Bundle exported before two revocations, restored into a new instance with the current ledger and the current watermark (or an earlier one) | Restored; both revoked sources have text `null` and are absent from search and export; the kept source is intact |
| A5-11 | Same bundle, new instance without the ledger, also with a watermark of zero withdrawals | `UNAVAILABLE`, `WITHDRAWAL_LEDGER_MISSING`. Target empty |
| A5-12 | Same bundle, ledger older than the required watermark, or with other ids | `UNAVAILABLE`, `WITHDRAWAL_LEDGER_STALE`. Target empty |
| A5-13 | Same bundle and ledger, no watermark | `UNAVAILABLE`, `WITHDRAWAL_WATERMARK_MISSING`. Target empty |
| A5-14 | A withdrawal whose derived set passes the traversal bound, interrupted before recomputation; its ledger and watermark restore an earlier bundle into a new instance | The ledger names every derived source; no text of a withdrawn or derived source comes back |
| A5-15 | A namespace with no withdrawals, restored into a new instance with the source's empty ledger and the zero watermark | Restored, text intact |
| A5-16 | Ledger with a malformed line | `UNAVAILABLE`, `WITHDRAWAL_LEDGER_UNREADABLE`. Target empty |
| A5-17 | Watermark that is not of the form of rule 9 | `UNAVAILABLE`, `WITHDRAWAL_WATERMARK_INVALID`. Target empty |
| A5-18 | A v2 bundle that carries a watermark the ledger does not reach, with a required watermark it does reach | `UNAVAILABLE`, `WITHDRAWAL_LEDGER_STALE`. Target empty |

The negative scenarios are A5-2 to A5-6, A5-11 to A5-14 and A5-16 to A5-18. Their expected outcome is a closed failure or a withdrawn record, never a withdrawn source's text served as current.

## Limit that remains

The gate is only as current as the watermark the operator passes. A ledger and a watermark that are both older than a withdrawal agree with each other, and restore cannot know about that withdrawal: with no third witness, no check can. If the current watermark is lost, do not restore with an older one. If the ledger and its mirror are lost, restore stays unavailable.

The watermark also depends on the order of the ledger, which the mechanism of #81 does not always keep: a ledger rebuilt from the database takes the order of the database, and a mirror that missed a write gets the line later, in another order. Such a ledger can be complete and still not match the retained watermark; restore then fails closed. To get a new watermark, run `export` on the instance that holds the database and the rebuilt ledger, retain the watermark it reports, and carry that same ledger file to the target. If no such instance is left and neither the ledger nor the mirror keeps the order, restore stays unavailable.

## What this annex does not cover

- Withdrawals shared between instances automatically, or a registry service. The operator carries the ledger and the watermark.
- Restoring into a non-empty target. `TARGET_NOT_EMPTY` stays.
- Reasons, claims or derived text. The manifest carries identifiers and revisions only.
- Expiry of sources ([A4](SC-007-A4-source-validity.md)), cache policy ([A2](SC-007-A2-cache-policy-revision.md)) and deletion receipts ([A3](SC-007-A3-deletion-receipt.md)).
- The policy revision that SC-007 decision 7 also puts in a snapshot, and physical erasure, which decision 7 separates from access invalidation.
- The SC-006 text. Once rules 9 to 12 are implemented, restoring into a new instance (SC-006 scenario and `restore` row) also needs a ledger and a watermark, and rule 3 may touch "Reject unsupported versions". SC-006 needs its own amendment for that; this annex does not edit it.

## Estimated slices

Estimates are for planning, not commitments, and include tests and review.

| Slice | Content | Estimate |
|---|---|---|
| S1 | Manifest in export, v2 schema version, hashes (rules 1 to 3), tests A5-1 to A5-3 | 1 day |
| S2 | Restore applies the manifest, closed failure (rules 4, 6, 7), tests A5-5 to A5-7 | 1 to 1.5 days |
| S3 | Watermark, ledger requirement and gate (rules 5, 9 to 12), tests A5-4 and A5-10 to A5-18; existing restore tests supply ledger and watermark | 2 days |
| S4 | Wire the regression guards A5-8 and A5-9 into the gate | 0.5 day |

## Cycle and gate

No cycle contract covers this annex today. It would run in a future cycle contract, written after the operator approves this text, against gate G3 (export and restore) together with the A1 slice already merged. It is not part of G1.

## Implementation

Rules 1 to 12 are implemented in `src/store.ts` (2026-12-22). No cycle contract in [cycles.md](../contracts/cycles.md) covers them: the work has no recorded cycle or gate receipt, and nothing here claims G3.

A v2 bundle is `{schema_version: 2, namespace, records, record_hashes, withdrawals: [{record_id, version}], withdrawal_hashes, watermark, sha256}`; `sha256` covers every field before it, in that order. The reply of `revoke`, `withdraw` and `export` carries `watermark`. The stored idempotency receipt does not, so a replayed request reports the watermark in force.

[SC-006 annex A4](SC-006-A4-record-fields.md) would amend this: `export` writes `schema_version` 3, the v2 layout with four more fields in each record. Versions 1 and 2 are still restored, under the rules above.

## Open points for the operator

- Whether the manifest should list the reason record identifier. The proposal omits it, so the manifest stays free of anything but source ids and revisions.
- Confirmation of the drafting of the 2026-12-22 amendment, which the status line's approval does not cover: the watermark format, the environment variable, the failure codes, rule 12, the empty ledger of rule 10, and the order dependence as a declared limit.
- Confirmation of the v2 field layout of [Implementation](#implementation), which the annex had left open.
- The watermark a v2 bundle carries keeps the order of the ledger at its export. If that order is later lost, the bundle stays `WITHDRAWAL_LEDGER_STALE` even with a new required watermark, because rule 11 requires both.
