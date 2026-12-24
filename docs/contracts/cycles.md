# Candidate execution contracts

These contracts define proposed limits. The bootstrap grant covers publication of design artifacts. Execution needs the grant recorded for the cycle.

## EC-01 — G0 reuse evidence

- **Scope:** Cortex documentation and public source metadata. Read access only for external repositories. Synthetic fixtures only.
- **Limits:** Two working hours, one active task, zero paid calls, zero private data egress. Ends on delivery or at the time limit.
- **Outputs:** SC-005 evidence ledger, candidate ADR, unknowns and decision packet. Draft PR on a project branch.
- **Stop:** unclear source rights, an operation needing credentials or installation, or repeated failure after two retries. Record what remains unknown and hand back.
- **Rollback:** discard unpublished scratch work or close/revert the draft. Record the inspected commit and retrieval date.

## EC-02 — G1 deterministic vertical slice

- **Entry:** SC-006 approved interactively, D1 resolved, any selected dependency reviewed and implementation scope authorized.
- **Scope:** one Cortex branch, storage and local commands for SC-006, synthetic fixtures, evidence and install documentation. No product deployment.
- **Limits:** One active task, up to four working hours per cycle, zero paid calls. After authorized provisioning, run the acceptance scenario without outbound network access.
- **Outputs:** runnable local slice, recorded acceptance evidence and a draft PR for human review. Record misses as well as passes.
- **Stop:** incomplete scope, access leak, failed restore integrity, dependency outside grant, environment without offline verification, or time limit.
- **Rollback:** close/revert the PR and discard its temporary synthetic store. Preserve review evidence.

## Execution receipt

Record cycle ID, spec revision, grant reference, branch and commit, start and end, budget consumed, effects observed, acceptance checks and artifacts, deviations, rollback status, and open decisions. Changes to budget, data classes, provider, external effects or approved scope require a revised contract and an interactive decision.

## EC-03 — Release qualification

- **Entry:** approved release scope and evaluator protocol, G0 decision recorded, fixture revisions frozen, release candidate pinned. Real external inference needs a separate entitlement, purpose, egress and cost grant. The grant records provider, deadline, maximum tokens, requests and currency.
- **Scope:** local synthetic scenario, MCP independent client, package and restore checks, failure recovery, and comparative evaluation. Default external spend and egress are zero. Each adapter runs under least privilege with bounded tools and explicit cancellation.
- **Limits:** one qualification task at a time, four working hours per cycle, one retry for transient infrastructure failures unless the grant is stricter. Stop on ambiguous side effects and reconcile the receipt before retrying.
- **Outputs:** gate evidence, reproducible commands, baseline metrics, failure log, dependency inventory and draft release notes. Show the demonstration and the remaining gaps in an interactive review. Publication of a release is a separate decision.
- **Rollback:** stop jobs, revoke the scoped credential or grant, remove synthetic instances, keep sanitized receipts and never restore an older withdrawal boundary.

## EC-04 — G2 MCP stdio

**Status: GRANTED for the read side only (S1 to S4 and S8 for that part), 2026-12-08.** The operator decided it by interactive question on the [G2 decision packet](../plans/g2-decision-packet.md); the record is the [EC-04 grant receipt](receipts/EC-04-grant.md) (grant reference: not recorded, interactive answer). S5 (proposal store) is proposed in the [S5 grant receipt](receipts/EC-04-S5-grant.md) (SC-008 approved 2026-12-09; the operator validates it by merging PR #77). S6 (proposal tools) is proposed in the [S6 grant receipt](receipts/EC-04-S6-grant.md) (2026-12-23; the sentence it quotes does not name S6, so the operator confirms that scope by merging the pull request that brings the slice into `main`). S5b (store corrections) and S7 (local acceptance channel and status) are recorded in the [S5b and S7 grant receipt](receipts/EC-04-S5b-S7-grant.md) (2026-12-24, interactive question). The slice plan is [g2-mcp-stdio.md](../plans/g2-mcp-stdio.md).

- **Entry:** all of the following, recorded:
  1. G1 is met. Met on 2026-12-08: the owner decided it by interactive question on the [G1 acceptance receipt](receipts/EC-02-G1-acceptance.md). A race test in follow-up does not reopen it.
  2. [SC-003](../specs/SC-003-mcp-stdio.md) is approved (met on 2026-12-02, [receipt](receipts/SC-003-approval.md)).
  3. The grant names which slices it covers. Proposal tools (`cortex_propose_*`) additionally need [SC-008](../specs/SC-008-mcp-proposals.md) approved with its four open decisions answered. Without that, the grant covers read tools only.
  4. Any new dependency has been reviewed and accepted by the owner. None is assumed.
- **Scope:** one Cortex branch per cycle, one slice per cycle. Read tools and proposal tools with versioned input and output schemas, a typed error set, and an identity taken from the launch scope file and bounded by `expires_at`. Stdio only. Synthetic fixtures only. No resources, prompts, sampling, HTTP, remote identity, promotion, policy mutation, shell, SQL, file or URL access. Compatibility is recorded per client and version, as `SUPPORTED`, `LIMITED`, `NOT_TESTED` or `BLOCKED`. It is not inferred.
- **Limits:** one active task, up to four working hours per cycle, zero paid calls. The acceptance run has no outbound network access, proved in a network namespace as in the G1 run. Package provisioning happens before it and is recorded. A host client that needs a model or a network (Savia, Codex, Claude Code, OpenCode) is outside this contract and stays `NOT_TESTED`.
- **Outputs:** per slice, tests that fail without the change and pass with it, and a draft PR for human review. For the whole of G2, an execution receipt with commit, OS, architecture, client name and version, protocol version, commands and results. The receipt must show:
  - protocol conformance against a real client, not only the SDK that the server uses;
  - denial evidence: forged namespace or principal, expired identity, unauthorized id with the same visible shape as an absent id, replayed write with no second effect;
  - cancellation and disconnect evidence within the [declared deadline](mcp-v0.md#disconnect);
  - limit evidence: oversized, malformed and over-quota requests rejected before any storage read or write;
  - error-path evidence: every typed error reached at least once, stdout holding only protocol frames, diagnostics redacted on stderr.

  Record misses as well as passes.
- **Stop:** an acceptance scenario that cannot be shown without a model, a network or a paid call; a dependency outside the grant; any path where a model-supplied field changes identity, namespace or acceptance; a write tool reachable without SC-008 approval; an unauthorized object distinguishable from an absent one; a slice that does not fit its four hours. Record what remains and hand back.
- **Rollback:** close or revert the slice PR and discard its temporary synthetic stores. A published tool is not removed silently: record the removal as a schema version change. Preserve review evidence. The read-only preview in `src/mcp.ts` stays the fallback.
