# G2 grant — decision packet for the owner

**Status:** DECIDED on 2026-12-08 by interactive question; see the [EC-04 grant receipt](../contracts/receipts/EC-04-grant.md). Decision 1 option A, decision 2 option B (license permitting), decision 3 as recommended, decision 4 with grant reference "not recorded". The text below is the packet as it was put to the operator.

You are asked what the grant for [EC-04](../contracts/cycles.md#ec-04--g2-mcp-stdio) authorizes. The slices are in the [G2 plan](g2-mcp-stdio.md).

## State today

- SC-003 is approved. G2 is NOT STARTED. EC-04 has no grant.
- G1 is met: you decided it on 2026-12-08 on the acceptance receipt (merged in PR #64). That EC-04 entry condition is satisfied. EC-04 stays PROPOSED until you grant G2.
- SC-008 (proposals) is PROPOSED with four open decisions. Without it, only read tools can be built.

## Decision 1 — Scope of the grant

| Option | Authorizes | For | Against |
|---|---|---|---|
| A. Read side only | S1 to S4, one slice per four-hour cycle (about four cycles), then S8 for the read side | No SC-008 decision needed. Starts as soon as you grant it (G1 is decided). Reversible by closing PRs | G2 cannot close: the roadmap exit asks for read **and** proposal tools |
| B. Whole of G2 | S1 to S8 | One grant and one receipt | Proposals need SC-008 answered first, so it cannot start in full. Largest surface in one grant |
| C. Defer | Nothing | No cost | G3 and G4 wait. The `src/mcp.ts` preview stays as it is |

**Recommendation:** A now, and a revised EC-04 for S5 to S7 after you decide SC-008. Changing the approved scope needs a revised contract and an interactive decision anyway.

## Decision 2 — Which client counts as "real"

| Option | What it proves | Cost |
|---|---|---|
| A. Hand-written client already in the repo, plus the SDK client | Protocol behavior without the SDK on both ends. It is not a third-party client | No new dependency. The record says so |
| B. A third-party command-line client as a dev dependency | A client the repository did not write | One new dev dependency. Its license is not verified yet. Needs your dependency review |
| C. A host client (Savia, Codex, Claude Code, OpenCode) | Real use | Needs a model or a network. Breaks the zero-paid-call and no-egress limits. Not in EC-04 |

**Recommendation:** B, after the license is read at the pinned version. If you decline the dependency, take A and keep every other client NOT_TESTED. C stays a separate grant.

## Decision 3 — Cancellation and the extra tools

- The synchronous store cannot be interrupted mid-scan. **Recommendation:** per-call deadline and work cap, plus handling of `notifications/cancelled` between requests. Do not build `cortex_job_*`, `cortex_context` or `cortex_explain` in G2.
- Alternative: build them. Each is a new slice with a spec section, since their schemas are undefined.

## Decision 4 — Grant mechanics

- Cycles: one slice per cycle, four hours, zero paid calls, no outbound network in the acceptance run. These are the EC-04 defaults.
- Grant reference: earlier owner decisions were recorded as "not recorded" because they had no immutable link. **Recommendation:** record this one with a link to the decision, or say plainly that none exists.
- New dependencies: only those you name. Today's candidates are in the plan's dependency table.

## What the grant would not authorize

HTTP or remote transport, resources and prompts, promotion or policy changes, a release, real inference or any paid call, changing the status of G2 in the roadmap.
