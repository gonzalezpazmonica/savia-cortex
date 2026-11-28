# Cognitive Inference Runtime contract v0

**Status:** proposed interface; no provider is enabled or certified.

## Profiles

- `deterministic`: no model inference and no network; required baseline.
- `local-cpu` and `local-accelerated`: optional, separately installed and measured.
- `subscription`: only an official integration whose exact plan, account, purpose and unattended-use terms are verified.
- `api`: explicit provider credential and spending grant required.
- `hybrid`: routing never crosses data-egress or spending boundaries implicitly.

## Contract

An inference request includes `request_id`, `purpose`, `namespace`, data classification, capability, deadline, maximum retries, maximum cost/tokens when measurable, permitted providers, output schema and cancellation policy. Secrets are references to an OS-backed secret store and never appear in requests, receipts or logs.

Provider adapter operations: `discover`, `health`, `invoke`, `cancel`, and optional `usage`. Capabilities are discovered and versioned. Unknown usage remains `UNKNOWN`; the runtime must not fabricate token counts or cost.

## Failure states

`AUTH_REQUIRED`, `ENTITLEMENT_DENIED`, `QUOTA_EXHAUSTED`, `BUDGET_EXCEEDED`, `PROVIDER_UNAVAILABLE`, `POLICY_DENIED`, `INVALID_OUTPUT`, `CANCELLED`, `UNKNOWN_USAGE`.

No automatic retry on authorization/entitlement failures. No paid fallback without a separate budget grant. No subscription sharing, private endpoint scraping, account token extraction or quota evasion.

## Receipt

Persist provider/model/adapter versions, purpose, policy decision, timestamps, status, usage/cost if reported, input/output digests where lawful, and provenance links. Do not persist private chain-of-thought. Receipt creation must not expose source content in logs.

## Required gates

`ZERO_GPU`, `ZERO_LOCAL_MODEL`, `HEADLESS`, `SUBSCRIPTION_ELIGIBILITY`, `PROVIDER_SWAP`, `OFFLINE_DEGRADED`, `QUOTA_EXHAUSTED`, `BUDGET_AND_CANCEL`, `NO_RECURSION`, `DATA_EGRESS`. Each result is `PASS`, `FAIL`, `NOT_TESTED` or `BLOCKED`, with evidence and test conditions. Mocks do not count as real-provider evidence.
