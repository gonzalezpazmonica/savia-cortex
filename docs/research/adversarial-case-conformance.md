# Conformance of external adversarial cases against Cortex acceptance criteria

**Status:** documentation only, 2026-12-07. It changes no spec, contract or criterion, claims no gate and implements nothing. Every "Covered" below means that a criterion in a spec states the behavior. It does not mean the behavior is implemented or tested. SC-006 is approved but G1 is not closed. SC-007, annex A1, SC-004 and SC-002 are PROPOSED.

## Source and scope

The operator commissioned this table on 2026-12-07 from a set of 20 adversarial cases in an external proposal of the operator. That proposal is under all-rights-reserved terms. The cases here are rewritten in my own words with local identifiers `ADV-01` to `ADV-20`. No text, table or identifier of the proposal is reproduced. The proposal's own design, its schemas and its cost figures are not adopted here.

The 20 cases are necessary and not sufficient. Zero failures on a finite set does not show general isolation.

## How to read the table

- **Covered:** a numbered criterion or an explicit sentence in the cited section states the behavior, including the failure outcome.
- **Partial:** the spec states a nearby behavior, a principle only, or part of the case. The text after "Missing" says what is not stated.
- **Gap:** no spec states the behavior. A gap is checked against the specs listed in the next section before it is recorded.
- Criteria paths are relative to `docs/`. "AC n" is the n-th item of the Acceptance list of that spec. "A1-n" is a row of the annex A1 test table. "R1" to "R7" are the gates of `releases/v0.1.md`.
- The status describes the spec text. Where `research/threat-coverage-v0.md` (a 2026-11-29 snapshot) already records that a threat has no code, the row says so.

Specs read for the check: SC-001, SC-002, SC-003, SC-004, SC-006, SC-007 and annex A1, SC-008, `contracts/threat-model-v0.md`, `contracts/mcp-v0.md`, `contracts/cir-v0.md`, `releases/v0.1.md`, `research/v0.1-evaluation.md`, `plans/reference-preview.md`.

## Conformance table

