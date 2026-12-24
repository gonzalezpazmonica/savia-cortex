# SC-006 annex A2 — Export and restore with the withdrawal gate of SC-007 A5

**Status:** PROPOSED. DRAFT, not approved by anyone. This annex amends nothing in force: [SC-006](SC-006-deterministic-first-slice.md) stays APPROVED as written until the operator approves this text. **Entry condition:** met. PR #84, which implements [SC-007 annex A5](SC-007-A5-withdrawal-manifest-restore.md), was merged as `d862ddc` (head `bf5c60b`), so the code already behaves as below. If that merge is reverted, this annex is discarded.

## Why

SC-006 says that export produces "versioned records and manifest with record hashes" and that restore needs "export bundle and empty target". Annex A5 changes both, and PR #84 leaves this amendment pending.

## Proposed changes to the operation contract

| Operation | Required input | Output |
|---|---|---|
| revoke | unchanged | new version, receipt, current watermark |
| export | authorized namespace | bundle of schema version 2: records, record hashes, manifest of withdrawals in force (ids and revisions, no content), watermark, bundle hash |
| restore | bundle of version 1 or 2; empty target stored in a file; the source's current withdrawal ledger beside the target, or its mirror; `CORTEX_WITHDRAWAL_WATERMARK` kept by the operator | verified record count, or typed failure that writes nothing |

## Proposed additional text

Restore fails closed with `UNAVAILABLE` and a `detail` that starts with a `WITHDRAWAL_*` code and says how to recover, when the ledger or the watermark is missing, unreadable, malformed or does not match (rules 9 to 12 of A5). There is no option to skip this. This applies to bundles of version 1 too. A record that the ledger or the manifest names is restored withdrawn, without its text. Restore does not detect a ledger and a watermark that are both older than a withdrawal.

SC-006 says that identical replays return the original receipt. That stays for the receipt. The watermark is the one in force when the reply is made and is not part of the original receipt: an identical replay returns the same `receipt` (and record and version), and its watermark can be newer than the one of the first reply. A criterion that expects the original apply receipt, such as criterion 3 of [SC-008](SC-008-mcp-proposals.md), compares the receipt without the watermark.

## Proposed acceptance criterion 5

Export and restore preserve source references, versions and revocation. A damaged bundle leaves the target empty. A bundle exported before a withdrawal does not bring the text back, on the same instance or a new one, when the current ledger and watermark are supplied; without them nothing is restored.

Criterion 1 is unchanged in wording; its full scenario now includes carrying the ledger and the watermark.

## Acceptance tests

Those of A5 (`tests/sc007_a5_restore_gate.test.ts` and `tests/sc007_a5_manifest.test.ts`, both as of PR #84) and the SC-006 scenario with network denied.

## What it does not change

The G1 decision of 2026-12-08 was taken on SC-006 as approved. Approving this annex does not reopen it and does not claim G3.
