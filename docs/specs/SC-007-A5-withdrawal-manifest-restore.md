# SC-007 annex A5 — Withdrawal manifest in the export bundle, applied at restore

**Status:** PROPOSED. This annex amends nothing in force. [SC-007](SC-007-revisable-decisions.md) and [annex A1](SC-007-A1-source-withdrawal-slice.md) stay as they are and this annex is not approved. **Entry condition:** G1 closed, that is, the [SC-006](SC-006-deterministic-first-slice.md) acceptance run recorded, A1 approved (it is, since 2026-12-09, and is implemented in #74), and the operator's approval of this text. Until then nothing here is implemented, scheduled or claimed. The operator chose this route on 2026-12-10 ("Anexo con manifiesto") among the options in the restore-after-withdrawal note (`docs/research/restore-retirada-decision.md`, commit 6f22e77 on branch `agent/fix-20261210-cortex-restore-retirada`, not yet merged).

## Why

The Codex audit of `main` after #74 (P1) reproduced this: observe a source, export, withdraw the source, restore the earlier bundle into a new store, and `get` returns the original text. A1 rule 5 says "Restore is unchanged from SC-006 and keeps withdrawals", which covers a bundle exported after the withdrawal, and A1 leaves "restoring a withdrawn item with a withdrawal mark" out of scope. The bundle carries `schema_version`, `namespace`, `records`, `record_hashes` and `sha256` and no withdrawals, and restore accepts only an empty target, so a new store has no withdrawal to consult.

## What this annex can and cannot close

This matters for reading the criteria, so it comes first.

- A manifest travels **inside** the bundle. It lists the withdrawals in force **when the bundle is exported**. A withdrawal made after the export is not in that bundle, and no text in the bundle can say so.
- Therefore the manifest alone does **not** close the audit's reproduction (export, then withdraw, then restore the earlier bundle into a fresh store). In that case the bundle has no manifest entry and the fresh target has no withdrawals of its own.
- The manifest closes the cases where the withdrawal is known at export time, or already recorded in the target. The remaining case needs the target to learn the withdrawal from somewhere other than the bundle. Rule 6 and the open points below say how.

## Proposed rules

1. **Manifest.** An export carries a `withdrawals` manifest: for each withdrawn source in the namespace, its source identifier and the revision (record version) at which it was withdrawn. It carries no text, no snippet, no reason record identifier and no claim content. Sources that A1 rule 5 treats as derived from a withdrawn source appear as withdrawn in the bundle already, and also appear in the manifest. An empty manifest is written as an empty list, never omitted.
2. **Integrity.** The manifest is covered by the bundle `sha256` and its entries by their own hashes, like `record_hashes`. Restore verifies them before exposing anything. A manifest entry that names a record absent from the bundle, or a revision higher than the record's, makes the bundle invalid (typed `INVALID_BUNDLE`).
3. **Bundle version.** A bundle with a manifest is a new schema version (v2). A bundle without one is v1. Restore keeps accepting v1. Restore rejects any other version, as SC-006 requires.
4. **Restore applies two sets.** Restore applies the withdrawals in the bundle manifest and the withdrawals already recorded in the target instance, as their union. Every record they name is restored in its withdrawn representation (version at the recorded revision, text `null`), so it is absent from `get`, search, claim views and the next export. Claims that depend on it follow A1 rule 4. Restore never discards a withdrawal: the union can only add.
5. **Not covered.** A v1 bundle has no manifest. Restore marks the result explicitly as `withdrawals_covered: false` in its reply and in the receipt, and warns that withdrawals made after that export are unknown. It still applies rule 4 for the target's own withdrawals. Whether restore of a v1 bundle blocks is an open point; the proposal is that it does not block (see below).
6. **Target's own withdrawals.** For rule 4 to mean anything on a restore, the target must be able to hold withdrawals while it holds no records. The proposal is that the check for an empty target concerns records and receipts only, as today, and that withdrawals are recorded in the target by an explicit operator step before the restore (for example, applying a manifest from a newer bundle). How that step is carried out is an open point; this annex defines no new operation.
7. **Closed failure.** If the manifest cannot be read, verified or applied completely, restore changes nothing and fails with a typed error. It never restores part of a bundle and never serves a record that a manifest entry names.
8. **Scope of identifiers.** A manifest names withdrawn identifiers, which reveals that a source existed and was withdrawn. The bundle already carries those identifiers, in the withdrawn representation, after a withdrawal, so the manifest adds no new disclosure. A caller without access to the namespace never sees a manifest (SC-006 scope rules).

## Acceptance tests

Each test must fail before the implementation and pass after it, on the A1 synthetic fixture, with network denied.

A5-8 and A5-9 are regression guards that cite tests already committed in `tests/sc007_a1_withdrawal.test.ts`, by title. A5-10 describes two scenarios in prose: an independent draft of tests for them exists only as an uncommitted file in a reviewer's worktree and is in no branch, so this annex does not cite it. Slice S4 commits those tests to the repository first; until then A5-10 has no verifiable test.

| ID | Test | Expected |
|---|---|---|
| A5-1 | Export after withdrawal carries a manifest with the source id and the revision, and no text. Inspect the serialised bundle | Manifest present, v2. The secret text appears nowhere in the bundle |
| A5-2 | Tamper with a manifest entry, or drop the manifest from a v2 bundle, then restore | `INVALID_BUNDLE`. Nothing restored |
| A5-3 | Manifest entry for a record the bundle does not contain, or with a revision above the record's | `INVALID_BUNDLE`. Nothing restored |
| A5-4 | Restore a v1 bundle | Restored as before. The reply and receipt say `withdrawals_covered: false`. The warning is present |
| A5-5 | Restore a v2 bundle whose manifest names a source still carrying its text in the bundle (hand-built) | The source is restored withdrawn: `get` text `null`, absent from search and export |
| A5-6 | Target already holds a withdrawal for a source in the bundle, then restore | The source is restored withdrawn. The union rule holds. No withdrawal is lost |
| A5-7 | Restart the restored store and rebuild the index | A5-5 and A5-6 still hold |
| A5-8 | `tests/sc007_a1_withdrawal.test.ts`, `rule 5: restore keeps withdrawals; export carries no withdrawn text` | Passes, unchanged. Regression guard for A1 rule 5 |
| A5-9 | Same file: the `A1-7` interrupted-withdrawal tests, `r6: every text read path hides the derived set in the interrupted window` and `r2 property: after a withdrawal no public operation returns text of a withdrawn or derived source` | Pass, unchanged. Regression guards for A1 rules 4 and 5 |
| A5-10 | Scenarios (no committed test yet, see above): export, then withdraw, then restore the earlier bundle into a fresh store, and check `search` and `get` | **Not closed by the manifest alone** (see "What this annex can and cannot close"). They pass only when the target already holds the withdrawal under rule 6. Until the operator decides the open point on that route, they stay as recorded known failures and this annex does not claim them |

The negative scenarios are A5-2, A5-3, A5-4, A5-5, A5-6 and A5-10. Their expected outcome is a closed failure or a withdrawn representation: invalid bundle, an explicit not-covered mark, or a withdrawn record, never a withdrawn source's text served as current. A5-10 records the one scenario this annex leaves open.

## What this annex does not cover

- A bundle exported before a withdrawal restored into a target that has not learned that withdrawal. This is the audit's reproduction and the two scenarios of A5-10.
- A v1 bundle already exported. It keeps no manifest and cannot be repaired by this annex.
- Withdrawals between instances shared automatically, or a registry outside the database. Both are option (c) of the restore note and an architecture decision. This annex defines neither.
- Restoring into a non-empty target. `TARGET_NOT_EMPTY` stays.
- Reasons, claims or derived text. The manifest carries identifiers and revisions only.
- Expiry of sources ([A4](SC-007-A4-source-validity.md)), cache policy ([A2](SC-007-A2-cache-policy-revision.md)) and deletion receipts ([A3](SC-007-A3-deletion-receipt.md)).
- The SC-006 text. If the operator reads rule 3 as touching "Reject unsupported versions", SC-006 needs its own amendment; this annex does not edit it.

## Estimated slices

Estimates are for planning, not commitments, and include tests and review.

| Slice | Content | Estimate |
|---|---|---|
| S1 | Manifest in export, v2 schema version, hashes (rules 1 to 3), tests A5-1 to A5-3 | 1 day |
| S2 | Restore applies manifest and target withdrawals, closed failure (rules 4, 7), tests A5-5 to A5-7 | 1 to 1.5 days |
| S3 | v1 not-covered mark in reply and receipt, warning (rule 5), test A5-4 | 0.5 day |
| S4 | Commit tests for the A5-10 scenarios, wire A5-8 to A5-10, and record the known failures | 0.5 day |
| S5 | Only if the operator picks a route for rule 6: how the target learns a withdrawal before restore | not estimated until decided |

## Cycle and gate

No cycle contract covers this annex today. It would run in a future cycle contract, written after the operator approves this text, against gate G3 (export and restore) together with the A1 slice already merged. It is not part of G1.

## Open points for the operator

- **Restore of a v1 bundle.** Options: (a) restore and warn, without blocking, as proposed; (b) block with a typed failure unless the operator passes an explicit acknowledgement; (c) reject v1 outright. Option (c) breaks every bundle already exported and touches SC-006. The proposal takes (a).
- **How the target learns a withdrawal before restore** (rule 6, and the scenarios in A5-10). Options: (a) accept that a withdrawal is per instance and a bundle exported earlier does not inherit it, and record the two scenarios as accepted known failures; (b) an operator step that applies a withdrawal-only manifest to an empty target before restore; (c) a registry outside the database, shared between instances. (b) and (c) are the only ways to close A5-10, and (c) is an architecture decision.
- Whether the manifest should list the reason record identifier. The proposal omits it, so the manifest stays free of anything but source ids and revisions.
