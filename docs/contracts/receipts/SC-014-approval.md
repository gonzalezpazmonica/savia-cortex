# Approval receipt — SC-014 (withdrawn content that comes back)

This receipt records an approval and a grant to build, not an execution receipt of a cycle contract. Values that were not recorded are marked "not recorded". They are not estimated. No acceptance criterion of the spec is met by this receipt, and it verifies none.

| Field | Value |
|---|---|
| Decision | SC-014 approved with the recommended option of each of its five decisions, and its implementation authorized |
| Date | 2026-12-24 |
| Mode | Interactive question to the operator, relayed in the assignment of the work |
| Grant reference | not recorded |
| Approved revision | [SC-014](../../specs/SC-014-withdrawn-content-seen-again.md) as of commit `48a1319`, file blob `34024ee323cbe9aa3bee9a4771a9f3a045aeef16` |
| Contract | None. No cycle contract in [cycles.md](../cycles.md) covers SC-014, and none is written here |
| Approved by | The repository operator |

## Decisions

As relayed in the assignment. No literal wording of the answer was recorded.

| # | Adopted |
|---|---|
| 1 | Recognise withdrawn text with a keyed mark |
| 2 | On a match, stop and ask for an express answer |
| 3 | With an old database, the ledger hides at read time |
| 4 | Outcomes of proposals are recorded in the main database |
| 5 | An old ledger and an old watermark together stay a documented limit |

## Scope, as assigned

Build the slices in the order of the spec, tests first. Every way in (`observe`, `batch`, acceptance of a proposal, `restore`) passes the same check, and the express answer is recorded. An assistant over MCP never receives the withdrawn text or a hint of which text matches. An absent, unreadable or changed key fails closed. Databases and copies made before keep working. Measure the cost with 10,000 and 100,000 notes.

Limits: invented data only, no network, no models, no new dependencies, no skipped tests and no lowered thresholds. A pushed branch, without a pull request.

## What this approval does not do

- It does not merge, open a pull request, release or deploy anything.
- It does not mark G3 or any other gate as met.
- It does not approve other specs.
- It does not solve the case of decision 5.
