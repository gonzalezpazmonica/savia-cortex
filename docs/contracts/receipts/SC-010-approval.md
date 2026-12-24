# Approval receipt — SC-010 (batch load)

This receipt records an approval and a grant to build, not an execution receipt of a cycle contract. Values that were not recorded are marked "not recorded". They are not estimated.

| Field | Value |
|---|---|
| Decision | SC-010 approved with the recommendations of the spec itself, and its whole implementation authorized |
| Date | 2026-12-23 |
| Mode | Written answer of the operator, quoted below, applied to SC-010 by the task order for this work |
| Grant reference | not recorded (no immutable link to the written answer) |
| Approved revision | [SC-010](../../specs/SC-010-batch-load.md) as of commit `4f9e74e`, file blob `eb7d8aa1bf56eef5523771fb90b435c210afde37` |
| Contract | None. No cycle contract in [cycles.md](../cycles.md) covers SC-010, and none is written here |
| Approved by | The repository operator |

## The written answer

The operator answered in writing on 2026-12-23:

> «Apruebo SC-009 y los que sean necesarios para seguir avanzando. Necesitamos agilizar el desarrollo de Cortex»

The sentence does not name SC-010 nor any of its decisions. That it covers SC-010, with the recommendations of the spec, is stated by the task order that quotes it. SC-009 is not part of this receipt.

## Scope of the task order

- Register SC-010 as approved with the recommendations of the spec, and record this receipt.
- Build SC-010 whole on the branch `agent/spec-20261223-carga-por-lotes`, tests first.
- Measure the load of 2500 invented sections of similar size before and after.
- Limits: invented data only, no network, no models, no new dependencies, no skipped tests and no lowered thresholds.
- Push the branch. No pull request.

## Decisions of the spec

Each was adopted as the spec recommends it. The operator did not answer them one by one.

| # | Adopted |
|---|---|
| D1 | All-or-nothing batch |
| D2 | No export limit changes. The spec for a larger or paged export, wanted before replacement is used on a live corpus, is not written |
| D3 | 500 items per batch, `cache_spill=OFF`, at most 1000 records withdrawn, derived ones included |
| D4 | Receipts do not survive `restore`; the guide says so |
| D5 | Cortex does not learn which records form a document |
| D6 | A batch item and a single command share receipts |
| D7 | `revoke`, `withdraw` and `recompute` are unchanged. The spec about their unlimited cascade, to be decided before derived records are used in bulk, is not written |

## What this approval does not do

- It does not merge, open a pull request, release or deploy anything.
- It does not mark G3 or any other gate as met.
- It does not approve other specs, and does not change MCP, SC-008, export or restore.
- It does not authorize private or real data, network access, models, paid calls or new dependencies.
