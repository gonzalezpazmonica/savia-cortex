# Example receipt — EC-04 acceptance run (shape only)

This is a synthetic example that fixes the shape of the EC-04 execution receipt. It is not an execution receipt: every value below is invented, nothing here was run, and it claims no acceptance scenario. The real receipt is written by the S8 run on `main`, after S2 to S4 are merged, and lives under `docs/contracts/receipts/`. `tests/g2_acceptance_receipt.test.ts` checks that a receipt names every category.

| Field | Value |
|---|---|
| Commit | `0000000000000000000000000000000000000000` |
| OS | Linux (example) |
| Architecture | x86_64 (example) |
| Node.js | v0.0.0 (example) |
| Client | example-client 0.0.0 |
| Protocol version | 2025-11-25 |
| Namespace | `unshare --user --map-current-user --net`, interfaces: `lo` only (example) |
| Paid calls | 0 |

## Evidence

| # | Category | Status | Where |
|---|---|---|---|
| E1 | Protocol conformance against a real client | PASS | example: test file and test name |
| E2 | Denial evidence | PASS | example: forged namespace or principal, expired identity, equal denial of an unauthorized and an absent id |
| E3 | Cancellation and disconnect | MISS | example: a miss is recorded as a miss, with its reason |
| E4 | Limit evidence | PASS | example: oversized, malformed and over-quota requests rejected before storage |
| E5 | Error-path evidence | NOT_RUN | example: a category that was not run says so |

## Commands

```
bash scripts/test_g2_acceptance.sh
```

## Results

Example: one line per command with its exit status and the counts of passing and failing tests.

## Misses and deviations

Example: each miss or deviation with its cause, for instance the namespace mode used and any client or Node version not run.
