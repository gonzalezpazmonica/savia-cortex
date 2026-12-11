# SC-007 annex A5 — Withdrawal manifest in the export bundle, applied at restore

**Status:** APPROVED (2026-12-11, approved by the operator by interactive question on 2026-12-11). This annex amends nothing in force. [SC-007](SC-007-revisable-decisions.md) stays PROPOSED and [annex A1](SC-007-A1-source-withdrawal-slice.md) stays as it is. **Entry condition:** G1 closed, that is, the [SC-006](SC-006-deterministic-first-slice.md) acceptance run recorded, A1 approved (it is, since 2026-12-09, and is implemented in #74), and the operator's approval of this text. Until then nothing here is implemented, scheduled or claimed. The operator chose this route on 2026-12-10 ("Anexo con manifiesto") among the options considered after the Codex audit.

## Why

The Codex audit of `main` after #74 (P1) reproduced this: observe a source, export, withdraw the source, restore the earlier bundle into a new store, and `get` returns the original text. A1 rule 5 says "Restore is unchanged from SC-006 and keeps withdrawals", which covers a bundle exported after the withdrawal, and A1 leaves "restoring a withdrawn item with a withdrawal mark" out of scope. The bundle carries `schema_version`, `namespace`, `records`, `record_hashes` and `sha256` and no withdrawals, and restore accepts only an empty target, so a new store has no withdrawal to consult.

## Scope

On 2026-12-11 the operator decided: "Fuera de alcance, declarado". This annex covers:

- bundles exported **from its entry into force** (v2, with a manifest), including those exported by the instance that performed the withdrawal.

The instance that withdrew is not a valid restore target: a withdrawal needs a record, so that instance holds records, and restore into a non-empty target fails with `TARGET_NOT_EMPTY`. Its withdrawals stay in its own store and reach other instances only through the manifest of a bundle it exports. This annex therefore defines no "target's withdrawals" step at restore.

A manifest travels inside the bundle and lists the withdrawals in force when the bundle is exported. It cannot know a later withdrawal. That case is declared out of scope, with its reason, in the section "Fuera de alcance" below. It is not claimed as closed.

## Proposed rules

1. **Manifest.** An export carries a `withdrawals` manifest: for each withdrawn source in the namespace, its source identifier and the revision (record version) at which it was withdrawn. It carries no text, no snippet, no reason record identifier and no claim content. Sources that A1 rule 5 treats as derived from a withdrawn source appear as withdrawn in the bundle already, and also appear in the manifest. An empty manifest is written as an empty list, never omitted.
2. **Integrity.** The manifest is covered by the bundle `sha256` and its entries by their own hashes, like `record_hashes`. Restore verifies them before exposing anything. A manifest entry that names a record absent from the bundle, or a revision higher than the record's, makes the bundle invalid (typed `INVALID_BUNDLE`).
3. **Bundle version.** A bundle with a manifest is a new schema version (v2). A bundle without one is v1. Restore keeps accepting v1. Restore rejects any other version, as SC-006 requires.
4. **Restore applies the manifest.** Restore applies the withdrawals in the bundle manifest. Every record it names is restored in its withdrawn representation (version at the recorded revision, text `null`), so it is absent from `get`, search, claim views and the next export. Claims that depend on it follow A1 rule 4. Restore never discards a withdrawal.
5. **Bundle without manifest warns.** A v1 bundle has no manifest. Restore of it succeeds (it does not block), and it must say so: the reply and the receipt carry `withdrawals_covered: false` and a warning with the stable code `WITHDRAWALS_NOT_COVERED`, stating that withdrawals made after that export are unknown. Restore of a v2 bundle carries `withdrawals_covered: true`.
6. **Empty target stays.** The empty-target check of SC-006 (`TARGET_NOT_EMPTY`, records and receipts) is unchanged. This annex defines no operation to import withdrawals from elsewhere.
7. **Closed failure.** If the manifest cannot be read, verified or applied completely, restore changes nothing and fails with a typed error. It never restores part of a bundle and never serves a record that a manifest entry names.
8. **Scope of identifiers.** A manifest names withdrawn identifiers, which reveals that a source existed and was withdrawn. The bundle already carries those identifiers, in the withdrawn representation, after a withdrawal, so the manifest adds no new disclosure. A caller without access to the namespace never sees a manifest (SC-006 scope rules).

## Acceptance tests

Each test must fail before the implementation and pass after it, on the A1 synthetic fixture, with network denied.

A5-8 and A5-9 are regression guards that cite tests already committed in `tests/sc007_a1_withdrawal.test.ts`, by title. The spec checks of this annex are in `tests/docs_sc007_a5.test.ts`.

| ID | Test | Expected |
|---|---|---|
| A5-1 | Export after withdrawal carries a manifest with the source id and the revision, and no text. Inspect the serialised bundle | Manifest present, v2. The secret text appears nowhere in the bundle |
| A5-2 | Tamper with a manifest entry, or drop the manifest from a v2 bundle, then restore | `INVALID_BUNDLE`. Nothing restored |
| A5-3 | Manifest entry for a record the bundle does not contain, or with a revision above the record's | `INVALID_BUNDLE`. Nothing restored |
| A5-4 | Restore a v1 bundle (no manifest) | Restored as before. The reply and the receipt both carry `withdrawals_covered: false` and the warning `WITHDRAWALS_NOT_COVERED`. Restore of a v2 bundle carries `withdrawals_covered: true` and no such warning |
| A5-5 | Restore a v2 bundle whose manifest names a source still carrying its text in the bundle (hand-built) | The source is restored withdrawn: `get` text `null`, absent from search and export |
| A5-6 | Restore a v2 bundle into the instance that exported it after a withdrawal (it holds records) | `TARGET_NOT_EMPTY`. Nothing restored, its withdrawals intact |
| A5-7 | Restart the restored store and rebuild the index | A5-5 still holds |
| A5-8 | `tests/sc007_a1_withdrawal.test.ts`, `rule 5: restore keeps withdrawals; export carries no withdrawn text` | Passes, unchanged. Regression guard for A1 rule 5 |
| A5-9 | Same file: the `A1-7` interrupted-withdrawal tests, `r6: every text read path hides the derived set in the interrupted window` and `r2 property: after a withdrawal no public operation returns text of a withdrawn or derived source` | Pass, unchanged. Regression guards for A1 rules 4 and 5 |

The negative scenarios are A5-2, A5-3, A5-4, A5-5 and A5-6. Their expected outcome is a closed failure, an explicit not-covered warning, or a withdrawn record, never a withdrawn source's text served as current.

## Fuera de alcance

Declared by the operator on 2026-12-11. This annex does not close, does not test and does not claim:

- **A bundle exported before a withdrawal and restored into a new instance that has not learned that withdrawal.** Reason: a withdrawal is a fact of the instance that made it. A bundle cannot carry a fact that happened after it was written, and a new instance has no other channel to learn it. Closing it needs either a withdrawal-only import into an empty target or a registry shared between instances outside the database; the latter is an architecture decision and neither is taken here. Consequence: in that case `get` and `search` on the new instance can return the text the bundle holds. Operators must treat a bundle as valid only for the withdrawals known at its export.
- **A v1 bundle already exported.** It keeps no manifest and cannot be repaired by this annex. Restore of it warns (rule 5).

## What this annex does not cover

- Withdrawals shared between instances automatically, or a registry outside the database (see "Fuera de alcance").
- Restoring into a non-empty target. `TARGET_NOT_EMPTY` stays.
- Reasons, claims or derived text. The manifest carries identifiers and revisions only.
- Expiry of sources ([A4](SC-007-A4-source-validity.md)), cache policy ([A2](SC-007-A2-cache-policy-revision.md)) and deletion receipts ([A3](SC-007-A3-deletion-receipt.md)).
- The independently retained withdrawal watermark that [SC-007](SC-007-revisable-decisions.md) decision 7 asks restore to reconcile against. The manifest is weaker: it is a snapshot inside the bundle, so it cannot see a withdrawal made after the export (see "Fuera de alcance"). Closing that gap would need the watermark SC-007 describes.
- The SC-006 text. If the operator reads rule 3 as touching "Reject unsupported versions", SC-006 needs its own amendment; this annex does not edit it.

## Estimated slices

Estimates are for planning, not commitments, and include tests and review.

| Slice | Content | Estimate |
|---|---|---|
| S1 | Manifest in export, v2 schema version, hashes (rules 1 to 3), tests A5-1 to A5-3 | 1 day |
| S2 | Restore applies the manifest, closed failure (rules 4, 6, 7), tests A5-5 to A5-7 | 1 to 1.5 days |
| S3 | v1 not-covered mark in reply and receipt, warning (rule 5), test A5-4 | 0.5 day |
| S4 | Wire the regression guards A5-8 and A5-9 into the gate | 0.5 day |

## Cycle and gate

No cycle contract covers this annex today. It would run in a future cycle contract, written after the operator approves this text, against gate G3 (export and restore) together with the A1 slice already merged. It is not part of G1.

## Open points for the operator

- **Restore of a v1 bundle.** Options: (a) restore and warn, without blocking, as proposed; (b) block with a typed failure unless the operator passes an explicit acknowledgement; (c) reject v1 outright. Option (c) breaks every bundle already exported and touches SC-006. The proposal takes (a); whichever is chosen, the warning of rule 5 is required.
- Whether the manifest should list the reason record identifier. The proposal omits it, so the manifest stays free of anything but source ids and revisions.
