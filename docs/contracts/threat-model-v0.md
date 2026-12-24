# Threat model v0

**Status:** initial design inventory; no security assessment completed. [Threat tests](../research/threat-results-v0.md) record what each entry does today.

## Assets

Canonical knowledge, provenance and timestamps, namespace boundaries, revocation state, credentials, inference budgets, approval records, backups and evaluation fixtures.

## Threats to test

- Prompt injection or poisoned memory changes a claim, procedure or proposed action.
- Search, reranking, summaries, caches or exports disclose cross-namespace data.
- Revoked content reappears through derived artifacts or stale indexes.
- Model or client forges identity, approval, provenance or expected version.
- Retried requests duplicate a write or spend.
- Provider fallback leaks data or incurs cost without authorization.
- Path traversal, symlinks, SSRF, unsafe deserialization or malicious archive content crosses a boundary.
- Logs or receipts expose credentials or source text.
- Evaluator manipulation promotes an unsafe candidate.
- Resource exhaustion causes unbounded retries, queue growth or storage corruption.

## Baseline controls to specify and verify

Deny by default; ACL before retrieval; untrusted model output; least privilege; bounded inputs, outputs, time and retries; idempotent writes; version checks; local-only default; no implicit egress; secret references; minimized logs; backup integrity and restore; independent evaluation; human authorization bound to an exact candidate hash.

## Open questions

Key management and encryption at rest; OS sandbox guarantees for provider harnesses; deletion propagation through backups; multi-user identity; HTTP transport; privacy/legal review for concrete deployment. Until answered and tested, corresponding guarantees remain unsupported.
