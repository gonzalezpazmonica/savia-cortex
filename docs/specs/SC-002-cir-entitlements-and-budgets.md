# SC-002 — Cognitive Inference Runtime boundaries

**Status:** PROPOSED · **Version:** 0.1 · **Implementation:** none

## Goal

Route an inference request only to a provider and entitlement permitted for its purpose, data classification and budget, while preserving useful deterministic behavior when inference is unavailable.

## Requirements

- The deterministic profile performs no model call and no network request.
- Provider eligibility is represented per provider, plan, principal, purpose and execution mode; unknown is never treated as supported.
- Budget reservation precedes dispatch. Reported usage reconciles the reservation; unavailable usage remains unknown.
- Cancellation stops local waiting and requests provider cancellation where supported. The receipt records the final known state.
- Authorization and quota failures are not automatically retried.
- Fallback cannot increase data egress, cost, privilege or recursion without a separate grant.
- Adapters declare capabilities and version; unsupported output requirements fail before dispatch.

## Release operation

The external adapter extracts a structured evidence proposal from an authorized synthetic episode. Persist pending jobs with leases, correlation ID and durable receipts. After restart, reconcile any dispatch with an unknown outcome, then resume only eligible jobs with a current grant and a newly acquired lease. Enforce an independent call budget at each delegation and reject cycles or missing policy context before dispatch. Circuit-break on exhausted quota. A separate mock mode supplies deterministic failure and swap cases.

## Acceptance scenarios

1. With no provider configured, deterministic operations succeed and outbound network attempts equal zero.
2. With an expired entitlement, dispatch is denied before request data leaves the process and returns `ENTITLEMENT_DENIED`.
3. With budget below the minimum reservation, no provider call occurs and result is `BUDGET_EXCEEDED`.
4. With quota exhausted, the receipt records the provider response and no retry occurs.
5. With a cancelled job, Cortex stops waiting within the declared deadline and reports whether provider cancellation was confirmed or unknown.
6. With the preferred provider unavailable, Cortex abstains unless an explicitly authorized fallback is available.

## Evidence

Record sanitized request metadata, adapter and provider versions, entitlement evidence reference (not credential), test conditions and receipts. A mock validates runtime mechanics only; it does not establish real provider support or plan eligibility.
