# SC-006 annex A1 — Restore of a bundle with an unknown schema version

**Status:** PROPOSED. This annex amends nothing in force. [SC-006](SC-006-deterministic-first-slice.md) stays APPROVED as written and none of its criteria changes. Adopting any text below would need a new owner approval of SC-006. **Entry condition:** G1 closed, that is, the SC-006 acceptance run recorded, and the operator's approval of this text. Until then nothing here is implemented, scheduled or claimed.

## Why

Case ADV-19 in [the conformance table](../research/adversarial-case-conformance.md), gap G-3. The operation contract of SC-006 says restore rejects unsupported versions, and AC 5 leaves the target empty for a damaged bundle. No numbered criterion names an unknown version. Rejection already meets the safety goal. This annex only makes that behavior a test.

## Proposed criterion

An export bundle whose schema version is missing, not an integer, or not one the running build lists as supported is rejected as a whole. The system returns a typed failure, imports no record, writes no receipt, builds no index and leaves the target as empty as before. The reply does not repeat text from the bundle. A valid hash does not rescue an unknown version, since the hash is unkeyed and can be recomputed by anyone.

## Acceptance tests

Each test must fail before the implementation and pass after it, on a synthetic fixture, with network denied.

| ID | Test | Expected |
|---|---|---|
| U6-1 | Restore a bundle whose version is higher than any supported one | Typed failure. Zero records, zero receipts, empty index |
| U6-2 | Same with version 0 | Same outcome |
| U6-3 | Same with the version field missing | Same outcome |
| U6-4 | Same with the version as a string or a decimal | Same outcome |
| U6-5 | Unknown version with every hash recomputed to match | Same outcome |
| U6-6 | Unknown version into a target that is not empty | Typed failure. Existing records unchanged |
| U6-7 | Read the failure reply | It contains no text, identifier or count taken from the bundle |
| U6-8 | After each rejection, restore a valid bundle into the same target | It succeeds, which shows the target was left clean |

The negative scenarios are U6-1 to U6-7. Their expected outcome is a closed failure: typed rejection and an empty target.

## Cycle and gate

No cycle contract covers this annex today. It would run in a future cycle contract, written after EC-02 closes and after the owner approves any change to SC-006, against gate G3 (migrations, backup and restore drill). It is not part of G1.

## Open points for the operator

- Whether the failure keeps the existing `INVALID_BUNDLE` code or gets a code of its own for unsupported versions.
- Whether a quarantine area for rejected bundles is wanted. Rejection without quarantine already meets the safety goal, and quarantine would hold untrusted data on disk, so this annex does not propose it.
