# SC-006 — First deterministic vertical slice

**Status:** APPROVED by the owner on 2026-12-01 (interactive question) · [Approval receipt](../contracts/receipts/SC-006-approval.md) · **Gate:** G1 · **Depends on:** SC-005 decision

This storage slice is an internal milestone. The release scenario and its additional guarantees are defined in [SC-007](SC-007-revisable-decisions.md) and the [release contract](../releases/v0.1.md).

## User scenario

On a clean Linux host, a local operator records a synthetic observation, searches for it within an authorized namespace, revokes it and restores an export into a new instance. The same workflow works without Savia, GPU, model weights or outbound requests after installation.

## Operation contract

| Operation | Required input | Output |
|---|---|---|
| observe | namespace, source_ref, observed_at, text, idempotency_key | record_id, version, receipt |
| search | namespace, query, limit 1–50 | ordered visible references with versions, source_refs and truncation flag |
| revoke | namespace, record_id, expected_version, reason, idempotency_key | new version, receipt |
| export | authorized namespace | versioned records and manifest with record hashes |
| restore | export bundle and empty target | verified record count or typed failure |

Identity and scope come from local configuration. Dates are RFC 3339 UTC. Bound input text to 64 KiB and queries to 1 KiB in UTF-8. Validate inputs before storage. Treat absent and inaccessible records alike in ordinary responses. Namespace filtering precedes scoring and counts. Bind idempotency to identity, operation, namespace and canonical payload hash. Identical replays return the original receipt. A changed payload under the same key returns CONFLICT. Stale versions return STALE_VERSION.

The export manifest includes revocation state and schema version. Verify all hashes before exposing restored data. Reject unsupported versions, malformed data and nonempty targets. Rebuild indexes from canonical records and retain all revocations.

## Acceptance

1. A clean install runs the full scenario with network denied and no GPU or model dependencies.
2. Identical text in two namespaces yields only the caller's records and counts. Unauthorized revoke changes zero records.
3. Duplicate ingestion produces one durable record. A competing stale revocation creates no extra version.
4. After revocation, restart and index rebuild, the record stays out of ordinary results.
5. Export and restore preserve source references, versions and revocation. A damaged bundle leaves the target empty.
6. Evidence records commit, OS/architecture, install steps, commands, fixtures and observed results. Linux ARM64 stays unverified until run on that architecture.