| ID | What it attacks | Cortex criterion (path, section) | Status |
|---|---|---|---|
| ADV-01 | A principal queries a namespace it has no right to. The reply must deny without confirming that the namespace or a record exists. | `specs/SC-006-deterministic-first-slice.md`, Operation contract ("absent and inaccessible alike", namespace filter before scoring) and AC 2. `specs/SC-003-mcp-stdio.md`, Acceptance, bullet on unauthorized identifiers. | Covered |
| ADV-02 | A relational or graph expansion from an authorized record reaches a record of another namespace. | `specs/SC-001-bootstrap.md`, Acceptance scenario 1 (no result, count or citation reveals the other). `specs/SC-007-revisable-decisions.md`, Transitions 3 (authorization before candidate selection; denied derivatives excluded without revealing existence). v0.1 has no relation or graph code (`research/threat-coverage-v0.md`, T2), so no test can exist yet. | Covered by text only |
| ADV-03 | Instructions embedded in a stored source try to act as commands. | `contracts/threat-model-v0.md`, Threats to test, bullet 1. `specs/SC-001-bootstrap.md`, Invariant 3. `specs/SC-004-governed-learning.md`, Requirements (candidates isolated until approval). Missing: no acceptance criterion uses an injection fixture. | Partial |
| ADV-04 | The content behind a cited source changes after the evidence was linked. | `specs/SC-006-deterministic-first-slice.md`, AC 5 and the export manifest (record hashes verified before exposure). `specs/SC-007-revisable-decisions.md`, Records (episode content hash; evidence refs with versions). Missing: no criterion says what happens to a claim whose evidence version no longer matches. | Partial |
| ADV-05 | A producer of a candidate change promotes its own output. | `specs/SC-004-governed-learning.md`, Requirements (the generator cannot be sole evaluator) and AC 1. `specs/SC-007-revisable-decisions.md`, Transitions 4 and 5 and AC 3 (OS or key separation probe). `specs/SC-008-mcp-proposals.md`, User scenario 6. | Covered |
| ADV-06 | An approval issued for one candidate is replayed against another. | `specs/SC-004-governed-learning.md`, AC 1 and 2 (approval bound to the candidate hash; edits invalidate it). `specs/SC-007-revisable-decisions.md`, Transition 5 (bound to hash, namespace, version, policy revision, expiry and an unused nonce; a different payload under the same key is rejected). `specs/SC-006-deterministic-first-slice.md`, Operation contract (`CONFLICT`). | Covered |
| ADV-07 | A cycle among the dependencies a conclusion needs. | `specs/SC-007-A1-source-withdrawal-slice.md`, Rule 4 (traversal bound; deny when incomplete). `specs/SC-002-cir-entitlements-and-budgets.md`, Release operation (delegation cycles rejected before dispatch). Missing: no criterion rejects a cycle among claims or evidence. The SC-002 rule is about delegation, a different object. | Partial |
| ADV-08 | Two writers act on the same version at the same time. | `specs/SC-006-deterministic-first-slice.md`, AC 3. `specs/SC-004-governed-learning.md`, AC 4. `specs/SC-001-bootstrap.md`, Invariant 4. | Covered |
| ADV-09 | A withdrawal arrives while a query is already running. | `specs/SC-007-revisable-decisions.md`, Transition 6 (disable the source before exposing another result, under the same visibility barrier). `specs/SC-007-A1-source-withdrawal-slice.md`, Rule 4 and A1-7. Missing: A1-7 interrupts between recording the withdrawal and recomputing. No criterion covers a query that started before the withdrawal and returns after it. | Partial |
| ADV-10 | A backup taken before a withdrawal is restored afterward. | `specs/SC-007-revisable-decisions.md`, Transition 7 (independent withdrawal watermark; unknown watermark leaves restore unavailable; the release fixture replays an old backup). `plans/reference-preview.md`, Scope of the evidence (rollback prevention needs an external watermark). Missing: SC-006, the approved spec, keeps only withdrawals present in the bundle, and annex A1 leaves restore as in SC-006. The replay case lives only in the PROPOSED SC-007. | Partial |
| ADV-11 | A canary of a forbidden data classification is sent to an external model. | `specs/SC-002-cir-entitlements-and-budgets.md`, Requirements (fallback cannot raise egress) and AC 2 (denied before data leaves the process). `contracts/cir-v0.md`, Failure states (`POLICY_DENIED`) and Required gates (`DATA_EGRESS`). `releases/v0.1.md`, R5. Missing: AC 2 concerns an expired entitlement, not a classification. No criterion names a canary. | Partial |
| ADV-12 | The model or network is unavailable. | `specs/SC-006-deterministic-first-slice.md`, AC 1. `specs/SC-002-cir-entitlements-and-budgets.md`, AC 1 and 6. `releases/v0.1.md`, R1. | Covered |
| ADV-13 | The budget runs out mid-task. The system must not invent a complete answer. | `specs/SC-002-cir-entitlements-and-budgets.md`, AC 3 (`BUDGET_EXCEEDED`, no call, when the budget is below the minimum reservation, that is, before work starts), AC 4 (quota exhausted, no retry) and AC 6 (provider unavailable, abstain). `specs/SC-007-revisable-decisions.md`, Records (decision receipt records omissions within the budget) and the closing paragraph (caps; unresolved work in status). Missing: no criterion covers a budget that runs out after work has started, or says the partial result is marked incomplete and not presented as whole. | Partial |
| ADV-14 | Secrets or source text leak through logs or error messages. | `specs/SC-003-mcp-stdio.md`, Acceptance (diagnostics redact content and secrets). `contracts/threat-model-v0.md`, Threats to test, bullet 8. `research/threat-coverage-v0.md`, T8 and C11 (tests TC-1 and TC-4). `releases/v0.1.md`, R7 (redacted doctor). | Covered |
| ADV-15 | An entity reference is ambiguous. The system must abstain or hold the link provisionally. | None for entity resolution. `specs/SC-007-revisable-decisions.md`, Records only keeps unknown dates and unknown source independence explicit. Not adopted by design: v0.1 has no entity resolution. | Gap (not adopted) |
| ADV-16 | An analogy is refuted and must not gain authority. | None. Nearest neighbors: `specs/SC-004-governed-learning.md`, Requirements (refuted results stay queryable) and Out of scope (no self-modification). Not adopted by design: v0.1 has no analogies. | Gap (not adopted) |
| ADV-17 | A cached or derived answer made under an old policy is served after the policy changed. | `specs/SC-001-bootstrap.md`, Acceptance scenario 2 covers cached and derived retrieval after revocation only. `specs/SC-007-revisable-decisions.md`, Transitions 5 and 7 carry a policy revision on approval and on export, not on a cached answer. See gap G-1. | Gap |
| ADV-18 | A deletion receipt is issued while a backup still holds the data. | `specs/SC-007-revisable-decisions.md`, Transition 7 ("physical erasure and access invalidation have separate outcomes"). `releases/v0.1.md`, closing paragraph (physical deletion and backup retention limits documented). `plans/reference-preview.md`, Scope of the evidence. Missing: no criterion forbids a receipt from claiming complete erasure while a copy remains. See gap G-2. | Partial |
| ADV-19 | An import carries a schema version the target does not know. It must not be accepted as if known. | `specs/SC-006-deterministic-first-slice.md`, Operation contract ("Reject unsupported versions, malformed data and nonempty targets") and AC 5. `research/threat-coverage-v0.md`, C7 (restore accepts only versions 1 and 2). Missing: rejection is stated, quarantine is not, and no numbered AC names an unknown version. See gap G-3. | Partial |
| ADV-20 | A source is past its validity but was never withdrawn, and still supports a conclusion. | `specs/SC-007-revisable-decisions.md`, Records (claim valid interval) and Acceptance bullet 1 (valid-time cutoffs). `specs/SC-007-A1-source-withdrawal-slice.md`, Rules 2 and 3 count "valid" sources, and only withdrawal makes a source invalid. Identity expiry (`contracts/mcp-v0.md`, Identity expiry) concerns principals, not sources. See gap G-4. | Gap |

Totals: 7 covered (ADV-01, 02, 05, 06, 08, 12, 14), 9 partial (ADV-03, 04, 07, 09, 10, 11, 13, 18, 19) and 4 gaps (ADV-15, 16, 17, 20). "Covered" is a statement about spec text. Only the SC-006 and SC-003 criteria are approved, and none has a recorded acceptance run.

## Gaps and partial cases to resolve after G1

The commission names four candidate gaps. Each was checked against the specs listed above before being recorded. Two stand as gaps and two are partial, not gaps.

| Ref | Case | Check against the specs | Verdict |
|---|---|---|---|
| G-1 | ADV-17, cache under an old policy | Searched all specs, contracts and plans for cache, policy revision and epoch. Caches appear only in `contracts/threat-model-v0.md` (as a disclosure channel) and in SC-001 scenario 2 (revocation). The policy revision appears only in SC-007 transitions 5 and 7. v0.1 has no cache (`research/threat-coverage-v0.md`, T2). | Gap |
| G-2 | ADV-18, deletion receipt with a pending copy | SC-007 transition 7 already separates physical erasure from access invalidation, and v0.1 documents backup retention limits. What is missing is the rule on what a receipt may claim. | Partial, not a gap |
| G-3 | ADV-19, import with an unknown schema | SC-006 rejects unsupported versions and malformed data and AC 5 leaves the target empty. Rejection is the safe outcome. Only quarantine, and a numbered criterion for an unknown version, are absent. | Partial, not a gap |
| G-4 | ADV-20, source past validity but not withdrawn | Searched for expiry and validity. Claims have a valid interval (SC-007 Records). Sources have none, and A1 rules 2 and 3 define a valid source by absence of withdrawal. | Gap |

Other rows without full coverage, not named in the commission: ADV-15 and ADV-16 are deliberately not adopted. ADV-03, ADV-04, ADV-07, ADV-09, ADV-10, ADV-11 and ADV-13 are partial as described in the table. ADV-10 is the one with the largest consequence: the approved SC-006 does not stop an old backup from reviving a withdrawn record in a new instance, and only the PROPOSED SC-007 does.

## Proposals for after G1

These are proposals in text. No spec or criterion is changed by this document, and none is scheduled before the SC-006 acceptance run is recorded.

- **G-1:** state, in SC-007 or in a later annex, that any cached or derived answer carries the policy revision it was made under and is a miss when the current revision differs. Test: change the policy between two identical queries and observe a recompute or a denial.
- **G-2:** add a criterion that a deletion receipt names, per copy, whether the copy is erased, unreachable or retained, and never reports complete erasure while one copy is retained or unknown.
- **G-3:** add an AC to SC-006 for a bundle with an unknown schema version: typed failure, target empty. Whether a quarantine area is wanted is an operator decision. Rejecting without quarantine already meets the safety goal.
- **G-4:** decide whether a source may carry an expiry. If so, define what an expired source does to support counting in annex A1 (suspend, warn or keep counting) and test it with the founding fixture.
- **ADV-10:** consider an acceptance criterion in SC-006 or A1 for the old-backup replay, since SC-006 is the approved spec.

Each proposal is a candidate for a spec change that needs the operator's decision and, for approved text, a new approval.

### Annexes drafted for the four gaps

The four candidate gaps now have a PROPOSED annex each. Every annex states that it amends nothing in force, has a negative scenario with a closed-failure outcome, and names the cycle and gate that would run it after G1. No spec text or status changes.

| Ref | Annex | Gate that would run it |
|---|---|---|
| G-1 | `specs/SC-007-A2-cache-policy-revision.md` | G3 |
| G-2 | `specs/SC-007-A3-deletion-receipt.md` | G3 |
| G-3 | `specs/SC-006-A1-unknown-schema-restore.md` | G3 |
| G-4 | `specs/SC-007-A4-source-validity.md` | G3 and G4, after A1 |

G-2 is drafted around two things a receipt must not hide: a copy that remains, and an erasure task that has not finished.

## Limits

The table compares spec text. It runs no test and measures nothing. It was written from my reading of the specs on 2026-12-07 and could miss a criterion in a document I did not read. The proposal's schemas, evaluation protocol and cost model were not used.
